/**
 * Arrangement rules of the timeline: pure functions over the blocks of one lane.
 *
 * The duck performs one body move at a time, so body moves never overlap: whatever is moved, stretched
 * or dropped in pushes the moves in its way to the right, and moves standing back to back stay back to
 * back, because an accidental gap would leave the duck standing still. Emotions and sounds are accents
 * on top of the moves: each keeps its own time, and those that play together share the lane's height.
 */
import type { BodyBlock, DanceProject, TimelineBlock } from "../types";

/** A block reduced to what arranging needs. Lanes are always sorted by `start`. */
export interface Span {
  readonly id: string;
  readonly start: number;
  readonly dur: number;
}

export const LANES = ["body", "emotion", "sound"] as const;
export type Lane = (typeof LANES)[number];
export type Lanes = Readonly<Record<Lane, readonly Span[]>>;

export const MIN_BLOCK_SEC = 0.4;
/** A gap below half a 50 Hz frame vanishes in the compiled trajectory, so such blocks count as touching. */
const TOUCH_SEC = 0.01;

export const endOf = (s: Span): number => s.start + s.dur;
const centreOf = (s: Span): number => s.start + s.dur / 2;

export const laneEnd = (lane: readonly Span[]): number => (lane.length > 0 ? endOf(lane[lane.length - 1]) : 0);

/** Push blocks right, only as far as needed, so that none starts before `floor` or overlaps the previous one. */
function pushClear(lane: readonly Span[], floor: number): Span[] {
  let free = floor;
  return lane.map((s) => {
    const start = Math.max(s.start, free);
    free = start + s.dur;
    return start === s.start ? s : { ...s, start };
  });
}

/** Lay the run of blocks standing back to back from `edge` out again from `to`; blocks behind a gap stay put. */
function moveRun(lane: readonly Span[], edge: number, to: number): Span[] {
  let from = edge;
  let at = to;
  return lane.map((s) => {
    if (Math.abs(s.start - from) > TOUCH_SEC) return s;
    from = endOf(s);
    const start = at;
    at += s.dur;
    return { ...s, start };
  });
}

const byStart = (a: Span, b: Span): number => a.start - b.start;

/** Sort body moves and push overlapping ones apart. */
export function untangle(lane: readonly Span[]): Span[] {
  return pushClear([...lane].sort(byStart), 0);
}

/** Add `held` to a lane of accents, or move the one with its id; nobody else is touched. */
export function putAccent(lane: readonly Span[], held: Span): Span[] {
  return [...lane.filter((s) => s.id !== held.id), { ...held, start: Math.max(0, held.start) }].sort(byStart);
}

/** The gap in a lane that a held block is about to fill, before it pushes anyone. */
export interface Slot {
  readonly before: readonly Span[];
  readonly after: readonly Span[];
  /** Latest start that still puts the held block in front of the ones it hopped over. */
  readonly latestStart: number;
}

/**
 * Decide which blocks end up on either side of `held` when its start is dragged to `target`.
 *
 * The leading edge decides: once it passes the middle of a block, that block changes sides. Until
 * then a block on the right is pushed along, so a small nudge delays the rest and a long drag
 * reorders. `held` keeps its original position here; it may also be new to the lane.
 */
export function openSlot(lane: readonly Span[], held: Span, target: number): Slot {
  const others = lane.filter((s) => s.id !== held.id);
  const rightward = others.length < lane.length && target >= held.start;
  const lead = rightward ? target + held.dur : target;
  const cut = others.filter((s) => centreOf(s) < lead).length;
  const before = others.slice(0, cut);
  return {
    before: rightward ? moveRun(before, endOf(held), held.start) : before,
    after: others.slice(cut),
    latestStart: rightward || cut === others.length ? Infinity : others[cut].start,
  };
}

/** Put `held` into its slot as close to `held.start` as the neighbours allow, pushing the later ones. */
export function fillSlot(slot: Slot, held: Span): Span[] {
  const start = Math.max(laneEnd(slot.before), Math.min(held.start, slot.latestStart));
  return [...slot.before, { ...held, start }, ...pushClear(slot.after, start + held.dur)];
}

/** The slot a block already occupies. */
export function slotOf(lane: readonly Span[], id: string): Slot {
  const i = lane.findIndex((s) => s.id === id);
  return { before: lane.slice(0, i), after: lane.slice(i + 1), latestStart: Infinity };
}

/** `held` with one edge dragged to `t`; it stays long enough to grab and does not start before `floor`. */
export function trimmed(held: Span, edge: "start" | "end", t: number, floor = 0): Span {
  if (edge === "end") return { ...held, dur: Math.max(MIN_BLOCK_SEC, t - held.start) };
  const start = Math.max(floor, Math.min(t, endOf(held) - MIN_BLOCK_SEC));
  return { ...held, start, dur: endOf(held) - start };
}

/** Drag the right edge of a body move: growing pushes the moves in the way, shrinking pulls the next ones along. */
export function trimEnd(lane: readonly Span[], held: Span, end: number): Span[] {
  const { before, after } = slotOf(lane, held.id);
  const self = trimmed(held, "end", end);
  const followers = self.dur < held.dur ? moveRun(after, endOf(held), endOf(self)) : after;
  return [...before, self, ...pushClear(followers, endOf(self))];
}

/** Drag the left edge of a body move: the end stays where it is and the previous move is a hard stop. */
export function trimStart(lane: readonly Span[], held: Span, start: number): Span[] {
  const { before, after } = slotOf(lane, held.id);
  return [...before, trimmed(held, "start", start, laneEnd(before)), ...after];
}

/** Remove a body move; the ones attached behind it move up. */
function takeOut(lane: readonly Span[], id: string): Span[] {
  const held = lane.find((s) => s.id === id)!;
  return moveRun(lane.filter((s) => s !== held), endOf(held), held.start);
}

/** Insert `copy` directly behind body move `id`, pushing the later ones. */
function insertAfter(lane: readonly Span[], id: string, copy: Span): Span[] {
  const i = lane.findIndex((s) => s.id === id);
  const slot: Slot = { before: lane.slice(0, i + 1), after: lane.slice(i + 1), latestStart: Infinity };
  return fillSlot(slot, { ...copy, start: endOf(lane[i]) });
}

/** Earliest start from `from` on where a block of `dur` stands alone in its lane. */
function firstFit(lane: readonly Span[], from: number, dur: number): number {
  let at = from;
  for (const s of lane) {
    if (endOf(s) <= at) continue;
    if (s.start >= at + dur) break;
    at = endOf(s);
  }
  return at;
}

export function isBodyBlock(block: TimelineBlock): block is BodyBlock {
  return block.kind === "clip" || block.kind === "pose";
}

export function laneOf(block: TimelineBlock): Lane {
  if (isBodyBlock(block)) return "body";
  return block.kind === "emotion" ? "emotion" : "sound";
}

export function lanesOf(project: Pick<DanceProject, "bodyBlocks" | "overlayBlocks">): Lanes {
  const lanes: Record<Lane, Span[]> = { body: [], emotion: [], sound: [] };
  for (const b of [...project.bodyBlocks, ...project.overlayBlocks]) {
    lanes[laneOf(b)].push({ id: b.id, start: b.startSec, dur: b.durationSec });
  }
  for (const lane of LANES) lanes[lane].sort(byStart);
  return lanes;
}

/** The body move an overlay belongs to: the one it covers longest. */
function hostOf(overlay: Span, body: readonly Span[]): Span | undefined {
  let host: Span | undefined;
  let longest = 0;
  for (const b of body) {
    const covered = Math.min(endOf(overlay), endOf(b)) - Math.max(overlay.start, b.start);
    if (covered > longest) {
      longest = covered;
      host = b;
    }
  }
  return host;
}

/**
 * Replace one lane. When the body lane changes, every emotion and sound rides along with the move it
 * belongs to, so a quack placed on a roll still sounds during that roll after the roll is delayed.
 */
export function withLane(lanes: Lanes, lane: Lane, spans: readonly Span[]): Lanes {
  if (lane !== "body") return { ...lanes, [lane]: spans };
  const startNow = new Map(spans.map((s) => [s.id, s.start]));
  const ride = (overlay: Span): Span => {
    const host = hostOf(overlay, lanes.body);
    const start = host && startNow.get(host.id);
    if (!host || start === undefined || start === host.start) return overlay;
    return { ...overlay, start: Math.max(0, overlay.start + start - host.start) };
  };
  return {
    body: spans,
    emotion: lanes.emotion.map(ride).sort(byStart),
    sound: lanes.sound.map(ride).sort(byStart),
  };
}

/** Add a new block without aiming: a move at the end of the dance, an accent at the first free spot from the playhead on. */
export function append(lanes: Lanes, lane: Lane, id: string, dur: number, playheadSec: number): Lanes {
  if (lane === "body") return withLane(lanes, lane, [...lanes.body, { id, start: laneEnd(lanes.body), dur }]);
  return withLane(lanes, lane, putAccent(lanes[lane], { id, start: firstFit(lanes[lane], playheadSec, dur), dur }));
}

/** Put a copy of block `id` right behind it. */
export function duplicate(lanes: Lanes, lane: Lane, id: string, copyId: string): Lanes {
  const original = lanes[lane].find((s) => s.id === id)!;
  const copy = { ...original, id: copyId, start: endOf(original) };
  return withLane(lanes, lane, lane === "body" ? insertAfter(lanes.body, id, copy) : putAccent(lanes[lane], copy));
}

/** Take a block away: behind a move the attached ones close the hole, accents stay where they are. */
export function remove(lanes: Lanes, lane: Lane, id: string): Lanes {
  return withLane(lanes, lane, lane === "body" ? takeOut(lanes.body, id) : lanes[lane].filter((s) => s.id !== id));
}

/**
 * Share a lane's height among blocks that play at the same time: blocks linked by overlaps form a
 * group, and every block of the group gets one of its `rows`. A block on its own has the full height.
 */
export function stackRows(lane: readonly Span[]): Map<string, { row: number; rows: number }> {
  const result = new Map<string, { row: number; rows: number }>();
  let group: Array<{ id: string; row: number }> = [];
  let rowEnds: number[] = [];
  const closeGroup = () => {
    for (const { id, row } of group) result.set(id, { row, rows: rowEnds.length });
    group = [];
    rowEnds = [];
  };
  for (const s of lane) {
    if (rowEnds.every((end) => end <= s.start + TOUCH_SEC)) closeGroup();
    const free = rowEnds.findIndex((end) => end <= s.start + TOUCH_SEC);
    const row = free < 0 ? rowEnds.length : free;
    rowEnds[row] = endOf(s);
    group.push({ id: s.id, row });
  }
  closeGroup();
  return result;
}
