import { MAX_HEAD, MAX_VY, MAX_WZ, stickToVx, TWIST_DEADZONE } from "./sim/firmwareController";
import {
  buildRemoteWsUrl,
  getRoomFromUrl,
  probeRelaySupport,
  type RemoteCmdPacket,
  type RemoteStatusPacket,
  type RemoteWireMessage,
} from "./sim/remoteLink";
import type { RobotStateMode, SoundTag } from "./sim/types";

// Exact same visual styling and layout as firmware/lib/comm/src/web/pages/page_remote.h
const STYLE = `
:root{
  --bg:#0b1016;--card:#131c27;--card2:#0e151e;--bd:#223142;--bd2:#324861;
  --txt:#edf2f7;--mut:#8fa4ba;--dim:#607489;
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{
  margin:0;padding:0;height:100%;height:100dvh;overflow:hidden;
  background:radial-gradient(120% 80% at 50% 0%,#131e2c 0%,var(--bg) 62%);
  background-color:var(--bg);color:var(--txt);
  font-family:system-ui,-apple-system,"PingFang SC","Segoe UI","Microsoft YaHei",sans-serif;
  -webkit-font-smoothing:antialiased;
  touch-action:none;user-select:none;-webkit-user-select:none;
}
#wrap{
  height:100%;max-width:960px;margin:0 auto;
  padding:max(8px,env(safe-area-inset-top)) max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));
  gap:8px;display:grid;
  grid-template-columns:1fr 1fr;grid-template-rows:auto 1fr 54px auto;
  grid-template-areas:"status status" "joy head" "strafe strafe" "acts acts";
}
#status{
  grid-area:status;font-size:13px;background:var(--card);border:1px solid var(--bd);border-radius:11px;
  padding:7px 11px;display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:4px 8px;
}
.st-left{display:flex;align-items:center;gap:8px;font-weight:600;color:#e6f0fa;font-variant-numeric:tabular-nums}
#dot{width:9px;height:9px;border-radius:50%;background:#ef4444;display:inline-block;flex-shrink:0;box-shadow:0 0 0 3px rgba(239,68,68,.18)}
#dot.online{background:#34d399;box-shadow:0 0 0 3px rgba(52,211,153,.2),0 0 10px rgba(52,211,153,.6)}
#dot.wait{background:#f59e0b;box-shadow:0 0 0 3px rgba(245,158,11,.2)}
#why{font-size:12px;color:#fbbf24;font-weight:500}
#joy{grid-area:joy}
#head{grid-area:head}
.pad{
  position:relative;min-height:0;min-width:0;border:1px solid var(--bd2);border-radius:18px;
  background:radial-gradient(circle at 50% 50%,rgba(56,152,236,.10) 0%,rgba(14,21,30,.96) 72%),var(--card2);
  box-shadow:inset 0 2px 14px rgba(0,0,0,.45);
  overflow:hidden;
}
.pad .tag{
  position:absolute;top:8px;left:11px;z-index:2;
  font-size:12px;font-weight:600;letter-spacing:.04em;color:var(--mut);pointer-events:none;
}
.pad .ring{
  position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);border-radius:50%;pointer-events:none;
  border:1.5px solid rgba(110,165,220,.26);
  background:linear-gradient(to right,transparent calc(50% - .5px),rgba(110,165,220,.14) 50%,transparent calc(50% + .5px)),
    linear-gradient(to bottom,transparent calc(50% - .5px),rgba(110,165,220,.14) 50%,transparent calc(50% + .5px));
  transition:border-color .12s,box-shadow .12s;
}
.pad .ring i{
  position:absolute;left:50%;top:50%;width:50%;height:50%;transform:translate(-50%,-50%);
  border-radius:50%;border:1px dashed rgba(110,165,220,.18);
}
.pad.on .ring{border-color:rgba(56,152,236,.58);box-shadow:0 0 24px rgba(56,152,236,.16)}
.knob{
  position:absolute;width:58px;height:58px;border-radius:50%;left:50%;top:50%;z-index:3;
  background:radial-gradient(circle at 35% 30%,#68b9ff 0%,#2979c7 52%,#164b82 100%);
  border:2px solid rgba(164,216,255,.55);
  transform:translate(-50%,-50%);pointer-events:none;
  box-shadow:0 5px 16px rgba(0,0,0,.55),0 0 14px rgba(56,152,236,.32);
}
.pad.on .knob{border-color:#bfe3ff;box-shadow:0 6px 20px rgba(0,0,0,.6),0 0 22px rgba(56,152,236,.55)}
#strafe{
  grid-area:strafe;position:relative;border:1px solid var(--bd2);border-radius:14px;
  background:linear-gradient(180deg,#0f1722,#0c121b);box-shadow:inset 0 2px 10px rgba(0,0,0,.45);
  overflow:hidden;
}
#strafe .tag{
  position:absolute;top:5px;left:10px;z-index:2;
  font-size:11px;font-weight:600;color:var(--dim);pointer-events:none;
}
#strafe::before{
  content:"";position:absolute;left:18px;right:18px;top:50%;height:4px;border-radius:2px;
  background:#1c2938;transform:translateY(-50%);pointer-events:none;
}
#strafe::after{
  content:"";position:absolute;left:50%;top:22%;bottom:22%;width:2px;
  background:#3a506b;transform:translateX(-1px);pointer-events:none;
}
.sknob{
  position:absolute;width:62px;height:32px;border-radius:10px;left:50%;top:50%;z-index:3;
  background:linear-gradient(180deg,#4ea6f4,#1d68b0);border:1.5px solid rgba(164,216,255,.5);
  transform:translate(-50%,-50%);pointer-events:none;
  box-shadow:0 4px 12px rgba(0,0,0,.5),0 0 12px rgba(56,152,236,.28);
}
#strafe.on .sknob{border-color:#bfe3ff;box-shadow:0 4px 14px rgba(0,0,0,.6),0 0 18px rgba(56,152,236,.55)}
#acts{grid-area:acts;display:flex;flex-direction:column;gap:7px;min-width:0}
#btns,#btns2,#sounds{display:flex;gap:7px}
#btns button,#btns2 button,#sounds button{
  flex:1;min-width:0;border:1px solid var(--bd2);
  background:linear-gradient(180deg,#253344,#1d2937);color:var(--txt);
  font-weight:600;cursor:pointer;transition:transform .08s,filter .12s;
}
#btns button,#btns2 button{padding:11px 2px;font-size:13.5px;border-radius:11px;white-space:nowrap}
#btns button{background:linear-gradient(180deg,#1e2c3c,#172230);border-color:#2e4259;color:#d6e6f7}
#sounds button{padding:6px 2px;font-size:12px;border-radius:9px;background:#141e2a;border-color:var(--bd);color:#cbd5e1}
#btns button:active,#btns2 button:active,#sounds button:active{transform:translateY(1px);filter:brightness(1.18)}
#btns button:disabled,#btns2 button:disabled{opacity:.42;cursor:not-allowed}
#sit.on{background:linear-gradient(180deg,#8b4ae0,#6c2ec2);border-color:#b180f5;color:#fff}
#mouth.on{background:linear-gradient(180deg,#d97706,#b45309);border-color:#f59e0b;color:#fff}
#limp{background:linear-gradient(180deg,#4d431d,#383014);border-color:#9e892e;color:#fef3c7}
#limp.stand{background:linear-gradient(180deg,#1f7a4c,#165c39);border-color:#34d399;color:#ecfdf5}
#limp.armed{background:linear-gradient(180deg,#dc2626,#b91c1c);border-color:#fca5a5;color:#fff;font-size:12px}
#stop{background:linear-gradient(180deg,#7c1d31,#5a1423);border-color:#c83e58;color:#ffe4e8}
@media(max-height:540px) and (orientation:landscape){
  #wrap{max-width:none;gap:6px 8px;
    grid-template-columns:1fr clamp(186px,30vw,252px) 1fr;grid-template-rows:auto 42px 1fr;
    grid-template-areas:"joy status head" "joy strafe head" "joy acts head"}
  #status{padding:5px 8px;font-size:11.5px;line-height:1.3}
  #acts{justify-content:flex-end;gap:5px}
  #btns,#btns2,#sounds{gap:5px}
  #btns button,#btns2 button{padding:7px 2px;font-size:12px;border-radius:9px}
  #sounds button{padding:5px 1px;font-size:11px}
  .sknob{width:52px;height:26px}
}
`;

const styleEl = document.createElement("style");
styleEl.textContent = STYLE;
document.head.appendChild(styleEl);

const ARM_MS = 3000;

const STATE_LABEL: Record<RobotStateMode, string> = {
  STANDING: "站立",
  WALKING: "行走",
  SITTING: "坐下",
  RISING_UP: "起立中",
  SKILL: "动作中",
  CUSTOM_POLICY: "自定义策略",
  FALLEN: "倒地",
  RECOVERING: "自动起身",
  LIMP: "已卸力",
};

const SOUND_LIST: Array<{ tag: SoundTag; label: string }> = [
  { tag: "greet", label: "问候" },
  { tag: "chirp", label: "短鸣" },
  { tag: "coo", label: "咕咕" },
  { tag: "inquire", label: "询问" },
  { tag: "peck", label: "啄击" },
  { tag: "alarm", label: "警报" },
  { tag: "wheee", label: "滑翔" },
];

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const dotEl = $("dot");
const stxtEl = $("stxt");
const whyEl = $("why");
const sitBtn = $<HTMLButtonElement>("sit");
const standBtn = $<HTMLButtonElement>("stand");
const mouthBtn = $<HTMLButtonElement>("mouth");
const limpBtn = $<HTMLButtonElement>("limp");
const stopBtn = $<HTMLButtonElement>("stop");
const skillBtns = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-skill]"));
const soundsRow = $("sounds");

const room = getRoomFromUrl();

const tgt = { vx: 0, vy: 0, wz: 0, hp: 0, hyaw: 0 };
const keys: Record<string, boolean> = {};
let sit = false;
let mouth = false;
let latestStatus: RemoteStatusPacket | null = null;
let simCount = 0;
let ws: WebSocket | null = null;
let wsOpen = false;
let staticHostBlocked = false;
let armed: "limp" | "start" | null = null;
let armedUntil = 0;

function sendJson(msg: RemoteCmdPacket): void {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  ws.send(JSON.stringify(msg));
}

function sendCurrentCmd(extra?: Partial<RemoteCmdPacket>): void {
  const live = Math.hypot(tgt.vx, tgt.vy, tgt.wz) >= TWIST_DEADZONE;
  sendJson({
    type: "cmd",
    vx: live ? tgt.vx : 0,
    vy: live ? tgt.vy : 0,
    wz: live ? tgt.wz : 0,
    headPitch: tgt.hp,
    headYaw: tgt.hyaw,
    sit,
    mouth,
    ...extra,
  });
}

function setSit(next: boolean): void {
  sit = next;
  sitBtn.className = sit ? "on" : "";
}

function setMouth(next: boolean): void {
  mouth = next;
  mouthBtn.className = mouth ? "on" : "";
  mouthBtn.textContent = mouth ? "闭嘴" : "张嘴";
}

function limpAction(): "limp" | "start" {
  return latestStatus?.limp ? "start" : "limp";
}

function renderLimp(): void {
  const now = performance.now();
  const act = limpAction();
  if (armed && (armed !== act || now > armedUntil)) armed = null;
  if (armed) {
    limpBtn.textContent = armed === "limp" ? "再点一次卸力" : "再点一次启动";
    limpBtn.className = "armed";
    return;
  }
  limpBtn.textContent = act === "start" ? "启动" : "卸力";
  limpBtn.className = act === "start" ? "stand" : "";
}

function renderConnectionAndStatus(): void {
  if (staticHostBlocked) {
    dotEl.className = "";
    stxtEl.textContent = "在线纯静态页面不支持手机遥控";
    whyEl.textContent = "请在本机运行 serve.py 后扫码打开";
    return;
  }
  if (!wsOpen) {
    dotEl.className = "";
    stxtEl.textContent = "未连接，正在重连…";
    whyEl.textContent = room !== "default" ? `房间 ${room}` : "";
    return;
  }
  if (simCount === 0 && !latestStatus) {
    dotEl.className = "wait";
    stxtEl.textContent = "已连中继 · 等待电脑打开仿真台";
    whyEl.textContent = room !== "default" ? `房间 ${room}` : "";
    return;
  }
  dotEl.className = "online";
  if (latestStatus) {
    const s = latestStatus;
    const stateLabel = STATE_LABEL[s.state] ?? s.state;
    stxtEl.textContent = `${stateLabel} · 舵机 15/15 · 电池 ${s.busVoltage.toFixed(2)} V · ${s.activeLabel}`;
    whyEl.textContent =
      `Roll ${s.eulerDeg[0] >= 0 ? "+" : ""}${s.eulerDeg[0].toFixed(0)}° ` +
      `Pitch ${s.eulerDeg[1] >= 0 ? "+" : ""}${s.eulerDeg[1].toFixed(0)}°`;
    const canSkill = s.state === "STANDING";
    for (const b of skillBtns) b.disabled = !canSkill;
    const canMouth =
      s.state === "STANDING" || s.state === "WALKING" || s.state === "SITTING";
    mouthBtn.disabled = !canMouth;
    if (!canMouth && mouth) setMouth(false);
    renderLimp();
  } else {
    stxtEl.textContent = "已连接 MiniDuck 仿真台";
    whyEl.textContent = "";
  }
}

function padRadius(el: HTMLElement): number {
  const r = el.getBoundingClientRect();
  return Math.max(24, Math.min(r.width, r.height) / 2 - 34);
}

function syncPads(): void {
  for (const el of [$("joy"), $("head")]) {
    const ring = el.querySelector<HTMLElement>(".ring");
    if (!ring) continue;
    const d = Math.round(padRadius(el) * 2 + 58);
    ring.style.width = `${d}px`;
    ring.style.height = `${d}px`;
  }
}

function bindPad(
  el: HTMLElement,
  knob: HTMLElement,
  fn: (ux: number, uy: number) => void,
): void {
  let pid: number | null = null;
  const apply = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const R = padRadius(el);
    let dx = e.clientX - cx;
    let dy = e.clientY - cy;
    let len = Math.hypot(dx, dy);
    if (len > R) {
      dx = (dx * R) / len;
      dy = (dy * R) / len;
      len = R;
    }
    knob.style.transform = `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px))`;
    const mag = len < R * 0.08 ? 0 : len / R;
    const ux = mag > 0 ? (dx / len) * mag : 0;
    const uy = mag > 0 ? (dy / len) * mag : 0;
    fn(ux, uy);
  };
  el.addEventListener("pointerdown", (e) => {
    if (pid !== null) return;
    pid = e.pointerId;
    el.classList.add("on");
    try {
      el.setPointerCapture(pid);
    } catch {
      // Ignore
    }
    apply(e);
    e.preventDefault();
  });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pid) return;
    apply(e);
    e.preventDefault();
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== pid) return;
    pid = null;
    el.classList.remove("on");
    knob.style.transform = "translate(-50%,-50%)";
    fn(0, 0);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

function bindSlider(
  el: HTMLElement,
  knob: HTMLElement,
  fn: (mag: number) => void,
): void {
  let pid: number | null = null;
  const apply = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const half = Math.max(20, r.width / 2 - 34);
    let dx = e.clientX - (r.left + r.width / 2);
    if (dx > half) dx = half;
    else if (dx < -half) dx = -half;
    knob.style.transform = `translate(calc(-50% + ${dx}px),-50%)`;
    fn(Math.abs(dx) < half * 0.08 ? 0 : dx / half);
  };
  el.addEventListener("pointerdown", (e) => {
    if (pid !== null) return;
    pid = e.pointerId;
    el.classList.add("on");
    try {
      el.setPointerCapture(pid);
    } catch {
      // Ignore
    }
    apply(e);
    e.preventDefault();
  });
  el.addEventListener("pointermove", (e) => {
    if (e.pointerId !== pid) return;
    apply(e);
    e.preventDefault();
  });
  const end = (e: PointerEvent) => {
    if (e.pointerId !== pid) return;
    pid = null;
    el.classList.remove("on");
    knob.style.transform = "translate(-50%,-50%)";
    fn(0);
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}

window.addEventListener("resize", syncPads);
syncPads();

bindPad($("joy"), $("knob"), (ux, uy) => {
  tgt.vx = stickToVx(-uy);
  tgt.wz = -ux * MAX_WZ;
});
bindSlider($("strafe"), $("sknob"), (mag) => {
  tgt.vy = -mag * MAX_VY;
});
bindPad($("head"), $("hknob"), (ux, uy) => {
  tgt.hyaw = -ux * MAX_HEAD;
  tgt.hp = uy * MAX_HEAD;
});

function zeroHard(): void {
  for (const k of Object.keys(keys)) delete keys[k];
  tgt.vx = 0;
  tgt.vy = 0;
  tgt.wz = 0;
  sendCurrentCmd({ hardStop: true });
}

for (const btn of skillBtns) {
  btn.addEventListener("click", () => {
    setSit(false);
    setMouth(false);
    sendCurrentCmd({ skill: btn.dataset.skill ?? null });
  });
}
sitBtn.addEventListener("click", () => {
  setSit(true);
  tgt.vx = 0;
  tgt.vy = 0;
  tgt.wz = 0;
  sendCurrentCmd();
});
standBtn.addEventListener("click", () => {
  setSit(false);
  tgt.vx = 0;
  tgt.vy = 0;
  tgt.wz = 0;
  sendCurrentCmd();
});
mouthBtn.addEventListener("click", () => {
  if (mouthBtn.disabled) return;
  setMouth(!mouth);
  sendCurrentCmd();
});
limpBtn.addEventListener("click", () => {
  const act = limpAction();
  const now = performance.now();
  if (armed !== act || now > armedUntil) {
    armed = act;
    armedUntil = now + ARM_MS;
    renderLimp();
    window.setTimeout(renderLimp, ARM_MS + 50);
    return;
  }
  armed = null;
  if (act === "limp") zeroHard();
  sendCurrentCmd({ limpOp: act });
  renderLimp();
});
stopBtn.addEventListener("click", zeroHard);

for (const s of SOUND_LIST) {
  const b = document.createElement("button");
  b.textContent = s.label;
  b.addEventListener("click", () => sendCurrentCmd({ sound: s.tag }));
  soundsRow.appendChild(b);
}

const KEYMAP: Record<string, string> = {
  KeyW: "w",
  KeyS: "s",
  KeyA: "a",
  KeyD: "d",
  KeyQ: "q",
  KeyE: "e",
};
function syncKeyTargets(): void {
  tgt.vx = stickToVx((keys.w ? 1 : 0) - (keys.s ? 1 : 0));
  tgt.vy = ((keys.a ? 1 : 0) - (keys.d ? 1 : 0)) * MAX_VY;
  tgt.wz = ((keys.q ? 1 : 0) - (keys.e ? 1 : 0)) * MAX_WZ;
}
window.addEventListener("keydown", (e) => {
  if (e.code === "Space") {
    e.preventDefault();
    zeroHard();
    return;
  }
  const k = KEYMAP[e.code];
  if (!k) return;
  keys[k] = true;
  syncKeyTargets();
});
window.addEventListener("keyup", (e) => {
  const k = KEYMAP[e.code];
  if (!k) return;
  delete keys[k];
  syncKeyTargets();
});
window.addEventListener("blur", zeroHard);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) zeroHard();
});

function connect(): void {
  const url = buildRemoteWsUrl("controller", room);
  const sock = new WebSocket(url);
  ws = sock;
  sock.onopen = () => {
    wsOpen = true;
    renderConnectionAndStatus();
  };
  sock.onmessage = (ev) => {
    try {
      const msg = JSON.parse(String(ev.data)) as RemoteWireMessage;
      if (msg.type === "status") {
        latestStatus = msg;
        simCount = Math.max(simCount, 1);
        renderConnectionAndStatus();
      } else if (msg.type === "peers") {
        simCount = msg.sims;
        if (simCount === 0) latestStatus = null;
        renderConnectionAndStatus();
      }
    } catch {
      // Ignore malformed frame
    }
  };
  sock.onclose = () => {
    if (ws === sock) ws = null;
    wsOpen = false;
    renderConnectionAndStatus();
    window.setTimeout(connect, 1200);
  };
  sock.onerror = () => {
    sock.close();
  };
}

void probeRelaySupport(room).then((available) => {
  if (!available) {
    staticHostBlocked = true;
    renderConnectionAndStatus();
    return;
  }
  connect();
});
window.setInterval(() => {
  if (wsOpen) sendCurrentCmd();
}, 50);
