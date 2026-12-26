import { describe, expect, it } from "vitest";
import { PlayClock, TapTempo } from "../src/dance/playClock";

describe("the clock everything plays by", () => {
  it("goes by the wall until there is music, then by the music, and goes on when the song is over", () => {
    const clock = new PlayClock();
    clock.start(3, 1000);
    expect(clock.tick(1100, null)).toBeCloseTo(3.1, 9);
    expect(clock.tick(1200, 3.15)).toBe(3.15); // the sound card says so
    expect(clock.tick(5000, 3.25)).toBe(3.25); // a hiccup of the page does not count
    expect(clock.tick(5050, null)).toBeCloseTo(3.3, 9); // song over: on from where it ended
  });

  it("stands still while the sound card wakes up instead of running ahead and jumping back", () => {
    const clock = new PlayClock();
    clock.start(0, 0);
    expect(clock.tick(150, null, true)).toBe(0);
    expect(clock.tick(300, null, true)).toBe(0);
    expect(clock.tick(320, 0.02)).toBe(0.02);
  });

  it("starts at once without a sound card that would wake up", () => {
    const clock = new PlayClock();
    clock.start(2, 0);
    clock.tick(600, null, true);
    expect(clock.tick(700, null, false)).toBeCloseTo(2.1, 9);
  });
});

describe("tapping the tempo", () => {
  const tapAlong = (taps: TapTempo, times: number[]) => times.map((t) => taps.tap(t));

  it("averages over the whole count, so that single late taps matter little", () => {
    const taps = new TapTempo();
    expect(tapAlong(taps, [0, 500, 1030, 1490, 2000])).toEqual([1, 2, 3, 4, 5]);
    expect(taps.bpm).toBe(120);
  });

  it("starts a new count after a pause and keeps within what the studio takes", () => {
    const taps = new TapTempo();
    tapAlong(taps, [0, 500, 1000]);
    expect(tapAlong(taps, [9000, 9600, 10200, 10800])).toEqual([1, 2, 3, 4]);
    expect(taps.bpm).toBe(100);
    tapAlong(taps, [20000, 20100, 20200, 20300]);
    expect(taps.bpm).toBe(200);
  });
});
