import { describe, expect, it } from "vitest";
import { boardNameProblem, SessionNames, suggestBoardName } from "../src/dance/boardName";
import { serializeTrajectoryToMdm } from "../src/dance/mdmWriter";
import type { CompiledTrajectory } from "../src/dance/types";

/** A dance of `frames` in which the duck just stands. */
function standing(frames: number): CompiledTrajectory {
  const rootQuat = new Float32Array(frames * 4);
  for (let i = 0; i < frames; i++) rootQuat[i * 4] = 1;
  return {
    frames,
    jointPos: new Float32Array(frames * 14),
    rootQuat,
    rootPos: new Float32Array(frames * 3),
    rootLinVel: new Float32Array(frames * 3),
    rootAngVel: new Float32Array(frames * 3),
    beakPos: new Float32Array(frames),
    skillSegments: [],
  } as unknown as CompiledTrajectory;
}

describe("name of a dance on the board", () => {
  it.each(["electro_duck", "dance_02", "ab", "abcdefghijklmno", "Dance-3", "greeting"])("takes %s", (name) => {
    expect(boardNameProblem(name)).toBeNull();
  });

  it.each([
    ["", "起个"],
    ["a", "至少 2 个"],
    ["abcdefghijklmnop", "最多 15 个字符，现在 16 个"],
    ["my dance", "空格"],
    ["dance.1", "字母、数字"],
    ["机器鸭之舞", "中文"],
    ["greet_3", "鸭叫"],
    ["wheee", "鸭叫"],
    ["wheee_loop_12", "鸭叫"],
  ])("refuses %j and says why", (name, why) => {
    expect(boardNameProblem(name)).toContain(why);
  });

  it("starts from what the title can be spelled with", () => {
    expect(suggestBoardName("Electro Duck!")).toBe("Electro_Duck");
    expect(suggestBoardName("小鸭 Remix 2")).toBe("Remix_2");
    expect(suggestBoardName("a very long english title")).toBe("a_very_long_eng");
  });

  it("numbers dances with a Chinese title instead of giving them all the same name", () => {
    expect(suggestBoardName("机器鸭之舞")).toBe("dance_01");
    expect(suggestBoardName("月光", new Set(["dance_01"]))).toBe("dance_02");
    expect(suggestBoardName("groove", new Set(["groove"]))).toBe("groove_2");
    expect(suggestBoardName("abcdefghijklmno", new Set(["abcdefghijklmno"]))).toBe("abcdefghijklm_2");
    for (const title of ["", "月", "greet_1", "!!"]) expect(boardNameProblem(suggestBoardName(title))).toBeNull();
  });
});

describe("names and undo", () => {
  type Dance = { title: string; boardName?: string };

  it("keeps the latest name when a move is taken back", () => {
    const names = new SessionNames();
    const beforeNaming: Dance = { title: "月光" };
    names.leave(1, "duck_moon");
    expect(names.revive(1, beforeNaming).boardName).toBe("duck_moon");
    expect(names.revive<Dance>(2, { title: "没起过名的舞" }).boardName).toBeUndefined();
  });

  it("tells dances apart that were made from the same example and so have the same title", () => {
    const names = new SessionNames();
    const example: Dance = { title: "招牌鸭鸭电音秀", boardName: "electro_duck" };
    names.leave(1, "my_dance"); // renamed, then a dance saved earlier is opened: same title
    names.leave(2, "party"); // and that one makes way when opening it is taken back
    expect(names.revive(1, example).boardName).toBe("my_dance");
    expect(names.revive(2, example).boardName).toBe("party"); // redone
  });
});

describe("motion file", () => {
  it("carries its name for people to read, and refuses one the board would not take", () => {
    const { bytes, frames } = serializeTrajectoryToMdm(standing(100), "dance_02");
    expect(frames).toBe(100);
    expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("MDMT");
    expect(new TextDecoder().decode(bytes.slice(16, 32)).replace(/\0+$/, "")).toBe("dance_02");
    expect(() => serializeTrajectoryToMdm(standing(100), "机器鸭之舞")).toThrow("中文");
  });
});
