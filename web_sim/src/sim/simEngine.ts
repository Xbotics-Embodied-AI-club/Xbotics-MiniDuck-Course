import * as ort from "onnxruntime-web/wasm";
import { FeetechBamController } from "./bamActuator";
import { FirmwareController } from "./firmwareController";
import type { LocalMdp } from "./localMdp";
import { type MdpPolicy, runMdpInt8 } from "./mdpPolicy";
import {
  buildFallbackConfigFromOnnx,
  CANONICAL_JOINT_NAMES,
  configFromMdp,
  parseOnnxMetadata,
  sha256Hex,
  validatePolicyConfig,
} from "./policyConfig";
import {
  ACT_DIM,
  CTRL_DT,
  DECIMATION,
  OBS_DIM,
  type HardwareBundle,
  type PolicyConfigV1,
  type PolicyIndexEntry,
  type RemoteInputState,
  type SoundTag,
  type TelemetrySnapshot,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type MujocoModule = any;

export interface CustomPolicyLoadResult {
  config: PolicyConfigV1;
  warnings: string[];
}

export interface BodyPoseMap {
  [bodyName: string]: {
    pos: [number, number, number];
    quat: [number, number, number, number]; // [w, x, y, z]
  };
}

/**
 * Fixed-capacity ring buffer storing telemetry time-series for zero-GC plotting.
 */
export class TelemetryRingBuffer {
  readonly capacity: number;
  count = 0;
  head = 0;

  readonly time: Float64Array;
  readonly gyroX: Float64Array;
  readonly gyroY: Float64Array;
  readonly gyroZ: Float64Array;
  readonly gravX: Float64Array;
  readonly gravY: Float64Array;
  readonly gravZ: Float64Array;
  readonly rollDeg: Float64Array;
  readonly pitchDeg: Float64Array;
  readonly cmdVx: Float64Array;
  readonly cmdWz: Float64Array;
  readonly actVx: Float64Array;
  readonly actWz: Float64Array;
  readonly jointPos: Float64Array[];
  readonly jointTarget: Float64Array[];

  constructor(capacity = 500) {
    this.capacity = capacity;
    this.time = new Float64Array(capacity);
    this.gyroX = new Float64Array(capacity);
    this.gyroY = new Float64Array(capacity);
    this.gyroZ = new Float64Array(capacity);
    this.gravX = new Float64Array(capacity);
    this.gravY = new Float64Array(capacity);
    this.gravZ = new Float64Array(capacity);
    this.rollDeg = new Float64Array(capacity);
    this.pitchDeg = new Float64Array(capacity);
    this.cmdVx = new Float64Array(capacity);
    this.cmdWz = new Float64Array(capacity);
    this.actVx = new Float64Array(capacity);
    this.actWz = new Float64Array(capacity);
    this.jointPos = Array.from({ length: ACT_DIM }, () => new Float64Array(capacity));
    this.jointTarget = Array.from({ length: ACT_DIM }, () => new Float64Array(capacity));
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
  }

  push(snap: TelemetrySnapshot): void {
    const idx = this.head;
    this.time[idx] = snap.time;
    this.gyroX[idx] = snap.gyro[0];
    this.gyroY[idx] = snap.gyro[1];
    this.gyroZ[idx] = snap.gyro[2];
    this.gravX[idx] = snap.projGravity[0];
    this.gravY[idx] = snap.projGravity[1];
    this.gravZ[idx] = snap.projGravity[2];
    this.rollDeg[idx] = snap.eulerDeg[0];
    this.pitchDeg[idx] = snap.eulerDeg[1];
    this.cmdVx[idx] = snap.cmdVel[0];
    this.cmdWz[idx] = snap.cmdVel[2];
    this.actVx[idx] = snap.actualVel[0];
    this.actWz[idx] = snap.actualVel[2];
    for (let j = 0; j < ACT_DIM; j++) {
      this.jointPos[j][idx] = (snap.jointPos[j] * 180) / Math.PI;
      this.jointTarget[j][idx] = (snap.jointTarget[j] * 180) / Math.PI;
    }
    this.head = (idx + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  /** Extract contiguous chronological slice for uPlot without reallocating per frame. */
  extractSeries(src: Float64Array, out: number[]): void {
    const n = this.count;
    out.length = n;
    const start = (this.head - n + this.capacity) % this.capacity;
    for (let i = 0; i < n; i++) {
      out[i] = src[(start + i) % this.capacity];
    }
  }
}

/**
 * Rotate world gravity (0, 0, -1) into trunk frame using trunk quaternion [w, x, y, z].
 * Matches MuJoCo `mju_quat2Mat(R, xquat)` followed by `R^T @ [0, 0, -1]`.
 */
export function computeProjectedGravity(
  qw: number,
  qx: number,
  qy: number,
  qz: number,
): [number, number, number] {
  // Third row of R(q) is [2(xz - wy), 2(yz + wx), 1 - 2(x^2 + y^2)].
  // R^T @ [0, 0, -1] = -(third row of R).
  const gx = -2 * (qx * qz - qw * qy);
  const gy = -2 * (qy * qz + qw * qx);
  const gz = -(1 - 2 * (qx * qx + qy * qy));
  return [gx, gy, gz];
}

export function quatToEulerDeg(
  qw: number,
  qx: number,
  qy: number,
  qz: number,
): [number, number, number] {
  const sinr = 2 * (qw * qx + qy * qz);
  const cosr = 1 - 2 * (qx * qx + qy * qy);
  const roll = Math.atan2(sinr, cosr);

  const sinp = 2 * (qw * qy - qz * qx);
  const pitch =
    Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);

  const siny = 2 * (qw * qz + qx * qy);
  const cosy = 1 - 2 * (qy * qy + qz * qz);
  const yaw = Math.atan2(siny, cosy);

  const k = 180 / Math.PI;
  return [roll * k, pitch * k, yaw * k];
}

export class MiniDuckSimEngine {
  private mujoco!: MujocoModule;
  private model: any = null;
  private data: any = null;
  private bam!: FeetechBamController;
  private firmware!: FirmwareController;
  private sessions = new Map<string, ort.InferenceSession>();
  private mdpPolicies = new Map<string, MdpPolicy>();
  private labels = new Map<string, string>();
  private readonly factory = new Map<string, { config: PolicyConfigV1; label: string }>();
  /** The user's own files at work: what each of them does, by the slot it runs in. */
  private readonly localFiles = new Map<string, { move: string; fileName: string }>();
  private readonly mdpActBuf = new Float32Array(ACT_DIM);

  hardware!: HardwareBundle;
  factoryIndex: PolicyIndexEntry[] = [];
  readonly ring = new TelemetryRingBuffer(500);

  private qposIndices: number[] = [];
  private dofIndices: number[] = [];
  private imuGyroAdr = 0;
  private imuLinVelAdr = -1;
  private trunkBodyId = 1;
  private headBodyId = -1;
  private freeQposAdr = 0;
  private ballQposAdr = -1;
  private ballDofAdr = -1;
  private trackedBodies: Array<{ name: string; id: number }> = [];

  private readonly jointPosBuf = new Float32Array(ACT_DIM);
  private readonly jointVelBuf = new Float32Array(ACT_DIM);
  private readonly targetBuf = new Float64Array(ACT_DIM);
  private readonly targetF32Buf = new Float32Array(ACT_DIM);
  private readonly obsSnapshotBuf = new Float32Array(OBS_DIM);
  private readonly voltageHistory: number[] = [];
  private readonly peakCurrentMa = new Float32Array(ACT_DIM);
  private voltHistTick = 0;

  private simTimeMs = 0;
  private grabTarget: [number, number, number] | null = null;
  private trunkMass = 0.35;
  private stepping = false;
  lastSnapshot: TelemetrySnapshot | null = null;
  async init(
    onProgress?: (stage: string) => void,
  ): Promise<{ bodyNames: string[]; factoryIndex: PolicyIndexEntry[] }> {
    const base = new URL("./", window.location.href);
    const assetUrl = (rel: string) => new URL(rel, base).href;

    onProgress?.("加载物理与推理引擎 (MuJoCo WASM + ONNX Runtime Web)…");
    ort.env.wasm.wasmPaths = assetUrl("vendor/ort/");
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = "error";

    const mjUrl = assetUrl("vendor/mujoco/mujoco.js");
    const [mjMod, hwResp, idxResp, xmlResp] = await Promise.all([
      import(/* @vite-ignore */ mjUrl),
      fetch(assetUrl("miniduck/hardware.json")),
      fetch(assetUrl("miniduck/policies/index.json")),
      fetch(assetUrl("miniduck/robot_physics.xml")),
    ]);

    const loadMujoco = mjMod.default;
    this.mujoco = await loadMujoco();
    this.hardware = (await hwResp.json()) as HardwareBundle;
    const idxData = (await idxResp.json()) as {
      hardware_id: string;
      policies: PolicyIndexEntry[];
    };
    this.factoryIndex = idxData.policies;
    const xmlText = await xmlResp.text();

    onProgress?.(`加载 ${this.hardware.col_meshes.length} 个碰撞体与物理模型…`);
    const vfs = new this.mujoco.MjVFS();
    await Promise.all(
      this.hardware.col_meshes.map(async (f) => {
        const resp = await fetch(assetUrl(`miniduck/col_meshes/${f}`));
        if (!resp.ok) throw new Error(`碰撞网格加载失败: ${f}`);
        const buf = new Uint8Array(await resp.arrayBuffer());
        vfs.addBuffer(`col_meshes/${f}`, buf);
      }),
    );

    this.model = this.mujoco.MjModel.from_xml_string(xmlText, vfs);
    this.data = new this.mujoco.MjData(this.model);

    // Resolve indices in canonical 14-joint policy order
    const mjObj = this.mujoco.mjtObj;
    const actIds: number[] = [];
    const jntIds: number[] = [];
    const jointLower: number[] = [];
    const jointUpper: number[] = [];

    for (const jname of CANONICAL_JOINT_NAMES) {
      const jid = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_JOINT.value, jname);
      const aid = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_ACTUATOR.value, jname);
      if (jid < 0 || aid < 0) {
        throw new Error(`物理模型缺少关节或执行器: ${jname}`);
      }
      jntIds.push(jid);
      actIds.push(aid);
      this.qposIndices.push(this.model.jnt_qposadr[jid]);
      this.dofIndices.push(this.model.jnt_dofadr[jid]);
      const rng = this.hardware.joint_ranges[jname] ?? [-Math.PI, Math.PI];
      jointLower.push(rng[0]);
      jointUpper.push(rng[1]);
    }

    const gyroId = this.mujoco.mj_name2id(
      this.model,
      mjObj.mjOBJ_SENSOR.value,
      "imu_ang_vel",
    );
    const linVelId = this.mujoco.mj_name2id(
      this.model,
      mjObj.mjOBJ_SENSOR.value,
      "imu_lin_vel",
    );
    const freeId = this.mujoco.mj_name2id(
      this.model,
      mjObj.mjOBJ_JOINT.value,
      "trunk_base_freejoint",
    );
    this.trunkBodyId = this.mujoco.mj_name2id(
      this.model,
      mjObj.mjOBJ_BODY.value,
      "trunk_base",
    );
    this.headBodyId = this.mujoco.mj_name2id(
      this.model,
      mjObj.mjOBJ_BODY.value,
      "jaw_soft",
    );
    this.imuGyroAdr = this.model.sensor_adr[gyroId];
    this.imuLinVelAdr = linVelId >= 0 ? this.model.sensor_adr[linVelId] : -1;
    this.freeQposAdr = this.model.jnt_qposadr[freeId];
    this.trunkMass = this.model.body_mass[this.trunkBodyId] || 0.35;

    const ballFreeId = this.mujoco.mj_name2id(
      this.model,
      mjObj.mjOBJ_JOINT.value,
      "ball_free",
    );
    if (ballFreeId >= 0) {
      this.ballQposAdr = this.model.jnt_qposadr[ballFreeId];
      this.ballDofAdr = this.model.jnt_dofadr[ballFreeId];
    }

    // Enumerate all non-world bodies for Three.js pose sync
    const nbody = this.model.nbody;
    for (let i = 1; i < nbody; i++) {
      const name = this.mujoco.mj_id2name(this.model, mjObj.mjOBJ_BODY.value, i);
      if (name) this.trackedBodies.push({ name, id: i });
    }

    this.bam = new FeetechBamController(
      this.hardware.bam,
      actIds,
      jntIds,
      this.qposIndices,
      this.dofIndices,
    );

    // Load all 6 factory policies (.onnx + unified .json)
    onProgress?.("加载 6 个真机出厂策略与统一 JSON 配置…");
    for (const entry of this.factoryIndex) {
      const [cfgResp, onnxResp] = await Promise.all([
        fetch(assetUrl(`miniduck/${entry.config}`)),
        fetch(assetUrl(`miniduck/${entry.onnx}`)),
      ]);
      const cfg = (await cfgResp.json()) as PolicyConfigV1;
      const errs = validatePolicyConfig(cfg);
      if (errs.length > 0) {
        throw new Error(`出厂策略配置 ${entry.slot} 无效: ${errs.join("; ")}`);
      }
      const onnxBytes = new Uint8Array(await onnxResp.arrayBuffer());
      const session = await ort.InferenceSession.create(onnxBytes, {
        executionProviders: ["wasm"],
      });
      this.sessions.set(cfg.slot, session);
      this.labels.set(cfg.slot, entry.label);
      this.factory.set(cfg.slot, { config: cfg, label: entry.label });
    }

    this.firmware = new FirmwareController([...this.factory.values()].map((f) => f.config), jointLower, jointUpper);
    this.reset("standing");
    onProgress?.("就绪");
    return {
      bodyNames: this.trackedBodies.map((b) => b.name),
      factoryIndex: this.factoryIndex,
    };
  }

  reset(mode: "standing" | "prone" = "standing"): void {
    this.grabTarget = null;
    this.mujoco.mj_resetData(this.model, this.data);

    const qpos = this.data.qpos as Float64Array;
    const f = this.freeQposAdr;
    if (mode === "prone") {
      // Exact prone start
      qpos[f + 0] = 0.0;
      qpos[f + 1] = 0.0;
      qpos[f + 2] = 0.09;
      qpos[f + 3] = 0.0;
      qpos[f + 4] = 1.0;
      qpos[f + 5] = 0.0;
      qpos[f + 6] = 0.0;
    } else {
      qpos[f + 0] = 0.0;
      qpos[f + 1] = 0.0;
      qpos[f + 2] = 0.125;
      qpos[f + 3] = 1.0;
      qpos[f + 4] = 0.0;
      qpos[f + 5] = 0.0;
      qpos[f + 6] = 0.0;
    }

    const activeCfg =
      this.firmware.getPolicy(this.firmware.getActiveSlot()) ??
      this.firmware.getPolicy("standup")!;
    const defPose = activeCfg.default_joint_pos;
    for (let i = 0; i < ACT_DIM; i++) {
      qpos[this.qposIndices[i]] = defPose[i];
      this.targetBuf[i] = defPose[i];
    }

    // Park ball far out of arena until kick/spawn
    this.parkBallInternal();

    this.mujoco.mj_forward(this.model, this.data);
    this.simTimeMs = 0;
    this.bam.reset(qpos, defPose, this.data.time);
    this.bam.torqueEnabled = mode !== "prone";
    this.firmware.reset(0, mode);
    this.ring.clear();
  }

  private parkBallInternal(): void {
    if (this.ballQposAdr < 0) return;
    const qpos = this.data.qpos as Float64Array;
    const qvel = this.data.qvel as Float64Array;
    const b = this.ballQposAdr;
    qpos[b + 0] = 50.0;
    qpos[b + 1] = 0.0;
    qpos[b + 2] = 0.035;
    qpos[b + 3] = 1.0;
    qpos[b + 4] = 0.0;
    qpos[b + 5] = 0.0;
    qpos[b + 6] = 0.0;
    for (let i = 0; i < 6; i++) qvel[this.ballDofAdr + i] = 0;
  }

  /** Place ball right in front of the duck's right foot ([0.09, -0.042, 0.035] in trunk yaw frame, as in miniduck_sim/tasks/ball_kick.py). */
  spawnBallInFrontOfDuck(): void {
    if (this.ballQposAdr < 0) return;
    const qpos = this.data.qpos as Float64Array;
    const qvel = this.data.qvel as Float64Array;
    const f = this.freeQposAdr;
    const tx = qpos[f + 0];
    const ty = qpos[f + 1];
    const qw = qpos[f + 3];
    const qx = qpos[f + 4];
    const qy = qpos[f + 5];
    const qz = qpos[f + 6];
    const yaw = Math.atan2(
      2 * (qw * qz + qx * qy),
      1 - 2 * (qy * qy + qz * qz),
    );
    const localX = 0.09;
    const localY = -0.042;
    const bx = tx + Math.cos(yaw) * localX - Math.sin(yaw) * localY;
    const by = ty + Math.sin(yaw) * localX + Math.cos(yaw) * localY;

    const b = this.ballQposAdr;
    qpos[b + 0] = bx;
    qpos[b + 1] = by;
    qpos[b + 2] = 0.035;
    qpos[b + 3] = 1.0;
    qpos[b + 4] = 0.0;
    qpos[b + 5] = 0.0;
    qpos[b + 6] = 0.0;
    for (let i = 0; i < 6; i++) qvel[this.ballDofAdr + i] = 0;
    this.mujoco.mj_forward(this.model, this.data);
  }

  hardStop(): void {
    this.firmware.hardStop();
  }

  setGrabTarget(worldMujocoPos: [number, number, number] | null): void {
    this.grabTarget = worldMujocoPos;
    if (!worldMujocoPos && this.data) {
      const xfrc = this.data.xfrc_applied as Float64Array;
      const a = this.trunkBodyId * 6;
      xfrc[a] = 0;
      xfrc[a + 1] = 0;
      xfrc[a + 2] = 0;
    }
  }

  private applyGrabSpring(): void {
    const xfrc = this.data.xfrc_applied as Float64Array;
    const a = this.trunkBodyId * 6;
    if (!this.grabTarget) {
      xfrc[a] = 0;
      xfrc[a + 1] = 0;
      xfrc[a + 2] = 0;
      return;
    }
    const qpos = this.data.qpos as Float64Array;
    const qvel = this.data.qvel as Float64Array;
    const f = this.freeQposAdr;
    const K = 85;
    const D = Math.sqrt(K);
    let fx = K * (this.grabTarget[0] - qpos[f + 0]) - D * qvel[0];
    let fy = K * (this.grabTarget[1] - qpos[f + 1]) - D * qvel[1];
    let fz = K * (this.grabTarget[2] - qpos[f + 2]) - D * qvel[2];
    const mag = Math.hypot(fx, fy, fz);
    if (mag > 160) {
      const s = 160 / mag;
      fx *= s;
      fy *= s;
      fz *= s;
    }
    xfrc[a] = this.trunkMass * fx;
    xfrc[a + 1] = this.trunkMass * fy;
    xfrc[a + 2] = this.trunkMass * fz;
  }

  /** Load a user-supplied local .onnx (+ optional companion .json) and activate it. */
  async loadCustomPolicy(
    onnxBytes: Uint8Array,
    onnxFileName: string,
    jsonText?: string,
  ): Promise<CustomPolicyLoadResult> {
    const warnings: string[] = [];
    const session = await ort.InferenceSession.create(onnxBytes, {
      executionProviders: ["wasm"],
    });

    // Strict input/output name & shape check via smoke inference on zero obs
    if (!session.inputNames.includes("obs")) {
      throw new Error(
        `ONNX 输入名不匹配：期望 "obs"，实际为 [${session.inputNames.join(", ")}]`,
      );
    }
    if (!session.outputNames.includes("actions")) {
      throw new Error(
        `ONNX 输出名不匹配：期望 "actions"，实际为 [${session.outputNames.join(", ")}]`,
      );
    }
    const smokeOut = await session.run({
      obs: new ort.Tensor("float32", new Float32Array(OBS_DIM), [1, OBS_DIM]),
    });
    const actTensor = smokeOut.actions;
    if (!actTensor || actTensor.data.length !== ACT_DIM) {
      throw new Error(
        `ONNX 输出维度不匹配：期望 [1, ${ACT_DIM}]，实际输出长度 ${actTensor?.data.length ?? 0}`,
      );
    }

    let config: PolicyConfigV1;
    if (jsonText) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonText);
      } catch (err) {
        throw new Error(`策略配置 JSON 解析失败: ${(err as Error).message}`);
      }
      const errs = validatePolicyConfig(parsed);
      if (errs.length > 0) {
        throw new Error(`策略配置 JSON 校验未通过:\n- ${errs.join("\n- ")}`);
      }
      config = parsed as PolicyConfigV1;

      if (config.hashes?.onnx_sha256) {
        const actualHash = await sha256Hex(onnxBytes);
        if (actualHash && actualHash !== config.hashes.onnx_sha256) {
          throw new Error(
            `ONNX 文件与配置 JSON 的 SHA-256 不一致（配置期望 ${config.hashes.onnx_sha256.slice(0, 12)}…，实际 ${actualHash.slice(0, 12)}…）`,
          );
        }
      }
      if (config.hardware_id !== this.hardware.hardware_id) {
        warnings.push(
          `配置硬件版本为 ${config.hardware_id}，当前仿真为 ${this.hardware.hardware_id}`,
        );
      }
    } else {
      const meta = parseOnnxMetadata(onnxBytes);
      const shipped = [...this.factory.values()].map((f) => f.config);
      const fallback = buildFallbackConfigFromOnnx(meta, onnxFileName, this.hardware, shipped);
      config = fallback.config;
      warnings.push(...fallback.warnings);
    }

    // Verify joint order matches MiniDuck 14 joints
    for (let i = 0; i < ACT_DIM; i++) {
      if (config.joint_names[i] !== CANONICAL_JOINT_NAMES[i]) {
        throw new Error(
          `关节顺序不匹配：第 ${i} 维期望 "${CANONICAL_JOINT_NAMES[i]}"，策略配置为 "${config.joint_names[i]}"`,
        );
      }
    }

    this.dropLocalFiles();
    const customKey = `custom:${config.slot}`;
    const storedCfg: PolicyConfigV1 = { ...config, slot: customKey };
    this.sessions.set(customKey, session);
    this.labels.set(customKey, `自定义: ${config.name}`);
    this.localFiles.set(customKey, { move: "全部动作", fileName: onnxFileName });
    this.firmware.registerPolicy(storedCfg);
    this.firmware.setCustomPolicy(customKey, this.simTimeMs);
    this.reset("standing");
    return { config: storedCfg, warnings };
  }

  /** Let a local `.mdp` do the move it is made for, as an uploaded file does on the robot, and start over standing. */
  loadLocalMdp({ mdp, fileName, slot }: LocalMdp): void {
    const { config, label } = this.factory.get(slot)!;
    if (this.firmware.getCustomSlot()) this.useFactoryPolicies(); // a local .onnx no longer runs the whole duck
    this.registerMdpPolicy(slot, mdp, configFromMdp(mdp, config, slot, fileName), `${label} · ${fileName}（int8）`);
    this.localFiles.set(slot, { move: label, fileName: `${fileName}（int8）` });
    this.reset("standing");
  }

  getLocalFiles(): ReadonlyMap<string, { move: string; fileName: string }> {
    return this.localFiles;
  }

  private dropLocalFiles(): void {
    for (const slot of this.localFiles.keys()) {
      const shipped = this.factory.get(slot);
      if (!shipped) continue; // the slot of a local .onnx
      this.mdpPolicies.delete(slot);
      this.labels.set(slot, shipped.label);
      this.firmware.registerPolicy(shipped.config);
    }
    this.localFiles.clear();
  }

  /** Return to the built-in 6-slot factory firmware mode. */
  useFactoryPolicies(): void {
    this.dropLocalFiles();
    this.firmware.setCustomPolicy(null, this.simTimeMs);
  }

  getCustomSlot(): string | null {
    return this.firmware.getCustomSlot();
  }

  getFirmware(): FirmwareController {
    return this.firmware;
  }

  getSimTimeMs(): number {
    return this.simTimeMs;
  }

  registerMdpPolicy(slot: string, mdp: MdpPolicy, cfg: PolicyConfigV1, label = `pyduck: ${mdp.slot}`): void {
    this.mdpPolicies.set(slot, mdp);
    this.labels.set(slot, label);
    this.firmware.registerPolicy(cfg);
  }

  unregisterMdpPolicy(slot: string): void {
    this.mdpPolicies.delete(slot);
    this.labels.delete(slot);
    this.firmware.unregisterPolicy(slot);
  }

  getHeadImu(): {
    gravityMg: [number, number, number];
    gyroRadS: [number, number, number];
  } {
    const bodyId = this.headBodyId >= 0 ? this.headBodyId : this.trunkBodyId;
    if (!this.data) {
      return { gravityMg: [0, 0, -1000], gyroRadS: [0, 0, 0] };
    }
    const xquat = this.data.xquat as Float64Array;
    const off = bodyId * 4;
    const g = computeProjectedGravity(
      xquat[off + 0],
      xquat[off + 1],
      xquat[off + 2],
      xquat[off + 3],
    );
    const cvel = this.data.cvel as Float64Array | undefined;
    let gx = 0;
    let gy = 0;
    let gz = 0;
    if (cvel && cvel.length >= (bodyId + 1) * 6) {
      const vOff = bodyId * 6;
      gx = cvel[vOff + 0];
      gy = cvel[vOff + 1];
      gz = cvel[vOff + 2];
    }
    return {
      gravityMg: [g[0] * 1000, g[1] * 1000, g[2] * 1000],
      gyroRadS: [gx, gy, gz],
    };
  }

  /**
   * Estimate forward ToF distance (mm) to arena ball within VL53L1X cone (~27 deg FoV).
   * Matches firmware near-field filter (<60 mm discarded) and -1 when open space.
   */
  measureTof(): { mm: number; valid: boolean } {
    if (!this.data || this.ballQposAdr < 0) return { mm: -1, valid: false };
    const qpos = this.data.qpos as Float64Array;
    const bx = qpos[this.ballQposAdr + 0];
    const by = qpos[this.ballQposAdr + 1];
    const bz = qpos[this.ballQposAdr + 2];
    const f = this.freeQposAdr;
    const tx = qpos[f + 0];
    const ty = qpos[f + 1];
    const tz = qpos[f + 2];
    const qw = qpos[f + 3];
    const qx = qpos[f + 4];
    const qy = qpos[f + 5];
    const qz = qpos[f + 6];
    const yaw = Math.atan2(
      2 * (qw * qz + qx * qy),
      1 - 2 * (qy * qy + qz * qz),
    );
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const dx = bx - tx;
    const dy = by - ty;
    const dz = bz - tz;
    const dist3d = Math.hypot(dx, dy, dz);
    if (dist3d > 2.05) return { mm: -1, valid: false };
    const fwd2d = dx * cosY + dy * sinY;
    if (fwd2d <= 0.02) return { mm: -1, valid: false };
    const lat2d = Math.abs(-dx * sinY + dy * cosY);
    // Horizontal forward cone (~27 deg FoV + 0.035m ball radius margin)
    if (lat2d > fwd2d * 0.55 + 0.05) return { mm: -1, valid: false };
    const surfaceMm = Math.round(Math.max(0, dist3d - 0.035) * 1000);
    if (surfaceMm < 60 || surfaceMm > 2000) return { mm: -1, valid: false };
    return { mm: surfaceMm, valid: true };
  }

  getServoDiagnosticsData(): {
    busVoltage: number;
    currentsMa: number[];
    peakMa: number[];
    voltageHistory: number[];
  } {
    const kt = this.bam?.params.kt || 0.25;
    const currentsMa: number[] = [];
    const peakMa: number[] = [];
    for (let i = 0; i < ACT_DIM; i++) {
      const ma = this.bam
        ? Math.round((Math.abs(this.bam.prevMotorTorque[i]) / kt) * 1000)
        : 0;
      if (ma > this.peakCurrentMa[i]) this.peakCurrentMa[i] = ma;
      currentsMa.push(ma);
      peakMa.push(Math.round(this.peakCurrentMa[i]));
    }
    return {
      busVoltage: this.bam?.lastBusVoltage ?? 6.0,
      currentsMa,
      peakMa,
      voltageHistory: this.voltageHistory.slice(-64),
    };
  }

  /**
   * Execute one 50 Hz control step (inference + 4 x 200 Hz BAM/MuJoCo substeps).
   */
  async stepControl(
    remote: RemoteInputState,
  ): Promise<{ snapshot: TelemetrySnapshot; sounds: SoundTag[] } | null> {
    if (this.stepping) return null;
    this.stepping = true;
    try {
      const qpos = this.data.qpos as Float64Array;
      const qvel = this.data.qvel as Float64Array;
      const sens = this.data.sensordata as Float64Array;
      const xquat = this.data.xquat as Float64Array;

      const tOff = this.trunkBodyId * 4;
      const qw = xquat[tOff + 0];
      const qx = xquat[tOff + 1];
      const qy = xquat[tOff + 2];
      const qz = xquat[tOff + 3];

      const gyro: [number, number, number] = [
        sens[this.imuGyroAdr + 0],
        sens[this.imuGyroAdr + 1],
        sens[this.imuGyroAdr + 2],
      ];
      const projGravity = computeProjectedGravity(qw, qx, qy, qz);
      const eulerDeg = quatToEulerDeg(qw, qx, qy, qz);

      for (let i = 0; i < ACT_DIM; i++) {
        this.jointPosBuf[i] = qpos[this.qposIndices[i]];
        this.jointVelBuf[i] = qvel[this.dofIndices[i]];
      }

      const prep = this.firmware.prepareStep(
        this.simTimeMs,
        CTRL_DT,
        gyro,
        projGravity,
        this.jointPosBuf,
        this.jointVelBuf,
        remote,
      );

      this.bam.torqueEnabled = prep.torqueEnabled;
      if (!prep.skipInference) {
        const mdp = this.mdpPolicies.get(prep.activeSlot);
        if (mdp) {
          runMdpInt8(mdp, prep.obs, this.mdpActBuf);
          this.firmware.applyAction(this.mdpActBuf, this.targetBuf);
          this.bam.setTarget(this.targetBuf);
        } else {
          const session = this.sessions.get(prep.activeSlot);
          if (!session) throw new Error(`未找到策略会话: ${prep.activeSlot}`);
          const feed = new ort.Tensor("float32", prep.obs, [1, OBS_DIM]);
          const out = await session.run({ obs: feed });
          const rawAct = out.actions.data as Float32Array;
          this.firmware.applyAction(rawAct, this.targetBuf);
          this.bam.setTarget(this.targetBuf);
        }
      }
      // 4 x 5 ms physics substeps with full BAM actuator & friction update
      for (let s = 0; s < DECIMATION; s++) {
        this.applyGrabSpring();
        this.bam.update({
          time: this.data.time,
          qpos: this.data.qpos,
          qvel: this.data.qvel,
          ctrl: this.data.ctrl,
          qfrc_bias: this.data.qfrc_bias,
          qfrc_constraint: this.data.qfrc_constraint,
          qfrc_actuator: this.data.qfrc_actuator,
          efc_id: this.data.efc_id,
          efc_type: this.data.efc_type,
          efc_force: this.data.efc_force,
          dof_frictionloss: this.model.dof_frictionloss,
          dof_damping: this.model.dof_damping,
        });
        this.mujoco.mj_step(this.model, this.data);
      }
      this.simTimeMs += CTRL_DT * 1000;

      // Guard against NaN solver explosion
      const rootZ = (this.data.qpos as Float64Array)[this.freeQposAdr + 2];
      if (!Number.isFinite(rootZ)) {
        this.reset("standing");
      }

      // Compute actual body-frame linear velocity + yaw rate for velocity tracking plot
      let actVx = 0;
      let actVy = 0;
      if (this.imuLinVelAdr >= 0) {
        const sAfter = this.data.sensordata as Float64Array;
        actVx = sAfter[this.imuLinVelAdr + 0];
        actVy = sAfter[this.imuLinVelAdr + 1];
      }
      const actWz = gyro[2];

      if (++this.voltHistTick % 5 === 0) {
        this.voltageHistory.push(this.bam.lastBusVoltage);
        if (this.voltageHistory.length > 64) this.voltageHistory.shift();
      }
      for (let i = 0; i < ACT_DIM; i++) {
        this.targetF32Buf[i] = this.targetBuf[i];
      }
      this.obsSnapshotBuf.set(prep.obs);

      const snapshot: TelemetrySnapshot = {
        time: this.simTimeMs / 1000,
        state: prep.state,
        activeSlot: prep.activeSlot,
        activeLabel: this.labels.get(prep.activeSlot) ?? prep.activeSlot,
        mouthOpen: prep.mouthOpen,
        busVoltage: this.bam.lastBusVoltage,
        maxTorqueRatio: this.bam.lastMaxTorqueRatio,
        gyro,
        projGravity,
        eulerDeg,
        cmdVel: prep.cmdVel,
        actualVel: [actVx, actVy, actWz],
        jointPos: this.jointPosBuf,
        jointTarget: this.targetF32Buf,
        obs: this.obsSnapshotBuf,
      };
      this.ring.push(snapshot);
      this.lastSnapshot = snapshot;
      return { snapshot, sounds: prep.soundEvents };
    } finally {
      this.stepping = false;
    }
  }

  /** Read fresh body poses from MuJoCo WASM heap for Three.js rendering. */
  readBodyPoses(): BodyPoseMap {
    const xpos = this.data.xpos as Float64Array;
    const xquat = this.data.xquat as Float64Array;
    const out: BodyPoseMap = {};
    for (const { name, id } of this.trackedBodies) {
      const p = id * 3;
      const q = id * 4;
      out[name] = {
        pos: [xpos[p], xpos[p + 1], xpos[p + 2]],
        quat: [xquat[q], xquat[q + 1], xquat[q + 2], xquat[q + 3]],
      };
    }
    return out;
  }

  getTrunkWorldPos(): [number, number, number] {
    const xpos = this.data.xpos as Float64Array;
    const p = this.trunkBodyId * 3;
    return [xpos[p], xpos[p + 1], xpos[p + 2]];
  }
}
