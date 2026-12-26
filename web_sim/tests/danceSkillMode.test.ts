import { describe, expect, it } from "vitest";
import { compileDanceProject } from "../src/dance/compiler";
import { eulerRpyToQuat } from "../src/dance/math";
import { serializeTrajectoryToMdm } from "../src/dance/mdmWriter";
import type { BodyClipMeta, CompiledTrajectory, DanceProject, MotionClipData, SkillMode } from "../src/dance/types";
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES } from "../src/sim/policyConfig";
import { ACT_DIM } from "../src/sim/types";

const RANGES = Object.fromEntries(CANONICAL_JOINT_NAMES.map((n) => [n, [-1.5, 1.5] as [number, number]]));

/** Stands still; with `rollFrom` it turns a full forward roll in 70 frames from there. */
function clip(id: string, frames: number, rollFrom = Infinity): MotionClipData {
  const c: MotionClipData = {
    id, frames,
    rootPos: new Float32Array(frames * 3), rootQuat: new Float32Array(frames * 4),
    rootLinVel: new Float32Array(frames * 3), rootAngVel: new Float32Array(frames * 3),
    jointPos: new Float32Array(frames * ACT_DIM), jointVel: new Float32Array(frames * ACT_DIM),
  };
  for (let f = 0; f < frames; f++) {
    c.jointPos.set(CANONICAL_DEFAULT_POSE, f * ACT_DIM);
    c.rootPos[f * 3 + 2] = 0.116;
    c.rootQuat.set(eulerRpyToQuat(0, 2 * Math.PI * Math.min(1, Math.max(0, (f - rollFrom) / 70)), 0), f * 4);
  }
  return c;
}

const card = (id: string, frames: number, skill?: string): BodyClipMeta => ({
  id, label: id, emoji: "", category: "trick", color: "", frames, durationSec: frames / 50, lockHead: false,
  speedLocked: skill !== undefined, minSpeed: 0.75, maxSpeed: 1.3, defaultBeats: 4, byteOffset: 0, byteLength: 0, skill,
});
const metas = new Map([["stand", card("stand", 200)], ["roulade", card("roulade", 150, "roulade")]]);
const clips = new Map([["stand", clip("stand", 200)], ["roulade", clip("roulade", 150, 10)]]);

function compile(cards: Array<[string, number]>, skillMode?: SkillMode): CompiledTrajectory {
  let t = 0;
  const bodyBlocks = cards.map(([refId, sec], i) => {
    t += sec;
    return { id: `b${i}`, kind: "clip" as const, refId, label: "", emoji: "", color: "", startSec: t - sec, durationSec: sec, speed: 1, loop: true };
  });
  const project: DanceProject = {
    version: 1, title: "", bpm: 120, beatOffsetSec: 0, autoLipSync: false, customPoses: [], bodyBlocks, overlayBlocks: [],
    ...(skillMode ? { skillMode } : {}),
  };
  return compileDanceProject(project, metas, clips, new Map(), RANGES);
}

const header = (bytes: Uint8Array) => {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames = d.getUint32(32, true);
  const table = 64 + ((frames * 48 + 15) & ~15);
  const segments = [];
  for (let at = table; at < bytes.byteLength; at += 32) {
    const name = String.fromCharCode(...bytes.subarray(at + 8, at + 24)).replace(/\0+$/, "");
    segments.push([d.getUint32(at, true), d.getUint32(at + 4, true), name]);
  }
  return { version: d.getUint16(4, true), flags: d.getUint16(42, true), frames, segments };
};

describe("moves with a policy of their own", () => {
  const dance: Array<[string, number]> = [["stand", 4], ["roulade", 3], ["stand", 3]];

  it("are marked by default, also in dances saved before the choice existed, and hand back half a second early", () => {
    const expected = [{ startFrame: 200, endFrame: 325, policy: "roulade" }];
    expect(compile(dance).skillSegments).toEqual(expected);
    expect(compile(dance, "dedicated").skillSegments).toEqual(expected);
    expect(compile(dance, "tracker").skillSegments).toEqual([]);
  });

  it("leave the reference as it is, so that one file plays both ways", () => {
    const [own, tracker] = [compile(dance, "dedicated"), compile(dance, "tracker")];
    expect(own.jointPos).toEqual(tracker.jointPos);
    expect(own.rootQuat).toEqual(tracker.rootQuat);
    const [marked, plain] = [own, tracker].map((t) => serializeTrajectoryToMdm(t, "show").bytes);
    expect(header(marked)).toEqual({ version: 2, flags: 0b101, frames: 500, segments: [[200, 325, "roulade"]] });
    expect(header(plain)).toEqual({ version: 2, flags: 0b001, frames: 500, segments: [] });
    expect(marked.subarray(64, 64 + 500 * 48)).toEqual(plain.subarray(64));
  });

  it("run to the last frame when the dance ends with them", () => {
    expect(compile([["stand", 4], ["roulade", 3]]).skillSegments).toEqual([{ startFrame: 200, endFrame: 350, policy: "roulade" }]);
  });

  it("are never cut in half by the longest dance the board takes", () => {
    const long = compile([["stand", 118.5], ["roulade", 3], ["stand", 3]]); // the roll would cross frame 6000
    const file = serializeTrajectoryToMdm(long, "show");
    expect([file.frames, file.skillSegments]).toEqual([5925, 0]);
    expect(header(file.bytes).segments).toEqual([]);
  });

  it("never leave the studio in a table the board would refuse", () => {
    const traj = compile(dance);
    const file = (skillSegments: CompiledTrajectory["skillSegments"]) => () => serializeTrajectoryToMdm({ ...traj, skillSegments }, "show");
    const upsideDown = 200 + 10 + 35;
    expect(file([{ startFrame: 200, endFrame: 325, policy: "roulade" }])).not.toThrow();
    expect(file([{ startFrame: upsideDown, endFrame: 325, policy: "roulade" }])).toThrow(`第 ${upsideDown} 帧没有站直`);
    expect(file([{ startFrame: 200, endFrame: upsideDown, policy: "roulade" }])).toThrow(`第 ${upsideDown} 帧没有站直`);
    expect(file([{ startFrame: 200, endFrame: 325, policy: "roulade" }, { startFrame: 320, endFrame: 400, policy: "roulade" }])).toThrow("重叠");
  });

  it("are limited to what the firmware's table holds", () => {
    const rolls = (n: number) => compile(Array.from({ length: n }, () => [["stand", 2], ["roulade", 3]] as Array<[string, number]>).flat());
    expect(serializeTrajectoryToMdm(rolls(8), "show").skillSegments).toBe(8);
    expect(() => serializeTrajectoryToMdm(rolls(9), "show")).toThrow("最多 8 处");
  });
});
