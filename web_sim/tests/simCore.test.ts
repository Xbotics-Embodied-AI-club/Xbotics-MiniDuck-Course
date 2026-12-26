import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FeetechBamController } from "../src/sim/bamActuator";
import {
  FALL_CONFIRM_TICKS,
  FirmwareController,
  MAX_VX_BACK,
  MAX_VX_FWD,
  MAX_VY,
  MAX_WZ,
  rampValue,
  STAND_ACTION_SCALE,
  standWalkWantsWalk,
  stickToVx,
} from "../src/sim/firmwareController";
import {
  buildFallbackConfigFromOnnx,
  CANONICAL_JOINT_NAMES,
  parseOnnxMetadata,
  validatePolicyConfig,
} from "../src/sim/policyConfig";
import { HEADING_HOLD_KP, HEADING_HOLD_MAX_CORR, HeadingHold } from "../src/sim/headingHold";
import { computeProjectedGravity } from "../src/sim/simEngine";
import type {
  HardwareBundle,
  PolicyConfigV1,
  RemoteInputState,
} from "../src/sim/types";

const PUBLIC_DIR = resolve(__dirname, "../public/miniduck");

function loadFactoryConfigs(): {
  hw: HardwareBundle;
  configs: PolicyConfigV1[];
} {
  const hw = JSON.parse(
    readFileSync(resolve(PUBLIC_DIR, "hardware.json"), "utf-8"),
  ) as HardwareBundle;
  const idx = JSON.parse(
    readFileSync(resolve(PUBLIC_DIR, "policies/index.json"), "utf-8"),
  ) as { policies: Array<{ config: string }> };
  const configs = idx.policies.map(
    (p) =>
      JSON.parse(
        readFileSync(resolve(PUBLIC_DIR, p.config), "utf-8"),
      ) as PolicyConfigV1,
  );
  return { hw, configs };
}

function emptyRemote(): RemoteInputState {
  return {
    vxTarget: 0,
    vyTarget: 0,
    wzTarget: 0,
    headPitchTarget: 0,
    headYawTarget: 0,
    sitRequested: false,
    mouthRequested: false,
    limpRequested: false,
    pendingSkillSlot: null,
  };
}

describe("Unified policy config & ONNX metadata", () => {
  it("validates all 6 factory JSON configs against TS schema", () => {
    const { configs } = loadFactoryConfigs();
    expect(configs).toHaveLength(6);
    for (const cfg of configs) {
      expect(validatePolicyConfig(cfg)).toEqual([]);
      expect(cfg.joint_names).toEqual(CANONICAL_JOINT_NAMES);
    }
  });

  it("extracts embedded metadata directly from real exported ONNX bytes", () => {
    const { hw, configs } = loadFactoryConfigs();
    const bytes = new Uint8Array(
      readFileSync(resolve(PUBLIC_DIR, "policies/velstand-flat.onnx")),
    );
    const meta = parseOnnxMetadata(bytes);
    expect(meta.skill).toBe("walk");
    expect(meta.joint_names.split(",")).toEqual(CANONICAL_JOINT_NAMES);

    const { config } = buildFallbackConfigFromOnnx(meta, "velstand_slope.onnx", hw, configs);
    expect(validatePolicyConfig(config)).toEqual([]);
    expect(config.behavior.command_mode).toBe("walk");
  });

  it("runs each shipped .onnx without its .json as the .json says", () => {
    const { hw, configs } = loadFactoryConfigs();
    for (const shipped of configs) {
      const meta = parseOnnxMetadata(new Uint8Array(readFileSync(resolve(PUBLIC_DIR, `policies/${shipped.slot}.onnx`))));
      const { config } = buildFallbackConfigFromOnnx(meta, "final_v2.onnx", hw, configs); // a name that tells nothing
      expect(config.action, shipped.slot).toEqual(shipped.action);
      expect(config.behavior, shipped.slot).toEqual({
        ...shipped.behavior,
        reset_feedback_on_enter: true,
        stiffness_mode: "training",
      });
    }
  });
});

describe("FirmwareController state machine parity", () => {
  it("implements stand <-> walk hysteresis matching stand_walk.h", () => {
    expect(standWalkWantsWalk(false, false, 0.06, 0.05, 0.08)).toBe(false);
    expect(standWalkWantsWalk(false, false, 0.08, 0.05, 0.08)).toBe(true);
    expect(standWalkWantsWalk(true, false, 0.06, 0.05, 0.08)).toBe(true);
    expect(standWalkWantsWalk(true, false, 0.04, 0.05, 0.08)).toBe(false);
    expect(standWalkWantsWalk(true, true, 0.3, 0.05, 0.08)).toBe(false);
  });

  it("has the firmware's speed limits, lower backward than forward", () => {
    const header = readFileSync(resolve(__dirname, "../../firmware/include/system_config.h"), "utf-8");
    const onBoard = (axis: string) =>
      Number(new RegExp(`#define WIFI_CMD_MAX_${axis}\\s+([\\d.]+)f`).exec(header)![1]);
    expect([MAX_VX_FWD, MAX_VX_BACK, MAX_VY, MAX_WZ]).toEqual(["VX_FWD", "VX_BACK", "VY", "WZ"].map(onBoard));
    expect([1, 0, -1].map(stickToVx)).toEqual([MAX_VX_FWD, 0, -MAX_VX_BACK]);
  });

  it("matches page_remote.h velocity ramp and snap-to-zero", () => {
    expect(rampValue(0, 0.4, 0.4, 1.0, 0.5, 0.25, 0.12)).toBeCloseTo(0.1, 6);
    expect(rampValue(0.11, 0, 0.4, 1.0, 0.5, 0.02, 0.12)).toBe(0);
  });

  it("detects tilt fall after 25 ticks -> limp 1000ms -> standup recovery -> rearm upright", () => {
    const { hw, configs } = loadFactoryConfigs();
    const lo = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][0]);
    const hi = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][1]);
    const ctl = new FirmwareController(configs, lo, hi);
    ctl.reset(0, "standing");

    const zPos = new Float32Array(14);
    const zVel = new Float32Array(14);
    const r = emptyRemote();

    // 24 ticks tilted -> still normal
    let out = ctl.prepareStep(0, 0.02, [0, 0, 0], [0.9, 0, -0.3], zPos, zVel, r);
    for (let i = 1; i < FALL_CONFIRM_TICKS; i++) {
      out = ctl.prepareStep(i * 20, 0.02, [0, 0, 0], [0.9, 0, -0.3], zPos, zVel, r);
    }
    expect(out.state).toBe("FALLEN");
    expect(out.torqueEnabled).toBe(false);
    expect(out.soundEvents).toContain("alarm");

    // 1000 ms later -> enters RECOVERING with standup policy
    out = ctl.prepareStep(
      FALL_CONFIRM_TICKS * 20 + 1020,
      0.02,
      [0, 0, 0],
      [0.9, 0, -0.3],
      zPos,
      zVel,
      r,
    );
    expect(out.state).toBe("RECOVERING");
    expect(out.activeSlot).toBe("standup");
    expect(out.torqueEnabled).toBe(true);

    // 1300 ms into recovery and upright (gz = -0.96 <= -0.90) -> hands back to STANDING
    out = ctl.prepareStep(
      FALL_CONFIRM_TICKS * 20 + 2320,
      0.02,
      [0, 0, 0],
      [0, 0, -0.96],
      zPos,
      zVel,
      r,
    );
    expect(out.state).toBe("STANDING");
  });

  it("drives ground-pick phase command and opens mouth 0..1700ms then closes", () => {
    const { hw, configs } = loadFactoryConfigs();
    const lo = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][0]);
    const hi = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][1]);
    const ctl = new FirmwareController(configs, lo, hi);
    ctl.reset(0, "standing");

    const zPos = new Float32Array(14);
    const zVel = new Float32Array(14);
    const r = emptyRemote();
    r.pendingSkillSlot = "ground-pick";
    const startOut = ctl.prepareStep(0, 0.02, [0, 0, 0], [0, 0, -1], zPos, zVel, r);
    expect(startOut.state).toBe("SKILL");
    expect(startOut.activeSlot).toBe("ground-pick");
    expect(startOut.mouthOpen).toBe(true);
    expect(startOut.soundEvents).toContain("peck");
    expect(startOut.obs[48]).toBeCloseTo(1.0, 5);
    expect(startOut.obs[49]).toBeCloseTo(0.0, 5);

    r.pendingSkillSlot = null;
    const grabOut = ctl.prepareStep(1800, 0.02, [0, 0, 0], [0, 0, -1], zPos, zVel, r);
    expect(grabOut.state).toBe("SKILL");
    expect(grabOut.mouthOpen).toBe(false);
  });

  it("hands a released walk over to standing at once, with the command left at zero", () => {
    const { hw, configs } = loadFactoryConfigs();
    const lo = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][0]);
    const hi = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][1]);
    const ctl = new FirmwareController(configs, lo, hi);
    ctl.reset(0, "standing");
    const zeros = new Float32Array(14);
    const r = emptyRemote();
    const step = (t: number) =>
      ctl.prepareStep(t, 0.02, [0, 0, 0], [0, 0, -1], zeros, zeros, r);

    let now = 0;
    for (; now < 1000; now += 20) expect(step(now).obs[48]).toBe(0);
    r.vxTarget = MAX_VX_FWD;
    for (; now < 3000; now += 20) step(now);
    expect(ctl.getActiveSlot()).toBe("velstand-flat");
    r.vxTarget = 0;
    let released = -1;
    let handed = -1;
    for (; now < 5000 && handed < 0; now += 20) {
      const out = step(now);
      if (released < 0 && Math.hypot(...out.cmdVel) < 0.05) released = now;
      if (out.activeSlot === "standup") {
        handed = now;
        expect(Array.from(out.obs.slice(48, 51))).toEqual([0, 0, 0]);
      }
    }
    expect(released).toBeGreaterThan(0);
    expect(handed).toBe(released);
  });

  it("steers a straight walk back to its heading like heading_hold.h", () => {
    const header = readFileSync(resolve(__dirname, "../../firmware/src/control/heading_hold.h"), "utf-8");
    const onBoard = (name: string) => Number(new RegExp(`${name} = ([\\d.]+)f`).exec(header)![1]);
    expect(HEADING_HOLD_KP).toBe(onBoard("HEADING_HOLD_KP"));
    expect(HEADING_HOLD_MAX_CORR).toBe(onBoard("HEADING_HOLD_MAX_CORR"));

    // Turning at `rate` for a second; upright, and leaning forward by 20 degrees, where the vertical is not the trunk's z.
    const lean = (20 * Math.PI) / 180;
    for (const up of [[0, 0, 1], [-Math.sin(lean), 0, Math.cos(lean)]]) {
      const afterOneSecond = (rate: number) => {
        const hold = new HeadingHold();
        let steer = Number.NaN;
        for (let i = 0; i <= 50; i++) steer = hold.update(true, up.map((v) => v * rate), up.map((v) => -v), 0.02);
        return steer;
      };
      expect(afterOneSecond(0.1)).toBeCloseTo(-0.15, 6); // drifted 0.1 rad to the left: back to the right
      expect(afterOneSecond(-0.1)).toBeCloseTo(0.15, 6);
      expect(afterOneSecond(2)).toBe(-HEADING_HOLD_MAX_CORR);
    }
    const rolling = new HeadingHold();
    for (let i = 0; i < 50; i++) expect(rolling.update(true, [1, -1, 0], [0, 0, -1], 0.02)).toBeCloseTo(0, 9);
  });

  it("holds the heading only while walking straight on, and takes the new one after a turn", () => {
    const { hw, configs } = loadFactoryConfigs();
    const lo = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][0]);
    const hi = CANONICAL_JOINT_NAMES.map((n) => hw.joint_ranges[n][1]);
    const ctl = new FirmwareController(configs, lo, hi);
    ctl.reset(0, "standing");
    const zeros = new Float32Array(14);
    const r = emptyRemote();
    let now = 0;
    /** Keep turning left at 0.2 rad/s for `ms`; the turning speed the policy is told, and the user's, in the last step. */
    const drift = (ms: number) => {
      let out = ctl.prepareStep((now += 20), 0.02, [0, 0, 0.2], [0, 0, -1], zeros, zeros, r);
      for (const end = now + ms; now < end; ) out = ctl.prepareStep((now += 20), 0.02, [0, 0, 0.2], [0, 0, -1], zeros, zeros, r);
      return [out.obs[50], out.cmdVel[2]];
    };
    expect(drift(1000)).toEqual([0, 0]); // standing
    r.vxTarget = MAX_VX_FWD;
    drift(1000);
    const [told, asked] = drift(1000);
    expect(ctl.getActiveSlot()).toBe("velstand-flat");
    expect(told).toBeLessThan(-0.3);
    expect(asked).toBe(0); // shown to the user: their own command
    r.wzTarget = MAX_WZ;
    expect(drift(1500)).toEqual([MAX_WZ, MAX_WZ]);
    r.wzTarget = 0;
    while (drift(0)[1] !== 0);
    expect(drift(200)[0]).toBeCloseTo(-HEADING_HOLD_KP * 0.2 * 0.2, 1); // from the heading after the turn, not from before
  });

  it("damps the standing action like the firmware but gets up at full scale", () => {
    const { configs } = loadFactoryConfigs();
    const header = readFileSync(resolve(__dirname, "../../firmware/include/system_config.h"), "utf-8");
    const onBoard = /#define POLICY_ACTION_SCALE_STAND\s+([\d.]+)f/.exec(header)![1];
    expect(Number(onBoard)).toBe(STAND_ACTION_SCALE);
    const wide = CANONICAL_JOINT_NAMES.map(() => Math.PI);
    const ctl = new FirmwareController(configs, wide.map((v) => -v), wide);
    ctl.reset(0, "standing");
    const pose = configs.find((c) => c.slot === "standup")!.default_joint_pos;
    const zeros = new Float32Array(14);
    const ones = new Float32Array(14).fill(1);
    const r = emptyRemote();
    const settledAction = () => {
      const target = new Float64Array(14);
      for (let i = 0; i < 60; i++) ctl.applyAction(ones, target); // let the low-pass filter settle
      return target[0] - pose[0];
    };

    ctl.prepareStep(0, 0.02, [0, 0, 0], [0, 0, -1], zeros, zeros, r);
    expect(ctl.getTune().stand_scale).toBe(STAND_ACTION_SCALE);
    expect(settledAction()).toBeCloseTo(STAND_ACTION_SCALE, 5);
    ctl.setTune({ stand_scale: 0.6 });
    expect(settledAction()).toBeCloseTo(0.6, 5);

    let now = 20;
    let out = ctl.prepareStep(now, 0.02, [0, 0, 0], [0.9, 0, -0.3], zeros, zeros, r);
    for (; out.state !== "RECOVERING" && now < 5000; now += 20) {
      out = ctl.prepareStep(now, 0.02, [0, 0, 0], [0.9, 0, -0.3], zeros, zeros, r);
    }
    expect(out.state).toBe("RECOVERING");
    expect(settledAction()).toBeCloseTo(1.0, 5);
    for (now += 1300; out.state !== "STANDING" && now < 9000; now += 20) {
      out = ctl.prepareStep(now, 0.02, [0, 0, 0], [0, 0, -1], zeros, zeros, r);
    }
    expect(settledAction()).toBeCloseTo(0.6, 5);
  });
});

describe("FeetechBamController & gravity math", () => {
  it("computes exact projected gravity for upright and prone orientations", () => {
    const up = computeProjectedGravity(1, 0, 0, 0);
    expect(up[0]).toBeCloseTo(0, 6);
    expect(up[1]).toBeCloseTo(0, 6);
    expect(up[2]).toBeCloseTo(-1, 6);

    const prone = computeProjectedGravity(0, 1, 0, 0);
    expect(prone[2]).toBeCloseTo(1, 6);
  });

  it("computes voltage-sag torque and positive Stribeck friction budget", () => {
    const { hw } = loadFactoryConfigs();
    const idxs = Array.from({ length: 14 }, (_, i) => i);
    const bam = new FeetechBamController(hw.bam, idxs, idxs, idxs, idxs);
    const qpos = new Float64Array(14);
    const qvel = new Float64Array(14);
    const ctrl = new Float64Array(14);
    const zeros = new Float64Array(14);
    const frictionloss = new Float64Array(14);
    const damping = new Float64Array(14);

    bam.reset(qpos, zeros, 0);
    const tgt = new Float64Array(14);
    tgt[0] = 0.5;
    bam.setTarget(tgt);

    bam.update({
      time: 0.005,
      qpos,
      qvel,
      ctrl,
      qfrc_bias: zeros,
      qfrc_constraint: zeros,
      qfrc_actuator: ctrl,
      efc_id: new Int32Array(0),
      efc_type: new Int32Array(0),
      efc_force: new Float64Array(0),
      dof_frictionloss: frictionloss,
      dof_damping: damping,
    });

    expect(ctrl[0]).toBeGreaterThan(0.2);
    expect(frictionloss[0]).toBeGreaterThan(hw.bam.friction_base);
    expect(damping[0]).toBeCloseTo(hw.bam.friction_viscous, 9);
  });
});
