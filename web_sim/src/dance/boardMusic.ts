/**
 * Turns what the studio plays into the music file of a dance: the song (or the built-in groove) and the duck calls on
 * the timeline, cut to the length of the dance. The motion file itself carries no sound, so a call that is not in here
 * would be silent on the robot.
 */
import { BOARD_RATE, encodeAdpcmWav, MUSIC_MAX_SAMPLES } from "./adpcmWav";

/** Loudest sample of an exported file: just below full scale, so that the 4-bit steps do not clip. */
const PEAK = 0.9;
/** Quiet recordings are raised at most this much; beyond it mostly their noise would get louder. */
const MAX_GAIN = 4;
/** A song that goes on after the dance fades out over this long instead of breaking off. */
const FADE_OUT_SEC = 0.4;
const SINC_ZEROS = 16;

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** Resample to the board's 16 kHz with a windowed sinc; content above 7.4 kHz is filtered out instead of folding back. */
export function toBoardRate(input: Float32Array, rate: number): Float32Array {
  if (rate === BOARD_RATE) return input;
  const phases = BOARD_RATE / gcd(rate, BOARD_RATE);
  const step = (rate * phases) / BOARD_RATE; // input position moves on by step / phases per output sample
  const stretch = Math.max(1, rate / BOARD_RATE); // the filter spans this many input samples per zero crossing
  const reach = Math.ceil(SINC_ZEROS * stretch);
  const taps = 2 * reach + 1;
  const table = new Float32Array(phases * taps);
  for (let p = 0; p < phases; p++) {
    let sum = 0;
    for (let k = 0; k < taps; k++) {
      const x = (k - reach - p / phases) / stretch;
      const angle = Math.PI * x * 0.92;
      const window = Math.abs(x) < SINC_ZEROS ? 0.5 + 0.5 * Math.cos((Math.PI * x) / SINC_ZEROS) : 0;
      sum += table[p * taps + k] = (angle === 0 ? 1 : Math.sin(angle) / angle) * window;
    }
    for (let k = 0; k < taps; k++) table[p * taps + k] /= sum;
  }
  const out = new Float32Array(Math.floor((input.length * BOARD_RATE) / rate));
  for (let n = 0; n < out.length; n++) {
    const first = Math.floor((n * step) / phases) - reach;
    const row = ((n * step) % phases) * taps;
    let acc = 0;
    for (let k = Math.max(0, -first), end = Math.min(taps, input.length - first); k < end; k++) {
      acc += input[first + k] * table[row + k];
    }
    out[n] = acc;
  }
  return out;
}

/** Bring 16 kHz audio to a good level for the small speaker, fade its end if asked to, and round to 16 bits. */
export function toBoardPcm(audio: Float32Array, fadeOut: boolean): Int16Array {
  let peak = 0;
  for (const v of audio) peak = Math.max(peak, Math.abs(v));
  const gain = peak > 0 ? Math.min(MAX_GAIN, PEAK / peak) : 1;
  const fade = fadeOut ? Math.min(audio.length, Math.round(FADE_OUT_SEC * BOARD_RATE)) : 0;
  const pcm = new Int16Array(audio.length);
  for (let i = 0; i < audio.length; i++) {
    const left = audio.length - 1 - i;
    pcm[i] = Math.round(audio[i] * gain * (left < fade ? left / fade : 1) * 32767);
  }
  return pcm;
}

export interface MusicPlan {
  /** Length of the file in 16 kHz samples; 0 if there is nothing to hear. */
  samples: number;
  /** The song or a call is still sounding where the file ends. */
  cutOff: boolean;
  /** The dance goes on for this long after the music has reached the largest file the board takes. */
  silentSec: number;
}

/** How much sound a dance of `danceSec` gets when the last thing on its timeline is heard until `soundEndSec`. */
export function planMusic(danceSec: number, soundEndSec: number): MusicPlan {
  const wanted = Math.round(Math.min(danceSec, soundEndSec) * BOARD_RATE);
  const samples = Math.max(0, Math.min(wanted, MUSIC_MAX_SAMPLES));
  return {
    samples,
    cutOff: samples > 0 && samples < Math.round(soundEndSec * BOARD_RATE),
    silentSec: samples < wanted ? danceSec - samples / BOARD_RATE : 0,
  };
}

/** Mix `song` and whatever `addCalls` schedules, exactly as the studio plays them, into a board-ready WAV file. */
export async function renderBoardMusic(
  plan: MusicPlan,
  song: AudioBuffer | null,
  songGain: number,
  addCalls: (ctx: BaseAudioContext) => void,
): Promise<Uint8Array> {
  const rate = song?.sampleRate ?? 48000;
  const ctx = new OfflineAudioContext(1, Math.ceil((plan.samples * rate) / BOARD_RATE), rate);
  if (song) {
    const src = ctx.createBufferSource();
    const gain = ctx.createGain();
    src.buffer = song;
    gain.gain.value = songGain;
    src.connect(gain).connect(ctx.destination);
    src.start(0);
  }
  addCalls(ctx);
  const mix = (await ctx.startRendering()).getChannelData(0);
  return encodeAdpcmWav(toBoardPcm(toBoardRate(mix, rate).subarray(0, plan.samples), plan.cutOff));
}
