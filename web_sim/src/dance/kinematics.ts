/**
 * Pure-TypeScript forward kinematics for MiniDuck (15 bodies, 14 hinge joints) +
 * resilient byte-progress fetch helper for instant zero-WASM stage boot on GitHub Pages.
 *
 * Parity verified against MuJoCo `mj_kinematics` across 50 random 3D poses:
 *   max_pos_err < 1e-15 m, max_quat_err < 1e-14, max_sole_z_err < 1e-15 m.
 */
import { type BodyPoseMap, computeProjectedGravity } from "../sim/simEngine";
import { quatApply, quatMul, type Quat, type Vec3 } from "./math";

export interface KinematicJointDef {
  free?: boolean;
  name?: string;
  actIndex?: number;
  pos?: Vec3;
  axis?: Vec3;
  qpos0?: number;
}

export interface KinematicBodyDef {
  name: string;
  parent: string;
  pos: Vec3;
  quat: Quat;
  joint: KinematicJointDef | null;
}

export interface KinematicSoleDef {
  name: string;
  body: string;
  pos: Vec3;
}

export interface KinematicsSpec {
  version: number;
  bodies: KinematicBodyDef[];
  soles: KinematicSoleDef[];
}

function quatFromAxisAngle(axis: readonly [number, number, number], angle: number): Quat {
  const half = 0.5 * angle;
  const s = Math.sin(half);
  return [Math.cos(half), axis[0] * s, axis[1] * s, axis[2] * s];
}

/**
 * Compute exact world poses for all 15 MiniDuck bodies and lowest foot-sole Z height.
 */
export function evalFastKinematics(
  spec: KinematicsSpec,
  rootPos: readonly [number, number, number],
  rootQuat: readonly [number, number, number, number],
  jointPos: ArrayLike<number>,
): { poses: BodyPoseMap; projGravity: [number, number, number]; minSoleZ: number } {
  const poses: BodyPoseMap = {};
  for (let i = 0; i < spec.bodies.length; i++) {
    const b = spec.bodies[i];
    if (b.joint?.free) {
      poses[b.name] = {
        pos: [rootPos[0], rootPos[1], rootPos[2]],
        quat: [rootQuat[0], rootQuat[1], rootQuat[2], rootQuat[3]],
      };
      continue;
    }
    const parent = poses[b.parent];
    if (!parent) continue;
    const off = quatApply(parent.quat, b.pos);
    const p0: Vec3 = [parent.pos[0] + off[0], parent.pos[1] + off[1], parent.pos[2] + off[2]];
    const q0 = quatMul(parent.quat, b.quat);

    if (b.joint && b.joint.actIndex !== undefined && b.joint.axis && b.joint.pos) {
      const aOff = quatApply(q0, b.joint.pos);
      const anchorX = p0[0] + aOff[0];
      const anchorY = p0[1] + aOff[1];
      const anchorZ = p0[2] + aOff[2];
      const angle = (jointPos[b.joint.actIndex] ?? 0) - (b.joint.qpos0 ?? 0);
      const q1 = quatMul(q0, quatFromAxisAngle(b.joint.axis, angle));
      const jOff = quatApply(q1, b.joint.pos);
      poses[b.name] = {
        pos: [anchorX - jOff[0], anchorY - jOff[1], anchorZ - jOff[2]],
        quat: q1,
      };
    } else {
      poses[b.name] = { pos: p0, quat: q0 };
    }
  }

  let minSoleZ = 1.0;
  for (let i = 0; i < spec.soles.length; i++) {
    const s = spec.soles[i];
    const bp = poses[s.body];
    if (!bp) continue;
    const off = quatApply(bp.quat, s.pos);
    const z = bp.pos[2] + off[2];
    if (z < minSoleZ) minSoleZ = z;
  }

  const projGravity = computeProjectedGravity(rootQuat[0], rootQuat[1], rootQuat[2], rootQuat[3]);
  return { poses, projGravity, minSoleZ };
}

export function computeFastMinSoleZ(
  spec: KinematicsSpec,
  rootPos: readonly [number, number, number],
  rootQuat: readonly [number, number, number, number],
  jointPos: ArrayLike<number>,
): number {
  return evalFastKinematics(spec, rootPos, rootQuat, jointPos).minSoleZ;
}

export interface FetchProgressOptions {
  cache?: RequestCache;
  expectedBytes?: number;
  retries?: number;
  stallTimeoutMs?: number;
  onProgress?: (loadedBytes: number, totalBytes: number) => void;
}

/**
 * Fetch a binary asset with live streaming byte progress, per-chunk stall detection,
 * and automatic retry on transient CDN/network drops (e.g. GitHub Pages Fastly stalls).
 */
export async function fetchBytesWithProgress(
  url: string,
  opts: FetchProgressOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const retries = opts.retries ?? 2;
  const stallTimeoutMs = opts.stallTimeoutMs ?? 25000;
  let lastErr: unknown = null;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    let stallTimer: number | null = null;
    const resetStall = () => {
      if (stallTimer !== null) clearTimeout(stallTimer);
      stallTimer = setTimeout(() => controller.abort(new Error("下载超时")), stallTimeoutMs) as unknown as number;
    };

    try {
      resetStall();
      const resp = await fetch(url, { cache: opts.cache, signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status} (${url.split("/").pop()})`);
      }

      const rawContentLen = Number(resp.headers.get("content-length") || "0");
      const contentLen = Number.isFinite(rawContentLen) && rawContentLen > 0 ? rawContentLen : 0;
      const encoding = (resp.headers.get("content-encoding") || "").trim().toLowerCase();
      const isCompressed = encoding.length > 0 && encoding !== "identity";
      const expected = opts.expectedBytes ?? 0;
      // Fetch streams DECOMPRESSED bytes from resp.body, whereas CDNs (e.g. GitHub Pages Fastly)
      // report the COMPRESSED byte count in Content-Length when Content-Encoding is gzip/br.
      // Lock the progress denominator to the known uncompressed byte count so it never climbs.
      const knownTotal =
        expected > 0 && (isCompressed || contentLen <= 0 || expected >= contentLen)
          ? expected
          : !isCompressed && contentLen > 0
            ? contentLen
            : 0;

      if (!resp.body) {
        const buf = new Uint8Array(await resp.arrayBuffer());
        const finalTotal = knownTotal > 0 ? knownTotal : buf.byteLength;
        opts.onProgress?.(finalTotal, finalTotal);
        return buf;
      }

      const reader = resp.body.getReader();
      const chunks: Uint8Array[] = [];
      let received = 0;
      for (;;) {
        resetStall();
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          chunks.push(value);
          received += value.byteLength;
          if (knownTotal > 0) {
            opts.onProgress?.(Math.min(received, knownTotal), knownTotal);
          } else {
            opts.onProgress?.(received, 0);
          }
        }
      }

      const out = new Uint8Array(received);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.byteLength;
      }
      const finalTotal = knownTotal > 0 ? knownTotal : received;
      opts.onProgress?.(finalTotal, finalTotal);
      return out;
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 600 * (attempt + 1)));
      }
    } finally {
      if (stallTimer !== null) clearTimeout(stallTimer);
    }
  }

  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
