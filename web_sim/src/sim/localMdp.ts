/**
 * A policy file (`.mdp`) of the user's own, straight from the training export. As on the robot it takes over the one move
 * it was made for, everything else stays as shipped; so it is checked like on the robot, and matched to its move.
 */
import { type MdpPolicy, parseMdpBlob, selftestMdp } from "./mdpPolicy";
import { ACT_DIM, OBS_DIM, type PolicyCoreSlot } from "./types";

export interface LocalMdp {
  mdp: MdpPolicy;
  fileName: string;
  /** The move it takes over. */
  slot: PolicyCoreSlot;
  /** False if nothing told which move it is made for: walking is then only a guess. */
  recognized: boolean;
}

/**
 * What gives a move away, in the order to look for it: "sitstand" and "velstand" contain "stand" as well. Not to be taken
 * in by rollout, picked, position or standard.
 */
const MOVE_WORDS: ReadonlyArray<readonly [RegExp, PolicyCoreSlot]> = [
  [/roulade|roll(?![a-z])/, "roulade"],
  [/kick/, "ball-kick"],
  [/pick(?![a-z])/, "ground-pick"],
  [/sitstand|sit(?![a-z])/, "sitstand"],
  [/walk|velstand/, "velstand-flat"],
  [/stand(?!ard)/, "standup"],
];

/** The move a policy is for: by the name it was exported under, which survives renaming, or else by its file name. */
export function moveOf(exportedAs: string, fileName: string): Pick<LocalMdp, "slot" | "recognized"> {
  for (const name of [exportedAs, fileName]) {
    const words = name.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase(); // MyKick -> my kick
    const found = MOVE_WORDS.find(([word]) => word.test(words));
    if (found) return { slot: found[1], recognized: true };
  }
  return { slot: "velstand-flat", recognized: false };
}

/** Read a policy file as the robot would; throws an Error saying what is wrong with it. */
export function readLocalMdp(bytes: Uint8Array, fileName: string): LocalMdp {
  const mdp = parseMdpBlob(bytes);
  if (mdp.obsDim === 430) {
    throw new Error("这是跟着参考动作跳舞的 SuperMimic 策略，请到「舞蹈编舞台」点「换模型」载入");
  }
  if (mdp.obsDim !== OBS_DIM || mdp.actDim !== ACT_DIM) {
    throw new Error(`要 ${OBS_DIM} 维观测、${ACT_DIM} 维动作的策略，这份是 ${mdp.obsDim} 维观测、${mdp.actDim} 维动作`);
  }
  const wrong = selftestMdp(mdp);
  if (wrong > 0) {
    throw new Error(`自检没通过：算出来的动作有 ${wrong} 处和文件自带的答案不一样`);
  }
  return { mdp, fileName, ...moveOf(mdp.slot, fileName) };
}
