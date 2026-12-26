/**
 * The studio's built-in music: a catchy electronic groove computed on the spot, so that the page works without any audio
 * file. Four bars to get going, then eight that come round again, in time, for as long as the dance lasts.
 */
import { MDM_MAX_FRAMES } from "./mdmWriter";
import { DANCE_FPS } from "./types";

const FIRST_BARS = 12;
const REPEATED_BARS = 8;
/** The groove dies away over its last moments; the dance is over before that. */
const FADE_SEC = 0.8;
/** The robot takes no longer dance than this, and a minute of groove is 21 MB. */
const LONGEST_SEC = MDM_MAX_FRAMES / DANCE_FPS;

const barSec = (bpm: number): number => 240 / bpm;

/** Number of bars that accompany a dance of `danceSec` from beginning to end, as long as the robot can dance it. */
export function grooveBars(bpm: number, danceSec: number): number {
  const wanted = (Math.min(danceSec, LONGEST_SEC) + FADE_SEC) / barSec(bpm);
  return FIRST_BARS + REPEATED_BARS * Math.max(0, Math.ceil((wanted - FIRST_BARS) / REPEATED_BARS));
}

/** Left and right channel of the groove at `bpm`, `bars` long (see `grooveBars`). */
export function synthesizeGroove(sampleRate: number, bpm: number, bars: number): Float32Array<ArrayBuffer>[] {
  const barSamples = barSec(bpm) * sampleRate;
  const numSamples = Math.floor(bars * barSamples);
  const fresh = Math.min(numSamples, Math.round(FIRST_BARS * barSamples));
  const left = new Float32Array(numSamples);
  const right = new Float32Array(numSamples);

  const beatSec = 60 / bpm;
  const sixteenth = beatSec / 4;
  // Pentatonic playful bass & lead melody notes (Hz)
  const bassNotes = [130.81, 130.81, 164.81, 196.0, 146.83, 146.83, 196.0, 174.61];
  const leadNotes = [
    523.25, 0, 659.25, 783.99, 659.25, 0, 587.33, 523.25,
    587.33, 0, 783.99, 880.0, 783.99, 659.25, 587.33, 0,
  ];

  // Deterministic simple PRNG for crisp hi-hat/clap noise
  let rng = 0x12345678;
  const nextNoise = () => {
    rng = (1664525 * rng + 1013904223) >>> 0;
    return (rng / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < fresh; i++) {
    const t = i / sampleRate;
    const beatPos = t / beatSec;
    const beatIdx = Math.floor(beatPos);
    const beatPhase = beatPos - beatIdx;
    const stepPos = t / sixteenth;
    const stepIdx = Math.floor(stepPos);
    const stepPhase = stepPos - stepIdx;
    const barIdx = Math.floor(beatIdx / 4);
    const isDrop = barIdx >= 2 && barIdx % 4 !== 0;

    // 1. Punchy 4-on-the-floor kick drum
    const kickEnv = Math.exp(-beatPhase * 16);
    const kickFreq = 46 + 115 * Math.exp(-beatPhase * 34);
    const kick = Math.sin(2 * Math.PI * kickFreq * (beatPhase * beatSec)) * kickEnv * 0.58;

    // 2. Crisp off-beat hi-hat + snare clap on beats 2 & 4
    const noise = nextNoise();
    const hatEnv = Math.exp(-stepPhase * 28) * (stepIdx % 2 === 1 ? 0.14 : 0.04);
    const isClapBeat = beatIdx % 2 === 1;
    const clapEnv = isClapBeat ? Math.exp(-beatPhase * 22) * 0.28 : 0;

    // 3. Bouncy synth bassline
    const bassFreq = bassNotes[barIdx % bassNotes.length];
    const bassEnv = Math.exp(-stepPhase * 7) * (stepIdx % 2 === 0 ? 1.0 : 0.45);
    const bassWave = Math.tanh(Math.sin(2 * Math.PI * bassFreq * t) * 2.2) * 0.22 * bassEnv;

    // 4. Playful duck-pop chiptune lead melody during main sections
    let lead = 0;
    const leadFreq = leadNotes[stepIdx % leadNotes.length];
    if (leadFreq > 0 && (isDrop || barIdx >= 1)) {
      const lEnv = Math.exp(-stepPhase * 9) * (isDrop ? 0.18 : 0.11);
      const tri = 2 * Math.abs(2 * ((t * leadFreq) % 1) - 1) - 1;
      const sin = Math.sin(2 * Math.PI * leadFreq * t);
      lead = (0.55 * sin + 0.45 * tri) * lEnv;
    }

    left[i] = Math.max(-0.95, Math.min(0.95, kick + bassWave + (hatEnv + clapEnv) * noise + lead * 1.05));
    right[i] = Math.max(-0.95, Math.min(0.95, kick + bassWave + (hatEnv + clapEnv) * noise * 0.92 + lead * 0.95));
  }

  // Bass, melody and drums all repeat after eight bars from the fifth on: copy those, each round placed by its own beat.
  const from = Math.round((FIRST_BARS - REPEATED_BARS) * barSamples);
  for (let bar = FIRST_BARS; bar < bars; bar += REPEATED_BARS) {
    const at = Math.round(bar * barSamples);
    left.copyWithin(at, from, fresh);
    right.copyWithin(at, from, fresh);
  }
  const fade = Math.round(FADE_SEC * sampleRate);
  for (let i = Math.max(0, numSamples - fade); i < numSamples; i++) {
    left[i] *= (numSamples - i) / fade;
    right[i] *= (numSamples - i) / fade;
  }
  return [left, right];
}
