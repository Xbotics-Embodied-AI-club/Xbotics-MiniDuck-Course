import { createCustomPoseSpec, DEFAULT_SLIDERS, FUN_POSE_PRESETS } from "./poseBuilder";
import type { DanceProject, GroundClearanceFn } from "./types";

export interface PresetMusicSpec {
  /** Path relative to the page URL (served from `public/presets/`). */
  readonly path: string;
  /** File name shown in the studio and stored in `DanceProject.song`. */
  readonly name: string;
  /** Known tempo so the studio does not re-estimate BPM. */
  readonly bpm?: number;
}

export interface DemoPresetMeta {
  id: string;
  label: string;
  /** Optional bundled audio track paired with this preset. */
  music?: PresetMusicSpec;
  build: (
    jointRanges: Record<string, [number, number]>,
    groundClearance?: GroundClearanceFn,
  ) => DanceProject;
}

export interface PresetResolution {
  preset: DemoPresetMeta;
  requested: string | null;
  missing: boolean;
}

export function findDancePreset(id: string | null | undefined): DemoPresetMeta | undefined {
  const key = id?.trim().toLowerCase();
  if (!key) return undefined;
  return DEMO_DANCE_PRESETS.find((p) => p.id.toLowerCase() === key);
}

/** Pick the initial preset from URL query parameters (`?preset=<id>` or `?dance=<id>`). */
export function resolvePresetFromSearch(search: string): PresetResolution {
  const params = new URLSearchParams(search);
  const requested = params.get("preset")?.trim() || params.get("dance")?.trim() || null;
  if (!requested) {
    return { preset: DEMO_DANCE_PRESETS[0], requested: null, missing: false };
  }
  const found = findDancePreset(requested);
  return found
    ? { preset: found, requested, missing: false }
    : { preset: DEMO_DANCE_PRESETS[0], requested, missing: true };
}

export const DEMO_DANCE_PRESETS: readonly DemoPresetMeta[] = [
  {
    id: "electro_duck",
    label: "招牌鸭鸭电音秀 (120 BPM)",
    build: (jointRanges, groundClearance) => {
      const tiltPose = createCustomPoseSpec(
        "pose_demo_tilt",
        "歪头杀",
        "",
        "#0284c7",
        2,
        FUN_POSE_PRESETS[0].sliders,
        [],
        jointRanges,
        groundClearance,
      );
      return {
        version: 1,
        title: "招牌鸭鸭电音秀",
        boardName: "electro_duck",
        bpm: 120,
        beatOffsetSec: 0,
        autoLipSync: true,
        customPoses: [tiltPose],
        bodyBlocks: [
          { id: "b1", kind: "clip", refId: "in_place", label: "原地踏步", emoji: "", color: "#0ea5e9", startSec: 0, durationSec: 2.5, speed: 1.0, loop: true },
          { id: "b2", kind: "pose", refId: tiltPose.id, label: "歪头杀", emoji: "", color: "#0284c7", startSec: 2.5, durationSec: 1.5, speed: 1.0, loop: false },
          { id: "b3", kind: "clip", refId: "moonwalk", label: "太空步倒滑", emoji: "", color: "#9333ea", startSec: 4.0, durationSec: 3.0, speed: 1.0, loop: false },
          { id: "b4", kind: "clip", refId: "spin_flat", label: "炫酷陀螺转", emoji: "", color: "#be123c", startSec: 7.0, durationSec: 2.0, speed: 1.05, loop: false },
          { id: "b4b", kind: "clip", refId: "stand_still", label: "蓄力稳站", emoji: "", color: "#0284c7", startSec: 9.0, durationSec: 1.0, speed: 1.0, loop: false },
          { id: "b5", kind: "clip", refId: "roulade", label: "招牌前滚翻", emoji: "", color: "#ea580c", startSec: 10.0, durationSec: 3.0, speed: 1.0, loop: false },
          { id: "b6", kind: "clip", refId: "bow", label: "礼貌鞠躬", emoji: "", color: "#0d9488", startSec: 13.0, durationSec: 3.0, speed: 1.05, loop: false },
        ],
        overlayBlocks: [
          { id: "o1", kind: "emotion", refId: "emo_excited", label: "兴奋雀跃", emoji: "", color: "#d97706", startSec: 0.2, durationSec: 2.2 },
          { id: "o2", kind: "quack", refId: "greet", label: "问候", emoji: "", color: "#c2410c", startSec: 2.5, durationSec: 0.8 },
          { id: "o3", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 4.2, durationSec: 2.6 },
          { id: "o4", kind: "quack", refId: "wheee", label: "起飞", emoji: "", color: "#c2410c", startSec: 10.2, durationSec: 0.9 },
          { id: "o5", kind: "emotion", refId: "emo_yes", label: "狂点脑袋", emoji: "", color: "#16a34a", startSec: 13.5, durationSec: 2.2 },
        ],
      };
    },
  },
  {
    id: "cute_meme_pack",
    label: "可爱自捏表情包 (110 BPM)",
    build: (jointRanges, groundClearance) => {
      const pTilt = createCustomPoseSpec("pose_meme_tilt", "歪头杀", "", "#0284c7", 2, FUN_POSE_PRESETS[0].sliders, [], jointRanges, groundClearance);
      const pSquat = createCustomPoseSpec("pose_meme_squat", "超低深蹲", "", "#16a34a", 2, FUN_POSE_PRESETS[1].sliders, [], jointRanges, groundClearance);
      const pLaugh = createCustomPoseSpec("pose_meme_laugh", "开心大笑", "", "#d97706", 2, FUN_POSE_PRESETS[5].sliders, [], jointRanges, groundClearance);
      return {
        version: 1,
        title: "可爱自捏表情包",
        boardName: "cute_meme_pack",
        bpm: 110,
        beatOffsetSec: 0,
        autoLipSync: false,
        customPoses: [pTilt, pSquat, pLaugh],
        bodyBlocks: [
          { id: "m1", kind: "pose", refId: pTilt.id, label: pTilt.label, emoji: "", color: pTilt.color, startSec: 0, durationSec: 2.0, speed: 1, loop: false },
          { id: "m2", kind: "clip", refId: "squat", label: "活力深蹲", emoji: "", color: "#0891b2", startSec: 2.0, durationSec: 2.5, speed: 1.05, loop: false },
          { id: "m3", kind: "pose", refId: pSquat.id, label: pSquat.label, emoji: "", color: pSquat.color, startSec: 4.5, durationSec: 1.5, speed: 1, loop: false },
          { id: "m4", kind: "clip", refId: "flamingo_left", label: "金鸡独立·左", emoji: "", color: "#16a34a", startSec: 6.0, durationSec: 3.0, speed: 1.0, loop: false },
          { id: "m5", kind: "clip", refId: "kick_right", label: "霸气踢腿", emoji: "", color: "#d97706", startSec: 9.0, durationSec: 3.0, speed: 1.0, loop: false },
          { id: "m6", kind: "pose", refId: pLaugh.id, label: pLaugh.label, emoji: "", color: pLaugh.color, startSec: 12.0, durationSec: 2.0, speed: 1, loop: false },
        ],
        overlayBlocks: [
          { id: "mo1", kind: "quack", refId: "inquire", label: "好奇", emoji: "", color: "#c2410c", startSec: 0.4, durationSec: 0.8 },
          { id: "mo2", kind: "emotion", refId: "emo_curious", label: "好奇歪头", emoji: "", color: "#059669", startSec: 6.2, durationSec: 2.6 },
          { id: "mo3", kind: "quack", refId: "chirp", label: "短鸣", emoji: "", color: "#c2410c", startSec: 12.2, durationSec: 0.8 },
        ],
      };
    },
  },
  {
    id: "merry_christmas",
    label: "圣诞快乐鸭 · 合唱版 (132 BPM)",
    music: {
      path: "presets/merry_christmas.mp3",
      name: "merry_christmas.mp3",
      bpm: 132,
    },
    // Every move starts on the first beat of a sung line. The choir slows down from 132 to about 128 BPM after the first
    // verse, so the times were measured on the recording and do not fall on the beat grid. The guitar intro is for finding
    // its feet: a duck that steps from the very first frame falls twice as often. Speeds make the feet step on the beat and
    // the squats reach the bottom on "Year". The turn in the last verse brings the duck back round to the audience for the
    // bow, within what it drifts by then: nothing in the tracker corrects its heading.
    build: (jointRanges, groundClearance) => {
      // Neither the "bow" clip (it hardly moves) nor the ready-made bow pose (its neck stays up) reads as a bow, so it is
      // sculpted here: trunk, neck and head go down together, at depth 0.8 until the head points 65° down. The duck stops
      // stepping first and takes three stages down and up: bending in one go, straight out of a step, tips it onto its heels.
      const bow = (id: string, label: string, depth: number) =>
        createCustomPoseSpec(
          id,
          label,
          "",
          "#0d9488",
          2,
          { ...DEFAULT_SLIDERS, crouch: 0.4 * depth, lean: 0.42 * depth, neckPitch: -0.65 * depth, headPitch: 0.35 * depth },
          [0, 0, -0.25 * depth, 0, 0.32 * depth, 0, 0, 0, 0, 0, 0, 0.25 * depth, 0, -0.32 * depth],
          jointRanges,
          groundClearance,
        );
      const slightBow = bow("pose_xmas_bow_1", "欠身", 0.27);
      const halfBow = bow("pose_xmas_bow_2", "鞠躬", 0.53);
      const deepBow = bow("pose_xmas_bow_3", "深鞠一躬", 0.8);
      return {
        version: 1,
        title: "圣诞快乐鸭 · 合唱版",
        boardName: "merry_christmas",
        song: "merry_christmas.mp3",
        bpm: 132,
        beatOffsetSec: 0,
        autoLipSync: true,
        customPoses: [slightBow, halfBow, deepBow],
        bodyBlocks: [
          { id: "x1", kind: "clip", refId: "stand_still", label: "稳稳站姿", emoji: "", color: "#0284c7", startSec: 0.0, durationSec: 1.7, speed: 1.0, loop: true },
          { id: "x2", kind: "clip", refId: "in_place", label: "原地踏步", emoji: "", color: "#0ea5e9", startSec: 1.7, durationSec: 2.74, speed: 0.8, loop: true },
          { id: "x3", kind: "clip", refId: "diag_left", label: "左斜滑步", emoji: "", color: "#4f46e5", startSec: 4.44, durationSec: 2.68, speed: 1.05, loop: false },
          { id: "x4", kind: "clip", refId: "diag_right", label: "右斜滑步", emoji: "", color: "#4f46e5", startSec: 7.12, durationSec: 2.72, speed: 0.97, loop: false },
          { id: "x5", kind: "clip", refId: "squat", label: "活力深蹲", emoji: "", color: "#0891b2", startSec: 9.84, durationSec: 2.9, speed: 1.0, loop: false },
          { id: "x6", kind: "clip", refId: "spin_flat", label: "炫酷陀螺转", emoji: "", color: "#be123c", startSec: 12.74, durationSec: 2.82, speed: 1.0, loop: false },
          { id: "x7", kind: "clip", refId: "walk_fwd", label: "小碎步前进", emoji: "", color: "#4f46e5", startSec: 15.56, durationSec: 2.86, speed: 0.96, loop: false },
          { id: "x8", kind: "clip", refId: "moonwalk", label: "太空步倒滑", emoji: "", color: "#9333ea", startSec: 18.42, durationSec: 2.72, speed: 1.1, loop: false },
          { id: "x9", kind: "clip", refId: "kick_right", label: "霸气踢腿", emoji: "", color: "#d97706", startSec: 21.14, durationSec: 2.82, speed: 1.0, loop: true },
          { id: "x10", kind: "clip", refId: "diag_left", label: "左斜滑步", emoji: "", color: "#4f46e5", startSec: 23.96, durationSec: 2.82, speed: 1.02, loop: false },
          { id: "x11", kind: "clip", refId: "diag_right", label: "右斜滑步", emoji: "", color: "#4f46e5", startSec: 26.78, durationSec: 2.82, speed: 0.94, loop: false },
          { id: "x12", kind: "clip", refId: "turn_right", label: "右转圈圈", emoji: "", color: "#e11d48", startSec: 29.6, durationSec: 2.94, speed: 0.94, loop: false },
          { id: "x13", kind: "clip", refId: "squat", label: "活力深蹲", emoji: "", color: "#0891b2", startSec: 32.54, durationSec: 2.9, speed: 1.1, loop: false },
          { id: "x14", kind: "clip", refId: "in_place", label: "原地踏步", emoji: "", color: "#0ea5e9", startSec: 35.44, durationSec: 1.46, speed: 0.8, loop: true },
          { id: "x15", kind: "clip", refId: "stand_still", label: "稳稳站姿", emoji: "", color: "#0284c7", startSec: 36.9, durationSec: 0.6, speed: 1.0, loop: true },
          { id: "x16", kind: "pose", refId: slightBow.id, label: slightBow.label, emoji: "", color: slightBow.color, startSec: 37.5, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "x17", kind: "pose", refId: halfBow.id, label: halfBow.label, emoji: "", color: halfBow.color, startSec: 37.8, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "x18", kind: "pose", refId: deepBow.id, label: deepBow.label, emoji: "", color: deepBow.color, startSec: 38.1, durationSec: 1.3, speed: 1.0, loop: false },
          { id: "x19", kind: "pose", refId: halfBow.id, label: halfBow.label, emoji: "", color: halfBow.color, startSec: 39.4, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "x20", kind: "pose", refId: slightBow.id, label: slightBow.label, emoji: "", color: slightBow.color, startSec: 39.7, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "x21", kind: "clip", refId: "bow", label: "礼貌鞠躬", emoji: "", color: "#0d9488", startSec: 40.0, durationSec: 1.5, speed: 1.0, loop: false },
        ],
        // The three duck calls sit in the breaths after the first two verses and in the cheer at the end, clear of the singing.
        overlayBlocks: [
          { id: "xo1", kind: "emotion", refId: "emo_excited", label: "兴奋雀跃", emoji: "", color: "#d97706", startSec: 0.2, durationSec: 4.1 },
          { id: "xo2", kind: "emotion", refId: "emo_curious", label: "好奇歪头", emoji: "", color: "#059669", startSec: 4.5, durationSec: 2.5 },
          { id: "xo3", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 7.2, durationSec: 2.6 },
          { id: "xo4", kind: "emotion", refId: "emo_yes", label: "狂点脑袋", emoji: "", color: "#16a34a", startSec: 10.74, durationSec: 2.0 },
          { id: "xo5", kind: "quack", refId: "chirp", label: "短鸣", emoji: "", color: "#c2410c", startSec: 11.8, durationSec: 0.8 },
          { id: "xo6", kind: "emotion", refId: "emo_mock", label: "调皮搞怪", emoji: "", color: "#9333ea", startSec: 15.7, durationSec: 2.6 },
          { id: "xo7", kind: "emotion", refId: "emo_defiant", label: "倔强仰头", emoji: "", color: "#2563eb", startSec: 18.5, durationSec: 2.5 },
          { id: "xo8", kind: "quack", refId: "inquire", label: "好奇", emoji: "", color: "#c2410c", startSec: 22.72, durationSec: 0.8 },
          { id: "xo9", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 24.1, durationSec: 2.6 },
          { id: "xo10", kind: "emotion", refId: "emo_curious", label: "好奇歪头", emoji: "", color: "#059669", startSec: 26.9, durationSec: 2.6 },
          { id: "xo11", kind: "emotion", refId: "emo_excited", label: "兴奋雀跃", emoji: "", color: "#d97706", startSec: 29.7, durationSec: 2.8 },
          { id: "xo12", kind: "emotion", refId: "emo_yes", label: "狂点脑袋", emoji: "", color: "#16a34a", startSec: 33.32, durationSec: 2.0 },
          { id: "xo13", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 35.5, durationSec: 2.0 },
          { id: "xo14", kind: "quack", refId: "greet", label: "问候", emoji: "", color: "#c2410c", startSec: 37.5, durationSec: 0.8 },
        ],
      };
    },
  },
  {
    id: "happy_new_year",
    label: "新年快乐鸭 · 恭喜发财版 (130 BPM)",
    music: {
      path: "presets/happy_new_year.mp3",
      name: "happy_new_year.mp3",
      bpm: 130,
    },
    // 41.0-second 130 BPM (2050 frames at 50 Hz) festive finale synced to Andy Lau's "恭喜发财" double-chorus ending.
    // Every body block aligns to measured vocal phrases on whole 50 Hz frames: settles solidly at the opening before
    // stepping, kicks away "不好的请走开", spins on the second chorus, turns back round, launches a signature forward
    // roulade on the pre-finale fanfare, and closes with a 3-stage New Year bow on the final "恭喜你发财!".
    build: (jointRanges, groundClearance) => {
      const bow = (id: string, label: string, depth: number) =>
        createCustomPoseSpec(
          id,
          label,
          "",
          "#dc2626",
          2,
          { ...DEFAULT_SLIDERS, crouch: 0.4 * depth, lean: 0.42 * depth, neckPitch: -0.65 * depth, headPitch: 0.35 * depth },
          [0, 0, -0.25 * depth, 0, 0.32 * depth, 0, 0, 0, 0, 0, 0, 0.25 * depth, 0, -0.32 * depth],
          jointRanges,
          groundClearance,
        );
      const slightBow = bow("pose_ny_bow_1", "欠身", 0.27);
      const halfBow = bow("pose_ny_bow_2", "鞠躬", 0.53);
      const deepBow = bow("pose_ny_bow_3", "拜年大鞠躬", 0.8);
      return {
        version: 1,
        title: "新年快乐鸭 · 恭喜发财版",
        boardName: "happy_new_year",
        song: "happy_new_year.mp3",
        bpm: 130,
        beatOffsetSec: 0,
        autoLipSync: true,
        customPoses: [slightBow, halfBow, deepBow],
        bodyBlocks: [
          { id: "n1", kind: "clip", refId: "stand_still", label: "稳稳站姿", emoji: "", color: "#0284c7", startSec: 0.0, durationSec: 1.2, speed: 1.0, loop: true },
          { id: "n2", kind: "clip", refId: "in_place", label: "原地踏步", emoji: "", color: "#0ea5e9", startSec: 1.2, durationSec: 3.1, speed: 0.9, loop: true },
          { id: "n3", kind: "clip", refId: "diag_left", label: "左斜滑步", emoji: "", color: "#4f46e5", startSec: 4.3, durationSec: 3.3, speed: 1.0, loop: false },
          { id: "n4", kind: "clip", refId: "walk_fwd", label: "小碎步前进", emoji: "", color: "#4f46e5", startSec: 7.6, durationSec: 2.2, speed: 0.98, loop: false },
          { id: "n5", kind: "clip", refId: "kick_right", label: "霸气踢腿", emoji: "", color: "#d97706", startSec: 9.8, durationSec: 2.4, speed: 1.0, loop: true },
          { id: "n6", kind: "clip", refId: "squat", label: "活力深蹲", emoji: "", color: "#0891b2", startSec: 12.2, durationSec: 3.4, speed: 0.95, loop: false },
          { id: "n7", kind: "clip", refId: "in_place", label: "原地踏步", emoji: "", color: "#0ea5e9", startSec: 15.6, durationSec: 1.2, speed: 0.95, loop: true },
          { id: "n8", kind: "clip", refId: "diag_right", label: "右斜滑步", emoji: "", color: "#4f46e5", startSec: 16.8, durationSec: 3.6, speed: 0.98, loop: false },
          { id: "n9", kind: "clip", refId: "spin_flat", label: "炫酷陀螺转", emoji: "", color: "#be123c", startSec: 20.4, durationSec: 3.6, speed: 0.98, loop: false },
          { id: "n10", kind: "clip", refId: "moonwalk", label: "太空步倒滑", emoji: "", color: "#9333ea", startSec: 24.0, durationSec: 2.2, speed: 1.05, loop: false },
          { id: "n11", kind: "clip", refId: "kick_left", label: "俏皮左踢", emoji: "", color: "#ca8a04", startSec: 26.2, durationSec: 2.4, speed: 1.0, loop: true },
          { id: "n12", kind: "clip", refId: "turn_right", label: "右转圈圈", emoji: "", color: "#e11d48", startSec: 28.6, durationSec: 1.8, speed: 1.0, loop: false },
          { id: "n13", kind: "clip", refId: "stand_still", label: "蓄力稳站", emoji: "", color: "#0284c7", startSec: 30.4, durationSec: 1.0, speed: 1.0, loop: false },
          { id: "n13b", kind: "clip", refId: "roulade", label: "招牌前滚翻", emoji: "", color: "#ea580c", startSec: 31.4, durationSec: 3.0, speed: 1.0, loop: false },
          { id: "n14", kind: "clip", refId: "in_place", label: "原地踏步", emoji: "", color: "#0ea5e9", startSec: 34.4, durationSec: 1.0, speed: 0.85, loop: true },
          { id: "n15", kind: "clip", refId: "stand_still", label: "稳稳站姿", emoji: "", color: "#0284c7", startSec: 35.4, durationSec: 0.6, speed: 1.0, loop: true },
          { id: "n16", kind: "pose", refId: slightBow.id, label: slightBow.label, emoji: "", color: slightBow.color, startSec: 36.0, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "n17", kind: "pose", refId: halfBow.id, label: halfBow.label, emoji: "", color: halfBow.color, startSec: 36.3, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "n18", kind: "pose", refId: deepBow.id, label: deepBow.label, emoji: "", color: deepBow.color, startSec: 36.6, durationSec: 1.6, speed: 1.0, loop: false },
          { id: "n19", kind: "pose", refId: halfBow.id, label: halfBow.label, emoji: "", color: halfBow.color, startSec: 38.2, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "n20", kind: "pose", refId: slightBow.id, label: slightBow.label, emoji: "", color: slightBow.color, startSec: 38.5, durationSec: 0.3, speed: 1.0, loop: false },
          { id: "n21", kind: "clip", refId: "bow", label: "礼貌鞠躬", emoji: "", color: "#0d9488", startSec: 38.8, durationSec: 2.2, speed: 1.0, loop: false },
        ],
        overlayBlocks: [
          { id: "no1", kind: "emotion", refId: "emo_excited", label: "兴奋雀跃", emoji: "", color: "#d97706", startSec: 0.1, durationSec: 3.6 },
          { id: "no2", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 4.5, durationSec: 2.9 },
          { id: "no3", kind: "emotion", refId: "emo_curious", label: "好奇歪头", emoji: "", color: "#059669", startSec: 7.7, durationSec: 2.0 },
          { id: "no5", kind: "emotion", refId: "emo_yes", label: "狂点脑袋", emoji: "", color: "#16a34a", startSec: 12.3, durationSec: 2.5 },
          { id: "no6", kind: "quack", refId: "chirp", label: "短鸣", emoji: "", color: "#c2410c", startSec: 14.8, durationSec: 0.8 },
          { id: "no7", kind: "emotion", refId: "emo_excited", label: "兴奋雀跃", emoji: "", color: "#d97706", startSec: 16.9, durationSec: 3.3 },
          { id: "no8", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 20.6, durationSec: 3.2 },
          { id: "no9", kind: "emotion", refId: "emo_mock", label: "调皮搞怪", emoji: "", color: "#9333ea", startSec: 24.1, durationSec: 2.0 },
          { id: "no11", kind: "emotion", refId: "emo_yes", label: "狂点脑袋", emoji: "", color: "#16a34a", startSec: 28.6, durationSec: 1.8 },
          { id: "no13", kind: "quack", refId: "wheee", label: "起飞", emoji: "", color: "#c2410c", startSec: 31.6, durationSec: 0.9 },
          { id: "no14", kind: "quack", refId: "greet", label: "问候", emoji: "", color: "#c2410c", startSec: 37.8, durationSec: 0.8 },
          { id: "no15", kind: "emotion", refId: "emo_laugh", label: "开心大笑", emoji: "", color: "#ca8a04", startSec: 38.8, durationSec: 2.0 },
        ],
      };
    },
  },
];
