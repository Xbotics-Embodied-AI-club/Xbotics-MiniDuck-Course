# 基础使用

所有动作都在遥控页 `http://192.168.4.1` 上控制，打开之前先[连接小鸭子的热点](power-on.md#开机)。

## 启动与卸力

上电几秒之后，小鸭子处于站立姿态，状态条显示「锁定」。这时关节只是保持角度，点「启动」之后，它才开始保持平衡。

::::{container} duck-split is-middle
:::{container}
1. 把小鸭子放在平地上，周围留出空间，手在旁边保护。
2. 点「启动」，按钮变成「再点一次启动」，再点一次。状态条变成「站立」之后，才能行走和跳舞。
:::
```{image} images/remote-locked.webp
:alt: 刚上电时的按钮：黄色框标出「启动」，其余动作是灰的
:width: 390px
:class: duck-image
```
::::

::::{container} duck-split is-small is-middle
:::{container}
启动之后，同一个按钮变成「卸力」，也需要点两次。

| 按钮 | 效果 |
| --- | --- |
| 卸力 | 全身关节立即放松。**先扶住它，或者放到支架上**，再点 |
| 启动 | 卸力之后点它，小鸭子用约 3 秒起立，再开始保持平衡 |
| 锁定 | 保持当前姿态。再点「解锁」就是卸力，同样要先扶住 |
:::
<figure>
  <video class="duck-motion" controls muted playsinline preload="none" width="540" height="540" poster="_static/deck/stand.webp" src="_static/deck/stand.mp4" aria-label="仿真演示：小鸭子起身站稳"></video>
  <figcaption>仿真演示：从放松的姿态起身，到双脚站稳。</figcaption>
</figure>
::::

## 走路

::::{container} duck-split is-reverse
<figure>
  <img src="_static/deck/remote-stick.webp" width="555" height="1201" loading="lazy" alt="遥控页，黄色框标出左侧移动摇杆">
  <figcaption>左边是移动摇杆：上下推动控制前进和后退，左右推动控制转向。</figcaption>
</figure>

:::{container}
<figure>
  <video class="duck-motion" controls muted playsinline preload="none" width="540" height="540" poster="_static/deck/walk.webp" src="_static/deck/walk.mp4" aria-label="仿真演示：小鸭子前进、转向和停止"></video>
  <figcaption>仿真演示：前进，行走中左转，松开摇杆后停止。</figcaption>
</figure>

摇杆由小到大逐渐推动，先慢走，再加速。没有转向指令时，小鸭子自动保持原来的方向。

松开摇杆，它会在半秒内减速停止。「停止」按钮会立即把速度清零，行走时慎用。出现异常时，扶住它，关闭电源开关。
:::
::::

:::{container} duck-stack
| 控件 | 操作 | 效果 |
| --- | --- | --- |
| 移动摇杆（左） | 上下推动 | 前进，最快 0.35 米/秒；后退，最快 0.25 米/秒 |
| 移动摇杆（左） | 左右推动 | 行走中转向 |
| 平移滑块（摇杆下方） | 左右拖动 | 不转向，横向平移 |
| 头部摇杆（右） | 左右推动 | 头部左右转动 |
| 头部摇杆（右） | 上下推动 | 抬头、低头 |
:::

用电脑打开页面时也可以使用键盘：{kbd}`W`、{kbd}`S` 前进后退，{kbd}`Q`、{kbd}`E` 转向，{kbd}`A`、{kbd}`D` 平移，空格停止。

## 张嘴、坐下与起立

::::{container} duck-split is-middle
点「张嘴」，嘴部张开，再点一次合上。点「坐下」，它坐下，状态条变成「坐姿」；点「起立」，它恢复站立。

```{image} images/remote-sit.webp
:alt: 坐下以后的状态条：坐姿，舵机 15/15，7.70 伏，策略是 sitstand
:width: 390px
:class: duck-image
```
::::

## 捡东西、踢球、翻滚

::::{container} duck-split is-middle
站立时，第一排的三个按钮可以使用：点一次，它执行一次对应的动作，完成之后自动恢复站立。其他状态下这三个按钮是灰色的。

```{image} images/remote-actions.webp
:alt: 遥控页底部：第一排是捡东西、踢球、翻滚，第二排是坐下、起立、张嘴，第三排是锁定、卸力和停止
:width: 390px
:class: duck-image
```
::::

:::{container} duck-stack
| 按钮 | 动作 | 准备 |
| --- | --- | --- |
| 捡东西 | 低头时自动张嘴，到达最低处合嘴叼起物体，再恢复站立；站稳之后点「张嘴」松开 | 嘴的前方留出空间 |
| 踢球 | 右脚向前踢 | 它不能检测球的位置，球要放在右脚前方 |
| 翻滚 | 向前翻滚一周，双脚落地 | 清空周围，放在平整的地面上 |
:::

## 跳舞

上传舞蹈之后，平移滑块下方会出现一排舞蹈的名称，站稳 5 秒之后就能播放。编舞、配乐、上传和播放见[让小鸭子跳舞](dance.md)。

## 倒地起身

::::{container} duck-split is-small is-middle
小鸭子摔倒约 1 秒之后，会自动开始起身，不需要任何操作。起身完成时，如果摇杆仍在推动，它会继续行走。

:::{container} duck-photo
![小鸭子倒地后自动起身](images/duck-getting-up.jpg)
:::
::::

## 语音命令

对小鸭子说「小鸭小鸭」，它用叫声应答，之后可以连续说出命令。4 秒内没有语音，它会回到等待唤醒的状态。

| 类别 | 命令词 |
| --- | --- |
| 动作 | 前进、后退、左转、右转、坐下、起立 |
| 叫声 | 叫一声、打招呼、报警、嘀咕、滑行、啄一下、啾一声、询问 |

语音的「前进」「后退」和转向只持续一小段时间，之后自动恢复站立。跳舞时不响应语音，舞蹈结束之后恢复。

## 查看实时数据

调试页 `http://192.168.4.1/debug` 实时显示状态、电池电压、舵机在线数、闭环频率、关节角度和 IMU 读数。站立、行走时闭环频率应为 50 Hz，舵机应为 15/15。

小鸭子在行走中突然停止，或摔倒之后没有起身时，先查看这一页的「事件日志」：倒地、起身、舵机保护和每次开机的原因都有记录，断电之后仍然保留。
