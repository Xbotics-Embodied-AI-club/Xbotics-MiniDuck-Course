/** Everything the timeline draws: beat raster and waveform, blocks, playhead, and the aids shown while dragging. */
import type { LoadedMusicInfo } from "../musicEngine";
import type { Drag, DragPreview } from "./drag";
import { endOf, type Lane, type Lanes, LANES, laneEnd, stackRows } from "./layout";
import { beatAt, beatStep, type BeatGrid } from "./snapping";

/** How a block looks, apart from where it sits. */
export interface BlockFace {
  readonly id: string;
  readonly lane: Lane;
  readonly title: string;
  /** Inline SVG in front of the title, or "". */
  readonly icon: string;
  readonly color: string;
  /** Short tag behind the length, e.g. "1.05×". */
  readonly tag: string;
  readonly trimmable: boolean;
}

interface BlockElement {
  readonly root: HTMLElement;
  readonly title: HTMLElement;
  readonly length: HTMLElement;
  face: BlockFace;
}

const TILE_PX = 2048;
/** Bar labels start in one tile and may run into the next. */
const LABEL_PX = 120;
/** Empty room kept behind the last block, so there is always somewhere to drag to. */
const TAIL_SEC = 4;
const MIN_LENGTH_SEC = 20;
/** The playhead counts as out of sight this close to the right end already. */
const PAGE_EDGE_PX = 12;
/** Matches the `tl-settling` transition in dance.css. */
const SETTLE_MS = 160;

const TEMPLATE = `
  <div class="tl-canvas-wrap">
    <div class="tl-grid"></div>
    <div class="tl-ruler"></div>
    <div class="tl-track-music"></div>
    <div class="tl-lane tl-lane-body" data-lane="body"></div>
    <div class="tl-lane tl-lane-emotion" data-lane="emotion"></div>
    <div class="tl-lane tl-lane-sound" data-lane="sound"></div>
    <div class="tl-guide" hidden><span></span></div>
    <div class="tl-guide" hidden><span></span></div>
    <div class="tl-tip" hidden><div class="tl-tip-main"></div><div class="tl-tip-more"></div></div>
    <div class="tl-playhead"></div>
  </div>`;

export class TimelineView {
  pxPerSec = 78;
  /** Content of the scroller; its left edge is time zero. */
  readonly wrap: HTMLElement;

  private readonly gridLayer: HTMLElement;
  private readonly laneElements: Record<Lane, HTMLElement>;
  private readonly slot: HTMLElement;
  private readonly guides: HTMLElement[];
  private readonly tip: HTMLElement;
  private readonly playhead: HTMLElement;
  private readonly ghost: HTMLElement;
  private readonly blocks = new Map<string, BlockElement>();

  private lanes: Lanes = { body: [], emotion: [], sound: [] };
  private grid: BeatGrid = { bpm: 120, beatOffsetSec: 0 };
  private music: LoadedMusicInfo | null = null;
  private playheadSec = 0;
  /** Whether the playhead was in sight a moment ago. */
  private playheadInView = true;
  private tiles = new Map<number, HTMLCanvasElement>();
  private tilesKey = "";
  /** Block order last drawn by `showDrag`; "" while no drag is on screen. */
  private dragOrder = "";
  private widthPx = 0;
  private settleTimer = 0;

  constructor(readonly scroller: HTMLElement) {
    scroller.innerHTML = TEMPLATE;
    const find = (selector: string) => scroller.querySelector<HTMLElement>(selector)!;
    this.wrap = find(".tl-canvas-wrap");
    this.gridLayer = find(".tl-grid");
    this.laneElements = { body: find(".tl-lane-body"), emotion: find(".tl-lane-emotion"), sound: find(".tl-lane-sound") };
    this.slot = document.createElement("div");
    this.slot.className = "tl-slot";
    this.guides = [...scroller.querySelectorAll<HTMLElement>(".tl-guide")];
    this.tip = find(".tl-tip");
    this.playhead = find(".tl-playhead");
    this.ghost = document.createElement("div");
    this.ghost.className = "tl-ghost";
    this.ghost.hidden = true;
    document.body.appendChild(this.ghost);
  }

  /** Timeline time under a viewport x coordinate. */
  secAt(clientX: number): number {
    return (clientX - this.wrap.getBoundingClientRect().left) / this.pxPerSec;
  }

  setBackdrop(grid: BeatGrid, music: LoadedMusicInfo | null): void {
    this.grid = grid;
    this.music = music;
  }

  /** Create, restyle and remove block elements to match `faces`; positions are set by `place`. */
  setBlocks(faces: readonly BlockFace[], selectedId: string | null): void {
    const wanted = new Set(faces.map((f) => f.id));
    for (const [id, block] of this.blocks) {
      if (wanted.has(id)) continue;
      block.root.remove();
      this.blocks.delete(id);
    }
    for (const face of faces) {
      const block = this.blocks.get(face.id) ?? this.createBlock(face);
      block.face = face;
      block.root.style.background = face.color;
      block.root.classList.toggle("fixed-length", !face.trimmable);
      block.root.title = `${face.title}：${face.trimmable ? "拖动换位置，拖两端改时长" : "原速动作，时长固定；拖动换位置"}`;
      block.title.innerHTML = face.icon;
      block.title.append(face.title);
    }
    this.markSelected(selectedId);
  }

  markSelected(id: string | null): void {
    for (const [blockId, block] of this.blocks) block.root.classList.toggle("selected", blockId === id);
  }

  /**
   * Move every block to its place in `lanes`; blocks missing from it are hidden. During a drag,
   * `landed` is the layout to be committed: printed lengths and shared rows already follow it.
   */
  place(lanes: Lanes, landed = lanes): void {
    this.lanes = lanes;
    const lengths = new Map(LANES.flatMap((lane) => landed[lane]).map((s) => [s.id, s.dur]));
    for (const block of this.blocks.values()) block.root.hidden = true;
    for (const lane of LANES) {
      const stacked = lane === "body" ? null : stackRows(landed[lane]);
      for (const span of lanes[lane]) {
        const block = this.blocks.get(span.id);
        if (!block) continue;
        block.root.hidden = false;
        block.root.style.left = `${span.start * this.pxPerSec}px`;
        block.root.style.width = `${span.dur * this.pxPerSec}px`;
        block.length.textContent = this.lengthText(block.face, lengths.get(span.id)!);
        const { row, rows } = stacked?.get(span.id) ?? { row: 0, rows: 1 };
        block.root.style.setProperty("--row", String(row));
        block.root.style.setProperty("--rows", String(rows));
        block.root.classList.toggle("stacked", rows > 1);
      }
    }
    this.fit();
  }

  setPlayhead(sec: number): void {
    this.playheadSec = sec;
    this.playhead.style.left = `${sec * this.pxPerSec}px`;
  }

  /** Scroll to the playhead if it is out of sight. */
  showPlayhead(): void {
    this.playheadInView = this.inView();
    if (!this.playheadInView) this.turnPage();
  }

  /** While playing: turn the page when the playhead leaves the view. Scrolled elsewhere by hand, the view stays there. */
  followPlayhead(): void {
    const inView = this.inView();
    if (this.playheadInView && !inView) this.turnPage();
    else this.playheadInView = inView;
  }

  private inView(): boolean {
    const { scrollLeft, clientWidth } = this.scroller;
    const x = this.playheadSec * this.pxPerSec - scrollLeft;
    return x >= 0 && x <= clientWidth - PAGE_EDGE_PX;
  }

  private turnPage(): void {
    this.scroller.scrollLeft = this.playheadSec * this.pxPerSec - this.scroller.clientWidth * 0.1;
    this.playheadInView = true;
  }

  /** Change the scale while the time under `clientX` stays where it is. */
  zoomTo(pxPerSec: number, clientX: number): void {
    const sec = this.secAt(clientX);
    this.pxPerSec = pxPerSec;
    this.place(this.lanes);
    this.setPlayhead(this.playheadSec);
    this.scroller.scrollLeft = sec * pxPerSec - (clientX - this.scroller.getBoundingClientRect().left);
    this.paintGrid();
  }

  /** Viewport x to zoom around: the playhead when it is in sight, the middle of the view otherwise. */
  zoomAnchorX(): number {
    const view = this.scroller.getBoundingClientRect();
    const playheadX = this.wrap.getBoundingClientRect().left + this.playheadSec * this.pxPerSec;
    return playheadX >= view.left && playheadX <= view.right ? playheadX : view.left + view.width / 2;
  }

  /** Scroll just far enough to see a block with some room around it. */
  reveal(id: string): void {
    const span = LANES.flatMap((lane) => this.lanes[lane]).find((s) => s.id === id);
    if (!span) return;
    const room = 80;
    const left = span.start * this.pxPerSec - room;
    const right = endOf(span) * this.pxPerSec + room - this.scroller.clientWidth;
    this.scroller.scrollLeft = Math.min(Math.max(this.scroller.scrollLeft, right), Math.max(0, left));
  }

  /** Draw a drag in progress: blocks at their live positions, the landing slot, guides and numbers. */
  showDrag(drag: Drag, preview: DragPreview, clientX: number): void {
    // Neighbours glide only at the moment they make room or change sides; while they are pushed
    // along they stay locked to the moving edge.
    const order = preview.landed[drag.lane].map((s) => s.id).join();
    if (this.dragOrder !== order && (this.dragOrder || drag.kind === "insert")) this.settle();
    this.dragOrder = order;

    this.wrap.classList.add("tl-dragging");
    for (const [id, block] of this.blocks) block.root.classList.toggle("held", id === drag.held.id);
    this.place(preview.shown, preview.landed);

    const { held } = preview;
    const px = this.pxPerSec;
    const drawnStart = preview.shown[drag.lane].find((s) => s.id === held.id)!.start;
    if (Math.abs(drawnStart - held.start) * px > 1.5) {
      const heldStyle = this.blocks.get(held.id)!.root.style;
      this.slot.style.left = `${held.start * px}px`;
      this.slot.style.width = `${held.dur * px}px`;
      this.slot.style.setProperty("--row", heldStyle.getPropertyValue("--row"));
      this.slot.style.setProperty("--rows", heldStyle.getPropertyValue("--rows"));
      this.laneElements[drag.lane].append(this.slot);
    } else {
      this.slot.remove();
    }

    this.guides.forEach((element, i) => {
      const line = preview.guides[i];
      element.hidden = !line;
      if (!line) return;
      element.dataset.kind = line.kind;
      element.style.left = `${line.t * px}px`;
      const flag = element.firstElementChild as HTMLElement;
      flag.textContent = line.label;
      // The flag of the leading line hangs to its left and the other one to its right, unless that is out of sight.
      const x = line.t * px - this.scroller.scrollLeft;
      const wantsLeft = Math.abs(line.t - held.start) < Math.abs(line.t - endOf(held));
      const fitsLeft = x > flag.offsetWidth + 6;
      const fitsRight = this.scroller.clientWidth - x > flag.offsetWidth + 6;
      element.classList.toggle("flag-left", wantsLeft ? fitsLeft : !fitsRight);
    });

    const beats = (held.dur * this.grid.bpm) / 60;
    const [main, more] = this.tip.children;
    main.textContent = `${held.start.toFixed(2)} → ${endOf(held).toFixed(2)} s　${beatAt(held.start, this.grid).name}`;
    more.textContent = `时长 ${held.dur.toFixed(2)} s（${trimZeros(beats)} 拍）${preview.sideEffect ? `　${preview.sideEffect}` : ""}`;
    this.tip.hidden = false;
    const half = this.tip.offsetWidth / 2;
    const x = clientX - this.wrap.getBoundingClientRect().left;
    const left = this.scroller.scrollLeft + half + 6;
    const right = this.scroller.scrollLeft + this.scroller.clientWidth - half - 6;
    this.tip.style.left = `${Math.max(left, Math.min(right, x))}px`;
  }

  /** Take the drag aids away; the next `place` glides the blocks to their resting positions. */
  clearDrag(): void {
    if (!this.dragOrder) return;
    this.dragOrder = "";
    this.settle();
    this.wrap.classList.remove("tl-dragging");
    for (const block of this.blocks.values()) block.root.classList.remove("held");
    this.slot.remove();
    for (const element of [this.tip, ...this.guides]) element.hidden = true;
  }

  /** Let the next position change glide instead of jump. */
  private settle(): void {
    this.wrap.classList.add("tl-settling");
    window.clearTimeout(this.settleTimer);
    this.settleTimer = window.setTimeout(() => this.wrap.classList.remove("tl-settling"), SETTLE_MS);
  }

  /** Light up the lane a library card belongs to while it is being dragged; `null` ends that. */
  announce(face: BlockFace | null): void {
    for (const lane of LANES) this.laneElements[lane].classList.toggle("tl-lane-target", face?.lane === lane);
    this.ghost.hidden = true;
    if (!face) return;
    this.ghost.textContent = face.title;
    this.ghost.style.background = face.color;
  }

  /** Name tag at the pointer on the way to the timeline; `null` once the block itself is shown there. */
  moveGhost(at: { x: number; y: number } | null): void {
    this.ghost.hidden = !at;
    if (at) this.ghost.style.transform = `translate(${at.x + 12}px, ${at.y - 36}px)`;
  }

  /** Paint the raster tiles in sight; to be called whenever the scroll position changes. */
  paintGrid(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { grid, music } = this;
    const height = this.gridLayer.clientHeight; // changes when a phone is turned
    const key = [this.pxPerSec, grid.bpm, grid.beatOffsetSec, music?.name, music?.durationSec, dpr, height].join("|");
    if (key !== this.tilesKey) {
      this.tilesKey = key;
      this.tiles.clear();
      this.gridLayer.replaceChildren();
    }
    const first = Math.floor(this.scroller.scrollLeft / TILE_PX);
    const last = Math.floor((this.scroller.scrollLeft + this.scroller.clientWidth) / TILE_PX);
    for (let i = first; i <= last; i++) {
      if (this.tiles.has(i)) continue;
      const tile = this.paintTile(i, dpr);
      this.tiles.set(i, tile);
      this.gridLayer.append(tile);
    }
  }

  /** Width of the scrolled content: the music, or the last block plus room to drag. Never shrinks mid-drag. */
  private fit(): void {
    const lastBlock = Math.max(...LANES.map((lane) => laneEnd(this.lanes[lane])));
    const sec = Math.max(MIN_LENGTH_SEC, lastBlock + TAIL_SEC, this.music?.durationSec ?? 0);
    const width = Math.max(this.scroller.clientWidth, Math.ceil(sec * this.pxPerSec));
    if (this.wrap.classList.contains("tl-dragging") && width <= this.widthPx) return;
    this.widthPx = width;
    this.wrap.style.width = `${width}px`;
  }

  private createBlock(face: BlockFace): BlockElement {
    const root = document.createElement("div");
    root.className = "tl-block";
    root.dataset.id = face.id;
    root.dataset.lane = face.lane;
    root.innerHTML = `
      <div class="tl-grip" data-edge="start"></div>
      <div class="tl-block-title"></div>
      <div class="tl-block-sub"></div>
      <div class="tl-grip" data-edge="end"></div>`;
    const block: BlockElement = {
      root,
      title: root.querySelector(".tl-block-title")!,
      length: root.querySelector(".tl-block-sub")!,
      face,
    };
    this.laneElements[face.lane].append(root);
    this.blocks.set(face.id, block);
    return block;
  }

  private lengthText(face: BlockFace, dur: number): string {
    const tag = face.tag ? ` · ${face.tag}` : "";
    if (face.lane !== "body") return `${dur.toFixed(1)}s${tag}`;
    return `${trimZeros((dur * this.grid.bpm) / 60)}拍 (${dur.toFixed(1)}s)${tag}`;
  }

  /**
   * One fixed-width piece of the raster and waveform. A single canvas as wide as a zoomed-in song
   * would exceed the size browsers allow and silently stay blank.
   */
  private paintTile(index: number, dpr: number): HTMLCanvasElement {
    const { pxPerSec: px, grid, music } = this;
    const left = index * TILE_PX;
    const height = this.gridLayer.clientHeight;
    const canvas = document.createElement("canvas");
    canvas.width = TILE_PX * dpr;
    canvas.height = height * dpr;
    canvas.style.cssText = `left:${left}px;width:${TILE_PX}px;height:${height}px`;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.translate(-left, 0);

    const step = Math.min(1, beatStep(grid.bpm, px));
    const stepPx = (step * 60 * px) / grid.bpm;
    const offsetPx = grid.beatOffsetSec * px;
    const roomy = (4 * stepPx) / step > 90;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (let n = Math.max(0, Math.ceil((left - LABEL_PX - offsetPx) / stepPx)); ; n++) {
      const x = Math.round(offsetPx + n * stepPx) + 0.5;
      if (x > left + TILE_PX) break;
      const beat = n * step;
      const isBar = beat % 4 === 0;
      const alpha = isBar ? 0.34 : Number.isInteger(beat) ? 0.13 : 0.06;
      ctx.strokeStyle = `rgba(148, 163, 184, ${alpha})`;
      ctx.beginPath();
      ctx.moveTo(x, isBar ? 0 : 14);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (!isBar) continue;
      ctx.fillStyle = "#94a3b8";
      ctx.fillText(`小节 ${beat / 4 + 1}${roomy ? ` (${((x - 0.5) / px).toFixed(0)}s)` : ""}`, x + 4, 15);
    }

    if (music) {
      const row = this.scroller.querySelector<HTMLElement>(".tl-track-music")!;
      const middle = row.offsetTop + row.offsetHeight / 2;
      const barPx = px / music.peaksPerSec;
      const width = Math.max(1.5, barPx * 0.72);
      const last = Math.min(music.waveformPeaks.length, Math.ceil((left + TILE_PX) / barPx));
      ctx.fillStyle = "rgba(56, 189, 248, 0.52)";
      for (let i = Math.floor(left / barPx); i < last; i++) {
        const reach = Math.max(1.5, music.waveformPeaks[i] * row.offsetHeight * 0.41);
        ctx.fillRect(i * barPx, middle - reach, width, reach * 2);
      }
    }
    return canvas;
  }
}

function trimZeros(value: number): string {
  return value.toFixed(2).replace(/\.?0+$/, "");
}
