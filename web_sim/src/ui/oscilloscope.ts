import katex from "katex";
import "katex/dist/katex.min.css";
import uPlot from "uplot";
import "uplot/dist/uPlot.min.css";
import { CANONICAL_JOINT_NAMES } from "../sim/policyConfig";
import type { TelemetryRingBuffer } from "../sim/simEngine";
import { OBS_DIM, type TelemetrySnapshot } from "../sim/types";

function tex(expr: string): string {
  return katex.renderToString(expr, { throwOnError: false, output: "html" });
}

function legendHtml(
  items: Array<{ expr: string; suffix?: string; color: string; dashed?: boolean }>,
): string {
  return items
    .map((it) => {
      const cls = it.dashed ? "swatch dashed" : "swatch solid";
      const sfx = it.suffix ? `<span class="leg-sfx">${it.suffix}</span>` : "";
      return `<span class="legend-item"><i class="${cls}" style="border-color:${it.color}"></i>${tex(it.expr)}${sfx}</span>`;
    })
    .join("");
}
const JOINT_LABELS: readonly string[] = [
  "左髋偏航",
  "左髋横滚",
  "左髋俯仰",
  "左膝",
  "左踝",
  "颈俯仰",
  "头俯仰",
  "头偏航",
  "头横滚",
  "右髋偏航",
  "右髋横滚",
  "右髋俯仰",
  "右膝",
  "右踝",
];

const OBS_SEGMENTS: Array<{
  label: string;
  start: number;
  size: number;
  color: string;
  scale: number;
}> = [
  { label: "角速度[3]", start: 0, size: 3, color: "#f97316", scale: 6.0 },
  { label: "重力[3]", start: 3, size: 3, color: "#38bdf8", scale: 1.2 },
  { label: "关节角[14]", start: 6, size: 14, color: "#a78bfa", scale: 1.5 },
  { label: "关节速[14]", start: 20, size: 14, color: "#facc15", scale: 8.0 },
  { label: "上拍动作[14]", start: 34, size: 14, color: "#34d399", scale: 2.0 },
  { label: "指令[13]", start: 48, size: 13, color: "#f472b6", scale: 1.2 },
];

function makeBaseOpts(
  width: number,
  height: number,
  series: uPlot.Series[],
  yRange?: [number, number],
  fallLine?: boolean,
): uPlot.Options {
  return {
    width,
    height,
    padding: [8, 8, 2, 0],
    legend: { show: false },
    cursor: { show: false },
    scales: {
      x: { time: false },
      y: yRange
        ? { auto: false, range: yRange }
        : {
            auto: true,
            range: (_u, min, max) => {
              if (!Number.isFinite(min) || !Number.isFinite(max)) return [-1, 1];
              const span = max - min;
              if (span < 0.2) {
                const mid = (min + max) / 2;
                return [mid - 0.15, mid + 0.15];
              }
              const pad = span * 0.12;
              return [min - pad, max + pad];
            },
          },
    },
    axes: [
      {
        stroke: "#94a3b8",
        grid: { stroke: "rgba(148,163,184,0.14)", width: 1 },
        font: "10px ui-monospace, monospace",
        size: 24,
      },
      {
        stroke: "#94a3b8",
        grid: { stroke: "rgba(148,163,184,0.14)", width: 1 },
        font: "10px ui-monospace, monospace",
        size: 46,
      },
    ],
    series: [{ label: "t(s)" }, ...series],
    hooks: fallLine
      ? {
          draw: [
            (u) => {
              const ctx = u.ctx;
              const y = u.valToPos(-0.5, "y", true);
              if (!Number.isFinite(y)) return;
              ctx.save();
              ctx.strokeStyle = "rgba(239,68,68,0.65)";
              ctx.setLineDash([4, 4]);
              ctx.lineWidth = 1;
              ctx.beginPath();
              ctx.moveTo(u.bbox.left, y);
              ctx.lineTo(u.bbox.left + u.bbox.width, y);
              ctx.stroke();
              ctx.restore();
            },
          ],
        }
      : undefined,
  };
}

/**
 * Fixed built-in MiniDuck IMU & 61D observation oscilloscope panel.
 * Uses Canvas-backed uPlot + a lightweight Canvas 61-bar monitor for 60 FPS updates.
 */
export class MiniDuckOscilloscope {
  private readonly root: HTMLElement;
  private gyroPlot!: uPlot;
  private gravPlot!: uPlot;
  private velPlot!: uPlot;
  private jointPlot!: uPlot;
  private obsCanvas!: HTMLCanvasElement;
  private obsCtx!: CanvasRenderingContext2D;

  private eulerBadge!: HTMLElement;
  private jointSelect!: HTMLSelectElement;
  private selectedJoint = 2; // left_hip_pitch by default
  private paused = false;

  // Dedicated per-chart buffers (uPlot holds references to arrays across async redraws!)
  private readonly tArr: number[] = [];
  private readonly gyroX: number[] = [];
  private readonly gyroY: number[] = [];
  private readonly gyroZ: number[] = [];
  private readonly gravX: number[] = [];
  private readonly gravY: number[] = [];
  private readonly gravZ: number[] = [];
  private readonly velCmdVx: number[] = [];
  private readonly velActVx: number[] = [];
  private readonly velCmdWz: number[] = [];
  private readonly velActWz: number[] = [];
  private readonly jointTgt: number[] = [];
  private readonly jointAct: number[] = [];
  private readonly resizeObserver: ResizeObserver;
  constructor(root: HTMLElement) {
    this.root = root;
    this.buildDom();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(root);
  }

  private buildDom(): void {
    const gyroLegend = legendHtml([
      { expr: "\\omega_x", color: "#f97316" },
      { expr: "\\omega_y", color: "#38bdf8" },
      { expr: "\\omega_z", color: "#4ade80" },
    ]);
    const gravLegend = legendHtml([
      { expr: "g_x", color: "#fb7185" },
      { expr: "g_y", color: "#facc15" },
      { expr: "g_z", color: "#38bdf8" },
    ]);
    const velLegend = legendHtml([
      { expr: "v_x^{\\mathrm{cmd}}", suffix: "指令", color: "#4ade80", dashed: true },
      { expr: "v_x", suffix: "实测", color: "#22c55e" },
      { expr: "\\omega_z^{\\mathrm{cmd}}", suffix: "指令", color: "#c084fc", dashed: true },
      { expr: "\\omega_z", suffix: "实测", color: "#a855f7" },
    ]);
    const jointLegend = legendHtml([
      { expr: "q^{\\mathrm{cmd}}", suffix: "目标", color: "#f59e0b", dashed: true },
      { expr: "q", suffix: "实测", color: "#38bdf8" },
    ]);

    this.root.innerHTML = `
      <div class="scope-header">
        <div class="scope-title">IMU 与 61 维观测实时示波器</div>
        <div class="scope-actions">
          <span class="badge" id="scope-euler">Roll 0.0° · Pitch 0.0°</span>
          <button id="scope-pause" class="mini-btn">暂停波形</button>
        </div>
      </div>
      <div class="scope-card">
        <div class="scope-card-head">
          <span>IMU 三轴角速度（${tex("\\mathrm{rad/s}")}）</span>
          <span class="math-legend">${gyroLegend}</span>
        </div>
        <div id="plot-gyro" class="plot-box"></div>
      </div>
      <div class="scope-card">
        <div class="scope-card-head">
          <span>机体坐标系重力投影（虚线 ${tex("g_z = -0.5")} 倾倒门限）</span>
          <span class="math-legend">${gravLegend}</span>
        </div>
        <div id="plot-grav" class="plot-box"></div>
      </div>
      <div class="scope-card">
        <div class="scope-card-head">
          <span>期望速度指令 vs 实测躯干速度</span>
          <span class="math-legend">${velLegend}</span>
        </div>
        <div id="plot-vel" class="plot-box"></div>
      </div>
      <div class="scope-card">
        <div class="scope-card-head">
          <span>关节角度（${tex("^\\circ")}）</span>
          <span class="math-legend">${jointLegend}</span>
          <select id="scope-joint-select" class="mini-select"></select>
        </div>
        <div id="plot-joint" class="plot-box"></div>
      </div>
      <div class="scope-card obs-card">
        <div class="scope-card-head">
          <span>61 维神经网络实时输入（${tex("\\mathbf{o}_t \\in \\mathbb{R}^{61}")}）</span>
          <span class="obs-legend">
            <i style="color:#f97316">■</i>${tex("\\boldsymbol{\\omega}")}
            <i style="color:#38bdf8">■</i>${tex("\\mathbf{g}")}
            <i style="color:#a78bfa">■</i>${tex("\\mathbf{q}")}
            <i style="color:#facc15">■</i>${tex("\\dot{\\mathbf{q}}")}
            <i style="color:#34d399">■</i>${tex("\\mathbf{a}_{t-1}")}
            <i style="color:#f472b6">■</i>${tex("\\mathbf{c}")}
          </span>
        </div>
        <canvas id="obs-bars" class="obs-canvas" height="72"></canvas>
      </div>
    `;
    this.eulerBadge = this.root.querySelector("#scope-euler")!;
    this.jointSelect = this.root.querySelector("#scope-joint-select")!;
    CANONICAL_JOINT_NAMES.forEach((name, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = `${JOINT_LABELS[idx]} (${name})`;
      if (idx === this.selectedJoint) opt.selected = true;
      this.jointSelect.appendChild(opt);
    });
    this.jointSelect.addEventListener("change", () => {
      this.selectedJoint = Number(this.jointSelect.value);
    });

    const pauseBtn = this.root.querySelector("#scope-pause") as HTMLButtonElement;
    pauseBtn.addEventListener("click", () => {
      this.paused = !this.paused;
      pauseBtn.textContent = this.paused ? "继续波形" : "暂停波形";
      pauseBtn.classList.toggle("active", this.paused);
    });

    const w = Math.max(this.root.clientWidth - 28, 280);
    const h = 108;
    const empty3: uPlot.AlignedData = [[0], [0], [0], [0]];
    const empty4: uPlot.AlignedData = [[0], [0], [0], [0], [0]];
    const empty2: uPlot.AlignedData = [[0], [0], [0]];

    this.gyroPlot = new uPlot(
      makeBaseOpts(w, h, [
        { label: "ωx", stroke: "#f97316", width: 1.6 },
        { label: "ωy", stroke: "#38bdf8", width: 1.6 },
        { label: "ωz", stroke: "#4ade80", width: 1.6 },
      ]),
      empty3,
      this.root.querySelector("#plot-gyro") as HTMLElement,
    );

    this.gravPlot = new uPlot(
      makeBaseOpts(
        w,
        h,
        [
          { label: "gx", stroke: "#fb7185", width: 1.5 },
          { label: "gy", stroke: "#facc15", width: 1.5 },
          { label: "gz", stroke: "#38bdf8", width: 2.0 },
        ],
        [-1.15, 1.15],
        true,
      ),
      empty3,
      this.root.querySelector("#plot-grav") as HTMLElement,
    );

    this.velPlot = new uPlot(
      makeBaseOpts(w, h, [
        { label: "vx 指令", stroke: "#4ade80", width: 1.5, dash: [4, 3] },
        { label: "vx 实测", stroke: "#22c55e", width: 1.8 },
        { label: "wz 指令", stroke: "#c084fc", width: 1.5, dash: [4, 3] },
        { label: "wz 实测", stroke: "#a855f7", width: 1.8 },
      ]),
      empty4,
      this.root.querySelector("#plot-vel") as HTMLElement,
    );

    this.jointPlot = new uPlot(
      makeBaseOpts(w, h, [
        { label: "目标角", stroke: "#f59e0b", width: 1.5, dash: [4, 3] },
        { label: "实测角", stroke: "#38bdf8", width: 1.8 },
      ]),
      empty2,
      this.root.querySelector("#plot-joint") as HTMLElement,
    );

    this.obsCanvas = this.root.querySelector("#obs-bars") as HTMLCanvasElement;
    this.obsCtx = this.obsCanvas.getContext("2d")!;
    this.resize();
  }

  update(ring: TelemetryRingBuffer, snap: TelemetrySnapshot): void {
    this.eulerBadge.textContent =
      `Roll ${snap.eulerDeg[0] >= 0 ? "+" : ""}${snap.eulerDeg[0].toFixed(1)}° · ` +
      `Pitch ${snap.eulerDeg[1] >= 0 ? "+" : ""}${snap.eulerDeg[1].toFixed(1)}°`;

    if (this.paused || ring.count < 2) return;

    ring.extractSeries(ring.time, this.tArr);

    ring.extractSeries(ring.gyroX, this.gyroX);
    ring.extractSeries(ring.gyroY, this.gyroY);
    ring.extractSeries(ring.gyroZ, this.gyroZ);
    this.gyroPlot.setData([this.tArr, this.gyroX, this.gyroY, this.gyroZ]);

    ring.extractSeries(ring.gravX, this.gravX);
    ring.extractSeries(ring.gravY, this.gravY);
    ring.extractSeries(ring.gravZ, this.gravZ);
    this.gravPlot.setData([this.tArr, this.gravX, this.gravY, this.gravZ]);

    ring.extractSeries(ring.cmdVx, this.velCmdVx);
    ring.extractSeries(ring.actVx, this.velActVx);
    ring.extractSeries(ring.cmdWz, this.velCmdWz);
    ring.extractSeries(ring.actWz, this.velActWz);
    this.velPlot.setData([
      this.tArr,
      this.velCmdVx,
      this.velActVx,
      this.velCmdWz,
      this.velActWz,
    ]);

    const j = this.selectedJoint;
    ring.extractSeries(ring.jointTarget[j], this.jointTgt);
    ring.extractSeries(ring.jointPos[j], this.jointAct);
    this.jointPlot.setData([this.tArr, this.jointTgt, this.jointAct]);

    this.drawObsBars(snap.obs);
  }

  private drawObsBars(obs: Float32Array): void {
    const canvas = this.obsCanvas;
    const ctx = this.obsCtx;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);

    const midY = Math.floor(h * 0.52);
    const maxBar = h * 0.44;
    ctx.strokeStyle = "rgba(148,163,184,0.28)";
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const slotW = w / OBS_DIM;
    const barW = Math.max(2, slotW - 1.5);
    for (const seg of OBS_SEGMENTS) {
      ctx.fillStyle = seg.color;
      for (let i = seg.start; i < seg.start + seg.size; i++) {
        const norm = Math.max(-1, Math.min(1, obs[i] / seg.scale));
        const bh = norm * maxBar;
        const x = i * slotW + 0.75;
        if (bh >= 0) {
          ctx.fillRect(x, midY - bh, barW, bh);
        } else {
          ctx.fillRect(x, midY, barW, -bh);
        }
      }
    }
  }

  resize(): void {
    const w = Math.max(this.root.clientWidth - 28, 260);
    const h = 108;
    this.gyroPlot.setSize({ width: w, height: h });
    this.gravPlot.setSize({ width: w, height: h });
    this.velPlot.setSize({ width: w, height: h });
    this.jointPlot.setSize({ width: w, height: h });
    this.obsCanvas.width = w;
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.gyroPlot.destroy();
    this.gravPlot.destroy();
    this.velPlot.destroy();
    this.jointPlot.destroy();
  }
}
