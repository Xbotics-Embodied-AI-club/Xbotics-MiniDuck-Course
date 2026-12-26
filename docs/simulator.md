# 在线仿真台

浏览器中的小鸭子与真机是同一个硬件版本 {{hardware}}，运行同样的出厂策略。打开网页就能遥控它，不需要安装，也不需要真机。

<p class="duck-buttons"><a class="duck-button is-main" href="_static/web-sim/index.html" target="_blank" rel="noopener">打开在线仿真台</a><a class="duck-button" href="_static/web-sim/dance.html" target="_blank" rel="noopener">打开编舞台</a></p>

<figure>
  <img src="_static/deck/web-sim-hero.webp" width="1440" height="900" alt="网页仿真台：左侧是走路的小鸭子和动作按钮，右侧是角速度、重力、速度、关节角度和 61 维观测的实时曲线">
  <figcaption>左侧是 MuJoCo 物理仿真和动作按钮，右侧的示波器实时显示传感器、关节角度和策略的 61 维观测。</figcaption>
</figure>

编舞使用另一个网页，见[让小鸭子跳舞](dance.md)。

## 在仿真台中操作

页面加载完成之后，小鸭子自动站稳。

| 按键 | 效果 |
| --- | --- |
| {kbd}`W`、{kbd}`S` | 前进（最快 0.35 米/秒）、后退（最快 0.25 米/秒） |
| {kbd}`A`、{kbd}`D` | 左右平移 |
| {kbd}`Q`、{kbd}`E` | 左右转向 |
| 方向键 | 抬头、低头、左右转头 |
| {kbd}`J`、{kbd}`K` | 坐下、起立 |
| {kbd}`1`、{kbd}`2`、{kbd}`3` | 捡东西、踢球、前滚翻 |
| {kbd}`M`、{kbd}`G` | 张嘴、播放叫声 |
| {kbd}`L` | 卸力，再按一次重新启动 |
| 空格、{kbd}`R` | 急停、恢复站姿 |

- **施加推力**：按住 {kbd}`Shift`，用鼠标左键拖动机身，观察它怎样保持平衡，或者摔倒之后怎样起身。
- **放置球**：点左上角「放球到脚前」，再点「踢球」；头部的测距传感器也能测到它。
- **试跑自己训练的策略**：把[导出目录](#运行自己训练的策略)中的 `.mdp` 拖入页面，或者点右上角「载入本地 .mdp / .onnx」选择文件。它只代替对应的动作，其他动作不变，可以一次拖入多份；点「切回出厂 6 技能」恢复。

## 在线版与本机版

:::{container} duck-stack
| 版本 | 需要安装 | 功能 |
| --- | --- | --- |
| <a href="_static/web-sim/index.html" target="_blank" rel="noopener">在线仿真台</a> | 不需要 | 六个出厂动作、键盘控制、推动机身、放球、示波器，拖入自己的 `.mdp` 或 `.onnx` 试跑 |
| 本机仿真台 | [[课程环境](course/01-miniduck.md#安装课程环境)]{.duck-nowrap} | 以上全部，另有 [Python 控制](pyduck.md)和手机扫码遥控 |
:::

## 在自己的电脑上启动

先[安装课程环境](course/01-miniduck.md#安装课程环境)，再在学员仓根目录启动本机仿真台：

```{code-block} bash
:class: duck-wrap-code

uv run python web_sim/scripts/serve.py
```

用浏览器打开 `http://127.0.0.1:4173/`。点右上角「手机遥控」会显示二维码。手机和电脑连接同一个局域网时，扫码之后手机就是遥控器，界面与真机的遥控页相同。

## 运行自己训练的策略

训练得到的权重用一条命令导出，真机和仿真台使用同一个文件（训练的方法见[跑通一次训练](course/04-train.md)）：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.export walk --checkpoint runs/walk/last.ckpt \
  --out runs/walk/2026-11-26-hd1910/velstand-slope
```

导出目录中的 `velstand-flat.mdp` 就是这个文件。先把它拖入仿真台的页面，用键盘控制它行走，没有问题再[上传到真机](firmware.md#更换策略)。也可以用命令行查看：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.viewer walk \
  --policy runs/walk/2026-11-26-hd1910/velstand-slope/velstand-flat.mdp
```

不加 `--policy` 时查看出厂策略。有显示器时打开 MuJoCo 窗口；没有显示器，或加上 `--browser` 时，在浏览器中查看，终端会显示网址，页面上的滑块用来设置行走的速度。
