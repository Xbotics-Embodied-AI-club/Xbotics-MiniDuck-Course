"""从动作到关节力矩：板上低通 → 通信延迟 → 位置环与直流电机 → 摩擦。

`Board` 是机上固件每 20 ms 做一次的那一段，`HD1910` 是舵机自己每 5 ms 做一次的那一段。
舵机用 BAM（Rhoban）辨识出的 M6 模型，参数在 model/servo_hd1910_m6.json：位置误差给出占空比，
占空比乘电压、减去反电动势得到力矩，摩擦随负载变化。编码器在齿隙之后，读的是输出轴。

每台机器人的力气、摩擦、延迟不同，由 randomization.py 在每个回合开始时写进这两个类的张量里。
"""
import json
from dataclasses import dataclass, replace
from pathlib import Path

import torch
from mjlab.envs.mdp.actions.actions import JointPositionAction, JointPositionActionCfg
from mjlab_microduck.actuator.friction_dr_bam import BacklashEncoderBamActuator, FrictionDRBamActuatorCfg

MODEL = Path(__file__).resolve().parent / "model"
HARDWARE = json.loads((MODEL / "hardware.json").read_text(encoding="utf-8"))
TICKS_PER_RAD = HARDWARE["servo"]["ticks_per_rad"]     # 编码器与目标角的刻度：4096 格一圈
LONGEST_DELAY_STEPS = 8                                # 指令最多晚 8 个物理步（40 ms）
HEAD = ("neck_pitch", "head_pitch", "head_yaw", "head_roll")


class History:
    """最近若干个物理步的值，按「多少步以前」取；落在两步之间就线性插值。"""

    def __init__(self, steps: int, like: torch.Tensor):
        self.values = like.new_zeros((steps + 2, *like.shape))
        self.elapsed = torch.zeros(len(like), dtype=torch.long, device=like.device)   # 这个回合走了几步
        self.rows = torch.arange(len(like), device=like.device)
        self.now = 0

    def restart(self, env_ids) -> None:
        self.elapsed[env_ids] = 0

    def record(self, value: torch.Tensor) -> None:
        """记下当前时刻的值。"""
        self.values[self.now] = value

    def tick(self) -> None:
        """时间往前走一个物理步。"""
        self.now = (self.now + 1) % len(self.values)
        self.elapsed += 1

    def ago(self, steps: torch.Tensor) -> torch.Tensor:
        """每个环境各自 steps 步以前的值；比这个回合的开头还早，就取开头那个值。"""
        steps = torch.minimum(steps, self.elapsed)
        near = steps.long()
        far = torch.minimum(near + 1, self.elapsed)
        size = len(self.values)
        return torch.lerp(
            self.values[(self.now - near) % size, self.rows],
            self.values[(self.now - far) % size, self.rows],
            (steps - near).unsqueeze(1).to(self.values.dtype),
        )


@dataclass(kw_only=True)
class BoardCfg(JointPositionActionCfg):
    """板上低通的系数：1 是不滤，越小越平滑。站立、走路用 0.7 / 0.5，其余动作用 1 / 1。"""

    legs_alpha: float = 1.0
    head_alpha: float = 1.0

    def build(self, env):
        return Board(self, env)


class Board(JointPositionAction):
    """固件每 20 ms 做一次：动作加站姿 → 低通 → 夹到关节行程 → 取整到舵机刻度。"""

    def __init__(self, cfg: BoardCfg, env):
        super().__init__(cfg, env)
        model = env.sim.mj_model
        joints = [model.joint(f"robot/{name}").id for name in self.target_names]
        limits = torch.tensor(model.jnt_range[joints], device=self.device, dtype=torch.float32)
        self.lowest = torch.ceil(limits[:, 0] * TICKS_PER_RAD)
        self.highest = torch.floor(limits[:, 1] * TICKS_PER_RAD)
        alpha = [cfg.head_alpha if name in HEAD else cfg.legs_alpha for name in self.target_names]
        # 低通与缩放逐个环境存：换别的策略管时按它自己的
        self.alpha = torch.tensor(alpha, device=self.device).repeat(self.num_envs, 1)
        self._scale = torch.full_like(self.alpha, cfg.scale)
        self.filtered = torch.zeros_like(self.raw_action)      # 低通的历史，不夹行程
        self.excess = torch.zeros_like(self.raw_action)        # 历史越过关节行程多少
        self.started = torch.zeros(self.num_envs, 1, dtype=torch.bool, device=self.device)
        self.hold_probability = torch.zeros(self.num_envs, 1, device=self.device)
        self.servo, = self._entity.actuators

    def process_actions(self, actions):
        # 偶尔有一拍没赶上：这一拍沿用上一拍的动作与目标
        late = self.started & (torch.rand_like(self.hold_probability) < self.hold_probability)
        actions = torch.where(late, self.raw_action, actions)
        self._env.action_manager.action.copy_(actions)
        super().process_actions(actions)
        target = self._processed_actions
        smoothed = self.alpha * target + (1 - self.alpha) * self.filtered
        self.filtered = torch.where(self.started, torch.where(late, self.filtered, smoothed), target)
        self.started.fill_(True)
        ticks = torch.round(self.filtered * TICKS_PER_RAD).clamp(self.lowest, self.highest)
        self._processed_actions = ticks / TICKS_PER_RAD
        self.excess = self.filtered - self.filtered.clamp(self.lowest / TICKS_PER_RAD, self.highest / TICKS_PER_RAD)

    def apply_actions(self) -> None:
        """每个物理步之前调一次，舵机的时钟跟着走一格。"""
        self.servo.ticking = True
        super().apply_actions()

    def obey(self, alpha: torch.Tensor, scale: torch.Tensor) -> None:
        """换成这一拍管事的那份策略的低通与缩放，都是 [环境, 14]。"""
        self.alpha[:], self._scale[:] = alpha, scale

    def forget(self, env_ids) -> None:
        """清掉低通历史与上一拍动作：开新回合、固件换到要重新起步的策略时都这样做。"""
        self.started[env_ids] = False
        self._raw_actions[env_ids] = 0.0
        manager = self._env.action_manager
        for past in (manager.action, manager.prev_action, manager.prev_prev_action):
            past[env_ids] = 0.0

    def reset(self, env_ids=None):
        self.forget(slice(None) if env_ids is None else env_ids)


class HD1910(BacklashEncoderBamActuator):
    """HD-1910 舵机。每台机器人的力气、转速、摩擦、延迟都可以不同。"""

    def initialize(self, mj_model, model, data, device) -> None:
        super().initialize(mj_model, model, data, device)
        bam, joints = self._bam_model, torch.zeros_like(self._prev_motor_torque)
        self.kt, self.resistance = bam.kt.value, bam.R.value
        self.stall_torque = max(self.cfg.vin_range) * self.kt / self.resistance   # 最高电压下的堵转力矩
        bam.kt.value, bam.R.value = joints + self.kt, joints + self.resistance
        self.command_delay = joints[:, 0].clone()              # 指令晚几个物理步
        self.commands = History(LONGEST_DELAY_STEPS, joints)
        self.held = joints.clone()                             # 回合开始时舵机停着的角度
        bam.actuator.q_target_smooth = joints.clone()          # 舵机内部的目标限速，BAM 只在读辨识日志时才建
        self.fresh = torch.ones(len(joints), 1, dtype=torch.bool, device=device)
        self.ticking = False

    def set_motor(self, env_ids, torque: torch.Tensor, speed: torch.Tensor) -> None:
        """按倍数改堵转力矩与空载转速。

        堵转力矩 = 转矩常数 × 电压 / 电阻，空载转速 = 电压 / 转矩常数：改这两个参数，反电动势与摩擦自动跟着对。
        """
        self._bam_model.kt.value[env_ids] = self.kt / speed
        self._bam_model.R.value[env_ids] = self.resistance / (torque * speed)

    def edit_spec(self, spec, target_names) -> None:
        super().edit_spec(spec, target_names)
        for actuator in self._mjs_actuators:                   # 输入是力矩，不按关节行程限幅
            actuator.inheritrange = 0.0
            actuator.ctrllimited = False

    def reset(self, env_ids=None) -> None:
        super().reset(env_ids)
        rows = slice(None) if env_ids is None else env_ids
        self.fresh[rows] = True
        self.commands.restart(rows)
        # 求解器在舵机第一次计算之前就会读这两项，不能留着上一个回合的
        dofs = (rows, self._dof_ids) if isinstance(rows, slice) else (rows[:, None], self._dof_ids)
        self._mjwarp_model.dof_frictionloss[dofs] = 0.0
        self._mjwarp_model.dof_damping[dofs] = self._bam_model.friction_viscous.value

    def compute(self, cmd) -> torch.Tensor:
        if not self.ticking:       # 有机器人重置时仿真器会多调一次，时间并没有往前走，延迟就不能动
            return self._prev_motor_torque
        self.ticking = False
        controller = self._bam_model.actuator
        self.held = torch.where(self.fresh, cmd.pos, self.held)
        controller.q_target_smooth = torch.where(self.fresh, cmd.pos, controller.q_target_smooth)
        self.fresh.zero_()

        self.commands.record(cmd.position_target)
        arrived = (self.command_delay <= self.commands.elapsed).unsqueeze(1)    # 这个回合的指令到了没有
        target = torch.where(arrived, self.commands.ago(self.command_delay), self.held)
        self.commands.tick()
        return super().compute(replace(cmd, position_target=target))


@dataclass(kw_only=True)
class HD1910Cfg(FrictionDRBamActuatorCfg):
    """`HD1910` 的配置：参数文件、固件刚度与供电都取自 model/hardware.json。"""

    target_names_expr: tuple[str, ...] = (r"^(?!passive_).*",)
    json_path: str = str(MODEL / HARDWARE["servo"]["params"])
    kp_fw: float = HARDWARE["servo"]["kp"]                 # 与固件写进舵机的位置环 P 是同一个数
    vin_range: tuple[float, float] = (HARDWARE["supply"]["nominal_v"], HARDWARE["supply"]["highest_v"])
    vin_drop_gain_range: tuple[float, float] = (HARDWARE["supply"]["sag_v_per_nm"],) * 2
    vin_min: float = HARDWARE["supply"]["loaded_floor_v"]  # 出力再大，电压也只跌到这里

    def build(self, entity, target_ids, target_names) -> HD1910:
        return HD1910(self, entity, target_ids, target_names)
