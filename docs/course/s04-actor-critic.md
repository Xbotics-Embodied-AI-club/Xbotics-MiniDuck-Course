# S04 Actor-Critic 与广义优势估计

三个版本中的第二个，A2C：在 REINFORCE 上增加一个价值网络。价值网络估计当前状态的平均回报，动作的权重由回报改为它与平均水平的差，也就是优势。本讲再推导广义优势估计，把后面各步的误差折扣之后累加，在偏差与方差之间取得平衡。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862442211260&amp;bvid=BV1W62pzTE3B&amp;cid=44850940785&amp;p=1&amp;autoplay=0" loading="lazy" title="选修 S04：Actor-Critic 与广义优势估计" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1W62pzTE3B)

## 课件

```{include} ../_slides/S04-actor-critic.md
```

## 动手：把 REINFORCE 改成 A2C

打开 [`s04_a2c.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/S04-actor-critic/s04_a2c.ipynb)（[怎样打开](index.md#打开-notebook)）。同样改写两处：权重由回报改为优势，损失增加一项价值误差。显存与训练时间和[上一讲](s03-policy-gradient.md)相同。

训练 1500 轮之后，平均回合时长达到 15.9 秒，上限是 20 秒；让 512 台机器人向前走，10 秒内净位移超过 1 米的有 176 台。机器人已经能够站稳，但步幅还小。

A2C 没有限制每次更新的幅度，每批数据也只能使用一遍。下一讲[从 TRPO 到 PPO](s05-trpo-ppo.md)解决这两个问题。
