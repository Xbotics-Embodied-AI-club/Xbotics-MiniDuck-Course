"""跟踪参考动作：SuperMimic 用这个环境采数据，一份策略跟所有动作。

每个回合从参考动作里随便哪一帧开始，机器人摆成那一帧的样子再加一点偏差；有一部分摆成别的动作的站姿，
编舞里两段动作一接上就是这样。经常跟丢的地方多抽。偏离参考太多回合就结束，参考动得越快放得越宽，翻滚前后不看倾角。
没有推搡：世界模型靠机器人自己的状态预测下一步，突然来的外力预测不了。
"""
import functools
import os
from dataclasses import dataclass
from pathlib import Path

import torch
from mjlab.managers import CommandTerm, CommandTermCfg, RewardTermCfg, TerminationTermCfg

from miniduck_sim.ground import lift_clear
from miniduck_sim.motions import (
    BIN,
    Kinematics,
    MotionLibrary,
    axis_angle,
    heading_only,
    quat_conj,
    quat_mul,
    read_dance,
    read_library,
    rotate,
    tilt_error,
    tracking_reward,
)
from miniduck_sim.servo import MODEL
from miniduck_sim.tasks import Task

LIBRARY = Path(os.environ.get("MINIDUCK_MOTIONS", MODEL / "motions"))   # 参考动作库，26 MB，不随代码走
HEIGHT_M, TILT_RAD = 0.07, 1.05                     # 高度差 7 厘米、倾角差 60° 就算跟丢
# 开局偏差：位置（米）、倾斜与朝向（弧度）、关节角、速度、角速度
START_NOISE = {"xy": 0.01, "z": 0.002, "tilt": 0.05, "yaw": 0.1, "joint": 0.05, "lin": 0.1, "ang": 0.2}
OTHER_POSTURE, OTHER_POSTURE_BEFORE_ROLL = 0.15, 0.6    # 摆成别的动作站姿的比例；翻滚前多练，脚站得正才翻得直


class MotionClock(CommandTerm):
    """每个环境跟到参考的第几帧；重置时抽开局帧、摆好机器人。"""

    def __init__(self, cfg, env):
        super().__init__(cfg, env)
        self.robot = env.scene["robot"]
        names = list(self.robot.joint_names)
        self.joints = torch.tensor([i for i, name in enumerate(names) if not name.startswith("passive_")], device=self.device)
        self.library = MotionLibrary(cfg.clips(), self.robot.data.default_joint_pos[0, self.joints])
        self.kinematics = Kinematics(env.sim.mj_model, [names[i] for i in self.joints]).to(self.device)
        self.library.attach(self.kinematics)
        self.frame = torch.zeros(self.num_envs, dtype=torch.long, device=self.device)
        self.finished = torch.zeros(self.num_envs, dtype=torch.bool, device=self.device)
        self.failure = torch.zeros_like(self.library.bin_weight)       # 每一格的失败率
        self.start_frame, self.noise = None, 1.0
        if cfg.exam:                                                   # 评测：各从一段开头跟踪，依次轮取，不加偏差
            clip = torch.arange(self.num_envs, device=self.device) % len(self.library.starts)
            self.start_frame, self.noise = self.library.starts[clip], 0.0
        self.limits = self.robot.data.soft_joint_pos_limits[0, self.joints]

    @property
    def command(self) -> torch.Tensor:
        return self.library.reference(self.frame)

    def state(self) -> torch.Tensor:
        """整机状态 41 个数：躯干位置 3、朝向 4、关节角 14、躯干速度 3、角速度 3、关节速度 14；关节取输出轴。"""
        state, sensors = self.robot.data, self._env.action_manager.get_term("sensors")
        return torch.cat((
            state.root_link_pos_w - self._env.scene.env_origins,
            state.root_link_quat_w,
            sensors.output_shaft(state.joint_pos),
            state.root_link_lin_vel_w,
            state.root_link_ang_vel_w,
            sensors.output_shaft(state.joint_vel),
        ), dim=1)

    def truth(self) -> dict[str, torch.Tensor]:
        """给世界模型的真值：整机状态、这一回合抽到的机器人参数、参考帧号。策略看不到它们。"""
        robot = torch.cat(list(self._env.randomization.drawn.values()), dim=1)
        return {"state": self.state(), "context": robot, "frame": self.frame.clone()}

    @functools.cached_property
    def columns(self) -> dict[str, slice]:
        """context 里每一项机器人参数占第几列到第几列。"""
        found, start = {}, 0
        for name, value in self._env.randomization.drawn.items():
            found[name] = slice(start, start + value.shape[1])
            start += value.shape[1]
        return found

    def _count_failures(self, env_ids) -> None:
        lost = self._env.termination_manager.terminated[env_ids].float()
        bins = self.frame[env_ids] // BIN
        failed = torch.zeros_like(self.failure).index_add_(0, bins, lost)
        seen = torch.zeros_like(self.failure).index_add_(0, bins, torch.ones_like(lost))
        self.failure = torch.where(seen > 0, torch.lerp(self.failure, failed / seen.clamp(min=1), 0.02), self.failure)

    def _resample_command(self, env_ids) -> None:
        self._count_failures(env_ids)
        library, n = self.library, len(env_ids)
        if self.start_frame is None:
            often = 1.0 + 4.0 * self.failure / self.failure.mean().clamp(min=1e-3)
            frame = library.draw(n, library.bin_weight * often)
            share = torch.where(library.run_up[frame], OTHER_POSTURE_BEFORE_ROLL, OTHER_POSTURE)
            swap = (torch.rand(n, device=self.device) < share) & library.on_feet[frame]
            stances = library.on_feet.nonzero().flatten()
            other = stances[torch.randint(len(stances), (n,), device=self.device)]
            posture = torch.where(swap, other, frame)
        else:
            frame = posture = self.start_frame[env_ids]
        self.frame[env_ids], self.finished[env_ids] = frame, False
        self._pose(env_ids, frame, posture)

    def _pose(self, env_ids, frame: torch.Tensor, posture: torch.Tensor) -> None:
        """摆成 posture 那一帧的姿势，朝向与位置对齐 frame 那一帧。"""
        library, n = self.library, len(env_ids)

        def jitter(name: str, size: int) -> torch.Tensor:
            return self.noise * START_NOISE[name] * (2 * torch.rand(n, size, device=self.device) - 1)

        turn = heading_only(quat_mul(library.root_quat[frame], quat_conj(library.root_quat[posture])))
        pos = torch.cat((library.root_pos[frame, :2], library.root_pos[posture, 2:]), dim=1)
        pos = pos + torch.cat((jitter("xy", 2), jitter("z", 1)), dim=1) + self._env.scene.env_origins[env_ids]
        quat = quat_mul(turn, library.root_quat[posture])
        for axis, angle in zip(torch.eye(3, device=self.device), torch.cat((jitter("tilt", 2), jitter("yaw", 1)), dim=1).T, strict=True):
            quat = quat_mul(axis_angle(axis.expand(n, 3), angle), quat)
        lin = rotate(turn, library.root_lin_vel[posture]) + jitter("lin", 3)
        ang = rotate(turn, library.root_ang_vel[posture]) + jitter("ang", 3)
        joint_pos = torch.zeros_like(self.robot.data.default_joint_pos[env_ids])
        joint_vel = torch.zeros_like(joint_pos)
        joint_pos[:, self.joints] = library.joint_pos[posture] + jitter("joint", len(self.joints))
        joint_vel[:, self.joints] = library.joint_vel[posture]
        limits = self.robot.data.soft_joint_pos_limits[env_ids]
        joint_pos = joint_pos.clamp(limits[..., 0], limits[..., 1])
        self.robot.write_joint_state_to_sim(joint_pos, joint_vel, env_ids=env_ids)
        self.robot.write_root_state_to_sim(torch.cat((pos, quat, lin, ang), dim=1), env_ids=env_ids)
        lift_clear(self._env, env_ids)

    def _update_command(self) -> None:
        going = self._env.episode_length_buf > 0                       # 刚重置的停在开局帧
        last = self.library.last[self.frame]
        following = self.frame + going
        self.finished = following >= last
        self.frame = torch.minimum(following, last)

    def _update_metrics(self) -> None:
        pass


@dataclass(kw_only=True)
class MotionClockCfg(CommandTermCfg):
    exam: bool = False                              # 评测使用未参与训练的留出动作
    dance: Path | None = None                       # 自己编的一段舞
    resampling_time_range: tuple[float, float] = (1e9, 1e9)

    def clips(self) -> list:
        """训练时若指定自编舞蹈，一半采样该舞蹈、一半采样动作库；评测时若指定自编舞蹈则全部评测该舞蹈。"""
        if self.dance and self.exam:
            return read_dance(self.dance)
        library = read_library(LIBRARY, split="heldout" if self.exam else "train")
        if not self.dance:
            return library
        return library + read_dance(self.dance, weight=sum(clip.weight for clip in library) / 2)

    def build(self, env) -> MotionClock:
        return MotionClock(self, env)


def _clock(env) -> MotionClock:
    return env.command_manager.get_term("motion")


def finished(env) -> torch.Tensor:
    return _clock(env).finished


def lost_track(env) -> torch.Tensor:
    """高度或倾角偏离参考太多。"""
    clock, state = _clock(env), env.scene["robot"].data
    library, frame = clock.library, clock.frame
    height, tilt = library.tolerance(frame, HEIGHT_M, TILT_RAD)
    low = (library.root_pos[frame, 2] - state.root_link_pos_w[:, 2]).abs() > height
    return low | (tilt_error(state.root_link_quat_w, library.root_quat[frame]) > tilt)


def tracking(env) -> torch.Tensor:
    """跟得像不像，一秒能拿多少分。世界模型里练策略用的是同一个算式。"""
    clock, actions = _clock(env), env.action_manager
    pos, quat, joints, lin, ang, speed = clock.state().split((3, 4, 14, 3, 3, 14), dim=1)
    library, frame, kinematics = clock.library, clock.frame, clock.kinematics
    return tracking_reward(
        bodies=kinematics(pos, quat, joints, lin, ang, speed),
        target=tuple(part[frame] for part in library.bodies),
        root_quat=quat,
        feet=kinematics.feet,
        joints=(joints, speed),
        wanted=library.joint_pos[frame],
        still=library.still[frame],
        limits=clock.limits,
        action=actions.action,
        previous=actions.prev_action,
    )


TASK = Task(
    episode_s=35.0,
    lowpass=(1.0, 1.0),
    commands={"motion": MotionClockCfg()},
    events={},
    rewards={"tracking": RewardTermCfg(func=tracking, weight=1.0)},
    curriculum={},
    terminations={
        "finished": TerminationTermCfg(func=finished, time_out=True),
        "lost_track": TerminationTermCfg(func=lost_track),
    },
)
