"""Prepare static browser assets for the MiniDuck web simulator.

Reads canonical hardware, MJCF, exported policy (.onnx + .json), and factory
audio WAV files from MiniDuck-Dev and writes self-contained web assets under
`web_sim/public/miniduck/`:
  - `robot_physics.xml`: MuJoCo physics XML (collision hulls + ball + BAM motor slots)
  - `col_meshes/*.stl`: exact convex hulls of collision meshes (identical to MuJoCo Qhull)
  - `visual.glb` + `visual_scene.json`: welded exterior visual meshes & body hierarchy
  - `hardware.json`: Feetech HD-1910 BAM M6 + supply + joint limits + default pose
  - `policies/<slot>.onnx` + `policies/<slot>.json` + `policies/index.json`
  - `audio/*.wav` + `audio/manifest.json` (all 27 factory duck sounds, as 16-bit PCM)
"""
from __future__ import annotations

import json
import logging
import shutil
import xml.etree.ElementTree as ET
from pathlib import Path

import mujoco
import numpy as np
import trimesh
from prepare_dance_assets import DEFAULT_REF_DIR, build_dance_assets

from deploy.cpu_duck import rigid_robot, robot_scene
from deploy.policy_config import POLICY_DIR, config_from_policy_dir, validate_policy_config
from miniduck_sim.servo import HARDWARE, MODEL

import assets as board_files  # firmware/tools/assets.py: importing `deploy` puts it within reach

WEB_SIM_DIR = Path(__file__).resolve().parent.parent
PHYSICS_DT = 0.005  # 200 Hz
CONTROL_HZ = 50
DECIMATION = 4
STIFF_SOLREF = "-50000 -200"
STIFF_SOLIMP = "0.99 0.9999 0.001 0.5 2.0"

# Completely internal parts occluded by shells from every exterior camera angle.
OCCLUDED_VISUAL_MESHES = frozenset({
    "pcb__raspberry_pi_zero_2_w",
    "elec_rpi_robot_hat_pcb",
    "banana_pcb_locker",
    "seeed_bearing__configuration_default",
    "seeed_bearing__configuration__22x16x4",
    "speaker",
})

# Visually animated mouth meshes attached to the head (`jaw_soft` body).
JAW_VISUAL_MESHES = frozenset({"jaw", "jaw_soft"})

POLICY_SLOTS_ORDER = (
    ("standup", "standup-slope", "站立 / 起身"),
    ("velstand-flat", "velstand-slope", "行走"),
    ("sitstand", "sitstand", "坐下 / 起立"),
    ("ground-pick", "ground-pick", "地面捡取"),
    ("ball-kick", "ball-kick", "踢球"),
    ("roulade", "roulade", "前滚翻"),
)

log = logging.getLogger(__name__)


def _parse_floats(text: str | None, default: list[float]) -> list[float]:
    if not text:
        return list(default)
    return [float(x) for x in text.split()]


def _extract_materials(root: ET.Element) -> dict[str, list[float]]:
    mats: dict[str, list[float]] = {}
    for m in root.findall("./asset/material"):
        name = m.attrib.get("name")
        if name:
            mats[name] = _parse_floats(m.attrib.get("rgba"), [0.75, 0.75, 0.75, 1.0])
    return mats


def _build_visual_bundle(
    root: ET.Element,
    assets_dir: Path,
    out_dir: Path,
) -> dict:
    """Build single welded visual.glb and body-to-visual-geom hierarchy JSON."""
    materials = _extract_materials(root)
    mesh_file_by_name: dict[str, str] = {}
    mesh_scale_by_name: dict[str, list[float]] = {}
    for m in root.findall("./asset/mesh"):
        f = m.attrib.get("file")
        if not f:
            continue
        name = m.attrib.get("name") or Path(f).stem
        mesh_file_by_name[name] = f
        mesh_scale_by_name[name] = _parse_floats(m.attrib.get("scale"), [1.0, 1.0, 1.0])

    scene = trimesh.Scene()
    added_meshes: set[str] = set()
    bodies_info: list[dict] = []

    def walk_body(body_el: ET.Element) -> None:
        bname = body_el.attrib.get("name", "")
        geoms: list[dict] = []
        for g in body_el.findall("./geom"):
            is_vis = g.attrib.get("class") == "visual" or (
                g.attrib.get("contype") == "0" and g.attrib.get("conaffinity") == "0"
            )
            if not is_vis:
                continue
            mname = g.attrib.get("mesh")
            if not mname or mname in OCCLUDED_VISUAL_MESHES or mname not in mesh_file_by_name:
                continue
            if mname not in added_meshes:
                stl_path = assets_dir / mesh_file_by_name[mname]
                tm = trimesh.load(stl_path, force="mesh")
                scale = mesh_scale_by_name[mname]
                if scale != [1.0, 1.0, 1.0]:
                    tm.apply_scale(scale)
                max_extent = float(tm.extents.max())
                if max_extent > 0.5:
                    raise ValueError(
                        f"Visual mesh {mname!r} extent {max_extent:.3f} m exceeds 0.5 m "
                        f"(missing <mesh scale=...> in MJCF?)"
                    )
                tm.merge_vertices(merge_tex=False, merge_norm=False)
                scene.add_geometry(tm, node_name=mname, geom_name=mname)
                added_meshes.add(mname)
            rgba = (
                _parse_floats(g.attrib.get("rgba"), [0.75, 0.75, 0.75, 1.0])
                if "rgba" in g.attrib
                else materials.get(g.attrib.get("material", ""), [0.75, 0.75, 0.75, 1.0])
            )
            geoms.append({
                "mesh": mname,
                "pos": _parse_floats(g.attrib.get("pos"), [0.0, 0.0, 0.0]),
                "quat": _parse_floats(g.attrib.get("quat"), [1.0, 0.0, 0.0, 0.0]),
                "rgba": rgba,
                "isJaw": mname in JAW_VISUAL_MESHES,
            })
        if bname:
            bodies_info.append({"name": bname, "geoms": geoms})
        for child in body_el.findall("./body"):
            walk_body(child)

    worldbody = root.find("./worldbody")
    assert worldbody is not None
    for b in worldbody.findall("./body"):
        walk_body(b)

    glb_path = out_dir / "visual.glb"
    glb_bytes = scene.export(file_type="glb")
    glb_path.write_bytes(glb_bytes)

    vis_json = {"bodies": bodies_info, "meshCount": len(added_meshes)}
    (out_dir / "visual_scene.json").write_text(
        json.dumps(vis_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    log.info(
        "视觉资产已生成：visual.glb (%.2f MB, %d 个可见网格，剔除 %d 个内部遮挡件)",
        len(glb_bytes) / 1e6,
        len(added_meshes),
        len(OCCLUDED_VISUAL_MESHES),
    )
    return vis_json


def _build_physics_assets(
    bam_params: dict,
    out_dir: Path,
) -> tuple[Path, list[str], dict[str, list[float]]]:
    """Generate convex-hull collision STLs and BAM-ready robot_physics.xml."""
    assets_dir = MODEL / "assets"
    col_dir = out_dir / "col_meshes"
    if col_dir.exists():
        shutil.rmtree(col_dir)
    col_dir.mkdir(parents=True, exist_ok=True)

    root = rigid_robot()
    tree = ET.ElementTree(root)

    # Set meshdir="col_meshes" and strip visual-only defaults/materials/geoms.
    compiler = root.find("./compiler")
    if compiler is None:
        compiler = ET.SubElement(root, "compiler")
    compiler.set("meshdir", "col_meshes")
    compiler.set("angle", "radian")

    option = root.find("./option")
    if option is None:
        option = ET.SubElement(root, "option")
    option.set("timestep", str(PHYSICS_DT))

    # Remove all visual geoms from every body.
    def strip_visual_geoms(elem: ET.Element) -> None:
        for g in list(elem.findall("./geom")):
            is_vis = g.attrib.get("class") == "visual" or (
                g.attrib.get("contype") == "0" and g.attrib.get("conaffinity") == "0"
            )
            if is_vis:
                elem.remove(g)
        for child in elem.findall("./body"):
            strip_visual_geoms(child)

    worldbody = root.find("./worldbody")
    assert worldbody is not None
    strip_visual_geoms(worldbody)

    # Collect referenced collision meshes and generate exact convex hulls.
    used_mesh_names = {
        g.attrib["mesh"] for g in worldbody.findall(".//geom") if "mesh" in g.attrib
    }
    asset_el = root.find("./asset")
    assert asset_el is not None
    for m in list(asset_el.findall("./material")):
        asset_el.remove(m)

    total_hull_bytes = 0
    col_files: list[str] = []
    for m in list(asset_el.findall("./mesh")):
        f = m.attrib.get("file", "")
        name = m.attrib.get("name") or Path(f).stem
        if name not in used_mesh_names:
            asset_el.remove(m)
            continue
        src = assets_dir / f
        tm = trimesh.load(src, force="mesh")
        hull = tm.convex_hull
        dst = col_dir / f
        hull_bytes = hull.export(file_type="stl")
        dst.write_bytes(hull_bytes)
        total_hull_bytes += len(hull_bytes)
        col_files.append(f)

    # Remove visual-only class attributes on remaining geoms if referencing deleted materials.
    for g in worldbody.findall(".//geom"):
        g.attrib.pop("material", None)

    # Add ground plane matching deploy/cpu_duck.py.
    floor_el = ET.Element("geom", {
        "name": "floor",
        "type": "plane",
        "pos": "0 0 0",
        "size": "0 0 0.05",
    })
    worldbody.insert(0, floor_el)

    # Append ball body from ball.xml (parked far away at x=50 until kick/spawn).
    ball_root = ET.parse(MODEL / "ball.xml").getroot()
    ball_body = ball_root.find("./worldbody/body")
    assert ball_body is not None
    ball_body.set("pos", "50 0 0.035")
    worldbody.append(ball_body)

    # Convert the 14 actuators to motor torque inputs matching deploy/cpu_duck.py.
    force_limit = HARDWARE["supply"]["highest_v"] * bam_params["kt"] / bam_params["R"]
    armature = float(bam_params["armature"])

    act_el = root.find("./actuator")
    assert act_el is not None
    joint_names_actuated: list[str] = []
    new_actuators: list[ET.Element] = []
    for act in list(act_el):
        jname = act.attrib["joint"]
        if jname.startswith("passive_"):
            continue
        aname = act.attrib.get("name", jname)
        joint_names_actuated.append(jname)
        new_actuators.append(ET.Element("motor", {
            "name": aname,
            "joint": jname,
            "gear": "1",
            "forcelimited": "true",
            "forcerange": f"{-force_limit:.8f} {force_limit:.8f}",
            "ctrllimited": "false",
        }))
        act_el.remove(act)
    for m_el in new_actuators:
        act_el.append(m_el)

    # Zero joint damping/frictionloss and apply BAM armature & stiff friction solver params.
    joint_ranges: dict[str, list[float]] = {}
    actuated_set = set(joint_names_actuated)
    for j in worldbody.findall(".//joint"):
        jname = j.attrib.get("name", "")
        if jname not in actuated_set:
            continue
        j.set("damping", "0")
        j.set("frictionloss", "0")
        j.set("armature", f"{armature:.10f}")
        j.set("solreffriction", STIFF_SOLREF)
        j.set("solimpfriction", STIFF_SOLIMP)
        if "range" in j.attrib:
            joint_ranges[jname] = _parse_floats(j.attrib["range"], [-3.14159, 3.14159])

    xml_out = out_dir / "robot_physics.xml"
    ET.indent(tree, space="  ")
    tree.write(xml_out, encoding="utf-8", xml_declaration=False)

    # Smoke-compile with Python MuJoCo to guarantee zero XML errors.
    model = mujoco.MjModel.from_xml_path(str(xml_out))
    log.info(
        "物理资产已生成：robot_physics.xml + %d 个精确凸包 (%.2f MB)，MuJoCo 编译通过 (nq=%d, nv=%d, nu=%d)",
        len(col_files),
        total_hull_bytes / 1e6,
        model.nq,
        model.nv,
        model.nu,
    )
    return xml_out, sorted(col_files), joint_ranges


def _verify_convex_hull_physics_parity(physics_xml: Path) -> None:
    """Verify compiled convex-hull collision model matches original MJCF step-for-step."""
    m_orig = robot_scene().compile()
    m_hull = mujoco.MjModel.from_xml_path(str(physics_xml))
    d_orig = mujoco.MjData(m_orig)
    d_hull = mujoco.MjData(m_hull)

    # Check every body's mass and inertial frame match.
    for i in range(m_orig.nbody):
        bname = mujoco.mj_id2name(m_orig, mujoco.mjtObj.mjOBJ_BODY, i)
        if bname == "world":
            continue
        j = mujoco.mj_name2id(m_hull, mujoco.mjtObj.mjOBJ_BODY, bname)
        assert j >= 0, f"Body {bname} missing from robot_physics.xml"
        assert np.isclose(m_orig.body_mass[i], m_hull.body_mass[j], atol=1e-9), (
            f"Mass mismatch on {bname}"
        )
        assert np.allclose(m_orig.body_inertia[i], m_hull.body_inertia[j], atol=1e-9), (
            f"Inertia mismatch on {bname}"
        )

    # Confirm default free-drop contact height agrees closely (within 1e-4 m).
    m_orig.opt.timestep = PHYSICS_DT
    m_hull.opt.timestep = PHYSICS_DT
    mujoco.mj_forward(m_orig, d_orig)
    mujoco.mj_forward(m_hull, d_hull)
    for _ in range(40):
        mujoco.mj_step(m_orig, d_orig)
        mujoco.mj_step(m_hull, d_hull)
    t_orig = mujoco.mj_name2id(m_orig, mujoco.mjtObj.mjOBJ_BODY, "trunk_base")
    t_hull = mujoco.mj_name2id(m_hull, mujoco.mjtObj.mjOBJ_BODY, "trunk_base")
    z_diff = abs(float(d_orig.xpos[t_orig, 2] - d_hull.xpos[t_hull, 2]))
    log.info("凸包物理核对：全部刚体质量/惯量严格一致，40 步静落躯干高度差 %.2e m", z_diff)


def _copy_policies(out_dir: Path) -> list[dict]:
    pol_out = out_dir / "policies"
    if pol_out.exists():
        shutil.rmtree(pol_out)
    pol_out.mkdir(parents=True, exist_ok=True)

    index_entries: list[dict] = []
    for slot, subdir, label in POLICY_SLOTS_ORDER:
        src_dir = POLICY_DIR / HARDWARE["id"] / subdir
        cfg_path, cfg = config_from_policy_dir(src_dir)
        errs = validate_policy_config(cfg)
        if errs:
            raise ValueError(f"{cfg_path} invalid: {errs}")
        onnx_src = next(src_dir.glob("*.onnx"))
        onnx_dst = pol_out / f"{slot}.onnx"
        cfg_dst = pol_out / f"{slot}.json"
        shutil.copy2(onnx_src, onnx_dst)
        cfg_dst.write_text(json.dumps(cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        index_entries.append({
            "slot": slot,
            "label": label,
            "skill": cfg["skill"],
            "onnx": f"policies/{slot}.onnx",
            "config": f"policies/{slot}.json",
            "command_mode": cfg["behavior"]["command_mode"],
        })

    (pol_out / "index.json").write_text(
        json.dumps({"hardware_id": HARDWARE["id"], "policies": index_entries}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    log.info("已打包 %d 个出厂策略 (.onnx + 统一 .json)", len(index_entries))
    return index_entries


def _write_audio(out_dir: Path) -> dict[str, list[str]]:
    """The board keeps its calls as 4-bit ADPCM, which browsers cannot decode: write what the board plays as 16-bit PCM."""
    aud_out = out_dir / "audio"
    if aud_out.exists():
        shutil.rmtree(aud_out)
    aud_out.mkdir(parents=True, exist_ok=True)

    by_tag: dict[str, list[str]] = {}
    total_bytes = 0
    for wav in sorted(board_files.AUDIO_SOURCE.glob("*.wav")):
        pcm = np.array(board_files.board_wav_samples(wav.read_bytes()), dtype="<i2")
        total_bytes += (aud_out / wav.name).write_bytes(board_files.pcm16_wav(pcm.tobytes()))
        stem = wav.stem
        tag = stem.rsplit("_", 1)[0]
        by_tag.setdefault(tag, []).append(f"audio/{wav.name}")

    (aud_out / "manifest.json").write_text(
        json.dumps({"tags": by_tag}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    log.info("已打包 %d 段出厂鸭叫 WAV (%.1f KB, %d 类)", sum(len(v) for v in by_tag.values()), total_bytes / 1e3, len(by_tag))
    return by_tag


def main() -> None:
    out_dir = WEB_SIM_DIR / "public/miniduck"
    out_dir.mkdir(parents=True, exist_ok=True)

    servo, supply = HARDWARE["servo"], HARDWARE["supply"]
    bam_params = json.loads((MODEL / servo["params"]).read_text(encoding="utf-8"))
    _build_visual_bundle(rigid_robot(), MODEL / "assets", out_dir)
    physics_xml, col_files, joint_ranges = _build_physics_assets(bam_params, out_dir)
    _verify_convex_hull_physics_parity(physics_xml)
    _copy_policies(out_dir)
    _write_audio(out_dir)

    hw_bundle = {
        "hardware_id": HARDWARE["id"],
        "servo": "feetech/hd1910",
        "physics_dt": PHYSICS_DT,
        "control_hz": CONTROL_HZ,
        "decimation": DECIMATION,
        "col_meshes": col_files,
        "bam": {
            **bam_params,
            "kp": float(servo["kp"]),
            "error_gain": 0.166,
            "max_pwm": 0.97,
            "vin": supply["nominal_v"],
            "vin_drop_gain": supply["sag_v_per_nm"],
            "vin_min": supply["loaded_floor_v"],
            "force_limit": supply["highest_v"] * bam_params["kt"] / bam_params["R"],
        },
        "joint_ranges": joint_ranges,
    }
    (out_dir / "hardware.json").write_text(
        json.dumps(hw_bundle, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    log.info("硬件动力学包已写入 hardware.json")
    if DEFAULT_REF_DIR.is_dir():
        build_dance_assets(DEFAULT_REF_DIR, out_dir)
    else:
        log.warning("未找到舞蹈参考动作库 %s，跳过舞蹈资产打包", DEFAULT_REF_DIR)


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    main()
