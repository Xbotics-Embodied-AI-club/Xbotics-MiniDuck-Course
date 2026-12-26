"""走路：跟踪前进、侧移、转向的速度指令，地形为平地与 6° 以内的坡。

每个回合按固件的实际流程运行：先由站立策略保持站立，收到指令后切换到走路策略，指令归零后切回站立策略。
切回后能否站稳同样计入走路策略的奖励，因此走路策略会学到便于切换的步态。走路策略不训练起身：摔倒即判失败，起身由站立策略负责。
"""
import math
from dataclasses import dataclass

import torch
from mjlab.managers import CurriculumTermCfg, EventTermCfg
from mjlab.managers.scene_entity_config import SceneEntityCfg
from mjlab.tasks.velocity import mdp as velocity
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import cos_tilt, heading, slopes_of, trunk_height
from miniduck_sim.handover import SELF, Handover, HandoverCfg
from miniduck_sim.tasks import (
    COMMON_TERMS,
    FEET,
    HEAD_POSE_RANGES,
    LEG_NAMES,
    SMOOTHER,
    STEPS_PER_ROUND,
    TRUNK,
    Task,
    command_by_round,
    fell_over,
    push,
    ramped,
    scored,
    spawn,
)

START_WALKING, STOP_WALKING = 0.08, 0.05           # 指令大小达到前者开始行走、低于后者停止，与固件相同
LEAD_S = 1.0                                       # 回合开始时由站立策略控制的时长
FALL_DEG = 50.0
MAX_SLOPE_DEG = 6.0
UPHILL, DOWNHILL, SIDEWAYS, FLAT = range(4)
SLOPE_MIX = (0.15, 0.25, 0.10, 0.50)               # 上坡、下坡、横坡、平地的比例；下坡最易摔倒，占比较大
DOWNHILL_BEARING = (math.pi, 0.0, math.pi / 2)     # 三种坡上，下坡方向相对机器人朝向的角度


# ── 奖励权重 ──────────────────────────────────────────────────────────────────

# 正值鼓励，负值惩罚，按每秒计。修改步态即修改这张表
WEIGHTS = {
    "track_linear_velocity": 2.0,      # 前后、左右速度跟踪指令
    "track_angular_velocity": 2.0,     # 转向跟踪指令，容差大，同时约束躯干晃动
    "track_turn": 1.0,                 # 转向跟踪指令，容差小
    "turn_bias": -1.5,                 # 长时间偏向一侧
    "progress": 2.0,                   # 沿指令方向的实际位移
    "upright": 2.0,                    # 躯干竖直
    "pose": 1.0,                       # 腿部姿态接近站姿
    "air_time": 3.0,                   # 每步滞空 0.125–0.3 秒
    "foot_clearance": -2.0,            # 摆动时抬脚高度不足 2 厘米
    "foot_swing_height": -0.25,        # 落地时，整步最大抬脚高度不足 2 厘米
    "foot_slip": -0.1,                 # 支撑脚打滑；转向依靠脚底滑动，权重较小
    "head_pose_tracking": 2.0,         # 头部姿态跟踪指令
    "head_pose_bias": 3.0,             # 头部长时间偏离指令，函数取负值
    "lifted_feet_when_stopped": -1.0,  # 停止时仍有脚离地
    "leg_speed_when_stopped": -0.01,   # 停止时腿部仍在运动
    "fell": -500.0,                    # 摔倒：只计一步（0.02 秒），每次合 −10
    "body_ang_vel": -0.05,             # 躯干横滚、俯仰角速度
    "angular_momentum": -0.02,         # 整机角动量
    "dof_pos_limits": -1.0,            # 关节接近限位
    "action_rate_l2": -1.0,            # 相邻两步的动作变化
    "self_collisions": -1.0,           # 机身自碰撞
    "target_beyond_travel": -10.0,     # 目标角超出关节行程
}
# 两项初期权重较小，随训练增大：{起始轮数: 权重的比例}
RAMPS = {
    "action_rate_l2": SMOOTHER,
    "head_pose_bias": {0: 0.0, 600: 1 / 3, 1000: 2 / 3, 1500: 1.0},
}


# ── 坡与指令 ──────────────────────────────────────────────────────────────────

def draw_slope(env, env_ids) -> None:
    """重置事件：随机选取本回合的坡。坡上的回合有 65% 全程向前行走。"""
    slopes, n = slopes_of(env), len(env_ids)
    chance = torch.tensor(SLOPE_MIX, device=env.device)
    kind = torch.multinomial(chance, n, replacement=True)
    degrees = MAX_SLOPE_DEG * torch.empty(n, device=env.device).uniform_(0.3, 1.0) * (kind != FLAT)
    bearing = torch.tensor((*DOWNHILL_BEARING, 0.0), device=env.device)[kind]
    left = (torch.rand(n, device=env.device) < 0.5) & (kind == SIDEWAYS)
    bearing = torch.where(left, -bearing, bearing) + math.radians(10) * torch.randn(n, device=env.device)
    slopes.set(env_ids, degrees, heading(env, env_ids) + bearing)
    if not hasattr(env, "walks_forward"):
        env.walks_forward = torch.zeros(env.num_envs, dtype=torch.bool, device=env.device)
        env.walks_straight = env.walks_forward.clone()
    forward = (kind != FLAT) & (torch.rand(n, device=env.device) < 0.65)
    env.walks_forward[env_ids] = forward
    env.walks_straight[env_ids] = forward & (torch.rand(n, device=env.device) < 0.5)


class WalkCommand(duck.VelocityCommandCommandOnly):
    """速度指令：通常每 3–8 秒随机更换一次；坡上标记为「向前行走」的回合始终朝前。"""

    def _resample_command(self, env_ids) -> None:
        super()._resample_command(env_ids)
        for flag, ranges in (
            (self._env.walks_forward, ((0.15, 0.40), (-0.03, 0.03), (-0.05, 0.05))),
            (self._env.walks_straight, ((0.20, 0.40), (0.0, 0.0), (0.0, 0.0))),
        ):
            rows = env_ids[flag[env_ids]]
            for axis, (low, high) in enumerate(ranges):
                self.vel_command_b[rows, axis] = torch.empty(len(rows), device=self.device).uniform_(low, high)
            self.is_standing_env[rows] = False
            self.vel_command_w[rows] = self.vel_command_b[rows]


@dataclass(kw_only=True)
class WalkCommandCfg(duck.VelocityCommandCommandOnlyCfg):
    def build(self, env) -> WalkCommand:
        return WalkCommand(self, env)


class StandWalkStand(Handover):
    """站 → 走 → 站，按指令切换。"""

    skills = ("standup",)

    def __init__(self, cfg, env):
        super().__init__(cfg, env)
        # 一半环境直接从行走开始：训练初期很快摔倒，若全部先站立 1 秒，会浪费大半数据
        self.lead_s = LEAD_S * (torch.arange(self.num_envs, device=self.device) % 2)

    def plan(self):
        commands = self._env.command_manager
        twist = commands.get_command("twist")
        walking = (self.who == SELF) & (self.clock > 0)
        enough = twist.norm(dim=1) >= torch.where(walking, STOP_WALKING, START_WALKING)
        walks = enough & (self.clock >= self.lead_s)
        who = torch.where(walks, SELF, 1)
        command = torch.cat((
            twist * walks[:, None],
            commands.get_command("head_pose"),
            commands.get_command("body_pose"),
        ), dim=1)
        return who, command


# ── 各项的计算 ────────────────────────────────────────────────────────────────

def _upright(env) -> torch.Tensor:
    """未摔倒：倾斜不超过 35°，躯干高于 9 厘米。"""
    return (cos_tilt(env) >= math.cos(math.radians(35))) & (trunk_height(env) >= 0.09)


def _turn_error(env) -> torch.Tensor:
    turn = env.scene["robot"].data.root_link_ang_vel_w[:, 2]
    return torch.nan_to_num(turn - env.command_manager.get_command("twist")[:, 2])


def track_turn(env, std: float) -> torch.Tensor:
    """转向角速度跟踪指令，只计绕竖直轴的分量，不惩罚行走中自然的左右摇摆。"""
    return torch.exp(-_turn_error(env).square() / std**2) * _upright(env)


class TurnBias:
    """转向误差的 1 秒滑动平均：一步之内的摆动相互抵消，留下长时间的单侧偏差。"""

    def __init__(self, cfg, env):
        del cfg
        self.average = torch.zeros(env.num_envs, device=env.device)
        self.command = torch.zeros(env.num_envs, device=env.device)

    def reset(self, env_ids=None) -> None:
        self.average[slice(None) if env_ids is None else env_ids] = 0.0

    def __call__(self, env) -> torch.Tensor:
        wanted = env.command_manager.get_command("twist")[:, 2]
        steady = (wanted - self.command).abs() < 1e-4                  # 指令更换时重新计算
        self.command = wanted.clone()
        self.average = torch.lerp(self.average, _turn_error(env), env.step_dt) * (steady & _upright(env))
        return self.average.abs().clamp_max(1.0)


class Progress:
    """沿指令方向的实际位移：半秒平均速度除以指令。原地踏步为 0，超过指令则减小。"""

    def __init__(self, cfg, env):
        del cfg
        self.average = torch.zeros(env.num_envs, 2, device=env.device)

    def reset(self, env_ids=None) -> None:
        self.average[slice(None) if env_ids is None else env_ids] = 0.0

    def __call__(self, env) -> torch.Tensor:
        speed = torch.nan_to_num(env.scene["robot"].data.root_link_lin_vel_b[:, :2])
        self.average.lerp_(speed, env.step_dt / 0.5)
        wanted = env.command_manager.get_command("twist")[:, :2]
        size = wanted.norm(dim=1)
        ratio = (self.average * wanted).sum(dim=1) / size.clamp_min(START_WALKING).square()
        moving = (env.command_manager.get_term("handover").who == SELF) & (size >= START_WALKING)
        return torch.minimum(ratio, 2.0 - ratio).clamp(-0.5, 1.0) * moving


def _asked_to_stop(env) -> torch.Tensor:
    return (env.command_manager.get_command("twist").norm(dim=1) < STOP_WALKING) & _upright(env)


def lifted_feet_when_stopped(env) -> torch.Tensor:
    """停止时离地的脚数。"""
    return (env.scene["feet_ground_contact"].data.found <= 0).float().sum(dim=1) * _asked_to_stop(env)


def leg_speed_when_stopped(env, asset_cfg: SceneEntityCfg) -> torch.Tensor:
    """停止时腿部关节的运动。"""
    speed = env.scene["robot"].data.joint_vel[:, asset_cfg.joint_ids]
    return torch.nan_to_num(speed).square().sum(dim=1) * _asked_to_stop(env)


def fell(env) -> torch.Tensor:
    return env.termination_manager.terminated.float()


# 行走时各关节允许偏离站姿的幅度（弧度），越小约束越强；髋侧摆取 0.1，供侧移使用
POSTURE_WALKING = {
    ".*hip_yaw.*": 0.3,
    ".*hip_roll.*": 0.1,
    ".*hip_pitch.*": 0.4,
    ".*knee.*": 0.4,
    ".*ankle.*": 0.25,
}
POSTURE_STANDING = {
    ".*hip_yaw.*": 0.1,
    ".*hip_roll.*": 0.05,
    ".*hip_pitch.*": 0.15,
    ".*knee.*": 0.15,
    ".*ankle.*": 0.1,
}
LEG_JOINTS = SceneEntityCfg("robot", joint_names=LEG_NAMES)
MOVING = {"command_name": "twist", "command_threshold": 0.01}      # 只在有指令时计算
FEET_TOUCH = {"sensor_name": "feet_ground_contact"}
FOOT_LIFT = {"height_sensor_name": "foot_height_scan", "target_height": 0.02}
HEAD = {"command_name": "head_pose"}

TERMS = {
    **COMMON_TERMS,
    "track_linear_velocity": (velocity.track_linear_velocity, {"command_name": "twist", "std": 0.2}),
    "track_angular_velocity": (velocity.track_angular_velocity, {"command_name": "twist", "std": math.sqrt(0.5)}),
    "track_turn": (track_turn, {"std": 0.25}),
    "turn_bias": (TurnBias, {}),
    "progress": (Progress, {}),
    "upright": (velocity.upright, {"std": math.sqrt(0.05), "asset_cfg": TRUNK}),
    "pose": (velocity.variable_posture, {
        "asset_cfg": LEG_JOINTS,
        "command_name": "twist",
        "std_standing": POSTURE_STANDING,
        "std_walking": POSTURE_WALKING,
        "std_running": POSTURE_WALKING,
        "walking_threshold": 0.01,
        "running_threshold": 1.5,
    }),
    "air_time": (velocity.feet_air_time, {"threshold_min": 0.125, "threshold_max": 0.3, **FEET_TOUCH, **MOVING}),
    "foot_clearance": (velocity.feet_clearance, {"asset_cfg": FEET, **FOOT_LIFT, **MOVING}),
    "foot_swing_height": (velocity.feet_swing_height, {**FEET_TOUCH, **FOOT_LIFT, **MOVING}),
    "foot_slip": (velocity.feet_slip, {"asset_cfg": FEET, **FEET_TOUCH, **MOVING}),
    "head_pose_tracking": (duck.head_pose_tracking, {"std": 0.5, **HEAD}),
    "head_pose_bias": (duck.head_pose_bias_penalty, {"tau_s": 1.0, **HEAD}),
    "lifted_feet_when_stopped": (lifted_feet_when_stopped, {}),
    "leg_speed_when_stopped": (leg_speed_when_stopped, {"asset_cfg": LEG_JOINTS}),
    "fell": (fell, {}),
}


class KeptUp:
    """评测：沿指令方向的实际位移是否超过指令距离的 30%。"""

    def __init__(self, env):
        self.asked, self.walked = torch.zeros(2, env.num_envs, device=env.device)

    def reset(self, env_ids) -> None:
        self.asked[env_ids] = self.walked[env_ids] = 0.0

    def __call__(self, env) -> torch.Tensor:
        wanted = env.command_manager.get_command("twist")[:, :2]
        size = wanted.norm(dim=1)
        going = (env.command_manager.get_term("handover").who == SELF) & (size >= START_WALKING)
        speed = torch.nan_to_num(env.scene["robot"].data.root_link_lin_vel_b[:, :2])
        self.asked += going * size
        self.walked += going * (speed * wanted).sum(dim=1) / size.clamp_min(START_WALKING)
        return self.walked >= 0.3 * self.asked


# ── 汇总 ──────────────────────────────────────────────────────────────────────

TASK = Task(
    episode_s=20.0,
    lowpass=(0.7, 0.5),
    soles_only=True,                               # 若训练时全身可接触地面，策略会坐下并悬空点脚来获取滞空奖励
    rewards=scored(WEIGHTS, TERMS),
    achieved=KeptUp,
    commands={
        "twist": WalkCommandCfg(
            entity_name="robot",
            resampling_time_range=(3.0, 8.0),      # 每 3–8 秒更换一次指令
            heading_command=False,
            rel_standing_envs=0.2,                 # 20% 的指令为停止，训练行走与站立的切换
            rel_forward_envs=0.2,                  # 20% 只向前行走
            rel_turn_in_place_envs=0.15,           # 15% 为原地转向，随机采样很少覆盖
            ranges=WalkCommandCfg.Ranges(
                lin_vel_x=(-0.4, 0.4),             # 前后，米/秒
                lin_vel_y=(-0.3, 0.3),             # 左右
                ang_vel_z=(-1.0, 1.0),             # 转向，弧度/秒
            ),
        ),
        "head_pose": duck.UniformPoseCommandCfg(
            resampling_time_range=(2.0, 5.0),
            ranges=HEAD_POSE_RANGES[0],
            zero_command_prob=0.25,                # 25% 的时间头部回正，与遥控时一致
        ),
        "body_pose": duck.UniformPoseCommandCfg(
            resampling_time_range=(2.0, 5.0),
            ranges=((-0.005, 0.005),) * 3 + ((-0.05, 0.05),) * 3,
            zero_command_prob=0.25,
        ),
        "handover": HandoverCfg(script=StandWalkStand),
    },
    events={
        **spawn(height=(0.12, 0.13)),
        "draw_slope": EventTermCfg(func=draw_slope, mode="reset"),
        "push": push(0.3),
    },
    curriculum={
        **ramped(WEIGHTS, RAMPS),
        "head_pose_range": command_by_round("head_pose", HEAD_POSE_RANGES),
        "standing_share": CurriculumTermCfg(       # 停止指令的比例，逐步增大
            func=duck.standing_envs_curriculum,
            params={
                "command_name": "twist",
                "standing_stages": [
                    {"step": rounds * STEPS_PER_ROUND, "rel_standing_envs": share}
                    for rounds, share in ((0, 0.02), (500, 0.05), (750, 0.10), (1000, 0.15), (1500, 0.20))
                ],
            },
        ),
    },
    terminations={"fell_over": fell_over(FALL_DEG)},
)
