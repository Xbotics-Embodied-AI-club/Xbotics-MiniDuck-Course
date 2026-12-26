"""传感器：策略看到的 34 个读数是怎么来的。

真值先晚一会儿（每一种的延迟不同），关节角再加上零位误差，按舵机寄存器的刻度取整，最后加噪声。
延迟与误差多大由 randomization.py 每个回合抽。
"""
from dataclasses import dataclass

import torch
from mjlab.managers.action_manager import ActionTerm, ActionTermCfg
from mjlab.utils.lab_api.math import quat_apply_inverse

from miniduck_sim.randomization import NOISE
from miniduck_sim.servo import HARDWARE, TICKS_PER_RAD, History

LONGEST_DELAY_STEPS = 8                            # 关节速度最多晚 40 ms，合 8 个物理步


@dataclass(kw_only=True)
class SensorsCfg(ActionTermCfg):
    """传感器挂在动作管理器上：只有它每个物理步都会被调到，延迟才能精确到 5 ms。它自己不占动作维度。"""

    entity_name: str = "robot"

    def build(self, env):
        return Sensors(self, env)


class Sensors(ActionTerm):
    """机上读到的 34 个数：角速度 3、重力方向 3、关节角 14、关节速度 14。"""

    action_dim = 0

    def __init__(self, cfg: SensorsCfg, env):
        super().__init__(cfg, env)
        model, self.robot = env.sim.mj_model, self._entity
        self.servo, = self.robot.actuators
        root = model.body_jntadr[model.body("robot/trunk_base").id]
        self.root_qpos, self.root_qvel = int(model.jnt_qposadr[root]), int(model.jnt_dofadr[root])
        self.home = self.robot.data.default_joint_pos[:, self.servo.target_ids].clone()
        self.history = {name: History(LONGEST_DELAY_STEPS, value) for name, value in self.truth().items()}
        self.delay_s = {name: torch.zeros(env.num_envs, device=env.device) for name in self.history}

    @property
    def raw_action(self) -> torch.Tensor:
        return self.home[:, :0]

    def process_actions(self, actions) -> None:
        pass

    def output_shaft(self, joints: torch.Tensor) -> torch.Tensor:
        """编码器在齿隙之后，读的是输出轴：舵机转的加上齿隙里晃的。"""
        servo = self.servo
        return joints[:, servo.target_ids] + joints[:, servo._backlash_joint_ids] * servo._backlash_mask

    def truth(self) -> dict[str, torch.Tensor]:
        """此刻的真值，直接由关节坐标算，不用上一步的运动学缓存。"""
        state = self.robot.data
        qpos, qvel = self._env.sim.data.qpos, self._env.sim.data.qvel
        attitude = qpos[:, self.root_qpos + 3:self.root_qpos + 7]
        return {
            "gyro": qvel[:, self.root_qvel + 3:self.root_qvel + 6],
            "gravity": quat_apply_inverse(attitude, state.gravity_vec_w),
            "joint_vel": self.output_shaft(state.joint_vel),
        }

    def record(self) -> None:
        for name, value in self.truth().items():
            self.history[name].record(value)

    def apply_actions(self) -> None:
        """每个物理步之前调一次。"""
        self.record()
        for history in self.history.values():
            history.tick()

    def reset(self, env_ids=None) -> None:
        for history in self.history.values():
            history.restart(slice(None) if env_ids is None else env_ids)

    def read(self) -> torch.Tensor:
        """策略这一拍看到的读数，[环境, 34]。"""
        self.record()
        step_s = self._env.physics_dt
        late = {name: history.ago(self.delay_s[name] / step_s) for name, history in self.history.items()}
        speed_lsb = HARDWARE["servo"]["speed_lsb_rad_s"]
        state, joints = self.robot.data, self.servo.target_ids
        angle = self.output_shaft(state.joint_pos) + state.encoder_bias[:, joints]
        reading = {
            "gyro": late["gyro"],
            "gravity": torch.nn.functional.normalize(late["gravity"], dim=1),
            "joint_pos": torch.round(angle * TICKS_PER_RAD) / TICKS_PER_RAD - self.home,
            "joint_vel": torch.round(late["joint_vel"] / speed_lsb) * speed_lsb,
        }
        noisy = [value + NOISE[name] * (2 * torch.rand_like(value) - 1) for name, value in reading.items()]
        return torch.nan_to_num(torch.cat(noisy, dim=1), nan=0.0, posinf=0.0, neginf=0.0)
