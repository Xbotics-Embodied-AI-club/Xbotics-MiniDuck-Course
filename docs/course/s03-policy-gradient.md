# S03 策略梯度与 REINFORCE

从本讲开始，用三讲逐步写出 PPO，每一讲增加一个部分。本讲是第一个版本 REINFORCE：推导期望回报对策略参数的梯度，再用采样得到的回报给每个动作加权，回报高的动作，概率就提高。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862358327259&amp;bvid=BV1Em2pzaEZj&amp;cid=44850417374&amp;p=1&amp;autoplay=0" loading="lazy" title="选修 S03：策略梯度与 REINFORCE" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1Em2pzaEZj)

## 课件

```{include} ../_slides/S03-policy-gradient.md
```

## 动手：用 REINFORCE 训练走路

打开 [`s03_reinforce.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/S03-policy-gradient/s03_reinforce.ipynb)（[怎样打开](index.md#打开-notebook)）。环境、网络和训练循环与[跑通一次训练](04-train.md)相同，只改写两处：每一步的权重改为折扣回报，损失改为对数概率乘以权重。

训练 1500 轮。4096 台机器人约占 11 GB 显存，约 75 分钟；12 GB 的显卡改成 2048 台，约占 6 GB，在 RTX 3080 Ti 上约 1 小时。

训练之后让 512 台机器人向前走，10 秒内净位移超过 1 米的是 0 台，起步后不久就会摔倒。这是正常的结果：只用一段回报估计每个动作的权重，波动很大，学习很慢。下一讲[Actor-Critic 与广义优势估计](s04-actor-critic.md)加入价值网络，减小这种波动。
