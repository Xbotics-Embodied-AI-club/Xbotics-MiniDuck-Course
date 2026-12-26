import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { moveOf, readLocalMdp } from "../src/sim/localMdp";
import { configFromMdp } from "../src/sim/policyConfig";
import type { PolicyConfigV1 } from "../src/sim/types";

const POLICIES_DIR = resolve(__dirname, "../../policies/2026-11-26-hd1910");
const read = (path: string) => new Uint8Array(readFileSync(resolve(POLICIES_DIR, path)));
const shippedConfig = (path: string) => JSON.parse(readFileSync(resolve(POLICIES_DIR, path), "utf-8")) as PolicyConfigV1;

/** The six policies the robot comes with, as `<folder>/<move>`. */
const SHIPPED = [
  ["standup-slope/standup", "standup"],
  ["velstand-slope/velstand-flat", "velstand-flat"],
  ["sitstand/sitstand", "sitstand"],
  ["ground-pick/ground-pick", "ground-pick"],
  ["ball-kick/ball-kick", "ball-kick"],
  ["roulade/roulade", "roulade"],
];

/** The same policy, exported under another name: the name is in the header, outside the checksum. */
function exportedAs(blob: Uint8Array, name: string): Uint8Array {
  const out = blob.slice();
  out.fill(0, 40, 56);
  out.set(new TextEncoder().encode(name), 40);
  return out;
}

describe("a local .mdp and the move it is for", () => {
  it.each(SHIPPED)("reads %s, under any file name", (path, slot) => {
    for (const fileName of [`${slot}.mdp`, "final_v2 (1).mdp"]) {
      expect(readLocalMdp(read(`${path}.mdp`), fileName)).toMatchObject({ slot, recognized: true, fileName });
    }
  });

  it.each(SHIPPED)("runs %s the way its .json says", (path, slot) => {
    const shipped = shippedConfig(`${path}.json`);
    const { action, behavior } = configFromMdp(readLocalMdp(read(`${path}.mdp`), "x.mdp").mdp, shipped, slot, "x.mdp");
    expect(behavior).toEqual(shipped.behavior);
    expect(action.scale).toBe(shipped.action.scale);
    expect(action.limit_joint_targets).toBe(shipped.action.limit_joint_targets);
    expect(action.legs_alpha).toBeCloseTo(shipped.action.legs_alpha, 6);
    expect(action.head_alpha).toBeCloseTo(shipped.action.head_alpha, 6);
  });

  it.each([
    ["my_walk", "my_walk.mdp", "velstand-flat"],
    ["mypick", "mypick.mdp", "ground-pick"],
    ["run07", "MyKick-v2.mdp", "ball-kick"],
    ["run07", "front_roll.mdp", "roulade"],
    ["run07", "SitDown.mdp", "sitstand"],
    ["run07", "stand2.mdp", "standup"],
    ["my_walk", "ball-kick.mdp", "velstand-flat"], // the name it was exported under says what it was trained as
  ])("exported as %s, file %s: it is for %s", (name, fileName, slot) => {
    expect(moveOf(name, fileName)).toEqual({ slot, recognized: true });
  });

  it.each(["run07.mdp", "position.mdp", "transition_3.mdp", "standard.mdp", "rollout-best.mdp", "机器鸭.mdp"])(
    "tries %s as a walk and says that it is a guess",
    (fileName) => {
      expect(readLocalMdp(exportedAs(read("velstand-slope/velstand-flat.mdp"), "run07"), fileName)).toMatchObject({
        slot: "velstand-flat",
        recognized: false,
      });
    },
  );

  it("says what is wrong with a file it cannot run", () => {
    expect(() => readLocalMdp(read("smimic/smimic.mdp"), "smimic.mdp")).toThrow(/舞蹈编舞台/);
    const walk = read("velstand-slope/velstand-flat.mdp");
    expect(() => readLocalMdp(walk.slice(0, 5000), "cut.mdp")).toThrow(/截断/);
    const flipped = walk.slice();
    flipped[4000] ^= 1;
    expect(() => readLocalMdp(flipped, "flipped.mdp")).toThrow(/CRC-32/);
    expect(() => readLocalMdp(new TextEncoder().encode("{}".repeat(100)), "config.mdp")).toThrow(/不是策略文件/);
  });

  it("takes the output filter from the file and the rest from the move", () => {
    const kick = shippedConfig("ball-kick/ball-kick.json");
    const { mdp } = readLocalMdp(read("velstand-slope/velstand-flat.mdp"), "x.mdp"); // filters 0.7 / 0.5, the kick none
    const config = configFromMdp(mdp, kick, "ball-kick", "my_kick.mdp");
    expect(config).toMatchObject({ slot: "ball-kick", name: "my_kick.mdp", hashes: {}, behavior: kick.behavior });
    expect(config.action.legs_alpha).toBeCloseTo(0.7, 6);
    expect(config.action.head_alpha).toBeCloseTo(0.5, 6);
  });
});
