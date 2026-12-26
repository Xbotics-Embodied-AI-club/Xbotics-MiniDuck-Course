"""Prepare compact static dance clip assets for the MiniDuck browser Dance Studio.

Reads curated 50 Hz reference clips from the SuperMimic v2 library and writes:
  - `web_sim/public/miniduck/dance/manifest.json`
  - `web_sim/public/miniduck/dance/clips.bin` (packed little-endian float32)

All body clips store 41 float32 values per frame in canonical order:
  root_pos(3), root_quat(4 wxyz), root_lin_vel(3), root_ang_vel(3), joint_pos(14), joint_vel(14).
All emotion overlay clips store 4 float32 values per frame:
  head joint deltas [neck_pitch, head_pitch, head_yaw, head_roll] relative to the clip's neutral start.
"""
from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
from dataclasses import dataclass
from pathlib import Path

import numpy as np

WEB_SIM_DIR = Path(__file__).resolve().parent.parent
NAS_ROOT = Path(os.environ.get("NAS_ROOT", "/mnt/nas_datasets"))
DEFAULT_REF_DIR = Path(
    os.environ.get(
        "MINIDUCK_REF_MOTIONS_DIR",
        str(NAS_ROOT / "datasets/private/Xbotics2/miniduck/MINIDUCK-exp-014/ref-motions-v6"),
    )
)
DEFAULT_SUPERMIMIC_MODEL = Path(
    os.environ.get(
        "MINIDUCK_SUPERMIMIC_MODEL",
        str(
            NAS_ROOT
            / "models/trained/Xbotics2/partners/miniduck/MINIDUCK-exp-014/attempt_3/release/smimic.onnx"
        ),
    )
)
FIELDS = ("root_pos", "root_quat", "root_lin_vel", "root_ang_vel", "joint_pos", "joint_vel")
HEAD_JOINT_INDICES = (5, 6, 7, 8)  # neck_pitch, head_pitch, head_yaw, head_roll
FPS = 50
ROLL_REF_TOLERANCE_DEG = 2.0       # straight references come out at 0; this only leaves room for float noise
# Steps on the spot in front of a roll (the run-up of the `stepped` roll). They must end in the very posture the roll
# card starts from: the compiler puts the two back to back without a blend.
ROLL_LEAD_IN_FILE, ROLL_LEAD_IN_FRAMES = "hd1910__roulade__stepped_0.npz", 50
ROLL_LEAD_IN_MAX_GAP_RAD = 0.002

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class BodyClipSpec:
    clip_id: str
    label: str
    emoji: str
    category: str  # "groove" | "footwork" | "trick"
    color: str
    file: str
    start_frame: int = 0
    end_frame: int | None = None
    lock_head: bool = False
    speed_locked: bool = False
    min_speed: float = 0.75
    max_speed: float = 1.30
    default_beats: int = 4
    skill: str | None = None       # factory policy trained for exactly this move, used instead of the tracker


@dataclass(frozen=True)
class EmotionClipSpec:
    clip_id: str
    label: str
    emoji: str
    color: str
    file: str
    max_frames: int | None = None
    start_frame: int = 0
    repeat: int = 1


BODY_CLIPS: tuple[BodyClipSpec, ...] = (
    # 律动与站姿
    BodyClipSpec("stand_still", "稳稳站姿", "ST", "groove", "#0284c7", "hd1910__stand-poses__still.npz", 25, 125, default_beats=4),
    BodyClipSpec("in_place", "原地踏步", "STEP", "groove", "#0ea5e9", "apirrone__footsteps__in_place.npz", 20, 170, default_beats=4),
    BodyClipSpec("squat", "活力深蹲", "SQ", "groove", "#0891b2", "AlainSIA__kniebeuge__phase_0.npz", 0, 140, default_beats=4),
    BodyClipSpec("bow", "礼貌鞠躬", "BOW", "groove", "#0d9488", "fffiloni__polite-bow__const_0.npz", 0, 200, default_beats=6),
    BodyClipSpec("flamingo_left", "金鸡独立·左", "FL", "groove", "#16a34a", "duckyduck369__flamingo-hd1910__left_stance.npz", 0, 320, default_beats=8),
    BodyClipSpec("flamingo_right", "金鸡独立·右", "FR", "groove", "#059669", "duckyduck369__flamingo-hd1910__right_stance.npz", 40, 320, default_beats=8),
    # 走位与步伐
    BodyClipSpec("walk_fwd", "小碎步前进", "FWD", "footwork", "#4f46e5", "hd1910__walk-grid__vx+0.30_vy+0.00_wz+0.00.npz", 20, 170, default_beats=4),
    BodyClipSpec("walk_back", "倒退碎步", "BCK", "footwork", "#7c3aed", "apirrone__footsteps__back5cm.npz", 20, 170, default_beats=4),
    BodyClipSpec("moonwalk", "太空步倒滑", "MW", "footwork", "#9333ea", "fffiloni__moonwalk-backward__vx-0.20_vy+0.00_wz+0.00.npz", 0, 180, default_beats=6),
    BodyClipSpec("diag_left", "左斜滑步", "DL", "footwork", "#6d28d9", "hd1910__walk-grid__vx+0.15_vy+0.15_wz+0.00.npz", 20, 170, default_beats=4),
    BodyClipSpec("diag_right", "右斜滑步", "DR", "footwork", "#a21caf", "hd1910__walk-grid__vx+0.15_vy-0.15_wz+0.00.npz", 20, 170, default_beats=4),
    BodyClipSpec("turn_left", "左转圈圈", "TL", "footwork", "#db2777", "hd1910__walk-turn__vx+0.00_vy+0.00_wz+1.00.npz", 20, 180, default_beats=4),
    BodyClipSpec("turn_right", "右转圈圈", "TR", "footwork", "#e11d48", "hd1910__walk-turn__vx+0.00_vy+0.00_wz-1.00.npz", 20, 180, default_beats=4),
    BodyClipSpec("spin_flat", "炫酷陀螺转", "SPIN", "footwork", "#be123c", "youttiao__spin-flat-hd1910__phase_3.npz", 0, 140, default_beats=4),
    # 互动与大招（自动锁头防失衡；前滚翻左右对称、不拐弯不侧倾，起翻前 1 秒由编排器踏步把脚摆齐）
    BodyClipSpec("roulade", "招牌前滚翻", "ROLL", "trick", "#ea580c", "hd1910__roulade__const_0.npz", 0, 150, lock_head=True, speed_locked=True, min_speed=1.0, max_speed=1.0, default_beats=6, skill="roulade"),
    BodyClipSpec("kick_right", "霸气踢腿", "KR", "trick", "#d97706", "mirror__GinDuck__trick-pack__kick_left.npz", 36, 96, lock_head=True, min_speed=0.85, max_speed=1.15, default_beats=4),
    BodyClipSpec("kick_left", "俏皮左踢", "KL", "trick", "#ca8a04", "GinDuck__trick-pack__kick_left.npz", 36, 96, lock_head=True, min_speed=0.85, max_speed=1.15, default_beats=4),
    BodyClipSpec("sitstand", "坐下再起身", "SIT", "trick", "#b45309", "hd1910__sitstand__sit_then_stand_0.npz", 0, 420, lock_head=True, min_speed=0.85, max_speed=1.20, default_beats=12),
    BodyClipSpec("ground_pick", "低头捡宝", "PICK", "trick", "#c2410c", "hd1910__ground-pick__phase_0.npz", 0, 250, lock_head=True, min_speed=0.85, max_speed=1.15, default_beats=8),
    BodyClipSpec("hen_peck", "趣味啄米", "PECK", "trick", "#ea580c", "tfrere__hen-pecking__phase_0.npz", 0, 220, lock_head=True, min_speed=0.80, max_speed=1.20, default_beats=6),
)

EMOTION_CLIPS: tuple[EmotionClipSpec, ...] = (
    EmotionClipSpec("emo_excited", "兴奋雀跃", "EXC", "#d97706", "emotion__excited__excited.npz", 215),
    EmotionClipSpec("emo_laugh", "开心大笑", "HA", "#ca8a04", "emotion__laugh__laugh.npz", 195),
    EmotionClipSpec("emo_curious", "好奇歪头", "CUR", "#059669", "emotion__curious__curious.npz", 195),
    EmotionClipSpec("emo_yes", "狂点脑袋", "YES", "#16a34a", "emotion__yes_fast__yes_fast.npz", max_frames=40, start_frame=6, repeat=3),
    EmotionClipSpec("emo_no", "疯狂摇头", "NO", "#dc2626", "emotion__no__no.npz", max_frames=60, start_frame=12, repeat=2),
    EmotionClipSpec("emo_angry", "傲娇生气", "ANG", "#e11d48", "emotion__angry__angry.npz", 175),
    EmotionClipSpec("emo_mock", "调皮搞怪", "FUN", "#9333ea", "emotion__mock__mock.npz", 175),
    EmotionClipSpec("emo_defiant", "倔强仰头", "DEF", "#2563eb", "emotion__defiant__defiant.npz", 155),
    EmotionClipSpec("emo_sad", "委屈低头", "SAD", "#475569", "emotion__sad__sad.npz", 240),
)


def _quat_rotate_vec(q: np.ndarray, v: np.ndarray) -> np.ndarray:
    """Rotate 3D vector(s) `v` by unit quaternion `q` [w, x, y, z]."""
    w = q[..., :1]
    xyz = q[..., 1:]
    t = 2.0 * np.cross(xyz, v)
    return v + w * t + np.cross(xyz, t)


def _roll_swerve_and_lean_deg(arr: np.ndarray) -> tuple[float, float]:
    """Largest turn and sideways lean of the trunk's left-right axis over a packed roll clip (0, 0 = straight)."""
    side = _quat_rotate_vec(arr[:, 3:7], np.broadcast_to(np.array([0.0, 1.0, 0.0], np.float32), (len(arr), 3)))
    heading = np.unwrap(np.arctan2(side[:, 1], side[:, 0]))
    lean = np.arcsin(np.clip(side[:, 2], -1.0, 1.0))
    return float(np.rad2deg(np.abs(heading - heading[0]).max())), float(np.rad2deg(np.abs(lean).max()))


def _pack_body_arrays(arrays: dict[str, np.ndarray], spec: BodyClipSpec, source_label: str) -> tuple[np.ndarray, dict]:
    total = len(arrays["root_pos"])
    s = max(0, min(spec.start_frame, total - 2))
    e = total if spec.end_frame is None else min(total, spec.end_frame)
    if e - s < 10:
        raise ValueError(f"Clip {spec.clip_id} slice [{s}:{e}] too short (total={total})")
    sliced = {k: arrays[k][s:e].copy() for k in FIELDS}

    # Normalize quaternion lengths and align clip start XY to (0, 0) for clean inspection.
    q = sliced["root_quat"]
    q_norm = np.linalg.norm(q, axis=-1, keepdims=True)
    sliced["root_quat"] = q / np.maximum(q_norm, 1e-8)

    # Re-origin horizontal XY at frame 0 (keep Z intact).
    sliced["root_pos"][:, 0] -= sliced["root_pos"][0, 0]
    sliced["root_pos"][:, 1] -= sliced["root_pos"][0, 1]

    packed = np.concatenate(
        [
            sliced["root_pos"],      # 0..3
            sliced["root_quat"],     # 3..7
            sliced["root_lin_vel"],  # 7..10
            sliced["root_ang_vel"],  # 10..13
            sliced["joint_pos"],     # 13..27
            sliced["joint_vel"],     # 27..41
        ],
        axis=-1,
    ).astype("<f4")
    if not np.all(np.isfinite(packed)):
        raise ValueError(f"Non-finite values in clip {spec.clip_id}")

    n_frames = int(packed.shape[0])
    meta = {
        "id": spec.clip_id,
        "label": spec.label,
        "emoji": spec.emoji,
        "category": spec.category,
        "color": spec.color,
        "frames": n_frames,
        "durationSec": round(n_frames / FPS, 3),
        "lockHead": spec.lock_head,
        "speedLocked": spec.speed_locked,
        "minSpeed": spec.min_speed,
        "maxSpeed": spec.max_speed,
        "defaultBeats": spec.default_beats,
        "sourceFile": source_label,
        **({"skill": spec.skill} if spec.skill else {}),
    }
    return packed, meta


def _pack_body_clip(path: Path, spec: BodyClipSpec) -> tuple[np.ndarray, dict]:
    with np.load(path) as z:
        arrays = {k: z[k].astype(np.float32) for k in FIELDS}
    return _pack_body_arrays(arrays, spec, spec.file)


def _pack_emotion_clip(path: Path, spec: EmotionClipSpec) -> tuple[np.ndarray, dict]:
    with np.load(path) as z:
        jp = z["joint_pos"].astype(np.float32)
    neutral = jp[0:1, list(HEAD_JOINT_INDICES)].copy()
    s = max(0, min(spec.start_frame, len(jp) - 2))
    e = len(jp) if spec.max_frames is None else min(len(jp), s + spec.max_frames)
    head = jp[s:e, list(HEAD_JOINT_INDICES)].copy()
    # Subtract initial neutral frame so emotion stores pure additive delta on top of any standing/walking clip.
    delta = (head - neutral).astype(np.float32)
    if spec.repeat > 1:
        # Cosine-taper first/last 4 frames of each cycle to 0 so repeated nods/shakes join seamlessly.
        ramp = min(4, len(delta) // 4)
        w = np.ones((len(delta), 1), dtype=np.float32)
        if ramp > 0:
            edge = 0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, ramp + 1, dtype=np.float32)[1:]))
            w[:ramp, 0] = edge
            w[-ramp:, 0] = edge[::-1]
        delta = np.tile(delta * w, (spec.repeat, 1))
    delta = delta.astype("<f4")
    if not np.all(np.isfinite(delta)):
        raise ValueError(f"Non-finite values in emotion {spec.clip_id}")
    meta = {
        "id": spec.clip_id,
        "label": spec.label,
        "emoji": spec.emoji,
        "color": spec.color,
        "frames": int(delta.shape[0]),
        "durationSec": round(int(delta.shape[0]) / FPS, 3),
        "sourceFile": spec.file,
    }
    return delta, meta


def _build_kinematics_spec(physics_xml: Path, out_dir: Path) -> str:
    """Extract exact 15-body kinematic tree + foot-sole offsets from robot_physics.xml for zero-WASM boot."""
    import mujoco

    joint_names = (
        "left_hip_yaw", "left_hip_roll", "left_hip_pitch", "left_knee", "left_ankle",
        "neck_pitch", "head_pitch", "head_yaw", "head_roll",
        "right_hip_yaw", "right_hip_roll", "right_hip_pitch", "right_knee", "right_ankle",
    )
    joint_idx = {n: i for i, n in enumerate(joint_names)}

    m = mujoco.MjModel.from_xml_path(str(physics_xml))
    bodies: list[dict] = []
    for b in range(1, m.nbody):
        name = mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_BODY, b)
        if not name or name == "ball":
            continue
        parent_name = mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_BODY, int(m.body_parentid[b]))
        jnum = int(m.body_jntnum[b])
        jadr = int(m.body_jntadr[b])
        jinfo: dict | None = None
        if jnum > 0:
            jname = mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_JOINT, jadr)
            jtype = int(m.jnt_type[jadr])
            if jtype == mujoco.mjtJoint.mjJNT_HINGE:
                jinfo = {
                    "name": jname,
                    "actIndex": joint_idx[jname],
                    "pos": [float(x) for x in m.jnt_pos[jadr]],
                    "axis": [float(x) for x in m.jnt_axis[jadr]],
                    "qpos0": float(m.qpos0[m.jnt_qposadr[jadr]]),
                }
            elif jtype == mujoco.mjtJoint.mjJNT_FREE:
                jinfo = {"free": True}
        bodies.append({
            "name": name,
            "parent": parent_name,
            "pos": [float(x) for x in m.body_pos[b]],
            "quat": [float(x) for x in m.body_quat[b]],
            "joint": jinfo,
        })

    soles: list[dict] = []
    for gname in ("left_foot_collision", "right_foot_collision"):
        gid = mujoco.mj_name2id(m, mujoco.mjtObj.mjOBJ_GEOM, gname)
        if gid >= 0:
            bid = int(m.geom_bodyid[gid])
            soles.append({
                "name": gname,
                "body": mujoco.mj_id2name(m, mujoco.mjtObj.mjOBJ_BODY, bid),
                "pos": [float(x) for x in m.geom_pos[gid]],
            })

    spec = {"version": 1, "bodies": bodies, "soles": soles}
    dst = out_dir / "kinematics.json"
    dst.write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    log.info("零 WASM 正运动学树已生成：kinematics.json (%d 刚体, %d 足底接触体)", len(bodies), len(soles))
    return "dance/kinematics.json"


def _pack_col_meshes(miniduck_root: Path, out_dir: Path) -> dict | None:
    """Pack all collision STLs into one compressible `col_meshes.bin` (28 requests -> 1 gzipped request)."""
    col_dir = miniduck_root / "col_meshes"
    if not col_dir.is_dir():
        return None
    stls = sorted(col_dir.glob("*.stl"))
    if not stls:
        return None
    chunks: list[bytes] = []
    entries: list[dict] = []
    offset = 0
    for p in stls:
        raw = p.read_bytes()
        chunks.append(raw)
        entries.append({"file": p.name, "byteOffset": offset, "byteLength": len(raw)})
        offset += len(raw)
    blob = b"".join(chunks)
    dst = out_dir / "col_meshes.bin"
    dst.write_bytes(blob)
    sha = hashlib.sha256(blob).hexdigest()
    log.info("碰撞网格已合包：col_meshes.bin (%d 个 STL -> 1 文件 %.2f MB)", len(entries), len(blob) / 1e6)
    return {
        "binary": "dance/col_meshes.bin",
        "totalBytes": len(blob),
        "sha256": sha,
        "entries": entries,
    }


def build_dance_assets(ref_dir: Path = DEFAULT_REF_DIR, out_root: Path | None = None) -> dict:
    """Pack curated body & emotion clips into `public/miniduck/dance/`."""
    miniduck_root = out_root or (WEB_SIM_DIR / "public/miniduck")
    out_dir = miniduck_root / "dance"
    out_dir.mkdir(parents=True, exist_ok=True)

    chunks: list[bytes] = []
    byte_offset = 0
    body_entries: list[dict] = []
    emotion_entries: list[dict] = []

    for spec in BODY_CLIPS:
        src = ref_dir / spec.file
        if not src.is_file():
            raise FileNotFoundError(f"Missing reference motion: {src}")
        arr, meta = _pack_body_clip(src, spec)
        if spec.clip_id == "roulade":
            # A crooked roll looks fine in the kinematic preview, yet the tracker follows it and falls sideways.
            head = float(np.abs(np.rad2deg(arr[-30:, [13 + 7, 13 + 8]])).max())
            swerve, lean = _roll_swerve_and_lean_deg(arr)
            if max(head, swerve, lean) > ROLL_REF_TOLERANCE_DEG:
                raise ValueError(f"roulade clip {src} is not straight: swerve {swerve:.1f}, lean {lean:.1f}, "
                                 f"landed head {head:.1f} deg (limit {ROLL_REF_TOLERANCE_DEG})")
        raw = arr.tobytes(order="C")
        meta["byteOffset"] = byte_offset
        meta["byteLength"] = len(raw)
        chunks.append(raw)
        byte_offset += len(raw)
        body_entries.append(meta)

    lead_spec = BodyClipSpec("roll_lead_in", "", "", "", "", ROLL_LEAD_IN_FILE, 0, ROLL_LEAD_IN_FRAMES)
    lead, meta = _pack_body_clip(ref_dir / ROLL_LEAD_IN_FILE, lead_spec)
    roll = next(e for e in body_entries if e["id"] == "roulade")
    launch = np.frombuffer(b"".join(chunks), "<f4", 41, roll["byteOffset"])
    gap = float(np.abs(np.concatenate([lead[-1, 3:7] - launch[3:7], lead[-1, 13:27] - launch[13:27]])).max())
    if gap > ROLL_LEAD_IN_MAX_GAP_RAD:
        raise ValueError(f"{ROLL_LEAD_IN_FILE} ends {gap:.4f} rad away from where the roulade card starts")
    raw = lead.tobytes(order="C")
    roll_lead_in = {"id": lead_spec.clip_id, "frames": meta["frames"], "byteOffset": byte_offset, "byteLength": len(raw),
                    "sourceFile": ROLL_LEAD_IN_FILE}
    chunks.append(raw)
    byte_offset += len(raw)

    for spec in EMOTION_CLIPS:
        src = ref_dir / spec.file
        if not src.is_file():
            raise FileNotFoundError(f"Missing emotion motion: {src}")
        arr, meta = _pack_emotion_clip(src, spec)
        raw = arr.tobytes(order="C")
        meta["byteOffset"] = byte_offset
        meta["byteLength"] = len(raw)
        chunks.append(raw)
        byte_offset += len(raw)
        emotion_entries.append(meta)

    bin_path = out_dir / "clips.bin"
    bin_path.write_bytes(b"".join(chunks))

    default_model: dict | None = None
    # Remove any stale bundled tracker file from previous format before copying current one.
    for old_name in ("smimic.mdp", "smimic.onnx"):
        old_p = out_dir / old_name
        if old_p.exists():
            old_p.unlink()
    if DEFAULT_SUPERMIMIC_MODEL.is_file():
        suffix = DEFAULT_SUPERMIMIC_MODEL.suffix.lower()
        fmt = "mdp" if suffix == ".mdp" else "onnx"
        model_dst = out_dir / f"smimic.{fmt}"
        shutil.copy2(DEFAULT_SUPERMIMIC_MODEL, model_dst)
        model_bytes = model_dst.read_bytes()
        default_model = {
            "path": f"dance/{model_dst.name}",
            "name": "SuperMimic",
            "format": fmt,
            "bytes": len(model_bytes),
            "sha256": hashlib.sha256(model_bytes).hexdigest(),
        }
        log.info(
            "已打包内置 SuperMimic 通用跟踪策略：%s (%.2f MB, sha256=%s)",
            model_dst.name,
            len(model_bytes) / 1e6,
            default_model["sha256"][:12],
        )
    else:
        log.warning("未找到默认 SuperMimic 策略 %s，网页舞蹈编舞台将以手动载入模式打包", DEFAULT_SUPERMIMIC_MODEL)

    physics_xml = miniduck_root / "robot_physics.xml"
    kinematics_rel: str | None = None
    if physics_xml.is_file():
        kinematics_rel = _build_kinematics_spec(physics_xml, out_dir)
    col_pack = _pack_col_meshes(miniduck_root, out_dir)

    manifest = {
        "version": 1,
        "fps": FPS,
        "bodyStride": 41,
        "emotionStride": 4,
        "binary": "dance/clips.bin",
        "totalBytes": byte_offset,
        "bodyClips": body_entries,
        "rollLeadIn": roll_lead_in,
        "emotionClips": emotion_entries,
        **({"kinematics": kinematics_rel} if kinematics_rel is not None else {}),
        **({"colMeshesPack": col_pack} if col_pack is not None else {}),
        **({"defaultModel": default_model} if default_model is not None else {}),
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    log.info(
        "舞蹈动作包已生成：clips.bin (%.2f MB，%d 个身体动作 + %d 个头颈表情)",
        byte_offset / 1e6,
        len(body_entries),
        len(emotion_entries),
    )
    return manifest


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    build_dance_assets()
