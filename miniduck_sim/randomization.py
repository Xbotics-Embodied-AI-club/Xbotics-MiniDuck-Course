"""随机化：每个回合更换一台参数略有不同的机器人与一块不同的地面，所有动作共用。

范围全在 `RANGES` 与 `NOISE` 两张表里，按现场实测的 HD-1910 机器人定（2026-12-13）。
`RANGES` 在每个回合开始时采样一次，各项相互独立，均为均匀分布；训练初期只在标称值附近采样，
逐步放宽到全部范围（`width` 从 0.25 到 1，见 training/callbacks.py）。`NOISE` 是每次读取传感器时重新采样的噪声。
"""
import torch
from mjlab.managers.event_manager import RecomputeLevel, requires_model_fields

from miniduck_sim.ground import SOLES, solid_parts

# 名字: (标称值, 最小, 最大)
RANGES = {
    # 机身与接触
    "trunk_mass_scale": (1.0, 0.95, 1.05),         # 躯干质量的倍数
    "trunk_com_m": (0.0, -0.015, 0.015),           # 躯干重心偏移，三个方向独立采样
    "head_com_m": (0.0, -0.010, 0.010),            # 头颈各零件的重心偏移，同上
    "armature_scale": (1.0, 0.90, 1.10),           # 转子惯量的倍数，各关节独立采样
    "sole_friction": (1.0, 0.35, 1.30),            # 脚底与地面的摩擦系数
    "shell_friction": (0.5, 0.05, 1.30),           # 外壳的摩擦系数，瓷砖地面上较小
    # 舵机
    "torque_scale": (1.0, 0.90, 1.35),             # 最大力矩的倍数，各关节独立采样
    "speed_scale": (1.0, 0.75, 1.30),              # 最高转速的倍数，同上
    "friction_scale": (1.0, 0.90, 1.10),           # 舵机摩擦的倍数
    "backlash_deg": (0.0, 0.0, 1.0),               # 齿隙（单边），各关节独立采样
    "extra_stop_deg": (0.0, 0.0, 15.0),            # 机械限位超出图纸的角度，各关节两端独立采样
    # 通信
    "command_delay_ms": (20.0, 0.0, 40.0),         # 从动作计算完成到舵机接收，取整到 5 ms 的物理子步
    "hold_probability": (0.0, 0.0, 0.08),          # 本步指令未按时送达、沿用上一步目标的概率
    # 供电
    "supply_v": (6.0, 5.8, 6.1),                   # 空载电压
    "sag_v_per_nm": (0.10, 0.08, 0.12),            # 每输出 1 N·m 力矩的电压降；最低 5.4 V
    # 传感器
    "joint_zero_deg": (0.0, -5.0, 5.0),            # 关节零位误差，各关节独立采样
    "gyro_delay_ms": (10.0, 0.0, 20.0),            # 角速度读数的延迟
    "gravity_delay_ms": (10.0, 0.0, 20.0),         # 重力方向读数的延迟
    "joint_vel_delay_ms": (20.0, 0.0, 40.0),       # 关节速度读数的延迟
}
# 每次读数叠加的噪声，在正负该值之间均匀采样
NOISE = {
    "gyro": 0.03,                                  # 角速度，弧度/秒
    "gravity": 0.01,                               # 重力方向
    "joint_pos": 0.001,                            # 关节角，弧度
    "joint_vel": 0.25,                             # 关节速度，弧度/秒
}
HEAD_BODIES = ("neck", "neck_pitch", "yaw_roll_motion", "jaw_soft")


class Randomization:
    """采样 `RANGES` 并写入仿真。每次都以标称值为基准，不会累积。"""

    def __init__(self, env, ranges: dict[str, tuple]):
        self.env, self.width = env, 1.0
        self.ranges = RANGES | ranges                             # 附加评测场景中部分项改用其他范围
        # 每台机器人本回合的参数，[环境, 维数]。不提供给策略，只提供给 SuperMimic 的世界模型
        self.drawn: dict[str, torch.Tensor] = {}
        self.robot = env.scene["robot"]
        self.servo, = self.robot.actuators
        self.board = env.action_manager.get_term("joint_pos")
        self.sensors = env.action_manager.get_term("sensors")

        model, names = env.sim.mj_model, self.servo.target_names
        self.joints = [model.joint(f"robot/{name}").id for name in names]
        self.dofs = [int(model.jnt_dofadr[joint]) for joint in self.joints]
        self.backlash = [model.joint(f"robot/passive_{name}_backlash").id for name in names]
        self.trunk = model.body("robot/trunk_base").id
        self.heads = [model.body(f"robot/{name}").id for name in HEAD_BODIES]
        self.soles = [model.geom(f"robot/{name}").id for name in SOLES]
        self.shells = [geom for geom in solid_parts(model) if geom not in self.soles]
        self.nominal = {
            field: torch.as_tensor(getattr(model, field), dtype=torch.float32, device=env.device).clone()
            for field in ("body_mass", "body_inertia", "body_ipos", "dof_armature", "jnt_range")
        }

    def draw(self, name: str, rows: torch.Tensor, count: int = 1) -> torch.Tensor:
        """为这些环境各采样 count 个数，记入 `drawn`。"""
        middle, low, high = self.ranges[name]
        low, high = middle + self.width * (low - middle), middle + self.width * (high - middle)
        value = low + (high - low) * torch.rand(len(rows), count, device=self.env.device)
        self.drawn.setdefault(name, value.new_zeros(self.env.num_envs, count))[rows] = value
        return value

    def reset(self, rows: torch.Tensor) -> None:
        """这些环境开始新回合：全部重新采样。"""
        model, servo, nominal = self.env.sim.model, self.servo, self.nominal
        each, joints = rows[:, None], len(self.joints)

        # 机身与接触
        mass = self.draw("trunk_mass_scale", rows)
        model.body_mass[rows, self.trunk] = nominal["body_mass"][self.trunk] * mass[:, 0]
        model.body_inertia[rows, self.trunk] = nominal["body_inertia"][self.trunk] * mass
        model.body_ipos[rows, self.trunk] = nominal["body_ipos"][self.trunk] + self.draw("trunk_com_m", rows, 3)
        shift = self.draw("head_com_m", rows, 3 * len(self.heads)).unflatten(1, (-1, 3))
        model.body_ipos[each, self.heads] = nominal["body_ipos"][self.heads] + shift
        scale = self.draw("armature_scale", rows, joints)
        model.dof_armature[each, self.dofs] = nominal["dof_armature"][self.dofs] * scale
        model.geom_friction[each, self.soles, 0] = self.draw("sole_friction", rows)
        model.geom_friction[each, self.shells, 0] = self.draw("shell_friction", rows)

        # 舵机：输出上限随该舵机的力矩倍数缩放
        torque = self.draw("torque_scale", rows, joints)
        servo.set_motor(rows, torque, self.draw("speed_scale", rows, joints))
        limit = servo.stall_torque * torque
        model.actuator_forcerange[each, servo.global_ctrl_ids] = torch.stack((-limit, limit), dim=-1)
        servo.friction_scale[rows] = self.draw("friction_scale", rows)
        half = torch.deg2rad(self.draw("backlash_deg", rows, joints))
        model.jnt_range[each, self.backlash] = torch.stack((-half, half), dim=-1)
        wider = torch.deg2rad(self.draw("extra_stop_deg", rows, 2 * joints)).unflatten(1, (-1, 2))
        model.jnt_range[each, self.joints] = nominal["jnt_range"][self.joints] + wider * wider.new_tensor((-1.0, 1.0))

        # 通信与供电
        delay = self.draw("command_delay_ms", rows)[:, 0] / 1000
        servo.command_delay[rows] = (delay / self.env.physics_dt).round()
        self.board.hold_probability[rows] = self.draw("hold_probability", rows)
        servo.vin_tensor[rows] = self.draw("supply_v", rows)
        servo.vin_drop_gain[rows] = self.draw("sag_v_per_nm", rows)

        # 传感器
        zero = torch.deg2rad(self.draw("joint_zero_deg", rows, joints))
        self.robot.data.encoder_bias[each, servo.target_ids] = zero
        for name, delay_s in self.sensors.delay_s.items():
            delay_s[rows] = self.draw(f"{name}_delay_ms", rows)[:, 0] / 1000


@requires_model_fields(
    "body_mass", "body_inertia", "body_ipos", "dof_armature", "geom_friction",
    "jnt_range", "actuator_forcerange", "dof_frictionloss", "dof_damping",
    recompute=RecomputeLevel.set_const,                          # 质量改变后，仿真器需重新计算相关的派生量
)
def randomize(env, env_ids) -> None:
    """重置事件：为这些环境更换机器人参数与地面。"""
    env.randomization.reset(env_ids)
