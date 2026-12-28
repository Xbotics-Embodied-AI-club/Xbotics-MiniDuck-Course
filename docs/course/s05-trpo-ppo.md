# S05 从 TRPO 到 PPO

三个版本中的最后一个，PPO：限制新旧策略的差别，使一次更新不会让策略突然变差，同一批数据也就能重复使用。本讲先推导 TRPO 的约束优化，再说明 PPO 怎样用裁剪代替约束，最后实现 PPO 的损失，与训练代码中的 `ClipPPOLoss` 逐项对照。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862442207209&amp;bvid=BV1H62pzTEZK&amp;cid=44851003452&amp;p=1&amp;autoplay=0" loading="lazy" title="选修 S05：从 TRPO 到 PPO" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1H62pzTEZK)

## 课件

```{include} ../_slides/S05-trpo-ppo.md
```

## 动手：实现 PPO 的损失

打开 [`s05_ppo.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/S05-trpo-ppo/s05_ppo.ipynb)（[怎样打开](index.md#打开-notebook)）。本讲只改写损失：新旧策略的概率比裁剪到 0.8–1.2，同一批数据使用 5 遍。显存与前两讲相同，4096 台机器人训练 1500 轮约 80 分钟。

三个版本使用同一个环境，都训练 1500 轮，指令都是 0.3 米/秒：

:::{container} duck-stack
| 算法 | 增加的部分 | 平均回合时长达到 8 秒 | 前进速度 | 10 秒走出 1 米 |
| --- | --- | --- | --- | --- |
| [REINFORCE](s03-policy-gradient.md) | 用折扣回报加权 | 未达到 | 0 米/秒 | 0 / 512 台 |
| [A2C](s04-actor-critic.md) | 价值网络与优势 | 第 585 轮 | 0.06 米/秒 | 176 / 512 台 |
| PPO | 裁剪，一批数据用 5 遍 | 第 100 轮 | 0.18 米/秒 | 334 / 512 台 |
:::

到第 1500 轮，PPO 的奖励仍在上升。完整的走路训练使用同一个损失，共 6000 轮，见[跑通一次训练](04-train.md)。

选修主线到这里结束：从价值函数与贝尔曼方程一路推到主线 03 实际使用的 PPO。
