"""策略的运行配置：一份小 JSON（`<槽>.json`，8 KB 以内），固件与浏览器仿真照同一份运行策略。

写明观测怎么排、动作怎么下发、这个动作怎么触发和结束。`python -m deploy.policy_config --check` 核对
policies/ 里已有的配置与导出文件是否一致。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import logging
import math
import re
from pathlib import Path

POLICY_DIR = Path(__file__).resolve().parents[1] / "policies"
SCHEMA_VERSION = 1
MAX_JSON_BYTES = 8192
CONTROL_HZ = 50
OBS_DIM = 61
ACT_DIM = 14

POLICY_NAME_RE = re.compile(r"^[A-Za-z0-9_-]{2,15}$")
SHA256_RE = re.compile(r"^[0-9a-f]{64}$")

COMMAND_MODES = frozenset({"stand", "walk", "sitstand", "phase_cycle", "oneshot", "custom"})
MOUTH_POLICIES = frozenset({"follow_remote", "open_until_ms", "force_close"})
STIFFNESS_MODES = frozenset({"training", "tunable"})
JOINT_VEL_SOURCES = frozenset({"current", "previous"})

# 策略目录名 → 固件的槽
SKILL_TO_SLOT = {
    "standup": "standup",
    "standup-full": "standup",
    "standup-slope": "standup",
    "standup-full-slope": "standup",
    "walk": "velstand-flat",
    "velstand-flat": "velstand-flat",
    "velstand-slope": "velstand-flat",
    "velstand-slope-dirg": "velstand-flat",
    "velstand-rough-backlash": "velstand-flat",
    "sitstand": "sitstand",
    "ground-pick": "ground-pick",
    "ball-kick": "ball-kick",
    "roulade": "roulade",
}

SLOT_BEHAVIORS: dict[str, dict] = {
    "standup": {
        "command_mode": "stand",
        "duration_ms": 0,
        "phase_period_ms": 0,
        "mouth_policy": "follow_remote",
        "mouth_open_until_ms": 0,
        "disable_fall_reflex": False,
        "reset_feedback_on_enter": False,
        "stiffness_mode": "tunable",
        "walk_enter_threshold": 0.08,
        "stand_exit_threshold": 0.05,
    },
    "velstand-flat": {
        "command_mode": "walk",
        "duration_ms": 0,
        "phase_period_ms": 0,
        "mouth_policy": "follow_remote",
        "mouth_open_until_ms": 0,
        "disable_fall_reflex": False,
        "reset_feedback_on_enter": False,
        "stiffness_mode": "tunable",
        "walk_enter_threshold": 0.08,
        "stand_exit_threshold": 0.05,
    },
    "sitstand": {
        "command_mode": "sitstand",
        "duration_ms": 0,
        "phase_period_ms": 0,
        "mouth_policy": "follow_remote",
        "mouth_open_until_ms": 0,
        "disable_fall_reflex": True,
        "reset_feedback_on_enter": True,
        "stiffness_mode": "tunable",
        "walk_enter_threshold": 0.08,
        "stand_exit_threshold": 0.05,
    },
    "ground-pick": {
        "command_mode": "phase_cycle",
        "duration_ms": 4000,
        "phase_period_ms": 4000,
        "mouth_policy": "open_until_ms",
        "mouth_open_until_ms": 1700,
        "disable_fall_reflex": False,
        "reset_feedback_on_enter": True,
        "stiffness_mode": "training",
        "walk_enter_threshold": 0.08,
        "stand_exit_threshold": 0.05,
    },
    "ball-kick": {
        "command_mode": "oneshot",
        "duration_ms": 2000,
        "phase_period_ms": 0,
        "mouth_policy": "force_close",
        "mouth_open_until_ms": 0,
        "disable_fall_reflex": False,
        "reset_feedback_on_enter": True,
        "stiffness_mode": "training",
        "walk_enter_threshold": 0.08,
        "stand_exit_threshold": 0.05,
    },
    "roulade": {
        "command_mode": "oneshot",
        "duration_ms": 5000,
        "phase_period_ms": 0,
        "mouth_policy": "force_close",
        "mouth_open_until_ms": 0,
        "disable_fall_reflex": True,
        "reset_feedback_on_enter": True,
        "stiffness_mode": "training",
        "walk_enter_threshold": 0.08,
        "stand_exit_threshold": 0.05,
    },
}

DEFAULT_CUSTOM_BEHAVIOR: dict = {
    "command_mode": "custom",
    "duration_ms": 0,
    "phase_period_ms": 0,
    "mouth_policy": "force_close",
    "mouth_open_until_ms": 0,
    "disable_fall_reflex": False,
    "reset_feedback_on_enter": True,
    "stiffness_mode": "training",
    "walk_enter_threshold": 0.08,
    "stand_exit_threshold": 0.05,
}

log = logging.getLogger(__name__)


def slot_for_skill(skill: str) -> str:
    """策略目录名对应固件的哪个槽。"""
    return SKILL_TO_SLOT.get(skill, skill)


def _file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def build_policy_config(
    *,
    hardware_id: str,
    skill: str,
    name: str,
    joint_names: list[str],
    default_joint_pos: list[float],
    action_scale: float = 1.0,
    legs_alpha: float = 1.0,
    head_alpha: float = 1.0,
    limit_joint_targets: bool = True,
    onnx_sha256: str | None = None,
    mdp_sha256: str | None = None,
    slot: str | None = None,
    joint_vel_source: str = "current",
) -> dict:
    """拼出一份运行配置（第 1 版格式）。"""
    resolved_slot = slot or slot_for_skill(skill)
    behavior = dict(SLOT_BEHAVIORS.get(resolved_slot, DEFAULT_CUSTOM_BEHAVIOR))

    hashes: dict[str, str] = {}
    if onnx_sha256:
        hashes["onnx_sha256"] = onnx_sha256
    if mdp_sha256:
        hashes["mdp_sha256"] = mdp_sha256

    return {
        "schema_version": SCHEMA_VERSION,
        "hardware_id": hardware_id,
        "slot": resolved_slot,
        "name": name,
        "skill": skill,
        "hashes": hashes,
        "control_hz": CONTROL_HZ,
        "obs_dim": OBS_DIM,
        "act_dim": ACT_DIM,
        "joint_names": list(joint_names),
        "default_joint_pos": [round(float(x), 6) for x in default_joint_pos],
        "obs_layout": [
            {"name": "base_ang_vel", "start": 0, "size": 3, "unit": "rad/s"},
            {"name": "projected_gravity", "start": 3, "size": 3, "unit": "unit"},
            {"name": "joint_pos_rel", "start": 6, "size": 14, "unit": "rad"},
            {"name": "joint_vel", "start": 20, "size": 14, "unit": "rad/s", "source": joint_vel_source},
            {"name": "last_action", "start": 34, "size": 14, "unit": "raw"},
            {"name": "command", "start": 48, "size": 13, "unit": "cmd"},
        ],
        "action": {
            "scale": float(action_scale),
            "legs_alpha": float(legs_alpha),
            "head_alpha": float(head_alpha),
            "limit_joint_targets": bool(limit_joint_targets),
        },
        "behavior": behavior,
    }


def validate_policy_config(cfg: dict) -> list[str]:
    """逐项核对，返回不合规的地方；空列表就是合规。"""
    errors: list[str] = []
    if not isinstance(cfg, dict):
        return ["config must be a JSON object"]

    if cfg.get("schema_version") != SCHEMA_VERSION:
        errors.append(f"schema_version must be {SCHEMA_VERSION}")
    if not isinstance(cfg.get("hardware_id"), str) or not cfg["hardware_id"]:
        errors.append("hardware_id must be a non-empty string")
    slot = cfg.get("slot")
    if not isinstance(slot, str) or not POLICY_NAME_RE.match(slot):
        errors.append("slot must match ^[A-Za-z0-9_-]{2,15}$")
    if not isinstance(cfg.get("name"), str) or not cfg["name"]:
        errors.append("name must be a non-empty string")

    if cfg.get("control_hz") != CONTROL_HZ:
        errors.append(f"control_hz must be {CONTROL_HZ}")
    if cfg.get("obs_dim") != OBS_DIM:
        errors.append(f"obs_dim must be {OBS_DIM}")
    if cfg.get("act_dim") != ACT_DIM:
        errors.append(f"act_dim must be {ACT_DIM}")

    jnames = cfg.get("joint_names")
    if (not isinstance(jnames, list) or len(jnames) != ACT_DIM
            or not all(isinstance(n, str) and n for n in jnames)
            or len(set(jnames)) != ACT_DIM):
        errors.append(f"joint_names must be {ACT_DIM} unique non-empty strings")

    dpos = cfg.get("default_joint_pos")
    if (not isinstance(dpos, list) or len(dpos) != ACT_DIM
            or not all(isinstance(v, (int, float)) and math.isfinite(v) for v in dpos)):
        errors.append(f"default_joint_pos must be {ACT_DIM} finite numbers")

    hashes = cfg.get("hashes", {})
    if not isinstance(hashes, dict):
        errors.append("hashes must be an object")
    else:
        for key in ("onnx_sha256", "mdp_sha256"):
            if key in hashes and (not isinstance(hashes[key], str) or not SHA256_RE.match(hashes[key])):
                errors.append(f"hashes.{key} must be a 64-char lowercase hex sha256")

    layout = cfg.get("obs_layout")
    if not isinstance(layout, list) or not layout:
        errors.append("obs_layout must be a non-empty list")
    else:
        cursor = 0
        expected_names = ("base_ang_vel", "projected_gravity", "joint_pos_rel",
                          "joint_vel", "last_action", "command")
        seen_names = []
        for seg in layout:
            if not isinstance(seg, dict):
                errors.append("obs_layout entry must be an object")
                continue
            seen_names.append(seg.get("name"))
            start, size = seg.get("start"), seg.get("size")
            if start != cursor or not isinstance(size, int) or size <= 0:
                errors.append(f"obs_layout segment {seg.get('name')} has non-contiguous start/size")
            else:
                cursor += size
            if seg.get("name") == "joint_vel":
                src = seg.get("source", "current")
                if src not in JOINT_VEL_SOURCES:
                    errors.append(f"joint_vel.source must be one of {sorted(JOINT_VEL_SOURCES)}")
        if tuple(seen_names) != expected_names:
            errors.append(f"obs_layout names must be {expected_names}")
        if cursor != OBS_DIM:
            errors.append(f"obs_layout total size must be {OBS_DIM}, got {cursor}")

    action = cfg.get("action")
    if not isinstance(action, dict):
        errors.append("action must be an object")
    else:
        scale = action.get("scale")
        if not isinstance(scale, (int, float)) or not (0.05 <= scale <= 1.5):
            errors.append("action.scale must be in [0.05, 1.5]")
        for k in ("legs_alpha", "head_alpha"):
            v = action.get(k)
            if not isinstance(v, (int, float)) or not (0.0 < v <= 1.0):
                errors.append(f"action.{k} must be in (0, 1]")
        if not isinstance(action.get("limit_joint_targets"), bool):
            errors.append("action.limit_joint_targets must be boolean")

    beh = cfg.get("behavior")
    if not isinstance(beh, dict):
        errors.append("behavior must be an object")
    else:
        if beh.get("command_mode") not in COMMAND_MODES:
            errors.append(f"behavior.command_mode must be one of {sorted(COMMAND_MODES)}")
        if beh.get("mouth_policy") not in MOUTH_POLICIES:
            errors.append(f"behavior.mouth_policy must be one of {sorted(MOUTH_POLICIES)}")
        if beh.get("stiffness_mode") not in STIFFNESS_MODES:
            errors.append(f"behavior.stiffness_mode must be one of {sorted(STIFFNESS_MODES)}")
        for k in ("duration_ms", "phase_period_ms", "mouth_open_until_ms"):
            v = beh.get(k)
            if not isinstance(v, int) or isinstance(v, bool) or v < 0:
                errors.append(f"behavior.{k} must be a non-negative integer")
        for k in ("disable_fall_reflex", "reset_feedback_on_enter"):
            if not isinstance(beh.get(k), bool):
                errors.append(f"behavior.{k} must be boolean")
        if beh.get("command_mode") == "phase_cycle" and not (
            isinstance(beh.get("phase_period_ms"), int) and beh["phase_period_ms"] > 0
        ):
            errors.append("behavior.phase_period_ms must be > 0 for phase_cycle")
        if beh.get("mouth_policy") == "open_until_ms":
            open_ms = beh.get("mouth_open_until_ms", 0)
            dur_ms = beh.get("duration_ms", 0)
            if not (0 < open_ms < dur_ms):
                errors.append("behavior.mouth_open_until_ms must satisfy 0 < open_until_ms < duration_ms")

    raw_bytes = len(json.dumps(cfg, ensure_ascii=False, indent=2).encode("utf-8")) + 1
    if raw_bytes > MAX_JSON_BYTES:
        errors.append(f"serialized JSON ({raw_bytes} B) exceeds ESP32-S3 limit ({MAX_JSON_BYTES} B)")
    return errors


def write_policy_config(path: Path, cfg: dict) -> Path:
    """核对后写出一份运行配置。"""
    errors = validate_policy_config(cfg)
    if errors:
        raise ValueError(f"Invalid policy config for {path}: {'; '.join(errors)}")
    text = json.dumps(cfg, ensure_ascii=False, indent=2) + "\n"
    raw = text.encode("utf-8")
    if len(raw) > MAX_JSON_BYTES:
        raise ValueError(f"Policy config {path} exceeds {MAX_JSON_BYTES} bytes ({len(raw)} B)")
    path.write_bytes(raw)
    return path


def config_from_policy_dir(policy_dir: Path) -> tuple[Path, dict]:
    """由已导出的策略目录生成（配置文件路径，配置内容）。"""
    manifest_path = policy_dir / "MANIFEST.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(f"Missing MANIFEST.json in {policy_dir}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    skill = manifest["skill"]
    slot = slot_for_skill(skill)
    hardware_id = manifest["hardware"]

    onnx_files = sorted(policy_dir.glob("*.onnx"))
    if len(onnx_files) != 1:
        raise ValueError(f"Expected 1 .onnx in {policy_dir}, found {[p.name for p in onnx_files]}")
    onnx_path = onnx_files[0]
    mdp_path = policy_dir / f"{slot}.mdp"
    if not mdp_path.is_file():
        mdp_candidates = sorted(policy_dir.glob("*.mdp"))
        mdp_path = mdp_candidates[0] if len(mdp_candidates) == 1 else None

    onnx_meta = manifest["onnx"]["metadata"]
    cmd_path = manifest.get("command_path") or manifest.get("board_target_filter") or {}
    legs_alpha = float(cmd_path.get("legs_alpha", 1.0))
    head_alpha = float(cmd_path.get("head_alpha", 1.0))
    limit_targets = bool(cmd_path.get("limit_joint_targets", True))

    cfg = build_policy_config(
        hardware_id=hardware_id,
        skill=skill,
        slot=slot,
        name=onnx_path.stem,
        joint_names=onnx_meta["joint_names"],
        default_joint_pos=onnx_meta["default_joint_pos"],
        action_scale=float(onnx_meta.get("action_scale", 1.0)),
        legs_alpha=legs_alpha,
        head_alpha=head_alpha,
        limit_joint_targets=limit_targets,
        onnx_sha256=_file_sha256(onnx_path),
        mdp_sha256=_file_sha256(mdp_path) if mdp_path is not None and mdp_path.is_file() else None,
    )
    return policy_dir / f"{slot}.json", cfg


def main() -> None:
    parser = argparse.ArgumentParser(description="生成或校验统一策略运行配置 JSON（v1）。")
    parser.add_argument("--hardware", default="2026-11-26-hd1910", help="目标硬件版本目录")
    parser.add_argument("--check", action="store_true", help="只校验已有 <slot>.json，不写入")
    args = parser.parse_args()

    hw_dir = POLICY_DIR / args.hardware
    if not hw_dir.is_dir():
        raise FileNotFoundError(f"找不到策略目录：{hw_dir}")

    dirs = sorted(p for p in hw_dir.iterdir() if p.name in SKILL_TO_SLOT)       # SuperMimic 不占槽，没有这份配置
    if not dirs:
        raise FileNotFoundError(f"目录下没有任何已导出策略：{hw_dir}")

    for d in dirs:
        out_path, expected = config_from_policy_dir(d)
        if args.check:
            if not out_path.is_file():
                raise FileNotFoundError(f"缺少统一策略配置：{out_path}")
            actual = json.loads(out_path.read_text(encoding="utf-8"))
            errs = validate_policy_config(actual)
            if errs:
                raise ValueError(f"{out_path} 校验失败：{'; '.join(errs)}")
            if actual != expected:
                raise ValueError(f"{out_path} 与当前导出产物不一致，请重新生成")
            log.info("校验通过 %s (%d B)", out_path.relative_to(POLICY_DIR), out_path.stat().st_size)
        else:
            write_policy_config(out_path, expected)
            log.info("已写入 %s (%d B)", out_path.relative_to(POLICY_DIR), out_path.stat().st_size)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    main()
