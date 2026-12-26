import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { boardNameProblem } from "../src/dance/boardName";
import { DEMO_DANCE_PRESETS, findDancePreset, resolvePresetFromSearch } from "../src/dance/presets";

const DUMMY_JOINT_RANGES: Record<string, [number, number]> = {
  left_hip_yaw: [-0.8, 0.8],
  left_hip_roll: [-0.6, 0.6],
  left_hip_pitch: [-1.2, 1.2],
  left_knee: [-1.6, 1.6],
  left_ankle: [-1.0, 1.0],
  neck_pitch: [-0.7, 0.6],
  head_pitch: [-0.6, 0.6],
  head_yaw: [-1.2, 1.2],
  head_roll: [-0.45, 0.45],
  right_hip_yaw: [-0.8, 0.8],
  right_hip_roll: [-0.6, 0.6],
  right_hip_pitch: [-1.2, 1.2],
  right_knee: [-1.6, 1.6],
  right_ankle: [-1.0, 1.0],
};

describe("dance presets and URL parameter resolution", () => {
  it("defaults to the first preset when no query parameter is given", () => {
    const r = resolvePresetFromSearch("");
    expect(r.preset.id).toBe(DEMO_DANCE_PRESETS[0].id);
    expect(r.requested).toBeNull();
    expect(r.missing).toBe(false);
  });

  it("resolves ?preset= and ?dance= case-insensitively", () => {
    const r1 = resolvePresetFromSearch("?preset=merry_christmas");
    expect(r1.preset.id).toBe("merry_christmas");
    expect(r1.missing).toBe(false);

    const r2 = resolvePresetFromSearch("?preset=MERRY_CHRISTMAS");
    expect(r2.preset.id).toBe("merry_christmas");
    expect(r2.missing).toBe(false);

    const r3 = resolvePresetFromSearch("?dance=cute_meme_pack");
    expect(r3.preset.id).toBe("cute_meme_pack");
    expect(r3.missing).toBe(false);
  });

  it("falls back cleanly when an unknown preset is requested", () => {
    const r = resolvePresetFromSearch("?preset=does_not_exist");
    expect(r.preset.id).toBe(DEMO_DANCE_PRESETS[0].id);
    expect(r.requested).toBe("does_not_exist");
    expect(r.missing).toBe(true);
  });

  it("validates every registered preset has a legal boardName and non-overlapping body timeline", () => {
    for (const meta of DEMO_DANCE_PRESETS) {
      expect(findDancePreset(meta.id)?.id).toBe(meta.id);
      const proj = meta.build(DUMMY_JOINT_RANGES);
      expect(proj.boardName).toBeTruthy();
      expect(boardNameProblem(proj.boardName!)).toBeNull();
      expect(proj.bodyBlocks.length).toBeGreaterThan(0);
      let prevEnd = 0;
      for (const blk of proj.bodyBlocks) {
        expect(blk.startSec).toBeGreaterThanOrEqual(prevEnd - 1e-6);
        expect(blk.durationSec).toBeGreaterThan(0);
        prevEnd = blk.startSec + blk.durationSec;
      }
      if (meta.music) {
        expect(proj.song).toBe(meta.music.name);
        expect(existsSync(resolve(__dirname, "../public", meta.music.path))).toBe(true);
      }
    }
  });

  it("defines merry_christmas as a 41.5-second 132 BPM choral dance without gaps, paired with its music file", () => {
    const meta = findDancePreset("merry_christmas");
    expect(meta?.music).toEqual({ path: "presets/merry_christmas.mp3", name: "merry_christmas.mp3", bpm: 132 });
    const proj = meta!.build(DUMMY_JOINT_RANGES);
    expect(proj.bpm).toBe(132);
    expect(proj.autoLipSync).toBe(true);
    let end = 0;
    for (const blk of proj.bodyBlocks) {
      expect(blk.startSec).toBeCloseTo(end, 5);
      expect(blk.startSec * 50).toBeCloseTo(Math.round(blk.startSec * 50), 5); // on a whole 50 Hz frame
      if (blk.kind === "pose") expect(proj.customPoses.map((p) => p.id)).toContain(blk.refId);
      end = blk.startSec + blk.durationSec;
    }
    expect(end).toBeCloseTo(41.5, 5); // 2075 frames
    expect(proj.overlayBlocks.filter((b) => b.kind === "quack")).toHaveLength(3);
  });

  it("defines happy_new_year as a 41.0-second 130 BPM festive dance without gaps, paired with its music file", () => {
    const r = resolvePresetFromSearch("?preset=happy_new_year");
    expect(r.preset.id).toBe("happy_new_year");
    expect(r.missing).toBe(false);
    const meta = findDancePreset("happy_new_year");
    expect(meta?.music).toEqual({ path: "presets/happy_new_year.mp3", name: "happy_new_year.mp3", bpm: 130 });
    const proj = meta!.build(DUMMY_JOINT_RANGES);
    expect(proj.bpm).toBe(130);
    expect(proj.autoLipSync).toBe(true);
    let end = 0;
    for (const blk of proj.bodyBlocks) {
      expect(blk.startSec).toBeCloseTo(end, 5);
      expect(blk.startSec * 50).toBeCloseTo(Math.round(blk.startSec * 50), 5);
      if (blk.kind === "pose") expect(proj.customPoses.map((p) => p.id)).toContain(blk.refId);
      end = blk.startSec + blk.durationSec;
    }
    expect(end).toBeCloseTo(41.0, 5); // 2050 frames
    expect(proj.bodyBlocks.some((b) => b.refId === "roulade")).toBe(true);
    expect(proj.overlayBlocks.filter((b) => b.kind === "quack")).toHaveLength(3);
  });
});
