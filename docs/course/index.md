# 课程表

《小鸭子带你学强化学习》共 15 讲。主线 10 讲从强化学习的基本概念开始，训练出走路的策略，把它部署到小鸭子，最后用一份通用策略执行自己编排的舞蹈。选修 5 讲推导主线使用的算法。

<figure>
  <img src="../_static/deck/sim-to-real.webp" width="1000" height="563" alt="并排展示小鸭子在仿真和真机上的动作">
  <figcaption>同一份策略：左边是仿真，右边是真机。</figcaption>
</figure>

## 从哪里开始

从主线 01 开始，按顺序学到 10，每一讲都用到前面的结果。学习主线不依赖选修，想知道算法怎样推导出来，再读选修。

<p class="duck-buttons"><a class="duck-button is-main" href="01-miniduck.html">从主线 01 开始</a></p>

每一讲先看课件；有动手代码的，再打开 notebook 跟着做。标有「旧版」的视频使用 1.0 之前的版本，界面、命令和代码以课件与 notebook 为准。

| 条件 | 能学到哪里 |
| --- | --- |
| [有 NVIDIA 显卡]{.duck-nowrap} | 显存 12 GB 以上可以完成全部 15 讲，系统使用 Ubuntu 22.04 或 24.04 |
| 没有显卡 | 可以看全部课件，使用[在线仿真台](../simulator.md)，运行主线 09 和选修 S02 的 notebook |
| 没有小鸭子 | 训练、评测和编程都在仿真中完成；主线 01 的遥控改用在线仿真台，主线 08 只差最后的上传与试走 |

## 主线

四个阶段，按顺序学习。

:::{container} duck-stack duck-groups duck-lessons
| 阶段 | 讲次 | 课件与视频 | 动手代码 |
| --- | --- | --- | --- |
| 基础 | [01 上手 MiniDuck](01-miniduck.md) [遥控它行走，认识舵机和传感器，安装课程环境与烧录固件]{.duck-about} | [课件](01-miniduck.md#课件)、[视频](https://www.bilibili.com/video/BV1rFxe6hEdr) | — |
| | [02 强化学习的数学表达](02-rl-problem.md) [观测、动作、奖励与回报，在仿真中运行一步]{.duck-about} | [课件](02-rl-problem.md#课件)、[视频（旧版）](https://www.bilibili.com/video/BV1xExx6jEGW) | [`M02-rl-math`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/M02-rl-math) |
| | [03 一集讲清 PPO](03-ppo.md) [每一轮训练怎样更新参数：梯度、优势与裁剪]{.duck-about} | [课件](03-ppo.md#课件)、[视频](https://www.bilibili.com/video/BV1Tzk1zaEnt) | — |
| 训练 | [04 跑通一次训练](04-train.md) [从随机初始化的网络训练出走路的策略，评测并导出]{.duck-about} | [课件](04-train.md#课件)、[视频](https://www.bilibili.com/video/BV1tEkWziENk) | [`M04-train`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/M04-train) |
| | [05 改奖励，训自己的版本](05-reward.md) [修改一项奖励的权重，训练出不同的步态]{.duck-about} | [课件](05-reward.md#课件)、[视频](https://www.bilibili.com/video/BV1H2kazJE5T) | [`M05-reward`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/M05-reward) |
| 从仿真到真机 | [06 仿真建模与真机对齐](06-sim-align.md) [质量、舵机力矩和控制时序怎样与真机一致]{.duck-about} | [课件](06-sim-align.md#课件)、[视频](https://www.bilibili.com/video/BV1KV2WzyEDt) | — |
| | [07 域随机化](07-domain-rand.md) [测不准的参数在训练中随机变化，适应各种差别]{.duck-about} | [课件](07-domain-rand.md#课件)、[视频](https://www.bilibili.com/video/BV1oqU7zDEvE) | — |
| | [08 模型量化与真机部署](08-quant-deploy.md) [把策略量化成 8 位整数，上传到小鸭子试走]{.duck-about} | [课件](08-quant-deploy.md#课件)、[视频](https://www.bilibili.com/video/BV1gK2WzJEWT) | — |
| 应用 | [09 用 Python 指挥小鸭子](09-pyduck-sdk.md) [程序读取传感器，遇到障碍就停止，再连接真机]{.duck-about} | [课件](09-pyduck-sdk.md#课件)、[视频](https://www.bilibili.com/video/BV1gK2WzJEZR) | [`M09-pyduck-sdk`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/M09-pyduck-sdk) |
| | [10 SuperMimic 通用动作跟踪](10-supermimic.md) [一份策略跟踪各种动作，执行自己编排的舞蹈]{.duck-about} | [课件](10-supermimic.md#课件)、[视频](https://www.bilibili.com/video/BV13P2WzDETi) | [`M10-supermimic`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/M10-supermimic) |
:::

## 选修

S01 到 S05 是一条连续的推导：从价值函数开始，逐步得到主线 03 使用的 PPO，要按顺序学。

:::{container} duck-stack duck-groups duck-lessons
| 推导 | 讲次 | 课件与视频 | 动手代码 |
| --- | --- | --- | --- |
| PPO | [S01 价值函数与贝尔曼方程](s01-value-bellman.md) [什么是价值，怎样计算，用三格走廊手算]{.duck-about} | [课件](s01-value-bellman.md#课件)、[视频](https://www.bilibili.com/video/BV1es4G6ZExV) | — |
| | [S02 时序差分与 DQN](s02-td-dqn.md) [由采样的数据估计价值，再用价值选择动作]{.duck-about} | [课件](s02-td-dqn.md#课件)、[视频](https://www.bilibili.com/video/BV1H62pzTEd1) | [`S02-td-dqn`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/S02-td-dqn) |
| | [S03 策略梯度与 REINFORCE](s03-policy-gradient.md) [直接改进策略，写出第一个版本]{.duck-about} | [课件](s03-policy-gradient.md#课件)、[视频](https://www.bilibili.com/video/BV1C62pzTEA9) | [`S03-policy-gradient`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/S03-policy-gradient) |
| | [S04 Actor-Critic 与广义优势估计](s04-actor-critic.md) [用价值网络减小方差，得到 A2C]{.duck-about} | [课件](s04-actor-critic.md#课件)、[视频](https://www.bilibili.com/video/BV1W62pzTE3B) | [`S04-actor-critic`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/S04-actor-critic) |
| | [S05 从 TRPO 到 PPO](s05-trpo-ppo.md) [限制每次更新的幅度，一批数据重复使用]{.duck-about} | [课件](s05-trpo-ppo.md#课件)、[视频](https://www.bilibili.com/video/BV1H62pzTEZK) | [`S05-trpo-ppo`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/S05-trpo-ppo) |
:::

## 打开 notebook

动手代码在学员仓的 [`notebooks/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks) 中，每一讲一个文件夹，文件夹名就是讲次。先按[主线 01](01-miniduck.md#安装课程环境)安装课程环境，整门课只装一次。以后每一讲，在学员仓根目录直接打开：

```bash
uv run jupyter lab notebooks/
```

走路训练 4096 台机器人约占 11 GB 显存；使用 12 GB 的显卡时，把 `num_envs` 改成 2048，约占 6 GB。
