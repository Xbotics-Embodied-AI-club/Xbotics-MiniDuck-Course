import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { compileDanceProject, makeStillChunk } from "../src/dance/compiler";
import { evalFastKinematics, fetchBytesWithProgress, type KinematicsSpec } from "../src/dance/kinematics";
import {
  buildSuperMimicRefCondition,
  eulerRpyToQuat,
  quatApplyInverse,
  quatNormalize,
  quatMul,
  REF_COND_DIM,
  sideAxisAngles,
  slerp,
  yawOfUpright,
} from "../src/dance/math";
import { parseMdpBlob, runMdpInt8, selftestMdp } from "../src/sim/mdpPolicy";
import { encodeNpyFloat32, serializeTrajectoryToNpz } from "../src/dance/npzWriter";
import {
  createCustomPoseSpec,
  DEFAULT_SLIDERS,
  FUN_POSE_PRESETS,
  mirrorPoseInputs,
  solveCustomPose,
} from "../src/dance/poseBuilder";
import {
  DANCE_FPS,
  type BodyClipMeta,
  type CustomPoseSpec,
  type DanceProject,
  type EmotionClipData,
  type MotionClipData,
  ROLL_LEAD_IN_ID,
} from "../src/dance/types";
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES } from "../src/sim/policyConfig";
import { ACT_DIM } from "../src/sim/types";

const MOCK_RANGES: Record<string, [number, number]> = Object.fromEntries(
  CANONICAL_JOINT_NAMES.map((n) => [n, [-1.5, 1.5] as [number, number]]),
);
MOCK_RANGES.head_roll = [-0.436, 0.436];
MOCK_RANGES.left_hip_roll = [-0.384, 0.384];
MOCK_RANGES.right_hip_roll = [-0.384, 0.384];

function makeWalkingClip(id: string, frames: number, vx: number, wz: number): MotionClipData {
  const rootPos = new Float32Array(frames * 3);
  const rootQuat = new Float32Array(frames * 4);
  const rootLinVel = new Float32Array(frames * 3);
  const rootAngVel = new Float32Array(frames * 3);
  const jointPos = new Float32Array(frames * ACT_DIM);
  const jointVel = new Float32Array(frames * ACT_DIM);
  let x = 0;
  let y = 0;
  let yaw = 0;
  const dt = 1 / DANCE_FPS;
  for (let i = 0; i < frames; i++) {
    rootPos[i * 3] = x;
    rootPos[i * 3 + 1] = y;
    rootPos[i * 3 + 2] = 0.116;
    const q = eulerRpyToQuat(0, 0, yaw);
    rootQuat.set(q, i * 4);
    rootLinVel[i * 3] = Math.cos(yaw) * vx;
    rootLinVel[i * 3 + 1] = Math.sin(yaw) * vx;
    rootAngVel[i * 3 + 2] = wz;
    for (let j = 0; j < ACT_DIM; j++) {
      jointPos[i * ACT_DIM + j] = CANONICAL_DEFAULT_POSE[j] + (j === 2 ? 0.12 * Math.sin(i * 0.2) : 0);
    }
    x += Math.cos(yaw) * vx * dt;
    y += Math.sin(yaw) * vx * dt;
    yaw += wz * dt;
  }
  return { id, frames, rootPos, rootQuat, rootLinVel, rootAngVel, jointPos, jointVel };
}

describe("MiniDuck Dance Studio core", () => {
  it("encodes valid NumPy v1.0 NPY headers and SuperMimic NPZ archives", () => {
    const arr = new Float32Array([1.5, -2.25, 0, 42.0]);
    const npy = encodeNpyFloat32(arr, [2, 2]);
    // Magic \x93NUMPY v1.0
    expect(npy[0]).toBe(0x93);
    expect(String.fromCharCode(...npy.slice(1, 6))).toBe("NUMPY");
    expect(npy[6]).toBe(1);
    expect(npy[7]).toBe(0);
    const hdrLen = npy[8] | (npy[9] << 8);
    expect((10 + hdrLen) % 64).toBe(0);
    const hdrStr = new TextDecoder().decode(npy.slice(10, 10 + hdrLen));
    expect(hdrStr).toContain("'<f4'");
    expect(hdrStr).toContain("(2, 2)");
    // Payload round-trip check
    const dv = new DataView(npy.buffer, npy.byteOffset + 10 + hdrLen, 16);
    expect(dv.getFloat32(0, true)).toBeCloseTo(1.5, 6);
    expect(dv.getFloat32(4, true)).toBeCloseTo(-2.25, 6);
    expect(dv.getFloat32(12, true)).toBeCloseTo(42.0, 6);

    // Full NPZ export contains ZIP signature and all 7 expected entry names
    const still = makeStillChunk(25);
    const traj = {
      fps: 50,
      frames: 25,
      durationSec: 0.5,
      rootPos: still.rootPos,
      rootQuat: still.rootQuat,
      rootLinVel: still.rootLinVel,
      rootAngVel: still.rootAngVel,
      jointPos: still.jointPos,
      jointVel: still.jointVel,
      beakPos: still.beakPos,
      soundCues: [],
      transitionFrames: [],
      lockHeadMask: new Uint8Array(25),
      lostBlockIds: [],
      skillSegments: [],
    };
    const npz = serializeTrajectoryToNpz(traj);
    expect(npz[0]).toBe(0x50); // 'P'
    expect(npz[1]).toBe(0x4b); // 'K'
    const text = new TextDecoder("latin1").decode(npz);
    for (const k of ["root_pos.npy", "root_quat.npy", "root_lin_vel.npy", "root_ang_vel.npy", "joint_pos.npy", "joint_vel.npy", "beak_pos.npy"]) {
      expect(text).toContain(k);
    }
  });

  it("reads heading and lean through a full forward roll without an Euler flip", () => {
    const deg = Math.PI / 180;
    for (let pitch = 0; pitch <= 360; pitch += 15) {
      // Straight roll: the left-right axis never moves, also at pitch 90/180/270 where Euler yaw jumps by 180 deg.
      const [heading, lean] = sideAxisAngles(eulerRpyToQuat(0, pitch * deg, 0));
      expect(heading / deg).toBeCloseTo(90, 4);
      expect(lean / deg).toBeCloseTo(0, 4);
      // The same roll swerved 30 deg to the left while upside down or upright reads exactly 30 deg.
      const swerved = quatMul(eulerRpyToQuat(0, 0, 30 * deg), eulerRpyToQuat(0, pitch * deg, 0));
      expect(sideAxisAngles(swerved)[0] / deg).toBeCloseTo(120, 4);
    }
    expect(sideAxisAngles(eulerRpyToQuat(20 * deg, 0, 0))[1] / deg).toBeCloseTo(20, 4);
  });

  it("grounds custom poses cleanly, enforces joint ranges, and mirrors left/right", () => {
    const mockGround = (rp: readonly [number, number, number]) => rp[2] - 0.11;
    const solved = solveCustomPose(
      { ...FUN_POSE_PRESETS[2].sliders, headRoll: 1.5 }, // deliberately exceed head_roll range
      new Array(ACT_DIM).fill(0),
      MOCK_RANGES,
      mockGround,
    );
    expect(solved.jointPos[8]).toBeLessThanOrEqual(0.436 + 1e-6);
    expect(mockGround([0, 0, solved.rootZ])).toBeCloseTo(0.0055, 4);

    const mirrored = mirrorPoseInputs(
      { ...DEFAULT_SLIDERS, sway: 0.2, footLift: 0.8, headYaw: 0.5, headRoll: -0.3 },
      new Array(ACT_DIM).fill(0),
    );
    expect(mirrored.sliders.sway).toBeCloseTo(-0.2, 6);
    expect(mirrored.sliders.footLift).toBeCloseTo(-0.8, 6);
    expect(mirrored.sliders.headYaw).toBeCloseTo(-0.5, 6);
    expect(mirrored.sliders.headRoll).toBeCloseTo(0.3, 6);
  });

  it("compiles stitched clips with continuous XY/yaw, protects head-locked tricks, and builds valid SuperMimic ref_condition", () => {
    const walkClip = makeWalkingClip("walk_fwd", 100, 0.2, 0.4);
    const flipClip = makeWalkingClip("roulade", 100, 0.1, 0.0);
    const metaMap = new Map<string, BodyClipMeta>([
      ["walk_fwd", { id: "walk_fwd", label: "前走", emoji: "🚶", category: "footwork", color: "#6366f1", frames: 100, durationSec: 2.0, lockHead: false, speedLocked: false, minSpeed: 0.75, maxSpeed: 1.3, defaultBeats: 4, byteOffset: 0, byteLength: 0 }],
      ["roulade", { id: "roulade", label: "前滚翻", emoji: "🤸", category: "trick", color: "#f97316", frames: 100, durationSec: 2.0, lockHead: true, speedLocked: true, minSpeed: 1, maxSpeed: 1, defaultBeats: 4, byteOffset: 0, byteLength: 0 }],
    ]);
    const dataMap = new Map<string, MotionClipData>([
      ["walk_fwd", walkClip],
      ["roulade", flipClip],
    ]);
    const emoDelta = new Float32Array(100 * 4);
    for (let i = 0; i < 100; i++) emoDelta[i * 4 + 2] = 0.5; // +0.5 rad head_yaw
    const emoMap = new Map<string, EmotionClipData>([["emo_test", { id: "emo_test", frames: 100, headDelta: emoDelta }]]);

    const pose = createCustomPoseSpec("p1", "歪头", "🥹", "#38bdf8", 2, FUN_POSE_PRESETS[0].sliders, [], MOCK_RANGES);
    const proj: DanceProject = {
      version: 1,
      title: "test",
      bpm: 120,
      beatOffsetSec: 0,
      autoLipSync: false,
      customPoses: [pose],
      bodyBlocks: [
        { id: "b1", kind: "clip", refId: "walk_fwd", label: "前走", emoji: "🚶", color: "#6366f1", startSec: 0, durationSec: 2.0, speed: 1, loop: false },
        { id: "b2", kind: "clip", refId: "roulade", label: "前滚翻", emoji: "🤸", color: "#f97316", startSec: 2.0, durationSec: 2.0, speed: 1, loop: false },
        { id: "b3", kind: "pose", refId: "p1", label: "歪头", emoji: "🥹", color: "#38bdf8", startSec: 4.0, durationSec: 1.0, speed: 1, loop: false },
      ],
      overlayBlocks: [
        // Overlaps both walk_fwd (unlocked) and roulade (head-locked!)
        { id: "o1", kind: "emotion", refId: "emo_test", label: "测试表情", emoji: "🤩", color: "#facc15", startSec: 0.5, durationSec: 3.0 },
        { id: "o2", kind: "quack", refId: "greet", label: "问候", emoji: "🔊", color: "#fb923c", startSec: 1.0, durationSec: 0.5 },
      ],
    };

    const traj = compileDanceProject(proj, metaMap, dataMap, emoMap, MOCK_RANGES);
    expect(traj.frames).toBe(250);
    expect(traj.soundCues.length).toBe(1);

    // Continuity: no frame-to-frame planar jump > 3 cm across seams
    for (let f = 1; f < traj.frames; f++) {
      const dx = traj.rootPos[f * 3] - traj.rootPos[(f - 1) * 3];
      const dy = traj.rootPos[f * 3 + 1] - traj.rootPos[(f - 1) * 3 + 1];
      expect(Math.hypot(dx, dy)).toBeLessThan(0.03);
    }

    // Head emotion applied during walk_fwd (frame 50) but blocked during head-locked roulade (frame 150)
    expect(traj.jointPos[50 * ACT_DIM + 7]).toBeGreaterThan(0.4);
    expect(Math.abs(traj.jointPos[150 * ACT_DIM + 7] - CANONICAL_DEFAULT_POSE[7])).toBeLessThan(1e-4);

    // SuperMimic ref_condition matches 144 dims and stays finite
    const refCond = new Float32Array(REF_COND_DIM);
    buildSuperMimicRefCondition(traj, 50, CANONICAL_DEFAULT_POSE, refCond);
    expect(refCond.every((v) => Number.isFinite(v))).toBe(true);
    // Gravity z in upright body frame should be close to -1
    expect(refCond[14 + 2]).toBeLessThan(-0.95);
    // Relative forward at offset 0 is strictly [1, 0]
    expect(refCond[14 + 3 + 1]).toBeCloseTo(1.0, 5);
    expect(refCond[14 + 3 + 2]).toBeCloseTo(0.0, 5);

    // Sanity check slerp / yaw helpers and world-to-body angular velocity rotation
    const qMid = slerp(quatNormalize([1, 0, 0, 0]), eulerRpyToQuat(0, 0, Math.PI / 2), 0.5);
    expect(yawOfUpright(qMid)).toBeCloseTo(Math.PI / 4, 5);
    const wBody = quatApplyInverse(eulerRpyToQuat(0, 0, Math.PI / 2), [1, 0, 0]);
    expect(wBody[0]).toBeCloseTo(0, 5);
    expect(wBody[1]).toBeCloseTo(-1, 5);
    expect(wBody[2]).toBeCloseTo(0, 5);
  });

  describe("steps before a roll", () => {
    const CODED = 0; // left hip yaw carries the clip's own frame number, so every compiled frame can be traced back
    const coded = (id: string, frames: number, base: number): MotionClipData => {
      const c: MotionClipData = {
        id, frames,
        rootPos: new Float32Array(frames * 3), rootQuat: new Float32Array(frames * 4),
        rootLinVel: new Float32Array(frames * 3), rootAngVel: new Float32Array(frames * 3),
        jointPos: new Float32Array(frames * ACT_DIM), jointVel: new Float32Array(frames * ACT_DIM),
      };
      for (let f = 0; f < frames; f++) {
        c.jointPos.set(CANONICAL_DEFAULT_POSE, f * ACT_DIM);
        c.jointPos[f * ACT_DIM + CODED] = base + f / 1000;
        c.rootPos[f * 3 + 2] = 0.1165;
        c.rootQuat[f * 4] = 1;
      }
      return c;
    };
    const card = (id: string, frames: number, locked: boolean): BodyClipMeta => ({
      id, label: id, emoji: "", category: "groove", color: "", frames, durationSec: frames / 50, lockHead: locked,
      speedLocked: locked, minSpeed: 0.75, maxSpeed: 1.3, defaultBeats: 4, byteOffset: 0, byteLength: 0,
    });
    const metas = new Map([
      ["walk", card("walk", 200, false)], ["short", card("short", 200, false)], ["roulade", card("roulade", 150, true)],
      ["stand_still", card("stand_still", 200, false)],
    ]);
    const clips = new Map([
      ["walk", coded("walk", 200, 1)], ["short", coded("short", 200, 2)], ["roulade", coded("roulade", 150, 3)],
      [ROLL_LEAD_IN_ID, coded(ROLL_LEAD_IN_ID, 50, 4)], ["stand_still", coded("stand_still", 200, 6)],
    ]);
    const pose: CustomPoseSpec = {
      id: "pose", label: "", emoji: "", color: "", defaultBeats: 2, sliders: DEFAULT_SLIDERS, jointOffsets: [], mouthOpen: 0,
      rootZ: 0.1165, rootQuat: [1, 0, 0, 0], jointPos: CANONICAL_DEFAULT_POSE.map((q, j) => (j === CODED ? 0.5 : q)),
    };
    const KNEE = 3;
    const deepSquat: CustomPoseSpec = { ...pose, id: "deep", jointPos: pose.jointPos.map((q, j) => (j === KNEE ? q + 0.9 : q)) };
    const compile = (cards: Array<[string, number]>, clipMap = clips) => {
      let t = 0;
      const bodyBlocks = cards.map(([refId, sec], i) => {
        t += sec;
        const kind = refId === "pose" || refId === "deep" ? ("pose" as const) : ("clip" as const);
        return { id: `b${i}`, kind, refId, label: "", emoji: "", color: "", startSec: t - sec, durationSec: sec, speed: 1, loop: false };
      });
      const traj = compileDanceProject(
        { version: 1, title: "", bpm: 120, beatOffsetSec: 0, autoLipSync: false, customPoses: [pose, deepSquat], bodyBlocks, overlayBlocks: [] },
        metas, clipMap, new Map(), MOCK_RANGES,
      );
      /** What frame `f` plays: clip code + its frame / 1000. */
      return { traj, at: (f: number) => Math.round(traj.jointPos[f * ACT_DIM + CODED] * 1000) / 1000 };
    };

    it("replaces the last second before the roll and leaves the roll on its beat", () => {
      const { traj, at } = compile([["walk", 4], ["roulade", 3]]);
      expect(traj.frames).toBe(350);
      expect(traj.lostBlockIds).toEqual([]);
      expect([at(128), at(129)]).toEqual([1.128, 1.129]); // the walk, untouched up to 0.4 s before the steps
      expect(at(155)).toBe(4.005); // the first step, right after the seam
      expect([at(160), at(199)]).toEqual([4.01, 4.049]); // steps, right up to the push-off
      expect([at(200), at(349)]).toEqual([3, 3.149]); // the whole roll, from its first frame, at 4 s sharp
    });

    it("stands a little longer when a cut card would leave only a stub", () => {
      const { traj, at } = compile([["walk", 4], ["short", 1.2], ["roulade", 3]]); // 10 frames of `short` would remain
      expect(traj.lostBlockIds).toEqual(["b1"]);
      expect(at(179)).toBe(1.179);
      expect([at(210), at(249), at(259)]).toEqual([4.01, 4.049, 4.049]);
      expect(at(260)).toBe(3);
    });

    it("reaches back over several short cards", () => {
      const { at } = compile([["walk", 4], ["short", 0.4], ["short", 0.4], ["roulade", 3]]);
      expect([at(169), at(200), at(239), at(240)]).toEqual([1.169, 4.01, 4.049, 3]);
    });

    it("keeps hand-made poses whole and steps in front of them", () => {
      const { traj, at } = compile([["walk", 4], ["pose", 1], ["roulade", 3]]);
      expect(traj.lostBlockIds).toEqual([]);
      expect([at(129), at(160), at(192)]).toEqual([1.129, 4.01, 4.042]); // walk, then steps in its last second
      expect([at(207), at(219), at(250)]).toEqual([0.5, 0.5, 3]); // the pose; 0.5 rad off, it takes 29 frames to come up
      // Nothing has moved the feet yet: no steps at all.
      const opening = compile([["pose", 1], ["roulade", 3]]).at;
      expect([opening(0), opening(20), opening(50)]).toEqual([0.5, 0.5, 3]);
      // A short pause after the pose changes nothing; one of a second or more takes the steps itself.
      const shortPause = compile([["walk", 4], ["pose", 1], ["stand_still", 0.4], ["roulade", 3]]).at;
      expect([shortPause(160), shortPause(210), shortPause(270)]).toEqual([4.01, 0.5, 3]);
      const longPause = compile([["walk", 4], ["pose", 1], ["stand_still", 1], ["roulade", 3]]).at;
      expect([longPause(190), longPause(210), longPause(229), longPause(260), longPause(300)]).toEqual([1.19, 0.5, 0.5, 4.01, 3]);
    });

    it("steps after a pose too deep to roll out of", () => {
      const { traj, at } = compile([["walk", 4], ["deep", 2], ["roulade", 3]]);
      expect(traj.lostBlockIds).toEqual([]);
      expect([at(190), at(210), at(229), at(260), at(300)]).toEqual([1.19, 0.5, 0.5, 4.01, 3]); // half of the pose is left
      expect(compile([["walk", 4], ["deep", 1], ["roulade", 3]]).traj.lostBlockIds).toEqual(["b1"]);
    });

    it("steps between two rolls in a row, after the first one has landed", () => {
      const { at } = compile([["walk", 2], ["roulade", 3], ["roulade", 3]]);
      expect([at(80), at(100), at(179)]).toEqual([4.03, 3, 3.079]); // the first roll keeps its first 1.6 s
      expect([at(230), at(249), at(250), at(399)]).toEqual([4.03, 4.049, 3, 3.149]);
    });

    it("never cuts into a roll that has not landed, as in old choreographies with a shortened one", () => {
      const { at } = compile([["walk", 2], ["roulade", 2], ["roulade", 3]]);
      expect([at(100), at(155), at(179)]).toEqual([3, 3.055, 3.079]); // 2 s of the first roll, no steps after it
      expect([at(200), at(349)]).toEqual([3, 3.149]);
      expect(at(80)).toBe(4.03); // the first roll still gets its steps
      const noTimeToLand = compile([["walk", 2], ["roulade", 1.2], ["roulade", 3]]).at;
      expect([noTimeToLand(130), noTimeToLand(159), noTimeToLand(160)]).toEqual([4.03, 4.049, 3]); // stands and steps instead
    });

    it("just stands when the first second of a dance leaves no time for the steps", () => {
      const { at } = compile([["walk", 0.8], ["roulade", 3]]);
      expect([at(0), at(10), at(18)]).toEqual([0, 0, 0]); // the clip code of the standing pose is 0
      expect([at(40), at(180)]).toEqual([3, 3.14]);
    });

    it("launches at once when the dance opens with a roll, and works without the steps in older asset packs", () => {
      expect(compile([["roulade", 3]]).at(0)).toBe(3);
      const old = new Map(clips);
      old.delete(ROLL_LEAD_IN_ID);
      const { at } = compile([["walk", 4], ["roulade", 3]], old);
      expect([at(170), at(200)]).toEqual([1.17, 3]);
    });
  });

  it("validates bundled SuperMimic 430-dim INT8 .mdp bit-for-bit against firmware self-test vectors", () => {
    const mdpPath = path.resolve(__dirname, "../public/miniduck/dance/smimic.mdp");
    if (!fs.existsSync(mdpPath)) return;
    const bytes = new Uint8Array(fs.readFileSync(mdpPath));
    const pol = parseMdpBlob(bytes);
    expect(pol.obsDim).toBe(430);
    expect(pol.actDim).toBe(14);
    expect(pol.legsAlpha).toBeCloseTo(1.0, 6);
    expect(pol.headAlpha).toBeCloseTo(1.0, 6);
    expect(pol.limitJointTargets).toBe(true);
    expect(selftestMdp(pol)).toBe(0);
    const act = runMdpInt8(pol, new Float32Array(pol.obsDim));
    expect(act.length).toBe(14);
    expect(Array.from(act).every((v) => Number.isFinite(v))).toBe(true);
  });

  it("evaluates pure-TS 15-body forward kinematics and sole grounding accurately", () => {
    const kinPath = path.resolve(__dirname, "../public/miniduck/dance/kinematics.json");
    if (!fs.existsSync(kinPath)) return;
    const spec = JSON.parse(fs.readFileSync(kinPath, "utf-8")) as KinematicsSpec;
    expect(spec.bodies.length).toBe(15);
    expect(spec.soles.length).toBe(2);
    const out = evalFastKinematics(spec, [0, 0, 0.1165], [1, 0, 0, 0], CANONICAL_DEFAULT_POSE);
    expect(Object.keys(out.poses).length).toBe(15);
    expect(out.projGravity[2]).toBeCloseTo(-1, 5);
    // Standing default pose at z=0.1165 has soles right near ground z=0
    expect(out.minSoleZ).toBeGreaterThan(-0.01);
    expect(out.minSoleZ).toBeLessThan(0.025);
  });

  it("keeps fetchBytesWithProgress denominator constant under gzip/CDN compression", async () => {
    const origFetch = globalThis.fetch;
    const makeStreamResp = (chunkSizes: number[], headersInit: Record<string, string>) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const sz of chunkSizes) {
            controller.enqueue(new Uint8Array(sz).fill(7));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: headersInit });
    };

    try {
      // Case 1: GitHub Pages Fastly sends gzip Content-Length (1000) while body yields 3000 decompressed bytes
      globalThis.fetch = (async () =>
        makeStreamResp([1000, 1000, 1000], {
          "content-encoding": "gzip",
          "content-length": "1000",
        })) as typeof fetch;
      const calls1: Array<[number, number]> = [];
      const out1 = await fetchBytesWithProgress("https://example.invalid/visual.glb", {
        expectedBytes: 3000,
        onProgress: (l, t) => calls1.push([l, t]),
      });
      expect(out1.byteLength).toBe(3000);
      expect(calls1.length).toBeGreaterThanOrEqual(3);
      expect(calls1.every(([, t]) => t === 3000)).toBe(true);
      expect(calls1[0]).toEqual([1000, 3000]);
      expect(calls1[calls1.length - 1]).toEqual([3000, 3000]);

      // Case 2: Proxy strips Content-Encoding but still exposes compressed Content-Length < expectedBytes
      globalThis.fetch = (async () =>
        makeStreamResp([800, 1200, 1000], {
          "content-length": "1200",
        })) as typeof fetch;
      const calls2: Array<[number, number]> = [];
      await fetchBytesWithProgress("https://example.invalid/clips.bin", {
        expectedBytes: 3000,
        onProgress: (l, t) => calls2.push([l, t]),
      });
      expect(calls2.every(([, t]) => t === 3000)).toBe(true);
      expect(calls2[calls2.length - 1]).toEqual([3000, 3000]);

      // Case 3: Uncompressed response without expectedBytes uses exact Content-Length
      globalThis.fetch = (async () =>
        makeStreamResp([1000, 1500], {
          "content-length": "2500",
        })) as typeof fetch;
      const calls3: Array<[number, number]> = [];
      await fetchBytesWithProgress("https://example.invalid/raw.bin", {
        onProgress: (l, t) => calls3.push([l, t]),
      });
      expect(calls3.every(([, t]) => t === 2500)).toBe(true);

      // Case 4: Compressed response without expectedBytes reports unknown total (0) until completion
      globalThis.fetch = (async () =>
        makeStreamResp([1000, 2000], {
          "content-encoding": "br",
          "content-length": "900",
        })) as typeof fetch;
      const calls4: Array<[number, number]> = [];
      await fetchBytesWithProgress("https://example.invalid/unknown.bin", {
        onProgress: (l, t) => calls4.push([l, t]),
      });
      expect(calls4[0]).toEqual([1000, 0]);
      expect(calls4[1]).toEqual([3000, 0]);
      expect(calls4[calls4.length - 1]).toEqual([3000, 3000]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
