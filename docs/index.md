# 小鸭子 MiniDuck 使用手册

<div class="duck-hero">
  <div>
    <p class="duck-lead">从零件到能够行走的小鸭子</p>
    <p>MiniDuck 是一台约 25 厘米高、0.79 千克重的双足机器人。按照手册完成组装和遥控，编排一支带配乐的舞蹈，再在仿真中训练自己的策略，部署到小鸭子。</p>
    <p class="duck-buttons"><a class="duck-button is-main" href="_static/web-sim/index.html" target="_blank" rel="noopener">打开在线仿真台</a><a class="duck-button" href="_static/web-sim/dance.html" target="_blank" rel="noopener">打开编舞台</a></p>
  </div>
  <img src="_static/deck/hero.webp" width="614" height="1100" fetchpriority="high" alt="站立的小鸭子，能看见头、躯干和两侧腿部舵机">
</div>

<h2>选一条路线</h2>

::::{container} duck-grid duck-routes
:::{container} duck-card
[买的是散件](assembly/index.md)

给 15 颗舵机编号，按七步装成整机，标定之后就能行走。

1. [装配总览](assembly/index.md)
2. [固件烧录与更新](firmware.md)
3. [上电与连接](power-on.md)
4. [上电标定](calibration.md)
5. [基础使用](basic-use.md)
:::
:::{container} duck-card
[拿到的是整机](power-on.md)

只用一部手机：连接小鸭子的热点，就能遥控它行走、做动作和跳舞。

1. [上电与连接](power-on.md)
2. [固件烧录与更新](firmware.md)
3. [基础使用](basic-use.md)
4. [让小鸭子跳舞](dance.md)
:::
:::{container} duck-card
[还没有小鸭子](simulator.md)

在浏览器中遥控和编舞，运行的是与真机相同的策略，不需要安装。

1. [在线仿真台](simulator.md)
2. [编一支舞](dance.md#编一支舞)
3. [用 Python 控制](pyduck.md)
:::
:::{container} duck-card
[学习强化学习](course/index.md)

15 讲课程，从基本概念学到把自己训练的策略部署到小鸭子。

1. [课程表](course/index.md)
2. [主线 10 讲，从 01 开始](course/01-miniduck.md)
3. [选修 5 讲，算法的推导](course/s01-value-bellman.md)
:::
::::

## 当前版本

| 项目 | 版本 |
| --- | --- |
| 手册与代码 | {{course_version}} |
| 硬件版本 | {{hardware}}（{{servo}}，{{board}}） |
| 固件 | {{firmware}} |
| 出厂策略 | 起身 · 走路 · 坐站 · 捡东西 · 踢球 · [翻滚]{.duck-nowrap} · 舞蹈跟踪（SuperMimic） |

小鸭子的固件版本与这里不同时，按[固件与策略更新](firmware.md)升级；各版本的变化见[版本与更新日志](versions.md)。代码、仿真模型和策略都在 GitHub 上的[学员仓](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course)。

## 署名

作者：锟酱 · Xbotics 具身智能社区。

仿真模型的来源与授权见 [LICENSE-MODELS.md](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/LICENSE-MODELS.md)。在上游模型的基础上，我们更换了电池与电路板，按实物称重修正了质量，并改用飞特 HD-1910 舵机。

```{toctree}
:hidden:
:caption: 散件装配

assembly/index
assembly/prep
assembly/right-leg
assembly/left-leg
assembly/hip
assembly/legs-on
assembly/neck
assembly/head
assembly/finish
```

```{toctree}
:hidden:
:caption: 开机与使用

firmware
power-on
calibration
basic-use
dance
```

```{toctree}
:hidden:
:caption: 仿真与编程

simulator
pyduck
```

```{toctree}
:hidden:
:caption: 课程主线

course/index
course/01-miniduck
course/02-rl-problem
course/03-ppo
course/04-train
course/05-reward
course/06-sim-align
course/07-domain-rand
course/08-quant-deploy
course/09-pyduck-sdk
course/10-supermimic
```

```{toctree}
:hidden:
:caption: 课程选修

course/s01-value-bellman
course/s02-td-dqn
course/s03-policy-gradient
course/s04-actor-critic
course/s05-trpo-ppo
```

```{toctree}
:hidden:
:caption: 更新与维护

versions
```
