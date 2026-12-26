/**
 * Browser-side MuJoCo WASM kinematics & SuperMimic closed-loop physics runner.
 *
 * Powers two modes seamlessly on static GitHub Pages:
 *   1. Zero-latency kinematic preview + MuJoCo foot-sole ground placement (for choreography & pose builder).
 *   2. Real 200 Hz MuJoCo + HD-1910 BAM physics try-out when a SuperMimic `.onnx` or `.mdp` policy is loaded.
 *      Moves marked for a dedicated policy (`CompiledTrajectory.skillSegments`) are handed to it as on the board.
 */
import * as ort from "onnxruntime-web/wasm";
import { FeetechBamController } from "../sim/bamActuator";
import { FALL_CONFIRM_TICKS, FALL_GZ_MAX } from "../sim/firmwareController";
import { type MdpPolicy, parseMdpBlob, runMdpInt8, selftestMdp } from "../sim/mdpPolicy";
import { CANONICAL_DEFAULT_POSE, CANONICAL_JOINT_NAMES, validatePolicyConfig } from "../sim/policyConfig";
import { type BodyPoseMap, computeProjectedGravity } from "../sim/simEngine";
import { ACT_DIM, DECIMATION, type HardwareBundle, OBS_DIM, type PolicyConfigV1 } from "../sim/types";
import {
  computeFastMinSoleZ,
  evalFastKinematics,
  fetchBytesWithProgress,
  type KinematicsSpec,
} from "./kinematics";
import { buildSuperMimicRefCondition, quatApplyInverse, REF_COND_DIM, sideAxisAngles } from "./math";
import { type HandOver, TRACK_SKILL, TrackTimeline } from "./trackTimeline";
import type { ColMeshesPackMeta, CompiledTrajectory, DefaultTrackerModelMeta } from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */
type MujocoModule = any;

const PROPRIO_DIM = 48;
const PROPRIO_COMPACT_DIM = 34;
const HEAD_YAW = CANONICAL_JOINT_NAMES.indexOf("head_yaw");
/** Neck and head joints: they have their own low-pass and do not count when judging how still the body is. */
const isHeadJoint = (j: number) => j >= 5 && j <= 8;

export interface SuperMimicModelInfo {
  name: string;
  format: "onnx" | "mdp";
  obsDim: number;
  historyLen: number;
  legsAlpha: number;
  headAlpha: number;
  limitJointTargets: boolean;
  bundled: boolean;
}

export interface PhysicsStepMetrics {
  /** Dance frame played in this tick, and the one that comes next: the same one while a landing is awaited. */
  frame: number;
  nextFrame: number;
  /** Dedicated policy in control; null = the tracker. */
  driver: string | null;
  handOver: HandOver;
  /** Mouth opening 0..1: the choreography's; a dedicated policy keeps it shut unless its move is done with the beak. */
  mouth: number;
  poses: BodyPoseMap;
  projGravity: [number, number, number];
  rootPos: [number, number, number];
  jointRmseDeg: number;
  headYawDeg: number;
  headRollDeg: number;
  /** Trunk heading minus the reference heading, + = turned left; stays meaningful upside down. */
  headingErrDeg: number;
  /** Sideways lean of the trunk minus the reference's. */
  leanErrDeg: number;
  fallen: boolean;
  busVoltage: number;
}

function inferHistoryLen(obsDim: number): number {
  const rem = obsDim - PROPRIO_DIM - REF_COND_DIM;
  if (rem === 0) return 1;
  if (rem > 0 && rem % PROPRIO_COMPACT_DIM === 0) {
    return 1 + rem / PROPRIO_COMPACT_DIM;
  }
  throw new Error(
    `模型输入维度 ${obsDim} 不符合 SuperMimic 规范（期望 192 或 192 + 34×(H-1)，如 H=8 对应 430）`,
  );
}

export class DanceSimRunner {
  private mujoco: MujocoModule = null;
  private model: any = null;
  private data: any = null;
  /** Separate MjData for kinematics/ground-clearance fallback if kinematics.json is absent. */
  private kinData: any = null;
  private kinematics: KinematicsSpec | null = null;
  private physicsInitPromise: Promise<void> | null = null;
  private bam!: FeetechBamController;

  hardware!: HardwareBundle;
  private qposIndices: number[] = [];
  private dofIndices: number[] = [];
  private jointLower: number[] = [];
  private jointUpper: number[] = [];
  private freeQposAdr = 0;
  private freeDofAdr = 0;
  private imuGyroAdr = 0;
  private trunkBodyId = 1;
  private soleGeomIds: number[] = [];
  private trackedBodies: Array<{ name: string; id: number }> = [];

  // Optional loaded SuperMimic tracker model
  private onnxSession: ort.InferenceSession | null = null;
  private mdpPolicy: MdpPolicy | null = null;
  modelInfo: SuperMimicModelInfo | null = null;

  // Closed-loop SuperMimic state
  private historyBuf: Float32Array[] = [];
  private obsBuf = new Float32Array(192);
  private lastAction = new Float32Array(ACT_DIM);
  private smoothTarget = new Float64Array(ACT_DIM);
  private rawTarget = new Float64Array(ACT_DIM);
  private mdpOutBuf = new Float32Array(ACT_DIM);
  private consecutiveTiltTicks = 0;
  private stepping: Promise<unknown> = Promise.resolve();

  // Dedicated 61-input policies (the factory forward roll, ...) and whose turn it is
  private readonly skills = new Map<string, { session: ort.InferenceSession; config: PolicyConfigV1 }>();
  private timeline = new TrackTimeline({ frames: 0, rootQuat: new Float32Array(0), skillSegments: [] }, () => 0);
  private readonly skillObs = new Float32Array(OBS_DIM);
  private smoothing = false;
  private blendTicks = 0;
  private readonly blendFrom = new Float64Array(ACT_DIM);

  /**
   * Stage-1 instant boot (ZERO WASM): loads only `hardware.json` (1 KB) + `kinematics.json` (2 KB)
   * so 3D choreography preview, pose sculpting, and `.npz` export open in seconds even on slow networks.
   */
  async initFast(kinematicsPath = "dance/kinematics.json"): Promise<void> {
    const base = new URL("./", window.location.href);
    const assetUrl = (rel: string) => new URL(rel, base).href;
    const [hwBytes, kinBytes] = await Promise.all([
      fetchBytesWithProgress(assetUrl("miniduck/hardware.json")),
      fetchBytesWithProgress(assetUrl(`miniduck/${kinematicsPath}`), { cache: "no-cache" }),
    ]);
    this.hardware = JSON.parse(new TextDecoder().decode(hwBytes)) as HardwareBundle;
    this.kinematics = JSON.parse(new TextDecoder().decode(kinBytes)) as KinematicsSpec;
  }

  isPhysicsReady(): boolean {
    return this.model !== null && this.data !== null;
  }

  /**
   * Stage-2 lazy physics bootstrap: loads MuJoCo WASM, packed collision hulls (1 request),
   * and optional bundled SuperMimic policy with live byte progress & automatic retries.
   */
  async ensurePhysicsReady(
    colMeshesPack?: ColMeshesPackMeta,
    defaultModel?: DefaultTrackerModelMeta,
    onProgress?: (msg: string, pct: number) => void,
  ): Promise<void> {
    if (this.isPhysicsReady()) {
      if (defaultModel && !this.modelInfo) {
        onProgress?.("加载内置 SuperMimic 跟踪策略…", 80);
        await this.loadBundledSuperMimicModel(
          defaultModel.path,
          defaultModel.name,
          defaultModel.sha256,
          defaultModel.bytes,
          (loaded, total) => {
            const p = total > 0 ? Math.min(98, 70 + Math.round((loaded / total) * 28)) : 85;
            onProgress?.(`加载内置 SuperMimic 策略… ${p}%`, p);
          },
        );
      }
      onProgress?.("200 Hz 物理引擎就绪", 100);
      return;
    }

    if (!this.physicsInitPromise) {
      this.physicsInitPromise = this.initPhysicsInternal(colMeshesPack, defaultModel, onProgress).catch((err) => {
        this.physicsInitPromise = null;
        throw err;
      });
    }
    await this.physicsInitPromise;
  }

  private async initPhysicsInternal(
    colMeshesPack?: ColMeshesPackMeta,
    defaultModel?: DefaultTrackerModelMeta,
    onProgress?: (msg: string, pct: number) => void,
  ): Promise<void> {
    const base = new URL("./", window.location.href);
    const assetUrl = (rel: string) => new URL(rel, base).href;

    ort.env.wasm.wasmPaths = assetUrl("vendor/ort/");
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = "error";

    // Track combined byte progress across MuJoCo WASM (~10.9 MB) + col_meshes (~4.1 MB) + optional model (~2 MB)
    const estWasm = 10_927_842;
    const estCol = colMeshesPack?.totalBytes ?? 4_144_824;
    const estModel = defaultModel && !this.modelInfo ? defaultModel.bytes : 0;
    const totalEst = estWasm + estCol + estModel;
    let wasmDone = 0;
    let colDone = 0;
    let modelDone = 0;
    const emit = (label: string) => {
      const done = wasmDone + colDone + modelDone;
      const pct = Math.min(96, Math.round((done / Math.max(1, totalEst)) * 96));
      onProgress?.(`${label} ${pct}%`, pct);
    };

    onProgress?.("下载 200 Hz MuJoCo 物理引擎… 0%", 2);
    const mjUrl = assetUrl("vendor/mujoco/mujoco.js");
    const [mjMod, wasmBytes, xmlBytes, hwBytes] = await Promise.all([
      import(/* @vite-ignore */ mjUrl),
      fetchBytesWithProgress(assetUrl("vendor/mujoco/mujoco.wasm"), {
        expectedBytes: estWasm,
        onProgress: (loaded) => {
          wasmDone = Math.min(estWasm, loaded);
          emit("下载物理引擎");
        },
      }),
      fetchBytesWithProgress(assetUrl("miniduck/robot_physics.xml")),
      this.hardware ? Promise.resolve(null) : fetchBytesWithProgress(assetUrl("miniduck/hardware.json")),
    ]);

    if (hwBytes) {
      this.hardware = JSON.parse(new TextDecoder().decode(hwBytes)) as HardwareBundle;
    }
    const xmlText = new TextDecoder().decode(xmlBytes);

    onProgress?.("初始化 MuJoCo 物理核并载入碰撞体…", Math.min(90, Math.round((estWasm / totalEst) * 96)));
    const [mujocoMod, colPackBytes] = await Promise.all([
      mjMod.default({ wasmBinary: wasmBytes }),
      colMeshesPack
        ? fetchBytesWithProgress(
            (() => {
              const u = new URL(`miniduck/${colMeshesPack.binary}`, base);
              u.searchParams.set("v", colMeshesPack.sha256.slice(0, 12));
              return u.href;
            })(),
            {
              expectedBytes: colMeshesPack.totalBytes,
              onProgress: (loaded) => {
                colDone = Math.min(estCol, loaded);
                emit("下载碰撞几何");
              },
            },
          )
        : Promise.resolve(null),
    ]);

    this.mujoco = mujocoMod;
    const vfs = new this.mujoco.MjVFS();
    if (colMeshesPack && colPackBytes) {
      for (const entry of colMeshesPack.entries) {
        const slice = colPackBytes.subarray(entry.byteOffset, entry.byteOffset + entry.byteLength);
        vfs.addBuffer(`col_meshes/${entry.file}`, slice);
      }
      colDone = estCol;
    } else {
      await Promise.all(
        this.hardware.col_meshes.map(async (f) => {
          const bytes = await fetchBytesWithProgress(assetUrl(`miniduck/col_meshes/${f}`));
          vfs.addBuffer(`col_meshes/${f}`, bytes);
        }),
      );
      colDone = estCol;
    }

    this.model = this.mujoco.MjModel.from_xml_string(xmlText, vfs);
    this.data = new this.mujoco.MjData(this.model);
    this.kinData = new this.mujoco.MjData(this.model);

    this.qposIndices = [];
    this.dofIndices = [];
    this.jointLower = [];
    this.jointUpper = [];
    this.soleGeomIds = [];
    this.trackedBodies = [];

    const mjObj = this.mujoco.mjtObj;
    const actIds: number[] = [];
    const jntIds: number[] = [];
    for (const jname of CANONICAL_JOINT_NAMES) {
      const jid = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_JOINT.value, jname);
      const aid = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_ACTUATOR.value, jname);
      if (jid < 0 || aid < 0) throw new Error(`模型缺少关节: ${jname}`);
      jntIds.push(jid);
      actIds.push(aid);
      this.qposIndices.push(this.model.jnt_qposadr[jid]);
      this.dofIndices.push(this.model.jnt_dofadr[jid]);
      const rng = this.hardware.joint_ranges[jname] ?? [-Math.PI, Math.PI];
      this.jointLower.push(rng[0]);
      this.jointUpper.push(rng[1]);
    }

    const freeId = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_JOINT.value, "trunk_base_freejoint");
    this.freeQposAdr = this.model.jnt_qposadr[freeId];
    this.freeDofAdr = this.model.jnt_dofadr[freeId];
    this.trunkBodyId = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_BODY.value, "trunk_base");
    const gyroId = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_SENSOR.value, "imu_ang_vel");
    this.imuGyroAdr = this.model.sensor_adr[gyroId];

    for (const gname of ["left_foot_collision", "right_foot_collision"]) {
      const gid = this.mujoco.mj_name2id(this.model, mjObj.mjOBJ_GEOM.value, gname);
      if (gid >= 0) this.soleGeomIds.push(gid);
    }

    for (let b = 1; b < this.model.nbody; b++) {
      const bname = this.mujoco.mj_id2name(this.model, mjObj.mjOBJ_BODY.value, b);
      if (bname && bname !== "ball") {
        this.trackedBodies.push({ name: bname, id: b });
      }
    }

    this.bam = new FeetechBamController(
      this.hardware.bam,
      actIds,
      jntIds,
      this.qposIndices,
      this.dofIndices,
    );

    if (defaultModel && !this.modelInfo) {
      emit("加载 SuperMimic 跟踪策略");
      await this.loadBundledSuperMimicModel(
        defaultModel.path,
        defaultModel.name,
        defaultModel.sha256,
        defaultModel.bytes,
        (loaded) => {
          modelDone = Math.min(estModel, loaded);
          emit("加载 SuperMimic 策略");
        },
      );
    }
    onProgress?.("200 Hz 物理引擎就绪", 100);
  }

  /** Fast forward-kinematics query returning lowest foot-sole Z height (m) for ground placement. */
  computeMinSoleZ(
    rootPos: readonly [number, number, number],
    rootQuat: readonly [number, number, number, number],
    jointPos: ArrayLike<number>,
  ): number {
    if (this.kinematics) {
      return computeFastMinSoleZ(this.kinematics, rootPos, rootQuat, jointPos);
    }
    const kd = this.kinData;
    kd.qpos[this.freeQposAdr] = rootPos[0];
    kd.qpos[this.freeQposAdr + 1] = rootPos[1];
    kd.qpos[this.freeQposAdr + 2] = rootPos[2];
    kd.qpos[this.freeQposAdr + 3] = rootQuat[0];
    kd.qpos[this.freeQposAdr + 4] = rootQuat[1];
    kd.qpos[this.freeQposAdr + 5] = rootQuat[2];
    kd.qpos[this.freeQposAdr + 6] = rootQuat[3];
    for (let j = 0; j < ACT_DIM; j++) {
      kd.qpos[this.qposIndices[j]] = jointPos[j];
    }
    this.mujoco.mj_kinematics(this.model, kd);
    let minZ = 1.0;
    for (const gid of this.soleGeomIds) {
      const z = kd.geom_xpos[gid * 3 + 2];
      if (z < minZ) minZ = z;
    }
    return minZ;
  }

  /** Evaluate exact body poses for instant 0-latency choreography / pose preview (zero WASM needed). */
  evalKinematics(
    rootPos: readonly [number, number, number],
    rootQuat: readonly [number, number, number, number],
    jointPos: ArrayLike<number>,
  ): { poses: BodyPoseMap; projGravity: [number, number, number] } {
    if (this.kinematics) {
      const { poses, projGravity } = evalFastKinematics(this.kinematics, rootPos, rootQuat, jointPos);
      return { poses, projGravity };
    }
    this.computeMinSoleZ(rootPos, rootQuat, jointPos);
    const poses = this.readBodyPoses(this.kinData);
    const g = computeProjectedGravity(rootQuat[0], rootQuat[1], rootQuat[2], rootQuat[3]);
    return { poses, projGravity: g };
  }

  /** Fetch and load a bundled SuperMimic policy from `miniduck/<relPath>` (static-host safe). */
  async loadBundledSuperMimicModel(
    relPath: string,
    displayName?: string,
    cacheBust?: string,
    expectedBytes?: number,
    onProgress?: (loadedBytes: number, totalBytes: number) => void,
  ): Promise<SuperMimicModelInfo> {
    const base = new URL("./", window.location.href);
    const url = new URL(`miniduck/${relPath}`, base);
    if (cacheBust) url.searchParams.set("v", cacheBust.slice(0, 12));
    const bytes = await fetchBytesWithProgress(url.href, {
      cache: "no-cache",
      expectedBytes,
      onProgress,
    });
    const info = await this.loadSuperMimicModel(bytes, relPath, true);
    if (displayName) info.name = displayName;
    return info;
  }

  /** Load a user-supplied or bundled SuperMimic `.onnx` or `.mdp` policy for live MuJoCo physics try-out. */
  async loadSuperMimicModel(
    bytes: Uint8Array,
    filename: string,
    bundled = false,
  ): Promise<SuperMimicModelInfo> {
    const lower = filename.toLowerCase();
    if (lower.endsWith(".mdp")) {
      const pol = parseMdpBlob(bytes);
      if (pol.actDim !== ACT_DIM) {
        throw new Error(`策略输出维度为 ${pol.actDim}，期望 14`);
      }
      const mismatches = selftestMdp(pol);
      if (mismatches !== 0) {
        throw new Error(`策略 INT8 自检失败（${mismatches} 处与板端测试向量不一致）`);
      }
      const historyLen = inferHistoryLen(pol.obsDim);
      this.mdpPolicy = pol;
      this.onnxSession = null;
      this.modelInfo = {
        name: pol.name || filename,
        format: "mdp",
        obsDim: pol.obsDim,
        historyLen,
        legsAlpha: pol.legsAlpha,
        headAlpha: pol.headAlpha,
        limitJointTargets: pol.limitJointTargets,
        bundled,
      };
      this.obsBuf = new Float32Array(pol.obsDim);
      return this.modelInfo;
    }

    // ONNX path: probe input dimension by creating an InferenceSession
    const sess = await ort.InferenceSession.create(bytes, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    const inName = sess.inputNames[0];
    // Try H=8 (430) then H=1 (192) if metadata dims aren't exposed directly in ORT web
    let obsDim = 0;
    for (const candidate of [430, 192, 432]) {
      try {
        const probe = new ort.Tensor("float32", new Float32Array(candidate), [1, candidate]);
        const res = await sess.run({ [inName]: probe });
        const out = res[sess.outputNames[0]];
        if (out && out.data.length === ACT_DIM) {
          obsDim = candidate;
          break;
        }
      } catch {
        // Try next candidate dimension
      }
    }
    if (obsDim === 0) {
      throw new Error("无法识别该 .onnx 的 SuperMimic 输入维度（支持 192 或 430 维输入、14 维输出）");
    }
    const historyLen = obsDim === 432 ? 8 : inferHistoryLen(obsDim);
    this.onnxSession = sess;
    this.mdpPolicy = null;
    this.modelInfo = {
      name: filename.replace(/\.onnx$/i, ""),
      format: "onnx",
      obsDim,
      historyLen,
      legsAlpha: 1.0,
      headAlpha: 1.0,
      limitJointTargets: true,
      bundled,
    };
    this.obsBuf = new Float32Array(obsDim);
    return this.modelInfo;
  }

  /** Fetch bundled dedicated policies (`miniduck/policies/<slot>`), unless already loaded. */
  async loadSkillPolicies(slots: readonly string[]): Promise<void> {
    const base = new URL("./", window.location.href);
    await Promise.all(
      slots.filter((slot) => !this.skills.has(slot)).map(async (slot) => {
        const [json, onnx] = await Promise.all(
          ["json", "onnx"].map((ext) => fetchBytesWithProgress(new URL(`miniduck/policies/${slot}.${ext}`, base).href)),
        );
        const config = JSON.parse(new TextDecoder().decode(json)) as PolicyConfigV1;
        const problems = validatePolicyConfig(config);
        if (problems.length > 0) throw new Error(`专用策略 ${slot} 的配置无效：${problems[0]}`);
        const session = await ort.InferenceSession.create(onnx, { executionProviders: ["wasm"] });
        this.skills.set(slot, { session, config });
      }),
    );
  }

  /** Initialize physical MuJoCo state cleanly on frame `startFrame` of the compiled dance. */
  resetPhysicsToTrajectory(traj: CompiledTrajectory, startFrame = 0): {
    poses: BodyPoseMap;
    projGravity: [number, number, number];
  } {
    const f = Math.min(Math.max(0, startFrame), Math.max(0, traj.frames - 1));
    this.mujoco.mj_resetData(this.model, this.data);
    const rq: [number, number, number, number] = [
      traj.rootQuat[f * 4],
      traj.rootQuat[f * 4 + 1],
      traj.rootQuat[f * 4 + 2],
      traj.rootQuat[f * 4 + 3],
    ];
    this.data.qpos[this.freeQposAdr] = traj.rootPos[f * 3];
    this.data.qpos[this.freeQposAdr + 1] = traj.rootPos[f * 3 + 1];
    this.data.qpos[this.freeQposAdr + 2] = traj.rootPos[f * 3 + 2] + 0.002;
    this.data.qpos[this.freeQposAdr + 3] = rq[0];
    this.data.qpos[this.freeQposAdr + 4] = rq[1];
    this.data.qpos[this.freeQposAdr + 5] = rq[2];
    this.data.qpos[this.freeQposAdr + 6] = rq[3];

    // MuJoCo freejoint qvel[0:3] is world linear velocity; qvel[3:6] is BODY-frame angular velocity.
    const wBody = quatApplyInverse(rq, [
      traj.rootAngVel[f * 3],
      traj.rootAngVel[f * 3 + 1],
      traj.rootAngVel[f * 3 + 2],
    ]);
    this.data.qvel[this.freeDofAdr] = traj.rootLinVel[f * 3];
    this.data.qvel[this.freeDofAdr + 1] = traj.rootLinVel[f * 3 + 1];
    this.data.qvel[this.freeDofAdr + 2] = traj.rootLinVel[f * 3 + 2];
    this.data.qvel[this.freeDofAdr + 3] = wBody[0];
    this.data.qvel[this.freeDofAdr + 4] = wBody[1];
    this.data.qvel[this.freeDofAdr + 5] = wBody[2];

    for (let j = 0; j < ACT_DIM; j++) {
      const qj = traj.jointPos[f * ACT_DIM + j];
      const dof = this.dofIndices[j];
      this.data.qpos[this.qposIndices[j]] = qj;
      this.data.qvel[dof] = traj.jointVel[f * ACT_DIM + j];
      this.model.dof_frictionloss[dof] = this.hardware.bam.friction_base;
      this.model.dof_damping[dof] = this.hardware.bam.friction_viscous;
      this.smoothTarget[j] = qj;
      this.rawTarget[j] = qj;
      this.lastAction[j] = 0;
    }

    // Match ClearFloorAtReset: never spawn with foot soles penetrating z = 0.
    this.mujoco.mj_kinematics(this.model, this.data);
    let minSoleZ = 1.0;
    for (const gid of this.soleGeomIds) {
      const z = this.data.geom_xpos[gid * 3 + 2];
      if (z < minSoleZ) minSoleZ = z;
    }
    if (minSoleZ < 0.001) {
      this.data.qpos[this.freeQposAdr + 2] += 0.001 - minSoleZ;
    }

    this.bam.reset(this.data.qpos, this.smoothTarget, this.data.time);
    this.mujoco.mj_forward(this.model, this.data);
    this.consecutiveTiltTicks = 0;

    this.restartHistory(this.readProprio48());
    this.timeline = new TrackTimeline(traj, (slot) => this.skills.get(slot)?.config.behavior.duration_ms ?? 0, f);
    this.smoothing = true;
    this.blendTicks = 0;

    const tq = this.trunkBodyId * 4;
    const g = computeProjectedGravity(
      this.data.xquat[tq],
      this.data.xquat[tq + 1],
      this.data.xquat[tq + 2],
      this.data.xquat[tq + 3],
    );
    return { poses: this.readBodyPoses(), projGravity: g };
  }

  /** The tracker looks back over its last ticks; start that memory over from one moment. */
  private restartHistory(now: Float32Array): void {
    this.historyBuf = Array.from({ length: this.modelInfo?.historyLen ?? 1 }, () => new Float32Array(now));
  }

  /** One tick of the tracker. */
  private async runTracker(traj: CompiledTrajectory, pNow: Float32Array): Promise<Float32Array> {
    const hLen = this.modelInfo!.historyLen;
    for (let i = 0; i < hLen - 1; i++) this.historyBuf[i].set(this.historyBuf[i + 1]);
    this.historyBuf[hLen - 1].set(pNow);

    // Pack actor obs: [past_(H-1)_compact_proprio, latest_proprio(48), ref_condition(144)]
    this.obsBuf.fill(0);
    let cursor = 0;
    for (let i = 0; i < hLen - 1; i++) {
      const p = this.historyBuf[i];
      // Compact proprio: [w(3), g(3), q_rel(14), last_act(14)]
      for (let k = 0; k < 20; k++) this.obsBuf[cursor++] = p[k];
      for (let k = 34; k < 48; k++) this.obsBuf[cursor++] = p[k];
    }
    this.obsBuf.set(pNow, cursor);
    cursor += PROPRIO_DIM;
    buildSuperMimicRefCondition(traj, this.timeline.frame, CANONICAL_DEFAULT_POSE, this.obsBuf, cursor,
      this.timeline.lastVisibleFrame());

    if (this.mdpPolicy) {
      runMdpInt8(this.mdpPolicy, this.obsBuf, this.mdpOutBuf);
      return this.mdpOutBuf;
    }
    return this.runOnnx(this.onnxSession!, this.obsBuf);
  }

  /** One tick of a dedicated policy: the tracker's own proprioception plus a command, which only a paced move uses. */
  private async runSkill(slot: string, pNow: Float32Array): Promise<Float32Array> {
    const { session, config } = this.skills.get(slot)!;
    this.skillObs.fill(0);
    this.skillObs.set(pNow);
    const { command_mode, phase_period_ms } = config.behavior;
    if (command_mode === "phase_cycle") {
      const phase = 2 * Math.PI * Math.min(1, (this.timeline.skillTicks * 20) / phase_period_ms);
      this.skillObs[PROPRIO_DIM] = Math.cos(phase);
      this.skillObs[PROPRIO_DIM + 1] = Math.sin(phase);
    }
    const act = await this.runOnnx(session, this.skillObs);
    if (slot === "roulade") act[HEAD_YAW] = 0; // firmware PITFALLS #96: it swings the head aside at the end
    return act;
  }

  private async runOnnx(sess: ort.InferenceSession, obs: Float32Array): Promise<Float32Array> {
    const res = await sess.run({ [sess.inputNames[0]]: new ort.Tensor("float32", obs, [1, obs.length]) });
    return res[sess.outputNames[0]].data as Float32Array;
  }

  /** Low-pass, joint limits and, right after a hand-back, a short glide from the targets sent last. */
  private setTargets(act: Float32Array, legsAlpha: number, headAlpha: number, limited: boolean): void {
    const old = this.blendTicks > 0 ? this.blendTicks-- / (TRACK_SKILL.BLEND_TICKS + 1) : 0;
    for (let j = 0; j < ACT_DIM; j++) {
      this.lastAction[j] = act[j];
      const alpha = !this.smoothing ? 1 : isHeadJoint(j) ? headAlpha : legsAlpha;
      this.smoothTarget[j] = alpha * (CANONICAL_DEFAULT_POSE[j] + act[j]) + (1 - alpha) * this.smoothTarget[j];
      let tgt = this.smoothTarget[j];
      if (limited) tgt = Math.max(this.jointLower[j], Math.min(this.jointUpper[j], tgt));
      this.rawTarget[j] = tgt + old * (this.blendFrom[j] - tgt);
    }
    this.smoothing = true;
    this.bam.setTarget(this.rawTarget);
  }

  /**
   * Step one 50 Hz control tick (4 × 200 Hz MuJoCo substeps with HD-1910 BAM). The runner keeps the dance clock;
   * `handOver` "done" or "unsettled" means the dance is over. Overlapping calls are served one after the other.
   */
  stepPhysicsTrack(traj: CompiledTrajectory): Promise<PhysicsStepMetrics> {
    const step = this.stepping.then(() => this.step(traj));
    this.stepping = step.catch(() => {});
    return step;
  }

  private async step(traj: CompiledTrajectory): Promise<PhysicsStepMetrics> {
    if (!this.modelInfo) {
      throw new Error("请先载入 SuperMimic 策略 (.onnx / .mdp)");
    }
    const timeline = this.timeline;
    const pNow = this.readProprio48();
    const handOver = timeline.decide({
      gx: pNow[3],
      gz: pNow[5],
      bodySpeed: Math.hypot(pNow[0], pNow[1], pNow[2]),
      legSpeed: pNow.subarray(20, 34).reduce((top, v, j) => (isHeadJoint(j) ? top : Math.max(top, Math.abs(v))), 0),
    });
    const { frame, driver } = timeline;
    if (handOver === "done" || handOver === "unsettled") return this.measure(traj, frame, handOver);

    if (handOver === "toSkill") {
      // A one-shot policy starts as it was trained to: no previous action, no filter memory.
      this.lastAction.fill(0);
      pNow.fill(0, 34);
      this.smoothing = false;
    } else if (handOver === "toTracker") {
      // The last action stays: it is what the servos are holding right now.
      this.restartHistory(pNow);
      this.blendFrom.set(this.rawTarget);
      this.blendTicks = TRACK_SKILL.BLEND_TICKS;
    }
    if (driver) {
      const { legs_alpha, head_alpha, limit_joint_targets } = this.skills.get(driver)!.config.action;
      this.setTargets(await this.runSkill(driver, pNow), legs_alpha, head_alpha, limit_joint_targets);
    } else {
      const { legsAlpha, headAlpha, limitJointTargets } = this.modelInfo;
      this.setTargets(await this.runTracker(traj, pNow), legsAlpha, headAlpha, limitJointTargets);
    }

    for (let sub = 0; sub < DECIMATION; sub++) {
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
    const metrics = this.measure(traj, frame, handOver);
    timeline.tick();
    metrics.nextFrame = timeline.frame;
    return metrics;
  }

  /** What the stage shows and the checks look at, after a tick that played `frame`. */
  private measure(traj: CompiledTrajectory, frame: number, handOver: HandOver): PhysicsStepMetrics {
    const { driver, skillTicks, rollingOver } = this.timeline;
    // Waiting for its own policy to take over, the tracker is asked to stand, not to follow the move under way.
    const ref = Math.min(driver ? frame : Math.min(frame, this.timeline.lastVisibleFrame()), traj.frames - 1);
    let sqErr = 0;
    for (let j = 0; j < ACT_DIM; j++) {
      const diff = this.data.qpos[this.qposIndices[j]] - traj.jointPos[ref * ACT_DIM + j];
      sqErr += diff * diff;
    }
    const jointRmseDeg = (Math.sqrt(sqErr / ACT_DIM) * 180) / Math.PI;

    const tq = this.trunkBodyId * 4;
    const g = computeProjectedGravity(
      this.data.xquat[tq],
      this.data.xquat[tq + 1],
      this.data.xquat[tq + 2],
      this.data.xquat[tq + 3],
    );
    const refQ: [number, number, number, number] = [
      traj.rootQuat[ref * 4],
      traj.rootQuat[ref * 4 + 1],
      traj.rootQuat[ref * 4 + 2],
      traj.rootQuat[ref * 4 + 3],
    ];
    const refG = quatApplyInverse(refQ, [0, 0, -1]);
    const [dir, lean] = sideAxisAngles([
      this.data.xquat[tq],
      this.data.xquat[tq + 1],
      this.data.xquat[tq + 2],
      this.data.xquat[tq + 3],
    ]);
    const [refDir, refLean] = sideAxisAngles(refQ);
    // Same reflex as the board while a motion plays (control.cpp updateFallAndRecovery): a roll that lands a few
    // ticks after its reference is late, not a fall. A dedicated policy rolls at its own pace; there the roll itself
    // tells when being upside down is over.
    const tipped = g[2] > FALL_GZ_MAX && (driver ? !rollingOver : refG[2] <= FALL_GZ_MAX);
    this.consecutiveTiltTicks = tipped ? this.consecutiveTiltTicks + 1 : 0;

    const beak = driver && this.skills.get(driver)!.config.behavior;
    return {
      frame,
      nextFrame: frame,
      driver,
      handOver,
      mouth: !beak ? traj.beakPos[ref] : beak.mouth_policy === "open_until_ms" && skillTicks * 20 < beak.mouth_open_until_ms ? 1 : 0,
      poses: this.readBodyPoses(),
      projGravity: g,
      rootPos: [
        this.data.qpos[this.freeQposAdr],
        this.data.qpos[this.freeQposAdr + 1],
        this.data.qpos[this.freeQposAdr + 2],
      ],
      jointRmseDeg,
      headYawDeg: (this.data.qpos[this.qposIndices[HEAD_YAW]] * 180) / Math.PI,
      headRollDeg: (this.data.qpos[this.qposIndices[HEAD_YAW + 1]] * 180) / Math.PI,
      headingErrDeg: (Math.atan2(Math.sin(dir - refDir), Math.cos(dir - refDir)) * 180) / Math.PI,
      leanErrDeg: ((lean - refLean) * 180) / Math.PI,
      fallen: this.consecutiveTiltTicks >= FALL_CONFIRM_TICKS,
      busVoltage: this.bam.lastBusVoltage,
    };
  }

  private readProprio48(): Float32Array {
    const out = new Float32Array(PROPRIO_DIM);
    out[0] = this.data.sensordata[this.imuGyroAdr];
    out[1] = this.data.sensordata[this.imuGyroAdr + 1];
    out[2] = this.data.sensordata[this.imuGyroAdr + 2];
    const tq = this.trunkBodyId * 4;
    const g = computeProjectedGravity(
      this.data.xquat[tq],
      this.data.xquat[tq + 1],
      this.data.xquat[tq + 2],
      this.data.xquat[tq + 3],
    );
    out[3] = g[0];
    out[4] = g[1];
    out[5] = g[2];
    for (let j = 0; j < ACT_DIM; j++) {
      out[6 + j] = this.data.qpos[this.qposIndices[j]] - CANONICAL_DEFAULT_POSE[j];
      out[20 + j] = this.data.qvel[this.dofIndices[j]];
      out[34 + j] = this.lastAction[j];
    }
    return out;
  }

  private readBodyPoses(srcData = this.data): BodyPoseMap {
    const poses: BodyPoseMap = {};
    for (const b of this.trackedBodies) {
      const p = b.id * 3;
      const q = b.id * 4;
      poses[b.name] = {
        pos: [srcData.xpos[p], srcData.xpos[p + 1], srcData.xpos[p + 2]],
        quat: [
          srcData.xquat[q],
          srcData.xquat[q + 1],
          srcData.xquat[q + 2],
          srcData.xquat[q + 3],
        ],
      };
    }
    return poses;
  }
}
