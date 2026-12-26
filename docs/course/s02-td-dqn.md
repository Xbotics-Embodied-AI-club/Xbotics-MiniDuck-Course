# S02 时序差分与 DQN

直接求解贝尔曼方程，要先知道状态转移的概率。本讲改用采样的数据估计价值：先比较蒙特卡洛与时序差分两种方法，再介绍用价值选择动作的 SARSA、Q 学习与 DQN，最后把三种算法都实现一遍。

## 视频（旧版）

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117552449591232&amp;bvid=BV1es4G6ZExV&amp;cid=43295506974&amp;p=1&amp;autoplay=0&amp;t=765" loading="lazy" title="选修 S02：时序差分与 DQN（旧版）" allowfullscreen></iframe></div>

这段视频同时讲解 S01 和 S02，本讲从 12:43 开始。视频使用 1.0 之前的版本，记号和代码以课件与 notebook 为准。

## 课件

```{include} ../_slides/S02-td-dqn.md
```

## 动手：悬崖行走与倒立摆

打开 [`s02_sarsa_dqn.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/S02-td-dqn/s02_sarsa_dqn.ipynb)（[怎样打开](index.md#打开-notebook)）。不需要显卡，全部运行约 5 分钟。

:::{container} duck-stack
| 算法 | 环境 | 结果 |
| --- | --- | --- |
| SARSA | 悬崖行走，48 个状态 | 学到离悬崖较远的路线 |
| Q 学习 | 悬崖行走，48 个状态 | 学到紧贴悬崖的最短路线 |
| DQN | 倒立摆，4 个连续的观测 | 评测 20 个回合，平均坚持 450 到 500 步，上限是 500 步 |
:::

小鸭子的动作是 14 个连续的关节角度，无法逐个比较每个动作的价值。下一讲[策略梯度与 REINFORCE](s03-policy-gradient.md)换一种方法，直接调整策略。
