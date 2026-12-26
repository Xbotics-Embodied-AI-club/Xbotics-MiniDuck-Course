<div align="center">

# MiniDuck · 小鸭子带你学强化学习

**一台 25 厘米的开源双足机器人：4 行代码在仿真里从零学会行走、起身、前滚翻与编舞，导出一个文件直接跑上真机。**

<p>
  <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/"><img src="https://img.shields.io/badge/使用手册-在线阅读-0b3b75?style=for-the-badge" alt="使用手册"></a>
  <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html"><img src="https://img.shields.io/badge/在线仿真台-打开即玩-1d4ed8?style=for-the-badge" alt="在线仿真台"></a>
  <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year"><img src="https://img.shields.io/badge/在线编舞台-新年快乐鸭-dc2626?style=for-the-badge" alt="在线编舞台 · 新年快乐鸭"></a>
  <a href="https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.2"><img src="https://img.shields.io/badge/Release-v1.0.0--alpha.2-0f766e?style=for-the-badge" alt="v1.0.0-alpha.2"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-475569?style=for-the-badge" alt="Apache-2.0"></a>
</p>

</div>

<table width="100%">
  <tr>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/demo-sim2real.gif" width="100%" alt="仿真到真机同频行走"><br>
      <b>仿真到真机直接迁移</b><br>
      <sub>同一份强化学习策略，仿真与真机步态一致</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/demo-crowd.gif" width="100%" alt="48 台域随机化并行仿真"><br>
      <b>4096 台并行域随机化训练</b><br>
      <sub>19 项物理随机化，单张消费级显卡可训</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/demo-dance.gif" width="100%" alt="SuperMimic 通用跳舞与前滚翻"><br>
      <b>SuperMimic 一策跳百舞</b><br>
      <sub>一个通用策略跟踪任意新编舞蹈与前滚翻</sub>
    </td>
  </tr>
</table>

---

## 30 秒零安装体验

无需配置环境，打开浏览器即可直接运行 MuJoCo 物理仿真与出厂策略：

<table width="100%">
  <tr>
    <td width="50%" align="center" valign="top">
      <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html">
        <img src="docs/images/card-web-sim.png" width="100%" alt="MiniDuck 浏览器在线仿真台">
      </a><br>
      <b><a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html">打开在线物理仿真台 →</a></b><br>
      <sub>键盘遥控 · 61 维实时示波器 · 拖入自己训练的 <code>.mdp</code> / <code>.onnx</code> 直接试跑</sub>
    </td>
    <td width="50%" align="center" valign="top">
      <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year">
        <img src="docs/images/card-dance-studio.png" width="100%" alt="MiniDuck 舞蹈编舞台">
      </a><br>
      <b><a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year">试跳新年快乐鸭 →</a> · <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=merry_christmas">圣诞快乐鸭 →</a></b><br>
      <sub>拖入音乐与动作卡片编舞 · 物理试跳 · 一键导出真机 <code>.mdm</code> + <code>.wav</code></sub>
    </td>
  </tr>
</table>

---

## 出厂即可运行的全部动作

六个单项技能各有专用策略，跳舞由一份通用的 SuperMimic 策略完成：

<table width="100%">
  <tr>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/skill-walk.gif" width="210" alt="全向行走"><br>
      <b>全向行走</b><br>
      <sub>前进、侧移、转向与抗推扰动</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/skill-standup.gif" width="210" alt="倒地起身"><br>
      <b>倒地起身</b><br>
      <sub>仰卧、俯卧自动爬起并站稳</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/skill-sit.gif" width="210" alt="坐下与起立"><br>
      <b>坐下与起立</b><br>
      <sub>受控下蹲坐稳与平滑站起</sub>
    </td>
  </tr>
  <tr>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/skill-pick.gif" width="210" alt="低头捡东西"><br>
      <b>低头捡东西</b><br>
      <sub>俯身用喙尖触达目标再起身</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/skill-kick.gif" width="210" alt="右脚踢球"><br>
      <b>右脚踢球</b><br>
      <sub>单脚支撑高速摆腿踢出并站稳</sub>
    </td>
    <td width="33.3%" align="center" valign="top">
      <img src="docs/images/skill-roll.gif" width="210" alt="招牌前滚翻"><br>
      <b>招牌前滚翻</b><br>
      <sub>低头团身前翻一周后双脚落地</sub>
    </td>
  </tr>
</table>

---

## 硬件结构与当前版本

MiniDuck 高约 25 厘米、重约 0.79 千克，由 ESP32-S3 头部主控以 50 Hz 实时推理 int8 策略网络，驱动 15 个飞特总线舵机：

<p align="center">
  <img src="docs/images/hardware-structure.png" width="88%" alt="MiniDuck 整机结构">
</p>

| 项目 | 说明 |
| :--- | :--- |
| **硬件版本** | `2026-11-26-hd1910`（飞特 HD-1910 × 15，V0.2 头板 + 身体板，两节 18650 电池） |
| **固件版本** | `1.0.0-alpha.1`（预编译包见 [`firmware/1.0.0-alpha.1/`](firmware/1.0.0-alpha.1/) · [下载烧写工具](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1/flash_download_tool_3.9.11.zip)） |
| **出厂策略** | 站立与起身 · 走路 · 坐站 · 捡东西 · 踢球 · 前滚翻 · 通用跳舞跟踪（SuperMimic） |
| **版本与摘要** | 全部文件校验见 [versions.toml](versions.toml) · 更新记录见 [CHANGELOG.md](CHANGELOG.md) |

---

## 4 行代码，从仿真训到真机

<p align="center">
  <img src="docs/images/sim-to-real-pipeline.png" width="92%" alt="从仿真训练到真机运行">
</p>

强化学习组件使用 **TorchRL**（`TensorDict`、`ProbabilisticActor`、`ValueOperator`、`ClipPPOLoss`、`generalized_advantage_estimate`），训练循环交给 **PyTorch Lightning**。训练一个双足行走策略，主流程只需四行：

```python
env = DuckEnv("walk", num_envs=4096, seed=1)
model = PPOModule()
data = RolloutData(env, model)
L.Trainer(max_epochs=6000, reload_dataloaders_every_n_epochs=1).fit(model, data)
```

<details>
<summary><b>展开：在本地 Linux 电脑安装环境、命令行训练与导出</b>（需要 NVIDIA 显卡与 <a href="https://docs.astral.sh/uv/">uv</a>）</summary>

#### 1. 安装环境与启动本机工具

```bash
git clone https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course.git
cd Xbotics-MiniDuck-Course
uv sync
source .envrc

uv run python -m deploy.viewer walk        # 查看出厂走路策略
uv run python web_sim/scripts/serve.py     # 启动本机仿真台（支持 pyduck 直连与手机扫码遥控）
uv run jupyter lab notebooks/              # 打开 15 讲动手 Notebook
```

#### 2. 命令行训练、256 台评测与量化导出

```bash
uv run python -m training.train walk --out runs/walk                     # 从零训练（12 GB 显存加 --num-envs 2048）
uv run python -m training.train walk --out runs/walk --resume            # 中断后继续
uv run python -m training.evaluate walk --checkpoint runs/walk/last.ckpt --out runs/walk/exam
uv run python -m deploy.export walk --checkpoint runs/walk/last.ckpt \
    --out runs/walk/2026-11-26-hd1910/velstand-slope                     # 导出 velstand-flat.mdp
```

导出的 `.mdp` 可先拖入[在线仿真台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html)试跑，再上传到小鸭子文件页 `http://192.168.4.1/files`。

</details>

<br>

七个动作共用同一条训练命令，只需切换名称（默认 4096 台约占 11 GB 显存；`--num-envs 2048` 约占 6 GB）：

| 动作名 | 训练目标 | 默认轮数 | 导出目录名 | 机器人上的文件 |
| :--- | :--- | :---: | :--- | :--- |
| `walk` | 跟踪前进、侧移、转向指令 | 6000 | `velstand-slope` | `velstand-flat.mdp` |
| `standup` | 倒地起身，稳定站立 | 12000 | `standup-slope` | `standup.mdp` |
| `sitstand` | 坐下与起立 | 3500 | `sitstand` | `sitstand.mdp` |
| `ground_pick` | 低头用喙尖捡取物体 | 3500 | `ground-pick` | `ground-pick.mdp` |
| `ball_kick` | 右脚踢球 | 2500 | `ball-kick` | `ball-kick.mdp` |
| `roulade` | 前滚翻 | 7000 | `roulade` | `roulade.mdp` |
| `supermimic` | 一份策略跟踪所有参考动作 | 30000 | `smimic` | `smimic.mdp` |

---

## SuperMimic：一个策略跳遍任意舞蹈

出厂的 `smimic` 就是一份训练好的通用动作跟踪策略：**换一支舞不需要重新训练**，在[在线编舞台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year)排好动作与音乐，导出 `.mdm` 和 `.wav` 上传到小鸭子就能直接起舞。

<p align="center">
  <img src="docs/images/dance-studio.png" width="90%" alt="MiniDuck 舞蹈编舞台四步流程">
</p>

<details>
<summary><b>展开：下载 352 段参考动作库并从零训练 SuperMimic</b></summary>

参考动作库（24 MB，共 352 段）托管在 [Release `v1.0.0-alpha.1`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.1)：

```bash
RELEASE=https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1
curl -LO $RELEASE/supermimic-ref-motions-v1.0-alpha.tar.gz
echo "befdcc4512d28b2416de328e4bc4a51b5545a72e622a20b9e2bb181d2d0e8bb8  supermimic-ref-motions-v1.0-alpha.tar.gz" | sha256sum -c
mkdir -p data && tar -xzf supermimic-ref-motions-v1.0-alpha.tar.gz -C data

source .envrc
uv run python -m training.train supermimic --out runs/mimic              # 21 GB 显存；12 GB 显存加 --num-envs 1024 --dreams 2048
uv run python -m deploy.export supermimic --checkpoint runs/mimic/last.ckpt \
    --out runs/mimic/2026-11-26-hd1910/smimic
```

完整交互式流程见 [`notebooks/M10-supermimic/`](notebooks/M10-supermimic)。

</details>

---

## 全套 15 讲免费课程与动手代码

主线 10 讲从零打通「上手 → 原理 → 训练 → 域随机化 → 量化上真机 → SDK 控机 → 通用跳舞」，选修 5 讲手推并手写从贝尔曼方程到 PPO 的全部演进。完整课件见[在线使用手册](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/course/index.html)。

| 讲次 | 主题 | 视频 | 动手 Notebook |
| :---: | :--- | :---: | :--- |
| **M01** | 上手 MiniDuck：遥控、仿真台与课程环境 | [B 站（旧版）](https://www.bilibili.com/video/BV1rFxe6hEdr) | — |
| **M02** | 强化学习的数学表达 | [B 站（旧版）](https://www.bilibili.com/video/BV1xExx6jEGW) | [`notebooks/M02-rl-math/`](notebooks/M02-rl-math) |
| **M03** | 一集讲清 PPO | [B 站（旧版）](https://www.bilibili.com/video/BV1Tzk1zaEnt) | — |
| **M04** | 跑通一次训练（TorchRL + Lightning） | [B 站（旧版）](https://www.bilibili.com/video/BV1tEkWziENk) | [`notebooks/M04-train/`](notebooks/M04-train) |
| **M05** | 改奖励，训自己的版本 | [B 站（旧版）](https://www.bilibili.com/video/BV1H2kazJE5T) | [`notebooks/M05-reward/`](notebooks/M05-reward) |
| **M06** | 仿真建模与真机对齐 | [B 站（旧版）](https://www.bilibili.com/video/BV1U1CczkE7Y) | — |
| **M07** | 域随机化 | 即将上线 | — |
| **M08** | 模型量化与真机部署（ESP32-S3） | 即将上线 | — |
| **M09** | 用 Python 指挥小鸭子（`pyduck` SDK） | 即将上线 | [`notebooks/M09-pyduck-sdk/`](notebooks/M09-pyduck-sdk) |
| **M10** | SuperMimic 通用动作跟踪 | 即将上线 | [`notebooks/M10-supermimic/`](notebooks/M10-supermimic) |
| **S01** | 选修 · 价值函数与贝尔曼方程 | [B 站（旧版）](https://www.bilibili.com/video/BV1es4G6ZExV) | — |
| **S02** | 选修 · 时序差分与 DQN | [B 站（旧版）](https://www.bilibili.com/video/BV1es4G6ZExV) | [`notebooks/S02-td-dqn/`](notebooks/S02-td-dqn) |
| **S03** | 选修 · 策略梯度与 REINFORCE | 即将上线 | [`notebooks/S03-policy-gradient/`](notebooks/S03-policy-gradient) |
| **S04** | 选修 · Actor-Critic 与广义优势估计 | 即将上线 | [`notebooks/S04-actor-critic/`](notebooks/S04-actor-critic) |
| **S05** | 选修 · 从 TRPO 到 PPO | 即将上线 | [`notebooks/S05-trpo-ppo/`](notebooks/S05-trpo-ppo) |

---

## 仓库目录

代码分为三个单向依赖的 Python 包：`deploy` → `training` → `miniduck_sim`（详细分层见 [ARCHITECTURE.md](ARCHITECTURE.md)）：

| 目录 | 说明 |
| :--- | :--- |
| [`miniduck_sim/`](miniduck_sim/) | MuJoCo Warp 并行仿真环境 `DuckEnv`、7 个动作任务（`tasks/`）、统一随机化与机器人模型 |
| [`training/`](training/) | TorchRL + Lightning 实现的 PPO 与 SuperMimic 算法、训练入口 `train.py` 与 256 台评测 `evaluate.py` |
| [`deploy/`](deploy/) | int8 量化导出 `.mdp` / `.onnx` 与本机策略查看器 |
| [`notebooks/`](notebooks/) | 全套课程交互式动手代码 |
| [`policies/`](policies/) | 出厂策略（`.mdp`、ONNX、int8 权重与运行配置） |
| [`firmware/1.0.0-alpha.1/`](firmware/1.0.0-alpha.1/) | 预编译固件、出厂文件区与 5 支样例舞 |
| [`firmware/tools/`](firmware/tools/) | 电脑端工具：动作/配乐转换、上传、遥控、零位标定与鸭叫合成器 |
| [`web_sim/`](web_sim/) | 浏览器实时物理仿真台、手机遥控页与舞蹈编舞台 |
| [`sdk/pyduck/`](sdk/pyduck/) | Python 上位机 SDK，同一套代码无缝控制仿真台与真机（见 [API.md](sdk/pyduck/API.md)） |
