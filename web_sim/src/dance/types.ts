import type { SoundTag } from "../sim/types";

export const DANCE_FPS = 50;
export const DANCE_DT = 1 / DANCE_FPS;
export const BODY_STRIDE = 41;
export const EMOTION_STRIDE = 4;
export const HEAD_JOINT_INDICES = [5, 6, 7, 8] as const;

export type BodyCategory = "groove" | "footwork" | "trick" | "pose";

export interface BodyClipMeta {
  id: string;
  label: string;
  emoji: string;
  category: BodyCategory;
  color: string;
  frames: number;
  durationSec: number;
  lockHead: boolean;
  speedLocked: boolean;
  minSpeed: number;
  maxSpeed: number;
  defaultBeats: number;
  byteOffset: number;
  byteLength: number;
  sourceFile?: string;
  /** Factory policy trained for exactly this move; in "dedicated" mode it does the move instead of the tracker. */
  skill?: string;
}

export interface EmotionClipMeta {
  id: string;
  label: string;
  emoji: string;
  color: string;
  frames: number;
  durationSec: number;
  byteOffset: number;
  byteLength: number;
  sourceFile?: string;
}

export interface ColMeshPackEntry {
  file: string;
  byteOffset: number;
  byteLength: number;
}

export interface ColMeshesPackMeta {
  binary: string;
  totalBytes: number;
  sha256: string;
  entries: ColMeshPackEntry[];
}

export interface DefaultTrackerModelMeta {
  path: string;
  name: string;
  format: "mdp" | "onnx";
  bytes: number;
  sha256: string;
}

/** Steps on the spot that square the feet before a roll: packed like a body clip, never offered as a card. */
export const ROLL_LEAD_IN_ID = "roll_lead_in";

export interface DanceManifest {
  version: number;
  fps: number;
  bodyStride: number;
  emotionStride: number;
  binary: string;
  totalBytes: number;
  bodyClips: BodyClipMeta[];
  rollLeadIn?: Pick<BodyClipMeta, "id" | "frames" | "byteOffset" | "byteLength" | "sourceFile">;
  emotionClips: EmotionClipMeta[];
  kinematics?: string;
  colMeshesPack?: ColMeshesPackMeta;
  defaultModel?: DefaultTrackerModelMeta;
}

export interface MotionClipData {
  id: string;
  frames: number;
  /** Packed (T, 3) */
  rootPos: Float32Array;
  /** Packed (T, 4) wxyz */
  rootQuat: Float32Array;
  /** Packed (T, 3) */
  rootLinVel: Float32Array;
  /** Packed (T, 3) */
  rootAngVel: Float32Array;
  /** Packed (T, 14) */
  jointPos: Float32Array;
  /** Packed (T, 14) */
  jointVel: Float32Array;
}

export interface EmotionClipData {
  id: string;
  frames: number;
  /** Packed (T, 4) additive deltas for [neck_pitch, head_pitch, head_yaw, head_roll] */
  headDelta: Float32Array;
}

export interface PoseSliders {
  /** -0.25 (stretch tall) .. +1.0 (deep squat) */
  crouch: number;
  /** -0.30 (lean back) .. +0.42 (lean forward / bow) */
  lean: number;
  /** -0.25 (sway left) .. +0.25 (sway right) */
  sway: number;
  /** -1.0 (lift left foot) .. 0 (both feet) .. +1.0 (lift right foot) */
  footLift: number;
  /** -0.7 (neck back) .. +0.6 (neck forward) */
  neckPitch: number;
  /** -0.6 (look up) .. +0.6 (look down) */
  headPitch: number;
  /** -1.2 (look right) .. +1.2 (look left) */
  headYaw: number;
  /** -0.42 (tilt right) .. +0.42 (tilt left) */
  headRoll: number;
  /** 0.0 (closed) .. 1.0 (wide open) */
  mouth: number;
}

export interface CustomPoseSpec {
  id: string;
  label: string;
  emoji: string;
  color: string;
  defaultBeats: number;
  sliders: PoseSliders;
  /** Optional fine-tune offsets per joint (14 rad), added on top of slider pose. */
  jointOffsets: number[];
  /** Computed grounded pose ready for immediate playback & timeline compilation. */
  rootZ: number;
  rootQuat: [number, number, number, number];
  jointPos: number[];
  mouthOpen: number;
}

export interface BodyBlock {
  id: string;
  kind: "clip" | "pose";
  refId: string;
  label: string;
  emoji: string;
  color: string;
  startSec: number;
  durationSec: number;
  speed: number;
  loop: boolean;
}

export interface OverlayBlock {
  id: string;
  kind: "emotion" | "mouth" | "quack";
  refId: string; // emotion clip id | "open" | SoundTag
  label: string;
  emoji: string;
  color: string;
  startSec: number;
  durationSec: number;
}

export type TimelineBlock = BodyBlock | OverlayBlock;

/**
 * Who performs the moves that have a policy of their own (`BodyClipMeta.skill`): that policy, which is steadier, or the
 * SuperMimic tracker like everything else.
 */
export type SkillMode = "dedicated" | "tracker";

export interface DanceProject {
  version: 1;
  title: string;
  /** What the dance is called on the robot (`boardName.ts`); absent until it has been chosen in the export dialog. */
  boardName?: string;
  /** File name of the song it is danced to; absent means the built-in groove. The song itself is not saved with the dance. */
  song?: string;
  bpm: number;
  beatOffsetSec: number;
  autoLipSync: boolean;
  /** Absent means "dedicated". */
  skillMode?: SkillMode;
  customPoses: CustomPoseSpec[];
  bodyBlocks: BodyBlock[];
  overlayBlocks: OverlayBlock[];
}

export interface SoundCue {
  frame: number;
  timeSec: number;
  tag: SoundTag;
}

/** Frames [startFrame, endFrame) handed to a dedicated policy (`motion_skill_t` in firmware/lib/policy/src/motion_blob.h). */
export interface SkillSegment {
  startFrame: number;
  /** Latest hand-back: the dance clock waits here if the policy has not landed yet. */
  endFrame: number;
  policy: string;
}

export interface CompiledTrajectory {
  fps: number;
  frames: number;
  durationSec: number;
  rootPos: Float32Array;
  rootQuat: Float32Array;
  rootLinVel: Float32Array;
  rootAngVel: Float32Array;
  jointPos: Float32Array;
  jointVel: Float32Array;
  beakPos: Float32Array;
  soundCues: SoundCue[];
  transitionFrames: number[];
  /** Boolean flag per frame indicating a head-locked trick (e.g. roulade). */
  lockHeadMask: Uint8Array;
  /** Cards too short to show anything next to a roll, which needs a second of steps in front of it. */
  lostBlockIds: string[];
  /** Sorted, non-overlapping; empty when the tracker performs the whole dance. */
  skillSegments: SkillSegment[];
}

/** Callback returning minimum sole height (m) for a candidate kinematics state, or null if unavailable. */
export type GroundClearanceFn = (
  rootPos: readonly [number, number, number],
  rootQuat: readonly [number, number, number, number],
  jointPos: ArrayLike<number>,
) => number;
