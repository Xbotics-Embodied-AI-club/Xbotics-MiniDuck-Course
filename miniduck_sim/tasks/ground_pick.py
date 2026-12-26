"""低头捡东西：喙尖探到离地 2 厘米，停一下，叼着东西站回来，一趟 4 秒。

指令是这一趟走到哪了（相位的余弦和正弦）。叼起来以后喙上真的加一个 10–40 克的重量，往回站时要扛得住。
"""
import math

import torch
from mjlab.managers import EventTermCfg
from mjlab.managers.scene_entity_config import SceneEntityCfg
from mjlab.tasks.velocity import mdp as velocity
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import HeadClearance
from miniduck_sim.tasks import (
    COMMON_TERMS,
    FEET,
    LEGS,
    NECK,
    TRUNK,
    Task,
    fell_over,
    floor_contact,
    push,
    ramped,
    scored,
    spawn,
)

DOWN, HOLD, UP = 0.375, 0.425, 0.80                # 一趟里：低头到 37.5%，停到 42.5%，起身到 80%，之后站好
BEAK = SceneEntityCfg("robot", site_names=("mouth_tip",))
RETURN = {"command_name": "twist", "hold_end": HOLD, "rise_end": UP}


# ── 奖励权重 ────────────────────────────────────────────────────────────────

# 正的鼓励，负的惩罚，每秒按它记分
WEIGHTS = {
    "beak_height": 3.0,                # 低头时喙尖探到离地 2 厘米
    "beak_down": 2.0,                  # 低头时喙朝下
    "return_legs": 6.0,                # 站回来：腿到位
    "return_neck": 6.0,                # 站回来：头颈到位
    "return_upright": 4.0,             # 站回来：躯干直
    "upright": 0.2,                    # 全程躯干别太歪
    "feet_grounded": 3.0,              # 两脚都踩着
    "feet_flat": -2.0,                 # 脚掌没放平
    "neck_speed_down": -0.1,           # 低头时脖子甩得太快
    "neck_action_rate": -1.0,          # 脖子的动作变得太快
    "joint_torques": -0.005,           # 出力太大
    "head_impact": -8.0,               # 头磕地，按超过 0.5 牛的部分扣
    "head_clearance": -8.0,            # 喙离地不到 1.2 厘米、头壳不到 1 厘米
    "body_ang_vel": -0.05,             # 躯干横滚、俯仰地晃
    "angular_momentum": -0.02,         # 整机甩来甩去
    "dof_pos_limits": -1.0,            # 关节顶到限位
    "action_rate_l2": -2.0,            # 相邻两拍的动作变得太快
    "self_collisions": -1.0,           # 零件互相碰
    "target_beyond_travel": -10.0,     # 目标角长时间压在行程之外
}
# 开头放松让它敢动：{第几轮起: 用上面权重的几成}
RAMPS = {
    "action_rate_l2": {0: 0.4, 250: 0.75, 500: 1.0},
}


# ── 每一项怎么算 ────────────────────────────────────────────────────────────

def carry_load(env, env_ids, asset_cfg: SceneEntityCfg) -> None:
    """每拍事件：叼起来以后，把东西的重量加在喙尖上。"""
    del env_ids
    duck.apply_mouth_payload_force(env, asset_cfg=asset_cfg, command_name="twist", hold_end=HOLD)


TERMS = {
    **COMMON_TERMS,
    "beak_height": (duck.mouth_ground_proximity_phased, {
        "std": 0.06,
        "target_height": 0.02,
        "descent_end": DOWN,
        "asset_cfg": BEAK,
        **RETURN,
    }),
    "beak_down": (duck.mouth_perpendicular_phased, {"descent_end": DOWN, "asset_cfg": BEAK, **RETURN}),
    "return_legs": (duck.ground_pick_return_pose_phased, {"std": 0.3, "joint_indices": LEGS, **RETURN}),
    "return_neck": (duck.ground_pick_return_pose_phased, {"std": 0.15, "joint_indices": NECK, **RETURN}),
    "return_upright": (duck.ground_pick_return_upright_phased, {
        "std": 0.4,
        "asset_cfg": SceneEntityCfg("robot"),
        **RETURN,
    }),
    "upright": (velocity.upright, {"std": math.sqrt(0.2), "asset_cfg": TRUNK}),
    "feet_grounded": (duck.feet_grounded_reward, {"sensor_name": "feet_ground_contact"}),
    "feet_flat": (duck.feet_flat_penalty, {"asset_cfg": FEET}),
    "neck_speed_down": (duck.neck_vel_descent_penalty, {
        "command_name": "twist",
        "joint_indices": NECK,
        "hold_end": HOLD,
    }),
    "neck_action_rate": (duck.neck_action_rate_l2, {}),
    "joint_torques": (duck.joint_torques_l2, {}),
    "head_impact": (duck.body_impact_cost, {"sensor_name": "head_ground_contact", "threshold": 0.5}),
    "head_clearance": (HeadClearance, {"beak_height": 0.012, "shell_height": 0.010}),
}


class ReachedDown:
    """评测：喙尖探到过离地 6 厘米以内，头颈磕地没超过 20 牛。"""

    def __init__(self, env):
        self.beak = env.scene["robot"].site_names.index("mouth_tip")
        self.reached, self.banged = torch.zeros(2, env.num_envs, dtype=torch.bool, device=env.device)

    def reset(self, env_ids) -> None:
        self.reached[env_ids] = self.banged[env_ids] = False

    def __call__(self, env) -> torch.Tensor:
        self.reached |= env.scene["robot"].data.site_pos_w[:, self.beak, 2] <= 0.06
        self.banged |= env.scene["head_ground_contact"].data.force.sum(dim=1).norm(dim=-1) > 20.0
        return self.reached & ~self.banged


# ── 汇总 ────────────────────────────────────────────────────────────────────

TASK = Task(
    episode_s=20.0,
    lowpass=(1.0, 1.0),
    sensors=(floor_contact("head_ground_contact", "neck", mode="subtree"),),
    rewards=scored(WEIGHTS, TERMS),
    achieved=ReachedDown,
    commands={
        "twist": duck.GroundPickPhaseCommandCfg(
            entity_name="robot",
            resampling_time_range=(3.0, 8.0),
            heading_command=False,
            period=4.0,                            # 一趟 4 秒
            randomize_phase=True,                  # 各环境从一趟里的任意一刻开始
            ranges=duck.GroundPickPhaseCommandCfg.Ranges(
                lin_vel_x=(-1.0, 1.0),
                lin_vel_y=(-1.0, 1.0),
                ang_vel_z=(-0.5, 0.5),
            ),
        ),
    },
    events={
        **spawn(height=(0.12, 0.13)),
        "choose_load": EventTermCfg(               # 这一回合叼的东西多重
            func=duck.sample_mouth_payload,
            mode="reset",
            params={"min_kg": 0.01, "max_kg": 0.04},
        ),
        "carry_load": EventTermCfg(
            func=carry_load,
            mode="step",
            params={"asset_cfg": SceneEntityCfg("robot", body_names=("jaw_soft",), site_names=("mouth_tip",))},
        ),
        "push": push(0.15),
    },
    curriculum={
        **ramped(WEIGHTS, RAMPS),
    },
    terminations={"fell_over": fell_over(70.0)},
)
