"""训练中的附加功能，每个类负责一项，按需加入 `L.Trainer(callbacks=[...])`。

- `WidenRandomization`：随机化范围由小到大
- `AdaptiveLearningRate`：按策略的变化幅度调整学习率
- `EntropySchedule`：后期减小探索
- `Symmetry`：左右对称
- `Examine`：定期评测
- `EpisodeLog`：记录回合长度、各项奖励与终止原因
"""
import math

import lightning as L
import torch
from torch.distributions import Normal, kl_divergence

from miniduck_sim.mirror import JOINTS, POLICY_VIEW, mirror
from training.evaluate import EXAMS, as_policy, examine

EACH_ROUND = {"on_step": False, "on_epoch": True}      # 只记录每轮的平均值


class WidenRandomization(L.Callback):
    """随机化范围由小到大：先在标称参数附近学会动作，再放宽到全部范围。

    SuperMimic 不使用：它从一开始就在全部范围内训练。
    """

    def __init__(self, start=0.25, rounds=2000):
        self.start = start                     # 初始范围占全部范围的比例
        self.rounds = rounds                   # 放宽到全部范围所需的轮数

    def on_fit_start(self, trainer, model):
        self.widen(trainer)

    def on_train_epoch_end(self, trainer, model):
        self.widen(trainer)

    def widen(self, trainer):
        env = trainer.datamodule.env
        share = min(env.round / self.rounds, 1.0)
        env.randomization_width = self.start + (1 - self.start) * share


class AdaptiveLearningRate(L.Callback):
    """按策略的变化幅度调整学习率：变化过大则减小，过小则增大。"""

    def __init__(self, target=0.01):
        self.target = target                   # 新旧策略 KL 散度的目标值

    def on_train_batch_start(self, trainer, model, batch, batch_idx):
        change = self.change(model, batch)
        group, = trainer.optimizers[0].param_groups
        if change > 2 * self.target:
            group["lr"] = max(group["lr"] / 1.5, 1e-5)
        elif 0 < change < self.target / 2:
            group["lr"] = min(group["lr"] * 1.5, 1e-2)
        model.log_dict({"kl": change, "learning_rate": group["lr"]}, **EACH_ROUND)

    @torch.no_grad()
    def change(self, model, batch):
        """当前策略相对采样时策略的 KL 散度。"""
        own = batch[batch["mine"][:, 0]]
        before = Normal(own["loc"], own["scale"])
        now = Normal(*model.actor[0].module(own["observation"]))
        return float(kl_divergence(before, now).sum(dim=1).mean())


class EntropySchedule(L.Callback):
    """后期减小探索，使动作更精细：从指定轮数起改用给定的熵系数。"""

    def __init__(self, by_round):
        self.by_round = by_round               # {起始轮数: 熵系数}

    def on_train_epoch_start(self, trainer, model):
        for start, weight in sorted(self.by_round.items()):
            if trainer.datamodule.env.round >= start:
                model.loss_fn.entropy_coeff.fill_(weight)


class Symmetry(L.Callback):
    """左右对称：观测左右镜像时，动作也应左右镜像，对两者的偏差加以惩罚。"""

    def __init__(self, weight, max_tilt_deg=180):
        self.weight = weight                   # 对称损失的权重
        self.max_tilt_deg = max_tilt_deg       # 只在倾斜不超过这一角度时生效

    def on_train_batch_start(self, trainer, model, batch, batch_idx):
        self.batch = batch

    def on_after_backward(self, trainer, model):
        seen = self.batch["observation"]
        upright = -seen[:, 5] >= math.cos(math.radians(self.max_tilt_deg))
        seen = seen[upright & self.batch["mine"][:, 0]]
        if len(seen):
            flipped = model(mirror(seen, *POLICY_VIEW))        # 镜像观测下的动作
            wanted = mirror(model(seen), JOINTS).detach()      # 原动作的镜像
            loss = (flipped - wanted).square().mean()
            (self.weight * loss).backward()    # 与 PPO 的梯度相加，一起更新
            model.log("symmetry", loss.detach(), **EACH_ROUND)


class Examine(L.Callback):
    """定期评测，结果写入日志，用于选出最好的一份权重。"""

    def __init__(self, skill, every=500):
        self.exams = EXAMS.get(skill, (skill,))        # 评测哪些场景
        self.every = every                     # 评测间隔（轮）

    def on_train_epoch_end(self, trainer, model):
        if (trainer.current_epoch + 1) % self.every:
            return
        for exam in self.exams:
            result = examine(exam, as_policy(model))
            name = "exam" + exam.removeprefix(self.exams[0])   # 附加场景另起名称
            model.log_dict({
                f"{name}_achieved": result.achieved.mean(),    # 成功率
                f"{name}_fell": result.fell.mean(),            # 摔倒率
            })


class EpisodeLog(L.Callback):
    """统计本轮结束的回合：平均步数、各项奖励与终止原因，写入日志。"""

    def on_train_epoch_end(self, trainer, model):
        model.log_dict(trainer.datamodule.env.episode_report())
