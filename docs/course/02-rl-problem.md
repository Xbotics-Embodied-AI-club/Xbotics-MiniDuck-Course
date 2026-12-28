# 02 强化学习的数学表达

智能体与环境、观测、动作与奖励，回合与回报、折扣因子，随机策略与训练目标；最后创建小鸭子的仿真环境，运行一步，再运行一段。

## 视频（旧版）

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117541259186568&amp;bvid=BV1xExx6jEGW&amp;cid=43240456914&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 02：强化学习的数学表达（旧版）" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1xExx6jEGW) · 视频使用 1.0 之前的版本，代码以课件和 notebook 为准。

## 课件

```{include} ../_slides/M02-rl-problem.md
```

## 策略与环境怎样交换信息

::::{container} duck-split is-middle
:::{container}
1. 仿真环境把**观测**交给策略。
2. 策略选出**动作**，由小鸭子执行。
3. 环境返回**奖励**和下一步的观测。
:::
<figure>
  <img src="../_static/deck/simulator.webp" width="1200" height="900" alt="这节课的环境：仿真里的小鸭子">
</figure>
::::

## 动手

打开[本讲的 notebook](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M02-rl-math/m02_env.ipynb)（[怎样打开](index.md#打开-notebook)），创建仿真环境，让机器人运行一步，再运行一段，把各步的奖励累加成回报。仿真在显卡上运行，需要带 NVIDIA 显卡的 Linux 电脑，1 GB 显存即可。

```python
import torch
from miniduck_sim import DuckEnv

env = DuckEnv("walk", num_envs=16, seed=1)       # 并行仿真 16 台机器人
observation, info = env.reset()                  # 全部机器人回到初始状态
action = torch.zeros(16, 14, device="cuda")      # 全零：14 个关节都保持站姿
# 运行一步，20 毫秒
observation, reward, terminated, truncated, info = env.step(action)
```

代码以仓库中的 notebook 为准。

训练的目标是让期望回报尽可能大。每一轮训练怎样更新策略的参数，见下一讲[一集讲清 PPO](03-ppo.md)。
