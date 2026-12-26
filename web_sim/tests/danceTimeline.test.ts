import { describe, expect, it } from "vitest";
import { compileDanceProject } from "../src/dance/compiler";
import { DEMO_DANCE_PRESETS } from "../src/dance/presets";
import { type Drag, type DragOptions, previewDrag } from "../src/dance/timeline/drag";
import { EditHistory } from "../src/dance/timeline/history";
import {
  append,
  duplicate,
  endOf,
  fillSlot,
  LANES,
  type Lanes,
  lanesOf,
  MIN_BLOCK_SEC,
  openSlot,
  remove,
  type Span,
  stackRows,
  trimEnd,
  trimStart,
  untangle,
  withLane,
} from "../src/dance/timeline/layout";
import { beatAt, beatStep, magnetise, nearestBeatLine } from "../src/dance/timeline/snapping";
import type { BodyClipMeta, DanceProject, EmotionClipData, MotionClipData } from "../src/dance/types";
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES } from "../src/sim/policyConfig";
import { ACT_DIM } from "../src/sim/types";

const RANGES = Object.fromEntries(CANONICAL_JOINT_NAMES.map((n) => [n, [-1.5, 1.5] as [number, number]]));
/** Default dance: 0 踏步 2.5 歪头 4 太空步 7 陀螺转 9 蓄力 10 前滚翻 13 鞠躬 16, all back to back at 120 BPM. */
const demo = (): DanceProject => DEMO_DANCE_PRESETS[0].build(RANGES);
const HOLD = "b4b"; // 蓄力稳站
const ROLL = "b5"; // 招牌前滚翻
const BOW = "b6"; // 礼貌鞠躬

const find = (lanes: Lanes, id: string): Span => LANES.flatMap((l) => lanes[l]).find((s) => s.id === id)!;
const range = (lanes: Lanes, id: string) => [find(lanes, id).start, endOf(find(lanes, id))];
const times = (lane: readonly Span[]) => lane.map((s) => `${s.id} ${+s.start.toFixed(3)}-${+endOf(s).toFixed(3)}`);

const names = new Map([...demo().bodyBlocks, ...demo().overlayBlocks].map((b) => [b.id, b.label]));
const options = (extra: Partial<DragOptions> = {}): DragOptions => ({
  pxPerSec: 78,
  magnet: true,
  grid: { bpm: 120, beatOffsetSec: 0 },
  playheadSec: null,
  nameOf: (id) => names.get(id) ?? id,
  ...extra,
});
/** Grab block `id` of the default dance and drag it (or one edge) by `sec`. */
function dragBy(kind: Drag["kind"], id: string, sec: number, extra: Partial<DragOptions> = {}) {
  const lanes = lanesOf(demo());
  const lane = LANES.find((l) => lanes[l].some((s) => s.id === id))!;
  const held = find(lanes, id);
  const edge = kind === "trim-end" ? endOf(held) : held.start;
  return previewDrag(lanes, { kind, lane, held, grabSec: 0.3 }, edge + 0.3 + sec, options(extra));
}

describe("timeline arrangement", () => {
  it("pushes the later blocks when one is stretched, and lets a gap absorb the stretch first", () => {
    const lane: Span[] = [
      { id: "a", start: 0, dur: 2 },
      { id: "b", start: 2, dur: 1 },
      { id: "c", start: 4, dur: 1 },
    ];
    // a grows by 0.5: b is in the way, c is still a second away.
    expect(times(trimEnd(lane, lane[0], 2.5))).toEqual(["a 0-2.5", "b 2.5-3.5", "c 4-5"]);
    // a grows by 1.5: b now reaches c.
    expect(times(trimEnd(lane, lane[0], 3.5))).toEqual(["a 0-3.5", "b 3.5-4.5", "c 4.5-5.5"]);
    // a shrinks: b is attached and follows, c stands behind a gap and stays.
    expect(times(trimEnd(lane, lane[0], 1.5))).toEqual(["a 0-1.5", "b 1.5-2.5", "c 4-5"]);
    expect(trimEnd(lane, lane[0], -5)[0].dur).toBeCloseTo(MIN_BLOCK_SEC, 9);
  });

  it("stops the left edge at the previous block and never moves the right one", () => {
    const lane: Span[] = [
      { id: "a", start: 0, dur: 2 },
      { id: "b", start: 3, dur: 2 },
    ];
    expect(times(trimStart(lane, lane[1], 2.5))).toEqual(["a 0-2", "b 2.5-5"]);
    expect(times(trimStart(lane, lane[1], 1))).toEqual(["a 0-2", "b 2-5"]);
    expect(times(trimStart(lane, lane[0], -1))).toEqual(["a 0-2", "b 3-5"]);
    expect(trimStart(lane, lane[1], 9)[1]).toMatchObject({ start: 5 - MIN_BLOCK_SEC });
  });

  it("delays, reorders and fills gaps without ever overlapping", () => {
    const lane = lanesOf(demo()).body;
    const move = (id: string, to: number) => {
      const held = lane.find((s) => s.id === id)!;
      return fillSlot(openSlot(lane, held, to), { ...held, start: to });
    };
    // A nudge to the right delays what follows and leaves the pause the user asked for.
    expect(times(move(ROLL, 11)).slice(4)).toEqual(["b4b 9-10", "b5 11-14", "b6 14-17"]);
    // Past the middle of the bow (14.5 s) the two change places; the dance stays 16 s long.
    expect(times(move(ROLL, 11.6)).slice(4)).toEqual(["b4b 9-10", "b6 10-13", "b5 13-16"]);
    // To the left it trades places with the one-second hold.
    expect(times(move(ROLL, 9.4)).slice(4)).toEqual(["b5 9-12", "b4b 12-13", "b6 13-16"]);
    // All the way to the front: everything else moves up behind it.
    expect(times(move(ROLL, -3)).slice(0, 2)).toEqual(["b5 0-3", "b1 3-5.5"]);
    // To the far end: the hole it leaves closes, and the free space beyond is respected.
    expect(times(move("b1", 20))).toEqual([
      "b2 0-1.5", "b3 1.5-4.5", "b4 4.5-6.5", "b4b 6.5-7.5", "b5 7.5-10.5", "b6 10.5-13.5", "b1 20-22.5",
    ]);

    const gapped: Span[] = [
      { id: "a", start: 0, dur: 1 },
      { id: "b", start: 4, dur: 1 },
      { id: "c", start: 8, dur: 1 },
    ];
    // Dropped into free space, nobody else moves.
    const inTheGap = fillSlot(openSlot(gapped, gapped[0], 6), { ...gapped[0], start: 6 });
    expect(times(inTheGap)).toEqual(["b 4-5", "a 6-7", "c 8-9"]);
  });

  it("inserts, duplicates and removes as one connected row", () => {
    const lane = lanesOf(demo()).body;
    const card: Span = { id: "new", start: 0, dur: 2 };
    // Dropped on the left half of the roll it goes in front of it, on the right half behind it.
    expect(times(fillSlot(openSlot(lane, card, 10.8), { ...card, start: 10.8 })).slice(4)).toEqual([
      "b4b 9-10", "new 10-12", "b5 12-15", "b6 15-18",
    ]);
    expect(times(fillSlot(openSlot(lane, card, 12), { ...card, start: 12 })).slice(5)).toEqual([
      "b5 10-13", "new 13-15", "b6 15-18",
    ]);
    const lanes = lanesOf(demo());
    expect(times(duplicate(lanes, "body", HOLD, "copy").body).slice(4)).toEqual([
      "b4b 9-10", "copy 10-11", "b5 11-14", "b6 14-17",
    ]);
    expect(times(remove(lanes, "body", HOLD).body).slice(3)).toEqual(["b4 7-9", "b5 9-12", "b6 12-15"]);
    expect(times(append(lanes, "body", "new", 2, 5).body).slice(6)).toEqual(["b6 13-16", "new 16-18"]);
  });

  it("pulls apart body moves saved on top of each other", () => {
    expect(times(untangle([{ id: "b", start: 1.5, dur: 2 }, { id: "a", start: 0, dur: 2 }]))).toEqual(["a 0-2", "b 2-4"]);
  });

  it("lets accents play together and never moves one because of another", () => {
    const lanes = lanesOf(demo()); // sounds: 问候 o2 2.5-3.3, 起飞 o4 10.2-11.1
    const onto = dragBy("move", "o4", 2.75 - 10.2);
    expect(times(onto.landed.sound)).toEqual(["o2 2.5-3.3", "o4 2.75-3.65"]);
    expect(onto.sideEffect).toBe("");
    expect(times(dragBy("trim-end", "o2", 8).landed.sound)).toEqual(["o2 2.5-11.25", "o4 10.2-11.1"]);
    expect(times(duplicate(lanes, "sound", "o2", "copy").sound)).toEqual(["o2 2.5-3.3", "copy 3.3-4.1", "o4 10.2-11.1"]);
    expect(times(remove(lanes, "sound", "o2").sound)).toEqual(["o4 10.2-11.1"]);
    // "+" looks for a free spot, so pressing it repeatedly gives a sequence instead of a pile.
    let more = append(lanes, "sound", "n1", 0.8, 2.0);
    more = append(more, "sound", "n2", 0.8, 2.0);
    expect(times(more.sound).slice(0, 3)).toEqual(["o2 2.5-3.3", "n1 3.3-4.1", "n2 4.1-4.9"]);
    // Sounds saved on top of each other keep their times when the dance is opened or its moves are edited.
    const together: Lanes = { ...lanes, sound: onto.landed.sound };
    expect(withLane(together, "body", untangle(together.body)).sound).toEqual(together.sound);
    const hold = lanes.body.find((x) => x.id === HOLD)!;
    expect(withLane(together, "body", trimEnd(lanes.body, hold, 11)).sound).toEqual(together.sound);
  });

  it("gives blocks that play together a row each and lone ones the full height", () => {
    const rows = stackRows([
      { id: "a", start: 0, dur: 2 },
      { id: "b", start: 1, dur: 2 },
      { id: "c", start: 2, dur: 1.5 }, // meets b, but a has just ended: a's row is free again
      { id: "d", start: 3.5, dur: 1 }, // back to back with c, together with nobody
    ]);
    expect(Object.fromEntries(rows)).toEqual({
      a: { row: 0, rows: 2 }, b: { row: 1, rows: 2 }, c: { row: 0, rows: 2 }, d: { row: 0, rows: 1 },
    });
  });

  it("carries every emotion and quack along with the move it belongs to", () => {
    const lanes = lanesOf(demo());
    const hold = lanes.body.find((s) => s.id === HOLD)!;
    const later = withLane(lanes, "body", trimEnd(lanes.body, hold, 11));
    expect(range(later, ROLL)).toEqual([11, 14]);
    expect(find(later, "o4").start).toBeCloseTo(11.2, 9); // 起飞 stays 0.2 s into the roll
    expect(find(later, "o5").start).toBeCloseTo(14.5, 9); // 狂点脑袋 stays 0.5 s into the bow
    expect(find(later, "o3").start).toBe(4.2); // 开心大笑 rides on the untouched moonwalk
  });

  it("keeps body moves apart under thousands of random edits", () => {
    let seed = 20261223;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let round = 0; round < 400; round++) {
      let lane: Span[] = [];
      for (let i = 0, t = 0; i < 1 + rand() * 7; i++) {
        const dur = 0.4 + rand() * 4;
        lane.push({ id: `s${i}`, start: t, dur });
        t += dur + (rand() < 0.5 ? 0 : rand() * 3);
      }
      for (let step = 0; step < 12 && lane.length > 0; step++) {
        const held = lane[Math.floor(rand() * lane.length)];
        const t = -3 + rand() * (endOf(lane[lane.length - 1]) + 6);
        const durations = new Map(lane.map((s) => [s.id, s.dur]));
        const kind = Math.floor(rand() * 4);
        if (kind === 0) lane = fillSlot(openSlot(lane, held, t), { ...held, start: t });
        if (kind === 1) lane = trimEnd(lane, held, t);
        if (kind === 2) lane = trimStart(lane, held, t);
        if (kind === 3) lane = [...remove({ body: lane, emotion: [], sound: [] }, "body", held.id).body];
        expect(lane.length).toBe(durations.size - (kind === 3 ? 1 : 0));
        for (let i = 0; i < lane.length; i++) {
          expect(lane[i].start).toBeGreaterThanOrEqual(i > 0 ? endOf(lane[i - 1]) - 1e-9 : 0);
          if (lane[i].id !== held.id || kind === 0) expect(lane[i].dur).toBe(durations.get(lane[i].id));
        }
      }
    }
  });
});

describe("timeline magnet", () => {
  it("offers the finest beat raster that stays readable at every zoom", () => {
    // 120 BPM, one beat = 0.5 s: 18 px at the smallest zoom, 39 px by default, 90 px at the largest.
    expect(beatStep(120, 36)).toBe(1);
    expect(beatStep(120, 78)).toBe(0.5);
    expect(beatStep(120, 180)).toBe(0.25);
    expect(nearestBeatLine(9.9, { bpm: 120, beatOffsetSec: 0 }, 78)).toBeCloseTo(10, 9);
    expect(nearestBeatLine(0.02, { bpm: 120, beatOffsetSec: 0.1 }, 78)).toBeCloseTo(0.1, 9);
    expect(beatAt(11, { bpm: 120, beatOffsetSec: 0 })).toEqual({ name: "第 6 小节 · 3 拍", exact: true });
    expect(beatAt(10.25, { bpm: 120, beatOffsetSec: 0 }).name).toBe("第 6 小节 · 1½ 拍");
    expect(beatAt(10.1, { bpm: 120, beatOffsetSec: 0 })).toEqual({ name: "第 6 小节 · 1.20 拍", exact: false });
  });

  it("holds a block on the line and lets go smoothly", () => {
    const at = (px: number) => magnetise(5 + px / 78, 5, 78);
    expect(at(3)).toBe(5);
    expect(at(-3)).toBe(5);
    expect((at(8) - 5) * 78).toBeCloseTo(8, 9);
    let last = at(-12);
    for (let px = -12; px <= 12; px += 0.25) {
      expect(at(px)).toBeGreaterThanOrEqual(last);
      expect((at(px) - last) * 78).toBeLessThan(0.7);
      last = at(px);
    }
  });

  it("prefers a neighbour's edge, then the playhead, over a beat line close by", () => {
    // The hold now ends at 10.1 s, off the raster; the roll is dragged near that edge.
    const lanes = lanesOf(demo());
    const hold = lanes.body.find((s) => s.id === HOLD)!;
    const body = trimEnd(lanes.body, hold, 10.1).map((s) => (s.id === ROLL ? { ...s, start: 12 } : s.id === BOW ? { ...s, start: 15 } : s));
    const loose = { ...lanes, body };
    const held = body.find((s) => s.id === ROLL)!;
    const drag: Drag = { kind: "move", lane: "body", held, grabSec: 0 };
    const near = previewDrag(loose, drag, 10.12, options());
    expect(near.held.start).toBeCloseTo(10.1, 9);
    expect(near.guides).toMatchObject([{ kind: "block", label: "紧接「蓄力稳站」" }]);
    // 0.15 s further it is the half-beat line's turn.
    expect(previewDrag(loose, drag, 10.27, options()).guides).toMatchObject([{ kind: "beat", t: 10.25 }]);
    // A resting playhead between two beat lines catches the start as well.
    const onPlayhead = previewDrag(loose, drag, 11.14, options({ playheadSec: 11.13 }));
    expect(onPlayhead.held.start).toBeCloseTo(11.13, 9);
    expect(onPlayhead.guides).toMatchObject([{ kind: "playhead", label: "对齐播放头" }]);
  });

  it("aligns an emotion with the body move above it", () => {
    const p = dragBy("move", "o5", -0.49 + 0.02); // 狂点脑袋 from 13.5 to just behind 13.0
    expect(p.held.start).toBe(13);
    expect(p.guides[0]).toMatchObject({ t: 13, label: "对齐「礼貌鞠躬」开头" });
  });
});

describe("dragging on the timeline", () => {
  it("stretches the hold two beats and delays roll and bow instead of covering them", () => {
    const p = dragBy("trim-end", HOLD, 1.02);
    expect(range(p.landed, HOLD)).toEqual([9, 11]);
    expect(range(p.landed, ROLL)).toEqual([11, 14]);
    expect(range(p.landed, BOW)).toEqual([14, 17]);
    expect(p.guides).toMatchObject([{ t: 11, kind: "beat", label: "第 6 小节 · 3 拍" }]);
    expect(p.sideEffect).toBe("后面 2 个跟着推后 1.00 s");
    // Dragging back within the same gesture restores everything.
    expect(dragBy("trim-end", HOLD, 0).landed).toEqual(lanesOf(demo()));
    expect(dragBy("trim-end", HOLD, -0.5).sideEffect).toBe("后面 2 个跟着提前 0.50 s");
  });

  it("says what a move does to the others", () => {
    expect(dragBy("move", ROLL, 1).sideEffect).toBe("后面 1 个跟着推后 1.00 s");
    expect(dragBy("move", ROLL, 1.6).sideEffect).toBe("换到「礼貌鞠躬」后面");
    expect(dragBy("move", ROLL, -0.6).sideEffect).toBe("换到「蓄力稳站」前面");
    expect(dragBy("move", BOW, 2).sideEffect).toBe("");
  });

  it("follows the pointer within 4 px at every zoom and always lands on something", () => {
    for (const pxPerSec of [36, 50, 78, 123, 180]) {
      for (let px = -900; px <= 900; px += 1) {
        const sec = px / pxPerSec;
        const p = dragBy("move", ROLL, sec, { pxPerSec });
        const raw = Math.max(0, 10 + sec);
        expect(Math.abs(find(p.shown, ROLL).start - raw) * pxPerSec).toBeLessThan(4);
        expect(p.guides.length).toBeGreaterThan(0);
        const row = p.landed.body;
        for (let i = 1; i < row.length; i++) expect(row[i].start).toBeGreaterThanOrEqual(endOf(row[i - 1]) - 1e-9);
      }
    }
  });

  it("keeps pushed neighbours glued to the edge while it moves", () => {
    for (let px = 0; px <= 300; px += 1) {
      const { shown } = dragBy("trim-end", HOLD, px / 78);
      expect(find(shown, ROLL).start).toBeCloseTo(endOf(find(shown, HOLD)), 9);
      expect(Math.abs(endOf(find(shown, HOLD)) - (10 + px / 78)) * 78).toBeLessThan(4);
    }
  });

  it("cannot leave the timeline on the left and grows it on the right", () => {
    const left = dragBy("move", "b1", -5);
    expect(left.held.start).toBe(0);
    expect(left.guides[0].label).toBe("对齐开头");
    expect(find(left.shown, "b1").start).toBe(0);
    expect(dragBy("move", BOW, 30).held.start).toBe(43);
  });

  it("moves freely, frame by frame, with the magnet off", () => {
    const p = dragBy("move", BOW, 0.133, { magnet: false });
    expect(p.held.start).toBeCloseTo(13.14, 9);
    expect(p.guides).toEqual([]);
    // Contact is still exact: a block cannot be pushed into its neighbour.
    expect(dragBy("move", BOW, -0.1, { magnet: false }).held.start).toBe(13);
  });
});

describe("undo history", () => {
  it("takes back a whole gesture at once and forgets undone steps after a new edit", () => {
    const project = demo();
    const history = new EditHistory(project);
    expect([history.canUndo, history.canRedo]).toEqual([false, false]);
    const { landed } = dragBy("trim-end", HOLD, 1);
    for (const b of [...project.bodyBlocks, ...project.overlayBlocks]) {
      b.startSec = find(landed, b.id).start;
      b.durationSec = find(landed, b.id).dur;
    }
    history.record(project);
    history.record(project); // nothing changed since: not a step
    expect(lanesOf(history.undo()!)).toEqual(lanesOf(demo())); // hold, roll, bow and both overlays, in one step
    expect(history.canUndo).toBe(false);
    expect(lanesOf(history.redo()!)).toEqual(landed);
    history.undo();
    history.record({ ...project, bpm: 100 });
    expect(history.canRedo).toBe(false);
    expect(history.redo()).toBeNull();
    expect(history.undo()!.bpm).toBe(120);
  });

  it("keeps a bounded number of steps", () => {
    const history = new EditHistory(0, 3);
    for (let i = 1; i <= 10; i++) history.record(i);
    expect([history.undo(), history.undo(), history.undo(), history.undo()]).toEqual([9, 8, 7, null]);
  });
});

describe("compiling an edited dance", () => {
  const CODED_JOINT = 3;
  /** A clip standing still; in the roll one joint carries the recorded frame number, so cuts are visible. */
  const clip = (id: string, coded: boolean): MotionClipData => {
    const frames = 150;
    const jointPos = new Float32Array(frames * ACT_DIM);
    const rootPos = new Float32Array(frames * 3);
    const rootQuat = new Float32Array(frames * 4);
    for (let f = 0; f < frames; f++) {
      jointPos.set(CANONICAL_DEFAULT_POSE, f * ACT_DIM);
      if (coded) jointPos[f * ACT_DIM + CODED_JOINT] = 1 + f / 1000;
      rootPos[f * 3 + 2] = 0.1165;
      rootQuat[f * 4] = 1;
    }
    return {
      id, frames, rootPos, rootQuat, jointPos,
      rootLinVel: new Float32Array(frames * 3),
      rootAngVel: new Float32Array(frames * 3),
      jointVel: new Float32Array(frames * ACT_DIM),
    };
  };
  const project = demo();
  const metas = new Map<string, BodyClipMeta>();
  const clips = new Map<string, MotionClipData>();
  for (const b of project.bodyBlocks.filter((x) => x.kind === "clip")) {
    const roll = b.refId === "roulade";
    clips.set(b.refId, clip(b.refId, roll));
    metas.set(b.refId, {
      id: b.refId, label: b.label, emoji: "", category: "groove", color: "", frames: 150, durationSec: 3,
      lockHead: roll, speedLocked: roll, minSpeed: 0.75, maxSpeed: 1.3, defaultBeats: 4, byteOffset: 0, byteLength: 0,
    });
  }
  const compile = (lanes: Lanes) => {
    const at = (id: string) => find(lanes, id);
    const edited: DanceProject = {
      ...project,
      autoLipSync: false,
      bodyBlocks: project.bodyBlocks.map((b) => ({ ...b, startSec: at(b.id).start, durationSec: at(b.id).dur })),
      overlayBlocks: project.overlayBlocks.map((o) => ({ ...o, startSec: at(o.id).start, durationSec: at(o.id).dur })),
    };
    return compileDanceProject(edited, metas, clips, new Map<string, EmotionClipData>(), RANGES);
  };
  /** Compiled frame that plays recorded frame `n` of the roll, or -1 if it is never played. */
  const playsAt = ({ jointPos, frames }: { jointPos: Float32Array; frames: number }, n: number) => {
    for (let f = 0; f < frames; f++) {
      if (Math.abs(jointPos[f * ACT_DIM + CODED_JOINT] - (1 + n / 1000)) < 1e-6) return f;
    }
    return -1;
  };

  it("plays the whole roll, one second later, after the hold in front of it was stretched", () => {
    const before = compile(lanesOf(project));
    expect([before.frames, playsAt(before, 10), playsAt(before, 140)]).toEqual([800, 510, 640]);
    const after = compile(dragBy("trim-end", HOLD, 1).landed);
    expect([after.frames, playsAt(after, 10), playsAt(after, 140)]).toEqual([850, 560, 690]);
    expect(after.soundCues.map((c) => c.frame)).toEqual([125, 560]); // 起飞 still sounds 0.2 s into the roll
  });

  it("restores a roll that an old saved dance had covered and thereby cut short", () => {
    const lanes = lanesOf(project);
    const covered: Lanes = { ...lanes, body: lanes.body.map((s) => (s.id === HOLD ? { ...s, dur: 2 } : s)) };
    const cut = compile(covered);
    expect([playsAt(cut, 90), playsAt(cut, 140)]).toEqual([640, -1]); // the landing was never played
    const repaired = compile(withLane(covered, "body", untangle(covered.body)));
    expect([playsAt(repaired, 10), playsAt(repaired, 140)]).toEqual([560, 690]);
  });
});
