# 06 仿真建模与真机对齐

仿真里练出的策略要直接上真机，仿真里的鸭子就得和真机对得上。这一讲从身体、舵机与时序三块拆解对齐方法：按硬件版本锁定结构、舵机和供电，质量按实物分段称重，每 5 毫秒推进一步物理仿真；用 BAM 舵机模型按角度误差、转速与电压算出力矩，仿真与固件用同一个刚度；两边都按 20 毫秒一拍闭环并做目标低通；最后用同一份走路策略对照仿真与真机的步态。

<div class="bili"><iframe src="https://player.bilibili.com/player.html?bvid=BV1U1CczkE7Y&amp;page=1&amp;autoplay=0" loading="lazy" title="课程 06：仿真建模与真机对齐" allowfullscreen></iframe></div>

```{include} ../_slides/M06-sim-align.md
```

## 对照仓库里的模型与代码

这一讲没有独立 notebook，可以直接对照学员仓里的配置文件与仿真代码：

- 硬件版本与舵机、供电参数：{{hardware_json}}（当前硬件版本 {{hardware}}）
- 结构与质量模型：[`sim_model/structure/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/sim_model/structure)
- 仿真环境与 BAM 执行器接入：[`training/sim/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/training/sim)
- 本机策略查看器（同款 20 毫秒闭环与舵机模型）：[`training/export/viewer.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/training/export/viewer.py)，运行方式见[仿真器](../simulator.md)

学完这一讲，你能从结构、力矩和控制时序三处解释仿真怎样贴近真机，也能分辨「关节力矩跟不上」和「目标下发本身就晚了」这两种现象。
