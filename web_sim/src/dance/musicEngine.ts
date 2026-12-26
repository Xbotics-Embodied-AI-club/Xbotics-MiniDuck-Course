/**
 * Pure client-side Web Audio music engine for MiniDuck Dance Studio.
 *
 * - Plays the built-in groove (`groove.ts`) when the dance has no song of its own.
 * - Decodes any user-dropped MP3/WAV/OGG/M4A entirely in the browser.
 * - Extracts waveform peaks, 50 Hz lip-sync amplitude envelope, and estimates BPM.
 */
import { grooveBars, synthesizeGroove } from "./groove";
import { DANCE_FPS } from "./types";

export interface LoadedMusicInfo {
  name: string;
  durationSec: number;
  estimatedBpm: number;
  isDemo: boolean;
  /** Downsampled peak amplitudes in [0, 1] at 20 samples/sec for timeline rendering. */
  waveformPeaks: Float32Array;
  peaksPerSec: number;
  /** Smoothed 50 Hz vocal/beat envelope in [0, 1] for auto beak lip-sync. */
  lipSyncEnvelope: Float32Array;
}

const PEAKS_PER_SEC = 20;

function analyzeAudioBuffer(buffer: AudioBuffer, name: string, isDemo: boolean, forcedBpm?: number): LoadedMusicInfo {
  const sr = buffer.sampleRate;
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const len = buffer.length;
  const durationSec = buffer.duration;

  // 1. Waveform peaks for timeline UI
  const numPeaks = Math.max(1, Math.ceil(durationSec * PEAKS_PER_SEC));
  const peaks = new Float32Array(numPeaks);
  const samplesPerPeak = Math.max(1, Math.floor(sr / PEAKS_PER_SEC));
  for (let p = 0; p < numPeaks; p++) {
    const s0 = p * samplesPerPeak;
    const s1 = Math.min(len, s0 + samplesPerPeak);
    let maxAbs = 0;
    for (let i = s0; i < s1; i += 4) {
      const v = Math.abs(0.5 * (ch0[i] + ch1[i]));
      if (v > maxAbs) maxAbs = v;
    }
    peaks[p] = maxAbs;
  }

  // 2. 50 Hz RMS envelope for auto beak lip-sync
  const numFrames = Math.max(1, Math.ceil(durationSec * DANCE_FPS));
  const rawEnv = new Float32Array(numFrames);
  const samplesPerFrame = Math.max(1, Math.floor(sr / DANCE_FPS));
  let maxRms = 1e-4;
  for (let f = 0; f < numFrames; f++) {
    const s0 = f * samplesPerFrame;
    const s1 = Math.min(len, s0 + samplesPerFrame);
    let sumSq = 0;
    let cnt = 0;
    for (let i = s0; i < s1; i += 2) {
      const v = 0.5 * (ch0[i] + ch1[i]);
      sumSq += v * v;
      cnt++;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, cnt));
    rawEnv[f] = rms;
    if (rms > maxRms) maxRms = rms;
  }

  const lipSync = new Float32Array(numFrames);
  let smooth = 0;
  for (let f = 0; f < numFrames; f++) {
    // Emphasize rhythmic accents above baseline noise floor
    const norm = Math.max(0, rawEnv[f] / maxRms - 0.22) / 0.78;
    const accented = Math.pow(Math.min(1, norm), 1.35);
    smooth = smooth * 0.45 + accented * 0.55;
    lipSync[f] = smooth;
  }

  // 3. Lightweight BPM estimator using 50 Hz positive onset-flux autocorrelation (75..165 BPM)
  let estimatedBpm = forcedBpm ?? 120;
  if (!forcedBpm && numFrames > DANCE_FPS * 4) {
    const flux = new Float32Array(numFrames);
    for (let f = 1; f < numFrames; f++) {
      flux[f] = Math.max(0, rawEnv[f] - rawEnv[f - 1]);
    }
    const minLag = Math.round((60 / 165) * DANCE_FPS); // ~18 frames
    const maxLag = Math.round((60 / 75) * DANCE_FPS);  // ~40 frames
    let bestLag = Math.round((60 / 120) * DANCE_FPS);
    let bestScore = -1;
    const scanN = Math.min(numFrames, DANCE_FPS * 40);
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      for (let i = 0; i < scanN - lag; i++) {
        sum += flux[i] * flux[i + lag];
      }
      // Subtle preference near 100..135 BPM dance sweet spot
      const candBpm = (60 * DANCE_FPS) / lag;
      const prior = 1.0 - 0.12 * Math.abs(candBpm - 118) / 50;
      const score = sum * prior;
      if (score > bestScore) {
        bestScore = score;
        bestLag = lag;
      }
    }
    estimatedBpm = Math.round((60 * DANCE_FPS) / bestLag);
  }

  return {
    name,
    durationSec,
    estimatedBpm,
    isDemo,
    waveformPeaks: peaks,
    peaksPerSec: PEAKS_PER_SEC,
    lipSyncEnvelope: lipSync,
  };
}

/** Level of the song next to the duck calls, in the studio and in the exported music file. */
export const MUSIC_GAIN = 0.72;
/** Songs kept decoded, latest first; enough for bundled presets and user songs. */
const SONGS_KEPT = 8;
/** A sound card that is not running this long after being asked to play is not waited for any longer. */
const WAKE_LIMIT_MS = 600;

interface Track {
  buffer: AudioBuffer;
  info: LoadedMusicInfo;
}

export class DanceMusicEngine {
  private ctx: AudioContext | null = null;
  /** Songs opened in this session, so that undo gets back to one without its file. */
  private songs: Track[] = [];
  private groove: (Track & { bars: number }) | null = null;
  private track: Track | null = null;
  private source: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private muted = false;
  private playing = false;
  private playStartCtxTime = 0;
  private playStartOffsetSec = 0;
  private playStartWallMs = 0;

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.muted ? 0 : MUSIC_GAIN;
      this.gainNode.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  async unlock(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      await ctx.resume().catch(() => {});
    }
  }

  /** Make the built-in groove at this tempo the music, as long as a dance of `danceSec` needs it. */
  useGroove(bpm: number, danceSec: number): LoadedMusicInfo {
    const bars = grooveBars(bpm, danceSec);
    if (this.groove?.info.estimatedBpm !== bpm || this.groove.bars !== bars) {
      const sampleRate = this.ctx?.sampleRate ?? 44100;
      const channels = synthesizeGroove(sampleRate, bpm, bars);
      const buffer = new AudioBuffer({ length: channels[0].length, numberOfChannels: channels.length, sampleRate });
      channels.forEach((samples, c) => buffer.copyToChannel(samples, c));
      this.groove = { buffer, bars, info: analyzeAudioBuffer(buffer, `内置电子节拍 (${bpm} BPM)`, true, bpm) };
    }
    return this.use(this.groove);
  }

  /** Make a song opened earlier in this session the music; null if it is not at hand. */
  useSong(name: string): LoadedMusicInfo | null {
    const song = this.songs.find((s) => s.info.name === name);
    if (!song) return null;
    this.songs = [song, ...this.songs.filter((s) => s !== song)];
    return this.use(song);
  }

  /** Decode raw audio bytes and keep them for `useSong`; the music stays what it is until then. */
  async openSongBytes(name: string, bytes: ArrayBuffer, forcedBpm?: number): Promise<LoadedMusicInfo> {
    const buffer = await this.ensureContext().decodeAudioData(bytes.slice(0));
    const song = { buffer, info: analyzeAudioBuffer(buffer, name, false, forcedBpm) };
    this.songs = [song, ...this.songs.filter((s) => s.info.name !== name)].slice(0, SONGS_KEPT);
    return song.info;
  }

  /** Decode an audio file and keep it for `useSong`; the music stays what it is until then. */
  async openSong(file: File): Promise<LoadedMusicInfo> {
    return this.openSongBytes(file.name, await file.arrayBuffer());
  }

  private use(track: Track): LoadedMusicInfo {
    if (this.track !== track) this.stop();
    this.track = track;
    return track.info;
  }

  /** The decoded music that plays along with the dance from its first beat. */
  get song(): AudioBuffer | null {
    return this.track?.buffer ?? null;
  }

  setMuted(m: boolean): void {
    this.muted = m;
    if (this.gainNode) {
      this.gainNode.gain.value = m ? 0 : MUSIC_GAIN;
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  start(offsetSec: number): void {
    this.stop();
    const buffer = this.song;
    if (!buffer) return;
    const ctx = this.ensureContext();
    if (ctx.state === "suspended") {
      void ctx.resume();
    }
    if (offsetSec >= buffer.duration - 0.02) return;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.gainNode!);
    const safeOffset = Math.max(0, offsetSec);
    src.start(0, safeOffset);
    this.source = src;
    this.playing = true;
    this.playStartCtxTime = ctx.currentTime;
    this.playStartOffsetSec = safeOffset;
    this.playStartWallMs = performance.now();
    src.onended = () => {
      if (this.source === src) {
        this.source = null;
        this.playing = false;
      }
    };
  }

  stop(): void {
    if (this.source) {
      try {
        this.source.onended = null;
        this.source.stop();
        this.source.disconnect();
      } catch {
        // Ignore already-stopped source
      }
      this.source = null;
    }
    this.playing = false;
  }

  /** Where the music is, by the clock of the sound card; null while it is not sounding. */
  songSec(): number | null {
    if (!this.playing || !this.ctx || this.ctx.state !== "running") return null;
    return this.playStartOffsetSec + (this.ctx.currentTime - this.playStartCtxTime);
  }

  /** The music has been started and the sound card is not running yet. */
  get waking(): boolean {
    return this.playing && this.ctx?.state !== "running" && performance.now() - this.playStartWallMs < WAKE_LIMIT_MS;
  }
}
