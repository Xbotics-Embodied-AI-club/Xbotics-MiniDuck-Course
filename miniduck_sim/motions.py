"""参考动作与跟踪奖励：SuperMimic 要跟的动作从哪来、跟得像不像怎么算。

- `read_library`、`read_dance`：读参考动作库，或编舞台导出的一段舞。
- `MotionLibrary`：把片段首尾接起来放在显存里，按帧号取。策略看到的参考只由帧号决定，真机上查表就有。
- `Kinematics`：可微的正运动学，由关节角算出每个刚体的位置、朝向与速度，和 MuJoCo 的结果一致。
- `tracking_reward`、`soft_termination`：真实仿真与世界模型里用同一套算式。

四元数都是 (w, x, y, z)。这里的函数都可微、支持任意批维度。
"""
import json
import math
from dataclasses import dataclass
from pathlib import Path

import mujoco
import numpy as np
import torch
from torch import nn

from miniduck_sim.mirror import DIRECTION, JOINTS, ROTATION, mirror

FRAME_S = 0.02                                      # 参考动作 50 帧/秒，与控制拍一致
LOOK_AHEAD = (0, 4, 8, 12, 16, 20)                  # 策略看参考的第几帧以后：现在到 0.4 秒后
FRAME_DIM = 24                                      # 每一帧给 24 个数，见 reference
# 一段参考动作里有什么，每帧几个数，左右翻过来时每个数怎么变
FIELDS = {
    "root_pos": DIRECTION,                          # 躯干位置，米
    "root_quat": ((0, 1), (1, -1), (2, 1), (3, -1)),    # 躯干朝向，四元数
    "root_lin_vel": DIRECTION,                      # 躯干速度，米/秒，世界系
    "root_ang_vel": ROTATION,                       # 躯干角速度，弧度/秒，世界系
    "joint_pos": JOINTS,                            # 14 个关节的角度，弧度
    "joint_vel": JOINTS,                            # 14 个关节的速度，弧度/秒
}
BIN = 50                                            # 开局抽样按 50 帧一格记失败率


# ── 旋转 ──────────────────────────────────────────────────────────────────────

def quat_mul(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    aw, ax, ay, az = a.unbind(-1)
    bw, bx, by, bz = b.unbind(-1)
    return torch.stack((
        aw * bw - ax * bx - ay * by - az * bz,
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
    ), dim=-1)


def quat_conj(q: torch.Tensor) -> torch.Tensor:
    return torch.cat((q[..., :1], -q[..., 1:]), dim=-1)


def rotate(q: torch.Tensor, v: torch.Tensor) -> torch.Tensor:
    w, xyz = q[..., :1], q[..., 1:]
    t = 2.0 * torch.cross(xyz, v, dim=-1)
    return v + w * t + torch.cross(xyz, t, dim=-1)


def rotate_back(q: torch.Tensor, v: torch.Tensor) -> torch.Tensor:
    return rotate(quat_conj(q), v)


def matrix(q: torch.Tensor) -> torch.Tensor:
    w, x, y, z = q.unbind(-1)
    return torch.stack((
        1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
        2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
        2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
    ), dim=-1).reshape(*q.shape[:-1], 3, 3)


def axis_angle(axis: torch.Tensor, angle: torch.Tensor) -> torch.Tensor:
    half = 0.5 * angle.unsqueeze(-1)
    return torch.cat((torch.cos(half), torch.sin(half) * axis), dim=-1)


def spin(q: torch.Tensor, rate: torch.Tensor, seconds: float) -> torch.Tensor:
    """以世界系角速度 rate 转 seconds 秒以后的朝向。"""
    speed = torch.linalg.norm(rate, dim=-1, keepdim=True)
    turned = quat_mul(axis_angle(rate / speed.clamp(min=1e-9), speed.squeeze(-1) * seconds), q)
    return turned / torch.linalg.norm(turned, dim=-1, keepdim=True)


def heading_only(q: torch.Tensor) -> torch.Tensor:
    """只留绕竖直轴的那部分转动。翻滚到头朝下时也连续，不会像欧拉角那样突然跳 180°。"""
    w, z = q[..., :1], q[..., 3:4]
    size = w * w + z * z
    zero = torch.zeros_like(w)
    turned = torch.cat((w, zero, zero, z), dim=-1) / torch.sqrt(size + 1e-12)
    still = torch.cat((torch.ones_like(w), zero, zero, zero), dim=-1)
    return torch.where(size > 1e-8, turned, still)


def down_in_body(q: torch.Tensor) -> torch.Tensor:
    """重力方向在机身系里的分量。"""
    down = torch.zeros_like(q[..., :3])
    down[..., 2] = -1.0
    return rotate_back(q, down)


def angle_between(a: torch.Tensor, b: torch.Tensor) -> torch.Tensor:
    """两个旋转矩阵差多少弧度。"""
    trace = (a.transpose(-1, -2) @ b).diagonal(dim1=-2, dim2=-1).sum(-1)
    return torch.acos(((trace - 1.0) * 0.5).clamp(-1.0 + 1e-6, 1.0 - 1e-6))


# ── 参考动作 ──────────────────────────────────────────────────────────────────

@dataclass
class Clip:
    """一段参考动作。"""

    name: str
    weight: float                                   # 抽到它的机会，相对别的片段
    motion: dict[str, torch.Tensor]                 # FIELDS 里的六样，每样 [帧数, 几个数]
    cuts: tuple[int, ...] = ()                      # 拼接的地方在第几帧


def read_library(folder: Path, split: str) -> list[Clip]:
    """读参考动作库：目录里有 index.json 和每段一个 npz。split 是 train（训练）或 heldout（留着考试）。"""
    index_file = Path(folder) / "index.json"
    if not index_file.exists():
        raise FileNotFoundError(f"{folder} 里没有参考动作库。把库放到这里，或用环境变量 MINIDUCK_MOTIONS 指到它所在的目录")
    clips = []
    for entry in json.loads(index_file.read_text(encoding="utf-8"))["motions"]:
        if entry["split"] == split and entry["train_weight"] > 0:
            with np.load(Path(folder) / entry["file"]) as file:
                motion = {name: torch.tensor(file[name], dtype=torch.float32) for name in FIELDS}
            clips.append(Clip(entry["motion_id"], entry["train_weight"], motion, tuple(entry.get("transition_frames", ()))))
    return clips


def read_dance(path: Path, weight: float = 1.0) -> list[Clip]:
    """读编舞台导出的一段舞，连同它的左右镜像。缺字段、形状不对、不是 50 帧/秒，都当场报错说清楚。"""
    with np.load(path) as file:
        missing = [name for name in FIELDS if name not in file.files]
        if missing:
            raise ValueError(f"{path} 里缺 {'、'.join(missing)}，要用编舞台「.npz」按钮导出的文件")
        motion = {name: torch.tensor(file[name], dtype=torch.float32) for name in FIELDS}
    frames = len(motion["joint_pos"])
    for name, block in FIELDS.items():
        if motion[name].shape != (frames, len(block)):
            raise ValueError(f"{path} 里的 {name} 形状是 {tuple(motion[name].shape)}，要 ({frames}, {len(block)})")
        if not motion[name].isfinite().all():
            raise ValueError(f"{path} 里的 {name} 有不是数的值")
    if frames < 50:
        raise ValueError(f"{path} 只有 {frames} 帧，至少要 1 秒，也就是 50 帧")
    # 文件里没写帧率：关节速度与相邻两帧的角度差之比就是每秒几帧
    turned, claimed = motion["joint_pos"].diff(dim=0).abs().sum(), motion["joint_vel"].abs().sum()
    rate = float(claimed / turned.clamp(min=1e-6))
    if turned > 0.1 and not 42 < rate < 60:
        raise ValueError(f"{path} 里的关节速度与角度对不上：按它算每秒约 {rate:.0f} 帧，要 50 帧")
    flipped = {name: mirror(motion[name], block) for name, block in FIELDS.items()}
    name = Path(path).stem
    return [Clip(name, weight, motion), Clip(f"{name}（镜像）", weight, flipped)]


class MotionLibrary:
    """一批参考动作片段，首尾接起来放在显存里，按帧号取。"""

    def __init__(self, clips: list[Clip], home: torch.Tensor):
        if not clips:
            raise ValueError("一段参考动作都没有")
        self.names, device = [clip.name for clip in clips], home.device
        for name in FIELDS:
            setattr(self, name, torch.cat([clip.motion[name] for clip in clips]).to(device))
        self.root_quat = self.root_quat / torch.linalg.norm(self.root_quat, dim=-1, keepdim=True)
        self.home = home

        lengths = torch.tensor([len(clip.motion["joint_pos"]) for clip in clips], device=device)
        clip_of = torch.repeat_interleave(torch.arange(len(clips), device=device), lengths)
        self.starts = torch.cumsum(lengths, dim=0) - lengths
        self.lengths, self.frames = lengths, torch.arange(len(clip_of), device=device)
        self.first = self.starts[clip_of]                              # 每一帧所在片段的头一帧与最后一帧
        self.last = self.first + lengths[clip_of] - 1
        self.ahead = torch.tensor(LOOK_AHEAD, device=device)

        weight = torch.tensor([float(clip.weight) for clip in clips], device=device)
        share = (weight / lengths)[clip_of]
        self.bin_weight = torch.zeros((len(self.frames) + BIN - 1) // BIN, device=device)
        self.bin_weight.index_add_(0, self.frames // BIN, share)
        cuts = [int(self.starts[i]) + cut for i, clip in enumerate(clips) for cut in clip.cuts]
        if cuts:                                                       # 片段之间的衔接处多练一半
            near = torch.tensor(cuts, device=device)[:, None] + torch.tensor([-25, 0, 25], device=device)
            self.bin_weight[torch.unique(near.clamp(0, len(self.frames) - 1) // BIN)] *= 1.5
        self._mark_phases()
        self.bodies = None                                             # 每一帧各刚体的状态，由 attach 算好

    def _any_within(self, flag: torch.Tensor, before_s: float, after_s: float) -> torch.Tensor:
        """这一帧前 before_s 秒到后 after_s 秒之内（同一片段里）有没有标记。"""
        found = flag.clone()
        for k in range(1, round(before_s / FRAME_S) + 1):
            found |= flag[torch.maximum(self.frames - k, self.first)]
        for k in range(1, round(after_s / FRAME_S) + 1):
            found |= flag[torch.minimum(self.frames + k, self.last)]
        return found

    def _mark_phases(self) -> None:
        gravity = down_in_body(self.root_quat)
        following = torch.minimum(self.frames + 1, self.last)
        tilt_rate = torch.acos((gravity * gravity[following]).sum(-1).clamp(-1.0, 1.0)) / FRAME_S
        tilt_rate = torch.where(self.frames == self.last, tilt_rate[(self.frames - 1).clamp(min=0)], tilt_rate)
        climb = self.root_lin_vel[:, 2].abs()
        # 最近 0.1 秒里参考动得多快：快动作里慢半拍不算跟丢
        self.tilt_rate, self.climb = tilt_rate.clone(), climb.clone()
        for k in range(1, 6):
            earlier = torch.maximum(self.frames - k, self.first)
            self.tilt_rate = torch.maximum(self.tilt_rate, tilt_rate[earlier])
            self.climb = torch.maximum(self.climb, climb[earlier])

        tipped = gravity[:, 2] > -0.5                                  # 躯干倒过 60°：正在翻滚
        self.tumble = self._any_within(tipped, before_s=0.8, after_s=0.4)
        self.on_feet = (gravity[:, 2] < -0.95) & (self.root_pos[:, 2] > 0.105) & ~self.tumble
        self.run_up = self._any_within(tipped, before_s=0.0, after_s=1.5) & self.on_feet
        moving = (
            (self.joint_vel.abs().amax(-1) > 0.1)
            | (self.root_lin_vel.norm(dim=-1) > 0.02)
            | (self.root_ang_vel.norm(dim=-1) > 0.1)
        )
        self.still = ~self._any_within(moving, before_s=0.3, after_s=0.3)

    def attach(self, kinematics: "Kinematics") -> None:
        """用奖励里同一套正运动学，把每一帧各刚体的状态算好存着。"""
        with torch.no_grad():
            self.bodies = kinematics(
                self.root_pos, self.root_quat, self.joint_pos, self.root_lin_vel, self.root_ang_vel, self.joint_vel)

    def window(self, frame: torch.Tensor) -> torch.Tensor:
        return torch.minimum(frame[:, None] + self.ahead, self.last[frame][:, None])

    def reference(self, frame: torch.Tensor) -> torch.Tensor:
        """策略看到的参考，[环境, 6 × 24]：关节角 14、重力方向 3、高度 1、朝向变化 2、机身系速度 3、转向 1。"""
        at = self.window(frame)
        attitude, now = self.root_quat[at], self.root_quat[frame][:, None].expand(-1, len(LOOK_AHEAD), -1)
        forward = torch.zeros_like(self.root_lin_vel[at])
        forward[..., 0] = 1.0
        return torch.cat((
            self.joint_pos[at] - self.home,
            down_in_body(attitude),
            self.root_pos[at][..., 2:],
            rotate_back(now, rotate(attitude, forward))[..., :2],
            rotate_back(attitude, self.root_lin_vel[at]),
            rotate_back(attitude, self.root_ang_vel[at])[..., 2:],
        ), dim=-1).flatten(1)

    def relative_goal(self, frame: torch.Tensor, root_pos: torch.Tensor, root_quat: torch.Tensor) -> torch.Tensor:
        """参考机身相对机器人的位置与朝向，[环境, 6 × 9]。要知道机器人真实位置，只给价值网络。"""
        at = self.window(frame)
        mine = root_quat[:, None].expand(-1, len(LOOK_AHEAD), -1)
        offset = rotate_back(mine, self.root_pos[at] - root_pos[:, None])
        turn = matrix(quat_mul(quat_conj(mine), self.root_quat[at]))[..., :2].transpose(-1, -2).flatten(-2)
        return torch.cat((offset, turn), dim=-1).flatten(1)

    def tolerance(self, frame: torch.Tensor, height: float, tilt: float) -> tuple[torch.Tensor, torch.Tensor]:
        """允许偏离参考多少：参考动得快就放宽，翻滚前后不看倾角。"""
        lean = tilt + 0.1 * self.tilt_rate[frame]
        return height + 0.1 * self.climb[frame], lean.masked_fill(self.tumble[frame], 2 * math.pi)

    def draw(self, count: int, weight: torch.Tensor) -> torch.Tensor:
        """按每格的权重抽开局帧，不抽片段的最后一帧。"""
        frame = torch.multinomial(weight, count, replacement=True) * BIN
        frame = (frame + torch.randint(0, BIN, (count,), device=frame.device)).clamp(max=len(self.frames) - 1)
        return torch.minimum(frame, self.last[frame] - 1).clamp(min=0)


# ── 正运动学 ──────────────────────────────────────────────────────────────────

class Kinematics(nn.Module):
    """从躯干与 14 个关节算出 15 个刚体的状态。刚体与关节的尺寸取自编译好的模型。"""

    def __init__(self, model: mujoco.MjModel, joints: list[str]):
        super().__init__()
        trunk = model.body("robot/trunk_base").id
        bodies = [trunk]
        for body in range(trunk + 1, model.nbody):
            if model.body_parentid[body] in bodies:
                bodies.append(body)
        hinge = {int(model.joint(f"robot/{name}").bodyid[0]): i for i, name in enumerate(joints)}
        self.parent = [bodies.index(int(model.body_parentid[body])) for body in bodies[1:]]
        self.joint = [hinge[body] for body in bodies[1:]]
        self.feet = [bodies.index(model.body(f"robot/ankle_{side}").id) for side in ("left", "right")]
        moving = [model.joint(f"robot/{joints[i]}").id for i in self.joint]
        for name, values in (
            ("offset", model.body_pos[bodies[1:]]),                    # 刚体在上一级刚体里的位置与朝向
            ("attitude", model.body_quat[bodies[1:]]),
            ("axis", model.jnt_axis[moving]),                          # 关节轴与它经过的点，在本刚体里
            ("anchor", model.jnt_pos[moving]),
        ):
            self.register_buffer(name, torch.as_tensor(np.asarray(values), dtype=torch.float32))

    def forward(self, root_pos, root_quat, joint_pos, root_lin_vel, root_ang_vel, joint_vel):
        """返回世界系的位置、朝向、速度、角速度，各是 [..., 15, 3 或 4]。"""
        pos, quat, lin, ang = [root_pos], [root_quat], [root_lin_vel], [root_ang_vel]
        for k, (parent, joint) in enumerate(zip(self.parent, self.joint, strict=True)):
            above, turn, speed, rate = pos[parent], quat[parent], lin[parent], ang[parent]
            frame = quat_mul(turn, self.attitude[k].expand_as(turn))
            origin = above + rotate(turn, self.offset[k].expand_as(above))
            hinge = axis_angle(self.axis[k].expand_as(above), joint_pos[..., joint])
            anchor = self.anchor[k].expand_as(above)
            here = origin + rotate(frame, anchor - rotate(hinge, anchor))
            swing = rotate(frame, self.axis[k].expand_as(above)) * joint_vel[..., joint:joint + 1]
            pivot = origin + rotate(frame, anchor)
            pos.append(here)
            quat.append(quat_mul(frame, hinge))
            lin.append(speed + torch.cross(rate, here - above, dim=-1) + torch.cross(swing, here - pivot, dim=-1))
            ang.append(rate + swing)
        return tuple(torch.stack(part, dim=-2) for part in (pos, quat, lin, ang))


# ── 跟得像不像 ────────────────────────────────────────────────────────────────

# 每一项：(权重, 容许的误差)。得分是 exp(−误差² / 容许²)，误差等于容许值时剩三成七
REWARDS = {
    "root_pos": (0.5, 0.06),                        # 躯干在世界里的位置，米
    "root_ori": (0.5, 0.4),                         # 躯干朝向，弧度
    "side_axis": (1.0, 0.25),                       # 躯干左右轴指哪：翻滚歪了只有它看得出
    "trunk_tilt": (1.0, 0.1),                       # 躯干倾斜
    "body_pos": (1.0, 0.06),                        # 各刚体的位置
    "feet_pos": (1.0, 0.02),                        # 两脚的位置，管得更紧
    "leg_pose": (1.0, 0.1),                         # 腿的关节角
    "head_pose": (0.5, 0.1),                        # 头颈的关节角
    "stillness": (1.0, 0.1),                        # 参考不动时关节也别动
    "body_ori": (1.0, 0.4),                         # 各刚体的朝向、速度、角速度
    "body_lin_vel": (1.0, 0.3),
    "body_ang_vel": (1.0, 3.14),
}
ACTION_RATE_COST, LIMIT_COST = -0.1, -2.0           # 动作变化的平方和、关节越过限位多少，直接按量扣
MAX_REWARD_PER_S = sum(weight for weight, _ in REWARDS.values())
NECK_JOINTS = slice(5, 9)
POSE_TOLERANCE = 0.05                               # 关节差 3° 以内算到位：编码器零位本来就差这么多


def tracking_reward(bodies, target, root_quat, feet, joints, wanted, still, limits, action, previous) -> torch.Tensor:
    """一秒能拿多少分，[...]。

    bodies、target：机器人与参考各刚体的（位置, 朝向, 速度, 角速度）。
    joints：（关节角, 关节速度）；wanted：参考的关节角；still：参考这时是不是静止的。
    参考先平移、转向到机器人脚下，再比各刚体：走偏一点不至于全身都不得分。
    """
    pos, quat, lin, ang = bodies
    t_pos, t_quat, t_lin, t_ang = target
    turned, t_turned = matrix(quat), matrix(t_quat[..., 0, :])
    turn = heading_only(quat_mul(root_quat, quat_conj(t_quat[..., 0, :]))).detach()[..., None, :].expand_as(t_quat)
    beneath = torch.cat((pos[..., :1, :2], t_pos[..., :1, 2:]), dim=-1)
    near_pos = beneath + rotate(turn, t_pos - t_pos[..., :1, :])
    angle, speed = joints
    off = ((angle - wanted).abs() - POSE_TOLERANCE).clamp(min=0).square()
    error = {
        "root_pos": (pos[..., 0, :] - t_pos[..., 0, :]).square().sum(-1),
        "root_ori": angle_between(turned[..., 0, :, :], t_turned).square(),
        "side_axis": (turned[..., 0, :, 1] - t_turned[..., :, 1]).square().sum(-1),
        "trunk_tilt": (turned[..., 0, 2, :] - t_turned[..., 2, :]).square().sum(-1),
        "body_pos": (pos - near_pos).square().sum(-1).mean(-1),
        "feet_pos": (pos - near_pos)[..., feet, :].square().sum(-1).mean(-1),
        "leg_pose": torch.cat((off[..., :NECK_JOINTS.start], off[..., NECK_JOINTS.stop:]), dim=-1).mean(-1),
        "head_pose": off[..., NECK_JOINTS].mean(-1),
        "stillness": speed.square().mean(-1) * still,
        "body_ori": angle_between(turned, matrix(quat_mul(turn, t_quat))).square().mean(-1),
        "body_lin_vel": (lin - rotate(turn, t_lin)).square().sum(-1).mean(-1),
        "body_ang_vel": (ang - rotate(turn, t_ang)).square().sum(-1).mean(-1),
    }
    score = sum(weight * torch.exp(-error[name] / allowed**2) for name, (weight, allowed) in REWARDS.items())
    beyond = (limits[..., 0] - angle).clamp(min=0) + (angle - limits[..., 1]).clamp(min=0)
    return score + ACTION_RATE_COST * (action - previous).square().sum(-1) + LIMIT_COST * beyond.sum(-1)


def tilt_error(root_quat: torch.Tensor, wanted: torch.Tensor) -> torch.Tensor:
    """机身倾斜与参考差多少弧度，不看朝向。"""
    same = (down_in_body(root_quat) * down_in_body(wanted)).sum(-1)
    return torch.acos(same.clamp(-1.0 + 1e-6, 1.0 - 1e-6))


def soft_termination(root_pos, root_quat, wanted_pos, wanted_quat, tolerance, softness: float) -> torch.Tensor:
    """跟丢的程度，0 到 1 连续变化，这样「快要跟丢」也有梯度。"""
    height, tilt = tolerance
    worst = torch.maximum(
        (wanted_pos[..., 2] - root_pos[..., 2]).abs() / height,
        tilt_error(root_quat, wanted_quat) / tilt,
    )
    return torch.sigmoid((worst - 1.0) / softness)
