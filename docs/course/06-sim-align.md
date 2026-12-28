# 06 仿真建模与真机对齐

仿真中训练的策略要直接用于真机，仿真中的机器人就必须与真机一致。本讲从机身、舵机和控制时序三个方面说明对齐的方法：按硬件版本确定结构、舵机和供电，质量按实物分段称重，物理仿真每 5 毫秒推进一个子步；用 BAM 舵机模型，由角度误差、转速和电压计算力矩，仿真与固件使用相同的刚度；两边都以 20 毫秒为一个控制步，并对目标做低通滤波；最后用同一份走路策略，对比仿真与真机的步态。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862140221678&amp;bvid=BV1KV2WzyEDt&amp;cid=44848841341&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 06：仿真建模与真机对齐" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1KV2WzyEDt)

## 课件

```{include} ../_slides/M06-sim-align.md
```

## 对应的模型与代码

本讲没有 notebook，可以对照 [`miniduck_sim/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/miniduck_sim) 中的代码阅读：

:::{container} duck-stack
| 内容 | 文件 |
| --- | --- |
| 刚体、关节与碰撞，按实物称重的质量 | [`model/robot.xml`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/model/robot.xml)、[`model/mass.json`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/model/mass.json) |
| 硬件版本 {{hardware}} 的刚度、刻度与供电 | {{hardware_json}} |
| 由动作到力矩：低通、延迟、电机、摩擦 | [`servo.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/servo.py) |
| 34 个传感器读数的来源 | [`sensors.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/sensors.py) |
| 每个回合随机抽取机器人的参数 | [`randomization.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/randomization.py) |
:::

在学员仓根目录运行下面的命令，可以查看出厂策略在这套仿真中的步态：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.viewer walk
```

学完本讲，你能从结构、力矩和控制时序三个方面说明仿真怎样与真机对齐，并区分「关节力矩不足」和「目标下发过晚」这两种现象。

下一讲[域随机化](07-domain-rand.md)介绍怎样处理无法准确测量的参数。
