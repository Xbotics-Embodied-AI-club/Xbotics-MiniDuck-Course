"""地面：斜坡怎样造、开局怎样放稳、头离地多高。

地面始终是 z = 0 的平面。斜坡是把每个环境的重力斜过去：接触、摩擦和重力沿坡的分量都与站在斜坡上一样，
而按高度判的奖励与终止照旧成立。策略从重力方向的读数里看得到坡，和真机一样。
"""
from itertools import product

import mujoco
import mujoco_warp
import numpy as np
import torch
import warp
from scipy.spatial import ConvexHull

SOLES = ("left_foot_collision", "right_foot_collision")
GRAVITY = 9.81
HEAD_SHELL_BODY = "jaw_soft"
HEAD_SHELL_MESHES = ("top_head_shell", "bottom_head_shell")


# ── 斜坡 ──────────────────────────────────────────────────────────────────────

class Slopes:
    """每个环境各自的坡：坡度与下坡方向。"""

    def __init__(self, env):
        sim, options = env.sim, env.sim.wp_model.opt
        if len(options.gravity) != env.num_envs:
            options.gravity = warp.array(
                np.tile(options.gravity.numpy()[:1], (env.num_envs, 1)),
                dtype=warp.vec3,
                device=options.gravity.device,
            )
            sim._model_bridge.clear_cache()                  # 换了数组要重录计算图，否则新值被静默忽略
            sim.create_graph()
        self.gravity = warp.to_torch(options.gravity)
        self.felt = env.scene["robot"].data.gravity_vec_w    # 观测、翻倒判定读的重力方向
        self.degrees = torch.zeros(env.num_envs, device=env.device)

    def set(self, env_ids, degrees: torch.Tensor, downhill: torch.Tensor) -> None:
        """degrees：坡度；downhill：下坡朝哪个方位，弧度，世界系。"""
        angle = torch.deg2rad(degrees)
        direction = torch.stack((
            torch.sin(angle) * torch.cos(downhill),
            torch.sin(angle) * torch.sin(downhill),
            -torch.cos(angle),
        ), dim=1)
        self.gravity[env_ids] = GRAVITY * direction
        self.felt[env_ids] = direction
        self.degrees[env_ids] = degrees


def slopes_of(env) -> Slopes:
    """这个环境的坡，第一次用到时建。"""
    if not hasattr(env, "slopes"):
        env.slopes = Slopes(env)
    return env.slopes


def heading(env, env_ids) -> torch.Tensor:
    """机器人刚摆好的朝向（偏航角，弧度），直接读关节坐标。"""
    w, x, y, z = env.sim.data.qpos[env_ids, 3:7].unbind(dim=1)
    return torch.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z))


def cos_tilt(env) -> torch.Tensor:
    """机身与真实竖直方向夹角的余弦：站直 1，躺平 0。坡上也按重力算，不按坡面算。"""
    gravity = env.scene["robot"].data.projected_gravity_b
    return torch.nan_to_num(-gravity[:, 2] / gravity.norm(dim=1).clamp_min(1e-9), nan=0.0)


def trunk_height(env) -> torch.Tensor:
    return torch.nan_to_num(env.scene["robot"].data.root_link_pos_w[:, 2], nan=0.0)


# ── 开局放稳 ──────────────────────────────────────────────────────────────────

def solid_parts(model: mujoco.MjModel) -> list[int]:
    """机器人身上会碰到东西的几何体，鞋底与外壳都在内。大多数没有名字，按它属于哪个刚体认。"""
    trunk = model.body("robot/trunk_base").id
    return [
        geom for geom in range(model.ngeom)
        if model.geom_contype[geom] and model.body_rootid[model.geom_bodyid[geom]] == trunk
    ]


def _points(model: mujoco.MjModel, geom: int) -> np.ndarray:
    """一个碰撞体的顶点，在它所属刚体的坐标系里。"""
    if model.geom_type[geom] == mujoco.mjtGeom.mjGEOM_MESH:
        mesh = model.geom_dataid[geom]
        start = model.mesh_vertadr[mesh]
        points = model.mesh_vert[start:start + model.mesh_vertnum[mesh]]
    elif model.geom_type[geom] == mujoco.mjtGeom.mjGEOM_BOX:
        points = np.array(list(product((-1, 1), repeat=3))) * model.geom_size[geom]
    else:
        raise ValueError(f"没有算过这种形状的碰撞体：{model.geom(geom).name}")
    rotation = np.empty(9)
    mujoco.mju_quat2Mat(rotation, model.geom_quat[geom])
    return points @ rotation.reshape(3, 3).T + model.geom_pos[geom]


def _hull(points: np.ndarray) -> np.ndarray:
    return points[ConvexHull(points).vertices]


class LiftClear:
    """开局的最后一步：姿势有一部分陷进地面时，把整机抬到刚好碰地，姿势、朝向与速度都不动。"""

    def __init__(self, env):
        model = env.sim.mj_model
        by_body: dict[int, list[np.ndarray]] = {}
        for geom in solid_parts(model):
            by_body.setdefault(int(model.geom_bodyid[geom]), []).append(_points(model, geom))
        self.hulls = {
            body: torch.as_tensor(_hull(np.concatenate(points)).T.copy(), device=env.device, dtype=torch.float32)
            for body, points in by_body.items()
        }
        trunk = model.body("robot/trunk_base").id
        self.height = int(model.jnt_qposadr[model.body_jntadr[trunk]]) + 2

    def __call__(self, env, env_ids) -> None:
        sim, data = env.sim, env.sim.data
        with warp.ScopedDevice(sim.wp_data.qpos.device):
            mujoco_warp.kinematics(sim.wp_model, sim.wp_data)
        lowest = torch.zeros(len(env_ids), device=env.device)
        for body, points in self.hulls.items():
            bottom = data.xpos[env_ids, body, 2] + (data.xmat[env_ids, body, 2, :] @ points).amin(dim=1)
            lowest = torch.minimum(lowest, bottom)
        data.qpos[env_ids, self.height] -= lowest


def lift_clear(env, env_ids) -> None:
    """重置事件：放在所有摆姿势的事件之后。"""
    if not hasattr(env, "lift_clear"):
        env.lift_clear = LiftClear(env)
    env.lift_clear(env, env_ids)


# ── 头离地 ────────────────────────────────────────────────────────────────────

class HeadClearance:
    """奖励项：喙尖与头壳最低点离地不到规定高度就扣分，离得越近扣得越多，碰到地面时各扣 1。"""

    def __init__(self, cfg, env):
        del cfg
        model, robot = env.sim.mj_model, env.scene["robot"]
        self.robot = robot
        self.beak = robot.site_names.index("mouth_tip")
        self.shell = robot.body_names.index(HEAD_SHELL_BODY)
        body = model.body(f"robot/{HEAD_SHELL_BODY}").id
        points = [
            _points(model, geom) for geom in range(model.ngeom)
            if model.geom_bodyid[geom] == body and model.geom_contype[geom]
            and model.geom_dataid[geom] >= 0
            and model.mesh(model.geom_dataid[geom]).name.split("/")[-1] in HEAD_SHELL_MESHES
        ]
        if len(points) != len(HEAD_SHELL_MESHES):
            raise ValueError(f"头壳的碰撞网格应当是 {HEAD_SHELL_MESHES}，模型里找到 {len(points)} 个")
        self.points = torch.as_tensor(_hull(np.concatenate(points)).T.copy(), device=env.device, dtype=torch.float32)

    def __call__(self, env, beak_height: float, shell_height: float) -> torch.Tensor:
        del env
        state = self.robot.data
        beak = state.site_pos_w[:, self.beak, 2]
        w, x, y, z = state.body_link_quat_w[:, self.shell].unbind(dim=1)
        down = torch.stack((2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)), dim=1)
        shell = state.body_link_pos_w[:, self.shell, 2] + (down @ self.points).amin(dim=1)
        cost = 0.0
        for height, wanted in ((beak, beak_height), (shell, shell_height)):
            missing = (wanted - torch.nan_to_num(height, nan=wanted, neginf=0.0)).clamp_min(0.0) / wanted
            cost = cost + missing.square()
        return cost
