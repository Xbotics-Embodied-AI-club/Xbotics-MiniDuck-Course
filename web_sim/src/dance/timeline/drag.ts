/**
 * What a drag on the timeline means at this instant: a pure function from the blocks at pointer-down
 * and the pointer's time to what is drawn now and what release will commit.
 *
 * Both layouts come from the same rules and the same block order, so releasing never rearranges
 * anything: the held block only glides its last few pixels into the slot already on screen.
 */
import { DANCE_FPS } from "../types";
import {
  endOf,
  fillSlot,
  type Lane,
  type Lanes,
  MIN_BLOCK_SEC,
  openSlot,
  putAccent,
  slotOf,
  type Span,
  trimEnd,
  trimmed,
  trimStart,
  withLane,
} from "./layout";
import { beatAt, type BeatGrid, type Line, magnetise, nearestBeatLine, PULL_PX } from "./snapping";

export interface Drag {
  readonly kind: "move" | "insert" | "trim-start" | "trim-end";
  readonly lane: Lane;
  /** The held block as it was at pointer-down. */
  readonly held: Span;
  /** Pointer time minus the time of the edge it drives (the start, or the end for "trim-end"). */
  readonly grabSec: number;
}

export interface DragOptions {
  readonly pxPerSec: number;
  readonly magnet: boolean;
  readonly grid: BeatGrid;
  /** Resting playhead to align with, or null while it is running. */
  readonly playheadSec: number | null;
  readonly nameOf: (id: string) => string;
}

export interface DragPreview {
  /** Positions to draw right now, following the pointer. */
  readonly shown: Lanes;
  /** Positions committed on release. */
  readonly landed: Lanes;
  /** The held block inside `landed`. */
  readonly held: Span;
  /** Lines the landed edges rest on: at most one per edge. */
  readonly guides: readonly Line[];
  /** What happens to the other body moves, in words; "" when nothing does. */
  readonly sideEffect: string;
}

/** Extra pixels a line has to be closer than a neighbouring block's edge to win the pull. */
const HANDICAP_PX = { block: 0, playhead: 1, beat: 3 } as const;
/** Two times closer than this are the same line. */
const SAME_SEC = 1e-3;

export function previewDrag(lanes: Lanes, drag: Drag, pointerSec: number, opt: DragOptions): DragPreview {
  const { kind, held } = drag;
  const lane = lanes[drag.lane];
  const raw = pointerSec - drag.grabSec;
  const carried = kind === "move" || kind === "insert";
  const isBody = drag.lane === "body";

  // The raw pointer fixes the order of the body moves once, for both layouts.
  const slot = isBody && carried ? openSlot(lane, held, raw) : slotOf(lane, held.id);
  const place = (t: number): Span[] => {
    if (!isBody) {
      return putAccent(lane, carried ? { ...held, start: t } : trimmed(held, kind === "trim-end" ? "end" : "start", t));
    }
    if (kind === "trim-end") return trimEnd(lane, held, t);
    if (kind === "trim-start") return trimStart(lane, held, t);
    return fillSlot(slot, { ...held, start: t });
  };

  // Lines the start and the end of the held block may align with, most telling first. A body move
  // meets the moves on either side of its slot; an accent may meet any other one of its lane.
  const block = (t: number, label: string): Line => ({ t, kind: "block", label });
  const others = lane.filter((s) => s.id !== held.id);
  const leaders = isBody ? slot.before.slice(-1) : others;
  const followers = isBody ? slot.after.slice(0, 1) : others;
  const elsewhere: Line[] = [];
  if (!isBody) {
    elsewhere.push(...lanes.body.map((b) => block(b.start, `对齐「${opt.nameOf(b.id)}」开头`)));
    elsewhere.push(...lanes.body.map((b) => block(endOf(b), `对齐「${opt.nameOf(b.id)}」结尾`)));
  }
  if (opt.playheadSec !== null) elsewhere.push({ t: opt.playheadSec, kind: "playhead", label: "对齐播放头" });
  const startLines: Line[] = [];
  const endLines: Line[] = [];
  if (kind !== "trim-end") {
    startLines.push(...leaders.map((s) => block(endOf(s), `紧接「${opt.nameOf(s.id)}」`)));
    startLines.push(block(0, "对齐开头"), ...elsewhere);
  }
  if (kind !== "trim-start") {
    endLines.push(...followers.map((s) => block(s.start, `接上「${opt.nameOf(s.id)}」`)), ...elsewhere);
  }

  const target = opt.magnet ? pull(raw, drag, startLines, endLines, opt) : Math.round(raw * DANCE_FPS) / DANCE_FPS;

  const landedLane = place(target);
  const landed = landedLane.find((s) => s.id === held.id)!;
  const drivenEdge = kind === "trim-end" ? endOf(landed) : landed.start;

  const follow = magnetise(raw, drivenEdge, opt.pxPerSec);
  const shownLane = place(follow).map((s) =>
    carried && s.id === held.id ? { ...s, start: Math.max(0, follow) } : s,
  );

  const restingOn = (t: number, lines: readonly Line[]) => lines.find((l) => Math.abs(l.t - t) < SAME_SEC);
  const guides = [restingOn(landed.start, startLines), restingOn(endOf(landed), endLines)].filter(
    (l): l is Line => l !== undefined,
  );
  const beat = beatAt(drivenEdge, opt.grid);
  if (beat.exact && !guides.some((g) => Math.abs(g.t - drivenEdge) < SAME_SEC)) {
    guides.push({ t: drivenEdge, kind: "beat", label: beat.name });
  }

  return {
    shown: withLane(lanes, drag.lane, shownLane),
    landed: withLane(lanes, drag.lane, landedLane),
    held: landed,
    guides,
    sideEffect: isBody ? describeSideEffect(lane, landedLane, held.id, opt.nameOf) : "",
  };
}

/** Time of the driven edge after the strongest magnet line has pulled it in. */
function pull(raw: number, drag: Drag, startLines: readonly Line[], endLines: readonly Line[], opt: DragOptions): number {
  const { kind, held } = drag;
  const from = kind === "trim-end" ? held.start + MIN_BLOCK_SEC : 0;
  const to = kind === "trim-start" ? endOf(held) - MIN_BLOCK_SEC : Infinity;
  let best = nearestBeatLine(raw, opt.grid, opt.pxPerSec, from, to);
  let cost = Math.abs(best - raw) * opt.pxPerSec + HANDICAP_PX.beat;

  /** `at` is where the driven edge would be if the block took this line. */
  const consider = (line: Line, at: number) => {
    const px = Math.abs(at - raw) * opt.pxPerSec;
    if (px > PULL_PX || px + HANDICAP_PX[line.kind] >= cost) return;
    cost = px + HANDICAP_PX[line.kind];
    best = at;
  };
  for (const line of startLines) consider(line, line.t);
  for (const line of endLines) consider(line, kind === "trim-end" ? line.t : line.t - held.dur);
  return best;
}

function describeSideEffect(
  before: readonly Span[],
  after: readonly Span[],
  heldId: string,
  nameOf: (id: string) => string,
): string {
  const was = before.findIndex((s) => s.id === heldId);
  const now = after.findIndex((s) => s.id === heldId);
  if (was >= 0 && now > was) return `换到「${nameOf(after[now - 1].id)}」后面`;
  if (was >= 0 && now < was) return `换到「${nameOf(after[now + 1].id)}」前面`;

  const startBefore = new Map(before.map((s) => [s.id, s.start]));
  const shifts = after
    .slice(now + 1)
    .map((s) => s.start - startBefore.get(s.id)!)
    .filter((d) => Math.abs(d) > SAME_SEC);
  if (shifts.length === 0) return "";
  return `后面 ${shifts.length} 个跟着${shifts[0] > 0 ? "推后" : "提前"} ${Math.abs(shifts[0]).toFixed(2)} s`;
}
