<div align="center">

# MiniDuck · 小鸭子带你学强化学习

**25 厘米开源双足机器人 · 4 行代码从零训出走路与跳舞 · 导出单文件直上真机**

<p>
  <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/"><img src="https://img.shields.io/badge/使用手册-在线阅读-0b3b75?style=for-the-badge" alt="使用手册"></a>
  <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html"><img src="https://img.shields.io/badge/在线仿真台-打开即玩-1d4ed8?style=for-the-badge" alt="在线仿真台"></a>
  <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year"><img src="https://img.shields.io/badge/在线编舞台-新年快乐鸭-dc2626?style=for-the-badge" alt="在线编舞台"></a>
  <a href="https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.2"><img src="https://img.shields.io/badge/Release-v1.0.0--alpha.2-0f766e?style=for-the-badge" alt="Release"></a>
</p>

</div>

<table width="100%">
  <tr>
    <td width="33.3%" align="center">
      <img src="docs/images/demo-sim2real.gif" width="100%" alt="仿真到真机直接迁移"><br>
      <b>仿真到真机直接迁移</b>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/images/demo-crowd.gif" width="100%" alt="4096 台并行域随机化训练"><br>
      <b>4096 台并行域随机化</b>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/images/demo-dance.gif" width="100%" alt="SuperMimic 通用跳舞与前滚翻"><br>
      <b>SuperMimic 一策跳百舞</b>
    </td>
  </tr>
</table>

<br>

## 零安装 · 浏览器直接玩

<table width="100%">
  <tr>
    <td width="50%" align="center">
      <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html">
        <img src="docs/images/card-web-sim.png" width="100%" alt="在线物理仿真台">
      </a><br>
      <b><a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html">打开在线仿真台 →</a></b><br>
      <sub>键盘遥控 · 实时示波器 · 拖入本地策略试跑</sub>
    </td>
    <td width="50%" align="center">
      <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year">
        <img src="docs/images/card-dance-studio.png" width="100%" alt="在线舞蹈编舞台">
      </a><br>
      <b><a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=happy_new_year">试跳新年快乐鸭 →</a> · <a href="https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html?preset=merry_christmas">圣诞快乐鸭 →</a></b><br>
      <sub>配乐编舞 · 物理试跳 · 一键导出到真机</sub>
    </td>
  </tr>
</table>

<br>

## 出厂 6 项动作

<table width="100%">
  <tr>
    <td width="33.3%" align="center">
      <img src="docs/images/skill-walk.gif" width="100%" alt="全向行走"><br>
      <b>全向行走</b>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/images/skill-standup.gif" width="100%" alt="倒地起身"><br>
      <b>倒地起身</b>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/images/skill-sit.gif" width="100%" alt="坐下起立"><br>
      <b>坐下起立</b>
    </td>
  </tr>
  <tr>
    <td width="33.3%" align="center">
      <img src="docs/images/skill-pick.gif" width="100%" alt="低头捡物"><br>
      <b>低头捡物</b>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/images/skill-kick.gif" width="100%" alt="右脚踢球"><br>
      <b>右脚踢球</b>
    </td>
    <td width="33.3%" align="center">
      <img src="docs/images/skill-roll.gif" width="100%" alt="招牌前滚翻"><br>
      <b>招牌前滚翻</b>
    </td>
  </tr>
</table>

<br>

## 4 行代码，训完直接上真机

<p align="center">
  <img src="docs/images/sim-to-real-pipeline.png" width="90%" alt="从仿真训练到真机运行">
</p>

基于 **MuJoCo Warp + TorchRL + PyTorch Lightning**，训练走路策略只需四行核心代码：

```python
env = DuckEnv("walk", num_envs=4096, seed=1)
model = PPOModule()
data = RolloutData(env, model)
L.Trainer(max_epochs=6000, reload_dataloaders_every_n_epochs=1).fit(model, data)
```

<details>
<summary><b>本地安装、训练、评测与导出命令</b>（Linux + NVIDIA 显卡 + <a href="https://docs.astral.sh/uv/">uv</a>）</summary>

```bash
# 安装环境
git clone https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course.git
cd Xbotics-MiniDuck-Course && uv sync && source .envrc

# 启动查看器 / 本机仿真台 / 课程 Notebook
uv run python -m deploy.viewer walk
uv run python web_sim/scripts/serve.py
uv run jupyter lab notebooks/

# 训练、256 台评测与 int8 导出（12 GB 显存加 --num-envs 2048）
uv run python -m training.train walk --out runs/walk
uv run python -m training.evaluate walk --checkpoint runs/walk/last.ckpt --out runs/walk/exam
uv run python -m deploy.export walk --checkpoint runs/walk/last.ckpt \
    --out runs/walk/2026-11-26-hd1910/velstand-slope
```

| 动作 | 轮数 | 导出目录名 | 板上文件 |
| :--- | :---: | :--- | :--- |
| `walk` | 6000 | `velstand-slope` | `velstand-flat.mdp` |
| `standup` | 12000 | `standup-slope` | `standup.mdp` |
| `sitstand` | 3500 | `sitstand` | `sitstand.mdp` |
| `ground_pick` | 3500 | `ground-pick` | `ground-pick.mdp` |
| `ball_kick` | 2500 | `ball-kick` | `ball-kick.mdp` |
| `roulade` | 7000 | `roulade` | `roulade.mdp` |
| `supermimic` | 30000 | `smimic` | `smimic.mdp` |

</details>

<details>
<summary><b>SuperMimic：下载 352 段参考动作库并训练通用跳舞策略</b></summary>

```bash
RELEASE=https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1
curl -LO $RELEASE/supermimic-ref-motions-v1.0-alpha.tar.gz
echo "befdcc4512d28b2416de328e4bc4a51b5545a72e622a20b9e2bb181d2d0e8bb8  supermimic-ref-motions-v1.0-alpha.tar.gz" | sha256sum -c
mkdir -p data && tar -xzf supermimic-ref-motions-v1.0-alpha.tar.gz -C data

source .envrc
uv run python -m training.train supermimic --out runs/mimic
uv run python -m deploy.export supermimic --checkpoint runs/mimic/last.ckpt \
    --out runs/mimic/2026-11-26-hd1910/smimic
```

</details>

<br>

## 硬件与固件

<p align="center">
  <img src="docs/images/hardware-structure.png" width="82%" alt="MiniDuck 整机结构">
</p>

<div align="center">

**硬件** `2026-11-26-hd1910`（25 cm · 0.79 kg · 15 舵机 · ESP32-S3）<br>
**固件** [`1.0.0-alpha.1`](firmware/1.0.0-alpha.1/) · [烧写工具](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1/flash_download_tool_3.9.11.zip) · [文件校验](versions.toml) · [更新日志](CHANGELOG.md)

</div>

<br>

## 15 讲免费课程与代码

完整课件与说明见[在线使用手册](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/course/index.html)，代码结构见 [ARCHITECTURE.md](ARCHITECTURE.md)。

| 讲次 | 主题 | 视频 | 动手代码 |
| :---: | :--- | :---: | :--- |
| **M01** | 上手 MiniDuck | [B 站](https://www.bilibili.com/video/BV1rFxe6hEdr) | — |
| **M02** | 强化学习的数学表达 | [B 站](https://www.bilibili.com/video/BV1xExx6jEGW) | [`M02-rl-math`](notebooks/M02-rl-math) |
| **M03** | 一集讲清 PPO | [B 站](https://www.bilibili.com/video/BV1Tzk1zaEnt) | — |
| **M04** | 跑通一次训练 | [B 站](https://www.bilibili.com/video/BV1tEkWziENk) | [`M04-train`](notebooks/M04-train) |
| **M05** | 改奖励，训自己的版本 | [B 站](https://www.bilibili.com/video/BV1H2kazJE5T) | [`M05-reward`](notebooks/M05-reward) |
| **M06** | 仿真建模与真机对齐 | [B 站](https://www.bilibili.com/video/BV1U1CczkE7Y) | — |
| **M07** | 域随机化 | 即将上线 | — |
| **M08** | 模型量化与真机部署 | 即将上线 | — |
| **M09** | 用 Python 指挥小鸭子 | 即将上线 | [`M09-pyduck-sdk`](notebooks/M09-pyduck-sdk) |
| **M10** | SuperMimic 通用动作跟踪 | 即将上线 | [`M10-supermimic`](notebooks/M10-supermimic) |
| **S01** | 选修 · 价值函数与贝尔曼方程 | [B 站](https://www.bilibili.com/video/BV1es4G6ZExV) | — |
| **S02** | 选修 · 时序差分与 DQN | [B 站](https://www.bilibili.com/video/BV1es4G6ZExV) | [`S02-td-dqn`](notebooks/S02-td-dqn) |
| **S03** | 选修 · 策略梯度与 REINFORCE | 即将上线 | [`S03-policy-gradient`](notebooks/S03-policy-gradient) |
| **S04** | 选修 · Actor-Critic 与 GAE | 即将上线 | [`S04-actor-critic`](notebooks/S04-actor-critic) |
| **S05** | 选修 · 从 TRPO 到 PPO | 即将上线 | [`S05-trpo-ppo`](notebooks/S05-trpo-ppo) |

<details>
<summary><b>仓库目录一览</b>（单向依赖：<code>deploy</code> → <code>training</code> → <code>miniduck_sim</code>）</summary>

| 目录 | 内容 |
| :--- | :--- |
| [`miniduck_sim/`](miniduck_sim/) | MuJoCo Warp 仿真环境 `DuckEnv`、7 个动作任务、随机化与机器人模型 |
| [`training/`](training/) | TorchRL + Lightning 实现的 PPO / SuperMimic 训练与 256 台评测 |
| [`deploy/`](deploy/) | int8 量化导出 `.mdp` / `.onnx` 与策略查看器 |
| [`notebooks/`](notebooks/) | 课程动手 Notebook |
| [`policies/`](policies/) | 出厂策略（`.mdp` / `.onnx` / 配置） |
| [`firmware/`](firmware/) | 预编译固件（`1.0.0-alpha.1/`）与电脑端工具（`tools/`） |
| [`web_sim/`](web_sim/) | 浏览器仿真台、手机遥控页与舞蹈编舞台 |
| [`sdk/pyduck/`](sdk/pyduck/) | Python 上位机 SDK（[API.md](sdk/pyduck/API.md)） |

</details>
