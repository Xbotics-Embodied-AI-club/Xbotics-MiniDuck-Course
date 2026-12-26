/**
 * Dance project compiler: converts timeline blocks (library clips + custom poses +
 * head emotions + mouth/quack cues) into a continuous 50 Hz SuperMimic trajectory.
 *
 * Stitching math matches the one that built the reference motion library:
 * XY/yaw rigid alignment + cubic Hermite splines + quaternion SLERP +
 * MuJoCo ground-sole clearance + finite-difference velocities.
 */
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES } from "../sim/policyConfig";
import { ACT_DIM, type SoundTag } from "../sim/types";
import {
  angularVelFromQuats,
  hermiteSegment,
  quatApply,
  quatApplyInverse,
  quatMul,
  quatNormalize,
  slerp,
  yawOfUpright,
  zRotQuat,
  type Quat,
} from "./math";
import {
  DANCE_DT,
  DANCE_FPS,
  HEAD_JOINT_INDICES,
  type BodyBlock,
  type BodyClipMeta,
  type CompiledTrajectory,
  type CustomPoseSpec,
  type DanceProject,
  type EmotionClipData,
  type GroundClearanceFn,
  type MotionClipData,
  ROLL_LEAD_IN_ID,
  type SkillSegment,
  type SoundCue,
} from "./types";

/**
 * Settling into a roll: frames given up by the card before it. Coming down from one leg takes this long; with 7 instead
 * of 20 the duck was still moving at the push-off and 2.3 % instead of 0.3 % of the rolls stalled halfway over.
 */
const SETTLE_FRAMES = 20;
/** The lead-in opens with this many frames of its own blend from standing; the seam replaces them. */
const LEAD_IN_BLEND_FRAMES = 5;
/** Shortest rest of a cut card worth playing: half of it may go into settling. */
const MIN_CUT_FRAMES = 21;
/** A roll is back on its feet 1.1 s after its start; settling out of it must not begin any earlier. */
const ROLL_LANDED_FRAMES = 55 + SETTLE_FRAMES;
/** Soonest a roll may launch from where the one before it landed: fine after 1.8 s, a fall after 1.6 s. */
const ROLL_TO_ROLL_FRAMES = 90;
/**
 * A hand-made pose that bends the legs at most this far (rad) from standing can come up straight into a roll. From a deep
 * squat or a leg held high (0.9) some rolls stalled halfway, even with twice the time to settle.
 */
const SHALLOW_POSE_RAD = 0.65;
/** How fast the legs come up from such a pose: 0.9 rad/s, never faster than the usual settling. */
const POSE_RISE_RAD_PER_FRAME = 0.0175;
/** Frames of a pose that stay out of the settling, so that it is reached at all. */
const POSE_HOLD_FRAMES = 10;
const LEG_JOINT_INDICES = [0, 1, 2, 3, 4, 9, 10, 11, 12, 13];
/** The tracker stands this long after taking over from a dedicated policy before the next move begins. */
const HAND_BACK_MARGIN_FRAMES = 25;
/** Hand-overs happen upright only: a little stricter than the firmware's -0.90, which reads rounded quaternions. */
const UPRIGHT_GZ = -0.92;

interface ClipChunk {
  frames: number;
  rootPos: Float32Array;
  rootQuat: Float32Array;
  rootLinVel: Float32Array;
  rootAngVel: Float32Array;
  jointPos: Float32Array;
  jointVel: Float32Array;
  beakPos: Float32Array;
  lockHead: boolean;
  isFlip: boolean;
  /** Ends in the exact posture a roll starts from, so that seam needs no blend. */
  isLeadIn?: boolean;
}

interface ScheduledSegment {
  startFrame: number;
  endFrame: number;
  chunk: ClipChunk;
  /** The card it plays; none for a pause between cards. */
  block?: BodyBlock;
  /** The dedicated policy that performs it. */
  skill?: string;
}

function makeEmptyChunk(frames: number, lockHead = false, isFlip = false): ClipChunk {
  return {
    frames,
    rootPos: new Float32Array(frames * 3),
    rootQuat: new Float32Array(frames * 4),
    rootLinVel: new Float32Array(frames * 3),
    rootAngVel: new Float32Array(frames * 3),
    jointPos: new Float32Array(frames * ACT_DIM),
    jointVel: new Float32Array(frames * ACT_DIM),
    beakPos: new Float32Array(frames),
    lockHead,
    isFlip,
  };
}

/** Create a steady standing hold chunk of `frames` frames. */
export function makeStillChunk(frames: number, defaultZ = 0.1165): ClipChunk {
  const n = Math.max(1, frames);
  const c = makeEmptyChunk(n, false, false);
  for (let i = 0; i < n; i++) {
    c.rootPos[i * 3 + 2] = defaultZ;
    c.rootQuat[i * 4] = 1;
    for (let j = 0; j < ACT_DIM; j++) {
      c.jointPos[i * ACT_DIM + j] = CANONICAL_DEFAULT_POSE[j];
    }
  }
  return c;
}

/** Largest leg joint angle (rad) between the first frame of a chunk and standing. */
function legBend(c: ClipChunk): number {
  return Math.max(...LEG_JOINT_INDICES.map((j) => Math.abs(c.jointPos[j] - CANONICAL_DEFAULT_POSE[j])));
}

/** Create a steady custom-pose chunk of `frames` frames. */
export function makePoseChunk(pose: CustomPoseSpec, frames: number): ClipChunk {
  const n = Math.max(2, frames);
  const c = makeEmptyChunk(n, false, false);
  const q = quatNormalize(pose.rootQuat);
  for (let i = 0; i < n; i++) {
    c.rootPos[i * 3 + 2] = pose.rootZ;
    c.rootQuat[i * 4] = q[0];
    c.rootQuat[i * 4 + 1] = q[1];
    c.rootQuat[i * 4 + 2] = q[2];
    c.rootQuat[i * 4 + 3] = q[3];
    for (let j = 0; j < ACT_DIM; j++) {
      c.jointPos[i * ACT_DIM + j] = pose.jointPos[j] ?? CANONICAL_DEFAULT_POSE[j];
    }
    c.beakPos[i] = pose.mouthOpen;
  }
  return c;
}

/** Resample a library clip to `targetFrames` with speed scaling or seamless looping. */
export function sampleClipChunk(
  clip: MotionClipData,
  targetFrames: number,
  speed: number,
  loop: boolean,
  lockHead: boolean,
  isFlip: boolean,
): ClipChunk {
  const n = Math.max(2, targetFrames);
  const out = makeEmptyChunk(n, lockHead, isFlip);
  const srcN = clip.frames;

  // When looping, cycle cleanly across clip length with continuous planar displacement accumulation.
  const endPosX = clip.rootPos[(srcN - 1) * 3] - clip.rootPos[0];
  const endPosY = clip.rootPos[(srcN - 1) * 3 + 1] - clip.rootPos[1];
  const startYaw = yawOfUpright([clip.rootQuat[0], clip.rootQuat[1], clip.rootQuat[2], clip.rootQuat[3]]);
  const endYaw = yawOfUpright([
    clip.rootQuat[(srcN - 1) * 4],
    clip.rootQuat[(srcN - 1) * 4 + 1],
    clip.rootQuat[(srcN - 1) * 4 + 2],
    clip.rootQuat[(srcN - 1) * 4 + 3],
  ]);
  const cycleYaw = endYaw - startYaw;

  let curCycle = 0;
  let accX = 0;
  let accY = 0;
  let accYaw = 0;

  for (let i = 0; i < n; i++) {
    let rawIdx = i * speed;
    if (loop && srcN > 1) {
      const cyc = Math.floor(rawIdx / (srcN - 1));
      while (curCycle < cyc) {
        const dqAcc = zRotQuat(accYaw);
        const stepDelta = quatApply(dqAcc, [endPosX, endPosY, 0]);
        accX += stepDelta[0];
        accY += stepDelta[1];
        accYaw += cycleYaw;
        curCycle++;
      }
      rawIdx = rawIdx - cyc * (srcN - 1);
    } else {
      rawIdx = Math.min(rawIdx, srcN - 1);
    }

    const i0 = Math.min(srcN - 1, Math.floor(rawIdx));
    const i1 = Math.min(srcN - 1, i0 + 1);
    const alpha = rawIdx - i0;

    let px = clip.rootPos[i0 * 3] * (1 - alpha) + clip.rootPos[i1 * 3] * alpha;
    let py = clip.rootPos[i0 * 3 + 1] * (1 - alpha) + clip.rootPos[i1 * 3 + 1] * alpha;
    const pz = clip.rootPos[i0 * 3 + 2] * (1 - alpha) + clip.rootPos[i1 * 3 + 2] * alpha;

    let q = slerp(
      [clip.rootQuat[i0 * 4], clip.rootQuat[i0 * 4 + 1], clip.rootQuat[i0 * 4 + 2], clip.rootQuat[i0 * 4 + 3]],
      [clip.rootQuat[i1 * 4], clip.rootQuat[i1 * 4 + 1], clip.rootQuat[i1 * 4 + 2], clip.rootQuat[i1 * 4 + 3]],
      alpha,
    );

    if (loop && curCycle > 0) {
      const dqAcc = zRotQuat(accYaw);
      const rel = quatApply(dqAcc, [px - clip.rootPos[0], py - clip.rootPos[1], 0]);
      px = accX + rel[0];
      py = accY + rel[1];
      q = quatNormalize(quatMul(dqAcc, q));
    }

    out.rootPos[i * 3] = px;
    out.rootPos[i * 3 + 1] = py;
    out.rootPos[i * 3 + 2] = pz;
    out.rootQuat[i * 4] = q[0];
    out.rootQuat[i * 4 + 1] = q[1];
    out.rootQuat[i * 4 + 2] = q[2];
    out.rootQuat[i * 4 + 3] = q[3];

    for (let j = 0; j < ACT_DIM; j++) {
      out.jointPos[i * ACT_DIM + j] =
        clip.jointPos[i0 * ACT_DIM + j] * (1 - alpha) + clip.jointPos[i1 * ACT_DIM + j] * alpha;
    }
  }

  recomputeChunkVelocities(out);
  return out;
}

function recomputeChunkVelocities(c: ClipChunk): void {
  const n = c.frames;
  if (n <= 1) return;
  for (let i = 0; i < n; i++) {
    const i0 = Math.max(0, i - 1);
    const i1 = Math.min(n - 1, i + 1);
    const span = (i1 - i0) * DANCE_DT;
    for (let k = 0; k < 3; k++) {
      c.rootLinVel[i * 3 + k] = (c.rootPos[i1 * 3 + k] - c.rootPos[i0 * 3 + k]) / span;
    }
    const q0: Quat = [c.rootQuat[i0 * 4], c.rootQuat[i0 * 4 + 1], c.rootQuat[i0 * 4 + 2], c.rootQuat[i0 * 4 + 3]];
    const q1: Quat = [c.rootQuat[i1 * 4], c.rootQuat[i1 * 4 + 1], c.rootQuat[i1 * 4 + 2], c.rootQuat[i1 * 4 + 3]];
    const w = angularVelFromQuats(q0, q1, span);
    c.rootAngVel[i * 3] = w[0];
    c.rootAngVel[i * 3 + 1] = w[1];
    c.rootAngVel[i * 3 + 2] = w[2];
    for (let j = 0; j < ACT_DIM; j++) {
      c.jointVel[i * ACT_DIM + j] = (c.jointPos[i1 * ACT_DIM + j] - c.jointPos[i0 * ACT_DIM + j]) / span;
    }
  }
}

/** The first `n` frames of a chunk; past its end the last frame is held. */
function resizeChunk(c: ClipChunk, n: number): ClipChunk {
  const out = makeEmptyChunk(n, c.lockHead, c.isFlip);
  for (const [src, dst] of [
    [c.rootPos, out.rootPos],
    [c.rootQuat, out.rootQuat],
    [c.rootLinVel, out.rootLinVel],
    [c.rootAngVel, out.rootAngVel],
    [c.jointPos, out.jointPos],
    [c.jointVel, out.jointVel],
    [c.beakPos, out.beakPos],
  ]) {
    const w = src.length / c.frames;
    for (let i = 0; i < n; i++) {
      const k = Math.min(i, c.frames - 1);
      dst.set(src.subarray(k * w, (k + 1) * w), i * w);
    }
  }
  return out;
}

/**
 * Put a second of steps on the spot in front of every roll.
 *
 * A roll swerves when the feet stand apart at the push-off, one ahead of the other. A spin, a kick or a one-legged stand
 * cut at the seam leaves them 3-6 cm apart, and a planted foot cannot slide back into place, it has to be lifted. The roll
 * itself stays on its beat; the card before it gives up its last second, or all of it when next to nothing would be left.
 *
 * Hand-made poses right before a roll are kept whole and the steps go in front of them (or into a pause among them), unless
 * they are too deep to roll out of: the duck takes a pose where it stands and comes out of it on the same spot. Within the
 * first second of a dance there is no time for the steps, but the feet are still together from before the start: the duck
 * just stands. A shortened roll in front (choreographies saved before rolls had a fixed length) is never cut in mid-air:
 * the next one launches from where it landed, or takes its place when there is no time to land.
 *
 * Returns the cards of which nothing is left.
 */
function squareFeetBeforeRolls(segments: ScheduledSegment[], leadIn: MotionClipData): BodyBlock[] {
  const lost: BodyBlock[] = [];
  const isPause = (g: ScheduledSegment) => !g.block || g.block.refId === "stand_still";
  const isShallowPose = (g: ScheduledSegment) => g.block?.kind === "pose" && legBend(g.chunk) <= SHALLOW_POSE_RAD;
  const replace = (first: number, count: number, by: ScheduledSegment) => {
    for (const g of segments.splice(first, count, by)) if (!isPause(g)) lost.push(g.block!);
  };
  for (let s = segments.length - 1; s > 0; s--) {
    if (!segments[s].chunk.isFlip) continue;
    let next = s; // the segment the steps go in front of
    for (let k = s - 1; k >= 0; k--) {
      if (isShallowPose(segments[k])) next = k;
      else if (!isPause(segments[k]) || segments[k].chunk.frames >= leadIn.frames) break;
    }
    if (next === 0) return lost; // only such poses so far: the feet have not moved since before the dance
    const end = segments[next].startFrame;
    let start = end - leadIn.frames;
    if (start < 0) {
      replace(0, next, { startFrame: 0, endFrame: end, chunk: makeStillChunk(end) });
      return lost;
    }
    let first = next;
    while (first > 0 && segments[first - 1].endFrame > start) first--;
    const cut = segments[first];
    const kept = start - cut.startFrame;
    const least = cut.chunk.isFlip ? ROLL_LANDED_FRAMES : MIN_CUT_FRAMES;
    if (cut.chunk.isFlip && kept < least && end - cut.startFrame >= ROLL_TO_ROLL_FRAMES) continue;
    if (kept >= least) {
      segments[first] = { ...cut, endFrame: start, chunk: resizeChunk(cut.chunk, kept) };
      first++;
    } else {
      start = cut.startFrame; // too short to blend in and out of: stand that much longer before the steps
    }
    const steps: ClipChunk = { ...leadIn, beakPos: new Float32Array(leadIn.frames), lockHead: true, isFlip: false };
    const chunk = { ...resizeChunk(steps, end - start), isLeadIn: true };
    replace(first, next - first, { startFrame: start, endFrame: end, chunk });
    s = first;
  }
  return lost;
}

/** Rotate and translate chunk in XY + yaw so frame 0 aligns seamlessly with (targetX, targetY, targetYaw). */
function rigidAlignChunk(chunk: ClipChunk, targetX: number, targetY: number, targetYaw: number): ClipChunk {
  const n = chunk.frames;
  const out = makeEmptyChunk(n, chunk.lockHead, chunk.isFlip);
  out.isLeadIn = chunk.isLeadIn;
  out.jointPos.set(chunk.jointPos);
  out.jointVel.set(chunk.jointVel);
  out.beakPos.set(chunk.beakPos);

  const p0x = chunk.rootPos[0];
  const p0y = chunk.rootPos[1];
  const y0 = yawOfUpright([chunk.rootQuat[0], chunk.rootQuat[1], chunk.rootQuat[2], chunk.rootQuat[3]]);
  const dq = zRotQuat(targetYaw - y0);

  for (let i = 0; i < n; i++) {
    const rp = quatApply(dq, [chunk.rootPos[i * 3] - p0x, chunk.rootPos[i * 3 + 1] - p0y, chunk.rootPos[i * 3 + 2]]);
    out.rootPos[i * 3] = rp[0] + targetX;
    out.rootPos[i * 3 + 1] = rp[1] + targetY;
    out.rootPos[i * 3 + 2] = rp[2];

    const rq = quatNormalize(
      quatMul(dq, [chunk.rootQuat[i * 4], chunk.rootQuat[i * 4 + 1], chunk.rootQuat[i * 4 + 2], chunk.rootQuat[i * 4 + 3]]),
    );
    out.rootQuat[i * 4] = rq[0];
    out.rootQuat[i * 4 + 1] = rq[1];
    out.rootQuat[i * 4 + 2] = rq[2];
    out.rootQuat[i * 4 + 3] = rq[3];

    const rv = quatApply(dq, [chunk.rootLinVel[i * 3], chunk.rootLinVel[i * 3 + 1], chunk.rootLinVel[i * 3 + 2]]);
    out.rootLinVel[i * 3] = rv[0];
    out.rootLinVel[i * 3 + 1] = rv[1];
    out.rootLinVel[i * 3 + 2] = rv[2];

    const rw = quatApply(dq, [chunk.rootAngVel[i * 3], chunk.rootAngVel[i * 3 + 1], chunk.rootAngVel[i * 3 + 2]]);
    out.rootAngVel[i * 3] = rw[0];
    out.rootAngVel[i * 3 + 1] = rw[1];
    out.rootAngVel[i * 3 + 2] = rw[2];
  }
  return out;
}

/** Synthesize `nSteps` Hermite + SLERP transition frames between end of `a` and start of aligned `b`. */
function makeTransitionChunk(
  a: ClipChunk,
  b: ClipChunk,
  nSteps: number,
  groundClearance?: GroundClearanceFn,
): ClipChunk {
  const n = Math.max(1, nSteps);
  const out = makeEmptyChunk(n, false, false);
  const aLast = a.frames - 1;

  const p0 = [a.rootPos[aLast * 3], a.rootPos[aLast * 3 + 1], a.rootPos[aLast * 3 + 2]];
  const v0 = [a.rootLinVel[aLast * 3] * 0.5, a.rootLinVel[aLast * 3 + 1] * 0.5, a.rootLinVel[aLast * 3 + 2] * 0.5];
  const p1 = [b.rootPos[0], b.rootPos[1], b.rootPos[2]];
  const v1 = [b.rootLinVel[0] * 0.5, b.rootLinVel[1] * 0.5, b.rootLinVel[2] * 0.5];
  const rootH = hermiteSegment(p0, v0, p1, v1, 3, n, DANCE_DT);
  out.rootPos.set(rootH.pos);

  const jp0 = a.jointPos.subarray(aLast * ACT_DIM, (aLast + 1) * ACT_DIM);
  const jv0 = Float32Array.from(a.jointVel.subarray(aLast * ACT_DIM, (aLast + 1) * ACT_DIM), (v) => v * 0.5);
  const jp1 = b.jointPos.subarray(0, ACT_DIM);
  const jv1 = Float32Array.from(b.jointVel.subarray(0, ACT_DIM), (v) => v * 0.5);
  const jointH = hermiteSegment(jp0, jv0, jp1, jv1, ACT_DIM, n, DANCE_DT);
  out.jointPos.set(jointH.pos);
  out.jointVel.set(jointH.vel);

  const q0: Quat = [a.rootQuat[aLast * 4], a.rootQuat[aLast * 4 + 1], a.rootQuat[aLast * 4 + 2], a.rootQuat[aLast * 4 + 3]];
  const q1: Quat = [b.rootQuat[0], b.rootQuat[1], b.rootQuat[2], b.rootQuat[3]];
  const qChain: Quat[] = [q0];
  for (let k = 0; k < n; k++) {
    const s = (k + 1) / (n + 1);
    const qs = slerp(q0, q1, s);
    qChain.push(qs);
    out.rootQuat[k * 4] = qs[0];
    out.rootQuat[k * 4 + 1] = qs[1];
    out.rootQuat[k * 4 + 2] = qs[2];
    out.rootQuat[k * 4 + 3] = qs[3];
    out.beakPos[k] = a.beakPos[aLast] * (1 - s) + b.beakPos[0] * s;

    // Ground clearance matching build_v2_library.py (keep sole geom center >= 0.004 m)
    if (groundClearance) {
      const rp: [number, number, number] = [out.rootPos[k * 3], out.rootPos[k * 3 + 1], out.rootPos[k * 3 + 2]];
      const minZ = groundClearance(rp, qs, out.jointPos.subarray(k * ACT_DIM, (k + 1) * ACT_DIM));
      if (minZ < 0.004) {
        out.rootPos[k * 3 + 2] += 0.004 - minZ;
      }
    }
  }
  qChain.push(q1);

  for (let k = 0; k < n; k++) {
    const w = angularVelFromQuats(qChain[k], qChain[k + 2], 2 * DANCE_DT);
    out.rootAngVel[k * 3] = w[0];
    out.rootAngVel[k * 3 + 1] = w[1];
    out.rootAngVel[k * 3 + 2] = w[2];

    const prevP = k === 0 ? p0 : [out.rootPos[(k - 1) * 3], out.rootPos[(k - 1) * 3 + 1], out.rootPos[(k - 1) * 3 + 2]];
    const nextP = k === n - 1 ? p1 : [out.rootPos[(k + 1) * 3], out.rootPos[(k + 1) * 3 + 1], out.rootPos[(k + 1) * 3 + 2]];
    out.rootLinVel[k * 3] = (nextP[0] - prevP[0]) / (2 * DANCE_DT);
    out.rootLinVel[k * 3 + 1] = (nextP[1] - prevP[1]) / (2 * DANCE_DT);
    out.rootLinVel[k * 3 + 2] = (nextP[2] - prevP[2]) / (2 * DANCE_DT);
  }
  return out;
}

/** How long a dance lasts: until its last block ends, and at least 4 s so that an empty timeline can be previewed. */
export function danceLengthSec(project: DanceProject): number {
  return Math.max(4, ...[...project.bodyBlocks, ...project.overlayBlocks].map((b) => b.startSec + b.durationSec));
}

/**
 * Compile a full DanceProject into a continuous 50 Hz trajectory aligned to timeline seconds.
 *
 * Timeline times are preserved faithfully so choreography stays locked to music beats:
 * transitions carve smoothly across block seams instead of shifting later blocks out of beat.
 */
export function compileDanceProject(
  project: DanceProject,
  clipMetaMap: Map<string, BodyClipMeta>,
  clipDataMap: Map<string, MotionClipData>,
  emotionDataMap: Map<string, EmotionClipData>,
  jointRanges: Record<string, [number, number]>,
  lipSyncEnvelope?: Float32Array | null,
  groundClearance?: GroundClearanceFn,
): CompiledTrajectory {
  const poseMap = new Map(project.customPoses.map((p) => [p.id, p]));
  const sortedBody = [...project.bodyBlocks].sort((a, b) => a.startSec - b.startSec);

  const totalFrames = Math.round(danceLengthSec(project) * DANCE_FPS);

  // Build ordered timeline segments covering [0, totalFrames) with no gaps or overlaps.
  const segments: ScheduledSegment[] = [];
  let cursor = 0;

  for (const blk of sortedBody) {
    let sFrame = Math.max(cursor, Math.round(blk.startSec * DANCE_FPS));
    const eFrame = Math.min(totalFrames, Math.max(sFrame + 4, Math.round((blk.startSec + blk.durationSec) * DANCE_FPS)));
    if (sFrame >= totalFrames) break;
    const durFrames = eFrame - sFrame;
    if (durFrames < 2) continue;

    if (sFrame > cursor) {
      segments.push({ startFrame: cursor, endFrame: sFrame, chunk: makeStillChunk(sFrame - cursor) });
    }

    let chunk: ClipChunk;
    let skill: string | undefined;
    if (blk.kind === "pose") {
      const pose = poseMap.get(blk.refId);
      chunk = pose ? makePoseChunk(pose, durFrames) : makeStillChunk(durFrames);
    } else {
      const clip = clipDataMap.get(blk.refId);
      const meta = clipMetaMap.get(blk.refId);
      if (clip && meta) {
        const speed = meta.speedLocked ? 1.0 : Math.min(meta.maxSpeed, Math.max(meta.minSpeed, blk.speed));
        const isFlip = meta.id === "roulade";
        if (project.skillMode !== "tracker") skill = meta.skill;
        chunk = sampleClipChunk(clip, durFrames, speed, blk.loop && !meta.speedLocked, meta.lockHead, isFlip);
      } else {
        chunk = makeStillChunk(durFrames);
      }
    }

    segments.push({ startFrame: sFrame, endFrame: eFrame, chunk, block: blk, skill });
    cursor = eFrame;
  }

  if (cursor < totalFrames) {
    segments.push({ startFrame: cursor, endFrame: totalFrames, chunk: makeStillChunk(totalFrames - cursor) });
  }
  if (segments.length === 0) {
    segments.push({ startFrame: 0, endFrame: totalFrames, chunk: makeStillChunk(totalFrames) });
  }
  const leadIn = clipDataMap.get(ROLL_LEAD_IN_ID);
  const lostBlocks = leadIn ? squareFeetBeforeRolls(segments, leadIn) : [];

  // Allocate full output buffers.
  const rootPos = new Float32Array(totalFrames * 3);
  const rootQuat = new Float32Array(totalFrames * 4);
  const rootLinVel = new Float32Array(totalFrames * 3);
  const rootAngVel = new Float32Array(totalFrames * 3);
  const jointPos = new Float32Array(totalFrames * ACT_DIM);
  const jointVel = new Float32Array(totalFrames * ACT_DIM);
  const beakPos = new Float32Array(totalFrames);
  const lockHeadMask = new Uint8Array(totalFrames);
  const transitionFrames: number[] = [];

  // Align each segment rigidly to the previous segment's terminal XY + yaw,
  // carving a smooth 0.24..0.36 s Hermite+SLERP transition centered across each seam
  // so beat timing stays exact!
  const alignedChunks: ClipChunk[] = [];
  let curX = 0;
  let curY = 0;
  let curYaw = 0;
  for (let s = 0; s < segments.length; s++) {
    const aligned = rigidAlignChunk(segments[s].chunk, curX, curY, curYaw);
    alignedChunks.push(aligned);
    const last = aligned.frames - 1;
    curX = aligned.rootPos[last * 3];
    curY = aligned.rootPos[last * 3 + 1];
    curYaw = yawOfUpright([
      aligned.rootQuat[last * 4],
      aligned.rootQuat[last * 4 + 1],
      aligned.rootQuat[last * 4 + 2],
      aligned.rootQuat[last * 4 + 3],
    ]);
  }

  const writeRange = (src: ClipChunk, srcStart: number, dstStart: number, count: number) => {
    for (let k = 0; k < count; k++) {
      const si = srcStart + k;
      const di = dstStart + k;
      if (di < 0 || di >= totalFrames || si < 0 || si >= src.frames) continue;
      rootPos.set(src.rootPos.subarray(si * 3, si * 3 + 3), di * 3);
      rootQuat.set(src.rootQuat.subarray(si * 4, si * 4 + 4), di * 4);
      rootLinVel.set(src.rootLinVel.subarray(si * 3, si * 3 + 3), di * 3);
      rootAngVel.set(src.rootAngVel.subarray(si * 3, si * 3 + 3), di * 3);
      jointPos.set(src.jointPos.subarray(si * ACT_DIM, (si + 1) * ACT_DIM), di * ACT_DIM);
      jointVel.set(src.jointVel.subarray(si * ACT_DIM, (si + 1) * ACT_DIM), di * ACT_DIM);
      beakPos[di] = src.beakPos[si];
      lockHeadMask[di] = src.lockHead ? 1 : 0;
    }
  };

  // First copy all aligned segments directly at their exact beat frames.
  for (let s = 0; s < segments.length; s++) {
    writeRange(alignedChunks[s], 0, segments[s].startFrame, segments[s].endFrame - segments[s].startFrame);
  }

  // Smoothly blend every seam with Hermite + SLERP + ground clearance without shifting later blocks.
  for (let s = 0; s < segments.length - 1; s++) {
    const segA = segments[s];
    const segB = segments[s + 1];
    const chunkA = alignedChunks[s];
    const chunkB = alignedChunks[s + 1];
    // Preserve high-energy flip launch (chunkB.isFlip) intact from frame 0 by shifting
    // the whole settle blend into chunkA's tail, so the duck enters a roll upright and still.
    let halfA: number;
    let halfB: number;
    if (chunkA.isLeadIn && chunkB.isFlip) {
      continue;
    } else if (chunkB.isFlip || chunkB.isLeadIn) {
      halfA = Math.min(SETTLE_FRAMES, Math.floor(chunkA.frames / 2));
      if (chunkB.isFlip && segA.block?.kind === "pose") {
        halfA = Math.max(halfA, Math.min(Math.round(legBend(chunkA) / POSE_RISE_RAD_PER_FRAME), chunkA.frames - POSE_HOLD_FRAMES));
      }
      halfB = chunkB.isLeadIn ? LEAD_IN_BLEND_FRAMES : 0;
    } else if (chunkA.isFlip) {
      halfA = Math.min(2, Math.floor(chunkA.frames / 6));
      halfB = Math.min(12, Math.floor(chunkB.frames / 3));
    } else {
      const desiredHalf = 7; // 0.28 s window
      halfA = Math.min(desiredHalf, Math.floor(chunkA.frames / 3));
      halfB = Math.min(desiredHalf, Math.floor(chunkB.frames / 3));
    }
    const nTrans = halfA + halfB;
    if (nTrans < 2) continue;

    const seamFrame = segA.endFrame;
    const startA = seamFrame - halfA;
    const anchorAIdx = Math.max(0, startA - 1 - segA.startFrame);
    const anchorBIdx = Math.min(chunkB.frames - 1, halfB);

    const sliceA = makeEmptyChunk(1);
    const sliceB = makeEmptyChunk(1);
    const copyFrame = (src: ClipChunk, idx: number, dst: ClipChunk) => {
      dst.rootPos.set(src.rootPos.subarray(idx * 3, idx * 3 + 3));
      dst.rootQuat.set(src.rootQuat.subarray(idx * 4, idx * 4 + 4));
      dst.rootLinVel.set(src.rootLinVel.subarray(idx * 3, idx * 3 + 3));
      dst.rootAngVel.set(src.rootAngVel.subarray(idx * 3, idx * 3 + 3));
      dst.jointPos.set(src.jointPos.subarray(idx * ACT_DIM, (idx + 1) * ACT_DIM));
      dst.jointVel.set(src.jointVel.subarray(idx * ACT_DIM, (idx + 1) * ACT_DIM));
      dst.beakPos[0] = src.beakPos[idx];
    };
    copyFrame(chunkA, anchorAIdx, sliceA);
    copyFrame(chunkB, anchorBIdx, sliceB);

    const tr = makeTransitionChunk(sliceA, sliceB, nTrans, groundClearance);
    if (chunkA.lockHead || chunkB.lockHead) tr.lockHead = true;
    writeRange(tr, 0, startA, nTrans);
    transitionFrames.push(seamFrame);
  }

  // Apply overlay track: head emotions (cosine faded & masked during head-locked tricks), mouth, quack cues.
  const soundCues: SoundCue[] = [];
  for (const ov of project.overlayBlocks) {
    const sFrame = Math.max(0, Math.round(ov.startSec * DANCE_FPS));
    const eFrame = Math.min(totalFrames, Math.round((ov.startSec + ov.durationSec) * DANCE_FPS));
    if (ov.kind === "quack") {
      if (sFrame < totalFrames) {
        soundCues.push({ frame: sFrame, timeSec: sFrame * DANCE_DT, tag: ov.refId as SoundTag });
        // Briefly open beak while quacking
        const qEnd = Math.min(totalFrames, sFrame + 14);
        for (let f = sFrame; f < qEnd; f++) {
          const env = Math.sin(((f - sFrame) / Math.max(1, qEnd - sFrame)) * Math.PI);
          beakPos[f] = Math.max(beakPos[f], 0.9 * env);
        }
      }
      continue;
    }
    if (ov.kind === "mouth") {
      const fade = Math.min(5, Math.floor((eFrame - sFrame) / 3));
      for (let f = sFrame; f < eFrame; f++) {
        let w = 1;
        if (fade > 0 && f - sFrame < fade) w = (f - sFrame) / fade;
        else if (fade > 0 && eFrame - 1 - f < fade) w = (eFrame - 1 - f) / fade;
        beakPos[f] = Math.max(beakPos[f], w);
      }
      continue;
    }
    if (ov.kind === "emotion") {
      const emo = emotionDataMap.get(ov.refId);
      if (!emo || eFrame <= sFrame) continue;
      const len = eFrame - sFrame;
      const fadeFrames = Math.min(10, Math.floor(len / 4));
      for (let k = 0; k < len; k++) {
        const f = sFrame + k;
        if (lockHeadMask[f]) continue;
        let w = 1;
        if (fadeFrames > 0 && k < fadeFrames) {
          w = 0.5 - 0.5 * Math.cos((Math.PI * k) / fadeFrames);
        } else if (fadeFrames > 0 && len - 1 - k < fadeFrames) {
          w = 0.5 - 0.5 * Math.cos((Math.PI * (len - 1 - k)) / fadeFrames);
        }
        const srcIdx = Math.min(emo.frames - 1, Math.floor((k / Math.max(1, len - 1)) * (emo.frames - 1)));
        for (let h = 0; h < HEAD_JOINT_INDICES.length; h++) {
          const jIdx = HEAD_JOINT_INDICES[h];
          const jName = CANONICAL_JOINT_NAMES[jIdx];
          const rng = jointRanges[jName];
          let nextVal = jointPos[f * ACT_DIM + jIdx] + w * emo.headDelta[srcIdx * 4 + h];
          if (rng) nextVal = Math.max(rng[0], Math.min(rng[1], nextVal));
          jointPos[f * ACT_DIM + jIdx] = nextVal;
        }
      }
    }
  }

  // Optional auto lip-sync from music audio envelope
  if (project.autoLipSync && lipSyncEnvelope && lipSyncEnvelope.length > 0) {
    const nEnv = Math.min(totalFrames, lipSyncEnvelope.length);
    for (let f = 0; f < nEnv; f++) {
      beakPos[f] = Math.max(beakPos[f], Math.min(1, lipSyncEnvelope[f]));
    }
  }

  // Recompute head joint velocities after emotion overlays so joint_vel stays 100% consistent with joint_pos.
  for (let f = 0; f < totalFrames; f++) {
    const f0 = Math.max(0, f - 1);
    const f1 = Math.min(totalFrames - 1, f + 1);
    const span = Math.max(DANCE_DT, (f1 - f0) * DANCE_DT);
    for (const jIdx of HEAD_JOINT_INDICES) {
      jointVel[f * ACT_DIM + jIdx] = (jointPos[f1 * ACT_DIM + jIdx] - jointPos[f0 * ACT_DIM + jIdx]) / span;
    }
  }

  soundCues.sort((a, b) => a.frame - b.frame);

  const skillSegments = segments.flatMap((s) =>
    s.skill ? [skillSegment(s.skill, s.startFrame, s.endFrame, rootQuat, totalFrames)] : [],
  );

  return {
    fps: DANCE_FPS,
    frames: totalFrames,
    durationSec: totalFrames * DANCE_DT,
    rootPos,
    rootQuat,
    rootLinVel,
    rootAngVel,
    jointPos,
    jointVel,
    beakPos,
    soundCues,
    transitionFrames,
    lockHeadMask,
    lostBlockIds: lostBlocks.map((b) => b.id),
    skillSegments,
  };
}

/** Hand-over frames of a move that fills [start, end): both ends lie where the reference trunk stands upright. */
function skillSegment(
  policy: string,
  start: number,
  end: number,
  rootQuat: Float32Array,
  totalFrames: number,
): SkillSegment {
  const upright = (f: number) => {
    const k = Math.min(f, totalFrames - 1) * 4;
    return quatApplyInverse([rootQuat[k], rootQuat[k + 1], rootQuat[k + 2], rootQuat[k + 3]], [0, 0, -1])[2] <= UPRIGHT_GZ;
  };
  let startFrame = start;
  while (startFrame < end - 1 && !upright(startFrame)) startFrame++;
  // A dance that ends with this move has nothing to get ready for.
  let endFrame = end < totalFrames ? Math.max(startFrame + 1, end - HAND_BACK_MARGIN_FRAMES) : totalFrames;
  while (endFrame < totalFrames && !upright(endFrame)) endFrame++;
  return { startFrame, endFrame, policy };
}
