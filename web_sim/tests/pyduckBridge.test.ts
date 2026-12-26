import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FirmwareController } from "../src/sim/firmwareController";
import { crc32, type MdpPolicy, parseMdpBlob, selftestMdp } from "../src/sim/mdpPolicy";
import { PyduckSimBridge, type SimBridgeHost } from "../src/sim/pyduckBridge";
import { buildSimInfoUrl, probeRelaySupport } from "../src/sim/remoteLink";
import type {
  HardwareBundle,
  PolicyConfigV1,
  RemoteInputState,
  SoundTag,
  TelemetrySnapshot,
} from "../src/sim/types";

const PUBLIC_DIR = resolve(__dirname, "../public/miniduck");
const POLICIES_DIR = resolve(__dirname, "../../policies/2026-11-26-hd1910");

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

function cloneMdpWithSlot(src: Uint8Array, newSlot: string): Uint8Array {
  const out = new Uint8Array(src);
  out.fill(0, 40, 56);
  for (let i = 0; i < newSlot.length; i++) out[40 + i] = newSlot.charCodeAt(i);
  // Header is outside payload CRC; payload CRC stays valid.
  return out;
}

function makePacket(magic: string, seq: number, totalLen: number): [Uint8Array, DataView] {
  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < 4; i++) buf[i] = magic.charCodeAt(i);
  view.setUint16(4, 1, true);
  view.setUint16(6, seq, true);
  return [buf, view];
}

function createMockHarness() {
  const { hw, configs } = loadFactoryConfigs();
  const jointLower = new Float64Array(14).fill(-1.5);
  const jointUpper = new Float64Array(14).fill(1.5);
  const fw = new FirmwareController(configs, jointLower, jointUpper);
  const remote = emptyRemote();
  let simTimeMs = 2500;
  fw.reset(0, "standing");
  const soundsPlayed: SoundTag[] = [];
  const registeredMdp = new Map<string, MdpPolicy>();
  let tof: { mm: number; valid: boolean } = { mm: 185, valid: true };
  let snap: TelemetrySnapshot = {
    time: 2.5,
    state: "STANDING",
    activeSlot: "standup",
    activeLabel: "站立 / 起身",
    mouthOpen: false,
    busVoltage: 5.95,
    maxTorqueRatio: 0.18,
    gyro: [0.01, -0.02, 0.03],
    projGravity: [0.0, 0.0, -1.0],
    eulerDeg: [0, 0, 0],
    cmdVel: [0, 0, 0],
    actualVel: [0, 0, 0],
    jointPos: new Float32Array(14).fill(0.1),
    jointTarget: new Float32Array(14).fill(0.12),
    obs: new Float32Array(61),
  };

  const host: SimBridgeHost = {
    getHardwareId: () => hw.hardware_id,
    getSimTimeMs: () => simTimeMs,
    getFirmware: () => fw,
    getSnapshot: () => snap,
    getHeadImu: () => ({ gravityMg: [0, 0, -1000], gyroRadS: [0.02, 0, 0] }),
    measureTof: () => tof,
    getServoDiagnosticsData: () => ({
      busVoltage: snap.busVoltage,
      currentsMa: new Array(14).fill(120),
      peakMa: new Array(14).fill(240),
      voltageHistory: [6.0, 5.95, 5.9],
    }),
    hardStop: () => fw.hardStop(),
    reset: () => {
      simTimeMs = 0;
      fw.reset(0, "standing");
      snap = { ...snap, time: 0, state: "STANDING", activeSlot: "standup" };
    },
    registerMdpPolicy: (slot, mdp, cfg) => {
      registeredMdp.set(slot, mdp);
      fw.registerPolicy(cfg);
    },
    unregisterMdpPolicy: (slot) => {
      registeredMdp.delete(slot);
      fw.unregisterPolicy(slot);
    },
    playSound: (tag) => soundsPlayed.push(tag),
  };

  const bridge = new PyduckSimBridge(host, remote);
  return {
    bridge,
    fw,
    remote,
    soundsPlayed,
    registeredMdp,
    setTimeMs: (ms: number) => {
      simTimeMs = ms;
    },
    setSnap: (patch: Partial<TelemetrySnapshot>) => {
      snap = { ...snap, ...patch };
    },
    setTof: (next: { mm: number; valid: boolean }) => {
      tof = next;
    },
  };
}

describe("MDP v1/v2 int8 parser & bit-exact selftest", () => {
  it("parses real exported sitstand.mdp & ground-pick.mdp with 0 selftest mismatches", () => {
    const candidates = [
      resolve(POLICIES_DIR, "sitstand/sitstand.mdp"),
      resolve(POLICIES_DIR, "ground-pick/ground-pick.mdp"),
    ].filter((p) => existsSync(p));
    expect(candidates.length).toBeGreaterThan(0);

    for (const file of candidates) {
      const bytes = new Uint8Array(readFileSync(file));
      const mdp = parseMdpBlob(bytes);
      expect(mdp.obsDim).toBe(61);
      expect(mdp.actDim).toBe(14);
      expect(mdp.numTests).toBeGreaterThan(0);
      expect(selftestMdp(mdp)).toBe(0);
    }
  });

  it("rejects corrupted payload CRC-32 and output settings the firmware does not have", () => {
    const file = resolve(POLICIES_DIR, "sitstand/sitstand.mdp");
    if (!existsSync(file)) return;
    const bad = new Uint8Array(readFileSync(file));
    bad[140] ^= 0xff;
    expect(() => parseMdpBlob(bad)).toThrow(/CRC-32/);

    const unknown = new Uint8Array(readFileSync(file));
    const view = new DataView(unknown.buffer);
    view.setUint32(unknown.length - 4, 1, true); // the reserved word of the command block
    view.setUint32(12, crc32(unknown, 128), true);
    expect(() => parseMdpBlob(unknown)).toThrow(/控制参数块/);

    expect(crc32(new Uint8Array([0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39]))).toBe(
      0xcbf43926,
    );
  });
});

describe("PyduckSimBridge wire protocol", () => {
  it("encodes SSTA v2 (256B) with ToF, head IMU, servo ID mapping, and flags", () => {
    const { bridge } = createMockHarness();
    const [statReq] = makePacket("STAT", 7, 8);
    const reply = bridge.handleBinaryPacket(statReq);
    expect(reply).not.toBeNull();
    expect(reply!.byteLength).toBe(256);

    const view = new DataView(reply!.buffer);
    expect(String.fromCharCode(...reply!.slice(0, 4))).toBe("SSTA");
    expect(view.getUint16(6, true)).toBe(7);
    expect(view.getUint16(12, true)).toBe(1000); // 1.0.0
    expect(view.getUint8(14)).toBe(2); // STANDING
    expect(view.getUint8(17)).toBe(15);
    expect(view.getUint16(20, true)).toBe(5950);
    expect(view.getUint16(22, true)).toBe(500);
    expect(view.getInt16(224, true)).toBe(185); // ToF mm
    expect(view.getUint8(226)).toBe(1); // ToF valid
    expect(view.getFloat32(236, true)).toBeCloseTo(-1000, 1); // head gravity z
  });

  it("enforces DCMD 500ms twist timeout while preserving latched sit bit and skill rising edge", () => {
    const { bridge, remote } = createMockHarness();
    const [dcmd, dv] = makePacket("DCMD", 1, 64);
    dv.setUint8(8, 3); // ground-pick
    dv.setUint8(9, 0x03); // sit | mouth
    dv.setFloat32(12, 0.25, true); // vx

    bridge.handleBinaryPacket(dcmd, 1000);
    expect(remote.vxTarget).toBeCloseTo(0.25, 4);
    expect(remote.sitRequested).toBe(true);
    expect(remote.mouthRequested).toBe(true);
    expect(remote.pendingSkillSlot).toBe("ground-pick");

    // Repeated DCMD with same skill code does NOT re-trigger
    remote.pendingSkillSlot = null;
    bridge.handleBinaryPacket(dcmd, 1100);
    expect(remote.pendingSkillSlot).toBeNull();

    // After >500ms without DCMD, twist zeros out while sit stays latched
    bridge.tickWatchdog(1700);
    expect(remote.vxTarget).toBe(0);
    expect(remote.sitRequested).toBe(true);
  });

  it("limits the speeds of a DCMD as the firmware does, backward more than forward", () => {
    const { bridge, remote } = createMockHarness();
    const [dcmd, dv] = makePacket("DCMD", 1, 64);
    for (const [asked, kept] of [[1, 0.35], [0.3, 0.3], [-0.2, -0.2], [-1, -0.25]]) {
      dv.setFloat32(12, asked, true); // vx
      bridge.handleBinaryPacket(dcmd, 1000);
      expect(remote.vxTarget).toBeCloseTo(kept, 6);
    }
  });

  it("handles TGET/TCMD SET/RESET and updates SSTA tune_deviated bit", () => {
    const { bridge } = createMockHarness();
    const [tget] = makePacket("TGET", 2, 72);
    const tReply = bridge.handleBinaryPacket(tget)!;
    expect(tReply.byteLength).toBe(72);
    const tv = new DataView(tReply.buffer);
    const origWalkScale = tv.getFloat32(24, true);

    const [tset, sv] = makePacket("TCMD", 3, 72);
    sv.setUint8(8, 1); // count
    sv.setUint8(9, 0); // SET
    sv.setUint8(12, 0); // walk_scale
    sv.setFloat32(24, 0.42, true);
    expect(bridge.handleBinaryPacket(tset)).toBeNull();

    const [statReq] = makePacket("STAT", 4, 8);
    const s1 = bridge.handleBinaryPacket(statReq)!;
    expect(new DataView(s1.buffer).getUint8(227) & 0x01).toBe(1);

    const [treset, rv] = makePacket("TCMD", 5, 72);
    rv.setUint8(9, 1); // RESET
    const rReply = bridge.handleBinaryPacket(treset)!;
    expect(new DataView(rReply.buffer).getFloat32(24, true)).toBeCloseTo(origWalkScale, 4);

    const s2 = bridge.handleBinaryPacket(statReq)!;
    expect(new DataView(s2.buffer).getUint8(227) & 0x01).toBe(0);
  });

  it("files duck calls and songs where the robot does", () => {
    const { bridge } = createMockHarness();
    const upload = (name: string) =>
      bridge.handleHttpRpc({ id: "1", method: "POST", path: "/fs/upload", query: {}, headers: { "x-name": name }, bodyBase64: "AAAA" });
    expect(upload("greet_3.wav").body).toMatchObject({ ok: true, path: "/audio/greet_3.wav" });
    expect(upload("wheee_loop_2.wav").body).toMatchObject({ ok: true, path: "/audio/wheee_loop_2.wav" });
    expect(upload("my_dance.wav").body).toMatchObject({ ok: true, path: "/music/my_dance.wav" });
    expect(upload("my_dance.mdm").status).toBe(400); // dances are tried out in the studio, not here
  });

  it("supports HTTP upload -> PCMD LOAD -> LIST -> RUN -> STOP -> ELOG events", () => {
    const file = resolve(POLICIES_DIR, "sitstand/sitstand.mdp");
    if (!existsSync(file)) return;
    const { bridge, fw, setTimeMs } = createMockHarness();
    const renamed = cloneMdpWithSlot(new Uint8Array(readFileSync(file)), "mypolicy");

    const up = bridge.handleHttpRpc({
      id: "1",
      method: "POST",
      path: "/fs/upload",
      query: {},
      headers: { "x-name": "mypolicy.mdp" },
      bodyBase64: Buffer.from(renamed).toString("base64"),
    });
    expect(up.status).toBe(200);

    // PCMD LOAD
    const [loadPkt, lv] = makePacket("PCMD", 10, 36);
    lv.setUint8(8, 4); // LOAD
    for (let i = 0; i < "mypolicy".length; i++) loadPkt[20 + i] = "mypolicy".charCodeAt(i);
    const loadResp = bridge.handleBinaryPacket(loadPkt)!;
    expect(loadResp.byteLength).toBe(288);
    expect(loadResp[8]).toBe(0); // result OK
    expect(loadResp[9]).toBe(7); // 6 factory + 1 uploaded
    expect(fw.getPolicy("mdp:mypolicy")!.action.scale).toBe(1); // as strong as it was trained, like on the robot

    // PCMD RUN (2s)
    const [runPkt, ruv] = makePacket("PCMD", 11, 36);
    ruv.setUint8(8, 1); // RUN
    ruv.setUint32(12, 2000, true);
    ruv.setFloat32(16, 1.0, true);
    for (let i = 0; i < "mypolicy".length; i++) runPkt[20 + i] = "mypolicy".charCodeAt(i);
    const runResp = bridge.handleBinaryPacket(runPkt)!;
    expect(runResp[8]).toBe(0);
    expect(fw.getTimedPolicyStatus()?.slot).toBe("mdp:mypolicy");

    // PCMD STOP
    setTimeMs(3000);
    const [stopPkt, stv] = makePacket("PCMD", 12, 36);
    stv.setUint8(8, 2); // STOP
    const stopResp = bridge.handleBinaryPacket(stopPkt)!;
    expect(stopResp[8]).toBe(0);
    expect(fw.getTimedPolicyStatus()).toBeNull();

    // EGET -> ELOG should include BOOT (1), POLICY_RUN (14), POLICY_STOP (15)
    const [eget] = makePacket("EGET", 13, 12);
    const elog = bridge.handleBinaryPacket(eget)!;
    expect(elog.byteLength).toBe(532);
    const evView = new DataView(elog.buffer);
    const count = evView.getUint8(16);
    const kinds: number[] = [];
    for (let i = 0; i < count; i++) kinds.push(evView.getUint8(20 + i * 16 + 8));
    expect(kinds).toContain(1);
    expect(kinds).toContain(14);
    expect(kinds).toContain(15);
  });

  it("returns clear 400 boundary errors on hardware-only HTTP endpoints", () => {
    const { bridge } = createMockHarness();
    const wifiResp = bridge.handleHttpRpc({
      id: "w1",
      method: "GET",
      path: "/wifi",
      query: {},
      headers: {},
    });
    expect(wifiResp.status).toBe(400);
    expect(String(wifiResp.body.message)).toContain("网页仿真器");

    const recResp = bridge.handleHttpRpc({
      id: "r1",
      method: "GET",
      path: "/records",
      query: {},
      headers: {},
    });
    expect(recResp.status).toBe(400);
    expect(String(recResp.body.message)).toContain("网页仿真器");
  });
});

describe("remoteLink relay detection", () => {
  it("builds /api/sim/info URL relative to root or subpath", () => {
    expect(
      buildSimInfoUrl("default", { origin: "http://127.0.0.1:4173", pathname: "/" }),
    ).toBe("http://127.0.0.1:4173/api/sim/info?room=default");
    expect(
      buildSimInfoUrl("lab", { origin: "http://127.0.0.1:4173", pathname: "/remote" }),
    ).toBe("http://127.0.0.1:4173/api/sim/info?room=lab");
    expect(
      buildSimInfoUrl("default", {
        origin: "https://xbotics-embodied-ai-club.github.io",
        pathname: "/Xbotics-MiniDuck-Course/_static/web-sim/index.html",
      }),
    ).toBe(
      "https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/api/sim/info?room=default",
    );
  });

  it("distinguishes live relay server from pure static hosts", async () => {
    const loc = {
      protocol: "https:",
      origin: "https://xbotics-embodied-ai-club.github.io",
      pathname: "/Xbotics-MiniDuck-Course/_static/web-sim/index.html",
    };
    const okFetch = (async () => ({
      ok: true,
      json: async () => ({ ok: true, mode: "sim", room: "default" }),
    })) as unknown as typeof fetch;
    const notFoundFetch = (async () => ({
      ok: false,
      json: async () => ({}),
    })) as unknown as typeof fetch;
    const htmlFallbackFetch = (async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    })) as unknown as typeof fetch;

    expect(await probeRelaySupport("default", okFetch, loc)).toBe(true);
    expect(await probeRelaySupport("default", notFoundFetch, loc)).toBe(false);
    expect(await probeRelaySupport("default", htmlFallbackFetch, loc)).toBe(false);
    expect(
      await probeRelaySupport("default", okFetch, {
        protocol: "file:",
        origin: "null",
        pathname: "/tmp/index.html",
      }),
    ).toBe(false);
  });
});
