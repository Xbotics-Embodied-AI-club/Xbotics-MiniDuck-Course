/**
 * Quaternion, rigid-alignment, Hermite spline, and SuperMimic reference-condition math.
 * Matches `build_v2_library.py` and `miniduck_sim/motions.py` conventions:
 * quaternions are always [w, x, y, z].
 */
import { ACT_DIM } from "../sim/types";
import type { CompiledTrajectory } from "./types";

export const GOAL_OFFSETS = [0, 4, 8, 12, 16, 20] as const;
export const REF_FRAME_DIM = 24;
export const REF_COND_DIM = GOAL_OFFSETS.length * REF_FRAME_DIM;

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export function quatNormalize(q: readonly [number, number, number, number]): Quat {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  if (n < 1e-12) return [1, 0, 0, 0];
  return [q[0] / n, q[1] / n, q[2] / n, q[3] / n];
}

export function quatMul(a: readonly [number, number, number, number], b: readonly [number, number, number, number]): Quat {
  const [aw, ax, ay, az] = a;
  const [bw, bx, by, bz] = b;
  return [
    aw * bw - ax * bx - ay * by - az * bz,
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
  ];
}

export function quatConj(q: readonly [number, number, number, number]): Quat {
  return [q[0], -q[1], -q[2], -q[3]];
}

export function quatApply(q: readonly [number, number, number, number], v: readonly [number, number, number]): Vec3 {
  const [w, qx, qy, qz] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + w * tx + (qy * tz - qz * ty),
    vy + w * ty + (qz * tx - qx * tz),
    vz + w * tz + (qx * ty - qy * tx),
  ];
}

export function quatApplyInverse(q: readonly [number, number, number, number], v: readonly [number, number, number]): Vec3 {
  return quatApply(quatConj(q), v);
}

export function yawOfUpright(q: readonly [number, number, number, number]): number {
  const [w, x, y, z] = q;
  return Math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z));
}

/**
 * Compass direction and elevation (rad) of the trunk's left-right axis. Unlike `yawOfUpright`, both stay defined
 * through a full forward roll, which turns the trunk about exactly this axis.
 */
export function sideAxisAngles(q: readonly [number, number, number, number]): [number, number] {
  const s = quatApply(q, [0, 1, 0]);
  return [Math.atan2(s[1], s[0]), Math.asin(Math.max(-1, Math.min(1, s[2])))];
}

export function zRotQuat(yaw: number): Quat {
  return [Math.cos(0.5 * yaw), 0, 0, Math.sin(0.5 * yaw)];
}

/** Intrinsic ZYX (yaw, pitch, roll) Euler angles (rad) to unit quaternion [w, x, y, z]. */
export function eulerRpyToQuat(roll: number, pitch: number, yaw = 0): Quat {
  const cr = Math.cos(roll * 0.5);
  const sr = Math.sin(roll * 0.5);
  const cp = Math.cos(pitch * 0.5);
  const sp = Math.sin(pitch * 0.5);
  const cy = Math.cos(yaw * 0.5);
  const sy = Math.sin(yaw * 0.5);
  return quatNormalize([
    cy * cp * cr + sy * sp * sr,
    cy * cp * sr - sy * sp * cr,
    cy * sp * cr + sy * cp * sr,
    sy * cp * cr - cy * sp * sr,
  ]);
}

export function slerp(
  q0In: readonly [number, number, number, number],
  q1In: readonly [number, number, number, number],
  s: number,
): Quat {
  const q0 = quatNormalize(q0In);
  let q1 = quatNormalize(q1In);
  let dot = q0[0] * q1[0] + q0[1] * q1[1] + q0[2] * q1[2] + q0[3] * q1[3];
  if (dot < 0) {
    q1 = [-q1[0], -q1[1], -q1[2], -q1[3]];
    dot = -dot;
  }
  if (dot > 0.9995) {
    return quatNormalize([
      (1 - s) * q0[0] + s * q1[0],
      (1 - s) * q0[1] + s * q1[1],
      (1 - s) * q0[2] + s * q1[2],
      (1 - s) * q0[3] + s * q1[3],
    ]);
  }
  const theta = Math.acos(Math.min(1, Math.max(-1, dot)));
  const sinT = Math.sin(theta);
  const a = Math.sin((1 - s) * theta) / sinT;
  const b = Math.sin(s * theta) / sinT;
  return [
    a * q0[0] + b * q1[0],
    a * q0[1] + b * q1[1],
    a * q0[2] + b * q1[2],
    a * q0[3] + b * q1[3],
  ];
}

/**
 * Evaluate cubic Hermite spline at interior samples k = 1..nSteps (excluding endpoints 0 and nSteps+1).
 */
export function hermiteSegment(
  p0: ArrayLike<number>,
  v0: ArrayLike<number>,
  p1: ArrayLike<number>,
  v1: ArrayLike<number>,
  dim: number,
  nSteps: number,
  dt: number,
): { pos: Float32Array; vel: Float32Array } {
  const pos = new Float32Array(nSteps * dim);
  const vel = new Float32Array(nSteps * dim);
  const T = (nSteps + 1) * dt;
  for (let k = 0; k < nSteps; k++) {
    const u = (k + 1) / (nSteps + 1);
    const u2 = u * u;
    const u3 = u2 * u;
    const h00 = 2 * u3 - 3 * u2 + 1;
    const h10 = u3 - 2 * u2 + u;
    const h01 = -2 * u3 + 3 * u2;
    const h11 = u3 - u2;
    const dh00 = (6 * u2 - 6 * u) / T;
    const dh10 = (3 * u2 - 4 * u + 1) / T;
    const dh01 = (-6 * u2 + 6 * u) / T;
    const dh11 = (3 * u2 - 2 * u) / T;
    const base = k * dim;
    for (let j = 0; j < dim; j++) {
      pos[base + j] = h00 * p0[j] + h10 * (v0[j] * T) + h01 * p1[j] + h11 * (v1[j] * T);
      vel[base + j] = dh00 * p0[j] + dh10 * (v0[j] * T) + dh01 * p1[j] + dh11 * (v1[j] * T);
    }
  }
  return { pos, vel };
}

/** Compute finite-difference world angular velocity from consecutive quaternions (qPrev -> qNext over 2*dt). */
export function angularVelFromQuats(
  qPrev: readonly [number, number, number, number],
  qNext: readonly [number, number, number, number],
  spanDt: number,
): Vec3 {
  let dq = quatMul(qNext, quatConj(qPrev));
  if (dq[0] < 0) dq = [-dq[0], -dq[1], -dq[2], -dq[3]];
  const sinHalf = Math.hypot(dq[1], dq[2], dq[3]);
  if (sinHalf < 1e-8) return [0, 0, 0];
  const angle = 2 * Math.atan2(sinHalf, dq[0]);
  const s = angle / (spanDt * sinHalf);
  return [dq[1] * s, dq[2] * s, dq[3] * s];
}

/**
 * Compute SuperMimic's 144-dim reference condition at frame `t`, matching
 * `miniduck_sim/motions.py::MotionLibrary.reference` exactly. Frames after `lastFrame` are not shown:
 * it stands in for all of them.
 */
export function buildSuperMimicRefCondition(
  traj: CompiledTrajectory,
  frameIndex: number,
  defaultJointPos: readonly number[],
  out: Float32Array,
  outOffset = 0,
  lastFrame = traj.frames - 1,
): void {
  const maxIdx = Math.max(0, Math.min(lastFrame, traj.frames - 1));
  const tCur = Math.min(Math.max(0, frameIndex), maxIdx);
  const qCur: Quat = [
    traj.rootQuat[tCur * 4],
    traj.rootQuat[tCur * 4 + 1],
    traj.rootQuat[tCur * 4 + 2],
    traj.rootQuat[tCur * 4 + 3],
  ];

  let cursor = outOffset;
  for (let k = 0; k < GOAL_OFFSETS.length; k++) {
    const idx = Math.min(tCur + GOAL_OFFSETS[k], maxIdx);
    const q: Quat = [
      traj.rootQuat[idx * 4],
      traj.rootQuat[idx * 4 + 1],
      traj.rootQuat[idx * 4 + 2],
      traj.rootQuat[idx * 4 + 3],
    ];
    // 1. joint_pos_rel (14)
    const jBase = idx * ACT_DIM;
    for (let j = 0; j < ACT_DIM; j++) {
      out[cursor++] = traj.jointPos[jBase + j] - defaultJointPos[j];
    }
    // 2. ref gravity in ref body frame (3)
    const gBody = quatApplyInverse(q, [0, 0, -1]);
    out[cursor++] = gBody[0];
    out[cursor++] = gBody[1];
    out[cursor++] = gBody[2];
    // 3. ref trunk height z (1)
    out[cursor++] = traj.rootPos[idx * 3 + 2];
    // 4. relative forward-axis xy in current ref body frame (2)
    const fwdWorld = quatApply(q, [1, 0, 0]);
    const relFwd = quatApplyInverse(qCur, fwdWorld);
    out[cursor++] = relFwd[0];
    out[cursor++] = relFwd[1];
    // 5. ref trunk linear velocity in ref body frame (3)
    const vBody = quatApplyInverse(q, [
      traj.rootLinVel[idx * 3],
      traj.rootLinVel[idx * 3 + 1],
      traj.rootLinVel[idx * 3 + 2],
    ]);
    out[cursor++] = vBody[0];
    out[cursor++] = vBody[1];
    out[cursor++] = vBody[2];
    // 6. ref trunk body-frame yaw rate (1)
    const wBody = quatApplyInverse(q, [
      traj.rootAngVel[idx * 3],
      traj.rootAngVel[idx * 3 + 1],
      traj.rootAngVel[idx * 3 + 2],
    ]);
    out[cursor++] = wBody[2];
  }
}
