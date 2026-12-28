# 03 一集讲清 PPO

同一个网络从零训练：第 0 轮无法站立，第 6000 轮行走整齐。网络结构没有变化，变化的是参数。本讲说明每一轮训练怎样更新参数：把期望回报写成参数的函数，用梯度确定更新的方向；用采样得到的动作估计梯度，用价值网络提供参照；用概率比与裁剪限制每次更新的幅度；最后对应到小鸭子的一轮训练。

## 视频（旧版）

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117722989992012&amp;bvid=BV1Tzk1zaEnt&amp;cid=44156519455&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 03：一集讲清 PPO（旧版）" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1Tzk1zaEnt) · 视频使用 1.0 之前的版本，记号和数字以课件为准。

## 课件

```{include} ../_slides/M03-ppo.md
```

学完本讲，你能用三格走廊手算一次参数更新，说明 PPO 为什么使用优势、在哪里裁剪，以及小鸭子的一轮训练分为哪三步。想知道这些公式怎样推导出来，可以读选修[S01 价值函数与贝尔曼方程](s01-value-bellman.md)到[S05 从 TRPO 到 PPO](s05-trpo-ppo.md)，不读也不影响后面的主线。

下一讲[跑通一次训练](04-train.md)使用同一套 PPO，从零训练走路。
