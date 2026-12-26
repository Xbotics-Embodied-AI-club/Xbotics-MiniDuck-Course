import "./style.css";
import QRCode from "qrcode";
import { DuckAudioPlayer } from "./audio/duckAudio";
import { MiniDuckScene } from "./render/duckScene";
import { MAX_HEAD, MAX_VY, MAX_WZ, stickToVx } from "./sim/firmwareController";
import { readLocalMdp } from "./sim/localMdp";
import {
  type HttpRpcRequest,
  PyduckSimBridge,
} from "./sim/pyduckBridge";
import {
  buildPyduckSimWsUrl,
  buildRemotePageUrl,
  buildRemoteWsUrl,
  getRoomFromUrl,
  probeRelaySupport,
  type RemoteStatusPacket,
  type RemoteWireMessage,
} from "./sim/remoteLink";
import { MiniDuckSimEngine } from "./sim/simEngine";
import {
  CTRL_DT,
  type PolicyCoreSlot,
  type RemoteInputState,
  type RobotStateMode,
  type SoundTag,
} from "./sim/types";
import { MiniDuckOscilloscope } from "./ui/oscilloscope";
const STATE_NAMES: Record<RobotStateMode, string> = {
  STANDING: "站立",
  WALKING: "行走",
  SITTING: "坐下",
  RISING_UP: "起立中",
  SKILL: "技能动作",
  CUSTOM_POLICY: "自定义策略",
  FALLEN: "倒地卸力",
  RECOVERING: "自动起身",
  LIMP: "已卸力",
};

/** What to do to see a policy of one's own at work. */
const HOW_TO_TRY: Record<PolicyCoreSlot, string> = {
  standup: "现在就是它在站；点「仰卧起身测试」看它爬起来",
  "velstand-flat": "按住 W 前进，Q / E 转向",
  sitstand: "点「坐下 (J)」，再点「起立 (K)」",
  "ground-pick": "点「捡东西 (1)」",
  "ball-kick": "点「踢球 (2)」",
  roulade: "点「前滚翻 (3)」",
};

const SOUND_BUTTONS: Array<{ tag: SoundTag; label: string }> = [
  { tag: "greet", label: "问候" },
  { tag: "chirp", label: "短鸣" },
  { tag: "coo", label: "咕咕" },
  { tag: "inquire", label: "询问" },
  { tag: "peck", label: "啄击" },
  { tag: "alarm", label: "警报" },
  { tag: "wheee", label: "滑翔" },
];

async function bootstrap(): Promise<void> {
  const app = document.getElementById("app")!;
  app.innerHTML = `
    <div class="boot-mask" id="boot-mask">
      <div class="boot-title">MiniDuck 网页实时仿真器</div>
      <div class="boot-stage" id="boot-stage">初始化中…</div>
    </div>
    <div class="layout">
      <header class="topbar">
        <div class="brand">
          <span>MiniDuck 仿真台</span>
          <span class="status-pill" id="status-pill">加载中</span>
          <span id="policy-badge" class="policy-badge">出厂 6 技能</span>
        </div>
        <div class="metrics-strip">
          <span id="metric-hz">50.0 Hz</span>
          <span id="metric-vbus">6.00 V</span>
          <span id="metric-torque">力矩 0%</span>
        </div>
        <div class="top-actions">
          <input id="file-picker" type="file" multiple accept=".mdp,.onnx,.json" style="display:none" />
          <a href="./dance.html" class="mini-select" style="text-decoration:none;background:#1e3a5f;border-color:#38bdf8;color:#e0f2fe;font-weight:600;">舞蹈编舞台</a>
          <button id="btn-pyduck" class="btn-phone">pyduck 接口</button>
          <button id="btn-phone" class="btn-phone">手机遥控</button>
          <button id="btn-upload" class="primary">载入本地 .mdp / .onnx</button>
          <button id="btn-mute">声音: 开</button>
          <button id="btn-reset">站立复位 (R)</button>
          <button id="btn-prone">仰卧起身测试</button>
        </div>
      </header>

      <main class="workspace">
        <section class="viewport-pane">
          <div class="canvas-host" id="canvas-host">
            <div class="hud-top-left">
              <button id="btn-chase" class="active">跟随视角</button>
              <button id="btn-vectors" class="active">3D 重力/速度矢量</button>
              <button id="btn-ball">放球到脚前</button>
            </div>
            <div class="hud-toast" id="hud-toast"></div>
          </div>

          <div class="control-dock">
            <div class="dock-row local-row" id="local-row" hidden>
              <span class="dock-label">本地策略</span>
              <div class="dock-row" id="local-files"><button id="btn-factory">切回出厂 6 技能</button></div>
            </div>
            <div class="dock-row">
              <span class="dock-label">真机动作</span>
              <button id="btn-sit">坐下 (J)</button>
              <button id="btn-stand">起立 (K)</button>
              <button id="btn-pick" data-skill="ground-pick">捡东西 (1)</button>
              <button id="btn-kick" data-skill="ball-kick">踢球 (2)</button>
              <button id="btn-roll" data-skill="roulade">前滚翻 (3)</button>
              <button id="btn-mouth">张嘴 (M)</button>
              <button id="btn-limp">卸力 (L)</button>
              <button id="btn-stop" class="danger">■ 急停 (Space)</button>
            </div>
            <div class="dock-row">
              <span class="dock-label">真机鸭叫</span>
              <span id="sound-pad" style="display:flex;flex-wrap:wrap;gap:5px;"></span>
            </div>
            <div class="key-hints">
              <span><kbd>W</kbd><kbd>S</kbd> 前后</span>
              <span><kbd>A</kbd><kbd>D</kbd> 左右平移</span>
              <span><kbd>Q</kbd><kbd>E</kbd> 左右转向</span>
              <span><kbd>↑</kbd><kbd>↓</kbd><kbd>←</kbd><kbd>→</kbd> 转头</span>
              <span><kbd>G</kbd> 叫一声</span>
              <span><kbd>Shift</kbd> + 左键拖机身 推倒扰动</span>
            </div>
          </div>
        </section>
        <aside class="scope-pane" id="scope-pane"></aside>
      </main>
    </div>
    <div class="drop-overlay" id="drop-overlay">
      <div>松开鼠标，用你训练的策略试跑</div>
      <div class="drop-kinds">
        <b>.mdp</b><span>机器人用的策略文件：换掉它对应的动作，其余动作不变</span>
        <b>.onnx</b><span>单独一份，或带上配套的 .json：整只鸭子都由它控制</span>
      </div>
    </div>
    <div class="qr-modal" id="qr-modal">
      <div class="qr-card">
        <div class="qr-head">
          <span>手机连网遥控（真机同款界面）</span>
          <button id="qr-close" class="mini-btn">关闭</button>
        </div>
        <div class="qr-sub" id="qr-sub">手机扫码或打开下方链接，即可像连真机热点一样用双摇杆遥控当前仿真台：</div>
        <div class="qr-box" id="qr-box"></div>
        <div class="qr-url-row">
          <input id="qr-url" type="text" readonly />
          <button id="qr-copy" class="primary">复制</button>
          <a id="qr-open" target="_blank" rel="noopener">新窗口打开</a>
        </div>
        <div class="qr-status" id="qr-status">正在检测中继服务…</div>
      </div>
    </div>
    <div class="qr-modal" id="pyduck-modal">
      <div class="qr-card">
        <div class="qr-head">
          <span>pyduck Python 上位机连接</span>
          <button id="pyduck-close" class="mini-btn">关闭</button>
        </div>
        <div class="qr-sub" id="pyduck-sub">把代码里真机 IP 换成下方地址，即可用同一套 <code>pyduck</code> 脚本无感控制当前仿真台（站立/行走/ToF/事件/调参/自定义 .mdp 策略）：</div>
        <div class="qr-url-row">
          <input id="pyduck-cmd" type="text" readonly />
          <button id="pyduck-copy" class="primary">复制</button>
        </div>
        <div class="qr-status" id="pyduck-status">正在检测中继服务…</div>
      </div>
    </div>
  `;
  const bootMask = document.getElementById("boot-mask")!;
  const bootStage = document.getElementById("boot-stage")!;
  const statusPill = document.getElementById("status-pill")!;
  const policyBadge = document.getElementById("policy-badge")!;
  const metricHz = document.getElementById("metric-hz")!;
  const metricVbus = document.getElementById("metric-vbus")!;
  const metricTorque = document.getElementById("metric-torque")!;
  const hudToast = document.getElementById("hud-toast")!;
  const dropOverlay = document.getElementById("drop-overlay")!;

  let toastTimer: number | null = null;
  function showToast(msg: string, level: "info" | "warn" | "error" = "info", ms = 6000): void {
    hudToast.textContent = msg;
    hudToast.className = `hud-toast show ${level}`;
    if (toastTimer !== null) window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => hudToast.classList.remove("show"), ms);
  }

  const sim = new MiniDuckSimEngine();
  const audio = new DuckAudioPlayer();
  const scene = new MiniDuckScene(document.getElementById("canvas-host")!);
  const scope = new MiniDuckOscilloscope(document.getElementById("scope-pane")!);

  try {
    bootStage.textContent = "并行加载三维外观、物理模型、6 个出厂策略与 27 段鸭叫…";
    await Promise.all([
      sim.init((stage) => {
        bootStage.textContent = stage;
      }),
      scene.loadVisualAssets(),
      audio.preload().catch(() => {}), // it can be driven without its voice
    ]);
  } catch (err) {
    bootStage.textContent = `启动失败：${(err as Error).message}`;
    bootStage.style.color = "#f87171";
    console.error(err);
    return;
  }

  bootMask.classList.add("hidden");
  scene.setGrabCallback((pos) => sim.setGrabTarget(pos));

  // Unlock browser Web Audio on first user interaction and greet like real boot!
  let greeted = false;
  const unlockAudio = () => {
    void audio.unlock().then(() => {
      if (!greeted) {
        greeted = true;
        audio.play("greet", true);
      }
    });
  };
  window.addEventListener("pointerdown", unlockAudio, { passive: true });
  window.addEventListener("keydown", unlockAudio, { passive: true });

  // Remote input state (aligned with firmware page_remote.h)
  const keys = new Set<string>();
  const remote: RemoteInputState = {
    vxTarget: 0,
    vyTarget: 0,
    wzTarget: 0,
    headPitchTarget: 0,
    headYawTarget: 0,
    sitRequested: false,
    mouthRequested: false,
    limpRequested: false,
    pendingSkillSlot: null,
  };

  function syncKeyboardTargets(): void {
    remote.vxTarget = stickToVx((keys.has("w") ? 1 : 0) - (keys.has("s") ? 1 : 0));
    remote.vyTarget = ((keys.has("a") ? 1 : 0) - (keys.has("d") ? 1 : 0)) * MAX_VY;
    remote.wzTarget = ((keys.has("q") ? 1 : 0) - (keys.has("e") ? 1 : 0)) * MAX_WZ;
    remote.headPitchTarget =
      ((keys.has("arrowdown") ? 1 : 0) - (keys.has("arrowup") ? 1 : 0)) * MAX_HEAD;
    remote.headYawTarget =
      ((keys.has("arrowleft") ? 1 : 0) - (keys.has("arrowright") ? 1 : 0)) * MAX_HEAD;
  }

  function triggerSkill(slot: string): void {
    if (sim.getCustomSlot()) {
      showToast("当前正在运行本地自定义策略，点击「切回出厂 6 技能」后可使用内置技能", "warn");
      return;
    }
    remote.sitRequested = false;
    remote.mouthRequested = false;
    if (slot === "ball-kick") {
      sim.spawnBallInFrontOfDuck();
    }
    remote.pendingSkillSlot = slot;
  }

  // Sound pad buttons (mirrors firmware page_sound.h)
  const soundPad = document.getElementById("sound-pad")!;
  for (const s of SOUND_BUTTONS) {
    const btn = document.createElement("button");
    btn.textContent = s.label;
    btn.addEventListener("click", () => {
      void audio.unlock().then(() => audio.play(s.tag, true));
    });
    soundPad.appendChild(btn);
  }

  // Action buttons
  const btnSit = document.getElementById("btn-sit") as HTMLButtonElement;
  const btnStand = document.getElementById("btn-stand") as HTMLButtonElement;
  const btnMouth = document.getElementById("btn-mouth") as HTMLButtonElement;
  const btnLimp = document.getElementById("btn-limp") as HTMLButtonElement;
  const btnStop = document.getElementById("btn-stop") as HTMLButtonElement;
  const btnReset = document.getElementById("btn-reset") as HTMLButtonElement;
  const btnProne = document.getElementById("btn-prone") as HTMLButtonElement;
  const btnMute = document.getElementById("btn-mute") as HTMLButtonElement;
  const btnChase = document.getElementById("btn-chase") as HTMLButtonElement;
  const btnVectors = document.getElementById("btn-vectors") as HTMLButtonElement;
  const btnBall = document.getElementById("btn-ball") as HTMLButtonElement;
  const btnPyduck = document.getElementById("btn-pyduck") as HTMLButtonElement;
  const btnPhone = document.getElementById("btn-phone") as HTMLButtonElement;
  const btnUpload = document.getElementById("btn-upload") as HTMLButtonElement;
  const btnFactory = document.getElementById("btn-factory") as HTMLButtonElement;
  const filePicker = document.getElementById("file-picker") as HTMLInputElement;
  const localRow = document.getElementById("local-row")!;
  const localFiles = document.getElementById("local-files")!;
  const qrModal = document.getElementById("qr-modal")!;
  const qrSubEl = document.getElementById("qr-sub")!;
  const qrBox = document.getElementById("qr-box")!;
  const qrUrlInput = document.getElementById("qr-url") as HTMLInputElement;
  const qrCopyBtn = document.getElementById("qr-copy") as HTMLButtonElement;
  const qrOpenLink = document.getElementById("qr-open") as HTMLAnchorElement;
  const qrCloseBtn = document.getElementById("qr-close") as HTMLButtonElement;
  const qrStatusEl = document.getElementById("qr-status")!;
  const pyduckModal = document.getElementById("pyduck-modal")!;
  const pyduckSubEl = document.getElementById("pyduck-sub")!;
  const pyduckCmdInput = document.getElementById("pyduck-cmd") as HTMLInputElement;
  const pyduckCopyBtn = document.getElementById("pyduck-copy") as HTMLButtonElement;
  const pyduckCloseBtn = document.getElementById("pyduck-close") as HTMLButtonElement;
  const pyduckStatusEl = document.getElementById("pyduck-status")!;
  const skillButtons = Array.from(
    document.querySelectorAll<HTMLButtonElement>("[data-skill]"),
  );

  // Phone remote & pyduck WebSocket bridges (only available when served by serve.py / serve.mjs)
  const LOCAL_SERVE_CMD = "uv run python web_sim/scripts/serve.py";
  const room = getRoomFromUrl();
  const remoteUrl = buildRemotePageUrl(room);
  let relayAvailable: boolean | null = null;

  btnPhone.addEventListener("click", () => qrModal.classList.add("show"));
  qrCloseBtn.addEventListener("click", () => qrModal.classList.remove("show"));
  qrModal.addEventListener("click", (e) => {
    if (e.target === qrModal) qrModal.classList.remove("show");
  });
  qrCopyBtn.addEventListener("click", () => {
    void navigator.clipboard?.writeText(qrUrlInput.value);
    qrCopyBtn.textContent = "已复制";
    window.setTimeout(() => {
      qrCopyBtn.textContent = "复制";
    }, 1500);
  });

  let phoneWs: WebSocket | null = null;
  let phoneConnectedCount = 0;
  let phoneLastCmdMs = 0;
  let phoneActiveMotion = false;
  let phoneWsFailures = 0;

  function updatePhoneUi(): void {
    if (relayAvailable === false) {
      btnPhone.classList.remove("connected");
      btnPhone.classList.add("static-only");
      btnPhone.textContent = "手机遥控 (仅本机)";
      qrBox.style.display = "none";
      qrOpenLink.style.display = "none";
      qrSubEl.innerHTML =
        "当前是<strong>纯静态在线页面</strong>（无 WebSocket 中继），不支持手机扫码遥控。请在学员仓根目录启动本机仿真服务后，浏览器打开 <code>http://127.0.0.1:4173/</code> 再扫码：";
      qrUrlInput.value = LOCAL_SERVE_CMD;
      qrStatusEl.textContent = "在线纯静态版支持键盘 / 鼠标 / 拖入本地 .mdp、.onnx 试跑";
      qrStatusEl.className = "qr-status warn";
      return;
    }
    btnPhone.classList.remove("static-only");
    if (phoneConnectedCount > 0) {
      btnPhone.classList.add("connected");
      btnPhone.textContent = `手机已连 (${phoneConnectedCount})`;
      qrStatusEl.textContent = `已连接 ${phoneConnectedCount} 台手机遥控器，双摇杆实时生效中`;
      qrStatusEl.className = "qr-status online";
    } else {
      btnPhone.classList.remove("connected");
      btnPhone.textContent = "手机遥控";
      qrStatusEl.textContent =
        relayAvailable === true ? "等待手机扫码或打开链接…" : "正在检测中继服务…";
      qrStatusEl.className = "qr-status";
    }
  }
  function connectPhoneRelay(): void {
    // Stop retrying silently on pure static hosts without /ws/remote
    if (phoneWsFailures >= 3) return;
    let sock: WebSocket;
    try {
      sock = new WebSocket(buildRemoteWsUrl("sim", room));
    } catch {
      return;
    }
    phoneWs = sock;
    sock.onopen = () => {
      phoneWsFailures = 0;
    };
    sock.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as RemoteWireMessage;
        if (msg.type === "peers") {
          const prev = phoneConnectedCount;
          phoneConnectedCount = msg.controllers;
          if (prev === 0 && phoneConnectedCount > 0) {
            showToast("手机遥控器已连接，可直接用手机双摇杆控制小鸭子", "info", 3500);
            audio.play("greet", true);
          } else if (prev > 0 && phoneConnectedCount === 0) {
            phoneActiveMotion = false;
            if (keys.size === 0) syncKeyboardTargets();
          }
          updatePhoneUi();
        } else if (msg.type === "cmd") {
          phoneLastCmdMs = performance.now();
          const hasPhoneInput =
            Math.abs(msg.vx) > 1e-4 ||
            Math.abs(msg.vy) > 1e-4 ||
            Math.abs(msg.wz) > 1e-4 ||
            Math.abs(msg.headPitch) > 1e-4 ||
            Math.abs(msg.headYaw) > 1e-4;
          if (keys.size === 0 || hasPhoneInput) {
            remote.vxTarget = msg.vx;
            remote.vyTarget = msg.vy;
            remote.wzTarget = msg.wz;
            remote.headPitchTarget = msg.headPitch;
            remote.headYawTarget = msg.headYaw;
            phoneActiveMotion = hasPhoneInput;
          }
          if (typeof msg.sit === "boolean") remote.sitRequested = msg.sit;
          if (typeof msg.mouth === "boolean") remote.mouthRequested = msg.mouth;
          if (msg.hardStop) {
            keys.clear();
            remote.vxTarget = 0;
            remote.vyTarget = 0;
            remote.wzTarget = 0;
            phoneActiveMotion = false;
            sim.hardStop();
          }
          if (msg.limpOp === "limp") {
            remote.limpRequested = true;
            sim.hardStop();
          } else if (msg.limpOp === "start") {
            remote.limpRequested = false;
          }
          if (msg.skill) {
            triggerSkill(msg.skill);
          }
          if (msg.sound) {
            void audio.unlock().then(() => audio.play(msg.sound!, true));
          }
        }
      } catch {
        // Ignore malformed frame
      }
    };
    sock.onclose = () => {
      if (phoneWs === sock) phoneWs = null;
      phoneConnectedCount = 0;
      phoneActiveMotion = false;
      updatePhoneUi();
      phoneWsFailures++;
      if (phoneWsFailures < 3) {
        window.setTimeout(connectPhoneRelay, 2500);
      }
    };
    sock.onerror = () => {
      sock.close();
    };
  }
  // pyduck firmware-compatible binary + HTTP RPC bridge over /ws/pyduck
  const isDefaultLocalSim =
    (window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost") &&
    window.location.port === "4173" &&
    room === "default";
  const pyduckConnectArg = isDefaultLocalSim
    ? '"sim"'
    : `"${window.location.origin}${room !== "default" ? `?room=${room}` : ""}"`;
  const pyduckSnippet = `pyduck.Duck.connect(${pyduckConnectArg})`;

  btnPyduck.addEventListener("click", () => pyduckModal.classList.add("show"));
  pyduckCloseBtn.addEventListener("click", () => pyduckModal.classList.remove("show"));
  pyduckModal.addEventListener("click", (e) => {
    if (e.target === pyduckModal) pyduckModal.classList.remove("show");
  });
  pyduckCopyBtn.addEventListener("click", () => {
    void navigator.clipboard?.writeText(pyduckCmdInput.value);
    pyduckCopyBtn.textContent = "已复制";
    window.setTimeout(() => {
      pyduckCopyBtn.textContent = "复制";
    }, 1500);
  });

  const pyduckBridge = new PyduckSimBridge(
    {
      getHardwareId: () => sim.hardware.hardware_id,
      getSimTimeMs: () => sim.getSimTimeMs(),
      getFirmware: () => sim.getFirmware(),
      getSnapshot: () => sim.lastSnapshot,
      getHeadImu: () => sim.getHeadImu(),
      measureTof: () => sim.measureTof(),
      getServoDiagnosticsData: () => sim.getServoDiagnosticsData(),
      hardStop: () => sim.hardStop(),
      reset: (mode = "standing") => sim.reset(mode),
      registerMdpPolicy: (slot, mdp, cfg) => sim.registerMdpPolicy(slot, mdp, cfg),
      unregisterMdpPolicy: (slot) => sim.unregisterMdpPolicy(slot),
      playSound: (tag) => {
        void audio.unlock().then(() => audio.play(tag, true));
      },
      onSkillRequested: (slot) => {
        if (slot === "ball-kick") sim.spawnBallInFrontOfDuck();
      },
      onToast: (msg, level = "info") => showToast(msg, level, 4500),
    },
    remote,
  );

  let pyduckWs: WebSocket | null = null;
  let pyduckConnectedCount = 0;
  let pyduckWsFailures = 0;

  function updatePyduckUi(): void {
    if (relayAvailable === false) {
      btnPyduck.classList.remove("connected");
      btnPyduck.classList.add("static-only");
      btnPyduck.textContent = "pyduck (仅本机)";
      pyduckSubEl.innerHTML =
        '当前是<strong>纯静态在线页面</strong>（无 WebSocket / HTTP 中继），无法直连 <code>pyduck</code>。请在学员仓根目录运行下方命令启动本机仿真台，打开 <code>http://127.0.0.1:4173/</code> 后即可 <code>Duck.connect("sim")</code>：';
      pyduckCmdInput.value = LOCAL_SERVE_CMD;
      pyduckStatusEl.textContent = "在线纯静态版不支持 pyduck 中继 · 请先启动本机 serve.py";
      pyduckStatusEl.className = "qr-status warn";
      return;
    }
    btnPyduck.classList.remove("static-only");
    if (pyduckConnectedCount > 0) {
      btnPyduck.classList.add("connected");
      btnPyduck.textContent = `pyduck 已连 (${pyduckConnectedCount})`;
      pyduckStatusEl.textContent = `已连接 ${pyduckConnectedCount} 个 pyduck Python 客户端，仿真台实时响应中`;
      pyduckStatusEl.className = "qr-status online";
    } else {
      btnPyduck.classList.remove("connected");
      btnPyduck.textContent = "pyduck 接口";
      pyduckStatusEl.textContent =
        relayAvailable === true
          ? `等待 pyduck 客户端连接（房间: ${room}）…`
          : "正在检测中继服务…";
      pyduckStatusEl.className = "qr-status";
    }
  }

  function enableRelayUi(): void {
    qrBox.style.display = "";
    qrOpenLink.style.display = "";
    qrSubEl.textContent = "手机扫码或打开下方链接，即可像连真机热点一样用双摇杆遥控当前仿真台：";
    qrUrlInput.value = remoteUrl;
    qrOpenLink.href = remoteUrl;
    void QRCode.toString(remoteUrl, {
      type: "svg",
      margin: 1,
      width: 220,
      color: { dark: "#0f172a", light: "#ffffff" },
    }).then((svg) => {
      qrBox.innerHTML = svg;
    });
    pyduckSubEl.innerHTML =
      "把代码里真机 IP 换成下方地址，即可用同一套 <code>pyduck</code> 脚本无感控制当前仿真台（站立/行走/ToF/事件/调参/自定义 .mdp 策略）：";
    pyduckCmdInput.value = pyduckSnippet;
  }
  updatePhoneUi();
  updatePyduckUi();
  function connectPyduckRelay(): void {
    if (pyduckWsFailures >= 3) return;
    let sock: WebSocket;
    try {
      sock = new WebSocket(buildPyduckSimWsUrl(room));
    } catch {
      return;
    }
    sock.binaryType = "arraybuffer";
    pyduckWs = sock;
    sock.onopen = () => {
      pyduckWsFailures = 0;
    };
    sock.onmessage = (ev) => {
      if (ev.data instanceof ArrayBuffer) {
        if (ev.data.byteLength < 4) return;
        const view = new DataView(ev.data);
        const clientId = view.getUint32(0, true);
        const payload = new Uint8Array(ev.data, 4);
        const reply = pyduckBridge.handleBinaryPacket(payload, performance.now());
        if (reply && sock.readyState === WebSocket.OPEN) {
          const framed = new Uint8Array(4 + reply.byteLength);
          new DataView(framed.buffer).setUint32(0, clientId, true);
          framed.set(reply, 4);
          sock.send(framed);
        }
        return;
      }
      if (typeof ev.data === "string") {
        try {
          const msg = JSON.parse(ev.data) as
            | { type: "pyduck_peers"; clients: number }
            | ({ type: "http_rpc" } & HttpRpcRequest);
          if (msg.type === "pyduck_peers") {
            const prev = pyduckConnectedCount;
            pyduckConnectedCount = msg.clients;
            if (prev === 0 && pyduckConnectedCount > 0) {
              showToast("pyduck Python 客户端已连接，可直接用 SDK 控制仿真台", "info", 3500);
              audio.play("greet", true);
            }
            updatePyduckUi();
          } else if (msg.type === "http_rpc") {
            const resp = pyduckBridge.handleHttpRpc(msg);
            if (sock.readyState === WebSocket.OPEN) {
              sock.send(
                JSON.stringify({
                  type: "http_rpc_resp",
                  id: msg.id,
                  status: resp.status,
                  body: resp.body,
                }),
              );
            }
          }
        } catch {
          // Ignore malformed relay control frame
        }
      }
    };
    sock.onclose = () => {
      if (pyduckWs === sock) pyduckWs = null;
      pyduckConnectedCount = 0;
      updatePyduckUi();
      pyduckWsFailures++;
      if (pyduckWsFailures < 3) {
        window.setTimeout(connectPyduckRelay, 2500);
      }
    };
    sock.onerror = () => {
      sock.close();
    };
  }
  void probeRelaySupport(room).then((available) => {
    relayAvailable = available;
    if (available) {
      enableRelayUi();
      updatePhoneUi();
      updatePyduckUi();
      connectPhoneRelay();
      connectPyduckRelay();
    } else {
      updatePhoneUi();
      updatePyduckUi();
    }
  });
  btnSit.addEventListener("click", () => {
    remote.sitRequested = true;
    keys.clear();
    syncKeyboardTargets();
  });
  btnStand.addEventListener("click", () => {
    remote.sitRequested = false;
  });
  btnMouth.addEventListener("click", () => {
    remote.mouthRequested = !remote.mouthRequested;
  });
  btnLimp.addEventListener("click", () => {
    remote.limpRequested = !remote.limpRequested;
    if (remote.limpRequested) {
      keys.clear();
      syncKeyboardTargets();
      sim.hardStop();
    }
  });
  btnStop.addEventListener("click", () => {
    keys.clear();
    syncKeyboardTargets();
    sim.hardStop();
  });
  btnReset.addEventListener("click", () => {
    keys.clear();
    syncKeyboardTargets();
    remote.sitRequested = false;
    remote.mouthRequested = false;
    remote.limpRequested = false;
    remote.pendingSkillSlot = null;
    sim.reset("standing");
    audio.play("greet", true);
  });
  btnProne.addEventListener("click", () => {
    keys.clear();
    syncKeyboardTargets();
    remote.sitRequested = false;
    remote.mouthRequested = false;
    remote.limpRequested = false;
    remote.pendingSkillSlot = null;
    sim.reset("prone");
    audio.play("alarm", true);
  });
  btnMute.addEventListener("click", () => {
    const next = !audio.isMuted();
    audio.setMuted(next);
    btnMute.textContent = next ? "声音: 关" : "声音: 开";
  });

  let chaseOn = true;
  btnChase.addEventListener("click", () => {
    chaseOn = !chaseOn;
    scene.setChaseCamera(chaseOn);
    btnChase.classList.toggle("active", chaseOn);
  });
  let vectorsOn = true;
  btnVectors.addEventListener("click", () => {
    vectorsOn = !vectorsOn;
    scene.setShowVectors(vectorsOn);
    btnVectors.classList.toggle("active", vectorsOn);
  });
  btnBall.addEventListener("click", () => {
    sim.spawnBallInFrontOfDuck();
    showToast("已将球摆放在右脚前方，点击「踢球 (2)」触发踢球动作", "info", 3000);
  });
  for (const b of skillButtons) {
    b.addEventListener("click", () => triggerSkill(b.dataset.skill!));
  }

  // Local policies, dropped on the page or picked: `.mdp` files each take over one move, an .onnx (+ optional .json) all
  async function handleFiles(fileList: FileList | File[]): Promise<void> {
    const files = Array.from(fileList);
    const ending = (ext: string) => files.filter((f) => f.name.toLowerCase().endsWith(ext));
    const [onnxFile] = ending(".onnx");
    const [jsonFile] = ending(".json");
    const mdpFiles = ending(".mdp");
    if (!onnxFile && mdpFiles.length === 0) {
      showToast("请拖入 .mdp 或 .onnx 策略文件（.onnx 可同时附带配套的 .json 策略配置文件）", "error");
      return;
    }
    try {
      if (onnxFile) await loadOnnx(onnxFile, jsonFile);
      else await loadMdps(mdpFiles);
      showLocalPolicies();
      keys.clear();
      syncKeyboardTargets();
      remote.sitRequested = false;
      remote.limpRequested = false;
      audio.play("greet", true);
    } catch (err) {
      showToast(`策略加载失败：${(err as Error).message}`, "error", 9000);
    }
  }

  async function loadOnnx(onnxFile: File, jsonFile?: File): Promise<void> {
    const onnxBytes = new Uint8Array(await onnxFile.arrayBuffer());
    const jsonText = jsonFile ? await jsonFile.text() : undefined;
    const res = await sim.loadCustomPolicy(onnxBytes, onnxFile.name, jsonText);
    const note =
      res.warnings.length > 0
        ? `已加载自定义策略「${res.config.name}」\n提示：${res.warnings.join("；")}`
        : `已加载自定义策略「${res.config.name}」（${jsonFile ? "与配套 JSON 校验一致" : "参数取自 .onnx 内嵌的说明"}）`;
    showToast(note, res.warnings.length > 0 ? "warn" : "info", 7000);
  }

  async function loadMdps(files: File[]): Promise<void> {
    // Read all of them first: one bad file, and the duck stays as it is.
    const policies = await Promise.all(
      files.map(async (f) => {
        try {
          return readLocalMdp(new Uint8Array(await f.arrayBuffer()), f.name);
        } catch (err) {
          throw new Error(`${f.name}：${(err as Error).message}`);
        }
      }),
    );
    const notes = policies.map((policy) => {
      sim.loadLocalMdp(policy);
      const { move } = sim.getLocalFiles().get(policy.slot)!;
      return policy.recognized
        ? `「${move}」换成了 ${policy.fileName}。${HOW_TO_TRY[policy.slot]}`
        : `看不出 ${policy.fileName} 是哪个动作的策略，先当「${move}」试。${HOW_TO_TRY[policy.slot]}\n`
          + "不对的话，在文件名里写上 standup、sitstand、ground-pick、ball-kick 或 roulade 再拖进来";
    });
    const foreign = policies.filter((p) => p.mdp.hardwareId !== sim.hardware.hardware_id);
    for (const { fileName, mdp } of foreign) {
      notes.push(`${fileName} 是给 ${mdp.hardwareId} 训练的，${sim.hardware.hardware_id} 的机器人会拒收；这里照样试跑`);
    }
    const doubtful = foreign.length > 0 || policies.some((p) => !p.recognized);
    showToast(notes.join("\n"), doubtful ? "warn" : "info", 9000);
  }

  /** Which moves are done by the user's own files; the chip of the one at work lights up in `frame`. */
  function showLocalPolicies(): void {
    const chips = [...sim.getLocalFiles()].map(([slot, { move, fileName }]) => {
      const chip = document.createElement("span");
      chip.className = "local-chip";
      chip.dataset.slot = slot;
      chip.textContent = `${move}：${fileName}`;
      return chip;
    });
    localFiles.replaceChildren(...chips, btnFactory);
    localRow.hidden = chips.length === 0;
  }

  btnUpload.addEventListener("click", () => filePicker.click());
  filePicker.addEventListener("change", () => {
    if (filePicker.files && filePicker.files.length > 0) {
      void handleFiles(filePicker.files);
      filePicker.value = "";
    }
  });
  btnFactory.addEventListener("click", () => {
    sim.useFactoryPolicies();
    showLocalPolicies();
    showToast("已切回真机出厂 6 技能模式", "info", 3000);
    audio.play("chirp", true);
  });

  // Files can be let go anywhere on the page: where nobody takes them, the browser leaves the page to open them.
  let dragDepth = 0;
  const bringsFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
  window.addEventListener("dragenter", (e) => {
    if (!bringsFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    dropOverlay.classList.add("show");
  });
  window.addEventListener("dragover", (e) => {
    if (bringsFiles(e)) e.preventDefault();
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropOverlay.classList.remove("show");
  });
  window.addEventListener("drop", (e) => {
    if (!bringsFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    dropOverlay.classList.remove("show");
    if (e.dataTransfer?.files?.length) {
      void handleFiles(e.dataTransfer.files);
    }
  });

  // Keyboard bindings matching real robot page_remote.h + remote_control.py
  window.addEventListener("keydown", (e) => {
    if (
      e.target instanceof HTMLInputElement ||
      e.target instanceof HTMLSelectElement ||
      e.target instanceof HTMLTextAreaElement
    ) {
      return;
    }
    const k = e.key.toLowerCase();
    if (
      ["w", "s", "a", "d", "q", "e", "arrowup", "arrowdown", "arrowleft", "arrowright", " "].includes(k)
    ) {
      e.preventDefault();
    }
    if (k === " ") {
      keys.clear();
      syncKeyboardTargets();
      sim.hardStop();
      return;
    }
    if (!e.repeat) {
      if (k === "j") {
        remote.sitRequested = true;
      } else if (k === "k") {
        remote.sitRequested = false;
      } else if (k === "1") {
        triggerSkill("ground-pick");
      } else if (k === "2") {
        triggerSkill("ball-kick");
      } else if (k === "3") {
        triggerSkill("roulade");
      } else if (k === "m") {
        remote.mouthRequested = !remote.mouthRequested;
      } else if (k === "l") {
        remote.limpRequested = !remote.limpRequested;
        if (remote.limpRequested) sim.hardStop();
      } else if (k === "r") {
        btnReset.click();
      } else if (k === "g") {
        const quacks: SoundTag[] = ["chirp", "coo", "greet", "inquire", "peck"];
        audio.play(quacks[Math.floor(Math.random() * quacks.length)], true);
      }
    }
    keys.add(k);
    syncKeyboardTargets();
  });

  window.addEventListener("keyup", (e) => {
    const k = e.key.toLowerCase();
    keys.delete(k);
    syncKeyboardTargets();
  });

  window.addEventListener("blur", () => {
    keys.clear();
    syncKeyboardTargets();
    sim.hardStop();
  });

  // Expose minimal verification hook for Playwright acceptance & desktop parity checks
  let loopPaused = false;
  (window as unknown as Record<string, unknown>).__MINIDUCK_SIM__ = {
    getState: () => sim.lastSnapshot,
    getTrunkPos: () => sim.getTrunkWorldPos(),
    triggerSkill,
    reset: (m: "standing" | "prone") => sim.reset(m),
    useFactoryPolicies: () => sim.useFactoryPolicies(),
    loadCustomPolicy: (bytes: Uint8Array, name: string, jsonText?: string) =>
      sim.loadCustomPolicy(bytes, name, jsonText),
    runDeterministicCheck: async (steps: number) => {
      loopPaused = true;
      await new Promise((r) => setTimeout(r, 60));
      sim.reset("standing");
      // The desktop viewer plays the policy at its trained scale, the firmware stands at 0.8 of it.
      const firmware = sim.getFirmware();
      const { stand_scale: standScale } = firmware.getTune();
      firmware.setTune({ stand_scale: 1.0 });
      const zeroRemote: RemoteInputState = {
        vxTarget: 0,
        vyTarget: 0,
        wzTarget: 0,
        headPitchTarget: 0,
        headYawTarget: 0,
        sitRequested: false,
        mouthRequested: false,
        limpRequested: false,
        pendingSkillSlot: null,
      };
      const trace: Array<{
        step: number;
        obs: number[];
        jointPos: number[];
        jointTarget: number[];
        trunkPos: [number, number, number];
        busVoltage: number;
      }> = [];
      for (let i = 0; i < steps; i++) {
        const r = await sim.stepControl(zeroRemote);
        if (r) {
          trace.push({
            step: i,
            obs: Array.from(r.snapshot.obs),
            jointPos: Array.from(r.snapshot.jointPos),
            jointTarget: Array.from(r.snapshot.jointTarget),
            trunkPos: sim.getTrunkWorldPos(),
            busVoltage: r.snapshot.busVoltage,
          });
        }
      }
      firmware.setTune({ stand_scale: standScale });
      sim.reset("standing");
      loopPaused = false;
      return trace;
    },
  };

  // Fixed-rate 50 Hz control loop + 60 FPS render + 30 FPS oscilloscope update
  let lastWall = performance.now();
  let accumS = 0;
  let stepCounter = 0;
  let hzWindowStart = lastWall;
  let lastScopeDraw = 0;
  let lastPhoneStatusSent = 0;
  let lastRafWall = performance.now();

  // Keep 50 Hz physics stepping when a pyduck script runs while browser tab is in background
  window.setInterval(() => {
    const now = performance.now();
    pyduckBridge.tickWatchdog(now);
    if (!loopPaused && pyduckConnectedCount > 0 && now - lastRafWall > 60) {
      void sim.stepControl(remote).then((res) => {
        remote.pendingSkillSlot = null;
        if (res) {
          stepCounter++;
          for (const tag of res.sounds) audio.play(tag);
        }
      });
    }
  }, 20);

  async function frame(now: number): Promise<void> {
    lastRafWall = now;
    const dt = Math.min((now - lastWall) / 1000, 0.1);
    lastWall = now;
    pyduckBridge.tickWatchdog(now);
    // 500 ms phone watchdog matching real firmware Wi-Fi timeout
    if (
      phoneActiveMotion &&
      !pyduckBridge.isDcmdActive() &&
      now - phoneLastCmdMs > 500 &&
      keys.size === 0
    ) {
      remote.vxTarget = 0;
      remote.vyTarget = 0;
      remote.wzTarget = 0;
      remote.headPitchTarget = 0;
      remote.headYawTarget = 0;
      phoneActiveMotion = false;
    }
    if (!loopPaused) {
      accumS += dt;
      let stepsThisFrame = 0;
      while (accumS >= CTRL_DT && stepsThisFrame < 5) {
        accumS -= CTRL_DT;
        stepsThisFrame++;
        const res = await sim.stepControl(remote);
        remote.pendingSkillSlot = null;
        if (res) {
          stepCounter++;
          for (const tag of res.sounds) audio.play(tag);
        }
      }
    }
    const snap = sim.lastSnapshot;
    const poses = sim.readBodyPoses();
    if (snap) {
      scene.sync(poses, snap.mouthOpen, snap.projGravity, snap.cmdVel);

      // Update status HUD
      statusPill.textContent = STATE_NAMES[snap.state] ?? snap.state;
      statusPill.className =
        "status-pill" +
        (snap.state === "FALLEN" || snap.state === "LIMP"
          ? " danger"
          : snap.state === "RECOVERING" || snap.state === "SKILL"
            ? " warn"
            : snap.state === "CUSTOM_POLICY"
              ? " custom"
              : "");
      policyBadge.textContent = `当前策略：${snap.activeLabel}`;
      metricVbus.textContent = `${snap.busVoltage.toFixed(2)} V`;
      metricTorque.textContent = `峰值力矩 ${Math.round(snap.maxTorqueRatio * 100)}%`;

      btnSit.classList.toggle("on-purple", snap.state === "SITTING");
      btnMouth.classList.toggle("on-amber", snap.mouthOpen);
      btnMouth.textContent = snap.mouthOpen ? "闭嘴 (M)" : "张嘴 (M)";
      btnLimp.textContent = snap.state === "LIMP" ? "启动 (L)" : "卸力 (L)";
      btnLimp.classList.toggle("primary", snap.state === "LIMP");

      for (const chip of localFiles.querySelectorAll<HTMLElement>(".local-chip")) {
        chip.classList.toggle("on", chip.dataset.slot === snap.activeSlot);
      }

      const canSkill = snap.state === "STANDING";
      for (const b of skillButtons) b.disabled = !canSkill;

      if (now - lastScopeDraw >= 33) {
        lastScopeDraw = now;
        scope.update(sim.ring, snap);
      }
      if (
        phoneWs &&
        phoneWs.readyState === WebSocket.OPEN &&
        phoneConnectedCount > 0 &&
        now - lastPhoneStatusSent >= 200
      ) {
        lastPhoneStatusSent = now;
        const pkt: RemoteStatusPacket = {
          type: "status",
          state: snap.state,
          activeSlot: snap.activeSlot,
          activeLabel: snap.activeLabel,
          busVoltage: snap.busVoltage,
          mouthOpen: snap.mouthOpen,
          sitting: snap.state === "SITTING",
          limp: snap.state === "LIMP",
          eulerDeg: [snap.eulerDeg[0], snap.eulerDeg[1]],
        };
        phoneWs.send(JSON.stringify(pkt));
      }
    }
    if (now - hzWindowStart >= 1000) {
      const hz = (stepCounter * 1000) / (now - hzWindowStart);
      metricHz.textContent = `${hz.toFixed(1)} Hz`;
      stepCounter = 0;
      hzWindowStart = now;
    }

    requestAnimationFrame((t) => void frame(t));
  }

  requestAnimationFrame((t) => void frame(t));
}

void bootstrap();
