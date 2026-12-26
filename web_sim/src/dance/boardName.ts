/**
 * The name the robot knows a dance by. The motion file `<name>.mdm` and its music `<name>.wav` share it, and the board
 * looks files up by this name alone, so it is checked here with the board's own rule
 * (`asset_path_for` in firmware/lib/assets/src/asset_layout.c).
 */
const BOARD_NAME = /^[A-Za-z0-9_-]{2,15}$/;
/** `greet_3.wav` replaces a duck call on the board, so a dance of that name could never have music. */
const QUACK_NAME = /^(alarm|greet|inquire|peck|chirp|coo|wheee(_(start|loop|end))?)(_\d+)?$/;
const MAX_LENGTH = 15;

/** Whether `<stem>.wav` is a duck call; any other name makes it the music of the dance called `stem`. */
export const isQuackName = (stem: string): boolean => QUACK_NAME.test(stem);

/** What is wrong with `name` as a name on the board, in words for the user; null if nothing is. */
export function boardNameProblem(name: string): string | null {
  if (name === "") return "给这支舞起个板上用的英文名";
  if (/[^\x20-\x7e]/.test(name)) return "板上只认英文名：用字母、数字、_ 和 -，中文放不进文件名";
  if (/[^A-Za-z0-9_-]/.test(name)) return "只能用字母、数字、_ 和 -，不能有空格和别的符号";
  if (!BOARD_NAME.test(name)) return name.length < 2 ? "至少 2 个字符" : `最多 ${MAX_LENGTH} 个字符，现在 ${name.length} 个`;
  if (isQuackName(name)) return `${name} 是鸭叫的文件名，换一个`;
  return null;
}

/**
 * Names given in this session, one per opened dance and not in the undo history: taking back a move must not bring an old
 * name back, and taking back "load another dance" must not leave that dance's name on this one. Dances go by the number the
 * studio gives them when they are opened; their titles would not do, two dances made from the same example share one.
 */
export class SessionNames {
  private readonly names = new Map<number, string>();

  /** Dance `no` is about to make way for another state of the studio. */
  leave(no: number, boardName: string | undefined): void {
    if (boardName) this.names.set(no, boardName);
  }

  /** `project` as it comes back out of the undo history, under the name its dance had last. */
  revive<T extends { boardName?: string }>(no: number, project: T): T {
    return { ...project, boardName: this.names.get(no) ?? project.boardName };
  }
}

/**
 * A usable name for a dance that has none: whatever of `title` the board can spell, otherwise the next free
 * dance_01, dance_02… `taken` holds names already given to other dances, so two dances never end up as one file.
 */
export function suggestBoardName(title: string, taken: ReadonlySet<string> = new Set()): string {
  const free = (name: string) => boardNameProblem(name) === null && !taken.has(name);
  const spelled = title.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^[_-]+|[_-]+$/g, "").slice(0, MAX_LENGTH);
  if (free(spelled)) return spelled;
  const [stem, digits] = boardNameProblem(spelled) === null ? [spelled, 1] : ["dance", 2];
  for (let n = digits === 1 ? 2 : 1; ; n++) {
    const tail = `_${String(n).padStart(digits, "0")}`;
    const name = stem.slice(0, MAX_LENGTH - tail.length) + tail;
    if (free(name)) return name;
  }
}
