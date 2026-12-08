"""统一硬件与场地随机化域：板端目标通路、齿隙与电机个体差异、机身地面接触、重置防穿地。

与固件 0.11.0 出厂策略共用同一套域参数（声明在 `sim_model/hardware/<版本>.json` 的 `training_domain`）：
- `BoardPosition`：按控制拍（20 ms）施加固件目标低通、命令丢包保持与模型关节行程限幅；
- `ClearFloorAtReset`：重置末尾把穿进地面的姿态竖直抬出平面，不改朝向与速度；
- `configure` / `sampled_domain`：注入机身-地面接触对、足底/机身摩擦、齿隙、电机力矩与转速缩放、
  指令/速度/IMU 延迟与质心课程，并在重置后实采核对编译状态。
"""
from __future__ import annotations

import math
from dataclasses import dataclass, fields
from itertools import product

import mujoco
import mujoco_warp as mjwarp
import numpy as np
import torch
import warp as wp
from mjlab.envs.mdp.actions.actions import JointPositionAction, JointPositionActionCfg
from mjlab.managers import EventTermCfg
from mjlab.managers.event_manager import requires_model_fields
from mjlab.managers.manager_base import ManagerTermBase
from mjlab_microduck.tasks import mdp as duck_mdp
from scipy.spatial import ConvexHull

SOLE_NAMES = ("robot/left_foot_collision", "robot/right_foot_collision")
PAIR_PREFIX = "shell_floor_"
CONTACT_SENSOR_MATCHES = 1024
CONSTRAINT_ROWS = 3072
CONTACTS_PER_WORLD = 64


@dataclass(kw_only=True)
class BoardPositionCfg(JointPositionActionCfg):
    """板端绝对目标通路配置：使用声明的低通系数和模型关节行程限幅。"""

    legs_alpha: float
    head_alpha: float

    @classmethod
    def from_upstream(cls, cfg, coefficients: dict[str, float]) -> BoardPositionCfg:
        """保留上游原始动作语义、关节顺序、缩放系数与默认站姿偏移。"""
        if type(cfg) is not JointPositionActionCfg or cfg.clip is not None or not cfg.use_default_offset:
            raise ValueError(f"Unsupported action path for board-target training: {cfg}")
        return cls(**{f.name: getattr(cfg, f.name) for f in fields(cfg) if f.init}, **coefficients)

    def build(self, env) -> BoardPosition:
        return BoardPosition(self, env)


class BoardPosition(JointPositionAction):
    """每控制拍（非每物理子步）做一次低通与行程限幅，并模拟随机丢包保持。"""

    def __init__(self, cfg: BoardPositionCfg, env):
        super().__init__(cfg, env)
        model = env.sim.mj_model
        joints = [model.joint(f"{cfg.entity_name}/{name}").id for name in self.target_names]
        if not model.jnt_limited[joints].all():
            raise ValueError("Every board-controlled joint needs a model travel range")
        self.lo, self.hi = torch.tensor(model.jnt_range[joints], device=self.device, dtype=torch.float32).T
        self.alpha = self.raw_action.new_tensor([
            cfg.head_alpha if n in ("neck_pitch", "head_pitch", "head_yaw", "head_roll") else cfg.legs_alpha
            for n in self.target_names
        ])
        self.previous = torch.zeros_like(self.raw_action)
        self.valid = torch.zeros((self.num_envs, 1), dtype=torch.bool, device=self.device)
        self.hold_probability = self.raw_action.new_zeros((self.num_envs, 1))

    def process_actions(self, actions):
        hold = self.valid & (torch.rand_like(self.hold_probability) < self.hold_probability)
        accepted = torch.where(hold, self.raw_action, actions)
        self._env.action_manager.action.copy_(accepted)
        super().process_actions(accepted)
        q = self._processed_actions
        self.previous = torch.where(self.valid, self.alpha * q + (1 - self.alpha) * self.previous, q)
        self.valid.fill_(True)
        self._processed_actions = self.previous.clamp(self.lo, self.hi)

    def reset(self, env_ids=None):
        super().reset(env_ids)
        self.valid[env_ids] = False


def _support_vertices(model: mujoco.MjModel, floor: int, root: int) -> dict[int, np.ndarray]:
    """提取机器人所有与地面碰撞几何体的凸包顶点（刚体局部坐标系）。"""
    explicit = {
        int(b if a == floor else a)
        for a, b in zip(model.pair_geom1, model.pair_geom2, strict=True)
        if floor in (a, b)
    }
    groups: dict[int, list[np.ndarray]] = {}
    for i, body in enumerate(model.geom_bodyid):
        if model.body_rootid[body] != root:
            continue
        if (
            i not in explicit
            and not (
                model.geom_contype[i] & model.geom_conaffinity[floor]
                or model.geom_conaffinity[i] & model.geom_contype[floor]
            )
        ):
            continue
        kind = model.geom_type[i]
        if kind == mujoco.mjtGeom.mjGEOM_MESH:
            mesh = model.geom_dataid[i]
            start = model.mesh_vertadr[mesh]
            points = model.mesh_vert[start : start + model.mesh_vertnum[mesh]]
        elif kind == mujoco.mjtGeom.mjGEOM_BOX:
            points = np.asarray(list(product((-1, 1), repeat=3))) * model.geom_size[i]
        else:
            raise ValueError(f"Unsupported robot-floor geometry: {model.geom(i).name} (type {kind})")
        rotation = np.empty(9)
        mujoco.mju_quat2Mat(rotation, model.geom_quat[i])
        groups.setdefault(int(body), []).append(points @ rotation.reshape(3, 3).T + model.geom_pos[i])
    result: dict[int, np.ndarray] = {}
    for body, parts in groups.items():
        points = np.concatenate(parts)
        result[body] = points[ConvexHull(points).vertices]
    return result


class ClearFloorAtReset(ManagerTermBase):
    """重置末尾事件：把穿进地面的随机姿态抬出平面，避免第一步物理积分产生异常弹飞。"""

    def __init__(self, cfg, env):
        del cfg
        super().__init__(env)
        model = env.sim.mj_model
        floor = model.geom("terrain").id
        root = model.body("robot/trunk_base").id
        initial = env.sim.mj_data
        if (
            model.geom_type[floor] != mujoco.mjtGeom.mjGEOM_PLANE
            or model.body_weldid[model.geom_bodyid[floor]] != 0
            or not np.allclose(initial.geom_xmat[floor].reshape(3, 3)[:, 2], (0, 0, 1))
        ):
            raise ValueError("The factory reset projection requires the fixed horizontal training plane")
        self.plane_z = float(initial.geom_xpos[floor, 2])
        self.root_z = int(model.jnt_qposadr[model.body_jntadr[root]]) + 2
        self.hulls = {
            b: torch.as_tensor(np.ascontiguousarray(v.T), device=env.device, dtype=torch.float32)
            for b, v in _support_vertices(model, floor, root).items()
        }
        if not self.hulls:
            raise ValueError("The assembled robot has no floor colliders")

    def __call__(self, env, env_ids):
        ids = slice(None) if env_ids is None else env_ids
        sim = env.sim
        with wp.ScopedDevice(sim.wp_data.qpos.device):
            mjwarp.kinematics(sim.wp_model, sim.wp_data)
        data = sim.data
        lowest = torch.full_like(data.qpos[ids, self.root_z], self.plane_z)
        for body, points in self.hulls.items():
            height = data.xpos[ids, body, 2] + (data.xmat[ids, body, 2, :] @ points).amin(dim=1)
            lowest = torch.minimum(lowest, height)
        data.qpos[ids, self.root_z] += self.plane_z - lowest


def add_floor_pairs(spec: mujoco.MjSpec, *, plane: str = "terrain", prefix: str = "robot/") -> None:
    """为除鞋底外的全部机身碰撞几何体创建显式地面接触对，使机身对地摩擦可独立随机化。"""
    floor = spec.geom(plane)
    if floor is None or floor.type != mujoco.mjtGeom.mjGEOM_PLANE:
        raise ValueError("The field domain requires the declared plane terrain")
    count = 0
    soles = {f"{prefix}{n.split('/')[-1]}" for n in SOLE_NAMES}
    for i, geom in enumerate(spec.geoms):
        if (
            geom.parent is None
            or geom.parent.name in ("world", "ball")
            or geom.name == plane
            or not geom.parent.name.startswith(prefix)
            or geom.name in soles
        ):
            continue
        if not (geom.contype & floor.conaffinity or floor.contype & geom.conaffinity):
            continue
        if not np.allclose(geom.solref, floor.solref) or not np.allclose(geom.solimp, floor.solimp):
            raise ValueError(f"Different floor/part solver parameters for {geom.name or geom.parent.name}")
        if not geom.name:
            geom.name = f"{prefix}shell_{i}_collision"
        native = np.maximum(geom.friction, floor.friction)
        spec.add_pair(
            name=f"{PAIR_PREFIX}{i}",
            geomname1=floor.name,
            geomname2=geom.name,
            condim=max(geom.condim, floor.condim),
            solref=geom.solref,
            solimp=geom.solimp,
            margin=max(floor.margin, geom.margin),
            gap=max(floor.gap, geom.gap),
            friction=[native[0], native[0], native[1], native[2], native[2]],
        )
        count += 1
    if count == 0:
        raise ValueError("No shell-floor contacts in assembled training scene")


def pair_ids(model: mujoco.MjModel) -> list[int]:
    """已编译模型中机身-地面显式接触对的索引。"""
    return [i for i in range(model.npair) if (model.pair(i).name or "").startswith(PAIR_PREFIX)]


@requires_model_fields("pair_friction")
def sample_floor(env, env_ids, limits: tuple[float, float]) -> None:
    """每个环境重置时抽取一组各向同性的机身-地面滑动摩擦系数，不动机身自碰撞。"""
    worlds = (
        torch.arange(env.num_envs, device=env.device, dtype=torch.long)
        if env_ids is None
        else torch.as_tensor(env_ids, device=env.device, dtype=torch.long)
    )
    if len(worlds) == 0:
        return
    pairs = pair_ids(env.sim.mj_model)
    if not pairs:
        raise ValueError("Compiled model has no shell-floor pairs")
    mu = torch.empty((len(worlds), 1, 1), device=env.device).uniform_(*limits)
    env.sim.model.pair_friction[worlds[:, None], pairs, :2] = mu


def _mechanics_index(env, *, require_shell: bool = True):
    model = env.sim.mj_model
    (actuator,) = env.scene["robot"].actuators
    active = [model.joint(f"robot/{n}").id for n in actuator.target_names]
    play = [model.joint(f"robot/passive_{n}_backlash").id for n in actuator.target_names]
    nominal = torch.as_tensor(model.jnt_range[active], device=env.device, dtype=torch.float32)
    shell = pair_ids(model)
    soles = [model.geom(f"robot/{side}_foot_collision").id for side in ("left", "right")]
    if len(play) != 14 or (require_shell and not shell):
        raise ValueError("The uncertainty plant needs fourteen gear-play hinges and shell contact pairs")
    motors = [next(i for i in range(model.nu) if model.actuator_trnid[i, 0] == j) for j in active]
    return active, play, nominal, shell, soles, motors


def _reset_mechanics(env, env_ids, domain: dict, *, require_shell: bool) -> None:
    """每个环境重置时独立重抽电机力矩/转速、齿隙、限位余量、丢包率与接触参数。"""
    if not hasattr(env, "_field_indices"):
        env._field_indices = _mechanics_index(env, require_shell=require_shell)
    active, passive, nominal, shell, soles, motors = env._field_indices
    ids = torch.arange(env.num_envs, device=env.device) if env_ids is None else env_ids
    n = len(ids)
    if not n:
        return
    model = env.sim.model
    (act,) = env.scene["robot"].actuators
    term = env.action_manager.get_term("joint_pos")
    width = min(1.0, 0.25 + 0.75 * env.common_step_counter / domain["full_width_step"])

    def draw(bounds, center: float, columns: int = 1):
        lo, hi = bounds
        a, b = center + width * (lo - center), center + width * (hi - center)
        return torch.empty(n, columns, device=env.device).uniform_(a, b)

    def column(name: str, center: float):
        return draw(domain[name], center)

    strength = draw(domain["stall_torque_factor"], 1.0, len(active))
    speed = draw(domain["free_speed_factor"], 1.0, len(active))
    act.set_motor_scales(ids, strength, speed)
    ceiling = max(act.cfg.vin_range) * (act.nominal_kt / act.nominal_r) * strength
    model.actuator_forcerange[ids[:, None], motors] = torch.stack((-ceiling, ceiling), dim=-1)
    spread = domain["extra_stop_deg"]
    lo = nominal[:, 0] - torch.deg2rad(draw(spread, 0.0, len(active)))
    hi = nominal[:, 1] + torch.deg2rad(draw(spread, 0.0, len(active)))
    model.jnt_range[ids[:, None], active] = torch.stack((lo, hi), dim=-1)
    half = torch.deg2rad(draw(domain["backlash_half_deg"], 0.0, len(passive)))
    model.jnt_range[ids[:, None], passive] = torch.stack((-half, half), dim=-1)
    if not hasattr(term, "hold_probability"):
        term.hold_probability = torch.zeros(env.num_envs, 1, device=env.device)
    term.hold_probability[ids] = column("hold_probability", 0.0)
    law = torch.cat((column("contact_time_s", 0.02), column("contact_damping_ratio", 1.0)), dim=1)
    if shell:
        model.pair_solref[ids[:, None], shell] = law[:, None, :]
    model.geom_solref[ids[:, None], soles] = law[:, None, :]
    mu = column("foot_friction", 1.0)
    model.geom_friction[ids[:, None], soles, 0] = mu


@requires_model_fields("jnt_range", "pair_solref", "geom_solref", "geom_friction", "actuator_forcerange")
def reset_mechanics(env, env_ids, domain: dict) -> None:
    """全机身碰撞场景下的机械与接触参数重置。"""
    _reset_mechanics(env, env_ids, domain, require_shell=True)


@requires_model_fields("jnt_range", "geom_solref", "geom_friction", "actuator_forcerange")
def reset_mechanics_soles(env, env_ids, domain: dict) -> None:
    """纯足底接触走路场景下的机械与足底参数重置。"""
    _reset_mechanics(env, env_ids, domain, require_shell=False)


def mechanics_exposure(env) -> dict:
    """读取当前编译模型生效的机械随机化实采区间。"""
    active, passive, nominal, shell, soles, motors = env._field_indices
    (act,) = env.scene["robot"].actuators
    model = env.sim.model

    def bounds(x):
        return [float(x.min()), float(x.max())]

    ranges = model.jnt_range[:, active]
    neck = act.target_names.index("neck_pitch")
    term = env.action_manager.get_term("joint_pos")
    kt, resistance = act._bam_model.kt.value, act._bam_model.R.value
    ref = model.pair_solref[:, shell[0]] if shell else model.geom_solref[:, soles[0]]
    expected = max(act.cfg.vin_range) * kt / resistance
    torch.testing.assert_close(model.actuator_forcerange[:, motors, 1], expected)
    return {
        "stall_torque_factor": bounds((kt / resistance) / (act.nominal_kt / act.nominal_r)),
        "free_speed_factor": bounds(act.nominal_kt / kt),
        "hold_probability": bounds(term.hold_probability),
        "neck_stop_deg": bounds(torch.rad2deg(ranges[:, neck, 1])),
        "backlash_half_deg": bounds(torch.rad2deg(model.jnt_range[:, passive, 1])),
        "extra_stop_deg": bounds(
            torch.rad2deg(torch.stack((nominal[:, 0] - ranges[:, :, 0], ranges[:, :, 1] - nominal[:, 1])))
        ),
        "contact_time_s": bounds(ref[:, 0]),
        "contact_damping_ratio": bounds(ref[:, 1]),
        "velocity_lag_ticks": bounds(
            env.observation_manager._group_obs_term_delay_buffer["actor"]["joint_vel"].current_lags
        ),
    }


def configure(cfg, domain: dict, *, shell_floor: bool = True) -> None:
    """给任务环境接入统一的硬件、传感与接触域随机化，不改任务自身的重置、推扰与奖励规则。"""
    if cfg.scene.spec_fn is not None:
        raise ValueError("Task already postprocesses the assembled scene")
    cfg.sim.contact_sensor_maxmatch = CONTACT_SENSOR_MATCHES
    cfg.sim.nconmax = max(cfg.sim.nconmax or 0, CONTACTS_PER_WORLD)
    cfg.sim.njmax = max(cfg.sim.njmax or 0, CONSTRAINT_ROWS)
    del cfg.events["foot_friction"]
    if shell_floor:
        cfg.scene.spec_fn = add_floor_pairs
        cfg.events["shell_floor"] = EventTermCfg(
            func=sample_floor,
            mode="reset",
            params={"limits": tuple(domain["body_floor_friction"])},
        )
        mech_reset = reset_mechanics
    else:
        mech_reset = reset_mechanics_soles
    cfg.events["mechanical_device"] = EventTermCfg(func=mech_reset, mode="reset", params={"domain": domain})
    error = math.radians(domain["encoder_error_deg"])
    cfg.events["encoder_bias"].params["bias_range"] = (-error, error)
    for key in ("base_ang_vel", "projected_gravity"):
        obs = cfg.observations["actor"].terms[key]
        obs.delay_min_lag, obs.delay_max_lag = domain["imu_lag_ticks"]
    for group in cfg.observations.values():
        if "joint_pos" in group.terms:
            group.terms["joint_pos"].func = duck_mdp.joint_pos_rel_backlash
        if "joint_vel" in group.terms:
            group.terms["joint_vel"].func = duck_mdp.joint_vel_rel_backlash
    velocity = cfg.observations["actor"].terms["joint_vel"]
    velocity.delay_min_lag, velocity.delay_max_lag = domain["velocity_lag_ticks"]
    cfg.curriculum["com_range"].params["range_stages"] = [
        {"step": t, "range": r}
        for t, r in ((0, 0.003), (12000, 0.005), (24000, 0.01), (36000, 0.015), (48000, 0.02))
    ]


def sampled_domain(env) -> dict:
    """重置后实采编译状态，核对随机化与碰撞对实际生效。"""
    model, device_model = env.sim.mj_model, env.sim.model
    robot = env.scene["robot"]
    (act,) = robot.actuators
    pairs = pair_ids(model)
    soles = [model.geom(name).id for name in SOLE_NAMES]
    expect_shell = "shell_floor" in env.cfg.events

    def bounds(tensor):
        return [float(tensor.min()), float(tensor.max())]

    if expect_shell:
        friction = device_model.pair_friction[:, pairs, :2]
        if not torch.equal(friction[:, :, 0], friction[:, :, 1]):
            raise ValueError("Anisotropic shell-floor coefficients")
        collisions = {}
        for name in ("battery_box_collision", "battery_bracket_collision"):
            geom = model.geom("robot/" + name).id
            collisions[name] = any(geom in (model.pair_geom1[i], model.pair_geom2[i]) for i in pairs)
        if not all(collisions.values()):
            raise ValueError("Battery or bracket cannot touch the training floor")
        shell_floor_mu = bounds(friction)
    else:
        if pairs:
            raise ValueError("Soles-only training scene unexpectedly created shell-floor pairs")
        floor = model.geom("terrain").id
        soles_set = set(soles)
        for g in range(model.ngeom):
            if g == floor or g in soles_set:
                continue
            if (model.geom_contype[g] & model.geom_conaffinity[floor]) or (
                model.geom_conaffinity[g] & model.geom_contype[floor]
            ):
                raise ValueError(f"Soles-only walk still has floor collider: {model.geom(g).name}")
        collisions = {"battery_box_collision": False, "battery_bracket_collision": False}
        shell_floor_mu = None

    delays = env.observation_manager._group_obs_term_delay_buffer["actor"]
    vin = act.vin_tensor[:, 0]
    return {
        "voltage_v": bounds(vin),
        "open_supply_v_p10_p50_p90": torch.quantile(vin, vin.new_tensor([0.1, 0.5, 0.9])).tolist(),
        "open_supply_worlds_below_4p2_v": int((vin < 4.2).sum()),
        "supply_worlds": len(vin),
        "line_drop_v_per_nm": bounds(act.vin_drop_gain),
        "loaded_floor_v": act.cfg.vin_min,
        "encoder_error_deg": bounds(torch.rad2deg(robot.data.encoder_bias)),
        "sole_mu": bounds(device_model.geom_friction[:, soles, 0]),
        "shell_floor_mu": shell_floor_mu,
        "command_lag_physics_steps": bounds(act._delay_buffer.current_lags),
        "constraint_rows_per_world": env.sim.wp_data.njmax,
        "pooled_contact_slots": env.sim.wp_data.naconmax,
        "matches_per_sensor_world": env.sim.wp_model.opt.contact_sensor_maxmatch,
        "shell_pairs": len(pairs),
        "collisions": collisions,
        "imu_lags": {k: bounds(delays[k].current_lags) for k in ("base_ang_vel", "projected_gravity")},
        **mechanics_exposure(env),
    }
