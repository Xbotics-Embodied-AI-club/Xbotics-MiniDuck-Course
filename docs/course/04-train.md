# 04 跑通一次训练

本讲从随机初始化的网络开始，训练一个走路策略。先看环境接收什么、返回什么，再搭建策略网络、价值网络和损失，然后采集数据、估计优势、划分小批，交给 Lightning 的 `fit(model, data)` 启动训练。训练之后进行批量评测并录像，再把策略导出，在网页仿真台中试跑。

## 视频（旧版）

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117726529984916&amp;bvid=BV1tEkWziENk&amp;cid=44156649568&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 04：跑通一次训练（旧版）" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1tEkWziENk) · 视频使用 1.0 之前的版本，代码以课件和 notebook 为准。

## 课件

```{include} ../_slides/M04-train.md
```

## 动手：从零训练走路

打开 [`m04_train.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M04-train/m04_train.ipynb)（[怎样打开](index.md#打开-notebook)），代码以仓库中的 notebook 为准。训练使用两个框架，**TorchRL** 提供强化学习组件：

```python
# 按名称存取每一步的观测、动作与奖励，下面几个组件都从中读写
from tensordict import TensorDict
# 策略网络：输出高斯分布，从中采样动作；价值网络：估计当前状态的价值
from torchrl.modules import ProbabilisticActor, ValueOperator
# PPO 损失：策略、价值、熵三项
from torchrl.objectives import ClipPPOLoss
# 广义优势估计（GAE）
from torchrl.objectives.value.functional import generalized_advantage_estimate
```

notebook 中用它们编写两个类：`PPOModule` 包含策略网络、价值网络与损失，`RolloutData` 负责采集数据、计算优势和划分小批。

**PyTorch Lightning** 管理训练循环：取数据、计算损失、反向传播、更新参数、存盘、记录日志，全部在最后一行 `fit` 中完成：

```python
import lightning as L
from miniduck_sim import DuckEnv
from training.ppo import PPOModule, RolloutData  # 仓库中也有这两个类，可以对照

env = DuckEnv("walk", num_envs=4096, seed=1)     # 并行仿真 4096 台机器人
model = PPOModule()                              # 策略网络、价值网络与损失
data = RolloutData(env, model)                   # 每一轮用最新的策略重新采集数据
L.Trainer(max_epochs=300, reload_dataloaders_every_n_epochs=1).fit(model, data)
```

notebook 先训练 300 轮，走通完整流程。使用 12 GB 的显卡时改成 2048 台，在 RTX 3080 Ti 上约 12 分钟，256 台机器人的评测成功率约 80%。同一份策略每次评测，成功的台数会相差十台左右，怎样比较两份策略见[域随机化](07-domain-rand.md#逐台比较两份策略)。之后把策略导出成 `velstand-flat.mdp`，拖入<a href="../_static/web-sim/index.html" target="_blank" rel="noopener">网页仿真台</a>，就能用键盘控制它行走。

完整的走路训练需要 6000 轮，在 RTX 3080 Ti 上约 4 小时。在学员仓根目录用一条命令启动，途中定期评测、保存权重：

```{code-block} bash
:class: duck-wrap-code

# 从零训练 6000 轮
uv run python -m training.train walk --out runs/walk
# 中断后继续
uv run python -m training.train walk --out runs/walk --resume
```

训练其他动作只需更换名称：`standup`、`sitstand`、`ground_pick`、`ball_kick`、`roulade`。部署到小鸭子的步骤在[模型量化与真机部署](08-quant-deploy.md)中介绍。

下一讲[改奖励，训自己的版本](05-reward.md)从训练好的走路策略出发，修改一项奖励，训练出不同的步态。
