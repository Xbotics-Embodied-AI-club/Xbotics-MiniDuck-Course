import { describe, expect, it } from "vitest";
import { grooveBars, synthesizeGroove } from "../src/dance/groove";

const RATE = 8000; // enough to hear the beat, quick to compute

describe("built-in groove", () => {
  it.each([60, 97, 120, 165, 200])("goes on until the dance is over at %i BPM", (bpm) => {
    for (const danceSec of [4, 16, 23.5, 40, 120]) {
      const bars = grooveBars(bpm, danceSec);
      const [left, right] = synthesizeGroove(RATE, bpm, bars);
      expect(right.length).toBe(left.length);
      // The last beat of the dance is as loud as any other: the groove fades out only after the dance.
      const beat = Math.floor((danceSec * bpm) / 60 - 0.5);
      const loudest = (n: number) => {
        const at = Math.round((n * 60 * RATE) / bpm);
        return Math.max(...left.subarray(at, at + RATE / 10).map(Math.abs));
      };
      expect(loudest(beat), `beat ${beat} of ${danceSec} s`).toBeGreaterThan(0.4);
      // Not much longer than the dance either: it is part of the timeline.
      expect(left.length / RATE).toBeLessThanOrEqual(Math.max((12 * 240) / bpm, danceSec + 0.8 + (8 * 240) / bpm));
    }
  });

  it("does not grow beyond what the robot can dance", () => {
    expect(grooveBars(120, 3600)).toBe(grooveBars(120, 120));
  });

  it.each([60, 97, 165])("keeps time where it repeats at %i BPM", (bpm) => {
    const [left] = synthesizeGroove(RATE, bpm, grooveBars(bpm, 90));
    const loudest = (fromSec: number, toSec: number) =>
      Math.max(...left.subarray(Math.round(fromSec * RATE), Math.round(toSec * RATE)).map(Math.abs));
    // Every beat, repeated or not, is struck at its own moment: silence just before it, the drum right after.
    for (let beat = 1; (beat * 60) / bpm < 90; beat++) {
      const at = (beat * 60) / bpm;
      expect(loudest(at - 0.03, at - 0.002), `before beat ${beat}`).toBeLessThan(0.05);
      expect(loudest(at, at + 0.05), `beat ${beat}`).toBeGreaterThan(0.4);
    }
  });
});
