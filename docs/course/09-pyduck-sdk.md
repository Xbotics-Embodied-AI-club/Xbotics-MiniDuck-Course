# 09 用 Python 指挥小鸭子

遥控页上的操作都可以用 Python 完成，程序还能根据传感器读数决定下一步：测到障碍就停止，走完一段就播放叫声，更换策略之后再运行一次。本讲先用 `pyduck` 控制浏览器中的仿真机器人，再修改一行代码，连接真机。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862156998558&amp;bvid=BV1gK2WzJEZR&amp;cid=44848907976&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 09：用 Python 指挥小鸭子" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1gK2WzJEZR)

## 课件

```{include} ../_slides/M09-pyduck-sdk.md
```

## 动手

不需要显卡，也不需要真机。在学员仓根目录打开 [`m09_pyduck_web_sim_demo.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M09-pyduck-sdk/m09_pyduck_web_sim_demo.ipynb)：

```{code-block} bash
:class: duck-wrap-code

uv run jupyter lab notebooks/M09-pyduck-sdk/
```

运行第一格，用浏览器打开它给出的网址，小鸭子站稳之后，再继续运行。

<figure>
  <img src="../_static/deck/web-sim-pyduck.webp" width="1440" height="900" loading="lazy" alt="pyduck 连接网页仿真台，页面顶部显示 pyduck 已连 (1)，小鸭子正在前进">
  <figcaption>程序发送速度指令，浏览器中的小鸭子随之行走。</figcaption>
</figure>

| 步骤 | 内容 |
| --- | --- |
| 连接并读取状态 | 电压、重力方向、角速度、前方距离，15 个舵机的当前位置和目标位置 |
| 控制动作 | 前进、原地转向、坐下、起立、播放叫声、踢球 |
| 遇到障碍时停止 | 前进时读取距离，20 厘米以内测到障碍就停止并转向 |
| 调整参数 | 减小行走的动作幅度，再恢复默认值 |
| 运行自己的策略 | 打包、上传、载入、运行，读取事件日志 |
| 上传舞蹈与配乐 | 把歌曲转换成机器人使用的格式并上传 |

## 连接真机

电脑连接小鸭子的热点，把第一格的 `TARGET = "sim"` 改成 `TARGET = "192.168.4.1"`。先把小鸭子放在平地上，周围留出空间，手在旁边保护。

`drive()` 在后台每秒发送 20 次速度指令，前进最快 0.35 米/秒，后退最快 0.25 米/秒，指令超过上限时按上限执行。程序停止或网络中断时，超过半秒收不到指令，小鸭子会自行停止。

全部接口见 [API.md](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/sdk/pyduck/API.md)，命令行例程在 [`sdk/pyduck/examples/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/sdk/pyduck/examples) 中，课件里的避障程序对应 `02_drive_and_avoid.py`。

下一讲[SuperMimic 通用动作跟踪](10-supermimic.md)用一份策略跟踪各种参考动作。
