"""坐下与起立：指令是 1 就坐下，是 0 就站起来，两头都要稳。

坐着的姿势是一组关节角（`SIT`），在全碰撞模型里自己不碰自己。头不许当拐杖：头碰地按拍扣分，喙与头壳离地不到 5 厘米也扣分，
这两项从第一轮就在，晚放进来策略已经学会拿头撑地，扳不回来。
"""
import math

import torch
from mjlab.managers import EventTermCfg
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import HeadClearance, cos_tilt, trunk_height
from miniduck_sim.tasks import (
    COMMON_TERMS,
    HEAD_POSE_RANGES,
    LEGS,
    SMOOTHER,
    STANDING_HEIGHT,
    TRUNK,
    Task,
    command_by_round,
    event_by_round,
    floor_contact,
    push,
    push_by_round,
    ramped,
    scored,
    spawn,
)

# 坐姿：关节下标 → 弧度。膝 ±1.30、踝 ±0.30，带载静置后只剩很轻的自碰；躯干高 6.4 厘米是这个姿势静止时量出来的
SIT = {1: 0.0, 2: -0.4079, 3: 1.30, 4: 0.30, 10: 0.0, 11: 0.4079, 12: -1.30, 13: -0.30}
SITTING_HEIGHT = 0.064
HEIGHTS = {"command_name": "twist", "sit_z": SITTING_HEIGHT, "stand_z": STANDING_HEIGHT}
POSTURE = {"command_name": "twist", "sit_overrides": SIT, "joint_indices": LEGS}


# ── 奖励权重 ────────────────────────────────────────────────────────────────

# 正的鼓励，负的惩罚，每秒按它记分
WEIGHTS = {
    "posture": 3.0,                    # 高度、直立、姿势、头四样同时到位
    "posture_pose": 4.0,               # 腿的姿势贴住坐姿或站姿
    "posture_pose_l1": 1.0,            # 同上，离得远时也有梯度
    "posture_height": 1.0,             # 躯干高度贴住目标
    "posture_height_sharp": 1.0,       # 同上，管得更紧
    "posture_height_l1": 6.0,          # 同上，离得远时也有梯度
    "posture_stillness": 2.0,          # 到位以后别动
    "rise": 0.75,                      # 该起立时往上走就给分，封顶在很慢的速度
    "descent_speed": 20.0,             # 下得比 5 厘米/秒快
    "rise_speed": 10.0,                # 起得比 8 厘米/秒快
    "gentle_motion": 0.05,             # 躯干上下猛地加减速
    "upright": 2.5,                    # 躯干竖直
    "upright_unless_sitting": 1.5,     # 躯干还高的时候要直着
    "head_pose_tracking": 0.75,        # 头摆到指令的姿态
    "torque_rate": -0.001,             # 力矩突变
    "neck_strain": -0.5,               # 后仰时靠脖子使劲
    "head_on_floor": -8.0,             # 头或颈碰地
    "head_clearance": -4.0,            # 喙或头壳离地不到 5 厘米
    "body_ang_vel": -0.05,             # 躯干横滚、俯仰地晃
    "angular_momentum": -0.02,         # 整机甩来甩去
    "dof_pos_limits": -1.0,            # 关节顶到限位
    "action_rate_l2": -1.0,            # 相邻两拍的动作变得太快
    "self_collisions": -1.0,           # 零件互相碰
    "target_beyond_travel": -10.0,     # 目标角长时间压在行程之外
}
# 先学会坐下和起立，再要求慢和稳：{第几轮起: 用上面权重的几成}
RAMPS = {
    "action_rate_l2": SMOOTHER,
    "descent_speed": {0: 0.5, 500: 1.0},
    "rise_speed": {0: 0.0, 1500: 0.5, 2500: 1.0},
    "torque_rate": {0: 0.0, 750: 0.5, 1250: 1.0},
}


# ── 每一项怎么算 ────────────────────────────────────────────────────────────

def upright_unless_sitting(env, height_low: float, height_high: float) -> torch.Tensor:
    """该站着时，站得又高又直才给分；该坐下时，站着不给分，歪着还要扣。坐到底以后两种情形都是 0。"""
    upright = duck.body_upright_linear(env, asset_cfg=TRUNK)
    rise = ((trunk_height(env) - height_low) / (height_high - height_low)).clamp(0.0, 1.0)
    tall = rise * rise * (3.0 - 2.0 * rise)
    return (upright - env.command_manager.get_term("twist").alpha) * tall


def head_on_floor(env, newtons: float) -> torch.Tensor:
    """头或颈碰到地记 1，与力的大小无关：按力扣会把一次磕碰扣到几十分，策略干脆不坐。"""
    force = env.scene["head_ground_contact"].data.force.sum(dim=1).norm(dim=-1)
    return (torch.nan_to_num(force) > newtons).float()


ON_TRUNK = {"asset_cfg": TRUNK}

TERMS = {
    **COMMON_TERMS,
    # 头部姿态要排在 posture 前面：上游只有它会把齿隙铰的编号备齐
    "head_pose_tracking": (duck.head_pose_tracking, {"command_name": "head_pose", "std": 0.5}),
    "posture": (duck.posture_composite, {
        "height_std": 0.03,
        "upright_std": 0.4,
        "pose_std": 0.4,
        "head_std": 0.4,
        **HEIGHTS,
        **POSTURE,
    }),
    "posture_pose": (duck.posture_pose_match, {"std": 0.5, **POSTURE}),
    "posture_pose_l1": (duck.posture_pose_l1, POSTURE),
    "posture_height": (duck.posture_height_gaussian, {"std": 0.04, **HEIGHTS}),
    "posture_height_sharp": (duck.posture_height_gaussian, {"std": 0.015, **HEIGHTS}),
    "posture_height_l1": (duck.posture_height_l1, HEIGHTS),
    "posture_stillness": (duck.posture_stillness, {
        "band_full": 0.012,
        "band_zero": 0.03,
        "vel_std": 0.05,
        "tilt_full_deg": 25.0,
        "tilt_zero_deg": 60.0,
        **HEIGHTS,
    }),
    "rise": (duck.posture_rise_bootstrap, {"command_name": "twist", "max_height": 0.125, "max_vz": 0.08}),
    "descent_speed": (duck.trunk_downward_velocity_penalty, {"max_down_vel": 0.05, **ON_TRUNK}),
    "rise_speed": (duck.trunk_upward_velocity_penalty, {"max_up_vel": 0.08, **ON_TRUNK}),
    "gentle_motion": (duck.trunk_vertical_accel_penalty, ON_TRUNK),
    "upright": (duck.body_upright_linear, ON_TRUNK),
    "upright_unless_sitting": (upright_unless_sitting, {"height_low": 0.075, "height_high": 0.10}),
    "torque_rate": (duck.joint_torque_rate_l2, {}),
    "neck_strain": (duck.neck_torque_when_tilted, {
        "command_name": "twist",
        "tilt_start_deg": 12.0,
        "tilt_full_deg": 25.0,
        "torque_scale": 0.1,
    }),
    "head_on_floor": (head_on_floor, {"newtons": 0.5}),
    "head_clearance": (HeadClearance, {"beak_height": 0.05, "shell_height": 0.05}),
}


class ObeysEveryTime:
    """评测：每次指令给够时间以后，该坐的坐下了（低于 8.5 厘米）、该站的站着（高于 9.5 厘米），而且没歪。"""

    def __init__(self, env):
        self.settled_s = torch.zeros(env.num_envs, device=env.device)
        self.right = torch.ones(env.num_envs, dtype=torch.bool, device=env.device)

    def reset(self, env_ids) -> None:
        self.settled_s[env_ids], self.right[env_ids] = 0.0, True

    def __call__(self, env) -> torch.Tensor:
        sitting = env.command_manager.get_term("twist").alpha        # 目标高度走到哪了：0 站，1 坐
        height = trunk_height(env)
        self.settled_s = (self.settled_s + env.step_dt) * ((sitting == 0) | (sitting == 1))
        posture = torch.where(sitting == 1, height <= 0.085, height >= 0.095) & (cos_tilt(env) >= 0.9)
        self.right &= posture | (self.settled_s < 1.0)
        return self.right


# ── 汇总 ────────────────────────────────────────────────────────────────────

TASK = Task(
    episode_s=12.0,
    lowpass=(1.0, 1.0),
    sensors=(floor_contact("head_ground_contact", "neck", mode="subtree"),),
    rewards=scored(WEIGHTS, TERMS),
    achieved=ObeysEveryTime,
    commands={
        "twist": duck.SitStandCommandCfg(
            entity_name="robot",
            resampling_time_range=(3.5, 6.5),      # 每 3.5–6.5 秒换一次坐或站
            heading_command=False,
            rel_standing_envs=0.0,
            sit_prob=0.5,
            ramp_s=2.0,                            # 目标高度 2 秒里慢慢变，不催它一屁股坐下
            sit_z=SITTING_HEIGHT,
            stand_z=STANDING_HEIGHT,
            ranges=duck.SitStandCommandCfg.Ranges(
                lin_vel_x=(-1.0, 1.0),
                lin_vel_y=(-1.0, 1.0),
                ang_vel_z=(-0.5, 0.5),
            ),
        ),
        "head_pose": duck.UniformPoseCommandCfg(
            resampling_time_range=(2.0, 5.0),
            ranges=HEAD_POSE_RANGES[0],
            zero_command_prob=0.25,                # 部署时头部指令就是 0，要常常练到
        ),
    },
    events={
        **spawn(height=(0.11, 0.12)),
        "ground_state": EventTermCfg(              # 一半从坐姿开始，一半从站姿开始
            func=duck.set_random_ground_state,
            mode="reset",
            params={
                "face_down_prob": 0.0,
                "face_up_prob": 0.0,
                "sitting_prob": 0.5,
                "standing_prob": 0.5,
                "sitting_joint_overrides": SIT,
                "sitting_joint_noise_std": 0.1,
                "sitting_tilt_max": math.radians(8),
                "sitting_z_min": SITTING_HEIGHT,
                "sitting_z_max": SITTING_HEIGHT + 0.015,
                "standing_z_min": 0.11,
                "standing_z_max": 0.12,
            },
        ),
        "push": push(0.0),
        "seated_head_jerk": EventTermCfg(          # 坐着时头部指令突然跳变
            func=duck.seated_head_command_jerk,
            mode="interval",
            interval_range_s=(0.3, 0.8),
            params={"prob": 0.0, "flip_frac": 0.5},
        ),
        "seated_tip": EventTermCfg(                # 坐着时往后掀一把
            func=duck.seated_backward_tip,
            mode="interval",
            interval_range_s=(3.0, 6.0),
            params={"ang_vel_range": (0.0, 0.0), "prob": 0.5, "lateral_frac": 0.3},
        ),
    },
    curriculum={
        **ramped(WEIGHTS, RAMPS),
        "push": push_by_round({0: 0.0, 1000: 0.05, 1500: 0.10, 2000: 0.20, 2500: 0.30}),
        "head_pose_range": command_by_round("head_pose", HEAD_POSE_RANGES),
        "seated_head_jerk": event_by_round("seated_head_jerk", {0: {"prob": 0.0}, 1500: {"prob": 0.2}, 2000: {"prob": 0.4}}),
        "seated_tip": event_by_round("seated_tip", {
            0: {"ang_vel_range": (0.0, 0.0)},
            1500: {"ang_vel_range": (1.0, 2.5)},
            2000: {"ang_vel_range": (1.5, 3.25)},
            2500: {"ang_vel_range": (2.0, 4.0)},
        }),
    },
)
