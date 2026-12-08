# 03 一集讲清 PPO：沿着回报往上爬

同一个网络从第 0 轮站不稳练到第 6000 轮整齐地走，网络结构没变，变的是参数。这一讲讲每一轮训练怎样改参数：把多局的平均回报写成参数的函数，用梯度决定往哪个方向调；用采到的动作估计梯度，用价值网络给优势找参照；用概率比值和裁剪限制每次更新走多远；最后落到小鸭子的一轮训练。

<div class="bili"><iframe src="https://player.bilibili.com/player.html?bvid=BV1Tzk1zaEnt&amp;page=1&amp;autoplay=0" loading="lazy" title="课程 03：一集讲清 PPO" allowfullscreen></iframe></div>

```{include} ../_slides/M03-ppo.md
```

学完这一讲，你能用三格走廊手算一次参数更新，说清 PPO 为什么看优势、在哪里裁剪，以及小鸭子的一轮训练分哪三步。下一讲[主线 04](04-train.md)用同一套 PPO 从零练平地直走。
