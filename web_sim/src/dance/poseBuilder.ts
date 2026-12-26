/**
 * Intuitive custom-pose builder ("自捏姿势") for MiniDuck HD-1910.
 *
 * Joint sign conventions verified directly against MuJoCo `robot_allcollisions.xml`
 * and real HD-1910 teacher poses (`kniebeuge`, `flamingo`, `stand-poses`):
 *   - Left & right hip_pitch / knee / ankle have opposite mounting signs.
 *   - Left & right hip_roll share the +X axis (positive swings foot toward +Y left).
 *   - head_yaw positive looks left (+Y); head_pitch positive nods down.
 *   - Ground clearance uses MuJoCo FK so the lowest foot sole rests cleanly at z >= 0.004 m.
 */
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES } from "../sim/policyConfig";
import { ACT_DIM } from "../sim/types";
import { eulerRpyToQuat, type Quat } from "./math";
import type { CustomPoseSpec, GroundClearanceFn, PoseSliders } from "./types";

export const DEFAULT_SLIDERS: PoseSliders = {
  crouch: 0,
  lean: 0,
  sway: 0,
  footLift: 0,
  neckPitch: 0,
  headPitch: 0,
  headYaw: 0,
  headRoll: 0,
  mouth: 0,
};

export interface PosePreset {
  label: string;
  emoji: string;
  color: string;
  sliders: PoseSliders;
}

export const FUN_POSE_PRESETS: readonly PosePreset[] = [
  {
    label: "歪头杀",
    emoji: "",
    color: "#0284c7",
    sliders: { crouch: 0.15, lean: 0.06, sway: -0.1, footLift: 0, neckPitch: -0.15, headPitch: -0.12, headYaw: 0.45, headRoll: 0.36, mouth: 0.3 },
  },
  {
    label: "超低深蹲",
    emoji: "",
    color: "#16a34a",
    sliders: { crouch: 0.9, lean: 0.12, sway: 0, footLift: 0, neckPitch: 0.2, headPitch: -0.35, headYaw: 0, headRoll: 0, mouth: 0.2 },
  },
  {
    label: "金鸡独立",
    emoji: "",
    color: "#db2777",
    sliders: { crouch: 0.1, lean: 0.04, sway: -0.12, footLift: 0.85, neckPitch: -0.25, headPitch: -0.1, headYaw: -0.3, headRoll: -0.22, mouth: 0.5 },
  },
  {
    label: "傲娇仰头",
    emoji: "",
    color: "#9333ea",
    sliders: { crouch: -0.15, lean: -0.18, sway: 0.08, footLift: 0, neckPitch: -0.5, headPitch: -0.38, headYaw: -0.4, headRoll: 0.18, mouth: 0.0 },
  },
  {
    label: "深鞠一躬",
    emoji: "",
    color: "#0d9488",
    sliders: { crouch: 0.25, lean: 0.36, sway: 0, footLift: 0, neckPitch: 0.42, headPitch: 0.35, headYaw: 0, headRoll: 0, mouth: 0.0 },
  },
  {
    label: "开心大笑",
    emoji: "",
    color: "#d97706",
    sliders: { crouch: 0.2, lean: -0.08, sway: 0.12, footLift: -0.45, neckPitch: -0.3, headPitch: -0.42, headYaw: 0.25, headRoll: -0.28, mouth: 1.0 },
  },
];

export const JOINT_LABELS_ZH: readonly string[] = [
  "左髋偏航", "左髋侧摆", "左髋俯仰", "左膝关节", "左踝关节",
  "颈部俯仰", "头部俯仰", "头部左右转", "头部歪头",
  "右髋偏航", "右髋侧摆", "右髋俯仰", "右膝关节", "右踝关节",
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Solve grounded MiniDuck pose from student-friendly sliders + optional per-joint offsets.
 */
export function solveCustomPose(
  sliders: PoseSliders,
  jointOffsets: readonly number[],
  jointRanges: Record<string, [number, number]>,
  groundClearance?: GroundClearanceFn,
): { rootZ: number; rootQuat: Quat; jointPos: number[]; mouthOpen: number } {
  const q = Array.from(CANONICAL_DEFAULT_POSE);

  // 1. Squat / stretch (measured directly from AlainSIA/kniebeuge)
  const c = sliders.crouch;
  q[2] += 0.52 * c;   // left_hip_pitch
  q[3] += 1.00 * c;   // left_knee
  q[4] += 0.44 * c;   // left_ankle
  q[11] += -0.51 * c; // right_hip_pitch
  q[12] += -0.99 * c; // right_knee
  q[13] += -0.43 * c; // right_ankle

  // 2. Trunk forward/back lean with compensating hip pitch so shins stay planted
  const lean = sliders.lean;
  q[2] += -0.85 * lean;
  q[11] += 0.85 * lean;
  q[4] += -0.25 * lean;
  q[13] += 0.25 * lean;

  // 3. Trunk left/right sway with compensating hip roll
  const sway = sliders.sway;
  q[1] += -0.95 * sway;
  q[10] += -0.95 * sway;

  // 4. One-foot lift (-1 lifts left foot, +1 lifts right foot)
  const lift = sliders.footLift;
  let rollExtra = 0;
  if (lift < -0.01) {
    const a = -lift;
    q[2] += -0.48 * a;
    q[3] += 0.92 * a;
    q[4] += 0.35 * a;
    rollExtra = 0.11 * a; // weight shifts slightly right
    q[10] += -0.11 * a;
  } else if (lift > 0.01) {
    const a = lift;
    q[11] += 0.48 * a;
    q[12] += -0.92 * a;
    q[13] += -0.35 * a;
    rollExtra = -0.11 * a; // weight shifts slightly left
    q[1] += 0.11 * a;
  }

  // 5. Expressive neck + head (4 DoF)
  q[5] += sliders.neckPitch;
  q[6] += sliders.headPitch;
  q[7] += sliders.headYaw;
  q[8] += sliders.headRoll;

  // 6. Optional fine-tune joint offsets
  for (let i = 0; i < ACT_DIM; i++) {
    q[i] += jointOffsets[i] ?? 0;
    const rng = jointRanges[CANONICAL_JOINT_NAMES[i]];
    if (rng) {
      q[i] = clamp(q[i], rng[0], rng[1]);
    }
  }

  const rootQuat = eulerRpyToQuat(sway + rollExtra, lean, 0);

  // Estimate initial root height and refine via MuJoCo FK sole height when available
  let rootZ = Math.max(0.068, 0.117 - 0.032 * Math.max(0, c) + 0.01 * Math.max(0, -c));
  if (groundClearance) {
    const soleZ = groundClearance([0, 0, rootZ], rootQuat, q);
    // Keep lowest sole geom center right on floor (0.005 m matches standing height)
    const targetSoleZ = 0.0055;
    rootZ = Math.max(0.055, rootZ + (targetSoleZ - soleZ));
  }

  return {
    rootZ,
    rootQuat,
    jointPos: q,
    mouthOpen: clamp(sliders.mouth, 0, 1),
  };
}

/** Mirror left/right pose sliders and per-joint offsets cleanly. */
export function mirrorPoseInputs(
  sliders: PoseSliders,
  jointOffsets: readonly number[],
): { sliders: PoseSliders; jointOffsets: number[] } {
  const mirroredSliders: PoseSliders = {
    ...sliders,
    sway: -sliders.sway,
    footLift: -sliders.footLift,
    headYaw: -sliders.headYaw,
    headRoll: -sliders.headRoll,
  };
  const off = new Array<number>(ACT_DIM).fill(0);
  // Swap left [0..4] <-> right [9..13] with opposite mounting signs for yaw/pitch/knee/ankle & roll
  off[0] = -(jointOffsets[9] ?? 0);
  off[1] = -(jointOffsets[10] ?? 0);
  off[2] = -(jointOffsets[11] ?? 0);
  off[3] = -(jointOffsets[12] ?? 0);
  off[4] = -(jointOffsets[13] ?? 0);
  off[5] = jointOffsets[5] ?? 0;
  off[6] = jointOffsets[6] ?? 0;
  off[7] = -(jointOffsets[7] ?? 0);
  off[8] = -(jointOffsets[8] ?? 0);
  off[9] = -(jointOffsets[0] ?? 0);
  off[10] = -(jointOffsets[1] ?? 0);
  off[11] = -(jointOffsets[2] ?? 0);
  off[12] = -(jointOffsets[3] ?? 0);
  off[13] = -(jointOffsets[4] ?? 0);
  return { sliders: mirroredSliders, jointOffsets: off };
}

/** Generate a playful random pose within comfortable, fun ranges. */
export function randomFunSliders(seedFn: () => number = Math.random): PoseSliders {
  const r = (lo: number, hi: number) => lo + (hi - lo) * seedFn();
  const pickLift = seedFn() < 0.35 ? r(-0.8, 0.8) : 0;
  return {
    crouch: Math.round(r(-0.1, 0.75) * 20) / 20,
    lean: Math.round(r(-0.18, 0.28) * 20) / 20,
    sway: Math.round(r(-0.18, 0.18) * 20) / 20,
    footLift: Math.round(pickLift * 20) / 20,
    neckPitch: Math.round(r(-0.45, 0.35) * 20) / 20,
    headPitch: Math.round(r(-0.4, 0.35) * 20) / 20,
    headYaw: Math.round(r(-0.85, 0.85) * 20) / 20,
    headRoll: Math.round(r(-0.38, 0.38) * 20) / 20,
    mouth: seedFn() < 0.5 ? Math.round(r(0.2, 1.0) * 10) / 10 : 0,
  };
}

export function createCustomPoseSpec(
  id: string,
  label: string,
  emoji: string,
  color: string,
  defaultBeats: number,
  sliders: PoseSliders,
  jointOffsets: readonly number[],
  jointRanges: Record<string, [number, number]>,
  groundClearance?: GroundClearanceFn,
): CustomPoseSpec {
  const solved = solveCustomPose(sliders, jointOffsets, jointRanges, groundClearance);
  return {
    id,
    label,
    emoji,
    color,
    defaultBeats,
    sliders: { ...sliders },
    jointOffsets: Array.from({ length: ACT_DIM }, (_, i) => jointOffsets[i] ?? 0),
    rootZ: solved.rootZ,
    rootQuat: solved.rootQuat,
    jointPos: solved.jointPos,
    mouthOpen: solved.mouthOpen,
  };
}
