# 08 模型量化与真机部署

训练时，策略网络的每个权重是 32 位浮点数，走路策略约 790 KB。小鸭子的主控芯片 ESP32-S3 片内内存只有 512 KB，并且要在每个 20 毫秒的控制步内完成推理。把权重量化为 8 位整数之后，文件缩小到 214 KB，还能使用芯片的向量指令，一条指令同时完成 16 次乘加。本讲说明怎样用 8 位整数表示浮点数，再把自己训练的策略部署到小鸭子。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862157000518&amp;bvid=BV1gK2WzJEWT&amp;cid=44848844495&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 08：模型量化与真机部署" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV1gK2WzJEWT)

## 课件

```{include} ../_slides/M08-quant-deploy.md
```

## 从训练到真机

以走路为例，在学员仓根目录按四步操作。

<h3>第一步，导出</h3>

一条命令完成转换、量化和逐项校验：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.export walk --checkpoint runs/walk/last.ckpt \
  --out runs/walk/2026-11-26-hd1910/velstand-slope
```

导出目录的上一级是硬件版本，目录名是策略的名称。目录中的几份文件用途不同：

| 文件 | 用途 |
| --- | --- |
| `velstand-flat.mdp` | 机器人与网页仿真台：8 位整数的权重，带硬件版本和校验 |
| `.onnx` 与 `velstand-flat.json` | 网页仿真台：32 位浮点数的网络和运行配置 |
| `_int8.h`、`_int8.npz` | 固件编译和电脑端核对：同一份 8 位整数权重 |
| `MANIFEST.json` | 清单：每个文件的摘要 |

<h3>第二步，在电脑上查看</h3>

把 `velstand-flat.mdp` 拖入<a href="../_static/web-sim/index.html" target="_blank" rel="noopener">网页仿真台</a>，用键盘控制它行走；也可以用命令行查看：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.viewer walk \
  --policy runs/walk/2026-11-26-hd1910/velstand-slope/velstand-flat.mdp
```

<h3>第三步，上传</h3>

连接小鸭子的热点，把 `velstand-flat.mdp` 拖入文件页，点「重启生效」，步骤见[更换策略](../firmware.md#更换策略)。

<h3>第四步，试走</h3>

把小鸭子放在平地上，手在旁边保护，点「启动」，摇杆由小到大逐渐推动。需要换回出厂策略时，在文件页点「恢复出厂」。

各个动作的导出目录名，与机器人上的文件名：

:::{container} duck-stack is-named
| 动作 | 导出目录名 | 机器人上的文件 |
| --- | --- | --- |
| `walk` | `velstand-slope` | `velstand-flat.mdp` |
| `standup` | `standup-slope` | `standup.mdp` |
| `sitstand` | `sitstand` | `sitstand.mdp` |
| `ground_pick` | `ground-pick` | `ground-pick.mdp` |
| `ball_kick` | `ball-kick` | `ball-kick.mdp` |
| `roulade` | `roulade` | `roulade.mdp` |
| `supermimic` | `smimic` | `smimic.mdp` |
:::

## 仿真与真机的控制流程相同

策略能够直接用于真机，是因为训练时每一个控制步的处理与机器人上完全相同：读取传感器，归一化，网络推理，低通滤波，取整到舵机刻度，下发给舵机。

| 环节 | 仿真与真机的设置 |
| --- | --- |
| 控制步 | 20 毫秒 |
| 低通滤波 | 每一步走完到新目标的 70%（腿）、50%（头颈） |
| 舵机刻度 | 一圈 4096 格 |
| 舵机刚度 | P = 5 |

机器人按 8 位整数推理，运算规则与 [`deploy/int8.py`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/deploy/int8.py) 相同。`.mdp` 自带一组测试数据，机器人载入策略时先用它核对计算结果。

下一讲[用 Python 指挥小鸭子](09-pyduck-sdk.md)用程序控制它的动作。
