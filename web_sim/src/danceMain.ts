import "./dance.css";
import { DuckAudioPlayer } from "./audio/duckAudio";
import { compileDanceProject, danceLengthSec } from "./dance/compiler";
import { colorDot, ICONS } from "./dance/icons";
import { type LoadedDanceLibrary, loadDanceLibrary } from "./dance/library";
import { type MusicPlan, planMusic, renderBoardMusic } from "./dance/boardMusic";
import { SessionNames, suggestBoardName } from "./dance/boardName";
import { type DanceSound, ExportDialog } from "./dance/exportDialog";
import { DanceMusicEngine, MUSIC_GAIN } from "./dance/musicEngine";
import { serializeTrajectoryToMdm } from "./dance/mdmWriter";
import { serializeTrajectoryToNpz } from "./dance/npzWriter";
import { PlayClock, TapTempo, TAPS_NEEDED } from "./dance/playClock";
import {
  createCustomPoseSpec,
  DEFAULT_SLIDERS,
  FUN_POSE_PRESETS,
  JOINT_LABELS_ZH,
  mirrorPoseInputs,
  randomFunSliders,
  solveCustomPose,
} from "./dance/poseBuilder";
import { DEMO_DANCE_PRESETS, findDancePreset, resolvePresetFromSearch, type DemoPresetMeta } from "./dance/presets";
import { yawOfUpright } from "./dance/math";
import { DanceSimRunner } from "./dance/supermimicRunner";
import { launchFrame } from "./dance/trackTimeline";
import { TimelineEditor } from "./dance/timeline/editor";
import { EditHistory } from "./dance/timeline/history";
import {
  append,
  duplicate,
  isBodyBlock,
  laneOf,
  type Lanes,
  LANES,
  lanesOf,
  remove,
  untangle,
  withLane,
} from "./dance/timeline/layout";
import type { BlockFace } from "./dance/timeline/view";
import {
  DANCE_DT,
  DANCE_FPS,
  type BodyBlock,
  type BodyClipMeta,
  type CompiledTrajectory,
  type CustomPoseSpec,
  type DanceProject,
  type OverlayBlock,
  type PoseSliders,
  type SkillMode,
  type TimelineBlock,
} from "./dance/types";
import { MiniDuckScene } from "./render/duckScene";
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES } from "./sim/policyConfig";
import { ACT_DIM, type SoundTag } from "./sim/types";

const QUACK_CARDS: Array<{ tag: SoundTag; label: string }> = [
  { tag: "greet", label: "问候" },
  { tag: "chirp", label: "短鸣" },
  { tag: "wheee", label: "起飞" },
  { tag: "inquire", label: "好奇" },
  { tag: "coo", label: "咕咕" },
  { tag: "alarm", label: "警报" },
];

const POSE_SLIDER_DEFS: Array<{
  key: keyof PoseSliders;
  title: string;
  left: string;
  right: string;
  min: number;
  max: number;
  step: number;
}> = [
  { key: "crouch", title: "蹲低 / 站高", left: "挺直", right: "深蹲", min: -0.25, max: 1.0, step: 0.05 },
  { key: "lean", title: "前倾 / 后仰", left: "后仰", right: "前倾", min: -0.3, max: 0.42, step: 0.02 },
  { key: "sway", title: "左右歪身", left: "左歪", right: "右歪", min: -0.25, max: 0.25, step: 0.02 },
  { key: "footLift", title: "金鸡独立抬脚", left: "抬左脚", right: "抬右脚", min: -1.0, max: 1.0, step: 0.05 },
  { key: "neckPitch", title: "伸脖子 / 缩脖子", left: "后缩", right: "前探", min: -0.7, max: 0.55, step: 0.03 },
  { key: "headPitch", title: "抬头 / 低头", left: "抬头", right: "低头", min: -0.6, max: 0.6, step: 0.03 },
  { key: "headYaw", title: "左看 / 右看", left: "向右看", right: "向左看", min: -1.2, max: 1.2, step: 0.05 },
  { key: "headRoll", title: "歪头卖萌", left: "右歪头", right: "左歪头", min: -0.42, max: 0.42, step: 0.02 },
  { key: "mouth", title: "张嘴大小", left: "闭嘴", right: "大笑张嘴", min: 0.0, max: 1.0, step: 0.05 },
];

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
}

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, "0")}:${rem.toFixed(1).padStart(4, "0")}`;
}

function downloadBlob(bytes: string | Uint8Array, filename: string, mime: string): void {
  const part: BlobPart = typeof bytes === "string" ? bytes : bytes.slice().buffer;
  const blob = new Blob([part], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function bootstrap(): Promise<void> {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div class="boot-mask" id="boot-mask">
      <div class="boot-title">MiniDuck 舞蹈编舞台</div>
      <div class="boot-bar-track"><div class="boot-bar-fill" id="boot-bar-fill"></div></div>
      <div class="boot-stage" id="boot-stage">正在准备舞台与小鸭子模型…</div>
      <button class="boot-retry" id="boot-retry">重新加载</button>
    </div>
    <div class="dance-app">
      <header class="dance-topbar">
        <div class="dance-brand">
          ${ICONS.music}
          <span><span class="wide">MiniDuck 舞蹈</span>编舞台</span>
          <span class="brand-badge">1.0 alpha · SuperMimic 50 Hz</span>
          <a class="nav-link" href="./index.html">${ICONS.back} 遥控仿真台</a>
        </div>
        <div class="topbar-mid">
          <select id="preset-select" title="切换内置示例舞"></select>
          <input id="json-picker" type="file" accept=".json" style="display:none" />
          <button id="btn-import-json">${ICONS.upload} 打开舞谱</button>
          <button id="btn-save-json">${ICONS.save} 存舞谱</button>
        </div>
        <div class="topbar-right">
          <input id="model-picker" type="file" accept=".onnx,.mdp" style="display:none" />
          <button id="btn-load-model">${ICONS.bolt} 载入 SuperMimic 试跳</button>
          <button id="btn-export" class="btn-cta" title="起一个板上动作名，导出小鸭子直接能播的动作和配乐">${ICONS.download} 导出到小鸭子</button>
          <button id="btn-export-npz" title="导出 Python / 训练用 50 Hz .npz">${ICONS.download} .npz</button>
        </div>
      </header>

      <main class="dance-main">
        <aside class="side-panel">
          <div class="side-tabs">
            <button id="tab-library" class="side-tab active">${ICONS.film} 动作卡片库</button>
            <button id="tab-pose" class="side-tab">${ICONS.sliders} 自捏姿势</button>
          </div>

          <div class="side-body" id="pane-library">
            <div class="cat-bar" id="cat-bar">
              <button class="cat-pill active" data-cat="all">全部</button>
              <button class="cat-pill" data-cat="groove">律动</button>
              <button class="cat-pill" data-cat="footwork">步伐</button>
              <button class="cat-pill" data-cat="trick">大招</button>
              <button class="cat-pill" data-cat="overlay">表情/叫声</button>
              <button class="cat-pill" data-cat="pose">我的姿势</button>
            </div>
            <div id="library-list" style="display:flex;flex-direction:column;gap:10px;"></div>
          </div>

          <div class="side-body pose-pane hidden" id="pane-pose">
            <div class="pose-scroll-area">
              <div class="section-label"><span>一键灵感姿势</span><span style="font-weight:400">双脚自动贴地</span></div>
              <div class="preset-chips" id="pose-presets"></div>
              <div class="pose-tools-row">
                <button id="btn-pose-rand">${ICONS.dice} 随机搞怪</button>
                <button id="btn-pose-mirror">${ICONS.mirror} 左右镜像</button>
                <button id="btn-pose-reset">${ICONS.reset} 站直复位</button>
              </div>
              <div class="slider-group" id="pose-sliders"></div>
              <details class="expert-joints">
                <summary>微调单个关节（14 轴进阶，可选）</summary>
                <div class="expert-grid" id="expert-joints-grid"></div>
              </details>
            </div>
            <div class="pose-save-box">
              <div class="pose-save-row">
                <input id="pose-name" type="text" value="我的招牌姿势" maxlength="12" placeholder="起个酷名字…" />
                <select id="pose-beats" title="默认占几拍">
                  <option value="2">2 拍</option>
                  <option value="4" selected>4 拍</option>
                  <option value="6">6 拍</option>
                  <option value="8">8 拍</option>
                </select>
              </div>
              <button id="btn-pose-save" class="btn-fun" style="justify-content:center;padding:7px 10px;">
                ${ICONS.sparkles} 存成姿势卡并加入舞步
              </button>
            </div>
          </div>
        </aside>

        <section class="stage-pane">
          <div class="stage-canvas" id="stage-canvas"></div>
          <div class="stage-hud-tl">
            <button id="btn-mode-kin" class="active">${ICONS.sparkles} 编排预览</button>
            <button id="btn-mode-phys">${ICONS.bolt} 物理试跳</button>
            <button id="btn-skill-mode" title="前滚翻等高难动作由谁来做，试跳与导出的动作都照此执行。&#10;专用策略：临时交给专门训练的策略，落稳后 SuperMimic 接着跳。&#10;SuperMimic：整支舞由同一个跟踪策略跳完。"></button>
            <button id="btn-cam-front">正面</button>
            <button id="btn-cam-side">侧面</button>
            <button id="btn-cam-top">俯视</button>
            <button id="btn-cam-chase" class="active">跟随</button>
          </div>
          <div class="stage-hud-tr">
            <span class="stage-pill" id="stage-info-pill">50 Hz · 就绪</span>
          </div>
          <div class="pose-banner" id="pose-banner">
            ${ICONS.sliders}
            <span>正在捏姿势<span class="wide">（3D 实时变形 · 双脚自动贴地）</span></span>
            <button id="btn-pose-grab" style="padding:2px 8px;font-size:11px;">${ICONS.camera} 抓取当前帧</button>
            <button id="btn-pose-done" style="padding:2px 8px;font-size:11px;">回舞台预览</button>
          </div>
          <div class="stage-toast" id="stage-toast"></div>
          <div class="stage-transport">
            <button id="btn-rewind" title="回到开头">${ICONS.rewind}</button>
            <button id="btn-play" class="transport-play" title="播放 / 暂停 (Space)">${ICONS.play}</button>
            <span class="transport-time" id="transport-time">00:00.0 / 00:18.0</span>
            <span class="transport-beat" id="transport-beat">第 1 小节 · 1 拍</span>
            <button id="btn-mute" title="开关音乐与鸭叫">${ICONS.volOn}</button>
          </div>
        </section>
      </main>

      <section class="timeline-deck">
        <div class="tl-toolbar">
          <div class="tl-toolbar-left">
            <input id="music-picker" type="file" accept="audio/*" style="display:none" />
            <button id="btn-upload-music">${ICONS.music} 选本地音乐</button>
            <span class="music-chip" id="music-chip">内置电子节拍 (120 BPM)</span>
            <button id="btn-drop-song" title="不用这首歌了，换回内置节拍" hidden>✕</button>
            <span class="bpm-wrap">
              BPM <input id="bpm-input" type="number" min="60" max="200" step="1" value="120" />
            </span>
            <button id="btn-tap-bpm" title="跟着音乐节奏连续点 4 下自动定速">${ICONS.tap} <span class="lbl">敲拍</span></button>
            <button id="btn-snap" class="active" title="拖动、拉伸时自动吸到相邻动作、播放头和节拍线">${ICONS.magnet} <span class="lbl">吸附对齐</span></button>
            <button id="btn-lipsync" class="active" title="嘴跟着音乐的强弱自动张合">${ICONS.mic} <span class="lbl">自动张嘴</span></button>
          </div>
          <div class="tl-toolbar-right">
            <div class="block-inspector" id="block-inspector">
              <span id="insp-name" style="font-weight:700;color:#fff;"></span>
              <span id="insp-speed-wrap">倍速 <input id="insp-speed" type="range" min="0.75" max="1.30" step="0.05" value="1.0" style="width:68px;vertical-align:middle;" /> <span id="insp-speed-val">1.00×</span></span>
              <button id="insp-loop" style="padding:2px 7px;font-size:11px;">循环</button>
              <button id="insp-dup" style="padding:2px 7px;font-size:11px;">复制</button>
              <button id="insp-del" class="btn-danger" style="padding:2px 7px;font-size:11px;">删除</button>
            </div>
            <button id="btn-undo" title="撤销 (Ctrl+Z)">${ICONS.undo}</button>
            <button id="btn-redo" title="重做 (Ctrl+Shift+Z)">${ICONS.redo}</button>
            <button id="btn-zoom-out" title="缩小时间轴（Ctrl + 滚轮）">－</button>
            <button id="btn-zoom-in" title="放大时间轴（Ctrl + 滚轮）">＋</button>
            <button id="btn-clear-all" class="btn-danger" title="清空全部轨道">清空</button>
          </div>
        </div>

        <div class="tl-body">
          <div class="tl-headers">
            <div class="tl-head-ruler"><span>时间 / 小节</span></div>
            <div class="tl-head-row tl-head-music">${ICONS.music} <span>音乐节拍</span></div>
            <div class="tl-head-row tl-head-body">${ICONS.activity} <span>身体舞步</span></div>
            <div class="tl-head-row tl-head-emotion">${ICONS.smile} <span>表情</span></div>
            <div class="tl-head-row tl-head-sound">${ICONS.volOn} <span>叫声与嘴</span></div>
          </div>
          <div class="tl-scroll" id="tl-scroll"></div>
        </div>
      </section>
    </div>
  `;

  const bootMask = document.getElementById("boot-mask")!;
  const bootStage = document.getElementById("boot-stage")!;
  const bootBarFill = document.getElementById("boot-bar-fill")!;
  const bootRetry = document.getElementById("boot-retry")!;
  bootRetry.addEventListener("click", () => window.location.reload());
  const toastEl = document.getElementById("stage-toast")!;
  let toastTimer: number | null = null;
  const showToast = (msg: string, warn = false, ms = 3200) => {
    toastEl.textContent = msg;
    toastEl.className = `stage-toast show${warn ? " warn" : ""}`;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove("show"), ms);
  };

  const scene = new MiniDuckScene(document.getElementById("stage-canvas")!);
  scene.setShowVectors(false);
  scene.setBeatRingVisible(true);

  const runner = new DanceSimRunner();
  const audio = new DuckAudioPlayer();
  const music = new DanceMusicEngine();

  // Stage-1 instant boot (ZERO WASM): only loads 3D visual model + dance clips + 2 KB kinematics tree.
  // 200 Hz MuJoCo WASM + SuperMimic model lazy-load when entering "物理试跳"; audio preloads in background.
  let visLoaded = 0;
  let visTotal = 5_974_160;
  let clipLoaded = 0;
  let clipTotal = 656_260;
  let maxBootPct = 0;
  const updateBootBar = () => {
    const total = Math.max(1, visTotal + clipTotal);
    const done = Math.min(total, visLoaded + clipLoaded);
    const rawPct = Math.min(99, Math.round((done / total) * 100));
    maxBootPct = Math.max(maxBootPct, rawPct);
    bootBarFill.style.width = `${Math.max(2, maxBootPct)}%`;
    const mbDone = (done / 1e6).toFixed(1);
    const mbTotal = (total / 1e6).toFixed(1);
    bootStage.textContent = `加载小鸭子 3D 舞台与动作库… ${maxBootPct}% (${mbDone} / ${mbTotal} MB)`;
  };

  let library: LoadedDanceLibrary;
  try {
    updateBootBar();
    const [, loadedLib] = await Promise.all([
      runner.initFast(),
      loadDanceLibrary((l, t) => {
        clipLoaded = l;
        if (t > 0) clipTotal = t;
        updateBootBar();
      }),
      scene.loadVisualAssets((l, t) => {
        visLoaded = l;
        if (t > 0) visTotal = t;
        updateBootBar();
      }),
    ]);
    library = loadedLib;
    bootBarFill.style.width = "100%";
    bootStage.textContent = "舞台就绪";
  } catch (err) {
    bootStage.textContent = `加载失败：${(err as Error).message}（请检查网络后点击重试）`;
    bootRetry.classList.add("show");
    return;
  }
  // Preload 27 factory duck audio clips quietly in the background without blocking boot.
  void audio.preload().catch(() => {});

  const groundClearance = (
    rp: readonly [number, number, number],
    rq: readonly [number, number, number, number],
    jp: ArrayLike<number>,
  ) => runner.computeMinSoleZ(rp, rq, jp);

  // Core studio state
  let activeSideTab: "library" | "pose" = "library";
  let activeCategory = "all";
  let previewMode: "kinematic" | "physics" = "kinematic";
  let playing = false;
  let playheadSec = 0;
  let nextCue = 0; // first duck call still to come
  let selectedId: string | null = null;
  let activePhysicsFell = false;
  let lastPhysicsRmse = 0;
  let physicsHasStepped = false;
  let physicsDriver: string | null = null; // dedicated policy in control; null = the tracker
  let physicsUnsettled = false; // that policy never got steady, which ends the dance on the robot too
  let physicsTake = 0; // counts resets, so that a tick still being computed for an earlier one is dropped
  let physicsFromSec = 0; // where on the clock this take started, and how many ticks it has played since
  let physicsTicks = 0;
  let physicsLoadingMsg: string | null = null;
  const clock = new PlayClock(); // runs while the studio plays; the dance itself may wait behind it for a late landing

  // Pose sculptor state
  let poseSliders: PoseSliders = { ...DEFAULT_SLIDERS };
  let poseOffsets: number[] = new Array(ACT_DIM).fill(0);

  // Load initial preset (selected via `?preset=<id>` / `?dance=<id>`, defaulting to the first preset)
  const initialResolution = resolvePresetFromSearch(window.location.search);
  const initialPreset = initialResolution.preset;
  let project: DanceProject = initialPreset.build(runner.hardware.joint_ranges, groundClearance);
  let musicInfo = music.useGroove(project.bpm, danceLengthSec(project));
  let compiled: CompiledTrajectory = compileDanceProject(
    project,
    library.bodyMetaMap,
    library.bodyDataMap,
    library.emotionDataMap,
    runner.hardware.joint_ranges,
    musicInfo.lipSyncEnvelope,
    groundClearance,
  );

  // Populate demo preset selector
  const presetSelect = document.getElementById("preset-select") as HTMLSelectElement;
  presetSelect.innerHTML = `<option value="" hidden>选一支示例舞…</option>`;
  for (const p of DEMO_DANCE_PRESETS) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = `示例：${p.label}`;
    presetSelect.appendChild(opt);
  }
  presetSelect.value = initialPreset.id;

  const infoPill = document.getElementById("stage-info-pill")!;
  const poseBanner = document.getElementById("pose-banner")!;
  const transportTime = document.getElementById("transport-time")!;
  const transportBeat = document.getElementById("transport-beat")!;
  const btnPlay = document.getElementById("btn-play")!;
  const bpmInput = document.getElementById("bpm-input") as HTMLInputElement;
  const musicChip = document.getElementById("music-chip")!;
  const btnDropSong = document.getElementById("btn-drop-song") as HTMLButtonElement;

  const beatSec = () => 60 / Math.max(60, Math.min(200, project.bpm));

  let danceNo = 1; // number of the dance on stage, counting every one opened in this session
  let dancesOpened = 1;
  const history = new EditHistory({ danceNo, project });
  const boardNames = new SessionNames();
  const timeline = new TimelineEditor(document.getElementById("tl-scroll")!, {
    project: () => project,
    music: () => musicInfo,
    playheadSec: () => playheadSec,
    isPlaying: () => playing,
    selectedId: () => selectedId,
    faceOf,
    onSelect: selectBlock,
    onScrub: scrubTo,
    onArrange: arrange,
  });

  function recompile(resetPlayhead = false): void {
    compiled = compileDanceProject(
      project,
      library.bodyMetaMap,
      library.bodyDataMap,
      library.emotionDataMap,
      runner.hardware.joint_ranges,
      musicInfo?.lipSyncEnvelope ?? null,
      groundClearance,
    );
    if (resetPlayhead) {
      playheadSec = 0;
    } else if (playheadSec > compiled.durationSec) {
      playheadSec = compiled.durationSec;
    }

    // Update 3D floor trajectory ribbon
    const pathPts: Array<[number, number]> = [];
    for (let f = 0; f < compiled.frames; f += 4) {
      pathPts.push([compiled.rootPos[f * 3], compiled.rootPos[f * 3 + 1]]);
    }
    scene.setFloorPath(pathPts, activeSideTab === "library");
    refreshSkillMode();
    updateStageBadge();
    timeline.render();
    updateInspector();
    updatePlayheadVisual();
  }

  function updateStageBadge(): void {
    if (physicsLoadingMsg) {
      infoPill.className = "stage-pill";
      infoPill.textContent = physicsLoadingMsg;
      return;
    }
    if (activeSideTab === "pose") {
      infoPill.className = "stage-pill idle";
      infoPill.textContent = "自捏姿势 · 实时贴地";
      return;
    }
    if (previewMode === "physics" && runner.modelInfo && runner.isPhysicsReady()) {
      if (physicsUnsettled) {
        infoPill.className = "stage-pill warn";
        infoPill.textContent = `专用策略 ${physicsDriver} 未站稳 · 已停舞`;
      } else if (activePhysicsFell) {
        infoPill.className = "stage-pill warn";
        infoPill.textContent = `物理试跳 · 此处失衡摔倒 (RMSE ${lastPhysicsRmse.toFixed(1)}°)`;
      } else if (physicsHasStepped) {
        infoPill.className = "stage-pill ok";
        infoPill.textContent = physicsDriver
          ? `专用策略 ${physicsDriver} 控制中 · 200 Hz`
          : `SuperMimic 200 Hz · RMSE ${lastPhysicsRmse.toFixed(1)}°`;
      } else {
        infoPill.className = "stage-pill ok";
        infoPill.textContent = `SuperMimic 就绪 (${runner.modelInfo.format.toUpperCase()}) · 点播放物理试跳`;
      }
      return;
    }
    infoPill.className = "stage-pill idle";
    infoPill.textContent = `${compiled.durationSec.toFixed(1)} s · ${compiled.frames} 帧 · 50 Hz`;
  }

  function faceOf(blk: TimelineBlock): BlockFace {
    const look = { id: blk.id, lane: laneOf(blk), title: blk.label, color: blk.color, icon: "", tag: "", trimmable: true };
    if (blk.kind === "quack") return { ...look, icon: ICONS.volOn };
    if (blk.kind === "mouth") return { ...look, icon: ICONS.mic };
    if (compiled.lostBlockIds.includes(blk.id)) return { ...look, tag: "太短，改成了踏步" };
    if (blk.kind !== "clip") return look;
    const clip = library.bodyMetaMap.get(blk.refId);
    if (clip?.speedLocked) {
      return { ...look, tag: clip.skill && skillMode() === "dedicated" ? "专用策略" : "原速", trimmable: false };
    }
    return { ...look, tag: blk.speed !== 1 ? `${blk.speed.toFixed(2)}×` : "" };
  }

  // Blocks made from library cards; the timeline decides where they start.
  function newClip(meta: BodyClipMeta): BodyBlock {
    const durationSec = meta.speedLocked ? meta.durationSec : Math.max(1.0, meta.defaultBeats * beatSec());
    return {
      id: uid("b"),
      kind: "clip",
      refId: meta.id,
      label: meta.label,
      emoji: meta.emoji,
      color: meta.color,
      startSec: 0,
      durationSec,
      speed: 1.0,
      loop: !meta.speedLocked && durationSec > meta.durationSec,
    };
  }

  function newPose(pose: CustomPoseSpec): BodyBlock {
    return {
      id: uid("b"),
      kind: "pose",
      refId: pose.id,
      label: pose.label,
      emoji: "",
      color: pose.color,
      startSec: 0,
      durationSec: Math.max(0.8, pose.defaultBeats * beatSec()),
      speed: 1.0,
      loop: false,
    };
  }

  function newOverlay(kind: OverlayBlock["kind"], refId: string, label: string, color: string): OverlayBlock {
    const durationSec = kind === "quack" ? 0.8 : kind === "mouth" ? 1.2 : Math.min(3.0, beatSec() * 4);
    return { id: uid("o"), kind, refId, label, emoji: "", color, startSec: 0, durationSec };
  }

  /** Move and stretch the project's blocks to match `lanes`; blocks missing from it are removed. */
  function adopt(lanes: Lanes): void {
    const spans = new Map(LANES.flatMap((lane) => lanes[lane]).map((s) => [s.id, s]));
    project.bodyBlocks = project.bodyBlocks.flatMap((b) => {
      const span = spans.get(b.id);
      if (!span) return [];
      const clip = b.kind === "clip" ? library.bodyMetaMap.get(b.refId) : undefined;
      // A clip stretched beyond its recorded length repeats to fill the block.
      const stretched = clip && !clip.speedLocked && span.dur !== b.durationSec;
      const loop = stretched ? span.dur > clip.durationSec / b.speed : b.loop;
      return [{ ...b, startSec: span.start, durationSec: span.dur, loop }];
    });
    project.overlayBlocks = project.overlayBlocks.flatMap((o) => {
      const span = spans.get(o.id);
      return span ? [{ ...o, startSec: span.start, durationSec: span.dur }] : [];
    });
  }

  function arrange(lanes: Lanes, added: TimelineBlock | null = null): void {
    if (added) {
      if (isBodyBlock(added)) project.bodyBlocks.push(added);
      else project.overlayBlocks.push(added);
      selectedId = added.id;
    }
    adopt(lanes);
    commitEdit();
  }

  /** Every change to the dance ends here: recompile it, refresh the stage, remember one undo step. */
  function commitEdit(): void {
    const otherMusic = tuneMusic();
    recompile();
    restage(otherMusic);
    history.record({ danceNo, project });
    refreshUndoButtons();
  }

  /**
   * The music belongs to the dance: its song, or the built-in groove at its tempo and length, which also stands in for a
   * song that has not been opened in this session. True if it changed.
   */
  function tuneMusic(): boolean {
    const song = project.song ? music.useSong(project.song) : null;
    const next = song ?? music.useGroove(project.bpm, danceLengthSec(project));
    const changed = next !== musicInfo;
    musicInfo = next;
    musicChip.textContent = song
      ? `${song.name} (${song.durationSec.toFixed(0)}s)`
      : project.song ? `缺「${project.song}」` : next.name;
    musicChip.title = project.song && !song ? `这支舞配的是「${project.song}」，点左边选回这个文件；现在先用内置节拍` : musicChip.textContent;
    musicChip.classList.toggle("missing", project.song !== undefined && !song);
    btnDropSong.hidden = !project.song;
    return changed;
  }

  /** "+" and double-click on a library card. */
  function addBlock(blk: TimelineBlock): void {
    arrange(append(lanesOf(project), laneOf(blk), blk.id, blk.durationSec, playheadSec), blk);
    timeline.reveal(blk.id);
    showToast(`已加入「${blk.label}」`);
  }

  function removeBlocks(ids: readonly string[]): void {
    let lanes = lanesOf(project);
    for (const id of ids) lanes = remove(lanes, LANES.find((l) => lanes[l].some((s) => s.id === id))!, id);
    arrange(lanes);
  }

  function refreshUndoButtons(): void {
    (document.getElementById("btn-undo") as HTMLButtonElement).disabled = !history.canUndo;
    (document.getElementById("btn-redo") as HTMLButtonElement).disabled = !history.canRedo;
  }

  /**
   * Make `next` the open dance and bring every control in line with it. True if body moves had to be
   * pulled apart: dances saved by earlier versions may contain moves lying on top of each other.
   */
  function openProject(next: DanceProject, rewind: boolean): boolean {
    const resume = playing && !rewind;
    stopPlayback();
    project = next;
    const lanes = lanesOf(project);
    const body = untangle(lanes.body);
    adopt(withLane(lanes, "body", body));
    presetSelect.value = demoOf(project)?.id ?? "";
    bpmInput.value = String(project.bpm);
    btnLipSync.classList.toggle("active", project.autoLipSync);
    tuneMusic();
    const matchedPreset = demoOf(project);
    if (matchedPreset?.music && project.song === matchedPreset.music.name && !music.useSong(matchedPreset.music.name)) {
      void ensurePresetMusic(matchedPreset);
    }
    renderLibrary();
    recompile(rewind);
    restage(true);
    refreshUndoButtons();
    if (resume) startPlayback();
    return body.some((s, i) => s.start !== lanes.body[i].start);
  }

  /** Open another dance as an undoable step; the result is that of `openProject`. */
  function loadProject(next: DanceProject): boolean {
    boardNames.leave(danceNo, project.boardName);
    danceNo = ++dancesOpened;
    const pulledApart = openProject(next, true);
    history.record({ danceNo, project });
    refreshUndoButtons();
    return pulledApart;
  }

  function stepHistory(step: { danceNo: number; project: DanceProject } | null): void {
    if (!step) return;
    boardNames.leave(danceNo, project.boardName);
    danceNo = step.danceNo;
    openProject(boardNames.revive(danceNo, step.project), false);
  }

  /** The example a dance goes by; examples keep their title while they are being changed. */
  function demoOf({ title, boardName }: DanceProject) {
    return (
      DEMO_DANCE_PRESETS.find((p) => boardName !== undefined && p.id === boardName) ??
      DEMO_DANCE_PRESETS.find((p) => p.label.startsWith(`${title} (`))
    );
  }

  let pendingPresetMusic: Promise<void> = Promise.resolve();

  function syncPresetUrl(presetId: string): void {
    try {
      const url = new URL(window.location.href);
      url.searchParams.set("preset", presetId);
      url.searchParams.delete("dance");
      window.history.replaceState(null, "", url.toString());
    } catch {
      // Ignore restricted history environments
    }
  }

  function ensurePresetMusic(preset: DemoPresetMeta | undefined): Promise<void> {
    const spec = preset?.music;
    if (!spec) return Promise.resolve();
    if (music.useSong(spec.name)) {
      if (project.song === spec.name) {
        const changed = tuneMusic();
        recompile(false);
        restage(changed);
      }
      return Promise.resolve();
    }
    const task = (async () => {
      try {
        const url = new URL(spec.path, window.location.href);
        const res = await fetch(url.toString());
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const bytes = await res.arrayBuffer();
        await music.openSongBytes(spec.name, bytes, spec.bpm);
        if (project.song === spec.name) {
          const changed = tuneMusic();
          recompile(false);
          restage(changed);
        }
      } catch (err) {
        if (project.song === spec.name) {
          showToast(`预设配乐「${spec.name}」加载失败：${(err as Error).message}`, true, 4000);
        }
      }
    })();
    pendingPresetMusic = task;
    return task;
  }

  /** What files of this dance are called on the computer: its name on the board once it has one, otherwise its title. */
  function fileStem(): string {
    return project.boardName || (project.title || "miniduck_dance").replace(/[^\w\u4e00-\u9fa5-]+/g, "_");
  }

  // Render left action library
  const libraryList = document.getElementById("library-list")!;
  function renderLibrary(): void {
    libraryList.innerHTML = "";
    const addSection = (title: string, cards: HTMLElement[]) => {
      if (cards.length === 0) return;
      const lbl = document.createElement("div");
      lbl.className = "section-label";
      lbl.textContent = title;
      const grid = document.createElement("div");
      grid.className = "card-grid";
      cards.forEach((c) => grid.appendChild(c));
      libraryList.appendChild(lbl);
      libraryList.appendChild(grid);
    };

    const makeCard = (
      title: string,
      sub: string,
      color: string,
      newBlock: () => TimelineBlock,
      extra: { onAdd?: () => void; onDelete?: () => void } = {},
    ) => {
      const card = document.createElement("div");
      card.className = "move-card";
      card.style.setProperty("--card-accent", color);
      card.innerHTML = `
        <div class="move-card-top">
          <span class="move-name">${colorDot(color)}<span>${title}</span></span>
          <div style="display:flex;gap:3px;">
            ${extra.onDelete ? `<button class="card-del-btn" title="删除姿势">✕</button>` : ""}
            <button class="card-add-btn" title="添加到时间轴">＋</button>
          </div>
        </div>
        <div class="move-meta"><span>${sub}</span><span>拖到轨</span></div>
      `;
      const add = () => {
        extra.onAdd?.();
        addBlock(newBlock());
      };
      timeline.addSource(card, newBlock);
      card.addEventListener("dblclick", add);
      card.querySelector(".card-add-btn")!.addEventListener("click", (e) => {
        e.stopPropagation();
        add();
      });
      card.querySelector(".card-del-btn")?.addEventListener("click", (e) => {
        e.stopPropagation();
        extra.onDelete?.();
      });
      return card;
    };

    // My custom poses section
    if (activeCategory === "all" || activeCategory === "pose") {
      const poseCards = project.customPoses.map((p) =>
        makeCard(p.label, `自捏 · ${p.defaultBeats}拍`, p.color, () => newPose(p), {
          onDelete: () => {
            project.customPoses = project.customPoses.filter((x) => x.id !== p.id);
            renderLibrary();
            removeBlocks(project.bodyBlocks.filter((b) => b.kind === "pose" && b.refId === p.id).map((b) => b.id));
          },
        }),
      );
      addSection("我的自捏姿势", poseCards);
    }

    const catDefs: Array<{ key: string; title: string }> = [
      { key: "groove", title: "律动与站姿" },
      { key: "footwork", title: "步伐与走位" },
      { key: "trick", title: "酷炫大招（含前滚翻）" },
    ];
    for (const c of catDefs) {
      if (activeCategory !== "all" && activeCategory !== c.key) continue;
      const cards = library.bodyMetas
        .filter((m) => m.category === c.key)
        .map((m) =>
          makeCard(m.label, `${m.durationSec.toFixed(1)}s${m.speedLocked ? " · 原速" : ""}`, m.color, () => newClip(m)),
        );
      addSection(c.title, cards);
    }

    if (activeCategory === "all" || activeCategory === "overlay") {
      const emoCards = library.emotionMetas.map((m) =>
        makeCard(m.label, `头部叠加 · ${m.durationSec.toFixed(1)}s`, m.color, () =>
          newOverlay("emotion", m.id, m.label, m.color),
        ),
      );
      const quackCards = QUACK_CARDS.map((q) =>
        makeCard(`鸭叫·${q.label}`, "真实鸭叫+张嘴", "#c2410c", () => newOverlay("quack", q.tag, q.label, "#c2410c"), {
          onAdd: () => void audio.unlock().then(() => audio.play(q.tag, true)),
        }),
      );
      const mouthCard = makeCard("张嘴大唱", "控制嘴部舵机", "#db2777", () =>
        newOverlay("mouth", "open", "张嘴大唱", "#db2777"),
      );
      addSection("头颈表情与声音（可叠加）", [mouthCard, ...emoCards, ...quackCards]);
    }
  }

  // Build Custom Pose Builder UI ("自捏姿势")
  const posePresetsHost = document.getElementById("pose-presets")!;
  const poseSlidersHost = document.getElementById("pose-sliders")!;
  const expertGrid = document.getElementById("expert-joints-grid")!;
  const poseSliderInputs = new Map<keyof PoseSliders, { input: HTMLInputElement; valEl: HTMLElement }>();
  const expertInputs: HTMLInputElement[] = [];

  function syncPoseControlsFromState(): void {
    for (const def of POSE_SLIDER_DEFS) {
      const pair = poseSliderInputs.get(def.key);
      if (pair) {
        pair.input.value = String(poseSliders[def.key]);
        pair.valEl.textContent = poseSliders[def.key].toFixed(2);
      }
    }
    for (let i = 0; i < ACT_DIM; i++) {
      if (expertInputs[i]) expertInputs[i].value = String(poseOffsets[i]);
    }
  }

  for (const preset of FUN_POSE_PRESETS) {
    const btn = document.createElement("button");
    btn.className = "preset-chip";
    btn.innerHTML = `${colorDot(preset.color)}<span>${preset.label}</span>`;
    btn.addEventListener("click", () => {
      poseSliders = { ...preset.sliders };
      poseOffsets.fill(0);
      (document.getElementById("pose-name") as HTMLInputElement).value = preset.label;
      syncPoseControlsFromState();
      renderLivePose();
    });
    posePresetsHost.appendChild(btn);
  }

  for (const def of POSE_SLIDER_DEFS) {
    const row = document.createElement("div");
    row.className = "slider-row";
    row.innerHTML = `
      <div class="slider-head">
        <span>${def.title}</span>
        <span class="slider-val">0.00</span>
      </div>
      <input type="range" min="${def.min}" max="${def.max}" step="${def.step}" value="0" />
      <div class="slider-ends"><span>${def.left}</span><span>${def.right}</span></div>
    `;
    const input = row.querySelector("input")!;
    const valEl = row.querySelector(".slider-val") as HTMLElement;
    input.addEventListener("input", () => {
      poseSliders[def.key] = parseFloat(input.value);
      valEl.textContent = poseSliders[def.key].toFixed(2);
      renderLivePose();
    });
    poseSliderInputs.set(def.key, { input, valEl });
    poseSlidersHost.appendChild(row);
  }

  for (let i = 0; i < ACT_DIM; i++) {
    const item = document.createElement("div");
    item.className = "expert-item";
    item.innerHTML = `<span>${JOINT_LABELS_ZH[i]}</span><input type="range" min="-0.6" max="0.6" step="0.02" value="0" />`;
    const inp = item.querySelector("input")!;
    inp.addEventListener("input", () => {
      poseOffsets[i] = parseFloat(inp.value);
      renderLivePose();
    });
    expertInputs.push(inp);
    expertGrid.appendChild(item);
  }

  function renderLivePose(): void {
    const solved = solveCustomPose(poseSliders, poseOffsets, runner.hardware.joint_ranges, groundClearance);
    const { poses, projGravity } = runner.evalKinematics([0, 0, solved.rootZ], solved.rootQuat, solved.jointPos);
    scene.setBeatPulse(0.15);
    scene.sync(poses, solved.mouthOpen, projGravity, [0, 0, 0]);
  }

  // Side tabs switching
  const tabLib = document.getElementById("tab-library")!;
  const tabPose = document.getElementById("tab-pose")!;
  const paneLib = document.getElementById("pane-library")!;
  const panePose = document.getElementById("pane-pose")!;

  function setSideTab(tab: "library" | "pose"): void {
    activeSideTab = tab;
    tabLib.classList.toggle("active", tab === "library");
    tabPose.classList.toggle("active", tab === "pose");
    paneLib.classList.toggle("hidden", tab !== "library");
    panePose.classList.toggle("hidden", tab !== "pose");
    poseBanner.classList.toggle("show", tab === "pose");
    app.querySelector(".dance-app")!.classList.toggle("posing", tab === "pose");
    if (tab === "pose") {
      stopPlayback();
      scene.setFloorPath([], false);
      scene.resetCameraTracking();
      scene.setCameraPreset("front", [0, 0.12, 0]);
      renderLivePose();
    } else {
      recompile(false);
      renderCurrentPlayheadFrame();
    }
    updateStageBadge();
  }

  tabLib.addEventListener("click", () => setSideTab("library"));
  tabPose.addEventListener("click", () => setSideTab("pose"));
  document.getElementById("btn-pose-done")!.addEventListener("click", () => setSideTab("library"));

  document.getElementById("btn-pose-rand")!.addEventListener("click", () => {
    poseSliders = randomFunSliders();
    poseOffsets.fill(0);
    syncPoseControlsFromState();
    renderLivePose();
  });
  document.getElementById("btn-pose-mirror")!.addEventListener("click", () => {
    const mirrored = mirrorPoseInputs(poseSliders, poseOffsets);
    poseSliders = mirrored.sliders;
    poseOffsets = mirrored.jointOffsets;
    syncPoseControlsFromState();
    renderLivePose();
  });
  document.getElementById("btn-pose-reset")!.addEventListener("click", () => {
    poseSliders = { ...DEFAULT_SLIDERS };
    poseOffsets.fill(0);
    syncPoseControlsFromState();
    renderLivePose();
  });
  document.getElementById("btn-pose-grab")!.addEventListener("click", () => {
    const f = Math.min(compiled.frames - 1, Math.max(0, Math.round(playheadSec * DANCE_FPS)));
    poseSliders = { ...DEFAULT_SLIDERS, mouth: compiled.beakPos[f] };
    for (let i = 0; i < ACT_DIM; i++) {
      poseOffsets[i] = Math.max(-0.6, Math.min(0.6, compiled.jointPos[f * ACT_DIM + i] - CANONICAL_DEFAULT_POSE[i]));
    }
    syncPoseControlsFromState();
    renderLivePose();
    showToast("已抓取当前舞步姿势到捏姿势面板，可继续微调");
  });
  document.getElementById("btn-pose-save")!.addEventListener("click", () => {
    const nameInput = document.getElementById("pose-name") as HTMLInputElement;
    const beatsSel = document.getElementById("pose-beats") as HTMLSelectElement;
    const label = nameInput.value.trim() || `自捏姿势 ${project.customPoses.length + 1}`;
    const beats = parseInt(beatsSel.value, 10) || 4;
    const palette = ["#a855f7", "#ec4899", "#38bdf8", "#22c55e", "#f59e0b", "#14b8a6"];
    const color = palette[project.customPoses.length % palette.length];
    const spec = createCustomPoseSpec(
      uid("pose"),
      label,
      "",
      color,
      beats,
      poseSliders,
      poseOffsets,
      runner.hardware.joint_ranges,
      groundClearance,
    );
    project.customPoses.push(spec);
    renderLibrary();
    addBlock(newPose(spec));
    setSideTab("library");
  });

  // Category filter bar
  document.getElementById("cat-bar")!.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest("button[data-cat]") as HTMLButtonElement | null;
    if (!btn) return;
    activeCategory = btn.dataset.cat ?? "all";
    document.querySelectorAll("#cat-bar button").forEach((b) => b.classList.toggle("active", b === btn));
    renderLibrary();
  });

  // Selected block inspector
  const inspBox = document.getElementById("block-inspector")!;
  const inspName = document.getElementById("insp-name")!;
  const inspSpeedWrap = document.getElementById("insp-speed-wrap")!;
  const inspSpeed = document.getElementById("insp-speed") as HTMLInputElement;
  const inspSpeedVal = document.getElementById("insp-speed-val")!;
  const inspLoop = document.getElementById("insp-loop")!;

  function selectBlock(id: string | null): void {
    selectedId = id;
    timeline.markSelected(id);
    updateInspector();
  }

  function selectedBlock(): TimelineBlock | undefined {
    return [...project.bodyBlocks, ...project.overlayBlocks].find((b) => b.id === selectedId);
  }

  /** The selected block if its speed can be changed, i.e. a library clip that is not locked to real time. */
  function selectedClip(): { blk: BodyBlock; meta: BodyClipMeta } | null {
    const blk = project.bodyBlocks.find((b) => b.id === selectedId && b.kind === "clip");
    const meta = blk && library.bodyMetaMap.get(blk.refId);
    return blk && meta && !meta.speedLocked ? { blk, meta } : null;
  }

  function updateInspector(): void {
    const blk = selectedBlock();
    if (blk && !inspBox.classList.contains("show")) inspBox.closest(".tl-toolbar")!.scrollLeft = 0; // it is the first thing on a phone
    inspBox.classList.toggle("show", blk !== undefined);
    if (!blk) {
      selectedId = null;
      return;
    }
    inspName.textContent = blk.label;
    const clip = selectedClip();
    inspSpeedWrap.style.display = clip ? "inline" : "none";
    inspLoop.style.display = clip ? "inline-flex" : "none";
    if (!clip) return;
    inspSpeed.min = String(clip.meta.minSpeed);
    inspSpeed.max = String(clip.meta.maxSpeed);
    inspSpeed.value = String(clip.blk.speed);
    inspSpeedVal.textContent = `${clip.blk.speed.toFixed(2)}×`;
    inspLoop.classList.toggle("active", clip.blk.loop);
  }

  inspSpeed.addEventListener("input", () => {
    const clip = selectedClip();
    if (!clip) return;
    clip.blk.speed = parseFloat(inspSpeed.value);
    recompile();
  });
  // Dragging the slider previews every value; only the one it is left on is an undo step.
  inspSpeed.addEventListener("change", () => commitEdit());

  inspLoop.addEventListener("click", () => {
    const clip = selectedClip();
    if (!clip) return;
    clip.blk.loop = !clip.blk.loop;
    commitEdit();
  });

  document.getElementById("insp-dup")!.addEventListener("click", () => {
    const blk = selectedBlock();
    if (!blk) return;
    const copy = { ...blk, id: uid("b") };
    arrange(duplicate(lanesOf(project), laneOf(blk), blk.id, copy.id), copy);
    timeline.reveal(copy.id);
  });

  document.getElementById("insp-del")!.addEventListener("click", () => {
    if (selectedId) removeBlocks([selectedId]);
  });

  const inPhysics = () => previewMode === "physics" && runner.modelInfo !== null;

  /** Put the robot of the physics try-out on the choreography at frame `f`, ready to dance on from there. */
  function resetPhysics(f: number): void {
    physicsTake++;
    physicsTicks = 0;
    physicsFromSec = playheadSec;
    activePhysicsFell = physicsHasStepped = physicsUnsettled = false;
    physicsDriver = null;
    const { poses, projGravity } = runner.resetPhysicsToTrajectory(compiled, f);
    scene.sync(poses, compiled.beakPos[f], projGravity, [0, 0, 0]);
    updateStageBadge();
  }

  /**
   * Bring the stage and the sound in line with the playhead after a jump or an edit. With `jumped` unset the music plays on
   * where it is, except in the physics try-out: there every change starts a new take, and the song starts over with it.
   */
  function restage(jumped: boolean): void {
    if (inPhysics()) {
      const at = Math.min(compiled.frames - 1, Math.round(playheadSec * DANCE_FPS));
      // Paused, the stage shows the choreography at any moment; playing, a dedicated policy starts its move from the top.
      const f = playing ? launchFrame(compiled, at) : at;
      if (f !== at) playheadSec = f * DANCE_DT;
      resetPhysics(f);
      jumped = true;
    } else if (activeSideTab === "library") {
      renderCurrentPlayheadFrame();
    }
    const upcoming = compiled.soundCues.findIndex((c) => c.timeSec >= playheadSec);
    nextCue = upcoming < 0 ? compiled.soundCues.length : upcoming;
    if (playing && jumped) {
      audio.silence();
      startMusic(playheadSec);
    }
  }

  function startMusic(sec: number): void {
    music.start(sec);
    clock.start(sec, performance.now());
  }

  function scrubTo(sec: number): void {
    playheadSec = Math.max(0, Math.min(compiled.durationSec, sec));
    restage(true);
    updatePlayheadVisual();
  }

  function updatePlayheadVisual(): void {
    timeline.setPlayhead(playheadSec);
    transportTime.textContent = `${fmtTime(playheadSec)} / ${fmtTime(compiled.durationSec)}`;
    const bPos = Math.max(0, (playheadSec - project.beatOffsetSec) / beatSec());
    const bar = Math.floor(bPos / 4) + 1;
    const beatInBar = (Math.floor(bPos) % 4) + 1;
    transportBeat.textContent = `第 ${bar} 小节 · ${beatInBar} 拍`;
  }

  function renderCurrentPlayheadFrame(): void {
    const f = Math.min(compiled.frames - 1, Math.max(0, Math.round(playheadSec * DANCE_FPS)));
    const rp: [number, number, number] = [
      compiled.rootPos[f * 3],
      compiled.rootPos[f * 3 + 1],
      compiled.rootPos[f * 3 + 2],
    ];
    const rq: [number, number, number, number] = [
      compiled.rootQuat[f * 4],
      compiled.rootQuat[f * 4 + 1],
      compiled.rootQuat[f * 4 + 2],
      compiled.rootQuat[f * 4 + 3],
    ];
    const jp = compiled.jointPos.subarray(f * ACT_DIM, (f + 1) * ACT_DIM);
    const { poses, projGravity } = runner.evalKinematics(rp, rq, jp);
    scene.setBeatPulse(playing ? beatPulse(playheadSec) : 0.12);
    scene.sync(poses, compiled.beakPos[f], projGravity, [0, 0, 0]);
  }

  /** Glow of the ring under the duck: full on the beat, dying away until the next one. */
  function beatPulse(sec: number): number {
    return Math.exp(-Math.max(0, ((sec - project.beatOffsetSec) / beatSec()) % 1) * 6);
  }

  function startPlayback(): void {
    if (activeSideTab === "pose") setSideTab("library");
    void audio.unlock();
    void music.unlock();
    if (playheadSec >= compiled.durationSec - 0.05) {
      playheadSec = 0;
    }
    playing = true;
    restage(true);
    timeline.showPlayhead();
    btnPlay.innerHTML = ICONS.pause;
  }

  function stopPlayback(): void {
    playing = false;
    music.stop();
    audio.silence();
    btnPlay.innerHTML = ICONS.play;
  }

  // A page in the background is not drawn, while its music would play on.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) stopPlayback();
  });

  // Transport & mode buttons
  btnPlay.addEventListener("click", () => (playing ? stopPlayback() : startPlayback()));
  document.getElementById("btn-rewind")!.addEventListener("click", () => {
    stopPlayback();
    playheadSec = 0;
    scene.resetCameraTracking();
    restage(true);
    updatePlayheadVisual();
    timeline.showPlayhead();
  });

  const btnMute = document.getElementById("btn-mute")!;
  btnMute.addEventListener("click", () => {
    const next = !music.isMuted();
    music.setMuted(next);
    audio.setMuted(next);
    btnMute.innerHTML = next ? ICONS.volOff : ICONS.volOn;
  });

  const btnModeKin = document.getElementById("btn-mode-kin")!;
  const btnModePhys = document.getElementById("btn-mode-phys")!;
  const btnSkillMode = document.getElementById("btn-skill-mode") as HTMLButtonElement;
  const modelPicker = document.getElementById("model-picker") as HTMLInputElement;
  const btnLoadModel = document.getElementById("btn-load-model")!;

  function refreshModelButton(): void {
    if (runner.modelInfo) {
      btnLoadModel.classList.add("btn-physics-ready");
      btnLoadModel.innerHTML = runner.modelInfo.bundled
        ? `${ICONS.bolt} 内置 ${runner.modelInfo.name} · 换模型`
        : `${ICONS.bolt} 已载入: ${runner.modelInfo.name} (H=${runner.modelInfo.historyLen})`;
    } else if (library.manifest.defaultModel) {
      btnLoadModel.classList.add("btn-physics-ready");
      btnLoadModel.innerHTML = `${ICONS.bolt} 内置 ${library.manifest.defaultModel.name} · 换模型`;
    }
  }
  refreshModelButton();

  /** Who does the moves that have a policy of their own. Part of the dance: saved, undone and exported with it. */
  function skillMode(): SkillMode {
    return project.skillMode === "tracker" ? "tracker" : "dedicated";
  }

  function refreshSkillMode(): void {
    const dedicated = skillMode() === "dedicated";
    btnSkillMode.hidden = !project.bodyBlocks.some((b) => b.kind === "clip" && library.bodyMetaMap.get(b.refId)?.skill);
    btnSkillMode.classList.toggle("active", dedicated);
    btnSkillMode.textContent = `高难动作：${dedicated ? "专用策略" : "SuperMimic"}`;
  }

  function setSkillMode(mode: SkillMode): void {
    project.skillMode = mode;
    commitEdit();
  }

  btnSkillMode.addEventListener("click", () => setSkillMode(skillMode() === "dedicated" ? "tracker" : "dedicated"));

  let physicsComplete = false;
  async function ensurePhysicsWithUi(includeDefaultModel = true): Promise<boolean> {
    if (physicsComplete && (!includeDefaultModel || runner.modelInfo)) return true;
    try {
      await runner.ensurePhysicsReady(
        library.manifest.colMeshesPack,
        includeDefaultModel ? library.manifest.defaultModel : undefined,
        (msg) => {
          physicsLoadingMsg = msg;
          updateStageBadge();
        },
      );
      await runner.loadSkillPolicies(library.bodyMetas.flatMap((m) => m.skill ?? []));
      physicsComplete = true;
      physicsLoadingMsg = null;
      refreshModelButton();
      updateStageBadge();
      return true;
    } catch (err) {
      physicsLoadingMsg = null;
      updateStageBadge();
      showToast(`物理引擎加载失败：${(err as Error).message}（请再点一次重试）`, true, 4800);
      return false;
    }
  }

  let modeAsked = 0; // the engine may take seconds to arrive, and whatever was clicked last counts
  async function setPreviewMode(mode: "kinematic" | "physics"): Promise<void> {
    const asked = ++modeAsked;
    if (mode === "physics") {
      if (!runner.modelInfo && !library.manifest.defaultModel) {
        showToast("请先点击右上角「载入 SuperMimic 试跳」选择 .onnx 或 .mdp 策略文件", true, 3600);
        modelPicker.click();
        return;
      }
      if (!physicsComplete || !runner.modelInfo) {
        showToast("首次开启物理试跳，正在按需下载 200 Hz MuJoCo 与 SuperMimic 策略…", false, 3600);
        const ok = await ensurePhysicsWithUi(true);
        if (!ok || asked !== modeAsked) return;
      }
    }
    previewMode = mode;
    btnModeKin.classList.toggle("active", mode === "kinematic");
    btnModePhys.classList.toggle("active", mode === "physics");
    restage(true);
    updateStageBadge();
  }

  btnModeKin.addEventListener("click", () => {
    void setPreviewMode("kinematic");
  });
  btnModePhys.addEventListener("click", () => {
    void setPreviewMode("physics");
  });

  btnLoadModel.addEventListener("click", () => modelPicker.click());
  modelPicker.addEventListener("change", async () => {
    const file = modelPicker.files?.[0];
    modelPicker.value = "";
    if (!file) return;
    try {
      const ok = await ensurePhysicsWithUi(false);
      if (!ok) return;
      const bytes = new Uint8Array(await file.arrayBuffer());
      const info = await runner.loadSuperMimicModel(bytes, file.name, false);
      refreshModelButton();
      await setPreviewMode("physics");
      showToast(`SuperMimic 策略加载成功 (${info.format.toUpperCase()}, obs=${info.obsDim})，点播放即可真物理试跳！`);
    } catch (err) {
      showToast(`策略加载失败：${(err as Error).message}`, true, 4500);
    }
  });

  // Camera presets
  const btnCamChase = document.getElementById("btn-cam-chase")!;
  let chaseOn = true;
  btnCamChase.addEventListener("click", () => {
    chaseOn = !chaseOn;
    scene.setChaseCamera(chaseOn);
    btnCamChase.classList.toggle("active", chaseOn);
  });
  document.getElementById("btn-cam-front")!.addEventListener("click", () => scene.setCameraPreset("front"));
  document.getElementById("btn-cam-side")!.addEventListener("click", () => scene.setCameraPreset("side"));
  document.getElementById("btn-cam-top")!.addEventListener("click", () => scene.setCameraPreset("top"));

  // Music upload, BPM, Tap BPM, Snap, LipSync
  const musicPicker = document.getElementById("music-picker") as HTMLInputElement;
  document.getElementById("btn-upload-music")!.addEventListener("click", () => musicPicker.click());
  musicPicker.addEventListener("change", async () => {
    const file = musicPicker.files?.[0];
    musicPicker.value = "";
    if (!file) return;
    showToast(`正在读取「${file.name}」…`, false, 30000);
    try {
      const opened = await music.openSong(file);
      stopPlayback();
      const known = project.song === file.name; // a saved dance gets its song back: its tempo has been set already
      project.song = file.name;
      if (!known) project.bpm = opened.estimatedBpm;
      bpmInput.value = String(project.bpm);
      playheadSec = 0;
      commitEdit();
      showToast(known ? `已载入音乐「${file.name}」` : `已载入音乐「${file.name}」，估算 BPM = ${project.bpm}（可用敲拍微调）`);
    } catch (err) {
      showToast(`音频解码失败：${(err as Error).message}`, true, 4000);
    }
  });
  btnDropSong.addEventListener("click", () => {
    delete project.song;
    commitEdit();
    showToast("已换回内置节拍；点撤销可以找回刚才的歌");
  });

  function setTempo(bpm: number): void {
    project.bpm = bpm;
    bpmInput.value = String(bpm);
    commitEdit();
  }

  bpmInput.addEventListener("change", () => {
    setTempo(Math.max(60, Math.min(200, parseInt(bpmInput.value, 10) || 120)));
  });

  // Counting goes on in the background; the tempo is taken over once the tapping stops, as one undo step.
  const tapTempo = new TapTempo();
  let tapTimer = 0;
  document.getElementById("btn-tap-bpm")!.addEventListener("click", (e) => {
    const taps = tapTempo.tap(e.timeStamp);
    window.clearTimeout(tapTimer);
    if (taps < TAPS_NEEDED) {
      showToast(`跟着节拍再点 ${TAPS_NEEDED - taps} 下`, false, 2200);
      return;
    }
    const { bpm } = tapTempo;
    bpmInput.value = String(bpm);
    tapTimer = window.setTimeout(() => {
      setTempo(bpm);
      showToast(`敲拍定速：${bpm} BPM`, false, 1600);
    }, 900);
  });

  const btnSnap = document.getElementById("btn-snap")!;
  btnSnap.addEventListener("click", () => {
    timeline.magnet = !timeline.magnet;
    btnSnap.classList.toggle("active", timeline.magnet);
  });

  const btnLipSync = document.getElementById("btn-lipsync")!;
  btnLipSync.addEventListener("click", () => {
    project.autoLipSync = !project.autoLipSync;
    btnLipSync.classList.toggle("active", project.autoLipSync);
    commitEdit();
  });

  document.getElementById("btn-undo")!.addEventListener("click", () => stepHistory(history.undo()));
  document.getElementById("btn-redo")!.addEventListener("click", () => stepHistory(history.redo()));
  document.getElementById("btn-zoom-in")!.addEventListener("click", () => timeline.zoomBy(1.25));
  document.getElementById("btn-zoom-out")!.addEventListener("click", () => timeline.zoomBy(1 / 1.25));
  document.getElementById("btn-clear-all")!.addEventListener("click", () => {
    // What gets made from here on is another dance than the example it started from, and must not go by its name.
    const own = demoOf(project) ? { title: "我的舞", boardName: undefined } : {};
    loadProject({ ...project, ...own, bodyBlocks: [], overlayBlocks: [] });
    showToast("已清空轨道，可从左侧重新拖入动作卡片；点撤销可恢复");
  });

  // Preset switch, Save/Import JSON, Export SuperMimic .npz
  presetSelect.addEventListener("change", () => {
    const preset = findDancePreset(presetSelect.value);
    if (!preset) return;
    loadProject(preset.build(runner.hardware.joint_ranges, groundClearance));
    syncPresetUrl(preset.id);
    void ensurePresetMusic(preset);
    showToast(`已载入示例舞「${project.title}」，点播放试试！`);
  });

  document.getElementById("btn-save-json")!.addEventListener("click", () => {
    downloadBlob(JSON.stringify(project, null, 2) + "\n", `${fileStem()}.dance.json`, "application/json");
    showToast(`已保存舞谱，下次可直接打开继续编辑${project.song ? `；歌不存在舞谱里，留好「${project.song}」` : ""}`, false, 5000);
  });

  const jsonPicker = document.getElementById("json-picker") as HTMLInputElement;
  document.getElementById("btn-import-json")!.addEventListener("click", () => jsonPicker.click());
  jsonPicker.addEventListener("change", async () => {
    const file = jsonPicker.files?.[0];
    jsonPicker.value = "";
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text()) as DanceProject;
      const lists = [parsed.bodyBlocks, parsed.overlayBlocks, parsed.customPoses];
      const tempoOk = parsed.bpm >= 60 && parsed.bpm <= 200 && Number.isFinite(parsed.beatOffsetSec);
      if (parsed.version !== 1 || !lists.every(Array.isArray) || !tempoOk) {
        throw new Error("不是有效的 MiniDuck 舞谱 JSON");
      }
      const blocks = [...parsed.bodyBlocks, ...parsed.overlayBlocks];
      if (!blocks.every((b) => Number.isFinite(b.startSec) && b.durationSec > 0)) {
        throw new Error("舞谱里有动作缺少开始时间或时长");
      }
      const pulledApart = loadProject(parsed);
      const songMissing = project.song !== undefined && musicInfo.isDemo;
      const notes = [
        pulledApart ? "；重叠的身体动作已依次排开，后面的动作相应推后" : "",
        songMissing ? `；它配的是「${project.song}」，舞谱里不带歌，点「选本地音乐」选回来` : "",
      ].join("");
      showToast(`已载入舞谱「${project.title}」${notes}`, songMissing, notes ? 7000 : 3200);
    } catch (err) {
      showToast(`舞谱加载失败：${(err as Error).message}`, true, 4000);
    }
  });

  /** Sounds of the dance as the studio plays them, or null while it is muted. */
  function danceSound(): DanceSound | null {
    if (music.isMuted()) return null;
    const calls = compiled.soundCues.filter((c) => audio.has(c.tag));
    return {
      label: `${musicInfo.name}${calls.length > 0 ? ` + ${calls.length} 声鸭叫` : ""}`,
      endSec: Math.max(musicInfo.durationSec, ...calls.map((c) => c.timeSec + audio.longestSec(c.tag))),
      lostCalls: compiled.soundCues.length - calls.length,
    };
  }

  function renderMusic(plan: MusicPlan): Promise<Uint8Array> {
    return renderBoardMusic(plan, music.song, MUSIC_GAIN, (ctx) => {
      for (const cue of compiled.soundCues) audio.schedule(ctx, cue.tag, cue.timeSec);
    });
  }

  const exportDialog = new ExportDialog(app, {
    project: () => project,
    compile: () => compiled,
    loadSounds: () => audio.unlock(),
    sound: danceSound,
    renderMusic,
    save: downloadBlob,
    toast: showToast,
  });
  document.getElementById("btn-export")!.addEventListener("click", () => {
    stopPlayback();
    void exportDialog.open();
  });

  document.getElementById("btn-export-npz")!.addEventListener("click", () => {
    recompile(false);
    const bytes = serializeTrajectoryToNpz(compiled);
    downloadBlob(bytes, `${fileStem()}_50hz.npz`, "application/octet-stream");
    showToast(
      `已导出 SuperMimic 50 Hz 参考轨迹 (${compiled.frames} 帧，${(bytes.byteLength / 1024).toFixed(1)} KB)`,
      false,
      4200,
    );
  });

  // Keyboard shortcuts
  const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement && e.target.type !== "range";
  // A focused button is pressed when the space bar comes up again, which would undo what the shortcut has just done.
  window.addEventListener("keyup", (e) => {
    if (e.code === "Space" && !typing(e) && !exportDialog.isOpen) e.preventDefault();
  });
  window.addEventListener("keydown", (e) => {
    if (typing(e) || timeline.dragging || exportDialog.isOpen) return;
    if (e.ctrlKey || e.metaKey) {
      if (e.code !== "KeyZ" && e.code !== "KeyY") return;
      e.preventDefault();
      stepHistory(e.code === "KeyY" || e.shiftKey ? history.redo() : history.undo());
    } else if (e.code === "Space") {
      e.preventDefault();
      if (e.repeat) return;
      if (playing) stopPlayback();
      else startPlayback();
    } else if ((e.code === "Delete" || e.code === "Backspace") && selectedId) {
      e.preventDefault();
      removeBlocks([selectedId]);
    }
  });

  /** Time spent on ticks of the physics try-out for one picture, and how far it may fall behind before the song waits. */
  const TICK_BUDGET_MS = 60;
  const MAX_LAG_TICKS = 12;

  /** Play the duck calls that are due. They go by the music, as they do in the file the robot plays. */
  function playCues(sec: number): void {
    for (; nextCue < compiled.soundCues.length && compiled.soundCues[nextCue].timeSec <= sec; nextCue++) {
      const { tag, timeSec } = compiled.soundCues[nextCue];
      if (!audio.awake && sec - timeSec < 0.5) return; // the first thing in the dance, and the sound card is still waking up
      audio.play(tag, true);
    }
  }

  /** One picture of the physics try-out, `sec` being where the music is. */
  async function playPhysics(sec: number): Promise<void> {
    const due = Math.floor((sec - physicsFromSec) * DANCE_FPS + 1e-6);
    const begun = performance.now();
    let m: Awaited<ReturnType<typeof runner.stepPhysicsTrack>> | null = null;
    while (playing && physicsTicks < due && performance.now() - begun < TICK_BUDGET_MS) {
      const take = physicsTake;
      m = await runner.stepPhysicsTrack(compiled);
      if (take !== physicsTake) return;
      physicsTicks++;
      physicsHasStepped = true;
      physicsDriver = m.driver;
      if (!m.driver) lastPhysicsRmse = m.jointRmseDeg;
      // The runner keeps the dance clock: it waits at the end of a dedicated move that lands late, the music does not.
      playheadSec = m.nextFrame * DANCE_DT;
      if (m.fallen) {
        activePhysicsFell = true;
        showToast(`跳到 ${playheadSec.toFixed(1)} 秒摔倒了；真机摔倒时会停下舞和音乐，再自己起身`, true, 5000);
      } else if (m.handOver === "unsettled") {
        physicsUnsettled = true;
        showToast(`专用策略 ${m.driver} 做完未站稳，舞在这里停下；真机此时回到站立`, true, 5000);
      }
      if (m.fallen || m.handOver === "unsettled" || m.handOver === "done") stopPlayback();
    }
    scene.setBeatPulse(beatPulse(sec));
    if (m) scene.sync(m.poses, m.mouth, m.projGravity, [0, 0, 0]);
    else scene.draw();
    // This computer cannot keep up: hold the song back rather than let it run away from the dance.
    if (playing && due - physicsTicks > MAX_LAG_TICKS) startMusic(physicsFromSec + physicsTicks * DANCE_DT);
  }

  // Main animation loop
  async function frameLoop(nowMs: number): Promise<void> {
    if (activeSideTab === "pose") {
      renderLivePose();
    } else if (playing) {
      const sec = clock.tick(nowMs, music.songSec(), music.waking);
      playCues(sec);
      if (inPhysics()) {
        await playPhysics(sec);
        updateStageBadge();
      } else {
        playheadSec = Math.min(sec, compiled.durationSec);
        if (sec >= compiled.durationSec) stopPlayback();
        renderCurrentPlayheadFrame();
      }
      updatePlayheadVisual();
      timeline.followPlayhead();
    } else if (inPhysics()) {
      scene.draw(); // the try-out rests; the camera can still be moved
    } else if (!timeline.dragging) {
      // While a block is being dragged the paused stage cannot change, so the frame time goes to the timeline.
      renderCurrentPlayheadFrame();
    }

    requestAnimationFrame((t) => {
      void frameLoop(t);
    });
  }

  // Initial render
  bpmInput.value = String(project.bpm);
  btnLipSync.classList.toggle("active", project.autoLipSync);
  tuneMusic();
  renderLibrary();
  recompile(true);
  refreshUndoButtons();
  scene.setCameraPreset("front", [0, 0.12, 0]);
  renderCurrentPlayheadFrame();
  bootMask.classList.add("hidden");
  if (initialResolution.missing) {
    const knownIds = DEMO_DANCE_PRESETS.map((p) => p.id).join("、");
    showToast(`未找到预设「${initialResolution.requested}」，已打开默认示例（可用：${knownIds}）`, true, 5000);
  } else if (initialPreset.music) {
    void ensurePresetMusic(initialPreset);
  }

  // Expose deterministic test API for automated E2E verification
  (window as unknown as Record<string, unknown>).__MINIDUCK_DANCE__ = {
    getProject: () => project,
    getModelInfo: () => runner.modelInfo,
    isPhysicsReady: () => runner.isPhysicsReady(),
    ensurePhysicsReady: () => ensurePhysicsWithUi(true),
    getCompiledMeta: () => ({
      fps: compiled.fps,
      frames: compiled.frames,
      durationSec: compiled.durationSec,
      soundCues: compiled.soundCues.length,
      transitions: compiled.transitionFrames.length,
    }),
    /** Where dance, physics take and song are right now, in seconds of the timeline; null for a song that is not sounding. */
    getClocks: () => ({
      playing,
      dance: playheadSec,
      physics: physicsFromSec + physicsTicks * DANCE_DT,
      song: music.songSec(),
      calling: audio.calling,
    }),
    setSideTab,
    setPreviewMode,
    setSkillMode,
    loadPreset: (presetId: string) => {
      const preset = findDancePreset(presetId);
      if (!preset) throw new Error(`Unknown preset: ${presetId}`);
      loadProject(preset.build(runner.hardware.joint_ranges, groundClearance));
      void ensurePresetMusic(preset);
      return { title: project.title, frames: compiled.frames, durationSec: compiled.durationSec };
    },
    waitForMusic: () => pendingPresetMusic,
    listPresets: () => DEMO_DANCE_PRESETS.map((p) => ({ id: p.id, label: p.label, hasMusic: Boolean(p.music) })),
    setPlayheadSec: (sec: number) => {
      stopPlayback();
      playheadSec = Math.max(0, Math.min(compiled.durationSec, sec));
      renderCurrentPlayheadFrame();
      updatePlayheadVisual();
    },
    applyPosePreset: (idx: number) => {
      const p = FUN_POSE_PRESETS[idx];
      if (!p) return;
      poseSliders = { ...p.sliders };
      poseOffsets.fill(0);
      syncPoseControlsFromState();
      renderLivePose();
    },
    /** `maxLeanErrDeg` covers the frames from `leanFrom` on, to look at one move alone. */
    runPhysicsRollout: async (maxFrames?: number, startFrame = 0, leanFrom = startFrame) => {
      stopPlayback();
      const ok = await ensurePhysicsWithUi(true);
      if (!ok || !runner.modelInfo) throw new Error("Failed to initialize SuperMimic physics");
      await setPreviewMode("physics");
      const total = Math.min(compiled.frames, maxFrames ?? compiled.frames);
      resetPhysics(startFrame);
      // Moves done by dedicated policies: dance frames at both hand-overs and how far the robot turned in between.
      const skills: Array<{ policy: string; fromFrame: number; toFrame: number; turnedDeg: number }> = [];
      let yawBefore = 0;
      let ticks = 0;
      let tracked = 0;
      let rmseSum = 0;
      let maxRmse = 0;
      let fallFrames = 0;
      let firstFallFrame = -1;
      let postRollMaxHeadYaw = 0;
      let postRollMaxHeadRoll = 0;
      let maxLeanErr = 0;
      let lastM = null as Awaited<ReturnType<typeof runner.stepPhysicsTrack>> | null;
      for (let f = startFrame; f < total; ) {
        const m = await runner.stepPhysicsTrack(compiled);
        if (m.handOver === "unsettled") physicsUnsettled = true;
        if (m.handOver === "unsettled" || m.handOver === "done") break;
        const yaw = yawOfUpright(m.poses.trunk_base.quat);
        if (m.handOver === "toSkill") {
          skills.push({ policy: m.driver!, fromFrame: m.frame, toFrame: -1, turnedDeg: 0 });
          yawBefore = yaw;
        } else if (m.handOver === "toTracker") {
          const turned = Math.atan2(Math.sin(yaw - yawBefore), Math.cos(yaw - yawBefore));
          Object.assign(skills.at(-1)!, { toFrame: m.frame, turnedDeg: Number(((turned * 180) / Math.PI).toFixed(1)) });
        }
        lastM = m;
        ticks++;
        if (!m.driver) {
          tracked++;
          rmseSum += m.jointRmseDeg;
          if (m.jointRmseDeg > maxRmse) maxRmse = m.jointRmseDeg;
        }
        if (m.frame >= leanFrom) maxLeanErr = Math.max(maxLeanErr, Math.abs(m.leanErrDeg));
        if (m.fallen) {
          fallFrames++;
          if (firstFallFrame < 0) firstFallFrame = m.frame;
        }
        if (m.frame >= 610 && m.frame < 640) {
          postRollMaxHeadYaw = Math.max(postRollMaxHeadYaw, Math.abs(m.headYawDeg));
          postRollMaxHeadRoll = Math.max(postRollMaxHeadRoll, Math.abs(m.headRollDeg));
        }
        f = m.nextFrame;
      }
      playheadSec = (lastM?.frame ?? startFrame) * DANCE_DT;
      physicsHasStepped = true;
      activePhysicsFell = fallFrames > 0;
      if (lastM) {
        physicsDriver = lastM.driver;
        if (!lastM.driver) lastPhysicsRmse = lastM.jointRmseDeg;
        scene.sync(lastM.poses, lastM.mouth, lastM.projGravity, [0, 0, 0]);
      }
      updateStageBadge();
      updatePlayheadVisual();
      return {
        framesStepped: ticks,
        skills,
        settled: !physicsUnsettled,
        meanJointRmseDeg: Number((rmseSum / Math.max(1, tracked)).toFixed(2)),
        maxJointRmseDeg: Number(maxRmse.toFixed(2)),
        fallFrames,
        firstFallFrame,
        postRollMaxHeadYawDeg: Number(postRollMaxHeadYaw.toFixed(2)),
        postRollMaxHeadRollDeg: Number(postRollMaxHeadRoll.toFixed(2)),
        finalHeadingErrDeg: lastM ? Number(lastM.headingErrDeg.toFixed(2)) : 0,
        maxLeanErrDeg: Number(maxLeanErr.toFixed(2)),
        finalRootZ: lastM ? Number(lastM.rootPos[2].toFixed(4)) : 0,
        finalProjGz: lastM ? Number(lastM.projGravity[2].toFixed(3)) : 0,
      };
    },
    exportNpzBytes: () => Array.from(serializeTrajectoryToNpz(compiled)),
    exportMdmBytes: () => Array.from(serializeTrajectoryToMdm(compiled, project.boardName ?? suggestBoardName(project.title)).bytes),
    exportMusicBytes: async () => {
      await audio.unlock();
      const sound = danceSound();
      return sound ? Array.from(await renderMusic(planMusic(compiled.durationSec, sound.endSec))) : [];
    },
    jointNames: CANONICAL_JOINT_NAMES,
  };

  requestAnimationFrame((t) => {
    void frameLoop(t);
  });
}

void bootstrap();
