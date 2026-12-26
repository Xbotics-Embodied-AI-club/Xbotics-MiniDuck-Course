import { moveOf } from "./localMdp";
import type { MdpPolicy } from "./mdpPolicy";
import {
  ACT_DIM,
  CONTROL_HZ,
  OBS_DIM,
  type CommandMode,
  type HardwareBundle,
  type JointVelSource,
  type MouthPolicy,
  type PolicyConfigV1,
  type StiffnessMode,
} from "./types";

const MAX_JSON_BYTES = 8192;
const POLICY_NAME_RE = /^[A-Za-z0-9_-]{2,15}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const EXPECTED_OBS_NAMES = [
  "base_ang_vel",
  "projected_gravity",
  "joint_pos_rel",
  "joint_vel",
  "last_action",
  "command",
] as const;

const COMMAND_MODES = new Set<CommandMode>([
  "stand",
  "walk",
  "sitstand",
  "phase_cycle",
  "oneshot",
  "custom",
]);
const MOUTH_POLICIES = new Set<MouthPolicy>([
  "follow_remote",
  "open_until_ms",
  "force_close",
]);
const STIFFNESS_MODES = new Set<StiffnessMode>(["training", "tunable"]);
const VEL_SOURCES = new Set<JointVelSource>(["current", "previous"]);

export const CANONICAL_JOINT_NAMES: readonly string[] = [
  "left_hip_yaw",
  "left_hip_roll",
  "left_hip_pitch",
  "left_knee",
  "left_ankle",
  "neck_pitch",
  "head_pitch",
  "head_yaw",
  "head_roll",
  "right_hip_yaw",
  "right_hip_roll",
  "right_hip_pitch",
  "right_knee",
  "right_ankle",
];

export const CANONICAL_DEFAULT_POSE: readonly number[] = [
  0.0, -0.0873, -0.4579, -0.0049, 0.453, 0.3491, 0.3491, 0.0, 0.0, 0.0, 0.0873,
  0.4579, 0.0049, -0.453,
];

/**
 * Validate a unified runtime PolicyConfigV1 object (mirrors deploy/policy_config.py).
 */
export function validatePolicyConfig(cfg: unknown): string[] {
  const errors: string[] = [];
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) {
    return ["策略配置必须是 JSON 对象"];
  }
  const c = cfg as Record<string, unknown>;
  if (c.schema_version !== 1) errors.push("schema_version 必须为 1");
  if (typeof c.hardware_id !== "string" || !c.hardware_id) {
    errors.push("hardware_id 必须为非空字符串");
  }
  if (typeof c.slot !== "string" || !POLICY_NAME_RE.test(c.slot)) {
    errors.push("slot 必须为 2..15 位 [A-Za-z0-9_-]");
  }
  if (typeof c.name !== "string" || !c.name) errors.push("name 必须为非空字符串");
  if (c.control_hz !== CONTROL_HZ) errors.push(`control_hz 必须为 ${CONTROL_HZ}`);
  if (c.obs_dim !== OBS_DIM) errors.push(`obs_dim 必须为 ${OBS_DIM}`);
  if (c.act_dim !== ACT_DIM) errors.push(`act_dim 必须为 ${ACT_DIM}`);

  const jnames = c.joint_names;
  if (
    !Array.isArray(jnames) ||
    jnames.length !== ACT_DIM ||
    new Set(jnames).size !== ACT_DIM ||
    !jnames.every((n) => typeof n === "string" && n.length > 0)
  ) {
    errors.push(`joint_names 必须包含 ${ACT_DIM} 个不重复的关节名`);
  }

  const dpos = c.default_joint_pos;
  if (
    !Array.isArray(dpos) ||
    dpos.length !== ACT_DIM ||
    !dpos.every((v) => typeof v === "number" && Number.isFinite(v))
  ) {
    errors.push(`default_joint_pos 必须包含 ${ACT_DIM} 个有限数值`);
  }

  if (c.hashes !== undefined) {
    if (!c.hashes || typeof c.hashes !== "object" || Array.isArray(c.hashes)) {
      errors.push("hashes 必须是对象");
    } else {
      const h = c.hashes as Record<string, unknown>;
      for (const k of ["onnx_sha256", "mdp_sha256"]) {
        if (h[k] !== undefined && (typeof h[k] !== "string" || !SHA256_RE.test(h[k]))) {
          errors.push(`hashes.${k} 必须是 64 位小写十六进制 SHA-256`);
        }
      }
    }
  }

  const layout = c.obs_layout;
  if (!Array.isArray(layout) || layout.length !== EXPECTED_OBS_NAMES.length) {
    errors.push("obs_layout 必须包含标准 6 段观测声明");
  } else {
    let cursor = 0;
    for (let i = 0; i < layout.length; i++) {
      const seg = layout[i] as Record<string, unknown>;
      if (!seg || typeof seg !== "object") {
        errors.push(`obs_layout[${i}] 无效`);
        continue;
      }
      if (seg.name !== EXPECTED_OBS_NAMES[i]) {
        errors.push(`obs_layout[${i}].name 应为 ${EXPECTED_OBS_NAMES[i]}`);
      }
      if (seg.start !== cursor || typeof seg.size !== "number" || seg.size <= 0) {
        errors.push(`obs_layout[${i}] 切片不连续`);
      } else {
        cursor += seg.size;
      }
      if (seg.name === "joint_vel" && seg.source !== undefined) {
        if (!VEL_SOURCES.has(seg.source as JointVelSource)) {
          errors.push("joint_vel.source 只能为 current 或 previous");
        }
      }
    }
    if (cursor !== OBS_DIM) errors.push(`obs_layout 总维度应为 ${OBS_DIM}，实际 ${cursor}`);
  }

  const act = c.action as Record<string, unknown> | undefined;
  if (!act || typeof act !== "object") {
    errors.push("缺少 action 段");
  } else {
    if (typeof act.scale !== "number" || act.scale < 0.05 || act.scale > 1.5) {
      errors.push("action.scale 必须在 [0.05, 1.5]");
    }
    for (const k of ["legs_alpha", "head_alpha"]) {
      const v = act[k];
      if (typeof v !== "number" || !(v > 0 && v <= 1)) {
        errors.push(`action.${k} 必须在 (0, 1]`);
      }
    }
    if (typeof act.limit_joint_targets !== "boolean") {
      errors.push("action.limit_joint_targets 必须为布尔值");
    }
  }

  const beh = c.behavior as Record<string, unknown> | undefined;
  if (!beh || typeof beh !== "object") {
    errors.push("缺少 behavior 段");
  } else {
    if (!COMMAND_MODES.has(beh.command_mode as CommandMode)) {
      errors.push("behavior.command_mode 不受支持");
    }
    if (!MOUTH_POLICIES.has(beh.mouth_policy as MouthPolicy)) {
      errors.push("behavior.mouth_policy 不受支持");
    }
    if (!STIFFNESS_MODES.has(beh.stiffness_mode as StiffnessMode)) {
      errors.push("behavior.stiffness_mode 不受支持");
    }
    if (typeof beh.disable_fall_reflex !== "boolean") {
      errors.push("behavior.disable_fall_reflex 必须为布尔值");
    }
    if (typeof beh.reset_feedback_on_enter !== "boolean") {
      errors.push("behavior.reset_feedback_on_enter 必须为布尔值");
    }
  }

  const byteLen = new TextEncoder().encode(JSON.stringify(cfg)).length;
  if (byteLen > MAX_JSON_BYTES) {
    errors.push(`配置文件体积 (${byteLen} B) 超出板端上限 (${MAX_JSON_BYTES} B)`);
  }
  return errors;
}

/**
 * Zero-dependency Protobuf wire scanner for ONNX ModelProto.metadata_props (field 14).
 * Necessary because onnxruntime-web does not expose custom_metadata_map in JS.
 */
export function parseOnnxMetadata(bytes: Uint8Array): Record<string, string> {
  const decoder = new TextDecoder("utf-8");
  const meta: Record<string, string> = {};

  function readVarint(buf: Uint8Array, pos: number): [number, number] {
    let res = 0;
    let factor = 1;
    while (pos < buf.length) {
      const b = buf[pos++];
      res += (b & 0x7f) * factor;
      if ((b & 0x80) === 0) return [res, pos];
      factor *= 128;
      if (factor > Number.MAX_SAFE_INTEGER) break;
    }
    return [res, pos];
  }

  function parseStringEntry(slice: Uint8Array): [string, string] {
    let p = 0;
    let key = "";
    let val = "";
    while (p < slice.length) {
      const [tag, p1] = readVarint(slice, p);
      p = p1;
      const fn = Math.floor(tag / 8);
      const wt = tag & 7;
      if (wt === 2) {
        const [ln, p2] = readVarint(slice, p);
        p = p2;
        const text = decoder.decode(slice.subarray(p, p + ln));
        p += ln;
        if (fn === 1) key = text;
        else if (fn === 2) val = text;
      } else if (wt === 0) {
        [, p] = readVarint(slice, p);
      } else if (wt === 1) {
        p += 8;
      } else if (wt === 5) {
        p += 4;
      } else {
        break;
      }
    }
    return [key, val];
  }

  let pos = 0;
  while (pos < bytes.length) {
    const [tag, p1] = readVarint(bytes, pos);
    pos = p1;
    const fn = Math.floor(tag / 8);
    const wt = tag & 7;
    if (wt === 0) {
      [, pos] = readVarint(bytes, pos);
    } else if (wt === 1) {
      pos += 8;
    } else if (wt === 5) {
      pos += 4;
    } else if (wt === 2) {
      const [ln, p2] = readVarint(bytes, pos);
      pos = p2;
      if (fn === 14 && pos + ln <= bytes.length) {
        const [k, v] = parseStringEntry(bytes.subarray(pos, pos + ln));
        if (k) meta[k] = v;
      }
      pos += ln;
    } else {
      break;
    }
  }
  return meta;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", copy);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }
  return "";
}

/** How to run an `.mdp`: like `base`, but with the output filter and the joint limits written in the file itself. */
export function configFromMdp(mdp: MdpPolicy, base: PolicyConfigV1, slot: string, name: string): PolicyConfigV1 {
  return {
    ...base,
    hardware_id: mdp.hardwareId || base.hardware_id,
    slot,
    name,
    hashes: {},
    action: {
      ...base.action,
      legs_alpha: mdp.legsAlpha,
      head_alpha: mdp.headAlpha,
      limit_joint_targets: mdp.limitJointTargets,
    },
  };
}

/**
 * Configuration for a bare `.onnx`, dragged in without its `.json`: what the metadata in the file says, and for the rest
 * what the shipped policy of the same move does. The training export leaves the output filter to the `.json`.
 */
export function buildFallbackConfigFromOnnx(
  meta: Record<string, string>,
  fileName: string,
  hw: HardwareBundle,
  shipped: readonly PolicyConfigV1[],
): { config: PolicyConfigV1; warnings: string[] } {
  const warnings: string[] = [];
  const skill = meta.skill || "custom";
  const { slot: move, recognized } = moveOf(skill, fileName);
  const like = shipped.find((cfg) => cfg.slot === move)!;
  const jointNames = meta.joint_names
    ? meta.joint_names.split(",").map((s) => s.trim()).filter(Boolean)
    : [...CANONICAL_JOINT_NAMES];
  if (!meta.joint_names) {
    warnings.push("ONNX 未含 joint_names 元数据，已按 MiniDuck 默认 14 关节顺序运行");
  }

  const defaultPos = meta.default_joint_pos
    ? meta.default_joint_pos.split(",").map((s) => Number(s.trim()))
    : [...CANONICAL_DEFAULT_POSE];
  if (!meta.default_joint_pos) {
    warnings.push("ONNX 未含 default_joint_pos 元数据，已按出厂默认站姿运行");
  }

  const actionScale = meta.action_scale ? Number(meta.action_scale) : 1.0;
  let { legs_alpha: legsAlpha, head_alpha: headAlpha, limit_joint_targets: limitTargets } = like.action;
  if (meta.command_path) {
    try {
      const cp = JSON.parse(meta.command_path) as Record<string, unknown>;
      if (typeof cp.legs_alpha === "number") legsAlpha = cp.legs_alpha;
      if (typeof cp.head_alpha === "number") headAlpha = cp.head_alpha;
      if (typeof cp.limit_joint_targets === "boolean") limitTargets = cp.limit_joint_targets;
    } catch {
      warnings.push(`ONNX 内嵌 command_path 解析失败，输出低通按出厂 ${move} 的 ${legsAlpha} / ${headAlpha} 运行`);
    }
  } else {
    const guess = recognized ? "" : "看不出是哪个动作，先当行走；";
    warnings.push(`${guess}文件里没写输出低通，按出厂 ${move} 的 ${legsAlpha} / ${headAlpha} 运行（配套的 .json 里有，可以一起拖入）`);
  }

  if (meta.hardware && meta.hardware !== hw.hardware_id) {
    warnings.push(`策略标注硬件为 ${meta.hardware}，当前仿真硬件为 ${hw.hardware_id}`);
  }

  const isCoursePrevVel =
    skill === "course-walk" || skill === "course-walk-elective";
  const stem = fileName.replace(/\.onnx$/i, "").replace(/[^A-Za-z0-9_-]/g, "_");
  const slot = (stem.length >= 2 ? stem : "custom").slice(0, 15);

  const config: PolicyConfigV1 = {
    schema_version: 1,
    hardware_id: meta.hardware || hw.hardware_id,
    slot,
    name: stem || "custom",
    skill,
    hashes: {},
    control_hz: CONTROL_HZ,
    obs_dim: OBS_DIM,
    act_dim: ACT_DIM,
    joint_names: jointNames,
    default_joint_pos: defaultPos,
    obs_layout: [
      { name: "base_ang_vel", start: 0, size: 3, unit: "rad/s" },
      { name: "projected_gravity", start: 3, size: 3, unit: "unit" },
      { name: "joint_pos_rel", start: 6, size: 14, unit: "rad" },
      {
        name: "joint_vel",
        start: 20,
        size: 14,
        unit: "rad/s",
        source: isCoursePrevVel ? "previous" : "current",
      },
      { name: "last_action", start: 34, size: 14, unit: "raw" },
      { name: "command", start: 48, size: 13, unit: "cmd" },
    ],
    action: {
      scale: Number.isFinite(actionScale) ? actionScale : 1.0,
      legs_alpha: legsAlpha,
      head_alpha: headAlpha,
      limit_joint_targets: limitTargets,
    },
    behavior: { ...like.behavior, reset_feedback_on_enter: true, stiffness_mode: "training" },
  };

  return { config, warnings };
}
