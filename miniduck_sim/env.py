"""小鸭子的仿真环境：几千只在一张显卡上同时跑，接口与 Gymnasium 相同。

    env = DuckEnv("walk", num_envs=4096, seed=1)
    observation, info = env.reset()
    observation, reward, terminated, truncated, info = env.step(action)

动作是 14 个关节相对站姿的目标角（弧度）。观测是一个字典，数据都是显卡上的张量，第一维是第几只：

- `observation`：策略看到的 61 个数，真机上都量得到
- `critic_observation`：价值网络看到的 76 个数，含真机量不到的真值，只在训练时用
- 跟踪参考动作（`track`）时，`observation` 是 192 个数，另有给世界模型的 `state`、`context`、`frame`

每只机器人每个回合都不一样，范围见 randomization.py。

摔倒的那一只当场重置，返回的观测已经是新回合的第一拍。
"""
import contextlib
import copy
import gc
import io
import logging
import math
import re
import warnings

import gymnasium
import mujoco
import numpy as np
import torch
import warp
from mjlab.entity import EntityArticulationInfoCfg, EntityCfg
from mjlab.envs import ManagerBasedRlEnv, ManagerBasedRlEnvCfg, mdp
from mjlab.managers import EventTermCfg, TerminationTermCfg
from mjlab.managers.metrics_manager import MetricsTermCfg
from mjlab.managers.observation_manager import ObservationGroupCfg, ObservationTermCfg
from mjlab.scene import SceneCfg
from mjlab.sensor import ContactMatch, ContactSensorCfg, ObjRef, RingPatternCfg, TerrainHeightSensorCfg
from mjlab.sim import MujocoCfg, SimulationCfg
from mjlab.tasks.velocity import mdp as velocity
from mjlab.terrains import TerrainEntityCfg
from mjlab.utils.spec_config import CollisionCfg, LightCfg, MaterialCfg, TextureCfg
from mjlab.viewer import ViewerConfig
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import SOLES, cos_tilt, lift_clear
from miniduck_sim.handover import MUTED, SELF, Handover
from miniduck_sim.randomization import Randomization, randomize
from miniduck_sim.sensors import SensorsCfg
from miniduck_sim.servo import MODEL, BoardCfg, HD1910Cfg
from miniduck_sim.tasks import (
    STEPS_PER_ROUND,
    Task,
    ball_kick,
    floor_contact,
    ground_pick,
    roulade,
    sitstand,
    standup,
    track,
    walk,
)

log = logging.getLogger(__name__)

TASKS: dict[str, Task] = {
    "walk": walk.TASK,
    "standup": standup.TASK,
    "standup_face_up": standup.FACE_UP,            # 仅用于评测
    "sitstand": sitstand.TASK,
    "ground_pick": ground_pick.TASK,
    "ball_kick": ball_kick.TASK,
    "roulade": roulade.TASK,
    "track": track.TASK,
}
SKILLS = {
    "walk": "走路：跟住前进、侧移、转向的指令",
    "standup": "站立：摔倒爬起来，站着不晃",
    "sitstand": "坐下与起立",
    "ground_pick": "低头捡东西",
    "ball_kick": "踢球",
    "roulade": "前滚翻",
    "track": "跟踪参考动作：一份策略做所有动作",
}
PHYSICS_STEPS = 4                                  # 一个控制拍 20 毫秒，合 4 个物理步

# 站姿：每个关节的角度，弧度。被动铰写在最前面，先匹配到的算数
STANCE = {
    r"passive_.*": 0.0,
    r".*hip_yaw": 0.0,
    r"left_hip_roll": -0.0873,
    r"right_hip_roll": 0.0873,
    r"left_hip_pitch": -0.4579,
    r"right_hip_pitch": 0.4579,
    r"left_knee": -0.0049,
    r"right_knee": 0.0049,
    r"left_ankle": 0.4530,
    r"right_ankle": -0.4530,
    r"neck_pitch|head_pitch": 0.3491,
    r"head_yaw|head_roll": 0.0,
}


# ── 观测 ──────────────────────────────────────────────────────────────────────

def command(env) -> torch.Tensor:
    """13 个指令：速度 3、头部姿态 4、身体姿态 6；这个动作用不到的填 0。跟踪参考动作时是 144 个参考。"""
    commands, names = env.command_manager, env.command_manager.active_terms
    for whole in ("handover", "motion"):
        if whole in names:
            return commands.get_command(whole)
    parts = [
        commands.get_command(name) if name in names else torch.zeros(env.num_envs, size, device=env.device)
        for name, size in (("twist", 3), ("head_pose", 4), ("body_pose", 6))
    ]
    return torch.cat(parts, dim=1)


def policy_view(env) -> torch.Tensor:
    """策略看到的：传感器读数 34（角速度 3、重力方向 3、关节角 14、关节速度 14）、上一拍动作 14、指令 13。"""
    sensors = env.action_manager.get_term("sensors")
    return torch.cat((sensors.read(), env.action_manager.action, command(env)), dim=1)


def critic_view(env) -> torch.Tensor:
    """价值网络看到的：没有延迟与噪声的真值，外加速度、两脚的高度与受力。"""
    state = env.scene["robot"].data
    sensors, asked = env.action_manager.get_term("sensors"), command(env)
    if "ball" in env.scene.entities and not env.command_manager.active_terms:
        ball = torch.cat((duck.ball_pos_in_base(env), duck.ball_vel_in_base(env)), dim=1)
        asked = torch.cat((ball, asked[:, 6:]), dim=1)              # 踢球没有指令，空位放球在哪、滚多快
    parts = (
        state.root_link_lin_vel_b,                                 # 躯干速度 3
        state.root_link_ang_vel_b,                                 # 角速度 3
        state.projected_gravity_b,                                 # 重力方向 3
        sensors.output_shaft(state.joint_pos) - sensors.home,      # 关节角 14
        sensors.output_shaft(state.joint_vel),                     # 关节速度 14
        env.action_manager.action,                                 # 上一拍动作 14
        asked,                                                     # 指令 13
        duck.foot_height_safe(env, "foot_height_scan"),            # 两脚离地高度 2
        duck.foot_air_time_safe(env, "feet_ground_contact"),       # 两脚腾空多久 2
        velocity.foot_contact(env, "feet_ground_contact"),         # 两脚着没着地 2
        duck.foot_contact_forces_safe(env, "feet_ground_contact"), # 两脚受力 6
    )
    return torch.nan_to_num(torch.cat(parts, dim=1), nan=0.0, posinf=0.0, neginf=0.0)


# ── 做成没有、摔了没有 ────────────────────────────────────────────────────────

class Achieved:
    """回合要是此刻结束，动作算不算做成。每拍在重置之前看，判法写在各动作的文件里。"""

    def __init__(self, cfg, env):
        rule = cfg.params["rule"]
        self.rule = rule(env) if isinstance(rule, type) else rule

    def reset(self, env_ids=None) -> None:
        if hasattr(self.rule, "reset"):
            self.rule.reset(slice(None) if env_ids is None else env_ids)

    def __call__(self, env, rule) -> torch.Tensor:
        del rule
        env.achieved = self.rule(env).clone()              # 带记忆的判法重置时会改写自己那块内存，先复制下来
        return env.achieved.float()


def fell(env) -> torch.Tensor:
    """此刻倾斜超过 45°，或者这一拍被判了摔倒。"""
    env.fell = (cos_tilt(env) < math.sqrt(0.5)) | env.termination_manager.terminated
    return env.fell.float()


# ── 把一个动作配成完整的环境 ──────────────────────────────────────────────────

def _entity(file: str, **options) -> EntityCfg:
    return EntityCfg(spec_fn=lambda: mujoco.MjSpec.from_file(str(MODEL / file)), **options)


def _robot() -> EntityCfg:
    return _entity(
        "robot.xml",
        init_state=EntityCfg.InitialStateCfg(joint_pos=STANCE, joint_vel={".*": 0.0}),
        collisions=(CollisionCfg(
            geom_names_expr=(r".*_collision$",),   # 零件全都会碰，鞋底另有自己的摩擦
            condim={r"(left|right)_foot_collision$": 3, r".*_collision$": 1},
            priority={r"(left|right)_foot_collision$": 1},
            friction={r"(left|right)_foot_collision$": (1.0,)},
        ),),
        articulation=EntityArticulationInfoCfg(
            actuators=(HD1910Cfg(),),
            soft_joint_pos_limit_factor=0.9,       # 离限位还有一成行程就开始扣分
        ),
    )


def _floor() -> TerrainEntityCfg:
    """平地，画成浅色方格，录像里看得清脚。"""
    return TerrainEntityCfg(
        terrain_type="plane",
        textures=(
            TextureCfg(
                name="floor",
                type="2d",
                builtin="checker",
                rgb1=(0.93, 0.94, 0.95),
                rgb2=(0.83, 0.86, 0.89),
                width=300,
                height=300,
            ),
            TextureCfg(
                name="sky",
                type="skybox",
                builtin="flat",
                rgb1=(1.0, 1.0, 1.0),
                rgb2=(1.0, 1.0, 1.0),
                width=64,
                height=384,
            ),
        ),
        materials=(MaterialCfg(
            name="floor",
            texuniform=True,
            texrepeat=(5.0, 5.0),                  # 一格 10 厘米
            texture="floor",
            geom_names_expr=("terrain$",),
        ),),
        lights=(LightCfg(name="sun", pos=(0.0, 0.0, 1.5), dir=(0.3, 0.3, -1.0), type="directional"),),
    )


def _finish_scene(spec: mujoco.MjSpec) -> None:
    # 两样东西相碰取摩擦大的那个：地面设到最小，鞋底、外壳就各按自己抽到的摩擦
    spec.geom("terrain").friction[0] = 1e-5
    spec.visual.rgba.haze = (1.0, 1.0, 1.0, 1.0)   # 地平线也是白的


def _soles_meet_the_floor(spec: mujoco.MjSpec) -> None:
    """地面只和两只脚底碰，零件之间照旧互相碰：给地面与脚底另用一位碰撞标志。"""
    _finish_scene(spec)
    floor = spec.geom("terrain")
    floor.contype = floor.conaffinity = 2
    for name in SOLES:
        sole = spec.geom(f"robot/{name}")
        sole.contype = sole.conaffinity = 3


def _sensors() -> tuple:
    """每个动作都有的三个：两脚与地面的接触、零件互相碰、两脚离地多高。"""
    return (
        floor_contact("feet_ground_contact", r"ankle_(left|right)", track_air_time=True),
        ContactSensorCfg(
            name="self_collision",
            primary=ContactMatch(mode="subtree", pattern="trunk_base", entity="robot"),
            secondary=ContactMatch(mode="subtree", pattern="trunk_base", entity="robot"),
            fields=("found",),
            reduce="none",
            num_slots=1,
        ),
        TerrainHeightSensorCfg(
            name="foot_height_scan",
            frame=tuple(ObjRef(type="site", name=name, entity="robot") for name in ("left_foot", "right_foot")),
            pattern=RingPatternCfg.single_ring(radius=0.04, num_samples=2),
            ray_alignment="yaw",
            max_distance=1.0,
            exclude_parent_body=True,
            include_geom_groups=(0,),              # 只量到地面
        ),
    )


def _configure(task: Task, num_envs: int, seed: int, exam: bool) -> ManagerBasedRlEnvCfg:
    views = {"observation": policy_view}
    if "motion" not in task.commands:
        views["critic_observation"] = critic_view
    entities = {"robot": _robot()}
    if task.has_ball:
        entities["ball"] = _entity("ball.xml", init_state=EntityCfg.InitialStateCfg(pos=(0.09, -0.042, 0.035)))
    legs, head = task.lowpass
    return ManagerBasedRlEnvCfg(
        seed=seed,
        decimation=PHYSICS_STEPS,
        episode_length_s=task.episode_s,
        scene=SceneCfg(
            num_envs=num_envs,
            terrain=_floor(),
            entities=entities,
            sensors=(*_sensors(), *task.sensors),
            extent=2.0,
            spec_fn=_soles_meet_the_floor if task.soles_only and not exam else _finish_scene,
        ),
        sim=SimulationCfg(
            njmax=3072,                            # 每个环境最多多少行约束：翻滚时全身都碰地，见过 1656 行
            nconmax=64,                            # 平均每个环境多少个接触点
            contact_sensor_maxmatch=1024,          # 接触传感器一拍最多看多少个接触点
            mujoco=MujocoCfg(
                timestep=0.005,                    # 物理步 5 毫秒
                integrator="implicitfast",         # 积分方法
                iterations=30,                     # 求解器最多迭代几次
                ls_iterations=50,                  # 每次迭代里线搜索最多几步
                ccd_iterations=50,                 # 碰撞检测最多迭代几次
            ),
        ),
        actions={
            "joint_pos": BoardCfg(
                entity_name="robot",
                actuator_names=(r"^(?!passive_).*",),
                use_default_offset=True,           # 动作 0 就是站姿
                scale=1.0,
                legs_alpha=legs,
                head_alpha=head,
            ),
            "sensors": SensorsCfg(),
        },
        observations={
            name: ObservationGroupCfg(terms={name: ObservationTermCfg(func=view)}) for name, view in views.items()
        },
        commands=task.commands,
        rewards=task.rewards,
        curriculum=task.curriculum,
        terminations={
            "time_out": TerminationTermCfg(func=mdp.time_out, time_out=True),
            "diverged": TerminationTermCfg(func=duck.robot_state_is_nan, params={"sensor_names": ("feet_ground_contact",)}),
            **task.terminations,
        },
        events={
            "forget_actions": EventTermCfg(func=duck.reset_action_history, mode="reset"),
            "randomize": EventTermCfg(func=randomize, mode="reset"),
            **task.events,
            "lift_clear": EventTermCfg(func=lift_clear, mode="reset"),
        },
        metrics={
            "achieved": MetricsTermCfg(func=Achieved, params={"rule": task.achieved}, reduce="last"),
            "fell": MetricsTermCfg(func=fell, reduce="last"),
        },
        viewer=ViewerConfig(
            origin_type=ViewerConfig.OriginType.ASSET_BODY,
            entity_name="robot",
            body_name="trunk_base",
            distance=0.6,
            elevation=-15.0,
            azimuth=120.0,
            width=1280,
            height=960,
            max_extra_envs=0,
            enable_reflections=False,
        ),
    )


# ── 对外接口 ──────────────────────────────────────────────────────────────────

class DuckEnv(gymnasium.vector.VectorEnv):
    """`num_envs` 只小鸭子练同一个动作。"""

    metadata = {"render_modes": ["rgb_array"], "render_fps": 50, "autoreset_mode": gymnasium.vector.AutoresetMode.SAME_STEP}

    def __init__(
        self,
        skill: str,                                # 练哪个动作，见 SKILLS
        num_envs: int = 4096,                      # 同时仿真多少只
        seed: int = 1,                             # 随机数种子
        device: str = "cuda:0",                    # 在哪张显卡上跑
        exam: bool = False,                        # 考试：难度直接放到最高，参考动作换成没练过的
        render_mode: str | None = None,            # 要录像就填 "rgb_array"
        dance: str | None = None,                  # 只有 track 用：编舞台导出的一段舞，.npz
    ):
        if skill not in TASKS:
            raise ValueError(f"没有 {skill!r} 这个动作，可选：{'、'.join(TASKS)}")
        self.skill, self.num_envs, self.render_mode = skill, num_envs, render_mode
        warp.config.quiet = True
        task = copy.deepcopy(TASKS[skill])
        for name in ("motion", "handover"):                        # 这两项在评测时与训练时不同
            if name in task.commands:
                task.commands[name].exam = exam
        if "motion" in task.commands:
            task.commands["motion"].dance = dance
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed), warnings.catch_warnings():        # 仿真器会打印几百行配置表
            # 舵机的名字规则也匹配到几个测量点，它们没有传动，不影响，每次建环境却都要提醒一遍
            warnings.filterwarnings("ignore", message="Actuator config matched")
            self.world = ManagerBasedRlEnv(_configure(task, num_envs, seed, exam), device=device, render_mode=render_mode)
        log.debug("%s", re.sub(r"\x1b\[\d+m", "", printed.getvalue()))
        self.world.randomization = Randomization(self.world, task.ranges)
        self.device = torch.device(device)
        self.step_s = self.world.step_dt
        self.exam_steps = round((task.exam_s or task.episode_s) / self.step_s)      # 评测步数
        self.lowpass = task.lowpass                                # 板上低通（腿、头），导出时写进策略文件
        self._muted = MUTED.get(skill, [])                         # 固件做这个动作时不听策略的那几路
        sensors = self.world.action_manager.get_term("sensors")
        names = sensors.servo.target_names                         # 14 个关节的名字与站姿角度，按动作的次序
        self.joints = {name: round(float(angle), 6) for name, angle in zip(names, sensors.home[0], strict=True)}
        self._notes: dict[str, list] = {}
        self._age = torch.zeros(num_envs, device=self.device)      # 这个回合走了几拍
        self.handover: Handover | None = None
        if "handover" in self.world.command_manager.active_terms:
            self.handover = self.world.command_manager.get_term("handover")
        if exam:
            self.round = 10**6
        self.reset()

        def box(size: int) -> gymnasium.spaces.Box:
            return gymnasium.spaces.Box(-np.inf, np.inf, (size,), np.float32)

        self.single_action_space = box(self.world.action_manager.total_action_dim)
        self.single_observation_space = gymnasium.spaces.Dict(
            {name: box(value.shape[1]) for name, value in self.observation.items() if value.ndim == 2})
        self.action_space = gymnasium.vector.utils.batch_space(self.single_action_space, num_envs)
        self.observation_space = gymnasium.vector.utils.batch_space(self.single_observation_space, num_envs)

    def reset(self, *, seed: int | None = None, options: dict | None = None) -> tuple[dict[str, torch.Tensor], dict]:
        """所有机器人重新开局。"""
        del options
        self.world.reset(seed=seed)
        self._age.zero_()
        self._look()
        return self.observation, {}

    def step(self, action: torch.Tensor):
        """走一拍（20 毫秒）。info 里有：

        - `mine`：这一拍是不是这份策略自己在管；交接时归别的策略管的，不拿来训练
        - `achieved`、`fell`：回合要是此刻结束，动作算不算做成、摔了没有
        """
        world = self.world
        mine = torch.ones(self.num_envs, dtype=torch.bool, device=self.device)
        if self.handover is not None:
            mine = self.handover.who == SELF
            action = self.handover.act(action, self.observation["observation"])
        if self._muted:
            action = action.clone()
            action[:, self._muted] = 0.0
        world.extras["log"] = {}
        _, reward, terminated, truncated, extras = world.step(action)
        self._look()
        self._age += 1
        over = terminated | truncated
        for name, value in {"episode_length": self._age[over], **extras["log"]}.items():
            self._notes.setdefault(name, []).append(torch.as_tensor(value, dtype=torch.float32).reshape(-1))
        self._age[over] = 0
        info = {"mine": mine, "achieved": world.achieved.clone(), "fell": world.fell.clone()}
        # 仿真器每拍在同一块内存里改写这三个量，交出去的要是复制品，否则存下来的会全变成最后一拍的
        return self.observation, reward.clone(), terminated.clone(), truncated.clone(), info

    def episode_report(self) -> dict[str, float]:
        """上次取走以后结束的回合平均走了几拍、每项奖励得多少、做成与摔倒各占多少。取一次清一次。"""
        notes = {name: torch.cat(values) for name, values in self._notes.items()}
        self._notes.clear()
        return {name: float(values.mean()) for name, values in notes.items() if len(values)}

    def _look(self) -> None:
        self.observation = dict(self.world.obs_buf)
        if "motion" in self.world.command_manager.active_terms:
            self.observation |= self.world.command_manager.get_term("motion").truth()

    def render(self) -> np.ndarray:
        """第 0 只的画面，[960, 1280, 3]；换一只看用 `watch`。"""
        return self.world.render()

    def watch(self, index: int) -> None:
        """镜头跟着第几只。"""
        self.world.cfg.viewer.env_idx = index

    def close_extras(self, **_) -> None:
        self.world.close()
        del self.world                                             # 仿真器内部处处互相引用，
        gc.collect()                                               # 主动回收，显存才马上还回来

    @property
    def randomization_width(self) -> float:
        """随机化范围比例：0 为标称机器人与场地，1 为全部范围。训练时由小到大，评测一律取 1。"""
        return self.world.randomization.width

    @randomization_width.setter
    def randomization_width(self, width: float) -> None:
        self.world.randomization.width = width

    @property
    def round(self) -> int:
        """练到第几轮了：奖励权重、坡度、推多重都按它从易到难。"""
        return self.world.common_step_counter // STEPS_PER_ROUND

    @round.setter
    def round(self, value: int) -> None:
        self.world.common_step_counter = value * STEPS_PER_ROUND

    @property
    def motion(self) -> track.MotionClock:
        """跟踪参考动作时才有：参考动作库、正运动学、每只跟到第几帧。"""
        return self.world.command_manager.get_term("motion")

    @property
    def context_size(self) -> int:
        """跟踪参考动作时才有：一台机器人用多少个数描述，世界模型的输入要用。"""
        return self.observation["context"].shape[1]

    def stagger_episodes(self) -> None:
        """把各只的回合错开，免得它们同一拍一起到点、每批数据忽易忽难。训练开始时调一次。"""
        seconds = self.handover.ends if self.handover else self.world.cfg.episode_length_s
        self.world.episode_length_buf[:] = (torch.rand_like(self._age) * seconds / self.step_s).long()
