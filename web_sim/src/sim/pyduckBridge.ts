/**
 * Pure TypeScript MiniDuck firmware binary + HTTP protocol bridge for `pyduck`.
 *
 * Implements exact wire compatibility with `firmware/tools/protocol.py`:
 *   - Binary WS packets: TIME, STAT->SSTA(v2 256B), DCMD, CCMD->CPOS,
 *     TGET/TCMD, DGET->DSTA, EGET->ELOG, PCMD->PRSP, SCFG.
 *   - HTTP REST RPC: GET /fs, POST /fs/upload, POST /fs/delete, POST /fs/restore,
 *     POST /reboot, GET /status, POST /play.
 */

import { isQuackName } from "../dance/boardName";
import {
  type FirmwareController,
  type FirmwareTuneParams,
  MAX_HEAD,
  MAX_VX_BACK,
  MAX_VX_FWD,
  MAX_VY,
  MAX_WZ,
} from "./firmwareController";
import { type MdpPolicy, parseMdpBlob, selftestMdp } from "./mdpPolicy";
import { configFromMdp } from "./policyConfig";
import {
  ACT_DIM,
  OBS_DIM,
  POLICY_CORE_SLOTS,
  type PolicyConfigV1,
  type RemoteInputState,
  type RobotStateMode,
  type SoundTag,
  type TelemetrySnapshot,
} from "./types";

const PROTO_VERSION = 1;
const FIRMWARE_CODE = 1000; // 1.0.0
const POLICY_MAX_TOTAL = 12;
// Maps canonical 14-joint policy order -> firmware servo IDs (1..14); ID 15 = mouth
const POLICY_JOINT_IDS = [10, 9, 8, 7, 6, 11, 12, 13, 14, 5, 4, 3, 2, 1] as const;

const TUNE_KEYS: ReadonlyArray<keyof FirmwareTuneParams> = [
  "walk_scale",
  "stand_scale",
  "sitstand_scale",
  "stand_threshold",
  "head_lowpass",
  "legs_lowpass",
  "fall_gz_max",
  "walk_p_gain",
  "stand_p_gain",
];

const SKILL_BY_CODE: Record<number, string> = {
  3: "ground-pick",
  4: "ball-kick",
  5: "roulade",
};

const POLICY_NAME_RE = /^[A-Za-z0-9_-]{2,15}$/;
const VALID_SOUNDS: readonly SoundTag[] = [
  "alarm",
  "greet",
  "inquire",
  "peck",
  "chirp",
  "coo",
  "wheee",
];
const DCMD_TIMEOUT_MS = 500;
const EVENT_RING_CAP = 256;

export interface SimBridgeHost {
  getHardwareId(): string;
  getSimTimeMs(): number;
  getFirmware(): FirmwareController;
  getSnapshot(): TelemetrySnapshot | null;
  getHeadImu(): {
    gravityMg: [number, number, number];
    gyroRadS: [number, number, number];
  };
  measureTof(): { mm: number; valid: boolean };
  getServoDiagnosticsData(): {
    busVoltage: number;
    currentsMa: number[];
    peakMa: number[];
    voltageHistory: number[];
  };
  hardStop(): void;
  reset(mode?: "standing" | "prone"): void;
  registerMdpPolicy(slot: string, mdp: MdpPolicy, cfg: PolicyConfigV1): void;
  unregisterMdpPolicy(slot: string): void;
  playSound(tag: SoundTag): void;
  onSkillRequested?(slot: string): void;
  onToast?(msg: string, level?: "info" | "warn" | "error"): void;
}

export interface HttpRpcRequest {
  id: string;
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  bodyBase64?: string;
}

export interface HttpRpcResponse {
  status: number;
  body: Record<string, unknown>;
}

interface EventRecord {
  seq: number;
  uptimeMs: number;
  kind: number;
  a: number;
  b: number;
  c: number;
  d: number;
}

interface RegistryEntry {
  idx: number;
  name: string;
  slotKey: string;
  source: 1 | 2; // 1 = uploaded, 2 = factory
  obsDim: number;
  actDim: number;
}

function readMagic(bytes: Uint8Array): string {
  return String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
}

function writeAscii(dst: Uint8Array, offset: number, text: string, maxLen: number): void {
  dst.fill(0, offset, offset + maxLen);
  const n = Math.min(text.length, maxLen);
  for (let i = 0; i < n; i++) {
    dst[offset + i] = text.charCodeAt(i) & 0x7f;
  }
}

function readAsciiZ(src: Uint8Array, offset: number, maxLen: number): string {
  let out = "";
  for (let i = 0; i < maxLen; i++) {
    const ch = src[offset + i];
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

function decodeBase64(b64: string): Uint8Array {
  if (typeof Buffer !== "undefined") {
    return new Uint8Array(Buffer.from(b64, "base64"));
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function mapStateMode(mode: RobotStateMode, hasTimedRun: boolean): number {
  if (hasTimedRun && mode === "SKILL") return 11;
  switch (mode) {
    case "RISING_UP":
      return 1; // STANDING_UP
    case "STANDING":
      return 2;
    case "WALKING":
      return 3;
    case "SITTING":
      return 4;
    case "FALLEN":
      return 5;
    case "RECOVERING":
      return 6; // GETTING_UP
    case "LIMP":
      return 7;
    case "SKILL":
    case "CUSTOM_POLICY":
      return 11; // SKILL
    default:
      return 2;
  }
}

export class PyduckSimBridge {
  private readonly host: SimBridgeHost;
  private readonly remote: RemoteInputState;

  private bootSeq = 1;
  private eventSeq = 0;
  private readonly events: EventRecord[] = [];
  private readonly uploadedFiles = new Map<string, Uint8Array>(); // path e.g. "/policy/foo.mdp"
  private readonly customRegistry = new Map<number, RegistryEntry>(); // idx 6..11

  private dcmdActive = false;
  private lastDcmdWallMs = 0;
  private prevSkillCode = 0;
  private lastDcmdTwist: [number, number, number] = [0, 0, 0];

  constructor(host: SimBridgeHost, remote: RemoteInputState) {
    this.host = host;
    this.remote = remote;

    this.host.getFirmware().setEventListener((kind, a, b, c, d) => {
      this.recordEvent(kind, a, b, c, d);
    });
    // Record initial BOOT event (kind=1, reason=1 power-on, fw=120, servo=1 hd1910)
    this.recordEvent(1, 1, FIRMWARE_CODE, 0, 1);
  }

  recordEvent(kind: number, a = 0, b = 0, c = 0, d = 0): void {
    this.eventSeq++;
    const rec: EventRecord = {
      seq: this.eventSeq,
      uptimeMs: Math.max(0, Math.round(this.host.getSimTimeMs())),
      kind: kind & 0xff,
      a: a & 0xff,
      b: clamp(Math.round(b), -32768, 32767),
      c: clamp(Math.round(c), -32768, 32767),
      d: d & 0xff,
    };
    this.events.push(rec);
    if (this.events.length > EVENT_RING_CAP) {
      this.events.shift();
    }
  }

  /**
   * Call periodically (e.g. each animation / control tick) to enforce firmware's
   * 500 ms DCMD twist freshness timeout while preserving latched `sitRequested`.
   */
  tickWatchdog(nowWallMs: number): void {
    if (this.dcmdActive && nowWallMs - this.lastDcmdWallMs > DCMD_TIMEOUT_MS) {
      this.dcmdActive = false;
      this.prevSkillCode = 0;
      this.lastDcmdTwist = [0, 0, 0];
      this.remote.vxTarget = 0;
      this.remote.vyTarget = 0;
      this.remote.wzTarget = 0;
      this.remote.headPitchTarget = 0;
      this.remote.headYawTarget = 0;
    }
  }

  isDcmdActive(): boolean {
    return this.dcmdActive;
  }

  /**
   * Handle one raw firmware binary packet from a `pyduck` client.
   * Returns reply bytes if this packet produces a response, or `null` for fire-and-forget.
   */
  handleBinaryPacket(packet: Uint8Array, nowWallMs = Date.now()): Uint8Array | null {
    if (packet.byteLength < 8) return null;
    const magic = readMagic(packet);
    const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
    const seq = view.getUint16(6, true);

    switch (magic) {
      case "TIME":
        return this.handleTime(view);
      case "STAT":
        return this.buildSsta(seq);
      case "DCMD":
        this.handleDcmd(view, nowWallMs);
        return null;
      case "CCMD":
        return this.handleCcmd(view, seq);
      case "TGET":
        return this.buildTunePacket(seq);
      case "TCMD":
        return this.handleTcmd(view, seq);
      case "DGET":
        return this.buildDsta(seq);
      case "EGET":
        return this.handleEget(view, seq);
      case "PCMD":
        return this.handlePcmd(packet, view, seq);
      case "SCFG":
        return this.buildScfg(seq);
      default:
        return null;
    }
  }

  private handleTime(view: DataView): null {
    if (view.byteLength < 12) return null;
    const unixSec = view.getUint32(8, true);
    const hi = (unixSec >>> 16) & 0xffff;
    const lo = unixSec & 0xffff;
    // Signed int16 packing in EVENT_FMT matches protocol.py: ((b & 0xFFFF) << 16) | (c & 0xFFFF)
    const bSigned = hi >= 0x8000 ? hi - 0x10000 : hi;
    const cSigned = lo >= 0x8000 ? lo - 0x10000 : lo;
    this.recordEvent(2, 0, bSigned, cSigned, 0);
    return null;
  }

  private resolvePolicyIndex(activeSlot: string): number {
    const coreIdx = (POLICY_CORE_SLOTS as readonly string[]).indexOf(activeSlot);
    if (coreIdx >= 0) return coreIdx;
    for (const [idx, entry] of this.customRegistry.entries()) {
      if (entry.slotKey === activeSlot) return idx;
    }
    return 0;
  }

  private buildSsta(seq: number): Uint8Array {
    const out = new Uint8Array(256);
    const view = new DataView(out.buffer);
    const snap = this.host.getSnapshot();
    const fw = this.host.getFirmware();
    const timed = fw.getTimedPolicyStatus();

    const stateMode: RobotStateMode = snap?.state ?? "STANDING";
    const stateCode = mapStateMode(stateMode, timed !== null);
    const activeSlot = snap?.activeSlot ?? fw.getActiveSlot();
    const policyIdx = timed ? timed.idx : this.resolvePolicyIndex(activeSlot);

    // Flags: policies_ok(0x01) | body_imu(0x02) | head_imu(0x04) | voice(0x08) |
    //        battery(0x20) | direction_ok(0x40) | all_servos(0x80), plus writable(0x10) in LIMP
    let flags = 0x01 | 0x02 | 0x04 | 0x08 | 0x20 | 0x40 | 0x80;
    if (stateCode === 0 || stateCode === 7) flags |= 0x10;
    const flags2 = fw.isTuneDeviated() ? 0x01 : 0x00;

    writeAscii(out, 0, "SSTA", 4);
    view.setUint16(4, PROTO_VERSION, true);
    view.setUint16(6, seq, true);
    view.setUint32(8, Math.max(0, Math.round(this.host.getSimTimeMs())), true);
    view.setUint16(12, FIRMWARE_CODE, true);
    view.setUint8(14, stateCode);
    view.setUint8(15, policyIdx);
    view.setUint8(16, 1); // hd1910
    view.setUint8(17, 15); // 15 servos online
    view.setUint8(18, flags);
    view.setUint8(19, 0); // wifi_stations
    view.setUint16(20, Math.round((snap?.busVoltage ?? 6.0) * 1000), true);
    view.setUint16(22, 500, true); // 50.0 Hz

    const grav = snap?.projGravity ?? [0, 0, -1];
    const gyro = snap?.gyro ?? [0, 0, 0];
    view.setFloat32(24, grav[0], true);
    view.setFloat32(28, grav[1], true);
    view.setFloat32(32, grav[2], true);
    view.setFloat32(36, gyro[0], true);
    view.setFloat32(40, gyro[1], true);
    view.setFloat32(44, gyro[2], true);

    // joint[16] @48, target[16] @112 indexed by servo ID 1..15 (0 unused)
    if (snap) {
      for (let i = 0; i < ACT_DIM; i++) {
        const sid = POLICY_JOINT_IDS[i];
        view.setFloat32(48 + sid * 4, snap.jointPos[i], true);
        view.setFloat32(112 + sid * 4, snap.jointTarget[i], true);
      }
      const mouthRad = snap.mouthOpen ? 0.55 : 0.0;
      view.setFloat32(48 + 15 * 4, mouthRad, true);
      view.setFloat32(112 + 15 * 4, mouthRad, true);
    }

    const cmd = snap?.cmdVel ?? this.lastDcmdTwist;
    view.setFloat32(176, cmd[0], true);
    view.setFloat32(180, cmd[1], true);
    view.setFloat32(184, cmd[2], true);

    writeAscii(out, 188, this.host.getHardwareId(), 24);
    view.setUint8(212, 2); // standup factory
    view.setUint8(213, 2); // walk factory
    view.setUint8(214, 2); // sitstand factory
    view.setUint8(215, 27); // sounds_loaded
    view.setUint32(216, 0, true); // record_file_bytes
    view.setUint16(220, 0, true); // record_motion_s
    view.setUint16(222, this.bootSeq & 0xffff, true);

    // v2 extension (@224..@255)
    const tof = this.host.measureTof();
    const headImu = this.host.getHeadImu();
    view.setInt16(224, tof.valid ? tof.mm : -1, true);
    view.setUint8(226, tof.valid ? 1 : 0);
    view.setUint8(227, flags2);
    view.setFloat32(228, headImu.gravityMg[0], true);
    view.setFloat32(232, headImu.gravityMg[1], true);
    view.setFloat32(236, headImu.gravityMg[2], true);
    view.setFloat32(240, headImu.gyroRadS[0], true);
    view.setFloat32(244, headImu.gyroRadS[1], true);
    view.setFloat32(248, headImu.gyroRadS[2], true);
    return out;
  }

  private handleDcmd(view: DataView, nowWallMs: number): void {
    if (view.byteLength < 64) return;
    const skillCode = view.getUint8(8);
    const flags = view.getUint8(9);
    const vx = clamp(view.getFloat32(12, true), -MAX_VX_BACK, MAX_VX_FWD);
    const vy = clamp(view.getFloat32(16, true), -MAX_VY, MAX_VY);
    const wz = clamp(view.getFloat32(20, true), -MAX_WZ, MAX_WZ);
    const headPitch = clamp(view.getFloat32(28, true), -MAX_HEAD, MAX_HEAD);
    const headYaw = clamp(view.getFloat32(32, true), -MAX_HEAD, MAX_HEAD);

    const sit = (flags & 0x01) !== 0;
    const mouth = (flags & 0x02) !== 0;

    // Firmware rule: non-zero motion command interrupts a running PCMD custom policy
    const fw = this.host.getFirmware();
    if (
      fw.getTimedPolicyStatus() !== null &&
      (Math.hypot(vx, vy, wz) > 1e-3 || sit || skillCode !== 0)
    ) {
      fw.stopTimedPolicy(2, this.host.getSimTimeMs());
    }

    this.dcmdActive = true;
    this.lastDcmdWallMs = nowWallMs;
    this.lastDcmdTwist = [vx, vy, wz];
    this.remote.vxTarget = vx;
    this.remote.vyTarget = vy;
    this.remote.wzTarget = wz;
    this.remote.headPitchTarget = headPitch;
    this.remote.headYawTarget = headYaw;
    this.remote.sitRequested = sit;
    this.remote.mouthRequested = mouth;

    // Rising-edge skill trigger (matches firmware DCMD.skill edge semantics)
    if (skillCode !== 0 && this.prevSkillCode === 0) {
      const slot = SKILL_BY_CODE[skillCode];
      if (slot) {
        this.remote.pendingSkillSlot = slot;
        this.host.onSkillRequested?.(slot);
      }
    }
    this.prevSkillCode = skillCode;
  }

  private handleCcmd(view: DataView, seq: number): Uint8Array {
    const cmd = view.byteLength >= 9 ? view.getUint8(8) : 3;
    const fw = this.host.getFirmware();

    if (cmd === 8) {
      // CMD_LIMP
      this.remote.limpRequested = true;
      this.remote.vxTarget = 0;
      this.remote.vyTarget = 0;
      this.remote.wzTarget = 0;
      this.host.hardStop();
      this.recordEvent(4, 0, 0, 0, 0); // CONTROL_HALT
    } else if (cmd === 9) {
      // CMD_STAND
      this.remote.limpRequested = false;
      this.remote.sitRequested = false;
      const t = fw.getTune();
      this.recordEvent(
        3,
        Math.round(t.sitstand_scale * 100),
        Math.round(t.stand_p_gain),
        Math.round(t.stand_scale * 100),
        Math.round(t.walk_scale * 100),
      );
      this.recordEvent(13, 1, 0, 0, 0); // STANDUP ok
    }

    return this.buildCpos(seq, this.remote.limpRequested ? 3 : 0);
  }

  private buildCpos(seq: number, calibState: number): Uint8Array {
    const out = new Uint8Array(156);
    const view = new DataView(out.buffer);
    const snap = this.host.getSnapshot();

    writeAscii(out, 0, "CPOS", 4);
    view.setUint16(4, PROTO_VERSION, true);
    view.setUint16(6, seq, true);
    view.setUint8(8, calibState);
    view.setUint8(9, 15);
    view.setUint16(10, 0xfffe, true); // mask bits 1..15 calibrated

    for (let sid = 0; sid < 16; sid++) {
      view.setInt32(12 + sid * 4, sid === 0 ? -1 : 2048, true);
      view.setInt32(76 + sid * 4, 2048, true);
      view.setUint8(140 + sid, 0);
    }
    if (snap) {
      const ticksPerRad = 4096 / (2 * Math.PI);
      for (let i = 0; i < ACT_DIM; i++) {
        const sid = POLICY_JOINT_IDS[i];
        const raw = Math.round(2048 + snap.jointPos[i] * ticksPerRad);
        view.setInt32(12 + sid * 4, raw, true);
      }
      const mouthRaw = Math.round(2048 + (snap.mouthOpen ? 0.55 : 0) * ticksPerRad);
      view.setInt32(12 + 15 * 4, mouthRaw, true);
    }
    return out;
  }

  private buildTunePacket(seq: number): Uint8Array {
    const out = new Uint8Array(72);
    const view = new DataView(out.buffer);
    const tune = this.host.getFirmware().getTune();

    writeAscii(out, 0, "TCMD", 4);
    view.setUint16(4, PROTO_VERSION, true);
    view.setUint16(6, seq, true);
    view.setUint8(8, TUNE_KEYS.length);
    view.setUint8(9, 0); // op
    view.setUint8(10, 0);
    view.setUint8(11, 0);
    for (let i = 0; i < TUNE_KEYS.length; i++) {
      view.setUint8(12 + i, i);
      view.setFloat32(24 + i * 4, tune[TUNE_KEYS[i]], true);
    }
    return out;
  }

  private handleTcmd(view: DataView, seq: number): Uint8Array | null {
    if (view.byteLength < 72) return null;
    const count = view.getUint8(8);
    const op = view.getUint8(9);
    const fw = this.host.getFirmware();

    if (op === 1) {
      // TUNE_OPS.RESET -> reset all to training defaults and reply full TCMD
      fw.resetTune();
      return this.buildTunePacket(seq);
    }

    const patch: Partial<FirmwareTuneParams> = {};
    const n = Math.min(count, 12);
    for (let i = 0; i < n; i++) {
      const keyIdx = view.getUint8(12 + i);
      const val = view.getFloat32(24 + i * 4, true);
      if (keyIdx < TUNE_KEYS.length && Number.isFinite(val)) {
        patch[TUNE_KEYS[keyIdx]] = val;
      }
    }
    fw.setTune(patch);
    return null; // Firmware TCMD SET has no ACK
  }

  private buildDsta(seq: number): Uint8Array {
    const out = new Uint8Array(244);
    const view = new DataView(out.buffer);
    const diag = this.host.getServoDiagnosticsData();

    const hist = diag.voltageHistory.length > 0 ? diag.voltageHistory : [diag.busVoltage];
    let vMin = hist[0];
    let vMax = hist[0];
    for (const v of hist) {
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
    }

    writeAscii(out, 0, "DSTA", 4);
    view.setUint16(4, PROTO_VERSION, true);
    view.setUint16(6, seq, true);
    view.setUint32(8, Math.max(0, Math.round(this.host.getSimTimeMs())), true);
    view.setUint8(12, 15); // servo_count
    view.setUint8(13, Math.min(hist.length, 64));
    view.setUint8(14, 0); // fault_total
    view.setUint8(15, 0);
    view.setUint16(16, Math.round(vMin * 10), true);
    view.setUint16(18, Math.round(vMax * 10), true);

    const curBySid = new Int32Array(16);
    const peakBySid = new Int32Array(16);
    for (let i = 0; i < ACT_DIM; i++) {
      const sid = POLICY_JOINT_IDS[i];
      curBySid[sid] = diag.currentsMa[i] ?? 0;
      peakBySid[sid] = diag.peakMa[i] ?? 0;
    }

    const vD10 = Math.round(diag.busVoltage * 10);
    for (let i = 0; i < 15; i++) {
      const sid = i + 1;
      const base = 20 + i * 10;
      view.setUint8(base + 0, sid);
      view.setUint8(base + 1, 0); // fault
      view.setUint16(base + 2, vD10, true);
      view.setInt16(base + 4, clamp(curBySid[sid], -32768, 32767), true);
      view.setInt16(base + 6, clamp(peakBySid[sid], -32768, 32767), true);
      view.setUint8(base + 8, 0); // fault_count
      view.setUint8(base + 9, 32); // 32 C nominal sim temp
    }

    const hCount = Math.min(hist.length, 64);
    for (let i = 0; i < hCount; i++) {
      const enc = clamp(Math.round((hist[i] - 3.0) * 10), 0, 255);
      view.setUint8(180 + i, enc);
    }
    return out;
  }

  private handleEget(view: DataView, seq: number): Uint8Array {
    const beforeSeq = view.byteLength >= 12 ? view.getUint32(8, true) : 0;
    const filtered =
      beforeSeq === 0
        ? this.events
        : this.events.filter((ev) => ev.seq < beforeSeq);
    // Newest first, max 32 records per page
    const page = filtered.slice(-32).reverse();

    const out = new Uint8Array(532);
    const ov = new DataView(out.buffer);
    writeAscii(out, 0, "ELOG", 4);
    ov.setUint16(4, PROTO_VERSION, true);
    ov.setUint16(6, seq, true);
    ov.setUint32(8, Math.max(0, Math.round(this.host.getSimTimeMs())), true);
    ov.setUint32(12, this.eventSeq, true);
    ov.setUint8(16, page.length);
    ov.setUint8(17, 0);
    ov.setUint16(18, 0, true);

    for (let i = 0; i < page.length; i++) {
      const ev = page[i];
      const base = 20 + i * 16;
      ov.setUint32(base + 0, ev.seq, true);
      ov.setUint32(base + 4, ev.uptimeMs, true);
      ov.setUint8(base + 8, ev.kind);
      ov.setUint8(base + 9, ev.a);
      ov.setInt16(base + 10, ev.b, true);
      ov.setInt16(base + 12, ev.c, true);
      ov.setUint8(base + 14, ev.d);
      ov.setUint8(base + 15, 0);
    }
    return out;
  }

  private listRegistry(): RegistryEntry[] {
    const entries: RegistryEntry[] = POLICY_CORE_SLOTS.map((name, idx) => ({
      idx,
      name,
      slotKey: name,
      source: 2,
      obsDim: OBS_DIM,
      actDim: ACT_DIM,
    }));
    const customSorted = Array.from(this.customRegistry.values()).sort(
      (a, b) => a.idx - b.idx,
    );
    return entries.concat(customSorted);
  }

  private buildPrsp(seq: number, result: number): Uint8Array {
    const out = new Uint8Array(288);
    const view = new DataView(out.buffer);
    const fw = this.host.getFirmware();
    const timed = fw.getTimedPolicyStatus();
    const nowMs = this.host.getSimTimeMs();
    const entries = this.listRegistry();

    const runningIdx = timed ? timed.idx : 0;
    const remainMs = timed
      ? Math.max(0, Math.round(timed.durationMs - (nowMs - timed.startMs)))
      : 0;

    writeAscii(out, 0, "PRSP", 4);
    view.setUint16(4, PROTO_VERSION, true);
    view.setUint16(6, seq, true);
    view.setUint8(8, result);
    view.setUint8(9, Math.min(entries.length, POLICY_MAX_TOTAL));
    view.setUint8(10, runningIdx);
    view.setUint8(11, 0);
    view.setUint32(12, remainMs, true);

    for (let i = 0; i < Math.min(entries.length, POLICY_MAX_TOTAL); i++) {
      const e = entries[i];
      const base = 16 + i * 22;
      const status = timed && timed.idx === e.idx ? 2 : 1;
      view.setUint8(base + 0, e.idx);
      view.setUint8(base + 1, status);
      view.setUint8(base + 2, e.obsDim);
      view.setUint8(base + 3, e.actDim);
      view.setUint8(base + 4, e.source);
      view.setUint8(base + 5, 0);
      writeAscii(out, base + 6, e.name, 16);
    }
    return out;
  }

  private buildConfigForMdp(mdp: MdpPolicy, slotKey: string): PolicyConfigV1 {
    return {
      ...configFromMdp(mdp, this.host.getFirmware().getPolicy("standup")!, slotKey, mdp.name || mdp.slot),
      skill: mdp.slot,
      behavior: {
        command_mode: "custom",
        duration_ms: 0,
        phase_period_ms: 0,
        mouth_policy: "force_close",
        mouth_open_until_ms: 0,
        disable_fall_reflex: false,
        reset_feedback_on_enter: true,
        stiffness_mode: "training",
        walk_enter_threshold: 0.08,
        stand_exit_threshold: 0.05,
      },
    };
  }

  private handlePcmd(packet: Uint8Array, view: DataView, seq: number): Uint8Array {
    if (packet.byteLength < 36) return this.buildPrsp(seq, 6);
    const cmd = view.getUint8(8);
    const idx = view.getUint8(9);
    const durationMs = view.getUint32(12, true);
    const scale = view.getFloat32(16, true);
    const name = readAsciiZ(packet, 20, 16);
    const fw = this.host.getFirmware();
    const nowMs = this.host.getSimTimeMs();

    if (cmd === 3) {
      // LIST
      return this.buildPrsp(seq, 0);
    }

    if (cmd === 2) {
      // STOP
      fw.stopTimedPolicy(1, nowMs);
      return this.buildPrsp(seq, 0);
    }

    if (cmd === 4) {
      // LOAD /policy/<name>.mdp
      if (!POLICY_NAME_RE.test(name)) return this.buildPrsp(seq, 3);
      if ((POLICY_CORE_SLOTS as readonly string[]).includes(name)) {
        return this.buildPrsp(seq, 3);
      }
      const blob = this.uploadedFiles.get(`/policy/${name}.mdp`);
      if (!blob) return this.buildPrsp(seq, 1);

      let mdp: MdpPolicy;
      try {
        mdp = parseMdpBlob(blob);
      } catch {
        return this.buildPrsp(seq, 5);
      }
      if (mdp.obsDim !== OBS_DIM || mdp.actDim !== ACT_DIM || mdp.slot !== name) {
        return this.buildPrsp(seq, 5);
      }
      if (selftestMdp(mdp) !== 0) {
        return this.buildPrsp(seq, 5);
      }

      // Reuse existing slot if same name already loaded, else allocate 6..11
      let targetIdx = -1;
      for (const [k, entry] of this.customRegistry.entries()) {
        if (entry.name === name) {
          targetIdx = k;
          break;
        }
      }
      if (targetIdx < 0) {
        for (let cand = POLICY_CORE_SLOTS.length; cand < POLICY_MAX_TOTAL; cand++) {
          if (!this.customRegistry.has(cand)) {
            targetIdx = cand;
            break;
          }
        }
      }
      if (targetIdx < 0) return this.buildPrsp(seq, 4);

      const slotKey = `mdp:${name}`;
      const cfg = this.buildConfigForMdp(mdp, slotKey);
      this.host.registerMdpPolicy(slotKey, mdp, cfg);
      this.customRegistry.set(targetIdx, {
        idx: targetIdx,
        name,
        slotKey,
        source: 1,
        obsDim: mdp.obsDim,
        actDim: mdp.actDim,
      });
      this.host.onToast?.(`pyduck 已热载自定义策略「${name}」（槽位 #${targetIdx}）`, "info");
      return this.buildPrsp(seq, 0);
    }

    if (cmd === 1) {
      // RUN
      if (durationMs < 1000 || durationMs > 60000 || !(scale >= 0.05 && scale <= 1.5)) {
        return this.buildPrsp(seq, 6);
      }
      const all = this.listRegistry();
      const target = name
        ? all.find((e) => e.name === name)
        : all.find((e) => e.idx === idx);
      if (!target) return this.buildPrsp(seq, 1);
      if (!fw.canStartSkill(nowMs)) return this.buildPrsp(seq, 2);

      const ok = fw.startTimedPolicy(target.slotKey, target.idx, durationMs, scale, nowMs);
      if (!ok) return this.buildPrsp(seq, 2);
      this.host.onToast?.(
        `pyduck 正在运行策略「${target.name}」（${(durationMs / 1000).toFixed(1)}s）`,
        "info",
      );
      return this.buildPrsp(seq, 0);
    }

    return this.buildPrsp(seq, 6);
  }

  private buildScfg(seq: number): Uint8Array {
    const out = new Uint8Array(12);
    const view = new DataView(out.buffer);
    writeAscii(out, 0, "SCFG", 4);
    view.setUint16(4, PROTO_VERSION, true);
    view.setUint16(6, seq, true);
    view.setUint8(8, 1); // hd1910
    return out;
  }

  /**
   * Handle proxied HTTP REST calls from `serve.mjs` matching firmware 83/84/85 endpoints.
   */
  handleHttpRpc(req: HttpRpcRequest): HttpRpcResponse {
    const method = req.method.toUpperCase();
    const path = req.path;

    if (method === "GET" && path === "/fs") {
      const files: Array<{ path: string; size: number; source: string }> = [
        ...POLICY_CORE_SLOTS.map((s) => ({
          path: `/policy/${s}.mdp`,
          size: 0,
          source: "factory",
        })),
        ...Array.from(this.uploadedFiles.entries()).map(([p, bytes]) => ({
          path: p,
          size: bytes.byteLength,
          source: "uploaded",
        })),
      ];
      let used = 0;
      for (const b of this.uploadedFiles.values()) used += b.byteLength;
      const snap = this.host.getSnapshot();
      const writable = snap?.state === "LIMP";
      return {
        status: 200,
        body: {
          ok: true,
          mode: "sim",
          files,
          used,
          total: 4 * 1024 * 1024,
          writable,
          why: writable ? "" : "机器人未卸力（仿真中 .mdp 上传可直接写入内存）",
          policies: this.listRegistry().map((e) => ({
            idx: e.idx,
            name: e.name,
            source: e.source === 2 ? "factory" : "uploaded",
          })),
          sounds: VALID_SOUNDS.length,
        },
      };
    }

    if (method === "POST" && path === "/fs/upload") {
      const name = (req.headers["x-name"] || "").trim();
      if (!name || name.includes("/") || name.includes("\\")) {
        return { status: 400, body: { ok: false, message: "缺少合法文件名（X-Name）" } };
      }
      const lower = name.toLowerCase();
      let dir: string;
      if (lower.endsWith(".mdp")) dir = "/policy";
      else if (lower.endsWith(".wav")) dir = isQuackName(name.slice(0, -4)) ? "/audio" : "/music"; // as on the board
      else {
        return {
          status: 400,
          body: { ok: false, message: `仿真器只支持上传 .mdp 或 .wav，收到 ${name}` },
        };
      }
      const data = req.bodyBase64 ? decodeBase64(req.bodyBase64) : new Uint8Array(0);
      const dest = `${dir}/${name}`;
      this.uploadedFiles.set(dest, data);
      return {
        status: 200,
        body: { ok: true, path: dest, bytes: data.byteLength, mode: "sim" },
      };
    }

    if (method === "POST" && path === "/fs/delete") {
      const target = (req.query.path || "").trim();
      if (!this.uploadedFiles.has(target)) {
        return {
          status: 400,
          body: { ok: false, message: `找不到可删除的上传文件：${target}` },
        };
      }
      this.uploadedFiles.delete(target);
      for (const [idx, entry] of this.customRegistry.entries()) {
        if (`/policy/${entry.name}.mdp` === target) {
          this.customRegistry.delete(idx);
          this.host.unregisterMdpPolicy(entry.slotKey);
        }
      }
      return { status: 200, body: { ok: true, deleted: target } };
    }

    if (method === "POST" && path === "/fs/restore") {
      this.uploadedFiles.clear();
      for (const entry of this.customRegistry.values()) {
        this.host.unregisterMdpPolicy(entry.slotKey);
      }
      this.customRegistry.clear();
      this.triggerReboot();
      return { status: 200, body: { ok: true, rebooting: true, boot_seq: this.bootSeq } };
    }

    if (method === "POST" && path === "/reboot") {
      this.triggerReboot();
      return { status: 200, body: { ok: true, rebooting: true, boot_seq: this.bootSeq } };
    }

    if (method === "GET" && path === "/status") {
      return {
        status: 200,
        body: {
          ok: true,
          ready: true,
          loaded: 27,
          tags: [...VALID_SOUNDS],
        },
      };
    }

    if (method === "POST" && path === "/play") {
      const tag = (req.query.tag || "").trim() as SoundTag;
      if (!VALID_SOUNDS.includes(tag)) {
        return {
          status: 400,
          body: {
            ok: false,
            message: `未知叫声标签 ${tag || "(空)"}（可选：${VALID_SOUNDS.join(" / ")}）`,
          },
        };
      }
      this.host.playSound(tag);
      return { status: 200, body: { ok: true, tag } };
    }

    if (path === "/wifi") {
      return {
        status: 400,
        body: {
          ok: false,
          message: "当前连接的是网页仿真器（sim），无板上 WiFi 配网功能（仅真机可用）",
        },
      };
    }

    if (path === "/records" || path === "/record") {
      return {
        status: 400,
        body: {
          ok: false,
          message: "当前连接的是网页仿真器（sim），无板上 Flash 上电记录功能（仅真机可用）",
        },
      };
    }

    return {
      status: 404,
      body: { ok: false, message: `网页仿真器不支持端点 ${method} ${path}` },
    };
  }

  private triggerReboot(): void {
    this.bootSeq++;
    this.dcmdActive = false;
    this.prevSkillCode = 0;
    this.remote.vxTarget = 0;
    this.remote.vyTarget = 0;
    this.remote.wzTarget = 0;
    this.remote.headPitchTarget = 0;
    this.remote.headYawTarget = 0;
    this.remote.sitRequested = false;
    this.remote.mouthRequested = false;
    this.remote.limpRequested = false;
    this.remote.pendingSkillSlot = null;
    this.host.reset("standing");
    this.recordEvent(1, 3, FIRMWARE_CODE, 0, 1); // BOOT software reset
  }
}
