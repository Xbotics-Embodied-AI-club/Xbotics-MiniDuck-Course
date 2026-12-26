"""踢球：右脚将 15 克的球向前踢到 1 米/秒，左脚支撑，踢完后保持站立。

策略的观测不含球的位置，球的摆放每次有 1.5 厘米以内的偏差，因此学到的是覆盖这一范围的摆腿。价值网络的观测包含球的状态。
"""
import math

import torch
from mjlab.managers import EventTermCfg
from mjlab.tasks.velocity import mdp as velocity
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import cos_tilt, trunk_height
from miniduck_sim.tasks import (
    COMMON_TERMS,
    LEGS,
    NECK,
    SMOOTHER,
    STANDING_HEIGHT,
    TRUNK,
    Task,
    fell_over,
    floor_contact,
    push,
    push_by_round,
    ramped,
    scored,
    spawn,
)

BALL_SPEED = 1.0                                   # 目标球速，米/秒


# ── 奖励权重 ────────────────────────────────────────────────────────────────

# 正值鼓励，负值惩罚，按每秒计
WEIGHTS = {
    "ball_speed": 12.0,                # 球向前的速度
    "ball_too_fast": -4.0,             # 球速超过目标
    "support_foot": 2.0,               # 左脚着地
    "upright": 2.0,                    # 躯干竖直
    "pose_legs": 2.0,                  # 踢完后腿部回到站姿
    "pose_neck": 1.0,                  # 踢完后头颈回到站姿
    "height": 1.0,                     # 躯干高度
    "body_ang_vel": -0.05,             # 躯干横滚、俯仰角速度
    "angular_momentum": -0.02,         # 整机角动量
    "dof_pos_limits": -1.0,            # 关节接近限位
    "action_rate_l2": -1.0,            # 相邻两步的动作变化
    "self_collisions": -1.0,           # 机身自碰撞
    "target_beyond_travel": -10.0,     # 目标角超出关节行程
}
RAMPS = {
    "action_rate_l2": SMOOTHER,        # 初期减小以鼓励探索：{起始轮数: 权重的比例}
}


# ── 各项的计算 ──────────────────────────────────────────────────────────────

TERMS = {
    **COMMON_TERMS,
    "ball_speed": (duck.ball_forward_velocity, {"max_speed": BALL_SPEED}),
    "ball_too_fast": (duck.ball_speed_overshoot_penalty, {"target_speed": BALL_SPEED}),
    "support_foot": (duck.single_foot_grounded_reward, {"sensor_name": "support_foot_ground_contact"}),
    "upright": (velocity.upright, {"std": math.sqrt(0.05), "asset_cfg": TRUNK}),
    "pose_legs": (duck.pose_target_match, {"std": 0.5, "joint_indices": LEGS}),
    "pose_neck": (duck.pose_target_match, {"std": 0.3, "joint_indices": NECK}),
    "height": (duck.height_target_gaussian, {"std": 0.04, "target_height": STANDING_HEIGHT, "asset_cfg": TRUNK}),
}


class KickedAndStands:
    """评测：球速曾超过每秒 5 厘米，且此刻保持站立。"""

    def __init__(self, env):
        self.kicked = torch.zeros(env.num_envs, dtype=torch.bool, device=env.device)

    def reset(self, env_ids) -> None:
        self.kicked[env_ids] = False

    def __call__(self, env) -> torch.Tensor:
        self.kicked |= duck.ball_forward_velocity(env, max_speed=BALL_SPEED) > 0.05
        return self.kicked & (trunk_height(env) >= 0.095) & (cos_tilt(env) >= 0.9)


# ── 汇总 ────────────────────────────────────────────────────────────────────

TASK = Task(
    episode_s=5.0,
    lowpass=(1.0, 1.0),
    has_ball=True,
    sensors=(floor_contact("support_foot_ground_contact", "ankle_left", track_air_time=True),),
    rewards=scored(WEIGHTS, TERMS),
    achieved=KickedAndStands,
    commands={},
    events={
        **spawn(height=(0.11, 0.12), joint_noise=0.05, tilt=math.radians(5)),
        "place_ball": EventTermCfg(                # 球放在右脚尖前方，各方向偏差 1.5 厘米以内
            func=duck.reset_ball_in_front_of_foot,
            mode="reset",
            params={"offset": (0.09, -0.042), "noise_xy": 0.015, "ball_radius": 0.035},
        ),
        "push": push(0.0),
    },
    curriculum={
        **ramped(WEIGHTS, RAMPS),
        "push": push_by_round({0: 0.0, 500: 0.08, 1000: 0.3}),
    },
    terminations={"fell_over": fell_over(70.0)},
)
