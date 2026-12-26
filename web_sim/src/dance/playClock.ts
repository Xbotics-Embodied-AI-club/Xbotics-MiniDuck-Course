/**
 * The one clock of the studio while it plays. It follows the song for as long as the song sounds and the wall clock before
 * and after, so that the stage, the duck calls and the physics try-out cannot drift away from the music.
 */
export class PlayClock {
  private sec = 0;
  private wallMs = 0;

  start(sec: number, nowMs: number): void {
    this.sec = sec;
    this.wallMs = nowMs;
  }

  /**
   * The moment being played.
   * @param songSec where the song is, or null while it is not sounding
   * @param waking the sound card has been asked to play and is not running yet: time waits for it
   */
  tick(nowMs: number, songSec: number | null, waking = false): number {
    if (songSec !== null) this.sec = songSec;
    else if (!waking) this.sec += Math.max(0, nowMs - this.wallMs) / 1000;
    this.wallMs = nowMs;
    return this.sec;
  }
}

/** Taps further apart than this start a new count. */
const TAP_PAUSE_MS = 2200;
/** Fewer taps than this say little about a tempo. */
export const TAPS_NEEDED = 4;
const TAPS_KEPT = 8;

/** Tempo from tapping along. */
export class TapTempo {
  private taps: number[] = [];

  /** Register a tap; returns how many of the current count have been heard. */
  tap(atMs: number): number {
    const last = this.taps.at(-1);
    if (last !== undefined && atMs - last > TAP_PAUSE_MS) this.taps = [];
    this.taps = [...this.taps, atMs].slice(-TAPS_KEPT);
    return this.taps.length;
  }

  get bpm(): number {
    const beatMs = (this.taps.at(-1)! - this.taps[0]) / (this.taps.length - 1);
    return Math.max(60, Math.min(200, Math.round(60000 / beatMs)));
  }
}
