"""每个动作一个文件：初始姿态、指令、奖励，以及随训练进度变化的权重。随机化由所有动作共用，见 randomization.py。

每个文件给出一个 `TASK`。奖励分为三张表，名称一一对应：

- `WEIGHTS`：每一项的权重，正值鼓励、负值惩罚，按每秒计。修改奖励即修改这张表。
- `TERMS`：每一项的计算方法，写成（函数，参数）。
- `RAMPS`：部分项初期权重较小，随训练增大；写成 {起始轮数: 权重的比例}。每轮每个环境运行 24 步。
"""
from collections.abc import Callable
from dataclasses import dataclass, field

import torch
from mjlab.envs import mdp
from mjlab.managers import CurriculumTermCfg, EventTermCfg, RewardTermCfg, TerminationTermCfg
from mjlab.managers.scene_entity_config import SceneEntityCfg
from mjlab.sensor import ContactMatch, ContactSensorCfg
from mjlab.tasks.velocity import mdp as velocity
from mjlab_microduck.tasks import mdp as duck

STEPS_PER_ROUND = 24
LEGS = [0, 1, 2, 3, 4, 9, 10, 11, 12, 13]          # 14 个舵机里腿的下标，左腿在前
NECK = [5, 6, 7, 8]                                # 颈俯仰、头俯仰、偏航、横滚
LEG_NAMES = (r"^(?!passive_|.*neck.*|.*head.*).*",)
TRUNK = SceneEntityCfg("robot", body_names=("trunk_base",))
FEET = SceneEntityCfg("robot", site_names=("left_foot", "right_foot"))
STANDING_HEIGHT = 0.115                            # 站直时躯干高度，米

# 头部姿态指令的范围，随训练放宽：颈俯仰、头俯仰、偏航、横滚，弧度
HEAD_POSE_RANGES = {
    0: ((-0.05, 0.05), (-0.05, 0.05), (-0.07, 0.07), (-0.015, 0.015)),
    500: ((-0.17, 0.17), (-0.17, 0.17), (-0.21, 0.21), (-0.047, 0.047)),
    1000: ((-0.39, 0.39), (-0.39, 0.39), (-0.49, 0.49), (-0.11, 0.11)),
    1500: ((-0.72, 0.72), (-0.72, 0.72), (-0.91, 0.91), (-0.20, 0.20)),
    2000: ((-1.10, 1.10), (-1.10, 1.10), (-1.40, 1.40), (-0.31, 0.31)),
}


def no_condition(env) -> torch.Tensor:
    return torch.ones(env.num_envs, dtype=torch.bool, device=env.device)


@dataclass(kw_only=True)
class Task:
    """一个动作的训练设定。"""

    episode_s: float                               # 一个回合多少秒
    lowpass: tuple[float, float]                   # 板上低通（腿、头）：1 不滤，越小越平滑
    rewards: dict[str, RewardTermCfg]
    commands: dict
    events: dict[str, EventTermCfg]                # 初始姿态与外力，按顺序执行
    curriculum: dict[str, CurriculumTermCfg]
    terminations: dict[str, TerminationTermCfg] = field(default_factory=dict)   # 除「时间到」与「数值发散」以外的
    achieved: Callable = no_condition              # 评测用：回合在此刻结束时动作是否成功。函数，或带状态的类
    exam_s: float | None = None                    # 评测时长（秒），不写则为整个回合
    ranges: dict[str, tuple] = field(default_factory=dict)      # 附加评测场景中改用其他范围的随机化项
    sensors: tuple = ()
    has_ball: bool = False
    soles_only: bool = False                       # 训练时地面只与两只脚底接触；评测时全身都可接触


def scored(weights: dict[str, float], terms: dict[str, tuple[Callable, dict]]) -> dict[str, RewardTermCfg]:
    """由权重表与计算方法表组成奖励。"""
    if weights.keys() != terms.keys():
        raise ValueError(f"WEIGHTS 与 TERMS 里的名字对不上：{sorted(weights.keys() ^ terms.keys())}")
    return {
        name: RewardTermCfg(func=function, weight=weights[name], params=params)
        for name, (function, params) in terms.items()
    }


def ramped(weights: dict[str, float], ramps: dict[str, dict[int, float]]) -> dict[str, CurriculumTermCfg]:
    """部分奖励项的权重随训练变化：从指定轮数起取权重表中的相应比例。"""
    return {
        name: CurriculumTermCfg(
            func=duck.reward_weight,
            params={
                "reward_name": name,
                "weight_stages": _stages({start: share * weights[name] for start, share in shares.items()}, "weight"),
            },
        )
        for name, shares in ramps.items()
    }


def target_beyond_travel(env) -> torch.Tensor:
    """低通历史越过关节行程的平方和。

    控制板只限制下发的目标，不限制低通滤波的历史值；历史值停留在行程之外时，需要若干步才能恢复。滤波越强，恢复越慢，惩罚按比例增大；不滤波则不惩罚。
    """
    board = env.action_manager.get_term("joint_pos")
    memory = (1.0 - board.alpha) / 0.3             # 以腿的 0.7 为 1
    return (board.excess.square() * memory).sum(dim=1)


# 各动作共用的奖励项：机身角速度、角动量、关节限位、动作平滑、自碰撞、目标行程
COMMON_TERMS = {
    "body_ang_vel": (velocity.body_angular_velocity_penalty, {"asset_cfg": TRUNK}),
    "angular_momentum": (velocity.angular_momentum_penalty, {"sensor_name": "robot/root_angmom"}),
    "dof_pos_limits": (mdp.joint_pos_limits, {}),
    "action_rate_l2": (mdp.action_rate_l2, {}),
    "self_collisions": (velocity.self_collision_cost, {"sensor_name": "self_collision"}),
    "target_beyond_travel": (target_beyond_travel, {}),
}
# 动作平滑项的常用权重变化：初期减小以鼓励探索，到第 1500 轮恢复全部权重
SMOOTHER = {0: 0.1, 500: 0.2, 750: 0.4, 1000: 0.6, 1250: 0.8, 1500: 1.0}


def fell_over(degrees: float) -> TerminationTermCfg:
    """倾斜超过给定角度即判为摔倒，回合终止。"""
    return TerminationTermCfg(func=mdp.bad_orientation, params={"limit_angle": degrees * torch.pi / 180})


def push(metres_per_second: float) -> EventTermCfg:
    """每 3–6 秒施加一次推力扰动：水平速度突变给定的大小。"""
    limit = (-metres_per_second, metres_per_second)
    return EventTermCfg(
        func=mdp.push_by_setting_velocity,
        mode="interval",
        interval_range_s=(3.0, 6.0),
        params={"velocity_range": {"x": limit, "y": limit}},
    )


def floor_contact(name: str, bodies: str, mode: str = "body", **options) -> ContactSensorCfg:
    """接触传感器：这些刚体是否接触地面、受力多大。"""
    return ContactSensorCfg(
        name=name,
        primary=ContactMatch(mode=mode, pattern=bodies, entity="robot"),
        secondary=ContactMatch(mode="body", pattern="terrain"),
        fields=("found", "force"),
        reduce="netforce",
        num_slots=1,
        **options,
    )


def _stages(by_round: dict, key: str) -> list[dict]:
    return [{"step": start * STEPS_PER_ROUND, key: value} for start, value in by_round.items()]


def push_by_round(by_round: dict[int, float]) -> CurriculumTermCfg:
    """推力扰动的强度，从指定轮数起生效。"""
    ranges = {start: {"x": (-speed, speed), "y": (-speed, speed)} for start, speed in by_round.items()}
    return CurriculumTermCfg(
        func=duck.push_curriculum,
        params={"event_name": "push", "push_stages": _stages(ranges, "velocity_range")},
    )


def event_by_round(event: str, by_round: dict[int, dict]) -> CurriculumTermCfg:
    """事件参数从指定轮数起的取值。"""
    return CurriculumTermCfg(
        func=duck.event_param_curriculum,
        params={"event_name": event, "param_stages": _stages(by_round, "params")},
    )


def command_by_round(command: str, by_round: dict[int, tuple]) -> CurriculumTermCfg:
    """姿态指令的范围从指定轮数起的取值。"""
    return CurriculumTermCfg(
        func=duck.pose_command_range_curriculum,
        params={"command_name": command, "range_stages": _stages(by_round, "ranges")},
    )


def spawn(height: tuple[float, float], joint_noise: float = 0.0, tilt: float = 0.0) -> dict[str, EventTermCfg]:
    """摆成站姿：躯干高度（米）、朝向任意，关节与机身可各带一点偏差（弧度）。"""
    return {
        "reset_base": EventTermCfg(
            func=mdp.reset_root_state_uniform,
            mode="reset",
            params={
                "pose_range": {
                    "x": (-0.5, 0.5),
                    "y": (-0.5, 0.5),
                    "z": height,
                    "roll": (-tilt, tilt),
                    "pitch": (-tilt, tilt),
                    "yaw": (-3.14, 3.14),
                },
                "velocity_range": {},
            },
        ),
        "reset_joints": EventTermCfg(
            func=mdp.reset_joints_by_offset,
            mode="reset",
            params={
                "position_range": (-joint_noise, joint_noise),
                "velocity_range": (0.0, 0.0),
                "asset_cfg": SceneEntityCfg("robot", joint_names=(r"^(?!passive_).*",)),
            },
        ),
    }
