import { HeadingHold } from "./headingHold";
import {
  ACT_DIM,
  OBS_DIM,
  type PolicyConfigV1,
  type RemoteInputState,
  type RobotStateMode,
  type SoundTag,
} from "./types";

// Firmware constants mirrored from firmware/include/system_config.h & page_remote.h
export const MAX_VX_FWD = 0.35;
export const MAX_VX_BACK = 0.25;
export const MAX_VY = 0.3;
export const MAX_WZ = 1.0;
export const MAX_HEAD = 0.6;
export const TWIST_DEADZONE = 0.08;
export const TWIST_SNAP = 0.12;
export const RAMP_ACCEL_S = 1.0;
export const RAMP_STOP_S = 0.5;

export const FALL_GZ_MAX = -0.5;
export const FALL_CONFIRM_TICKS = 25; // 500 ms at 50 Hz
export const FALL_RECOVER_DELAY_MS = 1000;
export const RISE_DURATION_MS = 1200;
export const FALL_RECOVER_TIMEOUT_MS = 6000;
export const FALL_REARM_TILT_GZ = -0.9;
export const FALL_AWAIT_UPRIGHT_MS = 8000;
export const SKILL_MIN_STAND_MS = 1000;
export const PUSH_GYRO_THRESH_RAD_S = (300 * Math.PI) / 180;
export const PUSH_COOLDOWN_MS = 1500;

const HEAD_JOINT_SET = new Set([
  "neck_pitch",
  "head_pitch",
  "head_yaw",
  "head_roll",
]);

/** Forward speed asked for with the stick at `u`: 1 pushed all the way forward, -1 pulled all the way back. */
export function stickToVx(u: number): number {
  return u * (u < 0 ? MAX_VX_BACK : MAX_VX_FWD);
}

/** Mirror of `page_remote.h` / `remote_control.py` velocity ramp. */
export function rampValue(
  current: number,
  target: number,
  vmax: number,
  accelS: number,
  stopS: number,
  dt: number,
  snap = 0,
): number {
  if (current === target) return current;
  if (snap > 0 && target === 0 && Math.abs(current) < snap) return 0;
  const accelerating =
    Math.abs(target) > Math.abs(current) &&
    (current === 0 || (current > 0) === (target > 0));
  const rate = accelerating ? vmax / accelS : vmax / stopS;
  if (current < target) return Math.min(target, current + rate * dt);
  return Math.max(target, current - rate * dt);
}

/**
 * Mirror of `firmware/include/system_config.h` POLICY_ACTION_SCALE_STAND: standing runs a little below the
 * trained scale so that the robot does not rock at about 4 Hz (PITFALLS #101). Getting up is not scaled down.
 */
export const STAND_ACTION_SCALE = 0.8;

/** Mirror of `firmware/src/control/stand_walk.h` standWalkWantsWalk(). */
export function standWalkWantsWalk(
  walkingNow: boolean,
  standLock: boolean,
  cmdMag: number,
  standThreshold: number,
  walkEnter: number,
): boolean {
  if (standLock) return false;
  const enter = walkEnter > standThreshold ? walkEnter : standThreshold;
  return walkingNow ? cmdMag >= standThreshold : cmdMag >= enter;
}

/** Mirror of `firmware/src/control/mouth_policy.h` decideMouthState(). */
export function decideMouthOpen(
  recovering: boolean,
  awaitUpright: boolean,
  inSkill: boolean,
  inCustom: boolean,
  activeCfg: PolicyConfigV1,
  skillElapsedMs: number,
  remoteMouthFlag: boolean,
  rearmState: { required: boolean },
): boolean {
  if (recovering || awaitUpright || inCustom) {
    if (remoteMouthFlag) rearmState.required = true;
    return false;
  }
  if (inSkill) {
    if (remoteMouthFlag) rearmState.required = true;
    if (
      activeCfg.behavior.mouth_policy === "open_until_ms" &&
      skillElapsedMs < activeCfg.behavior.mouth_open_until_ms
    ) {
      return true;
    }
    return false;
  }
  if (!remoteMouthFlag) {
    rearmState.required = false;
    return false;
  }
  return !rearmState.required;
}

export interface FirmwareStepOutput {
  activeSlot: string;
  state: RobotStateMode;
  torqueEnabled: boolean;
  mouthOpen: boolean;
  obs: Float32Array;
  cmdVel: [number, number, number];
  soundEvents: SoundTag[];
  skipInference: boolean;
}

type SafetyMode = "NORMAL" | "FALLEN" | "RECOVERING" | "LIMP";
type PostureMode = "UP" | "SITTING" | "RISING_UP" | "SKILL" | "CUSTOM";
export interface FirmwareTuneParams {
  walk_scale: number;
  stand_scale: number;
  sitstand_scale: number;
  stand_threshold: number;
  head_lowpass: number;
  legs_lowpass: number;
  fall_gz_max: number;
  walk_p_gain: number;
  stand_p_gain: number;
}

export interface TimedPolicyStatus {
  slot: string;
  idx: number;
  startMs: number;
  durationMs: number;
  scale: number;
}

export type FirmwareEventCallback = (
  kind: number,
  a: number,
  b: number,
  c: number,
  d: number,
) => void;

/**
 * Pure TypeScript port of MiniDuck ESP32-S3 firmware 50 Hz control state machine
 * (`firmware/src/control/control.cpp` + `stand_walk.h` + `mouth_policy.h` +
 * `posture_watch.cpp` + `page_remote.h` ramp/deadzone).
 */
export class FirmwareController {
  private policies = new Map<string, PolicyConfigV1>();
  private jointLower = new Float64Array(ACT_DIM);
  private jointUpper = new Float64Array(ACT_DIM);

  private valVx = 0;
  private valVy = 0;
  private valWz = 0;
  private valHeadPitch = 0;
  private valHeadYaw = 0;

  private safety: SafetyMode = "NORMAL";
  private posture: PostureMode = "UP";
  private postureCmd: "NONE" | "SIT" | "RISE" = "NONE";
  private activeSlot = "standup";
  private heading = new HeadingHold();
  private customSlot: string | null = null;
  private timedRun: TimedPolicyStatus | null = null;
  private getupAttempts = 0;
  private onEvent: FirmwareEventCallback | null = null;

  private readonly defaultTune: FirmwareTuneParams;
  private tune: FirmwareTuneParams;
  private tuneOverrides = new Set<keyof FirmwareTuneParams>();

  private fallTicks = 0;
  private safetyMs = 0;
  private postureMs = 0;
  private standSinceMs = -SKILL_MIN_STAND_MS;
  private awaitUpright = false;
  private awaitUprightMs = 0;
  private postRecoverLock = false;
  private forceZeroCmd = false;
  private lastGz = -1.0;
  private lastPushMs = -PUSH_COOLDOWN_MS;
  private mouthRearm = { required: false };
  private mouthOpen = false;

  readonly lastAction = new Float32Array(ACT_DIM);
  private prevTarget = new Float64Array(ACT_DIM);
  private prevTargetValid = false;
  private prevJointVel = new Float32Array(ACT_DIM);
  private prevJointVelValid = false;
  private readonly obsBuf = new Float32Array(OBS_DIM);

  constructor(
    factoryConfigs: PolicyConfigV1[],
    jointLower: ArrayLike<number>,
    jointUpper: ArrayLike<number>,
  ) {
    for (const cfg of factoryConfigs) {
      this.policies.set(cfg.slot, cfg);
    }
    for (let i = 0; i < ACT_DIM; i++) {
      this.jointLower[i] = jointLower[i];
      this.jointUpper[i] = jointUpper[i];
    }
    const standCfg = this.policies.get("standup");
    const walkCfg = this.policies.get("velstand-flat");
    const sitCfg = this.policies.get("sitstand");
    this.defaultTune = {
      walk_scale: walkCfg?.action.scale ?? 0.25,
      stand_scale: STAND_ACTION_SCALE,
      sitstand_scale: sitCfg?.action.scale ?? 0.25,
      stand_threshold: walkCfg?.behavior.stand_exit_threshold ?? 0.05,
      head_lowpass: standCfg?.action.head_alpha ?? 0.5,
      legs_lowpass: standCfg?.action.legs_alpha ?? 0.7,
      fall_gz_max: FALL_GZ_MAX,
      walk_p_gain: 32.0,
      stand_p_gain: 32.0,
    };
    this.tune = { ...this.defaultTune };
  }

  setEventListener(cb: FirmwareEventCallback | null): void {
    this.onEvent = cb;
  }

  private emitEvent(kind: number, a = 0, b = 0, c = 0, d = 0): void {
    this.onEvent?.(kind, a, b, c, d);
  }

  getTune(): FirmwareTuneParams {
    return { ...this.tune };
  }

  setTune(patch: Partial<FirmwareTuneParams>): void {
    for (const key of Object.keys(patch) as Array<keyof FirmwareTuneParams>) {
      const val = patch[key];
      if (typeof val === "number" && Number.isFinite(val)) {
        this.tune[key] = val;
        if (Math.abs(val - this.defaultTune[key]) > 1e-4) {
          this.tuneOverrides.add(key);
        } else {
          this.tuneOverrides.delete(key);
        }
      }
    }
  }

  resetTune(): FirmwareTuneParams {
    this.tune = { ...this.defaultTune };
    this.tuneOverrides.clear();
    return this.getTune();
  }

  isTuneDeviated(): boolean {
    const keys: Array<keyof FirmwareTuneParams> = [
      "walk_scale",
      "stand_scale",
      "sitstand_scale",
      "walk_p_gain",
      "stand_p_gain",
    ];
    return keys.some((k) => Math.abs(this.tune[k] - this.defaultTune[k]) > 1e-4);
  }

  registerPolicy(cfg: PolicyConfigV1): void {
    this.policies.set(cfg.slot, cfg);
  }

  unregisterPolicy(slot: string): void {
    this.policies.delete(slot);
  }

  canStartSkill(nowMs: number): boolean {
    return (
      this.safety === "NORMAL" &&
      this.posture === "UP" &&
      !this.awaitUpright &&
      this.activeSlot === "standup" &&
      nowMs - this.standSinceMs >= SKILL_MIN_STAND_MS
    );
  }

  getTimedPolicyStatus(): TimedPolicyStatus | null {
    return this.timedRun ? { ...this.timedRun } : null;
  }

  startTimedPolicy(
    slot: string,
    idx: number,
    durationMs: number,
    scale: number,
    nowMs: number,
  ): boolean {
    if (!this.policies.has(slot) || !this.canStartSkill(nowMs)) return false;
    this.switchPolicy(slot, true);
    this.posture = "SKILL";
    this.postureCmd = "NONE";
    this.postureMs = nowMs;
    this.timedRun = { slot, idx, startMs: nowMs, durationMs, scale };
    this.emitEvent(14, idx, Math.max(1, Math.round(durationMs / 1000)), 0, 0);
    return true;
  }

  stopTimedPolicy(reason: 0 | 1 | 2 | 3, nowMs: number): boolean {
    if (!this.timedRun) return false;
    const ended = this.timedRun;
    this.timedRun = null;
    this.emitEvent(15, ended.idx, reason, 0, 0);
    if (reason !== 3 && this.posture === "SKILL") {
      this.posture = "UP";
      this.postureCmd = "NONE";
      this.switchPolicy("standup", true);
      this.postureMs = nowMs;
      this.standSinceMs = nowMs;
    }
    return true;
  }
  getPolicy(slot: string): PolicyConfigV1 | undefined {
    return this.policies.get(slot);
  }

  getActiveSlot(): string {
    return this.activeSlot;
  }

  getCustomSlot(): string | null {
    return this.customSlot;
  }

  reset(nowMs: number, initialMode: "standing" | "prone" = "standing"): void {
    this.valVx = 0;
    this.valVy = 0;
    this.valWz = 0;
    this.valHeadPitch = 0;
    this.valHeadYaw = 0;

    this.fallTicks = 0;
    this.safetyMs = nowMs;
    this.postureMs = nowMs;
    this.standSinceMs = nowMs - SKILL_MIN_STAND_MS;
    this.awaitUpright = false;
    this.awaitUprightMs = nowMs;
    this.postRecoverLock = false;
    this.forceZeroCmd = false;
    this.lastGz = initialMode === "prone" ? 1.0 : -1.0;
    this.lastPushMs = nowMs - PUSH_COOLDOWN_MS;
    this.mouthRearm.required = false;
    this.mouthOpen = false;
    this.timedRun = null;
    this.getupAttempts = 0;
    this.lastAction.fill(0);
    this.prevTargetValid = false;
    this.prevJointVel.fill(0);
    this.prevJointVelValid = false;
    this.heading = new HeadingHold();
    if (this.customSlot && this.policies.has(this.customSlot)) {
      this.safety = "NORMAL";
      this.posture = "CUSTOM";
      this.postureCmd = "NONE";
      this.activeSlot = this.customSlot;
      return;
    }

    this.posture = "UP";
    this.postureCmd = "NONE";
    this.safety = initialMode === "prone" ? "FALLEN" : "NORMAL";
    this.activeSlot = "standup";
  }

  setCustomPolicy(slot: string | null, nowMs: number): void {
    this.customSlot = slot;
    if (slot && this.policies.has(slot)) {
      this.safety = "NORMAL";
      this.posture = "CUSTOM";
      this.postureCmd = "NONE";
      this.awaitUpright = false;
      this.postRecoverLock = false;
      this.forceZeroCmd = false;
      this.switchPolicy(slot, true);
      this.postureMs = nowMs;
    } else {
      this.posture = "UP";
      this.postureCmd = "NONE";
      this.safety = "NORMAL";
      this.switchPolicy("standup", true);
      this.standSinceMs = nowMs - SKILL_MIN_STAND_MS;
    }
  }

  hardStop(): void {
    this.valVx = 0;
    this.valVy = 0;
    this.valWz = 0;
  }

  private switchPolicy(slot: string, resetFeedback: boolean): boolean {
    if (!this.policies.has(slot)) return false;
    this.activeSlot = slot;
    if (resetFeedback) {
      this.prevTargetValid = false;
      this.lastAction.fill(0);
    }
    return true;
  }

  private enterFallen(nowMs: number, sounds: SoundTag[], reason = 1): void {
    if (this.timedRun) {
      this.stopTimedPolicy(3, nowMs);
    }
    this.safety = "FALLEN";
    this.safetyMs = nowMs;
    this.fallTicks = 0;
    this.awaitUpright = false;
    this.postRecoverLock = false;
    this.forceZeroCmd = false;
    this.mouthOpen = false;
    if (this.posture !== "CUSTOM") {
      this.posture = "UP";
      this.postureCmd = "NONE";
    }
    this.prevTargetValid = false;
    this.lastAction.fill(0);
    this.emitEvent(5, reason, Math.round(this.lastGz * 1000), 0, 0);
    sounds.push("alarm");
  }

  private currentModeLabel(): RobotStateMode {
    if (this.safety === "LIMP") return "LIMP";
    if (this.safety === "FALLEN") return "FALLEN";
    if (this.safety === "RECOVERING") return "RECOVERING";
    if (this.posture === "CUSTOM") return "CUSTOM_POLICY";
    if (this.posture === "SKILL") return "SKILL";
    if (this.posture === "SITTING") return "SITTING";
    if (this.posture === "RISING_UP") return "RISING_UP";
    return this.activeSlot === "velstand-flat" ? "WALKING" : "STANDING";
  }

  prepareStep(
    nowMs: number,
    dtS: number,
    gyro: readonly [number, number, number],
    projGravity: readonly [number, number, number],
    jointPos: ArrayLike<number>,
    jointVel: ArrayLike<number>,
    remote: RemoteInputState,
  ): FirmwareStepOutput {
    const sounds: SoundTag[] = [];
    const gz = projGravity[2];
    this.lastGz = gz;

    // 1. Ramp remote commands identically to page_remote.h
    this.valVx = rampValue(
      this.valVx,
      remote.vxTarget,
      MAX_VX_FWD,
      RAMP_ACCEL_S,
      RAMP_STOP_S,
      dtS,
      TWIST_SNAP,
    );
    this.valVy = rampValue(
      this.valVy,
      remote.vyTarget,
      MAX_VY,
      RAMP_ACCEL_S,
      RAMP_STOP_S,
      dtS,
      TWIST_SNAP,
    );
    this.valWz = rampValue(
      this.valWz,
      remote.wzTarget,
      MAX_WZ,
      RAMP_ACCEL_S,
      RAMP_STOP_S,
      dtS,
      TWIST_SNAP,
    );
    this.valHeadPitch = rampValue(
      this.valHeadPitch,
      remote.headPitchTarget,
      MAX_HEAD,
      RAMP_ACCEL_S,
      RAMP_STOP_S,
      dtS,
    );
    this.valHeadYaw = rampValue(
      this.valHeadYaw,
      remote.headYawTarget,
      MAX_HEAD,
      RAMP_ACCEL_S,
      RAMP_STOP_S,
      dtS,
    );

    const twistMagRaw = Math.hypot(this.valVx, this.valVy, this.valWz);
    const liveTwist = twistMagRaw >= TWIST_DEADZONE;
    const cmdVx = liveTwist ? this.valVx : 0;
    const cmdVy = liveTwist ? this.valVy : 0;
    const cmdWz = liveTwist ? this.valWz : 0;

    // 2. Manual Limp / Start toggle
    if (remote.limpRequested) {
      if (this.safety !== "LIMP") {
        this.safety = "LIMP";
        this.safetyMs = nowMs;
        this.prevTargetValid = false;
        this.lastAction.fill(0);
      }
      this.mouthOpen = false;
      this.assembleObs(
        nowMs,
        gyro,
        projGravity,
        jointPos,
        jointVel,
        [0, 0, 0],
        0,
        0,
        remote.sitRequested,
      );
      return {
        activeSlot: this.activeSlot,
        state: "LIMP",
        torqueEnabled: false,
        mouthOpen: false,
        obs: this.obsBuf,
        cmdVel: [0, 0, 0],
        soundEvents: sounds,
        skipInference: true,
      };
    } else if (this.safety === "LIMP") {
      if (gz > this.tune.fall_gz_max && this.posture !== "CUSTOM") {
        this.safety = "RECOVERING";
        this.safetyMs = nowMs;
        this.forceZeroCmd = true;
        this.getupAttempts++;
        this.emitEvent(6, this.getupAttempts, 0, 0, 0);
        this.switchPolicy("standup", true);
      } else {
        this.safety = "NORMAL";
        this.switchPolicy(
          this.posture === "CUSTOM" && this.customSlot
            ? this.customSlot
            : "standup",
          true,
        );
        this.standSinceMs = nowMs - SKILL_MIN_STAND_MS;
        sounds.push("greet");
      }
    }

    // 3. Fallen limp hold -> auto get-up after FALL_RECOVER_DELAY_MS
    if (this.safety === "FALLEN") {
      if (nowMs - this.safetyMs >= FALL_RECOVER_DELAY_MS) {
        this.safety = "RECOVERING";
        this.safetyMs = nowMs;
        this.forceZeroCmd = true;
        this.getupAttempts++;
        this.emitEvent(6, this.getupAttempts, 0, 0, 0);
        this.switchPolicy("standup", true);
      } else {
        this.assembleObs(
          nowMs,
          gyro,
          projGravity,
          jointPos,
          jointVel,
          [0, 0, 0],
          0,
          0,
          remote.sitRequested,
        );
        return {
          activeSlot: this.activeSlot,
          state: "FALLEN",
          torqueEnabled: false,
          mouthOpen: false,
          obs: this.obsBuf,
          cmdVel: [0, 0, 0],
          soundEvents: sounds,
          skipInference: true,
        };
      }
    }

    const curCfg = this.policies.get(this.activeSlot)!;

    // 4. Fall detection & recovery state machine
    const fallReflexArmed =
      this.posture === "UP" ||
      (this.posture === "SKILL" && !curCfg.behavior.disable_fall_reflex);

    if (this.safety === "NORMAL" && fallReflexArmed) {
      if (this.awaitUpright) {
        if (gz <= FALL_REARM_TILT_GZ) {
          this.awaitUpright = false;
          this.fallTicks = 0;
          this.postRecoverLock = false;
          this.postureMs = nowMs;
          sounds.push("greet");
        } else if (nowMs - this.awaitUprightMs >= FALL_AWAIT_UPRIGHT_MS) {
          this.enterFallen(nowMs, sounds, 6);
        }
      } else if (gz > this.tune.fall_gz_max) {
        if (++this.fallTicks >= FALL_CONFIRM_TICKS) {
          this.enterFallen(nowMs, sounds, 1);
        }
      } else {
        this.fallTicks = 0;
      }
    } else if (
      this.safety === "RECOVERING" &&
      nowMs - this.safetyMs >= RISE_DURATION_MS
    ) {
      const upright = gz <= FALL_REARM_TILT_GZ;
      const timeout = nowMs - this.safetyMs >= FALL_RECOVER_TIMEOUT_MS;
      if (upright || timeout) {
        const elapsedCs = Math.round((nowMs - this.safetyMs) / 10);
        this.emitEvent(7, upright ? 1 : 0, Math.round(gz * 1000), elapsedCs, 0);
        if (!upright && gz > this.tune.fall_gz_max) {
          this.enterFallen(nowMs, sounds, 5);
        } else {
          this.switchPolicy("standup", true);
          this.forceZeroCmd = false;
          this.postRecoverLock = true;
          this.awaitUpright = true;
          this.awaitUprightMs = nowMs;
          this.safety = "NORMAL";
          this.posture = "UP";
          this.postureCmd = "NONE";
          this.getupAttempts = 0;
        }
      }
    }
    // Re-read safety after helper call (avoids TS control-flow narrowing false positive)
    const safetyAfterFall = this.safety as SafetyMode;
    if (safetyAfterFall === "FALLEN") {
      this.assembleObs(
        nowMs,
        gyro,
        projGravity,
        jointPos,
        jointVel,
        [0, 0, 0],
        0,
        0,
        remote.sitRequested,
      );
      return {
        activeSlot: this.activeSlot,
        state: "FALLEN",
        torqueEnabled: false,
        mouthOpen: false,
        obs: this.obsBuf,
        cmdVel: [0, 0, 0],
        soundEvents: sounds,
        skipInference: true,
      };
    }

    // 5. Push detection (posture_watch.cpp: body gyro > 300 deg/s while standing/walking)
    if (
      this.safety === "NORMAL" &&
      this.posture === "UP" &&
      nowMs - this.lastPushMs >= PUSH_COOLDOWN_MS
    ) {
      const gMag = Math.hypot(gyro[0], gyro[1], gyro[2]);
      if (gMag > PUSH_GYRO_THRESH_RAD_S) {
        this.lastPushMs = nowMs;
        sounds.push("alarm");
      }
    }

    // 6. Factory posture / one-shot skill / stand-walk transitions
    if (this.posture !== "CUSTOM") {
      if (this.posture === "SKILL") {
        if (this.timedRun) {
          if (
            this.safety === "NORMAL" &&
            nowMs - this.timedRun.startMs >= this.timedRun.durationMs
          ) {
            const endedIdx = this.timedRun.idx;
            this.timedRun = null;
            this.emitEvent(15, endedIdx, 0, 0, 0);
            this.posture = "UP";
            if (this.lastGz > this.tune.fall_gz_max) {
              this.enterFallen(nowMs, sounds, 7);
            } else {
              this.switchPolicy("standup", true);
              this.postRecoverLock = true;
              this.awaitUpright = true;
              this.awaitUprightMs = nowMs;
              this.postureMs = nowMs;
              this.standSinceMs = nowMs;
            }
          }
        } else {
          const dur = curCfg.behavior.duration_ms;
          if (this.safety === "NORMAL" && dur > 0 && nowMs - this.postureMs >= dur) {
            this.posture = "UP";
            if (this.lastGz > this.tune.fall_gz_max) {
              this.enterFallen(nowMs, sounds, 7);
            } else {
              this.switchPolicy("standup", true);
              this.postRecoverLock = true;
              this.awaitUpright = true;
              this.awaitUprightMs = nowMs;
              this.postureMs = nowMs;
              this.standSinceMs = nowMs;
            }
          }
        }
      } else if (
        remote.pendingSkillSlot &&
        this.safety === "NORMAL" &&
        this.posture === "UP" &&
        !this.awaitUpright &&
        this.activeSlot === "standup" &&
        nowMs - this.standSinceMs >= SKILL_MIN_STAND_MS
      ) {
        const reqCfg = this.policies.get(remote.pendingSkillSlot);
        if (reqCfg && reqCfg.behavior.duration_ms > 0) {
          this.switchPolicy(reqCfg.slot, true);
          this.posture = "SKILL";
          this.postureCmd = "NONE";
          this.postureMs = nowMs;
          if (reqCfg.slot === "ground-pick") sounds.push("peck");
          else if (reqCfg.slot === "roulade") sounds.push("wheee");
          else if (reqCfg.slot === "ball-kick") sounds.push("chirp");
        }
      }

      if (
        this.safety === "NORMAL" &&
        this.posture === "UP" &&
        !this.awaitUpright &&
        remote.sitRequested
      ) {
        if (this.switchPolicy("sitstand", true)) {
          this.posture = "SITTING";
          this.postureCmd = "SIT";
          this.postureMs = nowMs;
          sounds.push("coo");
        }
      } else if (
        this.safety === "NORMAL" &&
        this.posture === "SITTING" &&
        !remote.sitRequested
      ) {
        this.posture = "RISING_UP";
        this.postureCmd = "RISE";
        this.postureMs = nowMs;
        sounds.push("chirp");
      }
      if (
        this.posture === "RISING_UP" &&
        nowMs - this.postureMs >= RISE_DURATION_MS
      ) {
        this.switchPolicy("standup", true);
        this.posture = "UP";
        this.postureCmd = "NONE";
        this.postureMs = nowMs;
        this.standSinceMs = nowMs;
      }

      if (this.safety === "NORMAL" && this.posture === "UP") {
        const walkCfg = this.policies.get("velstand-flat");
        const standThr = this.tuneOverrides.has("stand_threshold")
          ? this.tune.stand_threshold
          : (walkCfg?.behavior.stand_exit_threshold ?? 0.05);
        const walkEnter = Math.max(
          walkCfg?.behavior.walk_enter_threshold ?? 0.08,
          standThr + 0.03,
        );
        const cmdMag = Math.hypot(cmdVx, cmdVy, cmdWz);
        const wantWalk = standWalkWantsWalk(
          this.activeSlot === "velstand-flat",
          this.postRecoverLock,
          cmdMag,
          standThr,
          walkEnter,
        );
        const wantSlot = wantWalk ? "velstand-flat" : "standup";
        if (wantSlot !== this.activeSlot) {
          this.switchPolicy(wantSlot, false);
          if (wantSlot === "standup") this.standSinceMs = nowMs;
        }
      }
    }

    // 7. Mouth state decision (mouth_policy.h)
    const activeCfg = this.policies.get(this.activeSlot)!;
    const prevMouth = this.mouthOpen;
    this.mouthOpen = decideMouthOpen(
      this.safety === "RECOVERING",
      this.awaitUpright,
      this.posture === "SKILL",
      this.posture === "CUSTOM",
      activeCfg,
      nowMs - this.postureMs,
      remote.mouthRequested,
      this.mouthRearm,
    );
    if (this.mouthOpen && !prevMouth && this.posture !== "SKILL") {
      sounds.push("chirp");
    }

    // 8. Assemble 61D observation. Heading hold steers for the policy only: standing or walking goes by the user's command.
    const straight =
      this.activeSlot === "velstand-flat" &&
      this.posture === "UP" &&
      this.safety === "NORMAL" &&
      !this.awaitUpright &&
      !this.postRecoverLock &&
      cmdWz === 0 &&
      (cmdVx !== 0 || cmdVy !== 0);
    const steer = this.heading.update(straight, gyro, projGravity, dtS);
    this.assembleObs(
      nowMs,
      gyro,
      projGravity,
      jointPos,
      jointVel,
      [cmdVx, cmdVy, cmdWz + steer],
      this.valHeadPitch,
      this.valHeadYaw,
      remote.sitRequested,
    );

    return {
      activeSlot: this.activeSlot,
      state: this.currentModeLabel(),
      torqueEnabled: true,
      mouthOpen: this.mouthOpen,
      obs: this.obsBuf,
      cmdVel: [cmdVx, cmdVy, cmdWz],
      soundEvents: sounds,
      skipInference: false,
    };
  }

  private assembleObs(
    nowMs: number,
    gyro: readonly [number, number, number],
    projGravity: readonly [number, number, number],
    jointPos: ArrayLike<number>,
    jointVel: ArrayLike<number>,
    cmdVel: readonly [number, number, number],
    headPitch: number,
    headYaw: number,
    sitRequested: boolean,
  ): void {
    const cfg = this.policies.get(this.activeSlot)!;
    const obs = this.obsBuf;
    obs.fill(0);

    obs[0] = gyro[0];
    obs[1] = gyro[1];
    obs[2] = gyro[2];
    obs[3] = projGravity[0];
    obs[4] = projGravity[1];
    obs[5] = projGravity[2];

    const defPose = cfg.default_joint_pos;
    for (let i = 0; i < ACT_DIM; i++) {
      obs[6 + i] = jointPos[i] - defPose[i];
    }

    const jvelSeg = cfg.obs_layout.find((s) => s.name === "joint_vel");
    const usePrevVel = jvelSeg?.source === "previous" && this.prevJointVelValid;
    for (let i = 0; i < ACT_DIM; i++) {
      obs[20 + i] = usePrevVel ? this.prevJointVel[i] : jointVel[i];
      this.prevJointVel[i] = jointVel[i];
    }
    this.prevJointVelValid = true;

    for (let i = 0; i < ACT_DIM; i++) {
      obs[34 + i] = this.lastAction[i];
    }

    const mode = cfg.behavior.command_mode;
    if (this.forceZeroCmd || this.postureCmd === "RISE") {
      // Zero command
    } else if (this.postureCmd === "SIT") {
      obs[48] = 1.0;
    } else if (this.posture === "SKILL") {
      if (mode === "phase_cycle" && cfg.behavior.phase_period_ms > 0) {
        const elapsed = Math.max(0, nowMs - this.postureMs);
        const phase =
          2 * Math.PI * Math.min(elapsed / cfg.behavior.phase_period_ms, 1.0);
        obs[48] = Math.cos(phase);
        obs[49] = Math.sin(phase);
      }
    } else if (this.posture === "CUSTOM") {
      if (mode === "walk" || mode === "custom") {
        obs[48] = cmdVel[0];
        obs[49] = cmdVel[1];
        obs[50] = cmdVel[2];
        obs[52] = headPitch;
        obs[53] = headYaw;
      } else if (mode === "sitstand") {
        obs[48] = sitRequested ? 1.0 : 0.0;
      } else if (mode === "phase_cycle" && cfg.behavior.phase_period_ms > 0) {
        const elapsed = (nowMs - this.postureMs) % cfg.behavior.phase_period_ms;
        const phase = (2 * Math.PI * elapsed) / cfg.behavior.phase_period_ms;
        obs[48] = Math.cos(phase);
        obs[49] = Math.sin(phase);
      }
    } else {
      obs[48] = cmdVel[0];
      obs[49] = cmdVel[1];
      obs[50] = cmdVel[2];
      obs[52] = headPitch;
      obs[53] = headYaw;
    }
  }

  applyAction(rawAction: ArrayLike<number>, outTarget: Float64Array): void {
    const cfg = this.policies.get(this.activeSlot)!;
    const defPose = cfg.default_joint_pos;
    let scale = cfg.action.scale;
    if (this.timedRun && this.posture === "SKILL") {
      scale = cfg.action.scale * this.timedRun.scale;
    } else if (this.activeSlot === "velstand-flat" && this.tuneOverrides.has("walk_scale")) {
      scale = this.tune.walk_scale;
    } else if (this.activeSlot === "standup" && this.safety !== "RECOVERING") {
      scale = this.tune.stand_scale;
    } else if (this.activeSlot === "sitstand" && this.tuneOverrides.has("sitstand_scale")) {
      scale = this.tune.sitstand_scale;
    }
    const legsAlpha = this.tuneOverrides.has("legs_lowpass")
      ? this.tune.legs_lowpass
      : cfg.action.legs_alpha;
    const headAlpha = this.tuneOverrides.has("head_lowpass")
      ? this.tune.head_lowpass
      : cfg.action.head_alpha;
    const limit = cfg.action.limit_joint_targets;
    for (let i = 0; i < ACT_DIM; i++) {
      const a = rawAction[i];
      this.lastAction[i] = a;
      let t = defPose[i] + a * scale;
      if (this.prevTargetValid) {
        const alpha = HEAD_JOINT_SET.has(cfg.joint_names[i])
          ? headAlpha
          : legsAlpha;
        t = alpha * t + (1 - alpha) * this.prevTarget[i];
      }
      this.prevTarget[i] = t;
      if (limit) {
        if (t < this.jointLower[i]) t = this.jointLower[i];
        else if (t > this.jointUpper[i]) t = this.jointUpper[i];
      }
      outTarget[i] = t;
    }
    this.prevTargetValid = true;
  }
}
