# 07 域随机化

真机与仿真之间总有差别：更换地面，摩擦就会变化；各个舵机的力矩并不相同；传感器读数存在延迟。能够准确测量的量，在仿真中准确建模；无法准确测量的量，在训练中随机化，让策略适应一个范围内的所有机器人，也就能适应真机。本讲说明哪些量需要随机化、范围怎样确定，以及怎样公平地比较两份策略。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117813234697233&amp;bvid=BV1oqU7zDEvE&amp;cid=44848711638&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 07：域随机化" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1oqU7zDEvE)

## 课件

```{include} ../_slides/M07-domain-rand.md
```

## 每个回合抽取一台机器人

训练时几千台机器人并行仿真。每个回合开始时，每台机器人都从下面的范围中重新抽取参数，各项相互独立，在范围内均匀分布。训练初期只在标称值附近抽取，再逐步扩大到全部范围。

:::{container} duck-groups
| 类别 | 每个回合抽取一次 | 范围 |
| --- | --- | --- |
| 机身与接触 | 躯干质量 | 0.95–1.05 倍 |
| | 躯干重心，三个方向 | ±15 毫米 |
| | 头颈重心，三个方向 | ±10 毫米 |
| | 转子惯量 | 0.90–1.10 倍 |
| | 脚底摩擦系数 | 0.35–1.30 |
| | 外壳摩擦系数 | 0.05–1.30 |
| 舵机 | 最大力矩 | 0.90–1.35 倍 |
| | 最高转速 | 0.75–1.30 倍 |
| | 内部摩擦 | 0.90–1.10 倍 |
| | 齿隙，单边 | 0–1° |
| | 机械限位超出图纸的角度 | 0–15° |
| 通信 | 指令延迟 | 0–40 毫秒 |
| | 丢失一步的指令，沿用上一步的目标 | 概率 0–8% |
| 供电 | 空载电压 | 5.8–6.1 V |
| | 每输出 1 N·m 力矩的压降 | 0.08–0.12 V |
| 传感器 | 关节零位误差 | ±5° |
| | 角速度读数的延迟 | 0–20 毫秒 |
| | 重力方向读数的延迟 | 0–20 毫秒 |
| | 关节速度读数的延迟 | 0–40 毫秒 |
:::

每次读取传感器时还会加入噪声：角速度 ±0.03 弧度/秒，重力方向 ±0.01，关节角 ±0.001 弧度，关节速度 ±0.25 弧度/秒。

躯干质量能够准确称重，只留 5% 的余量；外壳的摩擦差别最大，躺在瓷砖上与躺在地毯上相差约 26 倍，所以范围最宽。

七个动作共用这一组范围，全部写在 [`miniduck_sim/randomization.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/miniduck_sim/randomization.py) 的 `RANGES` 与 `NOISE` 两张表中，修改一处，七个动作同时生效。每个动作的起始状态、指令、坡度、推力和奖励写在 [`miniduck_sim/tasks/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/miniduck_sim/tasks) 中，一个动作一个文件。

## 逐台比较两份策略

比较两份策略时，测试场景必须相同。评测使用固定的 256 台机器人，参数由固定的随机种子抽取，每次都一样，随机化范围取最大：

```{code-block} bash
:class: duck-wrap-code

uv run python -m training.evaluate walk \
  --checkpoint runs/walk/last.ckpt --out runs/walk/exam
```

这条命令分别评测自己训练的策略和出厂策略，列出成功与摔倒的台数，并录制一段视频。显卡上的仿真每次运行都有微小差别：同一份出厂走路策略评测四次，成功的台数在 232 到 245 之间，任意两次之间约有 30 台机器人的结果不同。总数只相差十台左右时，不能说明哪一份更好。

所以比较两份策略时，只看结果不同的机器人。输出中的 `won` 是只有自己的策略成功的台数，`lost` 是只有出厂策略成功的台数：15 台对 22 台属于随机波动，3 台对 17 台才说明有显著差别，这时 `passed` 是 `false`。

下一讲[模型量化与真机部署](08-quant-deploy.md)把训练好的策略量化为 8 位整数，部署到小鸭子。
