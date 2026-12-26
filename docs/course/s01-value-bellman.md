# S01 价值函数与贝尔曼方程

从某一个状态出发，今后平均能得到多少回报？这个数就是价值。本讲只用一个例子，三格走廊：先算出状态价值、动作价值与优势，再给出严格的定义，最后推导贝尔曼方程，由下一个状态的价值计算当前状态的价值。

## 视频（旧版）

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117552449591232&amp;bvid=BV1es4G6ZExV&amp;cid=43295506974&amp;p=1&amp;autoplay=0" loading="lazy" title="选修 S01：价值函数与贝尔曼方程（旧版）" allowfullscreen></iframe></div>

这段视频同时讲解 S01 和 S02，本讲到 12:43 为止。视频使用 1.0 之前的版本，记号以课件为准。

## 课件

```{include} ../_slides/S01-value-bellman.md
```

学完本讲，你能手算走廊里三个格子的价值 3.6、5.7、8.6，并用优势判断在中间一格应当向哪边走：向右是 +0.8，向左是 −3.3。

走廊的转移概率是已知的，可以直接解方程。转移概率未知时怎样估计价值，见下一讲[时序差分与 DQN](s02-td-dqn.md)。
