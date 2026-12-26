/** Hands on the timeline: pointer, wheel and zoom input turned into drags, scrubbing and scrolling. */
import type { LoadedMusicInfo } from "../musicEngine";
import type { DanceProject, TimelineBlock } from "../types";
import { type Drag, type DragPreview, previewDrag } from "./drag";
import { endOf, type Lane, laneOf, type Lanes, lanesOf } from "./layout";
import { type BlockFace, TimelineView } from "./view";

/** What the timeline needs from the studio around it. */
export interface TimelineHost {
  project(): DanceProject;
  music(): LoadedMusicInfo | null;
  playheadSec(): number;
  isPlaying(): boolean;
  selectedId(): string | null;
  faceOf(block: TimelineBlock): BlockFace;
  onSelect(id: string | null): void;
  onScrub(sec: number): void;
  /** A finished gesture: the new layout of every block, plus the one dropped in from the library, if any. */
  onArrange(lanes: Lanes, added: TimelineBlock | null): void;
}

interface ActiveDrag {
  readonly pointerId: number;
  readonly downX: number;
  readonly downY: number;
  clientX: number;
  clientY: number;
  /** False until the pointer has travelled far enough to tell a drag from a click. */
  live: boolean;
  readonly lanes: Lanes;
  readonly drag: Drag;
  /** Block being carried in from the library, or null when an existing one is held. */
  readonly incoming: TimelineBlock | null;
}

const MIN_PX_PER_SEC = 36;
const MAX_PX_PER_SEC = 180;
const CLICK_PX = 3;
/** A finger has to rest on a card or block this long to pick it up; moving earlier scrolls the library or the timeline. */
const HOLD_MS = 250;
/** A finger that has come this far is not resting. */
const SWIPE_PX = 8;
/** Dragging this close to either end of the visible timeline scrolls it, faster towards the edge. */
const SCROLL_ZONE_PX = 40;
const SCROLL_PX_PER_SEC = 900;
/** An incoming block is held this far right of its left edge. */
const CARD_GRIP_PX = 18;

export class TimelineEditor {
  magnet = true;

  private readonly view: TimelineView;
  private active: ActiveDrag | null = null;
  private scrubbing: number | null = null;
  /** Timer of the finger resting on a card or block; 0 once it has moved on or let go. */
  private hold = 0;
  private holdAt = { x: 0, y: 0 };
  private frame = 0;
  private lastFrameMs = 0;

  constructor(
    scroller: HTMLElement,
    private readonly host: TimelineHost,
  ) {
    this.view = new TimelineView(scroller);
    this.view.wrap.addEventListener("pointerdown", (e) => this.press(e));
    this.keepTouches(this.view.wrap);
    window.addEventListener("pointermove", (e) => this.move(e));
    window.addEventListener("pointerup", (e) => this.release(e));
    window.addEventListener("pointercancel", (e) => {
      this.hold = 0;
      if (e.pointerId === this.scrubbing || e.pointerId === this.active?.pointerId) this.cancel();
    });
    window.addEventListener("keydown", (e) => {
      if (e.code === "Escape") this.cancel();
    });
    scroller.addEventListener("wheel", (e) => this.wheel(e), { passive: false });
    scroller.addEventListener("scroll", () => {
      this.view.paintGrid();
      if (this.active?.live) this.requestFrame();
    });
    new ResizeObserver(() => this.render()).observe(scroller);
  }

  /** True from pressing a block or card until it is let go; the dance must not change underneath. */
  get dragging(): boolean {
    return this.active !== null;
  }

  /** Redraw everything from the current project; a drag in progress stays where the pointer holds it. */
  render(): void {
    const project = this.host.project();
    this.view.setBackdrop(project, this.host.music());
    this.view.setBlocks(this.faces(), this.host.selectedId());
    if (this.active?.live) this.requestFrame();
    else this.view.place(lanesOf(project));
    this.view.setPlayhead(this.host.playheadSec());
    this.view.paintGrid();
  }

  markSelected(id: string | null): void {
    this.view.markSelected(id);
  }

  setPlayhead(sec: number): void {
    this.view.setPlayhead(sec);
  }

  showPlayhead(): void {
    this.view.showPlayhead();
  }

  followPlayhead(): void {
    if (!this.active && this.scrubbing === null) this.view.followPlayhead();
  }

  reveal(id: string): void {
    this.view.reveal(id);
  }

  zoomBy(factor: number, clientX = this.view.zoomAnchorX()): void {
    const next = Math.max(MIN_PX_PER_SEC, Math.min(MAX_PX_PER_SEC, this.view.pxPerSec * factor));
    this.view.zoomTo(next, clientX);
    if (this.active?.live) this.requestFrame();
  }

  /** Let a library card be dragged onto the timeline, where it turns into the block `newBlock` makes. */
  addSource(card: HTMLElement, newBlock: () => TimelineBlock): void {
    card.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !e.isPrimary || this.active || (e.target as HTMLElement).closest("button")) return;
      if (e.pointerType === "mouse") this.pickUp(e, card, newBlock());
      else this.afterHold(e, () => this.pickUp(e, card, newBlock()));
    });
    this.keepTouches(card);
  }

  /** Start a drag once the finger has rested long enough to tell it from a swipe. */
  private afterHold(down: PointerEvent, start: () => ActiveDrag): void {
    this.holdAt = { x: down.clientX, y: down.clientY };
    const hold = window.setTimeout(() => {
      // On a busy page the start of a swipe may still be waiting; it is delivered before the next frame.
      requestAnimationFrame(() => {
        if (this.hold === hold) this.lift(start());
      });
    }, HOLD_MS);
    this.hold = hold;
  }

  /** With something in hand, the finger must neither scroll the page nor open the browser's menu. */
  private keepTouches(element: HTMLElement): void {
    const keep = (e: Event) => {
      if (this.active) e.preventDefault();
    };
    element.addEventListener("touchmove", keep, { passive: false });
    element.addEventListener("contextmenu", keep);
  }

  private pickUp(e: PointerEvent, card: HTMLElement, block: TimelineBlock): ActiveDrag {
    const grabSec = Math.min(block.durationSec / 2, CARD_GRIP_PX / this.view.pxPerSec);
    const held = { id: block.id, start: 0, dur: block.durationSec };
    return this.begin(e, card, { kind: "insert", lane: laneOf(block), held, grabSec }, block);
  }

  private faces(): BlockFace[] {
    const project = this.host.project();
    const blocks: TimelineBlock[] = [...project.bodyBlocks, ...project.overlayBlocks];
    if (this.active?.incoming) blocks.push(this.active.incoming);
    return blocks.map((b) => this.host.faceOf(b));
  }

  private press(e: PointerEvent): void {
    if (e.button !== 0 || !e.isPrimary || this.active) return;
    const target = e.target as HTMLElement;
    const element = target.closest<HTMLElement>(".tl-block");
    if (!element) {
      if (target.closest(".tl-lane")) {
        this.host.onSelect(null);
      } else {
        this.scrubbing = e.pointerId;
        this.view.wrap.setPointerCapture(e.pointerId);
        this.host.onScrub(this.view.secAt(e.clientX));
      }
      return;
    }

    const lane = element.dataset.lane as Lane;
    const lanes = lanesOf(this.host.project());
    const held = lanes[lane].find((s) => s.id === element.dataset.id)!;
    const edge = target.closest<HTMLElement>(".tl-grip")?.dataset.edge;
    const kind = edge === "start" ? "trim-start" : edge === "end" ? "trim-end" : "move";
    const driven = kind === "trim-end" ? endOf(held) : held.start;
    this.host.onSelect(held.id);
    const start = () => this.begin(e, this.view.wrap, { kind, lane, held, grabSec: this.view.secAt(e.clientX) - driven }, null);
    // On a phone the blocks fill the whole timeline, so a swipe across them has to scroll it.
    if (e.pointerType === "mouse" || kind !== "move") start();
    else this.afterHold(e, start);
  }

  private begin(e: PointerEvent, capture: HTMLElement, drag: Drag, incoming: TimelineBlock | null): ActiveDrag {
    capture.setPointerCapture(e.pointerId); // the drag goes on when the pointer leaves the window
    this.active = {
      pointerId: e.pointerId,
      downX: e.clientX,
      downY: e.clientY,
      clientX: e.clientX,
      clientY: e.clientY,
      live: false,
      lanes: lanesOf(this.host.project()),
      drag,
      incoming,
    };
    return this.active;
  }

  /** From here on it is a drag and no longer a click. */
  private lift(active: ActiveDrag): void {
    active.live = true;
    document.body.classList.add(active.drag.kind.startsWith("trim") ? "tl-trimming" : "tl-carrying");
    if (active.incoming) {
      this.view.setBlocks(this.faces(), null);
      this.view.place(active.lanes);
      this.view.announce(this.host.faceOf(active.incoming));
    }
    this.requestFrame();
  }

  private move(e: PointerEvent): void {
    if (e.buttons === 0) {
      // The release happened where the page could not see it, e.g. after switching windows.
      this.cancel();
      return;
    }
    if (this.scrubbing === e.pointerId) {
      this.host.onScrub(this.view.secAt(e.clientX));
      return;
    }
    if (Math.hypot(e.clientX - this.holdAt.x, e.clientY - this.holdAt.y) > SWIPE_PX) this.hold = 0;
    const active = this.active;
    if (!active || e.pointerId !== active.pointerId) return;
    active.clientX = e.clientX;
    active.clientY = e.clientY;
    if (active.live) this.requestFrame();
    else if (Math.hypot(e.clientX - active.downX, e.clientY - active.downY) >= CLICK_PX) this.lift(active);
  }

  private release(e: PointerEvent): void {
    this.hold = 0;
    if (this.scrubbing === e.pointerId) this.scrubbing = null;
    const active = this.active;
    if (!active || e.pointerId !== active.pointerId) return;
    active.clientX = e.clientX;
    active.clientY = e.clientY;
    const preview = active.live ? this.preview(active) : null;
    this.end();
    if (preview) this.host.onArrange(preview.landed, active.incoming);
    else if (active.live) this.render();
  }

  private cancel(): void {
    this.scrubbing = null;
    if (!this.active) return;
    const { live } = this.active;
    this.end();
    if (live) this.render();
  }

  /** Leave drag mode. */
  private end(): void {
    this.active = null;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    document.body.classList.remove("tl-trimming", "tl-carrying");
    this.view.clearDrag();
    this.view.announce(null);
  }

  /** Where the drag stands now, or null while a library card is not over the timeline. */
  private preview(active: ActiveDrag): DragPreview | null {
    if (active.incoming) {
      const deck = this.view.scroller.parentElement!.getBoundingClientRect();
      const { clientX: x, clientY: y } = active;
      if (x < deck.left || x > deck.right || y < deck.top || y > deck.bottom) return null;
    }
    const names = new Map(this.faces().map((f) => [f.id, f.title]));
    const { bpm, beatOffsetSec } = this.host.project();
    return previewDrag(active.lanes, active.drag, this.view.secAt(active.clientX), {
      pxPerSec: this.view.pxPerSec,
      magnet: this.magnet,
      grid: { bpm, beatOffsetSec },
      playheadSec: this.host.isPlaying() ? null : this.host.playheadSec(),
      nameOf: (id) => names.get(id) ?? "",
    });
  }

  private requestFrame(): void {
    if (this.frame !== 0) return;
    this.lastFrameMs = performance.now();
    this.frame = requestAnimationFrame((now) => this.drawFrame(now));
  }

  /** At most one update per screen refresh, however often the pointer reports. */
  private drawFrame(now: number): void {
    this.frame = 0;
    const active = this.active;
    if (!active?.live) return;
    const preview = this.preview(active);
    if (preview) {
      this.view.showDrag(active.drag, preview, active.clientX);
      this.view.moveGhost(null);
      if (this.scrollAtEdge(active, (now - this.lastFrameMs) / 1000)) this.requestFrame();
    } else {
      this.view.clearDrag();
      this.view.place(active.lanes);
      this.view.moveGhost({ x: active.clientX, y: active.clientY });
    }
  }

  /** Scroll while the pointer rests near an end of the visible timeline; true while there is more to scroll. */
  private scrollAtEdge(active: ActiveDrag, dt: number): boolean {
    const { scroller } = this.view;
    const view = scroller.getBoundingClientRect();
    const depth =
      Math.max(0, active.clientX - (view.right - SCROLL_ZONE_PX)) -
      Math.max(0, view.left + SCROLL_ZONE_PX - active.clientX);
    // Grabbing a block that already sits in the zone must not scroll until it is dragged outwards.
    const outwards = active.incoming !== null || depth * (active.clientX - active.downX) > 0;
    if (depth === 0 || !outwards) return false;
    const speed = Math.max(-1, Math.min(1, depth / SCROLL_ZONE_PX)) * SCROLL_PX_PER_SEC;
    const from = scroller.scrollLeft;
    scroller.scrollLeft = from + speed * Math.min(0.05, Math.max(0.008, dt));
    return scroller.scrollLeft !== from;
  }

  private wheel(e: WheelEvent): void {
    const px = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      this.zoomBy(1.25 ** ((-e.deltaY * px) / 100), e.clientX);
    } else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      e.preventDefault();
      this.view.scroller.scrollLeft += e.deltaY * px;
    }
  }
}
