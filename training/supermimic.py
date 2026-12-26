"""SuperMimic：一份策略，跟踪所有参考动作。

两个模块交替训练：

1. 世界模型：一个网络，学习「当前状态 + 动作 → 下一步的状态」，用仿真记录训练。
2. 策略：在世界模型中向前推演 32 步，计算跟踪奖励。世界模型可微，奖励沿每一步
   反传回策略，直接给出动作的改进方向，不必像 PPO 那样依靠随机采样。

    env = DuckEnv("track", num_envs=4096, seed=1)
    model = SuperMimicModule(env.context_size)
    data = ReplayData(env, model)
    trainer = L.Trainer(max_epochs=30000, reload_dataloaders_every_n_epochs=1)
    trainer.fit(model, data)

每一轮：在仿真中运行若干步并写入回放池，采样 10 批训练世界模型，
再采样 1 批作为策略推演的起点。
"""
import math

import lightning as L
import torch
from tensordict import TensorDict
from torch import nn
from torchrl.data import LazyTensorStorage, ReplayBuffer
from torchrl.modules import MLP

from miniduck_sim.handover import FrozenPolicy
from miniduck_sim.mirror import (
    DIRECTION,
    JOINTS,
    REFERENCE_FRAME,
    ROTATION,
    SENSED,
    mirror,
)
from miniduck_sim.motions import (
    MAX_REWARD_PER_S,
    down_in_body,
    heading_only,
    matrix,
    quat_conj,
    quat_mul,
    rotate,
    rotate_back,
    soft_termination,
    spin,
    tracking_reward,
)
from miniduck_sim.randomization import NOISE
from miniduck_sim.tasks.track import HEIGHT_M, TILT_RAD
from training.ppo import Batches, ObservationNorm

STEP_S = 0.02                                  # 一步 20 毫秒
RECALL = 8                                     # 策略使用最近 8 步的读数
WINDOW = 8                                     # 训练世界模型使用连续 8 步的记录
HORIZON = 32                                   # 策略在世界模型中向前推演 32 步
DISCOUNT = 0.99                                # 折扣因子：有效视野约 2 秒
BEST_VALUE = MAX_REWARD_PER_S * STEP_S / (1 - DISCOUNT)    # 每步奖励最高时的累计值

# 整机状态 41 维：位置 3、朝向 4、关节角 14、速度 3、角速度 3、关节速度 14
STATE = (3, 4, 14, 3, 3, 14)
# 策略的输入 430 维：前 7 步各 34（不含关节速度），当前步 48，参考 144
PAST = (ROTATION, DIRECTION, JOINTS, JOINTS)
SEEN = (*PAST * (RECALL - 1), *SENSED, *REFERENCE_FRAME * 6)


# ── 状态的表示与递推 ──────────────────────────────────────────────────────

def in_body(state):
    """把整机状态换算到机身坐标系，38 维。

    高度、重力方向、速度、角速度、关节角、关节速度。
    水平位置与朝向角对动力学没有影响，去掉后学习更快。
    """
    pos, quat, joints, lin, ang, speed = state.split(STATE, dim=-1)
    felt = (down_in_body(quat), rotate_back(quat, lin), rotate_back(quat, ang))
    return torch.cat((pos[..., 2:], *felt, joints, speed), dim=-1)


def advance(state, change):
    """按速度的变化推进一步。位置、朝向、关节角都由速度积分得到，不需要网络预测。"""
    pos, quat, joints, lin, ang, speed = state.split(STATE, dim=-1)
    d_lin, d_ang, d_speed = change.split((3, 3, 14), dim=-1)
    d_lin, d_ang = rotate(quat, d_lin), rotate(quat, d_ang)    # 机身系换到世界系
    part = 5 / 8                               # 一步含 4 个子步，平均只变化这一比例
    return torch.cat((
        pos + (lin + part * d_lin) * STEP_S,
        spin(quat, ang + part * d_ang, STEP_S),
        joints + (speed + part * d_speed) * STEP_S,
        lin + d_lin,
        ang + d_ang,
        speed + d_speed,
    ), dim=-1)


def miss(guess, truth):
    """预测状态的误差，各项除以自己的尺度，使不同物理量可以相加。"""
    pos, quat, joints, _, _, speed = guess.split(STATE, dim=-1)
    true_pos, true_quat, true_joints, _, _, true_speed = truth.split(STATE, dim=-1)
    turned = (matrix(quat) - matrix(true_quat)).flatten(-2) * math.sqrt(0.5)
    return torch.cat((
        (pos - true_pos) / 0.004,              # 4 毫米
        turned / 0.02,                         # 约 1°
        (joints - true_joints) / 0.1,          # 约 6°
        (speed - true_speed) / 3.14,           # 每秒 180°
    ), dim=-1)


def pack(recent, reference):
    """最近 8 步的读数与参考拼成策略的输入。

    前 7 步不含关节速度：相邻两步的角度之差已包含速度信息。
    """
    past, now = recent[:, :-1], recent[:, -1]
    past = torch.cat((past[..., :20], past[..., 34:]), dim=-1)
    return torch.cat((past.flatten(1), now, reference), dim=-1)


class Recent:
    """保存每台机器人最近 8 步的读数；回合开始时用第一步填满。"""

    def __init__(self):
        self.sensed = None

    def __call__(self, sensed, started):
        if self.sensed is None:
            self.sensed = sensed[:, None].repeat(1, RECALL, 1)
        self.sensed = torch.cat((self.sensed[:, 1:], sensed[:, None]), dim=1)
        self.sensed[started] = sensed[started][:, None]
        return self.sensed


def player(network):
    """评测与部署时使用的策略：保存最近 8 步的读数，再送入网络。"""
    recent = Recent()

    def act(observation, started):
        sensed, reference = observation["observation"].split((48, 144), dim=1)
        return network(pack(recent(sensed, started), reference))
    return act


# ── 数据：回放池 ──────────────────────────────────────────────────────────────

class ReplayData(L.LightningDataModule):
    """在仿真中采集数据，写入回放池，重复采样使用。"""

    def __init__(self, env, model, size=1000, dreams=4096):
        super().__init__()
        self.env = env                         # 数千台机器人，各自跟踪一段参考动作
        self.model = model                     # 正在训练的世界模型与策略
        self.size = size                       # 回放池保留最近多少步
        self.dreams = dreams                   # 每轮推演段数：4096 段约占 6 GB 显存
        self.steps = max(1, 10240 // env.num_envs)     # 每轮步数，每条约用 16 次
        self.memory = ReplayBuffer(
            storage=LazyTensorStorage(
                max_size=size,                 # 一条记录是一步，包含全部机器人
                device=env.device,             # 放在显卡上
            ),
        )
        self.count = 0                         # 累计记录的步数
        self.recent = Recent()
        self.observation, _ = env.reset()
        self.started = torch.ones(env.num_envs, dtype=torch.bool, device=env.device)
        self.age = torch.zeros(env.num_envs, dtype=torch.long, device=env.device)
        self.earlier = torch.zeros(env.num_envs, 14, device=env.device)

    def train_dataloader(self):
        for _ in range(self.steps if self.count else WINDOW):
            self.collect()                     # 在仿真中运行一步，写入回放池
        return self.batches()

    @torch.no_grad()
    def collect(self):
        """运行一步，记录执行前的状态与这一步实际执行的动作。"""
        now = self.observation
        sensed, reference = now["observation"].split((48, 144), dim=1)
        seen = pack(self.recent(sensed, self.started), reference)
        action = self.model(seen)
        action = action + 0.1 * torch.randn_like(action)       # 加噪声以扩大覆盖
        if self.model.policy_learns:
            self.model.actor_norm.update(seen)
        self.model.world.update_norms(now["state"], action, now["context"])
        self.observation, _, terminated, truncated, _ = self.env.step(action)
        self.record(now, sensed)
        self.started = terminated | truncated
        self.earlier = torch.where(self.started[:, None], 0, sensed[:, 34:])
        self.age = torch.where(self.started, 0, self.age + 1)

    def record(self, now, sensed):
        after = self.observation["observation"]
        self.memory.add(TensorDict(
            {
                "state": now["state"],         # 整机状态
                "context": now["context"],     # 这台机器人的参数
                "frame": now["frame"],         # 参考动作的当前帧
                "sensed": sensed,              # 读数，末尾 14 个是上一步的动作
                "earlier": self.earlier,       # 再往前一步的动作
                "action": after[:, 34:48],     # 这一步控制板实际执行的动作
                "age": self.age,               # 当前回合已运行的步数
            },
            batch_size=[self.env.num_envs],
        ))
        self.count += 1

    def batches(self):
        """10 批连续 8 步的记录用于训练世界模型，最后 1 批作为策略推演的起点。"""
        real = [self.windows(2048, WINDOW, whole=True) for _ in range(10)]
        return Batches([*real, self.windows(self.dreams, RECALL, whole=False)])

    def windows(self, count, length, whole):
        """采样 count 段连续记录。whole 为假时，回合开头不足的部分用第一步补齐。"""
        held = self.memory[:]                  # 回放池中的全部记录
        size, device = len(held), self.env.device
        newest = (self.count - 1) % self.size
        older = size - 1 - (newest - torch.arange(size, device=device)) % size
        reach = held["age"].clamp(max=length - 1)                  # 向前回溯的步数
        allowed = older[:, None] >= reach      # 回放池中仍保留这几步
        if whole:
            allowed &= reach == length - 1
        slot, robot = self.pick(held["frame"], allowed, count)
        back = torch.arange(length - 1, -1, -1, device=device)
        back = torch.minimum(back, reach[slot, robot][:, None])
        return held[(slot[:, None] - back) % size, robot[:, None]]

    def pick(self, frame, allowed, count):
        """均匀采样，其中一成专取翻滚前后：翻滚只占全部时间的 2%。"""
        tumbling = allowed & self.env.motion.library.tumble[frame]
        found = []
        for mask, share in ((tumbling, count // 10), (allowed, count)):
            places = mask.nonzero()
            if len(places):
                rows = torch.randint(len(places), (share,), device=places.device)
                found.append(places[rows])
        return torch.cat(found)[:count].T

    def state_dict(self):
        return {"round": self.env.round, "failure": self.env.motion.failure}

    def load_state_dict(self, state):
        self.env.round = state["round"]        # 断点续训：恢复难度与各段的终止统计
        self.env.motion.failure = state["failure"].to(self.env.device)


# ── 世界模型 ──────────────────────────────────────────────────────────────────

def layered(inputs, outputs, widths):
    """每层先归一化再激活的多层感知机，用于世界模型与价值网络。"""
    return MLP(
        in_features=inputs,
        out_features=outputs,
        num_cells=widths,                      # 各隐藏层的宽度
        activation_class=nn.GELU,              # 激活函数
        norm_class=nn.LayerNorm,               # 层归一化
        norm_kwargs=[{"normalized_shape": width} for width in widths],
    )


class WorldModel(nn.Module):
    """当前状态 + 最近三步的动作 + 机器人参数 → 下一步的状态。

    指令到达舵机有几十毫秒的延迟，因此输入包含前两步的动作。
    """

    def __init__(self, context_size):
        super().__init__()
        self.state_norm = ObservationNorm(38)
        self.action_norm = ObservationNorm(14)
        self.context_norm = ObservationNorm(context_size)
        self.net = layered(
            inputs=38 + 3 * 14 + context_size,
            outputs=20,                        # 速度、角速度、关节速度的变化量
            widths=[1024, 1024, 1024],
        )

    def update_norms(self, state, action, context):
        self.state_norm.update(in_body(state))
        self.action_norm.update(action)
        self.context_norm.update(context)

    def forward(self, state, action, last, earlier, context):
        seen = torch.cat((
            self.state_norm(in_body(state)),   # 当前状态
            self.action_norm(action),          # 这一步的动作
            self.action_norm(last),            # 上一步
            self.action_norm(earlier),         # 再上一步
            self.context_norm(context),        # 这台机器人的参数
        ), dim=-1)
        with torch.autocast("cuda", torch.bfloat16):
            change = self.net(seen)
        return advance(state, change.float())


# ── 推演：在世界模型中向前运行 ─────────────────────────────────────────────────

class Dream:
    """接口与仿真一致：`look` 读取观测，`step` 推进一步。整个过程可微。"""

    def __init__(self, world, motion, start):
        self.world, self.motion = world, motion
        self.frame = start["frame"][:, -1]
        self.context = start["context"][:, -1]
        self.last = start["sensed"][:, -1, 34:]                    # 上一步的动作
        self.earlier = start["earlier"][:, -1]                     # 再上一步的动作
        self.recent = start["sensed"]                              # 最近 8 步的读数
        self.felt = [in_body(start["state"][:, k]) for k in (-1, -2, -3)]
        self.state = self.face_reference(start["state"][:, -1])

    def face_reference(self, state):
        """把起点对齐到参考的朝向与水平位置：策略观测不到自身的偏移，不计入误差。"""
        library, frame = self.motion.library, self.frame
        pos, quat, joints, lin, ang, speed = state.split(STATE, dim=-1)
        turn = heading_only(quat_mul(library.root_quat[frame], quat_conj(quat)))
        return torch.cat((
            library.root_pos[frame, :2],
            pos[:, 2:],
            quat_mul(turn, quat),
            joints,
            rotate(turn, lin),
            rotate(turn, ang),
            speed,
        ), dim=1)

    def look(self):
        """策略的 430 维输入，以及价值网络使用的真值。"""
        library = self.motion.library
        pos, quat = self.state[:, :3], self.state[:, 3:7]
        reference = library.reference(self.frame)
        truth = torch.cat((
            self.felt[0],                                          # 状态 38
            reference,                                             # 参考 144
            library.relative_goal(self.frame, pos, quat),          # 与参考的偏差 54
            self.world.context_norm(self.context),                 # 机器人的参数
        ), dim=1)
        return pack(self.recent, reference), truth

    def step(self, action):
        """推进一步，返回这一步的奖励与终止概率（0 到 1）。"""
        late = torch.rand_like(action[:, :1]) < self.part("hold_probability")
        action = torch.where(late, self.last, action)              # 少数步动作迟到
        self.state = self.world(
            self.state, action, self.last, self.earlier, self.context
        )
        reward, lost = self.judge(action)
        self.felt = [in_body(self.state), *self.felt[:2]]
        sensed = self.sense(action)
        self.recent = torch.cat((self.recent[:, 1:], sensed[:, None]), dim=1)
        self.last, self.earlier = action, self.last
        final = self.motion.library.last[self.frame]
        self.frame = torch.minimum(self.frame + 1, final)
        return reward * STEP_S, lost

    def judge(self, action):
        """跟踪奖励，与仿真使用同一套公式。"""
        library, frame = self.motion.library, self.frame
        body = self.motion.kinematics
        pos, quat, joints, lin, ang, speed = self.state.split(STATE, dim=-1)
        reward = tracking_reward(
            bodies=body(pos, quat, joints, lin, ang, speed),       # 各刚体的状态
            target=tuple(part[frame] for part in library.bodies),  # 参考的各刚体
            root_quat=quat,                    # 躯干朝向
            feet=body.feet,                    # 两只脚对应的刚体
            joints=(joints, speed),            # 关节角与关节速度
            wanted=library.joint_pos[frame],   # 参考的关节角
            still=library.still[frame],        # 参考此刻是否静止
            limits=self.motion.limits,         # 关节行程
            action=action,                     # 这一步的动作
            previous=self.last,                # 上一步的动作
        )
        lost = soft_termination(
            root_pos=pos,
            root_quat=quat,
            wanted_pos=library.root_pos[frame],
            wanted_quat=library.root_quat[frame],
            tolerance=library.tolerance(frame, HEIGHT_M, TILT_RAD),
            softness=0.05,                     # 终止阈值两侧的过渡宽度
        )
        return reward, lost

    def sense(self, action):
        """由推演得到的状态生成读数：延迟、零位误差、噪声与仿真一致。"""
        zero = torch.deg2rad(self.part("joint_zero_deg")) - self.motion.library.home
        gravity = self.ago(1, 4, self.part("gravity_delay_ms"))
        readings = {
            "gyro": self.ago(7, 10, self.part("gyro_delay_ms")),
            "gravity": nn.functional.normalize(gravity, dim=1),
            "joint_pos": self.felt[0][:, 10:24] + zero,
            "joint_vel": self.ago(24, 38, self.part("joint_vel_delay_ms")),
        }
        noisy = [
            value + NOISE[name] * (2 * torch.rand_like(value) - 1)
            for name, value in readings.items()
        ]
        return torch.cat((*noisy, action), dim=1)

    def ago(self, first, last, delay_ms):
        """第 first 到 last 个状态量在 delay_ms 毫秒前的值，相邻两步间线性插值。"""
        now, before, earlier = (felt[:, first:last] for felt in self.felt)
        beats = delay_ms / (1000 * STEP_S)
        recent = torch.lerp(now, before, beats.clamp(max=1))
        return torch.lerp(recent, earlier, (beats - 1).clamp(min=0))

    def part(self, name):
        """机器人参数中的某一项。"""
        return self.context[:, self.motion.columns[name]]


# ── 模型 ──────────────────────────────────────────────────────────────────────

def optimizers(network, beta2=0.999):
    """中间各层的权重用 Muon，其余用 Adam。"""
    layers = [layer for layer in network.modules() if isinstance(layer, nn.Linear)]
    middle = [layer.weight for layer in layers[1:-1]]
    taken = {id(weight) for weight in middle}
    learned = [p for p in network.parameters() if p.requires_grad]
    rest = [p for p in learned if id(p) not in taken]
    return [
        torch.optim.Adam(
            rest,
            lr=2e-4,                           # 学习率
            betas=(0.9, beta2),                # 梯度与梯度平方的滑动平均系数
        ),
        torch.optim.Muon(
            middle,
            lr=2e-4,                           # 学习率
            adjust_lr_fn="match_rms_adamw",    # 步长折算到与 Adam 一致
        ),
    ]


def returns(value, last, reward, lost):
    """每一步之后的累计奖励。

    终止概率是 0 到 1 的连续值，TorchRL 的优势估计只接受布尔值，
    因此这里从后往前递推。
    """
    target, advantage = torch.empty_like(value), 0.0
    for t in reversed(range(len(value))):
        going = 1 - lost[t]                    # 未终止的概率
        surprise = reward[t] + DISCOUNT * going * last - value[t]
        advantage = surprise + DISCOUNT * 0.95 * going * advantage
        target[t] = value[t] + advantage
        last = value[t]
    return target


class SuperMimicModule(L.LightningModule):
    """世界模型、策略网络、价值网络，以及各自的更新方法。"""

    def __init__(self, context_size, world_first=0):
        super().__init__()
        self.save_hyperparameters()            # 存盘时保存这两个参数，读取时使用
        self.world_first = world_first         # 前几轮只训练世界模型，不更新策略
        self.automatic_optimization = False    # 三个网络轮流更新，手动优化

        # 世界模型：当前状态 + 动作 → 下一步的状态
        self.world = WorldModel(context_size)

        # 策略网络：最近 8 步的读数与参考动作 → 14 个关节的动作
        self.actor_norm = ObservationNorm(430)
        self.actor = MLP(
            in_features=430,                   # 输入：读数 286，参考 144
            out_features=14,                   # 输出：14 个关节的动作
            num_cells=[512, 384, 192],         # 三层隐藏层的宽度
            activation_class=nn.ELU,           # 激活函数
        )

        # 价值网络：推演结束之后的累计奖励
        self.critic = layered(
            inputs=38 + 144 + 54 + context_size,       # 状态、参考、偏差、参数
            outputs=1,
            widths=[256, 128],
        )

        # 出厂的前滚翻策略：翻滚片段以它为示范，它自身不更新
        self.expert = FrozenPolicy("roulade")

    def setup(self, stage):
        self.motion = self.trainer.datamodule.env.motion       # 参考动作与正运动学

    @property
    def policy_learns(self):
        """世界模型尚不准确时不更新策略，否则策略会利用模型误差。"""
        return self.current_epoch >= self.world_first

    def forward(self, seen):
        """由 430 维输入计算 14 个关节的动作。"""
        return self.actor(self.actor_norm(seen))

    def configure_optimizers(self):
        return [
            *optimizers(self.world),
            *optimizers(self.actor, beta2=0.95),       # 策略梯度变化快，窗口取短
            *optimizers(self.critic),
        ]

    def training_step(self, batch, batch_idx):
        if batch_idx < 10:
            self.update_world(batch)           # 前 10 批：训练世界模型
        else:
            self.update_policy(batch)          # 最后一批：基于推演更新策略

    def update_world(self, window):
        """从第一步出发连续预测 7 步，与真实记录比较。"""
        state, guesses = window["state"][:, 0], []
        context, earlier = window["context"][:, 0], window["earlier"][:, 0]
        last = window["sensed"][:, 0, 34:]
        for k in range(WINDOW - 1):
            action = window["action"][:, k]
            state = self.world(state, action, last, earlier, context)
            last, earlier = action, last
            guesses.append(state)
        guess, truth = torch.stack(guesses, dim=1), window["state"][:, 1:]
        loss = miss(guess, truth).square().mean()
        self.descend(loss, self.world, self.optimizers()[0:2])
        apart = (guess - truth).detach()[..., 7:21].abs().mean()   # 14 个关节角
        self.log_dict(
            {
                "world_loss": loss.detach(),
                "joint_error_deg": torch.rad2deg(apart),           # 平均预测误差
            },
            on_step=False,                     # 不逐小批记录
            on_epoch=True,                     # 每轮记录一个平均值
        )

    def update_policy(self, start):
        """在世界模型中向前推演 32 步，奖励沿每一步反传回策略。"""
        dream, records = Dream(self.world, self.motion, start), []
        score, alive, side = 0.0, 1.0, 0.0
        for t in range(HORIZON):
            seen, truth = dream.look()
            if t % 8 == 0:                     # 每 8 步取样一次，共 4 次
                side = side + self.side_loss(seen.detach(), dream.frame) / 4
            reward, lost = dream.step(self(seen))
            records.append((truth.detach(), reward.detach(), lost.detach()))
            score = score + DISCOUNT**t * alive * reward
            alive = alive * (1 - lost)         # 终止之后的奖励不计入
        truth = dream.look()[1]
        future = self.critic(truth)[:, 0].clamp(max=BEST_VALUE)    # 之后的累计奖励
        score = score + DISCOUNT**HORIZON * alive * future
        if self.policy_learns:
            loss = side - score.mean()
            self.descend(loss, self.actor, self.optimizers()[2:4], largest=0.1)
        self.update_critic(records, truth.detach())

    def side_loss(self, seen, frame):
        """两项附加损失：左右对称；翻滚片段模仿出厂的前滚翻策略。"""
        action = self(seen)
        flipped = mirror(self(mirror(seen, *SEEN)), JOINTS)
        symmetry = (action - flipped).square().sum(dim=1).mean()
        now = seen[:, 34 * (RECALL - 1):][:, :48]
        apart = (action - self.show_roll(now)).square().sum(dim=1)
        tumbling = self.motion.library.tumble[frame]
        unlike = (apart * tumbling).sum() / tumbling.sum().clamp(min=1)
        return symmetry + 0.5 * unlike

    @torch.no_grad()
    def show_roll(self, sensed):
        """出厂前滚翻策略在此状态下的动作。

        原始与镜像各计算一次取平均，消除偏向一侧的习惯。
        """
        def policy(readings):
            return self.expert(nn.functional.pad(readings, (0, 13)))   # 指令全为 0
        flipped = mirror(policy(mirror(sensed, *SENSED)), JOINTS)
        return (policy(sensed) + flipped) / 2

    def update_critic(self, records, last):
        """用推演得到的回报训练价值网络，切成 4 个小批，重复 5 遍。"""
        truth, reward, lost = map(torch.stack, zip(*records, strict=True))
        with torch.no_grad():
            value, after = self.critic(truth)[..., 0], self.critic(last)[:, 0]
            target = returns(value, after, reward, lost).clamp(max=BEST_VALUE)
        truth, target = truth.flatten(0, 1), target.flatten()
        for _ in range(5):
            for rows in torch.randperm(len(target), device=target.device).chunk(4):
                value = self.critic(truth[rows])[:, 0]
                loss = (target[rows] - value).square().mean()
                self.descend(loss, self.critic, self.optimizers()[4:6])
        self.log_dict(
            {
                "imagined_reward_per_s": reward.mean() / STEP_S,   # 推演的每秒奖励
                "imagined_lost": lost.mean(),                      # 推演的终止比例
                "value_loss": loss.detach(),
            },
            on_step=False,                     # 不逐小批记录
            on_epoch=True,                     # 每轮记录一个平均值
        )

    def descend(self, loss, network, steppers, largest=None):
        """更新一个网络：反向传播、梯度裁剪、优化器更新。"""
        for optimizer in steppers:
            optimizer.zero_grad()
        self.manual_backward(loss)
        nn.utils.clip_grad_norm_(network.parameters(), max_norm=1.0)
        if largest:
            nn.utils.clip_grad_value_(network.parameters(), largest)   # 逐分量限幅
        for optimizer in steppers:
            optimizer.step()
