# 01 上手 MiniDuck

一台用强化学习训练的双足机器人：怎样开机、连接并控制它站立行走，身上有哪些舵机和传感器，从仿真训练到真机部署的完整流程，在电脑上安装课程环境，以及网页无线升级与 USB 烧录固件的方法。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117527887745231&amp;bvid=BV1rFxe6hEdr&amp;cid=44863982670&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 01：上手 MiniDuck" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1rFxe6hEdr)

## 课件

```{include} ../_slides/M01-getting-started.md
```

## 动手：遥控小鸭子

先按[上电与连接](../power-on.md)开机，再照[基础使用](../basic-use.md)逐项操作。没有小鸭子时，改用[在线仿真台](../simulator.md)：动作按钮与遥控页相同，还可以用键盘控制行走。

## 安装课程环境

整门课只需安装一次。需要训练的几讲要使用带 NVIDIA 显卡的 Linux 电脑；仿真台和 `pyduck` 不需要显卡。

1. 安装 [uv](https://docs.astral.sh/uv/)，它按照仓库中的清单安装 Python 和全部依赖。另外安装 `git` 和 `ffmpeg`，分别用于下载仓库和录像。
2. 下载学员仓，安装依赖：

   ```{code-block} bash
   :class: duck-wrap-code

   git clone https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course.git
   cd Xbotics-MiniDuck-Course
   uv sync
   ```

3. 启动本机的网页仿真台，检查环境：

   ```{code-block} bash
   :class: duck-wrap-code

   uv run python web_sim/scripts/serve.py
   ```

   用浏览器打开 `http://127.0.0.1:4173/`，小鸭子自动站稳，说明环境安装完成。

以后每一讲直接[打开 notebook](index.md#打开-notebook)。

## 固件烧录与更新

需要更新小鸭子主控板固件时，按[固件烧录与更新](../firmware.md)下载当前固件，并选择网页无线升级或 USB 烧录。

环境装好之后，下一讲[强化学习的数学表达](02-rl-problem.md)在仿真中运行小鸭子的第一步。
