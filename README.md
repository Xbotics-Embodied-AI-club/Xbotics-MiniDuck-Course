# 小鸭子带你学强化学习

**使用手册：<https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/>** ·
**[在线仿真台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html)** ·
**[在线舞蹈编舞台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html)**

MiniDuck 是一台高约 25 厘米、重约 0.79 千克的双足机器人，行走、抗扰动、倒地起身与舞蹈跟踪都由强化学习策略控制。
这个仓库包含它的仿真、训练代码、出厂策略、固件和课程的动手代码：在电脑上训练的策略，导出成一个文件就能部署到真机。

![MiniDuck 出厂动作全览](docs/images/skills-overview.png)

## 当前版本

| 项目 | 说明 |
| --- | --- |
| 硬件版本 | `2026-11-26-hd1910`（飞特 HD-1910，V0.2 头板 + 身体板） |
| 固件 | `1.0.0-alpha.1`（预编译包见 [`firmware/1.0.0-alpha.1/`](firmware/1.0.0-alpha.1/)，[下载烧写工具](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1/flash_download_tool_3.9.11.zip)） |
| 出厂策略 | 站立与起身 · 走路 · 坐站 · 捡东西 · 踢球 · 前滚翻 · 舞蹈跟踪（SuperMimic） |

各文件的摘要见 [versions.toml](versions.toml)，更新说明见 [CHANGELOG.md](CHANGELOG.md)。

![MiniDuck 整机结构](docs/images/hardware-structure.png)

## 快速上手

**不需要安装**：打开[在线仿真台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html)运行全部出厂动作，或拖入自己训练的策略试跑；
打开[在线编舞台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/dance.html)配合音乐编排一支舞，在物理仿真中试跳，再导出小鸭子可以直接使用的动作和配乐。

![MiniDuck 浏览器在线仿真台](docs/images/web-sim.png)

**在自己的电脑上运行**：需要一台带 NVIDIA 显卡的 Linux 电脑和 [uv](https://docs.astral.sh/uv/)。录像需要安装 `ffmpeg`。

```bash
git clone https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course.git
cd Xbotics-MiniDuck-Course
uv sync
source .envrc

uv run python -m deploy.viewer walk              # 查看出厂的走路策略；没有显示器时在浏览器中查看
uv run python web_sim/scripts/serve.py           # 本机的网页仿真台：http://127.0.0.1:4173/
uv run jupyter lab notebooks/                    # 课程的动手代码
```

## 训练自己的策略

![从仿真训练到真机运行](docs/images/sim-to-real-pipeline.png)

训练一个走路策略，主要代码是这四行：

```python
env = DuckEnv("walk", num_envs=4096, seed=1)
model = PPOModule()
data = RolloutData(env, model)
L.Trainer(max_epochs=6000, reload_dataloaders_every_n_epochs=1).fit(model, data)
```

中间两个类在 [`training/ppo.py`](training/ppo.py) 中，强化学习组件来自 TorchRL：`TensorDict` 按名称存取数据，`ProbabilisticActor` 采样动作，`ValueOperator` 估计状态价值，`ClipPPOLoss` 计算损失，`generalized_advantage_estimate` 估计优势（GAE）。
训练循环由 PyTorch Lightning 管理：取数据、计算损失、反向传播、更新参数、存盘、记录日志，都在最后一行 `fit` 中完成。

命令行训练还包括随机化范围由小到大、自动调整学习率、定期评测与存盘：

```bash
uv run python -m training.train walk --out runs/walk                   # 从零训练
uv run python -m training.train walk --out runs/walk --resume          # 中断后继续
uv run python -m training.evaluate walk --checkpoint runs/walk/last.ckpt --out runs/walk/exam      # 用 256 台机器人评测，与出厂策略比较，并录像
uv run python -m deploy.viewer walk --policy runs/walk/last.ckpt       # 查看行走效果
uv run python -m deploy.export walk --checkpoint runs/walk/last.ckpt --out runs/walk/2026-11-26-hd1910/velstand-slope     # 导出，得到 velstand-flat.mdp
```

导出目录的上一级是硬件版本，目录名是策略的名称：

| 动作 | 训练目标 | 轮数 | 导出目录名 | 机器人上的文件 |
| --- | --- | --- | --- | --- |
| `walk` | 跟踪前进、侧移、转向的指令 | 6000 | `velstand-slope` | `velstand-flat.mdp` |
| `standup` | 倒地起身，稳定站立 | 12000 | `standup-slope` | `standup.mdp` |
| `sitstand` | 坐下与起立 | 3500 | `sitstand` | `sitstand.mdp` |
| `ground_pick` | 低头用喙尖捡取物体 | 3500 | `ground-pick` | `ground-pick.mdp` |
| `ball_kick` | 右脚踢球 | 2500 | `ball-kick` | `ball-kick.mdp` |
| `roulade` | 前滚翻 | 7000 | `roulade` | `roulade.mdp` |
| `supermimic` | 一份策略跟踪所有参考动作 | 30000 | `smimic` | `smimic.mdp` |

默认并行仿真 4096 台机器人，约占 11 GB 显存；使用 12 GB 的显卡时加上 `--num-envs 2048`，约占 6 GB。`.mdp` 可以先拖入[在线仿真台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html)试跑，再从小鸭子的文件页 `http://192.168.4.1/files` 上传。
代码的分层，以及各项修改对应的文件，见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## SuperMimic：一份策略跟踪所有动作

只训练一个策略，由参考动作规定它做什么，更换动作时策略不变。训练需要参考动作库，共 352 段，从 [Release `v1.0.0-alpha.1`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.1) 下载。

![MiniDuck 舞蹈编舞台](docs/images/dance-studio.png)

在仓库根目录下载、校验并解压：

```bash
RELEASE=https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1
curl -LO $RELEASE/supermimic-ref-motions-v1.0-alpha.tar.gz      # 24 MB
echo "befdcc4512d28b2416de328e4bc4a51b5545a72e622a20b9e2bb181d2d0e8bb8  supermimic-ref-motions-v1.0-alpha.tar.gz" | sha256sum -c
mkdir -p data && tar -xzf supermimic-ref-motions-v1.0-alpha.tar.gz -C data      # 得到 data/ref-motions/
```

```bash
source .envrc                                                          # 设置参考动作库的位置
uv run python -m training.train supermimic --out runs/mimic            # 从零训练 30000 轮，约需 21 GB 显存
uv run python -m deploy.export supermimic --checkpoint runs/mimic/last.ckpt --out runs/mimic/2026-11-26-hd1910/smimic
```

使用 12 GB 的显卡时，在训练命令后面加上 `--num-envs 1024 --dreams 2048`，约占 8 GB，完成全部训练约需 20 小时。
小鸭子跳舞时按名称 `smimic` 查找策略，所以输出目录命名为 `smimic`，得到的 `smimic.mdp` 上传之后代替出厂的策略。

出厂的 `smimic` 就是一份训练完成的通用策略。在编舞台中编排的舞蹈，导出 `.mdm` 和 `.wav` 上传之后就能执行，不需要另外训练。
从动作库到真机的完整流程见 [`notebooks/M10-supermimic/`](notebooks/M10-supermimic)。

## 课程与动手代码

课程共 15 讲：主线 10 讲按顺序学习，选修 5 讲介绍算法的推导，课程表见[使用手册](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/course/index.html)。

| 讲次 | 视频 | 动手代码 |
| --- | --- | --- |
| 主线 01 上手 MiniDuck | [B 站（旧版）](https://www.bilibili.com/video/BV1rFxe6hEdr) | — |
| 主线 02 强化学习的数学表达 | [B 站（旧版）](https://www.bilibili.com/video/BV1xExx6jEGW) | [`notebooks/M02-rl-math/`](notebooks/M02-rl-math) |
| 主线 03 一集讲清 PPO | [B 站（旧版）](https://www.bilibili.com/video/BV1Tzk1zaEnt) | — |
| 主线 04 跑通一次训练 | [B 站（旧版）](https://www.bilibili.com/video/BV1tEkWziENk) | [`notebooks/M04-train/`](notebooks/M04-train) |
| 主线 05 改奖励，训自己的版本 | [B 站（旧版）](https://www.bilibili.com/video/BV1H2kazJE5T) | [`notebooks/M05-reward/`](notebooks/M05-reward) |
| 主线 06 仿真建模与真机对齐 | [B 站（旧版）](https://www.bilibili.com/video/BV1U1CczkE7Y) | — |
| 主线 07 域随机化 | 制作中 | — |
| 主线 08 模型量化与真机部署 | 制作中 | — |
| 主线 09 用 Python 指挥小鸭子 | 制作中 | [`notebooks/M09-pyduck-sdk/`](notebooks/M09-pyduck-sdk) |
| 主线 10 SuperMimic 通用动作跟踪 | 制作中 | [`notebooks/M10-supermimic/`](notebooks/M10-supermimic) |
| 选修 S01 价值函数与贝尔曼方程 | [B 站（旧版）](https://www.bilibili.com/video/BV1es4G6ZExV) | — |
| 选修 S02 时序差分与 DQN | [B 站（旧版）](https://www.bilibili.com/video/BV1es4G6ZExV) | [`notebooks/S02-td-dqn/`](notebooks/S02-td-dqn) |
| 选修 S03 策略梯度与 REINFORCE | 制作中 | [`notebooks/S03-policy-gradient/`](notebooks/S03-policy-gradient) |
| 选修 S04 Actor-Critic 与广义优势估计 | 制作中 | [`notebooks/S04-actor-critic/`](notebooks/S04-actor-critic) |
| 选修 S05 从 TRPO 到 PPO | 制作中 | [`notebooks/S05-trpo-ppo/`](notebooks/S05-trpo-ppo) |

代码以仓库中的 notebook 为准。

## 仓库目录

代码分为三个 Python 包，依赖关系是单向的：`deploy` → `training` → `miniduck_sim`。

| 路径 | 内容 |
| --- | --- |
| `miniduck_sim/` | 仿真，对外只有一个环境 `DuckEnv`；七个动作在 `tasks/` 中各有一个文件，随机化的范围在 `randomization.py`，机器人模型在 `model/` |
| `training/` | PPO 与 SuperMimic 两种算法（TorchRL 的强化学习组件，Lightning 的训练循环），训练入口 `train.py`，评测入口 `evaluate.py` |
| `deploy/` | 导出成机器人使用的文件，在仿真中查看策略 |
| `notebooks/` | 课程的动手代码，每一讲一个文件夹 |
| `policies/` | 出厂策略：`.mdp`、ONNX、int8 权重与运行配置 |
| [`firmware/1.0.0-alpha.1/`](firmware/1.0.0-alpha.1/) | 预编译的固件、出厂文件区与 5 支样例舞，可以直接烧写 |
| `firmware/tools/` | 电脑端工具：转换与上传策略、舞蹈、配乐和叫声，遥控，标定，解码上电记录 |
| [`web_sim/`](web_sim/) | 浏览器中的仿真台与编舞台，`dist/` 是构建完成的网页 |
| [`sdk/pyduck/`](sdk/pyduck/) | Python 上位机 SDK，同一套代码控制仿真和真机（见 [API.md](sdk/pyduck/API.md)） |
