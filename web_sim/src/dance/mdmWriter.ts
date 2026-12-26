/**
 * Pure TypeScript `.mdm` (MiniDuck Motion, MDMT) serializer.
 *
 * Binary layout matches `firmware/lib/policy/src/motion_blob.h` and `firmware/tools/assets.py` bit-for-bit:
 *   - 64-byte little-endian header: magic "MDMT", ver=2, hdr=64, payload_len (16B aligned),
 *     CRC-32, name (16B ASCII, for people: the board goes by the file name), num_frames, fps=50, stride=48, encoding=1 (int16 fixed),
 *     flags (bit0=has_inversion, bit1=loopable, bit2=has skill table), 20-byte source hash
 *   - 48 bytes / frame (24 × int16):
 *       joint_pos_rel[14] (rad * 10000), root_quat[4] ([w,x,y,z] * 32767),
 *       root_z (m * 10000), v_body[3] (m/s * 4000), w_body_z (rad/s * 2000), beak_pos (rad * 10000)
 *   - after the frames, 32 bytes per move handed to a dedicated policy: start_frame, end_frame (uint32), policy (16B ASCII),
 *     8 zero bytes. The frames still hold the complete dance, so the same file also plays on the tracker alone.
 */
import { CANONICAL_DEFAULT_POSE } from "../sim/policyConfig";
import { ACT_DIM } from "../sim/types";
import { boardNameProblem } from "./boardName";
import { quatApplyInverse, quatNormalize } from "./math";
import type { CompiledTrajectory, SkillSegment } from "./types";

const MDM_HEADER_BYTES = 64;
const MDM_FRAME_BYTES = 48;
const MDM_VERSION = 2;
const MDM_SKILL_BYTES = 32;
const MDM_MAX_SKILLS = 8;
const MDM_FPS = 50;
const MDM_ENCODING_INT16_V1 = 1;
export const MDM_MAX_FRAMES = 6000;
const MDM_FLAG_HAS_INVERSION = 0x0001;
const MDM_FLAG_LOOPABLE = 0x0002;
const MDM_FLAG_HAS_SKILLS = 0x0004;

const SCALE_JOINT = 10000;
const SCALE_QUAT = 32767;
const SCALE_Z = 10000;
const SCALE_VEL = 4000;
const SCALE_OMEGA = 2000;
const SCALE_BEAK = 10000;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function clampI16(v: number): number {
  const r = Math.round(v);
  if (r > 32767) return 32767;
  if (r < -32767) return -32767;
  return r;
}

export interface MdmSerializeResult {
  bytes: Uint8Array;
  frames: number;
  hasInversion: boolean;
  /** Moves the board hands to dedicated policies. */
  skillSegments: number;
}

/** The firmware refuses the whole file over a bad table (`skills_ok` in motion_blob.c), so say here what is wrong with it. */
function checkSkills(traj: CompiledTrajectory, skills: readonly SkillSegment[]): void {
  if (skills.length > MDM_MAX_SKILLS) {
    throw new Error(`一支舞最多 ${MDM_MAX_SKILLS} 处用专用策略，现在有 ${skills.length} 处`);
  }
  let freeFrom = 0;
  for (const { startFrame, endFrame, policy } of skills) {
    if (startFrame < freeFrom || endFrame <= startFrame) throw new Error(`专用策略 ${policy} 的片段（第 ${startFrame}–${endFrame} 帧）和前一段重叠`);
    for (const f of [startFrame, Math.min(endFrame, traj.frames - 1)]) {
      const q = traj.rootQuat.subarray(f * 4, f * 4 + 4);
      if (quatApplyInverse([q[0], q[1], q[2], q[3]], [0, 0, -1])[2] > -0.9) {
        throw new Error(`第 ${f} 帧没有站直，不能在这里换专用策略 ${policy}`);
      }
    }
    freeFrom = endFrame;
  }
}

/** Serialize a compiled 50 Hz MiniDuck dance trajectory into the firmware-ready file `<name>.mdm`. */
export function serializeTrajectoryToMdm(
  traj: CompiledTrajectory,
  name: string,
  loopable = false,
): MdmSerializeResult {
  const problem = boardNameProblem(name);
  if (problem) throw new Error(`动作名 ${name} 不能用：${problem}`);
  // A move handed to its own policy is never cut in half: a dance over the limit then stops right before it.
  const cut = traj.skillSegments.find((s) => s.startFrame < MDM_MAX_FRAMES && s.endFrame > MDM_MAX_FRAMES);
  const T = cut ? cut.startFrame : Math.min(traj.frames, MDM_MAX_FRAMES);
  if (T <= 0) {
    throw new Error("轨迹为空，无法导出 .mdm");
  }
  const skills = traj.skillSegments.filter((s) => s.endFrame <= T);
  checkSkills(traj, skills);
  const frameLen = (T * MDM_FRAME_BYTES + 15) & ~15;
  const payloadLen = frameLen + skills.length * MDM_SKILL_BYTES;
  const out = new Uint8Array(MDM_HEADER_BYTES + payloadLen);
  const dv = new DataView(out.buffer);

  let hasInversion = false;
  for (let t = 0; t < T; t++) {
    const base = MDM_HEADER_BYTES + t * MDM_FRAME_BYTES;
    const jOff = t * ACT_DIM;
    for (let j = 0; j < ACT_DIM; j++) {
      const rel = traj.jointPos[jOff + j] - CANONICAL_DEFAULT_POSE[j];
      dv.setInt16(base + j * 2, clampI16(rel * SCALE_JOINT), true);
    }
    const qOff = t * 4;
    const q = quatNormalize([
      traj.rootQuat[qOff],
      traj.rootQuat[qOff + 1],
      traj.rootQuat[qOff + 2],
      traj.rootQuat[qOff + 3],
    ]);
    dv.setInt16(base + 28, clampI16(q[0] * SCALE_QUAT), true);
    dv.setInt16(base + 30, clampI16(q[1] * SCALE_QUAT), true);
    dv.setInt16(base + 32, clampI16(q[2] * SCALE_QUAT), true);
    dv.setInt16(base + 34, clampI16(q[3] * SCALE_QUAT), true);

    const gBody = quatApplyInverse(q, [0, 0, -1]);
    if (gBody[2] > -0.5) hasInversion = true;

    const pOff = t * 3;
    dv.setInt16(base + 36, clampI16(traj.rootPos[pOff + 2] * SCALE_Z), true);
    const vBody = quatApplyInverse(q, [
      traj.rootLinVel[pOff],
      traj.rootLinVel[pOff + 1],
      traj.rootLinVel[pOff + 2],
    ]);
    dv.setInt16(base + 38, clampI16(vBody[0] * SCALE_VEL), true);
    dv.setInt16(base + 40, clampI16(vBody[1] * SCALE_VEL), true);
    dv.setInt16(base + 42, clampI16(vBody[2] * SCALE_VEL), true);

    const wBody = quatApplyInverse(q, [
      traj.rootAngVel[pOff],
      traj.rootAngVel[pOff + 1],
      traj.rootAngVel[pOff + 2],
    ]);
    dv.setInt16(base + 44, clampI16(wBody[2] * SCALE_OMEGA), true);
    const beak = t < traj.beakPos.length ? traj.beakPos[t] : 0;
    dv.setInt16(base + 46, clampI16(beak * SCALE_BEAK), true);
  }

  skills.forEach((s, i) => {
    const base = MDM_HEADER_BYTES + frameLen + i * MDM_SKILL_BYTES;
    dv.setUint32(base, s.startFrame, true);
    dv.setUint32(base + 4, s.endFrame, true);
    for (let k = 0; k < Math.min(15, s.policy.length); k++) out[base + 8 + k] = s.policy.charCodeAt(k);
  });

  const payload = out.subarray(MDM_HEADER_BYTES, MDM_HEADER_BYTES + payloadLen);
  const checksum = crc32(payload);
  let flags = 0;
  if (hasInversion) flags |= MDM_FLAG_HAS_INVERSION;
  if (loopable) flags |= MDM_FLAG_LOOPABLE;
  if (skills.length > 0) flags |= MDM_FLAG_HAS_SKILLS;

  // Header: "MDMT"
  out[0] = 0x4d;
  out[1] = 0x44;
  out[2] = 0x4d;
  out[3] = 0x54;
  dv.setUint16(4, MDM_VERSION, true);
  dv.setUint16(6, MDM_HEADER_BYTES, true);
  dv.setUint32(8, payloadLen, true);
  dv.setUint32(12, checksum, true);
  for (let i = 0; i < name.length; i++) out[16 + i] = name.charCodeAt(i);
  dv.setUint32(32, T, true);
  dv.setUint16(36, MDM_FPS, true);
  dv.setUint16(38, MDM_FRAME_BYTES, true);
  dv.setUint16(40, MDM_ENCODING_INT16_V1, true);
  dv.setUint16(42, flags, true);
  // Bytes 44..63: deterministic provenance digest (first 4 bytes CRC32 + frame count)
  dv.setUint32(44, checksum, true);
  dv.setUint32(48, T, true);

  return { bytes: out, frames: T, hasInversion, skillSegments: skills.length };
}
