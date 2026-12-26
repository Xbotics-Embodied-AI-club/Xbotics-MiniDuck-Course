import type { SoundTag } from "../sim/types";

interface AudioManifest {
  tags: Record<string, string[]>;
}

/** Recordings played one after the other for a call. */
const partsOf = (tag: SoundTag): string[] => (tag === "wheee" ? ["wheee_start", "wheee_loop", "wheee_end"] : [tag]);

/**
 * Web Audio player for the 27 factory duck calls of firmware/assets/audio/, decoded to PCM by scripts/prepare_assets.py.
 * Mirrors firmware SoundBank random variant playback + wheee start/loop/end sequence.
 */
export class DuckAudioPlayer {
  private ctx: AudioContext | null = null;
  private buffers = new Map<string, AudioBuffer[]>();
  private muted = false;
  private lastPlayedMs = 0;
  private loading: Promise<void> | null = null;
  /** Everything heard live goes through here; pulling it out silences all calls at once. */
  private bus: GainNode | null = null;

  /** Fetches and decodes the recordings once: later calls wait for the same download, what failed is tried again. */
  preload(): Promise<void> {
    return (this.loading ??= this.fetchAll().catch((err) => {
      this.loading = null;
      throw err;
    }));
  }

  private async fetchAll(): Promise<void> {
    const base = new URL("./", window.location.href);
    const get = async (path: string) => {
      const r = await fetch(new URL(`miniduck/${path}`, base).href);
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r;
    };
    const manifest = (await (await get("audio/manifest.json")).json()) as AudioManifest;
    const decoder = new OfflineAudioContext(1, 1, 48000); // needs no permission to make sound, unlike a live one
    const outcomes = await Promise.allSettled(
      Object.entries(manifest.tags).map(async ([tag, paths]) => {
        if (this.buffers.has(tag)) return;
        const decode = async (path: string) => decoder.decodeAudioData(await (await get(path)).arrayBuffer());
        this.buffers.set(tag, await Promise.all(paths.map(decode)));
      }),
    );
    const failed = outcomes.find((o) => o.status === "rejected");
    if (failed) throw failed.reason;
  }

  /** Must be called inside a user gesture (click / keydown) to unlock browser Web Audio. Resolves once calls can sound. */
  async unlock(): Promise<void> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === "suspended") {
      await this.ctx.resume().catch(() => {});
    }
    await this.preload().catch(() => {}); // what did arrive can be heard, `has` tells the rest
  }

  /** The sound card is running for the calls. */
  get awake(): boolean {
    return this.ctx?.state === "running";
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (m) this.silence();
  }

  isMuted(): boolean {
    return this.muted;
  }

  play(tag: SoundTag, force = false): void {
    if (this.muted || !this.ctx || this.ctx.state !== "running") return;
    const now = performance.now();
    if (!force && now - this.lastPlayedMs < 180) return;
    this.lastPlayedMs = now;

    if (!this.bus) {
      this.bus = this.ctx.createGain();
      this.bus.connect(this.ctx.destination);
    }
    this.schedule(this.ctx, tag, this.ctx.currentTime, this.bus);
  }

  /** Cut off every call that is sounding; a "wheee" goes on for seven seconds otherwise. */
  silence(): void {
    this.bus?.disconnect();
    this.bus = null;
  }

  /** Put one call on the clock of `ctx`, live or offline. Needs `preload()` to be done. */
  schedule(ctx: BaseAudioContext, tag: SoundTag, when: number, out: AudioNode = ctx.destination): void {
    let t = when;
    for (const part of partsOf(tag)) t += this.scheduleOne(ctx, part, t, out) * 0.92;
  }

  /** Calls have been let out since the last silence. */
  get calling(): boolean {
    return this.bus !== null;
  }

  /** The recordings of this call are here and can be heard. */
  has(tag: SoundTag): boolean {
    return partsOf(tag).every((part) => this.buffers.has(part));
  }

  /** Longest a call can last, whichever recording of it gets picked. */
  longestSec(tag: SoundTag): number {
    return partsOf(tag).reduce((sec, part) => sec + Math.max(0, ...(this.buffers.get(part) ?? []).map((b) => b.duration)), 0);
  }

  private scheduleOne(ctx: BaseAudioContext, key: string, when: number, out: AudioNode): number {
    const list = this.buffers.get(key);
    if (!list || list.length === 0) return 0;
    const buf = list[Math.floor(Math.random() * list.length)];
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    gain.gain.value = 0.85;
    src.connect(gain);
    gain.connect(out);
    src.start(when);
    return buf.duration;
  }
}
