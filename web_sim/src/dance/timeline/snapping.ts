/** Magnet lines of the timeline: where they are, what they are called, and how they pull. */

export interface BeatGrid {
  readonly bpm: number;
  readonly beatOffsetSec: number;
}

/** A vertical line that a dragged edge can align with. */
export interface Line {
  readonly t: number;
  readonly kind: "block" | "playhead" | "beat";
  readonly label: string;
}

/** Block edges and the playhead pull from this far; beat lines always pull, they are the resting raster. */
export const PULL_PX = 10;
/** A magnet holds the block still for HOLD_PX of pointer travel and has let go completely at RELEASE_PX. */
const HOLD_PX = 3;
const RELEASE_PX = 8;

/**
 * Where to draw a dragged edge: resting on `line` while the pointer is near it, on the pointer once
 * it is RELEASE_PX away, and gliding in between so the block never visibly jumps.
 */
export function magnetise(raw: number, line: number, pxPerSec: number): number {
  const off = raw - line;
  const k = Math.max(0, Math.min(1, (Math.abs(off) * pxPerSec - HOLD_PX) / (RELEASE_PX - HOLD_PX)));
  return line + off * k * k * (3 - 2 * k);
}

/** Beats between two raster lines: the finest musical step whose lines stay two release radii apart. */
export function beatStep(bpm: number, pxPerSec: number): number {
  const beatPx = (60 / bpm) * pxPerSec;
  return [0.25, 0.5, 1, 2].find((step) => step * beatPx >= 2 * RELEASE_PX) ?? 4;
}

/** The raster line closest to `t` among those between `from` and `to`. */
export function nearestBeatLine(t: number, grid: BeatGrid, pxPerSec: number, from = 0, to = Infinity): number {
  const step = beatStep(grid.bpm, pxPerSec) * (60 / grid.bpm);
  const index = (sec: number) => (sec - grid.beatOffsetSec) / step;
  const first = Math.ceil(index(from) - 1e-6);
  const last = Math.floor(index(to) + 1e-6);
  return Math.max(first, Math.min(last, Math.round(index(t)))) * step + grid.beatOffsetSec;
}

const QUARTERS = ["", "¼", "½", "¾"];

/** Musical position of a time, and whether it lies on a quarter-beat raster line. */
export function beatAt(t: number, grid: BeatGrid): { name: string; exact: boolean } {
  const beats = ((t - grid.beatOffsetSec) * grid.bpm) / 60;
  const quarters = Math.round(beats * 4);
  const exact = Math.abs(beats * 4 - quarters) < 0.01;
  const pos = exact ? quarters / 4 : beats;
  const bar = Math.floor(pos / 4);
  const inBar = pos - bar * 4 + 1;
  const beat = exact ? `${Math.floor(inBar)}${QUARTERS[Math.round((inBar % 1) * 4)]}` : inBar.toFixed(2);
  return { name: `第 ${bar + 1} 小节 · ${beat} 拍`, exact };
}
