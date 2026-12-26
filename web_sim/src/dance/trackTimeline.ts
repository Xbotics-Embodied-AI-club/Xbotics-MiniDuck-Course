/**
 * Who drives the robot at each 50 Hz tick of a dance, and where the dance clock stands.
 *
 * Twin of firmware/src/control/track_timeline.h, roulade_handoff.h and the hand-over part of control.cpp: the tracker
 * dances up to a segment, stands until the body is still, the dedicated policy does the move, and once it has landed the
 * tracker takes over at the frame the clock has reached. The clock keeps running meanwhile, so waiting and landing use up
 * the spare time of the segment; if that runs out the clock holds at the segment's end and no move is skipped.
 * `tests/fixtures/dance_handover.json` is written by the firmware code and replayed here: change both sides together.
 */
import { FALL_GZ_MAX } from "../sim/firmwareController";
import { quatApplyInverse } from "./math";
import type { CompiledTrajectory, SkillSegment } from "./types";

/** firmware/include/system_config.h, TRACK_SKILL_*, in ticks and rad/s; checked by tests/test_firmware_tools.py. */
export const TRACK_SKILL = {
  CALM_GYRO: 0.5,
  CALM_LEG: 1.0,
  CALM_TICKS: 10,
  CALM_LIMIT_TICKS: 100,
  SUPPORT_TICKS: 15,
  SETTLE_TICKS: 50,
  BLEND_TICKS: 4,
} as const;

const TICK_MS = 20;
const UPRIGHT_GZ = -0.9;
/** The tracker sees the reference this far ahead (GOAL_OFFSETS in math.ts). */
const LOOK_AHEAD_FRAMES = [0, 4, 8, 12, 16, 20];

/** What the hand-over rules look at: gravity in the trunk frame, trunk turn rate, fastest leg joint. */
export interface BodyMotion {
  gx: number;
  gz: number;
  bodySpeed: number;
  legSpeed: number;
}

/** Has the move landed? RouladeHandoff in firmware/src/control/roulade_handoff.h, for a body that is always readable. */
class Landing {
  private pitch = 0;
  private prevPhase: number | null = null;
  private uprightTicks = 0;
  private inverted = false;
  private lostTrack = false;
  /** Past the part of a roll in which being upside down is intended. */
  cleared: boolean;

  constructor(mustRollOver: boolean) {
    this.cleared = !mustRollOver;
  }

  observe(b: BodyMotion): boolean {
    this.inverted ||= b.gz >= 0.7;
    if (!this.cleared && !this.lostTrack) {
      if (b.gx * b.gx + b.gz * b.gz < 0.25) {
        this.lostTrack = true; // on its side: the roll angle cannot be followed any more
      } else {
        const phase = Math.atan2(b.gx, -b.gz);
        if (this.prevPhase !== null) {
          const d = phase - this.prevPhase;
          this.pitch += Math.atan2(Math.sin(d), Math.cos(d));
        }
        this.prevPhase = phase;
        this.cleared = this.inverted && this.pitch >= (315 * Math.PI) / 180;
      }
    }
    const steady = b.gz <= UPRIGHT_GZ && b.bodySpeed <= 2.5 && b.legSpeed <= 6.0;
    this.uprightTicks = steady ? this.uprightTicks + 1 : 0;
    return (this.cleared || this.inverted) && this.uprightTicks >= TRACK_SKILL.SUPPORT_TICKS;
  }
}

/** What `decide` changed: a dedicated policy or the tracker took over, or the dance is over. */
export type HandOver = "toSkill" | "toTracker" | "done" | "unsettled" | null;

export class TrackTimeline {
  /** Dedicated policy in control; null while the tracker dances. */
  driver: string | null = null;
  /** Ticks since the dedicated policy took over. */
  skillTicks = 0;
  private next: number;
  private calmTicks = 0;
  private waitTicks = 0;
  private landing = new Landing(false);
  /** A custom somersault may be upside down for this long after taking over. */
  private tipAllowedTicks = 0;

  /**
   * @param durationMs how long a policy's move takes by itself; 0 = it fills its segment
   * @param frame where the dance starts; use `launchFrame` so that no move starts halfway
   */
  constructor(
    private readonly traj: Pick<CompiledTrajectory, "frames" | "rootQuat" | "skillSegments">,
    private readonly durationMs: (policy: string) => number,
    public frame = 0,
  ) {
    const next = traj.skillSegments.findIndex((s) => s.endFrame > frame);
    this.next = next < 0 ? traj.skillSegments.length : next;
  }

  /** Before inference: who drives this tick, given what the body has just done? */
  decide(body: BodyMotion): HandOver {
    const seg = this.segment();
    if (this.driver && seg) {
      this.skillTicks++;
      const [minTicks, maxTicks] = this.window(this.driver, seg);
      if (this.skillTicks >= maxTicks) return "unsettled";
      const landed = this.landing.observe(body) && this.skillTicks >= minTicks;
      if (!landed || !this.referenceUpright(seg)) return null;
      this.driver = null;
      this.next++;
      return this.finished() ? "done" : "toTracker";
    }
    if (this.finished()) return "done";
    if (!seg || this.frame < seg.startFrame) return null;
    const calm = body.gz <= UPRIGHT_GZ && body.bodySpeed < TRACK_SKILL.CALM_GYRO && body.legSpeed < TRACK_SKILL.CALM_LEG;
    this.calmTicks = calm ? this.calmTicks + 1 : 0;
    if (++this.waitTicks < TRACK_SKILL.CALM_LIMIT_TICKS && this.calmTicks < TRACK_SKILL.CALM_TICKS) return null;
    this.driver = seg.policy;
    this.skillTicks = this.calmTicks = this.waitTicks = 0;
    this.landing = new Landing(seg.policy === "roulade");
    const custom = this.durationMs(seg.policy) === 0;
    this.tipAllowedTicks = custom && this.referenceTips(seg) ? seg.endFrame - seg.startFrame : 0;
    return "toSkill";
  }

  /** The tracker never sees past the next hand-over: up to there its job is to stand still. */
  lastVisibleFrame(): number {
    return this.segment()?.startFrame ?? this.traj.frames - 1;
  }

  /** Being upside down is not a fall while a dedicated policy is still rolling over. */
  get rollingOver(): boolean {
    if (this.driver === "roulade") return !this.landing.cleared;
    return this.driver !== null && this.skillTicks < this.tipAllowedTicks;
  }

  /** After the targets have been sent. */
  tick(): void {
    const seg = this.segment();
    if (!seg || this.frame < seg.endFrame) this.frame++;
  }

  private segment(): SkillSegment | undefined {
    return this.traj.skillSegments[this.next];
  }

  /** The clock is at the end and nothing is left to hand over (a short last move may still be waiting for calm). */
  private finished(): boolean {
    return this.frame >= this.traj.frames && !this.segment();
  }

  /** Earliest and latest hand-back in ticks. A roll is done when it has landed; other moves run their full length first. */
  private window(policy: string, seg: SkillSegment): [number, number] {
    const own = this.durationMs(policy) / TICK_MS;
    if (policy === "roulade") return [0, own];
    const min = own || seg.endFrame - seg.startFrame;
    return [min, min + TRACK_SKILL.SETTLE_TICKS];
  }

  /** The reference may still be rolling when the robot has already landed; the tracker waits until it stands. */
  private referenceUpright(seg: SkillSegment): boolean {
    return LOOK_AHEAD_FRAMES.every((ahead) => this.referenceGz(Math.min(this.frame + ahead, seg.endFrame)) <= UPRIGHT_GZ);
  }

  private referenceTips(seg: SkillSegment): boolean {
    for (let f = seg.startFrame; f < seg.endFrame; f++) if (this.referenceGz(f) > FALL_GZ_MAX) return true;
    return false;
  }

  /** Projected gravity z of the reference trunk: -1 upright, +1 upside down. */
  private referenceGz(frame: number): number {
    const k = Math.min(frame, this.traj.frames - 1) * 4;
    const q = this.traj.rootQuat;
    return quatApplyInverse([q[k], q[k + 1], q[k + 2], q[k + 3]], [0, 0, -1])[2];
  }
}

/** Where to start playing if asked for `frame`: a move done by a dedicated policy is always done from its beginning. */
export function launchFrame(traj: Pick<CompiledTrajectory, "skillSegments">, frame: number): number {
  return traj.skillSegments.find((s) => s.startFrame < frame && frame < s.endFrame)?.startFrame ?? frame;
}
