"""站立：摔倒爬起来、站着不晃、斜坡上站得住，并接得住走路、坐站和几个技能交回来的那一下。

机器人站着不动时一直是这份策略在管，所以各种「怎么来到它手上」都要练。每个环境固定练一种（`CASES`）：
从地上爬起来、平地久站、斜坡站，或先由别的策略做完一个动作再交给它。

评测两个场景：`TASK` 覆盖全部初始姿态；`FACE_UP` 全部从仰面躺在光滑地面开始，验证起身能力。
"""
import copy
import functools
import math

import mujoco
import numpy as np
import torch
from mjlab.managers import EventTermCfg, TerminationTermCfg
from mjlab.managers.scene_entity_config import SceneEntityCfg
from mjlab_microduck.tasks import mdp as duck

from miniduck_sim.ground import SOLES, cos_tilt, slopes_of, trunk_height
from miniduck_sim.handover import SELF, STANDING_SCALE, Handover, HandoverCfg
from miniduck_sim.tasks import (
    COMMON_TERMS,
    HEAD_POSE_RANGES,
    LEG_NAMES,
    LEGS,
    SMOOTHER,
    STANDING_HEIGHT,
    STEPS_PER_ROUND,
    TRUNK,
    Task,
    command_by_round,
    event_by_round,
    push,
    push_by_round,
    ramped,
    scored,
    spawn,
)

# 练哪一种：名字 → （每 20 个环境里占几个，最晚几秒交给站立策略，交给它以后再练几秒）
CASES = {
    "getup": (10, 0.0, 6.0),
    "long": (1, 0.0, 125.0),
    "slope": (3, 0.0, 6.0),
    "walk": (2, 5.0, 6.0),
    "sitstand": (1, 9.0, 6.0),
    "ground_pick": (1, 6.0, 6.0),
    "ball_kick": (1, 4.0, 6.0),
    "roulade": (1, 7.0, 6.0),
}
GETUP, _, SLOPE, WALK, SITSTAND, PICK, KICK, ROULADE = range(len(CASES))
KICKING, ROLLING = KICK - WALK + 2, ROULADE - WALK + 2     # 这两份策略在 Handover.who 里的编号
STAND_FIRST_S = 2.0                                # 别的动作开始前先由出厂站立策略站这么久
RISE_S = 1.2                                       # 起立、爬起来都至少给 1.2 秒，与固件相同
UPRIGHT, FALLEN = -0.9, -0.5                       # 重力方向的竖直分量：到前者算站直了，超过后者算倒了，与固件相同
# 固件认前滚翻落稳：倒立过，之后连着这么多拍站直，躯干和腿都不快（弧度/秒）
INVERTED, SETTLED_BEATS, CALM_TRUNK, CALM_LEGS = 0.7, 25, 2.5, 6.0
MAX_SLOPE_DEG = 6.0
SLOPE_ROUNDS = (3000, 4000)                        # 先学会起身与站稳，这之间坡从 0 加到最大
# 操作者怎么走一段再停：(速度, 有没有缓升缓降)。遥控页有，语音没有
OPERATORS = ((0.40, True), (-0.40, True), (0.25, False), (-0.25, False))


# ── 奖励权重 ──────────────────────────────────────────────────────────────────

# 正的鼓励，负的惩罚，每秒按它记分
WEIGHTS = {
    "standing": 3.75,                  # 高度、直立、姿势三样同时到位
    "pose": 2.0,                       # 腿的姿势接近站姿
    "pose_l1": 1.25,                   # 同上，离得远时也有梯度
    "upright": 1.5,                    # 站直，躺着也有梯度
    "upright_sharp": 1.5,              # 站到高处以后要站得更直
    "support": 8.75,                   # 坡上代替以上五项：重心落在脚上、不往坡下挪
    "height": 1.0,                     # 躯干高度到位
    "height_sharp": 1.0,               # 同上，管得更紧
    "height_l1": 7.5,                  # 同上，离得远时也有梯度
    "rise": 0.75,                      # 往上起就给分，帮它离开地面
    "gentle_rise": 0.005,              # 起得平稳，别猛地一窜
    "head_pose_tracking": 1.0,         # 头摆到指令的姿态
    "head_pose_bias": 1.5,             # 头长时间耷拉着
    "body_pose_tracking": 5.0,         # 身体摆到指令的高度与倾角
    "arrival_damping": -0.05,          # 快站直时还在晃
    "torque_rate": -0.001,             # 力矩突变
    "still_trunk": -0.4,               # 该静止时躯干在晃
    "still_feet": -0.3,                # 该静止时脚离地
    "still_legs": -0.02,               # 该静止时腿在动
    "still_action_rate": -0.5,         # 该静止时腿的动作还在变
    "body_ang_vel": -0.05,             # 躯干横滚、俯仰地晃
    "angular_momentum": -0.02,         # 整机甩来甩去
    "dof_pos_limits": -1.0,            # 关节顶到限位
    "action_rate_l2": -1.0,            # 相邻两拍的动作变得太快
    "self_collisions": -1.0,           # 零件互相碰
    "target_beyond_travel": -10.0,     # 目标角长时间压在行程之外
}
# 先学会站起来，再要求站得稳、摆得准：{第几轮起: 用上面权重的几成}
RAMPS = {
    "action_rate_l2": SMOOTHER,
    "standing": {0: 1.0, 3000: 2 / 3, 4000: 0.4},
    "upright_sharp": {0: 1.0, 3000: 2 / 3, 4000: 1 / 3},
    "height_sharp": {0: 1.0, 3000: 0.5, 4000: 0.2},
    "body_pose_tracking": {0: 0.0, 2500: 0.3, 3000: 0.6, 4000: 1.0},
    "head_pose_bias": {0: 0.0, 3000: 1 / 3, 4000: 1.0},
    "arrival_damping": {0: 0.0, 3000: 0.5, 4000: 1.0},
    "torque_rate": {0: 0.0, 3000: 1.0},
}


# ── 剧本 ──────────────────────────────────────────────────────────────────────

class EveryWayToStand(Handover):
    """别的策略做完动作，交给正在训练的站立策略。"""

    skills = ("standup", "walk", "sitstand", "ground_pick", "ball_kick", "roulade")
    cases = CASES

    def __init__(self, cfg, env):
        super().__init__(cfg, env)
        share, latest, lasts = zip(*self.cases.values(), strict=True)
        turn = torch.arange(self.num_envs, device=self.device)
        deck = torch.repeat_interleave(torch.arange(len(share)), torch.tensor(share)).to(self.device)
        self.case = deck[turn % len(deck)]
        self.latest = torch.tensor(latest, device=self.device)[self.case]          # 最晚几秒轮到自己
        self.lasts = torch.tensor(lasts, device=self.device)[self.case]
        self.starts = self.latest.clone()                                          # 这个回合实际几秒轮到自己
        self.legs, _ = self.robot.find_joints(LEG_NAMES)
        self.settled = torch.zeros(self.num_envs, device=self.device)              # 翻完以后连着站稳了几拍
        self.rolled = torch.zeros(self.num_envs, dtype=torch.bool, device=self.device)
        self.speed, self.ramped = torch.tensor(OPERATORS, device=self.device)[turn // len(deck) % len(OPERATORS)].T
        self.risen, self.just_risen = self.rolled.clone(), self.rolled.clone()

    def _resample_command(self, env_ids) -> None:
        self.starts[env_ids] = self.latest[env_ids]

    def watch_roll(self) -> None:
        """前滚翻落稳了就提前交接；一直没认出落稳，到最晚那一刻也交。"""
        state = self.robot.data
        down = state.projected_gravity_b[:, 2]
        self.rolled = (self.who == ROLLING) & (self.rolled | (down >= INVERTED))
        calm = (state.root_link_ang_vel_b.norm(dim=1) <= CALM_TRUNK) & (state.joint_vel[:, self.legs].abs().amax(dim=1) <= CALM_LEGS)
        self.settled = (self.settled + 1) * (self.rolled & (down <= UPRIGHT) & calm)
        landed = self.settled >= SETTLED_BEATS
        self.starts = torch.where(landed, torch.minimum(self.starts, self.clock), self.starts)

    def watch_rise(self) -> None:
        """从地上爬起来，站直了才换回站立；再倒过 60° 又算摔倒。"""
        down = self.robot.data.projected_gravity_b[:, 2]
        before = torch.where(self.clock > 0, self.risen, self.case != GETUP)
        self.risen = (before | ((down <= UPRIGHT) & (self.clock >= RISE_S))) & (down <= FALLEN)
        self.just_risen = self.risen & ~before

    def plan(self):
        clock, case, commands = self.clock, self.case, self._env.command_manager
        self.watch_roll()
        if self.cfg.exam:
            self.watch_rise()
        self.ends = self.starts + self.lasts
        own = clock >= self.starts
        who = torch.where(own, SELF, torch.where(clock < STAND_FIRST_S, 1, case - WALK + 2))
        command = torch.zeros_like(self._command)
        poses = torch.cat((commands.get_command("head_pose"), commands.get_command("body_pose")), dim=1)
        command[:, 3:] = poses * (case == GETUP)[:, None]                          # 只有起身这一种练头和身体的姿态指令
        since = clock - STAND_FIRST_S
        up, down = 0.08 + 0.4 * since, 0.12 + 0.8 * (self.starts - clock)          # 遥控页的缓升与缓降
        ramped = self.speed.sign() * torch.minimum(torch.minimum(up, down), self.speed.abs())
        walk = torch.where(self.ramped > 0, ramped, self.speed)
        phase = 2 * math.pi * since / 4.0
        first = torch.stack((torch.zeros_like(clock), walk, (clock < self.starts - RISE_S).float(), torch.cos(phase)))
        slot = (case - WALK + 1).clamp(0, 3) * (~own & (clock >= STAND_FIRST_S)) * (case <= PICK)
        command[:, 0] = first.gather(0, slot[None])[0]
        command[:, 1] = torch.sin(phase) * (slot == 3)
        kicking = (who == KICKING) & (self.who != who)
        if kicking.any():
            duck.reset_ball_in_front_of_foot(self._env, kicking.nonzero().flatten())
        return who, command

    def forgets(self, before, after):
        """进出坐站与技能、爬起来站直换回站立，固件都清；站立与走路互切、前滚翻落稳交回来，都不清。"""
        switched = (before != after) & ((before > 2) | (after > 2))
        landed = (before == ROLLING) & (self.clock < self.latest)
        return (switched & ~landed) | self.just_risen

    def scale(self, who):
        """训练时动作一律乘 1。评测按固件规则下发：起身阶段乘 1，站立阶段乘 0.8。"""
        return torch.where((who == SELF) & self.risen, STANDING_SCALE, super().scale(who))


class JustGetUp(EveryWayToStand):
    """仅评测从地面起身。"""

    cases = {"getup": CASES["getup"]}


def _script(env) -> EveryWayToStand:
    return env.command_manager.get_term("handover")


def stand_for_script(env, env_ids) -> None:
    """重置事件：除了「起身」，其余都从站姿开始；球停在 2 米外，踢球那一刻才摆到脚前。"""
    robot, ball = env.scene["robot"], env.scene["ball"]
    rows = env_ids[_script(env).case[env_ids] != GETUP]
    root = robot.data.default_root_state[rows].clone()
    root[:, 2] = STANDING_HEIGHT + 0.005
    robot.write_root_state_to_sim(root, env_ids=rows)
    robot.write_joint_state_to_sim(robot.data.default_joint_pos[rows], robot.data.default_joint_vel[rows], env_ids=rows)
    away = ball.data.default_root_state[env_ids].clone()
    away[:, 0] += 2.0
    ball.write_root_state_to_sim(away, env_ids=env_ids)


def draw_slope(env, env_ids) -> None:
    """重置事件：坡度、坡向任意；坡是 0–2 秒里慢慢抬起来的，不是一瞬间倾到位。"""
    if not hasattr(env, "slope_goal"):
        env.slope_goal, env.slope_bearing, env.slope_rise_s = torch.zeros(3, env.num_envs, device=env.device)
    n, first, last = len(env_ids), *SLOPE_ROUNDS
    opened = min(max((env.common_step_counter / STEPS_PER_ROUND - first) / (last - first), 0.0), 1.0)
    degrees = MAX_SLOPE_DEG * opened * torch.rand(n, device=env.device)
    env.slope_goal[env_ids] = degrees * (_script(env).case[env_ids] == SLOPE)
    env.slope_bearing[env_ids] = 2 * math.pi * torch.rand(n, device=env.device)
    env.slope_rise_s[env_ids] = 2 * torch.rand(n, device=env.device)


def raise_slope(env, env_ids) -> None:
    """每拍：把坡抬到这一刻该有的角度。"""
    del env_ids
    done = (env.episode_length_buf * env.step_dt / env.slope_rise_s.clamp_min(1e-3)).clamp(max=1.0)
    slopes_of(env).set(slice(None), env.slope_goal * done, env.slope_bearing)


def script_over(env) -> torch.Tensor:
    return _script(env).clock >= _script(env).ends


def fell_after_taking_over(env) -> torch.Tensor:
    """接手半秒以后还是倒的。起身这一种本来就从地上开始，不算。"""
    script = _script(env)
    down = (trunk_height(env) < 0.055) | (cos_tilt(env) < 0.45)
    return (script.case != GETUP) & (script.clock > script.starts + 0.5) & down


# ── 每一项怎么算 ──────────────────────────────────────────────────────────────

def on_flat(reward):
    """平地才算的奖励：它要的是平地站姿、机身垂直于地面，坡上照着站重心会落到脚跟外面。"""
    @functools.wraps(reward)
    def flat(env, **params):
        return reward(env, **params) * (env.slope_goal == 0)
    return flat


class Support:
    """坡上换成这一项：重心沿重力方向落在两脚中间，并且没有顺着坡一步步挪走。"""

    def __init__(self, cfg, env):
        del cfg
        model, self.robot = env.sim.mj_model, env.scene["robot"]
        data = mujoco.MjData(model)
        for name, angle in zip(self.robot.joint_names, self.robot.data.default_joint_pos[0].tolist(), strict=True):
            data.qpos[model.joint(f"robot/{name}").qposadr[0]] = angle
        mujoco.mj_kinematics(model, data)
        self.trunk = model.body("robot/trunk_base").id
        self.soles = [model.geom(f"robot/{sole}").id for sole in SOLES]
        centres = []
        for geom in self.soles:                                       # 脚掌着地那一面的中心，在鞋底坐标系里
            mesh, rotation = model.geom_dataid[geom], data.geom_xmat[geom].reshape(3, 3)
            start = model.mesh_vertadr[mesh]
            points = model.mesh_vert[start:start + model.mesh_vertnum[mesh]] @ rotation.T
            bottom = points[points[:, 2] < points[:, 2].min() + 8e-4]
            centres.append(rotation.T @ (bottom.min(axis=0) + bottom.max(axis=0)) / 2)
        self.centres = torch.as_tensor(np.stack(centres), dtype=torch.float32, device=env.device)
        self.start = torch.zeros(env.num_envs, 2, device=env.device)

    def __call__(self, env) -> torch.Tensor:
        data, gravity = env.sim.data, slopes_of(env).felt
        here = self.robot.data.root_link_pos_w[:, :2]
        self.start = torch.where((env.episode_length_buf <= 1)[:, None], here, self.start)
        mass = data.subtree_com[:, self.trunk]
        rotation = data.geom_xmat[:, self.soles].reshape(-1, 2, 3, 3)
        feet = (data.geom_xpos[:, self.soles] + torch.einsum("nfij,fj->nfi", rotation, self.centres)).mean(dim=1)
        lands = mass[:, :2] + mass[:, 2:3] * gravity[:, :2] / gravity[:, 2:3].abs()
        balanced = torch.exp(-(lands - feet[:, :2]).square().sum(dim=1) / 0.012**2)    # 离脚边 23 毫米的一半
        stayed = torch.exp(-(here - self.start).square().sum(dim=1) / 0.10**2)         # 挪开 10 厘米就算走了
        return balanced * (0.3 + 0.7 * stayed) * (env.slope_goal > 0)


def body_pose(env, height_std: float, angle_std: float) -> torch.Tensor:
    """身体的高度、横滚、俯仰贴住指令；倾角相对真实竖直方向。"""
    wanted = _script(env).command[:, 7:13]
    gravity = torch.nn.functional.normalize(env.scene["robot"].data.projected_gravity_b, dim=1)
    errors = (
        (trunk_height(env) - STANDING_HEIGHT - wanted[:, 2]) / height_std,
        (torch.atan2(-gravity[:, 1], -gravity[:, 2]) - wanted[:, 3]) / angle_std,
        (torch.asin(gravity[:, 0].clamp(-1.0, 1.0)) - wanted[:, 4]) / angle_std,
    )
    return sum(torch.exp(-error.square()) for error in errors) / 3


def standing_still(env) -> torch.Tensor:
    """该一动不动的时候：站直（12° 以内）、没有姿态指令、归自己管、回合过了 1 秒。"""
    script = _script(env)
    upright = (cos_tilt(env) >= math.cos(math.radians(12))) & (trunk_height(env) >= 0.105)
    asked = script.command[:, 3:].abs().amax(dim=1) > 1e-3
    return upright & ~asked & (script.who == SELF) & (script.clock >= 1.0)


def still_trunk(env) -> torch.Tensor:
    rocking = torch.nan_to_num(env.scene["robot"].data.root_link_ang_vel_b[:, :2])
    return rocking.square().sum(dim=1) * standing_still(env)


def still_feet(env) -> torch.Tensor:
    return (env.scene["feet_ground_contact"].data.found <= 0).float().sum(dim=1) * standing_still(env)


def still_legs(env, asset_cfg: SceneEntityCfg) -> torch.Tensor:
    speed = env.scene["robot"].data.joint_vel[:, asset_cfg.joint_ids]
    return torch.nan_to_num(speed).square().sum(dim=1) * standing_still(env)


def still_action_rate(env) -> torch.Tensor:
    """腿的动作相邻两拍变了多少。"""
    change = env.action_manager.action[:, LEGS] - env.action_manager.prev_action[:, LEGS]
    return torch.nan_to_num(change).square().sum(dim=1) * standing_still(env)


STAND = {"target_height": STANDING_HEIGHT, "asset_cfg": TRUNK}
ON_TRUNK = {"asset_cfg": TRUNK}
HEAD = {"command_name": "head_pose"}

TERMS = {
    **COMMON_TERMS,
    "standing": (on_flat(duck.standing_composite_score), {
        "height_std": 0.04,
        "upright_std": 0.4,
        "pose_std": 0.4,
        "joint_indices": LEGS,
        **STAND,
    }),
    "pose": (on_flat(duck.pose_target_match), {"std": 0.5, "joint_indices": LEGS}),
    "pose_l1": (on_flat(duck.pose_l1_penalty), {"joint_indices": LEGS}),
    "upright": (on_flat(duck.body_upright_linear), ON_TRUNK),
    "upright_sharp": (on_flat(duck.upright_gaussian_at_height), {
        "std": 0.3,
        "height_low": 0.06,
        "height_high": STANDING_HEIGHT,
        **ON_TRUNK,
    }),
    "support": (Support, {}),
    "height": (duck.height_target_gaussian, {"std": 0.04, **STAND}),
    "height_sharp": (duck.height_target_gaussian, {"std": 0.015, **STAND}),
    "height_l1": (duck.height_l1_penalty, STAND),
    "rise": (duck.com_upward_velocity, {"max_height": 0.125, **ON_TRUNK}),
    "gentle_rise": (duck.trunk_vertical_accel_penalty, ON_TRUNK),
    "head_pose_tracking": (duck.head_pose_tracking, {"std": 0.5, "fine_std": 0.15, "fine_weight": 0.5, **HEAD}),
    "head_pose_bias": (duck.head_pose_bias_penalty, {"tau_s": 1.0, "gate_height_low": 0.09, **HEAD}),
    "body_pose_tracking": (body_pose, {"height_std": 0.01, "angle_std": math.radians(5)}),
    "arrival_damping": (duck.body_ang_vel_at_height, {
        "height_low": 0.09,
        "height_high": 0.11,
        "tilt_full_deg": 20.0,
        "tilt_zero_deg": 45.0,
        **ON_TRUNK,
    }),
    "torque_rate": (duck.joint_torque_rate_l2, {}),
    "still_trunk": (still_trunk, {}),
    "still_feet": (still_feet, {}),
    "still_legs": (still_legs, {"asset_cfg": SceneEntityCfg("robot", joint_names=LEG_NAMES)}),
    "still_action_rate": (still_action_rate, {}),
}


def on_its_feet(env) -> torch.Tensor:
    """评测：归它管的时候站着，躯干 9.5 厘米以上、倾斜 26° 以内（固件判站直的界线）。"""
    return (_script(env).who == SELF) & (trunk_height(env) >= 0.095) & (cos_tilt(env) >= 0.9)


# ── 汇总 ──────────────────────────────────────────────────────────────────────

TASK = Task(
    episode_s=max(start + last for _, start, last in CASES.values()),
    exam_s=20.0,                                   # 久站那一种有 2 分钟，评测看 20 秒
    lowpass=(0.7, 0.5),
    has_ball=True,
    rewards=scored(WEIGHTS, TERMS),
    achieved=on_its_feet,
    commands={
        "head_pose": duck.UniformPoseCommandCfg(
            resampling_time_range=(2.0, 5.0),
            ranges=HEAD_POSE_RANGES[0],
        ),
        "body_pose": duck.UniformPoseCommandCfg(
            resampling_time_range=(2.0, 5.0),
            ranges=((-0.005, 0.005),) * 3 + ((-0.05, 0.05),) * 3,
            zero_command_prob=0.15,
        ),
        "handover": HandoverCfg(script=EveryWayToStand),
    },
    events={
        **spawn(height=(0.01, 0.05)),
        "ground_state": EventTermCfg(              # 起身的开局：站、坐、趴、仰
            func=duck.set_random_ground_state,
            mode="reset",
            params={
                "standing_prob": 0.4,
                "sitting_prob": 0.4,
                "face_down_prob": 0.2,
                "face_up_prob": 0.0,
                "prone_z_min": 0.05,
                "prone_z_max": 0.09,
                "face_up_roll_max": math.pi / 2,
                "sitting_joint_overrides": {1: 0.0, 2: -0.4079, 3: 1.35, 4: 0.0, 10: 0.0, 11: 0.4079, 12: -1.35, 13: 0.0},
                "sitting_joint_noise_std": 0.12,
                "sitting_tilt_max": math.radians(10),
                "sitting_z_min": 0.05,
                "sitting_z_max": 0.09,
                "standing_z_min": 0.11,
                "standing_z_max": 0.12,
            },
        ),
        "stand_for_script": EventTermCfg(func=stand_for_script, mode="reset"),
        "draw_slope": EventTermCfg(func=draw_slope, mode="reset"),
        "raise_slope": EventTermCfg(func=raise_slope, mode="step"),
        "push": push(0.0),
    },
    curriculum={
        **ramped(WEIGHTS, RAMPS),
        "start_mix": event_by_round("ground_state", {
            0: {"standing_prob": 0.40, "sitting_prob": 0.40, "face_down_prob": 0.20, "face_up_prob": 0.00},
            600: {"standing_prob": 0.25, "sitting_prob": 0.30, "face_down_prob": 0.35, "face_up_prob": 0.10},
            1500: {"standing_prob": 0.20, "sitting_prob": 0.25, "face_down_prob": 0.30, "face_up_prob": 0.25},
            2500: {"standing_prob": 0.15, "sitting_prob": 0.20, "face_down_prob": 0.30, "face_up_prob": 0.35},
        }),
        "push": push_by_round({0: 0.0, 500: 0.08, 1000: 0.3}),
        "head_pose_range": command_by_round("head_pose", HEAD_POSE_RANGES),
        "body_pose_range": command_by_round("body_pose", {   # 前后、左右、高度（米），横滚、俯仰、偏航（弧度）
            0: ((-0.005, 0.005),) * 3 + ((-0.05, 0.05),) * 3,
            2500: ((-0.005, 0.005), (-0.005, 0.005), (-0.010, 0.005), (-0.14, 0.14), (-0.14, 0.14), (-0.05, 0.05)),
            3000: ((-0.005, 0.005), (-0.005, 0.005), (-0.018, 0.008), (-0.21, 0.21), (-0.21, 0.21), (-0.05, 0.05)),
            4000: ((-0.005, 0.005), (-0.005, 0.005), (-0.040, 0.030), (-0.26, 0.26), (-0.26, 0.26), (-0.05, 0.05)),
        }),
    },
    terminations={
        "script_over": TerminationTermCfg(func=script_over, time_out=True),
        "fell_after_taking_over": TerminationTermCfg(func=fell_after_taking_over),
    },
)

# 附加评测场景：全部仰面躺在光滑地面（瓷砖、木地板），验证 6 秒内能否起身站立
FACE_UP = copy.deepcopy(TASK)
FACE_UP.exam_s = 6.0
FACE_UP.ranges = {"shell_friction": (0.2, 0.10, 0.35)}
FACE_UP.commands["handover"].script = JustGetUp
del FACE_UP.curriculum["start_mix"]
FACE_UP.events["ground_state"].params |= {
    "standing_prob": 0.0,
    "sitting_prob": 0.0,
    "face_down_prob": 0.0,
    "face_up_prob": 1.0,
}
