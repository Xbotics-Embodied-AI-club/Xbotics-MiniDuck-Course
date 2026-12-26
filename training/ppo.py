"""PPO：`RolloutData` 在仿真中采集数据，`PPOModule` 更新网络，循环交给 Lightning。

    env = DuckEnv("walk", num_envs=4096, seed=1)
    model = PPOModule()
    data = RolloutData(env, model)
    L.Trainer(max_epochs=6000, reload_dataloaders_every_n_epochs=1).fit(model, data)

每一轮：用当前策略让每台机器人运行 24 步，估计每一步的优势，
切成 4 个小批、重复使用 5 遍来更新网络，随后丢弃这批数据重新采集。
"""
import lightning as L  # Lightning：训练循环
import torch
from tensordict import TensorDict  # TorchRL：按名称存取张量的容器
from tensordict.nn import (
    AddStateIndependentNormalScale,  # TorchRL：每个动作维度一个标准差
    InteractionType,  # TorchRL：随机采样或取均值
    TensorDictModule,  # TorchRL：按名称读写数据的网络
)
from torch import nn
from torchrl.modules import (
    MLP,  # TorchRL：多层感知机
    IndependentNormal,  # TorchRL：各维独立的高斯分布
    ProbabilisticActor,  # TorchRL：采样动作的策略网络
    ValueOperator,  # TorchRL：价值网络
)
from torchrl.objectives import ClipPPOLoss  # TorchRL：PPO 损失
from torchrl.objectives.value.functional import generalized_advantage_estimate


class ObservationNorm(nn.Module):
    """观测归一化，网络的第一层：减均值、除以标准差。

    均值与方差边采样边更新，和权重一起存盘、一起导出到真机。
    """

    def __init__(self, size):
        super().__init__()
        # 用不求梯度的参数保存。写成 buffer，移到显卡后损失模块会另存一份，互不一致
        self.mean = nn.Parameter(torch.zeros(size), requires_grad=False)
        self.var = nn.Parameter(torch.ones(size), requires_grad=False)
        self.count = nn.Parameter(torch.tensor(0), requires_grad=False)

    def forward(self, observation):
        return (observation - self.mean) / (self.var.sqrt() + 0.01)

    @torch.no_grad()
    def update(self, observation):
        """用新一批观测更新均值与方差。"""
        self.count += len(observation)
        share = len(observation) / self.count  # 新数据占累计数据的比例
        mean = observation.mean(dim=0)
        shift = mean - self.mean
        self.mean += share * shift
        spread = (observation - mean).square().mean(dim=0)
        self.var += share * (spread - self.var + shift * (mean - self.mean))


class PPOModule(L.LightningModule):
    """策略网络、价值网络和 PPO 损失。"""

    def __init__(self):
        super().__init__()

        # 策略网络：由观测计算 14 个关节的动作
        self.actor_norm = ObservationNorm(61)
        policy = nn.Sequential(
            self.actor_norm,                   # 第一层：把 61 个观测归一化
            MLP(
                in_features=61,                # 输入：61 个观测
                out_features=14,               # 输出：14 个关节的动作均值
                num_cells=[512, 256, 128],     # 三层隐藏层的宽度
                activation_class=nn.ELU,       # 激活函数
            ),
            AddStateIndependentNormalScale(
                14,                            # 每个关节一个标准差，决定探索幅度
            ),
        )

        # 由网络输出构成高斯分布，从中采样动作
        self.actor = ProbabilisticActor(
            module=TensorDictModule(
                policy,
                in_keys=["observation"],       # 读取哪一项数据
                out_keys=["loc", "scale"],     # 写回均值和标准差
            ),
            in_keys=["loc", "scale"],          # 用均值和标准差组成分布
            distribution_class=IndependentNormal,  # 14 个关节各自独立的高斯分布
            default_interaction_type=InteractionType.RANDOM,  # 训练时随机采样动作
            return_log_prob=True,              # 同时记录动作的对数概率，供计算损失
        )

        # 价值网络：估计当前状态的价值
        self.critic_norm = ObservationNorm(76)
        value = nn.Sequential(
            self.critic_norm,                  # 第一层：把 76 个观测归一化
            MLP(
                in_features=76,                # 输入：76 个观测，含仅仿真可得的信息
                out_features=1,                # 输出：状态价值
                num_cells=[512, 256, 128],     # 三层隐藏层的宽度
                activation_class=nn.ELU,       # 激活函数
            ),
        )
        self.critic = ValueOperator(
            module=value,
            in_keys=["critic_observation"],    # 读取哪一项数据
        )

        # PPO 损失：TorchRL 官方实现
        self.loss_fn = ClipPPOLoss(
            actor_network=self.actor,
            critic_network=self.critic,
            clip_epsilon=0.2,                  # 概率比超出 0.8–1.2 后，目标不再增大
            clip_value=0.2,                    # 价值损失按 ±0.2 裁剪
            critic_coeff=1.0,                  # 价值损失的权重
            entropy_coeff=0.01,                # 熵系数，鼓励探索
            loss_critic_type="l2",             # 价值损失用平方误差
        )

    def forward(self, observation):
        """评测与部署时使用：不采样，直接取动作均值。"""
        mean, _ = self.actor[0].module(observation)
        return mean

    def training_step(self, batch, batch_idx):
        losses = self.loss_fn(batch)
        return (
            losses["loss_objective"]           # 策略损失
            + losses["loss_critic"]            # 价值损失
            + losses["loss_entropy"]           # 熵损失
        )

    def on_train_batch_start(self, batch, batch_idx):
        self.log(
            "reward",
            batch["reward"].mean(),            # 每步的平均奖励
            on_step=False,                     # 不逐小批记录
            on_epoch=True,                     # 每轮记录一个平均值
            prog_bar=True,                     # 显示在进度条上
        )

    def configure_optimizers(self):
        return torch.optim.Adam(
            self.parameters(),                 # 两个网络一起更新
            lr=1e-3,                           # 学习率
        )

    def configure_gradient_clipping(
        self, optimizer, gradient_clip_val, gradient_clip_algorithm
    ):
        # 两个网络分别裁剪：合并裁剪时，价值网络的大梯度会压低策略网络的更新幅度
        for network in (self.actor, self.critic):
            nn.utils.clip_grad_norm_(
                network.parameters(),
                max_norm=1.0,                  # 梯度范数上限为 1
            )


class Batches(list):
    """一轮训练的全部小批，按顺序交给 Lightning。

    不使用生成器：Lightning 从第二轮起会从头读取两次，生成器会因此缺失第一批。
    不直接返回 list：其中每一批会被当成单独的数据源。
    """


class RolloutData(L.LightningDataModule):
    """每一轮用当前策略在仿真中采集一批新数据，更新后即丢弃。"""

    def __init__(self, env, model):
        super().__init__()
        self.env = env                         # 数千台并行仿真的机器人
        self.model = model                     # 正在训练的策略与价值网络
        self.observation, _ = env.reset()      # 全部机器人回到初始状态

    def train_dataloader(self):
        rollout = self.collect()               # 每台机器人运行 24 步
        self.add_advantage(rollout)            # 估计每一步的优势
        return self.batches(rollout)           # 切成小批，由 Lightning 逐批训练

    @torch.no_grad()
    def collect(self):
        """每台机器人运行 24 步，返回形状为 [24, 台数] 的数据。"""
        steps = []
        for _ in range(24):
            step = TensorDict(self.observation, batch_size=[self.env.num_envs])
            self.model.actor(step)             # 采样动作，写入动作及其对数概率
            self.model.critic(step)            # 估计价值，写入 state_value
            result = self.env.step(step["action"])
            self.observation, reward, terminated, truncated, info = result
            step["reward"] = reward[:, None]
            step["terminated"] = terminated[:, None]   # 摔倒：回合终止
            step["truncated"] = truncated[:, None]     # 达到时长上限：回合截断
            step["mine"] = info["mine"][:, None]       # 这一步是否由本策略控制
            self.model.actor_norm.update(self.observation["observation"])
            self.model.critic_norm.update(self.observation["critic_observation"])
            steps.append(step)
        return torch.stack(steps)

    @torch.no_grad()
    def add_advantage(self, rollout):
        """计算每一步的优势与价值目标，写回 rollout。"""
        value = rollout["state_value"]
        last = self.model.critic(TensorDict(self.observation))["state_value"]
        after = torch.cat([value[1:], last[None]])               # 下一步的价值
        after = torch.where(rollout["truncated"], value, after)  # 截断处取自身价值
        advantage, rollout["value_target"] = generalized_advantage_estimate(
            gamma=0.99,                        # 折扣因子：有效视野约 2 秒
            lmbda=0.95,                        # 在价值估计与实际回报之间折中
            state_value=value,                 # 这一步的价值
            next_state_value=after,            # 下一步的价值
            reward=rollout["reward"],          # 这一步的奖励
            done=rollout["terminated"] | rollout["truncated"],
            terminated=rollout["terminated"],
            time_dim=0,                        # 第 0 维是时间
        )
        rollout["advantage"] = self.normalize(advantage, rollout["mine"])

    def normalize(self, advantage, mine):
        """减均值、除以标准差。

        由其他策略控制的步记 0：动作不由本策略产生，只用于训练价值网络。
        """
        own = advantage[mine]
        advantage = (advantage - own.mean()) / (own.std() + 1e-8)
        # 除以占比，使平均值与只统计本策略的步一致
        return torch.where(mine, advantage, 0) / mine.float().mean()

    def state_dict(self):
        return {"round": self.env.round}       # 存盘时同时记录训练轮数

    def load_state_dict(self, state):
        self.env.round = state["round"]        # 续训时恢复相应的难度

    def batches(self, rollout):
        """打乱后切成 4 个小批，重复使用 5 遍。"""
        samples = rollout.flatten()            # [24, 台数] 展平为逐条样本
        order = torch.randperm(len(samples), device=samples.device)
        return Batches([samples[rows] for rows in order.chunk(4)] * 5)
