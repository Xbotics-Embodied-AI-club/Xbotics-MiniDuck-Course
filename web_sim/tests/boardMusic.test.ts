import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  adpcmWavBytes,
  BOARD_RATE,
  encodeAdpcmWav,
  MUSIC_MAX_BYTES,
  MUSIC_MAX_SAMPLES,
} from "../src/dance/adpcmWav";
import { planMusic, toBoardPcm, toBoardRate } from "../src/dance/boardMusic";

const FIRMWARE = path.resolve(__dirname, "../../firmware");
const read = (file: string) => new Uint8Array(fs.readFileSync(path.join(FIRMWARE, file)));

/** Samples of a 16-bit PCM file written by the desktop tool: a 44-byte header, then data. */
function pcmOf(wav: Uint8Array): Int16Array {
  return new Int16Array(wav.slice(44).buffer);
}

/**
 * One second of something like music, built from integers only: a triangle bass and lead, a noise burst that dies away
 * every quarter second, and a stretch at full scale. The odd length leaves the last block short.
 */
function testTune(samples = 16323): Int16Array {
  const triangle = (i: number, period: number, amp: number) =>
    Math.abs(Math.floor(((i % period) * 4 * amp) / period) - 2 * amp) - amp;
  let seed = 1;
  const pcm = new Int16Array(samples);
  for (let i = 0; i < samples; i++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const age = i % 4000;
    const noise = age < 800 ? Math.trunc((((seed >>> 16) % 16001) - 8000) * (1 - age / 800)) : 0;
    const loud = i >= 9000 && i < 9400 ? (i % 80 < 40 ? 32767 : -32768) : 0;
    pcm[i] = loud || triangle(i, 145, 9000) + triangle(i, 36, 6000) + noise;
  }
  return pcm;
}

/** Straightforward decoder for the files of `encodeAdpcmWav`, written from the format description. */
function decode(wav: Uint8Array): Int16Array {
  const dv = new DataView(wav.buffer, wav.byteOffset);
  const steps =
    "7 8 9 10 11 12 13 14 16 17 19 21 23 25 28 31 34 37 41 45 50 55 60 66 73 80 88 97 107 118 130 143 157 173 190 209 230 253 279 307 337 371 408 449 494 544 598 658 724 796 876 963 1060 1166 1282 1411 1552 1707 1878 2066 2272 2499 2749 3024 3327 3660 4026 4428 4871 5358 5894 6484 7132 7845 8630 9493 10442 11487 12635 13899 15289 16818 18500 20350 22385 24623 27086 29794 32767"
      .split(" ")
      .map(Number);
  const total = dv.getUint32(48, true);
  const out: number[] = [];
  for (let at = 60; out.length < total; at += 256) {
    let value = dv.getInt16(at, true);
    let index = wav[at + 2];
    out.push(value);
    for (let k = 0; k < 504 && out.length < total; k++) {
      const code = (wav[at + 4 + (k >> 1)] >> (k % 2 === 0 ? 0 : 4)) & 15;
      const step = steps[index];
      const change = (step >> 3) + (code & 4 ? step : 0) + (code & 2 ? step >> 1 : 0) + (code & 1 ? step >> 2 : 0);
      value = Math.max(-32768, Math.min(32767, code & 8 ? value - change : value + change));
      index = Math.max(0, Math.min(88, index + [-1, -1, -1, -1, 2, 4, 6, 8][code & 7]));
      out.push(value);
    }
  }
  return Int16Array.from(out);
}

/** The encoder inside the robot's own upload page, taken out of the firmware header as it is served. */
function pageEncoder(): { bytes(n: number): number; samples(size: number): number; encode(pcm: Int16Array): Uint8Array; MAX_SAMPLES: number } {
  const page = fs.readFileSync(path.join(FIRMWARE, "lib/comm/src/web/pages/page_files.h"), "utf8");
  const source = /var ADPCM=\(function\(\)\{[\s\S]*?\n\}\)\(\);/.exec(page);
  if (!source) throw new Error("no ADPCM block in page_files.h");
  return new Function(`"use strict";${source[0]}return ADPCM;`)();
}

describe("music file for the board", () => {
  it("writes the same bytes as the desktop tool", () => {
    const greet = pcmOf(read("test/test_wav/greet_0.wav"));
    expect(encodeAdpcmWav(greet)).toEqual(read("test/test_wav/greet_0_adpcm.wav"));
  });

  it("writes the same bytes as the robot's own upload page", () => {
    const page = pageEncoder();
    for (const n of [0, 1, 2, 3, 504, 505, 506, 507, 1010, 16323]) {
      const tune = testTune(n);
      expect(page.encode(tune), `${n} samples`).toEqual(encodeAdpcmWav(tune));
      expect(page.bytes(n)).toBe(adpcmWavBytes(n));
      // The page tells how long a song on the board is from its size alone; padding may add up to 3 samples.
      if (n > 0) expect([0, 1, 2, 3], `${n} samples`).toContain(page.samples(adpcmWavBytes(n)) - n);
    }
    expect(page.MAX_SAMPLES).toBe(MUSIC_MAX_SAMPLES);
  });

  // The firmware's own decoder reads the same two files in firmware/test/test_wav: it must arrive at the same samples.
  it("is decoded by the firmware as written (fixture)", () => {
    const wav = encodeAdpcmWav(testTune());
    const pcm = new Uint8Array(decode(wav).buffer);
    if (process.env.UPDATE_BOARD_MUSIC) {
      fs.writeFileSync(path.join(FIRMWARE, "test/test_wav/browser_music.wav"), wav);
      fs.writeFileSync(path.join(FIRMWARE, "test/test_wav/browser_music_decoded.pcm"), pcm);
    }
    expect(wav, "encoder changed: rerun with UPDATE_BOARD_MUSIC=1").toEqual(read("test/test_wav/browser_music.wav"));
    expect(pcm).toEqual(read("test/test_wav/browser_music_decoded.pcm"));
  });

  it("stays within the board's size limit", () => {
    expect(adpcmWavBytes(MUSIC_MAX_SAMPLES)).toBeLessThanOrEqual(MUSIC_MAX_BYTES);
    expect(MUSIC_MAX_SAMPLES / BOARD_RATE).toBeGreaterThan(64);
    expect(adpcmWavBytes(16 * BOARD_RATE) / 1024).toBeCloseTo(126.8, 1);
  });
});

describe("bringing a song down to 16 kHz", () => {
  const tone = (hz: number, rate: number, sec = 0.5) =>
    Float32Array.from({ length: rate * sec }, (_, i) => 0.5 * Math.sin((2 * Math.PI * hz * i) / rate));
  const middle = (x: Float32Array) => x.subarray(1000, x.length - 1000);
  const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

  it.each([44100, 48000, 22050])("keeps an audible tone in place from %i Hz", (rate) => {
    const out = toBoardRate(tone(1000, rate), rate);
    expect(out.length).toBe(BOARD_RATE / 2);
    const want = tone(1000, BOARD_RATE);
    const error = middle(out.map((v, i) => v - want[i]));
    expect(rms(error) / rms(middle(want))).toBeLessThan(0.01);
  });

  it("drops what 16 kHz cannot carry instead of folding it back", () => {
    for (const hz of [9000, 12000, 15500]) {
      expect(20 * Math.log10(rms(middle(toBoardRate(tone(hz, 48000), 48000))) / 0.354), `${hz} Hz`).toBeLessThan(-50);
    }
  });

  it("levels the loudness and fades out only a song that is cut", () => {
    const quiet = Float32Array.from({ length: 16000 }, () => 0.3);
    expect(toBoardPcm(quiet, false)[8000]).toBe(Math.round(0.9 * 32767));
    expect(toBoardPcm(quiet, false)[15999]).toBe(Math.round(0.9 * 32767));
    const cut = toBoardPcm(quiet, true);
    expect(cut[15999]).toBe(0);
    expect(cut[16000 - 0.4 * 16000 - 1]).toBe(Math.round(0.9 * 32767));
    const whisper = toBoardPcm(new Float32Array(100).fill(0.01), false);
    expect(whisper[50]).toBe(Math.round(0.04 * 32767)); // at most four times louder
    expect(Array.from(toBoardPcm(new Float32Array(10), false))).toEqual(new Array(10).fill(0));
  });
});

describe("how much music a dance gets", () => {
  it("ends with the dance or with the song, whichever comes first", () => {
    expect(planMusic(16, 205)).toEqual({ samples: 16 * BOARD_RATE, cutOff: true, silentSec: 0 });
    expect(planMusic(16, 10)).toEqual({ samples: 10 * BOARD_RATE, cutOff: false, silentSec: 0 });
    expect(planMusic(16, 16)).toEqual({ samples: 16 * BOARD_RATE, cutOff: false, silentSec: 0 });
    expect(planMusic(16, 0).samples).toBe(0);
  });

  it("says how long a very long dance goes on without music", () => {
    const plan = planMusic(100, 205);
    expect(plan.samples).toBe(MUSIC_MAX_SAMPLES);
    expect(plan.cutOff).toBe(true);
    expect(plan.silentSec).toBeCloseTo(100 - MUSIC_MAX_SAMPLES / BOARD_RATE, 6);
  });
});
