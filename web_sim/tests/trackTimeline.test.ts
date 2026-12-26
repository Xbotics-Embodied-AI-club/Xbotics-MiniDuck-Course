import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { launchFrame, TrackTimeline } from "../src/dance/trackTimeline";
import type { SkillSegment } from "../src/dance/types";

interface TwinDance {
  frames: number;
  rollAt: number;
  segments: SkillSegment[];
  body: Array<[ticks: number, pitch: number, roll: number, bodySpeed: number, legSpeed: number]>;
  ticks: number[];
  over: number;
}

const fixture = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "fixtures/dance_handover.json"), "utf8"),
) as { refRollFrames: number; dances: TwinDance[] };
const DURATION_MS: Record<string, number> = { roulade: 5000, "ball-kick": 2000, "ground-pick": 4000, zflip: 0 };

/** Reference trunk of a fixture dance: standing, except for one roll that takes `refRollFrames`. */
function reference(d: TwinDance): Float32Array {
  const q = new Float32Array(d.frames * 4);
  for (let i = 0; i < d.frames; i++) {
    const k = i - d.rollAt;
    const half = d.rollAt >= 0 && k >= 0 && k < fixture.refRollFrames ? (Math.PI * k) / fixture.refRollFrames : 0;
    q[i * 4] = Math.cos(half);
    q[i * 4 + 2] = Math.sin(half);
  }
  return q;
}

describe("dance clock and hand-over to dedicated policies", () => {
  // The fixture is written by the firmware's own control code (firmware/test/test_dance_handoff, browserTwinTrace).
  it.each(fixture.dances.map((d, i) => [i, d] as const))("decides like the firmware, tick by tick: dance %i", (_, d) => {
    const clock = new TrackTimeline(
      { frames: d.frames, rootQuat: reference(d), skillSegments: d.segments },
      (p) => DURATION_MS[p],
    );
    const seen: number[] = [];
    let end: string | null = null;
    for (const [ticks, pitch, roll, gyro, leg] of d.body) {
      const p = (pitch / 10) * (Math.PI / 180);
      const r = (roll / 10) * (Math.PI / 180);
      const body = { gx: Math.sin(p), gz: -Math.cos(p) * Math.cos(r), bodySpeed: gyro / 100, legSpeed: leg / 100 };
      for (let i = 0; i < ticks && !end; i++) {
        const change = clock.decide(body);
        if (change === "done" || change === "unsettled") {
          end = change;
          break;
        }
        clock.tick();
        seen.push(clock.frame * 2 + (clock.driver ? 1 : 0));
      }
    }
    expect(seen).toEqual(d.ticks);
    expect(end).toBe(d.over ? "unsettled" : "done");
  });

  it("covers landings in time, late landings that hold the clock, and moves that never land", () => {
    const holds = fixture.dances.map((d) => d.ticks.filter((t, i) => i > 0 && t >> 1 === d.ticks[i - 1] >> 1).length);
    expect(fixture.dances.some((d, i) => !d.over && holds[i] === 0)).toBe(true);
    expect(fixture.dances.some((d, i) => !d.over && holds[i] > 20)).toBe(true);
    expect(fixture.dances.some((d) => d.over)).toBe(true);
  });

  it("starts a move of a dedicated policy from its beginning, never halfway", () => {
    const traj = { skillSegments: [{ startFrame: 50, endFrame: 175, policy: "roulade" }] };
    expect([0, 50, 51, 174, 175, 300].map((f) => launchFrame(traj, f))).toEqual([0, 50, 50, 50, 175, 300]);
    // After the move the clock no longer waits for it.
    const clock = new TrackTimeline({ frames: 300, rootQuat: new Float32Array(1200).fill(0.5), ...traj }, () => 5000, 175);
    expect(clock.lastVisibleFrame()).toBe(299);
  });
});
