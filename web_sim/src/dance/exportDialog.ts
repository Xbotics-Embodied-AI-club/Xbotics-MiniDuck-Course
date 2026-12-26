/**
 * "导出到小鸭子": asks what the dance is called on the robot and saves its motion file and its music under that one name.
 */
import { adpcmWavBytes, BOARD_RATE } from "./adpcmWav";
import { type MusicPlan, planMusic } from "./boardMusic";
import { boardNameProblem, suggestBoardName } from "./boardName";
import { ICONS } from "./icons";
import { MDM_MAX_FRAMES, type MdmSerializeResult, serializeTrajectoryToMdm } from "./mdmWriter";
import { type CompiledTrajectory, DANCE_FPS, type DanceProject } from "./types";

/** Which dance each name was last exported for: name → checksum of its motion file. Kept across visits. */
const EXPORTED_KEY = "miniduck.exportedDances";
/** The board stores files in blocks of this size. */
const BOARD_BLOCK = 4096;
/** Phones drop a download that starts in the same breath as another one. */
const SECOND_FILE_MS = 400;

/** What the dance sounds like. */
export interface DanceSound {
  /** For the user: the song and how many duck calls. */
  label: string;
  /** When the last sound ends. */
  endSec: number;
  /** Duck calls whose recordings have not arrived. */
  lostCalls: number;
}

export interface ExportDialogDeps {
  project(): DanceProject;
  /** The dance as it stands now. */
  compile(): CompiledTrajectory;
  /** Make every sound of the dance ready to be measured and mixed; runs inside the click that opens the dialog. */
  loadSounds(): Promise<void>;
  /** Null while the studio is muted. */
  sound(): DanceSound | null;
  renderMusic(plan: MusicPlan): Promise<Uint8Array>;
  save(bytes: Uint8Array, filename: string, mime: string): void;
  toast(message: string, warn?: boolean, ms?: number): void;
}

function readExported(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(EXPORTED_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {}; // storage blocked or damaged: only the reminder about reused names is lost
  }
}

function rememberExported(name: string, checksum: number): void {
  try {
    localStorage.setItem(EXPORTED_KEY, JSON.stringify({ ...readExported(), [name]: checksum }));
  } catch {
    // as above
  }
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
const onBoard = (bytes: number) => Math.ceil(bytes / BOARD_BLOCK) * BOARD_BLOCK;

export class ExportDialog {
  private readonly root = document.createElement("dialog");
  private readonly nameInput: HTMLInputElement;
  private motion: MdmSerializeResult | null = null;
  private music: MusicPlan | null = null;
  /** The duck calls have been fetched and decoded, or could not be. */
  private soundsReady = false;

  constructor(
    host: HTMLElement,
    private readonly deps: ExportDialogDeps,
  ) {
    this.root.className = "export-dialog";
    this.root.innerHTML = `
      <header><h2>${ICONS.download} 导出到小鸭子</h2><button class="export-close" title="关闭 (Esc)">✕</button></header>
      <label class="export-name">板上动作名
        <input type="text" id="export-name" spellcheck="false" autocomplete="off" autocapitalize="off" />
      </label>
      <div class="export-note" id="export-name-note"></div>
      <div class="export-file" id="export-motion-file">
        ${ICONS.activity}<div><b></b><span></span><em></em></div>
      </div>
      <div class="export-file" id="export-music-file">
        ${ICONS.music}<div><b></b><span></span><em></em></div>
      </div>
      <div class="export-actions">
        <button id="export-both" class="btn-cta"></button>
        <button id="export-motion">只要动作</button>
        <button id="export-music">只要配乐</button>
      </div>
      <p class="export-howto" id="export-howto"></p>`;
    host.appendChild(this.root);
    this.nameInput = this.at<HTMLInputElement>("#export-name");
    this.nameInput.addEventListener("input", () => {
      this.deps.project().boardName = this.nameInput.value.trim();
      this.refresh();
    });
    this.at(".export-close").addEventListener("click", () => this.root.close());
    this.at("#export-both").addEventListener("click", () => void this.save(true, this.music !== null));
    this.at("#export-motion").addEventListener("click", () => void this.save(true, false));
    this.at("#export-music").addEventListener("click", () => void this.save(false, true));
  }

  get isOpen(): boolean {
    return this.root.open;
  }

  async open(): Promise<void> {
    const project = this.deps.project();
    project.boardName ??= suggestBoardName(project.title, new Set(Object.keys(readExported())));
    this.nameInput.value = project.boardName;
    this.soundsReady = false;
    this.refresh();
    this.root.showModal();
    this.nameInput.select();
    await this.deps.loadSounds();
    this.soundsReady = true;
    this.refresh();
  }

  private at<T extends HTMLElement>(selector: string): T {
    return this.root.querySelector<T>(selector)!;
  }

  private rename(name: string): void {
    this.nameInput.value = this.deps.project().boardName = name;
    this.refresh();
  }

  private describe(row: string, file: string, detail: string, warning: string): void {
    const [name, info, note] = this.root.querySelectorAll<HTMLElement>(`${row} b, ${row} span, ${row} em`);
    name.textContent = file;
    info.textContent = detail;
    note.textContent = warning;
    note.hidden = warning === "";
  }

  private refresh(): void {
    const { deps } = this;
    const name = deps.project().boardName ?? "";
    const problem = boardNameProblem(name);
    const dance = deps.compile();
    const { bodyBlocks, overlayBlocks } = deps.project();
    let refused = "";
    this.motion = null;
    if (bodyBlocks.length + overlayBlocks.length === 0) {
      refused = "时间轴还是空的，先放几张动作卡片";
    } else {
      try {
        // While the name is still being typed the rest of the dialog goes on describing the dance.
        this.motion = serializeTrajectoryToMdm(dance, problem ? "dance" : name);
      } catch (err) {
        refused = (err as Error).message;
      }
    }
    const danceSec = (this.motion?.frames ?? dance.frames) / DANCE_FPS;
    const sound = refused ? null : deps.sound();
    const plan = sound ? planMusic(danceSec, sound.endSec) : null;
    this.music = plan && plan.samples > 0 ? plan : null;

    const shown = problem ? "?" : name;
    const lost = dance.frames / DANCE_FPS - danceSec;
    this.describe(
      "#export-motion-file",
      `${shown}.mdm`,
      this.motion
        ? `动作 · ${danceSec.toFixed(1)} 秒 · ${kb(this.motion.bytes.byteLength)}${this.motion.skillSegments > 0 ? ` · ${this.motion.skillSegments} 段由专用策略做` : ""}`
        : "动作",
      refused || (lost > 0.01 ? `一支舞最长 ${MDM_MAX_FRAMES / DANCE_FPS} 秒，后面 ${lost.toFixed(1)} 秒放不进去` : ""),
    );
    const musicBytes = this.music ? adpcmWavBytes(this.music.samples) : 0;
    this.describe(
      "#export-music-file",
      this.music ? `${shown}.wav` : "没有配乐",
      !this.music
        ? refused ? "" : sound ? "这支舞没有声音" : "舞台静音中，打开舞台下方的喇叭再导出就带配乐"
        : !this.soundsReady ? "正在准备声音…" : `${sound!.label} · ${(this.music.samples / BOARD_RATE).toFixed(1)} 秒 · ${kb(musicBytes)}`,
      [
        this.soundsReady && sound && sound.lostCalls > 0 ? `${sound.lostCalls} 声鸭叫没下载下来，配乐里会缺；检查网络后关掉再打开` : "",
        this.music && this.music.silentSec > 0 ? `板上一首配乐最长 ${Math.floor(this.music.samples / BOARD_RATE)} 秒，最后 ${this.music.silentSec.toFixed(1)} 秒没有声音` : "",
      ].filter(Boolean).join("；"),
    );

    this.renderNameNote(name, problem);
    const both = this.at<HTMLButtonElement>("#export-both");
    both.textContent = this.music ? "导出动作 + 配乐" : "导出动作";
    const mute = this.music !== null && !this.soundsReady; // exported now, the calls would be missing without a word
    both.disabled = problem !== null || !this.motion || mute;
    const motionOnly = this.at<HTMLButtonElement>("#export-motion");
    motionOnly.disabled = problem !== null || !this.motion;
    motionOnly.hidden = !this.music;
    const musicOnly = this.at<HTMLButtonElement>("#export-music");
    musicOnly.disabled = problem !== null || mute;
    musicOnly.hidden = !this.music;
    const total = (this.motion ? onBoard(this.motion.bytes.byteLength) : 0) + (this.music ? onBoard(musicBytes) : 0);
    this.at("#export-howto").innerHTML =
      `连上小鸭子的热点（固件 1.0 及以上），打开 <b>192.168.4.1/files</b>，把${this.music ? "两个文件一起" : "文件"}拖进去上传（占 ${kb(total)}，板上约有 2.5 MB 可用），重启后在遥控页点这支舞。`;
  }

  private renderNameNote(name: string, problem: string | null): void {
    const note = this.at("#export-name-note");
    const exported = readExported();
    const reused = !problem && this.motion !== null && name in exported && exported[name] !== this.checksum();
    note.className = `export-note${problem ? " bad" : reused ? " warn" : ""}`;
    note.textContent = problem
      ?? (reused ? `上次用 ${name} 导出的是另一版舞，传上去会换掉它。两支都要就改名` : "动作和配乐用同一个名字，小鸭子靠它把两个文件配成一支舞");
    if (!problem && !reused) return;
    const other = suggestBoardName(problem ? this.deps.project().title : name, new Set(Object.keys(exported)));
    const button = document.createElement("button");
    button.textContent = `改成 ${other}`;
    button.addEventListener("click", () => this.rename(other));
    note.append(" ", button);
  }

  /** CRC-32 of the frames, as written into the motion file's header. */
  private checksum(): number {
    const { bytes } = this.motion!;
    return new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  }

  private async save(motion: boolean, music: boolean): Promise<void> {
    const name = this.deps.project().boardName!;
    const saved: string[] = [];
    try {
      const wav = music ? await this.deps.renderMusic(this.music!) : null;
      if (motion) {
        this.deps.save(this.motion!.bytes, `${name}.mdm`, "application/octet-stream");
        saved.push(`${name}.mdm`);
        rememberExported(name, this.checksum());
      }
      if (wav) {
        if (motion) await new Promise((r) => setTimeout(r, SECOND_FILE_MS));
        this.deps.save(wav, `${name}.wav`, "audio/wav");
        saved.push(`${name}.wav`);
      }
    } catch (err) {
      this.deps.toast(`没有导出：${(err as Error).message}`, true, 6000);
      return;
    }
    this.root.close();
    this.deps.toast(`已导出 ${saved.join(" 和 ")}：传到小鸭子的 /files 页，重启后在遥控页点播`, false, 6000);
  }
}
