# 05 改奖励，训自己的版本

走路、起身、坐站、捡取、踢球、翻滚，六个动作使用同一套 PPO，区别在于起始状态、指令和奖励。本讲先用一段走路记录逐项计算一步的奖励，再扩展到整个回合，区分摔倒终止与达到时长上限；然后介绍奖励设计的原则和六个动作的奖励表；最后修改一项权重，训练自己的步态。

## 视频（旧版）

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117731714146132&amp;bvid=BV1H2kazJE5T&amp;cid=44184374305&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 05：改奖励，训自己的版本（旧版）" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1H2kazJE5T) · 视频使用 1.0 之前的版本，代码和数字以课件与 notebook 为准。

## 课件

```{include} ../_slides/M05-reward.md
```

## 动手：修改一项权重

打开 [`m05_reward.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M05-reward/m05_reward.ipynb)（[怎样打开](index.md#打开-notebook)），代码以仓库中的 notebook 为准。从 M04 完整训练得到的走路权重（`runs/walk/last.ckpt`）出发，继续训练两次，各 300 轮，只有滞空奖励 `air_time` 的权重不同：一次是 3，一次是 0。训练之后在相同的测试场景中，比较每一步的滞空时间和抬脚高度，再对比两段录像。在 RTX 3080 Ti 上训练得到的结果：

:::{container} duck-stack is-named
| 滞空奖励的权重 | 滞空时间 | 抬脚高度 | 成功率 | 摔倒率 |
| --- | --- | --- | --- | --- |
| 3 | 200 毫秒 | 20.0 毫米 | 91% | 8% |
| 0 | 165 毫秒 | 14.2 毫米 | 82% | 13% |
:::

继续训练的前几轮，奖励会先下降，摔倒次数增加，约 150 轮后恢复。第一次更新使用初始的学习率，对已经训练好的策略来说步幅过大，随后学习率自动减小。看到奖励下降时，不要提前停止训练。

走路的全部奖励写在 [`miniduck_sim/tasks/walk.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/tasks/walk.py) 的 `WEIGHTS` 中：正的权重多数表示鼓励，负的权重表示惩罚。可以从这几项开始修改：

:::{container} duck-stack
| 目标 | 修改的项 | 默认值 | 修改方向 |
| --- | --- | --- | --- |
| 滞空更久，抬脚更高 | `air_time` | 3.0 | 增大 |
| 走得更直 | `turn_bias` | −1.5 | 减小，惩罚更重 |
| 动作更平滑 | `action_rate_l2` | −1.0 | 减小，惩罚更重 |
| 头部更稳定 | `head_pose_tracking` | 2.0 | 增大 |
| 停止时双脚落地 | `lifted_feet_when_stopped` | −1.0 | 减小，惩罚更重 |
:::

下一讲[仿真建模与真机对齐](06-sim-align.md)介绍怎样让仿真与真机一致。
