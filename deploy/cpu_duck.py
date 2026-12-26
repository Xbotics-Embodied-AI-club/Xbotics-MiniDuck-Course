"""一只标称的鸭子：在电脑的 CPU 上按 50 Hz 跑机器人上的策略文件，不要显卡，也不随机化。

SDK 的仿真板（sdk/sim_board）与浏览器仿真的数值对照（web_sim/scripts）用它。
机体是训练用的那一份 miniduck_sim/model/robot.xml，去掉齿隙铰。
"""
import json
import xml.etree.ElementTree as ET
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import mujoco
import numpy as np
import onnxruntime
from assets import POLICY_HEADER_BYTES, read_policy_blob
from bam.model import load_model
from bam.mujoco import MujocoController

from deploy.int8 import policy_from_mdp
from miniduck_sim.handover import MUTED
from miniduck_sim.servo import HARDWARE, HEAD, MODEL

CONTROL_HZ = 50
DECIMATION = 4                                     # 一个控制拍 4 个物理步
OBS_DIM, ACTION_DIM = 61, 14
STIFF_SOLREF = (-5.0e4, -2.0e2)                    # 干摩擦的约束取硬，与训练相同
STIFF_SOLIMP = (0.99, 0.9999, 0.001, 0.5, 2.0)


def rigid_robot() -> ET.Element:
    """机器人的 MJCF，只留真实的 14 个关节。"""
    root = ET.parse(MODEL / "robot.xml").getroot()
    for parent in root.iter():
        for child in list(parent):
            if child.get("name", "").startswith("passive_") or (child.tag, child.get("class")) == ("default", "backlash"):
                parent.remove(child)
    root.find("compiler").set("meshdir", str(MODEL / "assets"))
    return root


def robot_scene() -> mujoco.MjSpec:
    """机器人加一块浅色方格地面和一盏灯。"""
    spec = mujoco.MjSpec.from_string(ET.tostring(rigid_robot(), encoding="unicode"))
    light = spec.visual.headlight
    light.diffuse, light.ambient, light.specular = (0.6,) * 3, (0.3,) * 3, (0.0,) * 3
    spec.add_texture(
        name="skybox",
        type=mujoco.mjtTexture.mjTEXTURE_SKYBOX,
        builtin=mujoco.mjtBuiltin.mjBUILTIN_FLAT,
        rgb1=(1, 1, 1),
        rgb2=(1, 1, 1),
        width=512,
        height=3072,
    )
    spec.add_texture(
        name="groundplane",
        type=mujoco.mjtTexture.mjTEXTURE_2D,
        builtin=mujoco.mjtBuiltin.mjBUILTIN_CHECKER,
        mark=mujoco.mjtMark.mjMARK_EDGE,
        rgb1=(0.93, 0.95, 0.97),
        rgb2=(0.80, 0.85, 0.90),
        markrgb=(0.74, 0.80, 0.86),
        width=300,
        height=300,
    )
    tiles = spec.add_material(name="groundplane", texuniform=True, texrepeat=(5, 5))
    tiles.textures[mujoco.mjtTextureRole.mjTEXROLE_RGB] = "groundplane"
    spec.worldbody.add_light(pos=(0, 0, 3.5), dir=(0, 0, -1), type=mujoco.mjtLightType.mjLIGHT_DIRECTIONAL)
    spec.worldbody.add_geom(
        name="floor", type=mujoco.mjtGeom.mjGEOM_PLANE, size=(0, 0, 0.05), material="groundplane")
    return spec


@dataclass
class Policy:
    """机器人上的一份策略：网络，加上板子怎样下发它的动作。"""

    infer: Callable[[np.ndarray], np.ndarray]      # 一条观测 → 动作
    hardware: str
    skill: str
    joint_names: list[str]
    default_pose: np.ndarray
    action_scale: float
    command_path: dict


def load_policy(path: Path) -> Policy:
    """读一份 .mdp 或 .onnx；关节顺序、站姿与下发参数读同目录的清单。"""
    manifest = json.loads((path.parent / "MANIFEST.json").read_text(encoding="utf-8"))
    notes = manifest["onnx"]["metadata"]
    if path.suffix == ".mdp":
        blob = path.read_bytes()
        network = policy_from_mdp(read_policy_blob(blob), blob[POLICY_HEADER_BYTES:])[0]
        infer = lambda seen: network.forward(seen[None])[0]  # noqa: E731
    else:
        session = onnxruntime.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        infer = lambda seen: session.run(["actions"], {"obs": seen[None]})[0][0]  # noqa: E731
    return Policy(
        infer=infer,
        hardware=manifest["hardware"],
        skill=manifest["skill"],
        joint_names=notes["joint_names"],
        default_pose=np.asarray(notes["default_joint_pos"], dtype=np.float64),
        action_scale=float(notes["action_scale"]),
        command_path=manifest["command_path"],
    )


def build_simulation(joint_names: list[str], spec: mujoco.MjSpec) -> tuple:
    """编译模型、接上标称的舵机。依次返回 `Observer` 的前三个参数：模型、状态、舵机控制器。"""
    servo, supply = load_model(json_file=str(MODEL / HARDWARE["servo"]["params"])), HARDWARE["supply"]
    servo.actuator.kp, servo.actuator.vin = HARDWARE["servo"]["kp"], supply["nominal_v"]
    servo.actuator.max_current = None              # 飞特舵机的控制模型不施加限流
    limit = supply["highest_v"] * servo.kt.value / servo.R.value
    for actuator in spec.actuators:                # 位置执行器改成力矩执行器，力矩由 BAM 算
        actuator.set_to_motor()
        actuator.gear = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0]
        actuator.forcelimited, actuator.ctrllimited = True, False
        actuator.forcerange = (-limit, limit)
        joint = spec.joint(str(actuator.target))
        joint.damping, joint.frictionloss = np.zeros((3, 1)), 0.0
        joint.solref_friction, joint.solimp_friction = STIFF_SOLREF, STIFF_SOLIMP
    model = spec.compile()
    model.opt.timestep = 1.0 / (CONTROL_HZ * DECIMATION)
    data = mujoco.MjData(model)
    controller = MujocoController(
        servo,
        list(joint_names),
        model,
        data,
        vin_drop_gain=supply["sag_v_per_nm"],
        vin_min=supply["loaded_floor_v"],
    )
    servo.actuator.q_target_smooth = np.zeros(ACTION_DIM)
    return model, data, controller


class Observer:
    """按固件的做法一拍一拍跑：拼 61 个观测、跑策略、低通、夹行程、交给舵机。"""

    def __init__(self, model, data, controller, policy: Policy):
        self.model, self.data, self.controller, self.policy = model, data, controller, policy
        self.servo = controller.model.actuator
        joints = [model.joint(name) for name in policy.joint_names]
        self.qpos_indices = np.array([joint.qposadr[0] for joint in joints])
        self.qvel_indices = np.array([joint.dofadr[0] for joint in joints])
        self.lowest, self.highest = model.jnt_range[[joint.id for joint in joints]].T
        self.gyro = int(model.sensor("imu_ang_vel").adr[0])
        self.trunk = model.body("trunk_base").id
        self.root = int(model.joint("trunk_base_freejoint").qposadr[0])
        self.last_action = np.zeros(ACTION_DIM, dtype=np.float32)
        self.reset()

    def reset(self) -> None:
        """摆成站姿，脚刚好离地。"""
        home = self.policy.default_pose
        mujoco.mj_resetData(self.model, self.data)
        self.data.qpos[self.root:self.root + 7] = [0.0, 0.0, 0.125, 1.0, 0.0, 0.0, 0.0]
        self.data.qpos[self.qpos_indices] = home
        self.controller.reset(self.data.qpos)
        self.controller.last_ts = self.data.time
        self.controller.q_target[:] = home
        self.servo.q_target_smooth = home.copy()
        self.last_action.fill(0.0)
        self.filtered = None
        mujoco.mj_forward(self.model, self.data)

    def observation(self) -> np.ndarray:
        """61 个观测，指令那 13 个先填 0。"""
        rotation = np.empty(9)
        mujoco.mju_quat2Mat(rotation, self.data.xquat[self.trunk])
        gravity = self.model.opt.gravity / np.linalg.norm(self.model.opt.gravity)
        return np.concatenate((
            self.data.sensordata[self.gyro:self.gyro + 3],
            rotation.reshape(3, 3).T @ gravity,
            self.data.qpos[self.qpos_indices] - self.policy.default_pose,
            self.data.qvel[self.qvel_indices],
            self.last_action,
            np.zeros(OBS_DIM - 48),
        )).astype(np.float32)

    def step(self) -> tuple[np.ndarray, np.ndarray]:
        """跑一拍，返回（观测，动作）。"""
        policy, board = self.policy, self.policy.command_path
        seen = self.observation()
        action = policy.infer(seen)
        action[MUTED.get(policy.skill, [])] = 0.0
        target = policy.default_pose + action * policy.action_scale
        alpha = np.where(np.isin(policy.joint_names, HEAD), board["head_alpha"], board["legs_alpha"])
        self.filtered = target if self.filtered is None else alpha * target + (1 - alpha) * self.filtered
        self.controller.q_target[:] = np.clip(self.filtered, self.lowest, self.highest)
        self.last_action[:] = action
        for _ in range(DECIMATION):
            self.controller.update()
            mujoco.mj_step(self.model, self.data)
        return seen, action
