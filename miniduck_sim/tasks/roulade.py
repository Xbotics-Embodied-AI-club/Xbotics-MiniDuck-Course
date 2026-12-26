"""前滚翻：低头，从头顶滚过去，落回脚上站住。

训练由后往前学：一半回合直接从滚到一半的姿势开始，先学会收尾，再学会起翻，中途开局的比例逐步降下来。
另一半从站姿开始，其中一半的头颈摆在交接时真实会有的角度：真机上是站立策略站稳后交过来的，那时头颈往往压着。

翻滚途中的奖励看转了多少；`landed` 打开（滚过 260°，头顶着过地）以后才开始要求站直、站高、脚踩实、头颈归位。
"""
import math

import torch
from mjlab.managers import CurriculumTermCfg, EventTermCfg
from mjlab.managers.scene_entity_config import SceneEntityCfg
from mjlab.sensor import ContactMatch, ContactSensorCfg
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import trunk_height
from miniduck_sim.tasks import (
    COMMON_TERMS,
    LEGS,
    STANDING_HEIGHT,
    STEPS_PER_ROUND,
    TRUNK,
    Task,
    event_by_round,
    ramped,
    scored,
    spawn,
)

GATE = {"gate_lo": math.radians(260), "gate_hi": math.radians(330)}    # 滚过这个角度算翻完，之间平滑过渡
# 站姿开局时头颈相对站姿的偏移，弧度。交接时颈俯仰实测低 0.44–0.60
HEAD_START = {"neck_pitch": (-0.75, 0.10), "head_pitch": (-0.30, 0.30), "head_yaw": (-0.10, 0.10), "head_roll": (-0.10, 0.10)}


# ── 奖励权重 ────────────────────────────────────────────────────────────────

# 正的鼓励，负的惩罚，每秒按它记分
WEIGHTS = {
    "progress": 8.0,                   # 往前滚了多少，一圈封顶
    "overspeed": -0.1,                 # 滚得太快
    "head_pivot": 1.5,                 # 用头顶撑着翻过去；翻得过去以后退到三分之一
    "sagittal": -0.1,                  # 转轴往两边歪
    "lateral_speed": -0.5,             # 往侧面滑
    "flatness": -0.5,                  # 身体侧着
    "rise": 0.75,                      # 滚过半圈后往上起
    "landing": 4.0,                    # 翻完：高度、直立、姿势同时到位
    "landing_sharp": 2.0,              # 同上，管得更紧
    "upright_after_roll": 1.5,         # 翻完站直
    "height_after_roll": 1.0,          # 翻完站高
    "low_after_roll": 5.0,             # 翻完还趴着就一直扣
    "gentle_landing": 0.005,           # 落地别砸
    "head_home": 1.0,                  # 翻完头颈回到站姿
    "head_sideways": -1.0,             # 翻完头还偏着、歪着
    "head_nod": -0.5,                  # 翻完头还低着、仰着
    "lifted_feet": -1.0,               # 翻完脚离地
    "planted": 0.5,                    # 翻完站直、双脚踩实
    "arrival_damping": -0.05,          # 快站直时还在晃
    "torque_rate": -0.001,             # 力矩突变
    "body_ang_vel": -0.002,            # 躯干晃：翻滚本来就要转，放得很轻
    "angular_momentum": -0.001,        # 整机甩：同上
    "dof_pos_limits": -1.0,            # 关节顶到限位
    "action_rate_l2": -0.4,            # 相邻两拍的动作变得太快
    "self_collisions": -0.1,           # 零件互相碰：团身时难免
    "target_beyond_travel": -10.0,     # 目标角长时间压在行程之外
}
# 先学会翻过去，再要求轻和稳：{第几轮起: 用上面权重的几成}
RAMPS = {
    "action_rate_l2": {0: 0.25, 1500: 0.5, 3000: 1.0},
    "arrival_damping": {0: 0.0, 2500: 0.5, 3500: 1.0},
    "torque_rate": {0: 0.0, 2500: 0.5, 3500: 1.0},
    "gentle_landing": {0: 0.4, 2500: 1.0},
}
# 翻完以后的五项要求，第 3500–3700 轮从 0 加满：放早了策略会改成前扑一下再退回来的半滚
AFTER_ROLL = ("head_home", "head_sideways", "head_nod", "lifted_feet", "planted")


# ── 开局与每一项怎么算 ──────────────────────────────────────────────────────


def bend_neck(env, env_ids, share: float) -> None:
    """重置事件：站姿开局的回合里有一部分头颈先偏着，中途开局的不动。"""
    robot, model = env.scene["robot"], env.sim.mj_model
    standing = env_ids[~env._roulade_head_latch[env_ids].bool()]
    rows = standing[torch.rand(len(standing), device=env.device) < share]
    for name, (low, high) in HEAD_START.items():
        joint = model.joint(f"robot/{name}")
        home = robot.data.default_joint_pos[rows, robot.joint_names.index(name)]
        env.sim.data.qpos[rows, joint.qposadr[0]] = home + torch.empty_like(home).uniform_(low, high)
        env.sim.data.qvel[rows, joint.dofadr[0]] = 0.0


def landed(env) -> torch.Tensor:
    """翻完没有：0 到 1，要求头顶着过地。"""
    duck._update_roulade_accum(env, env.scene["robot"])
    return duck._roulade_completion_gate(env, require_head=True, **GATE)


def _away_from_home(env, asset_cfg: SceneEntityCfg) -> torch.Tensor:
    state = env.scene["robot"].data
    offset = state.joint_pos[:, asset_cfg.joint_ids] - state.default_joint_pos[:, asset_cfg.joint_ids]
    return torch.nan_to_num(offset).square().sum(dim=1)


def head_home(env, asset_cfg: SceneEntityCfg) -> torch.Tensor:
    """翻完后头颈回到站姿：宽核让离得远时也有梯度，窄核把最后十几度也管住。"""
    error = _away_from_home(env, asset_cfg)
    return (0.5 * torch.exp(-error / 1.0**2) + 0.5 * torch.exp(-error / 0.25**2)) * landed(env)


def head_offset(env, asset_cfg: SceneEntityCfg) -> torch.Tensor:
    return _away_from_home(env, asset_cfg) * landed(env)


def _feet_down(env) -> torch.Tensor:
    return env.scene["feet_ground_contact"].data.found > 0


def lifted_feet(env) -> torch.Tensor:
    """翻完后有几只脚离地。"""
    return (~_feet_down(env)).float().sum(dim=1) * landed(env)


def planted(env) -> torch.Tensor:
    """翻完、站直、双脚踩实：固件就在这时把它交回站立策略。"""
    upright = env.scene["robot"].data.projected_gravity_b[:, 2] <= -0.9
    return (upright & (trunk_height(env) >= 0.09) & _feet_down(env).all(dim=1) & (landed(env) > 0)).float()


def _between(env, start: int, end: int) -> float:
    rounds = env.common_step_counter / STEPS_PER_ROUND
    return min(max((rounds - start) / (end - start), 0.0), 1.0)


def ask_after_roll(env, env_ids, start: int, end: int) -> dict[str, float]:
    """课程：翻完以后的五项要求一起加上来。"""
    del env_ids
    share = _between(env, start, end)
    for name in AFTER_ROLL:
        env.reward_manager.get_term_cfg(name).weight = WEIGHTS[name] * share
    return {"share": share}


def ease_head_pivot(env, env_ids, start: int, end: int) -> dict[str, float]:
    """课程：头顶支撑的奖励先给重，翻得过去以后退到三分之一，否则会鼓励它自己撞自己。"""
    del env_ids
    weight = WEIGHTS["head_pivot"] * (1 - 2 / 3 * _between(env, start, end))
    env.reward_manager.get_term_cfg("head_pivot").weight = weight
    return {"weight": weight}


def touches_ground(name: str, mode: str, pattern: str) -> ContactSensorCfg:
    return ContactSensorCfg(
        name=name,
        primary=ContactMatch(mode=mode, pattern=pattern, entity="robot"),
        secondary=ContactMatch(mode="body", pattern="terrain"),
        fields=("found",),
        reduce="none",
        num_slots=1,
    )


def _head(*joints: str) -> dict[str, SceneEntityCfg]:
    return {"asset_cfg": SceneEntityCfg("robot", joint_names=joints)}


HEIGHT = {"target_height": STANDING_HEIGHT}
ON_TRUNK = {"asset_cfg": TRUNK}

TERMS = {
    **COMMON_TERMS,
    "progress": (duck.roulade_progress, {"target_angle": 2 * math.pi, "max_paid_rate": 5.0}),
    "overspeed": (duck.roulade_overspeed_penalty, {"omega_max": 7.0}),
    "head_pivot": (duck.roulade_head_pivot, {
        "sensor_name": "head_ground_contact",
        "angle_lo": math.radians(30),
        "angle_hi": math.radians(240),
        "rate_norm": 2.0,
    }),
    "sagittal": (duck.roulade_sagittal_penalty, {}),
    "lateral_speed": (duck.roulade_lateral_velocity_penalty, {}),
    "flatness": (duck.roulade_flatness_penalty, {}),
    "rise": (duck.roulade_rise_velocity, {"max_height": 0.125, "gate_lo": math.pi, "gate_hi": math.radians(260)}),
    "landing": (duck.roulade_landing_composite, {
        "height_std": 0.04,
        "upright_std": 0.4,
        "pose_std": 0.4,
        "joint_indices": LEGS,
        **HEIGHT,
        **GATE,
    }),
    "landing_sharp": (duck.roulade_landing_sharp, {"height_std": 0.015, "upright_std": 0.3, **HEIGHT, **GATE}),
    "upright_after_roll": (duck.roulade_upright_after_roll, GATE),
    "height_after_roll": (duck.roulade_height_after_roll, {"std": 0.04, **HEIGHT, **GATE}),
    "low_after_roll": (duck.roulade_stand_tax, {**HEIGHT, **GATE}),
    "gentle_landing": (duck.trunk_vertical_accel_penalty, ON_TRUNK),
    "head_home": (head_home, _head("neck_pitch", "head_pitch", "head_yaw", "head_roll")),
    "head_sideways": (head_offset, _head("head_yaw", "head_roll")),
    "head_nod": (head_offset, _head("neck_pitch", "head_pitch")),
    "lifted_feet": (lifted_feet, {}),
    "planted": (planted, {}),
    "arrival_damping": (duck.body_ang_vel_at_height, {
        "height_low": 0.09,
        "height_high": 0.11,
        "tilt_full_deg": 20.0,
        "tilt_zero_deg": 45.0,
        **ON_TRUNK,
    }),
    "torque_rate": (duck.joint_torque_rate_l2, {}),
}


def rolled_and_standing(env) -> torch.Tensor:
    """评测：从头顶翻过去了，此刻双脚踩实站直。中途开局的本来就在翻，一样算。"""
    return planted(env) > 0


# ── 汇总 ────────────────────────────────────────────────────────────────────

TASK = Task(
    episode_s=5.0,
    lowpass=(1.0, 1.0),
    sensors=(
        touches_ground("head_ground_contact", "body", "jaw_soft"),
        touches_ground("robot_ground_contact", "subtree", "trunk_base"),
    ),
    rewards=scored(WEIGHTS, TERMS),
    achieved=rolled_and_standing,
    commands={},
    events={
        **spawn(height=(0.01, 0.05)),
        "roll_state": EventTermCfg(                # 站姿或滚到一半
            func=duck.reset_roulade_state,
            mode="reset",
            params={
                "standing_prob": 0.5,
                "midroll_prob": 0.5,
                "standing_z_min": 0.11,
                "standing_z_max": 0.12,
                "standing_tilt_max": math.radians(5),
                "forward_vel_range": (0.0, 0.0),
                "midroll_pitch_min": math.radians(50),
                "midroll_pitch_max": math.radians(340),
                "midroll_z_min": 0.05,
                "midroll_z_max": 0.10,
                "midroll_omega_range": (0.0, 3.0),
                "tuck_overrides": {2: -1.15, 3: 1.25, 4: 1.05, 5: -1.0, 6: 1.0, 11: 1.15, 12: -1.25, 13: -1.05},   # 团身
                "tuck_factor_range": (0.3, 1.0),
                "joint_noise_std": 0.08,
            },
        ),
        "bend_neck": EventTermCfg(func=bend_neck, mode="reset", params={"share": 0.5}),
    },
    curriculum={
        **ramped(WEIGHTS, RAMPS),
        "start_mix": event_by_round("roll_state", {
            0: {"standing_prob": 0.50, "midroll_prob": 0.50},
            3000: {"standing_prob": 0.65, "midroll_prob": 0.35},
            6000: {"standing_prob": 0.80, "midroll_prob": 0.20},
        }),
        "head_pivot": CurriculumTermCfg(func=ease_head_pivot, params={"start": 1000, "end": 1500}),
        "after_roll": CurriculumTermCfg(func=ask_after_roll, params={"start": 3500, "end": 3700}),
    },
)
