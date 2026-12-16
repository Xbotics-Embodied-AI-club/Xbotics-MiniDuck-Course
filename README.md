# 小鸭子带你学强化学习

**主页与使用手册：<https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/>**

MiniDuck 是一台高约 25 厘米、质量约 0.79 千克的双足机器人，行走、抗扰动和跌倒恢复都由神经网络控制。
拿到小鸭子后，照主页的手册上电、连接，就能让它走起来。

| 当前版本 | |
| --- | --- |
| 硬件版本 | `2026-11-26-hd1910`（飞特 HD-1910，V0.2 头板 + 身体板） |
| 固件 | 0.14.4 |
| 出厂策略 | 起身 · 走路 · 坐站 · 捡东西 · 踢球 · 翻滚 |

完整声明见 [versions.toml](versions.toml)，每次更新改了什么、你要做什么见 [CHANGELOG.md](CHANGELOG.md)。
编译好的固件在 [firmware/0.14.4/](firmware/0.14.4)，烧写工具在[这里下载](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v20261120.01/flash_download_tool_3.9.11.zip)。

## 出厂策略与随机干扰

固件 `0.14.4` 的六个内置动作全部基于含齿隙与全机身碰撞的仿真模型训练，并配套单端口 80 精简网页界面、网页 OTA 整包升级（`/files`）与双 app 槽新分区表（`0x750000` / `0xa70000`）：
- **站立起身（`0.14.2` 重训，第 1,750 轮）**：在统一实测场地随机域（低摩擦下探 `0.35`）下重训，接入板上平滑滤波（腿 `0.7` / 头 `0.5`），显著降低共振晃动并在光滑地面与斜坡上稳定站稳。
- **走路（`0.14.3` 重训，第 1,250 轮）**：训练时对齐板上低通历史目标并惩罚关节越限，不再将髋关节目标长期压在限位外；配合 `0.14.2` 固件新增的走路航向保持外环与左摇杆 `12°` 轴吸附，直走不跑偏、光滑地更稳。
- **前滚翻（`0.14.4` 重训，第 5,250 轮）**：在统一实测场地随机域下纯从零训练 `6,000` 轮（无低通 `1.0 / 1.0` + 硬限幅开启），翻后头姿收敛回正且双脚落地更稳。
- **坐下起立**（`0.12.0` 防磕头版）、**地面捡取**（`0–1.7 秒` 低头自动张嘴 `30°`，到底合嘴叼物）与**踢球**沿用已验证权重，六槽衔接连贯。

![六个内置动作：训练递进关系与 0.12.0 补充](assets/training-progression.png)

训练随机干扰与训练设置全貌：

| 随机干扰 / 训练设置 | 站立起身 | 走路 | 坐下起立 | 地面捡取 | 踢球 | 前滚翻 |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| **训练来源与选用轮次** | `0.14.2` 统一实测域重训，第 1,750 轮 | `0.14.3` 统一实测域重训，第 1,250 轮 | `0.12.0` 重训，第 3,500 轮 | `0.11.0`，第 3,500 轮 | `0.11.0`，第 2,250 轮 | `0.14.4` 统一实测域纯从零，第 5,250 轮 |
| **包头低通（腿 / 头）** | 0.7 / 0.5 | 0.7 / 0.5 | 1.0 / 1.0 | 1.0 / 1.0 | 1.0 / 1.0 | 1.0 / 1.0 |
| 舵机零点位置每局随机偏 `-5° ~ +5°` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 陀螺仪安装角度每局随机偏 `-6° ~ +6°` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 电池空载电压 `5.8 ~ 6.1 V`（带载最低 `5.4 V`） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 舵机力气随机 `0.9 ~ 1.35` 倍 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 舵机转速随机 `0.75 ~ 1.3` 倍 | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 舵机齿轮松动旷量 `-1° ~ +1°`（站立、坐站按 `0.12.0` 补修开局归零） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 关节摩擦和转动惯量随机偏 `-10% ~ +10%` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 命令下发延迟 `0 ~ 40 毫秒`，丢包 `0 ~ 8%` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 陀螺仪读数延迟 `0 ~ 20 毫秒` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 鞋底摩擦系数随机（统一实测域下探至 `0.35 ~ 1.3`） | `0.35 ~ 1.3` | `0.35 ~ 1.3` | `0.7 ~ 1.3` | `0.7 ~ 1.3` | `0.7 ~ 1.3` | `0.35 ~ 1.3` |
| 头壳和机身对地摩擦随机 `0.05 ~ 1.3` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 机身重心偏 `-2 ~ +2 厘米`，头颈重心偏 `-1 ~ +1 厘米` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| 站立开局关节角度随机偏 `-2.9° ~ +2.9°` | - | - | - | - | ✓ | - |
| 25% 回合头部/机身指令归零（对齐真机静止姿态；`0.12.0` 补给坐站） | - | ✓ | ✓（头） | - | - | - |
| **动作平滑滤波（腿 `0.7` / 头 `0.5`）** | ✓ | ✓ | - | - | - | - |
| **20% 回合从「走路松杆停步」状态开局（`0.12.0` 新增）** | ✓ | - | - | - | - | - |
| **坐姿防磕头（去穿模坐姿 + 头部触地惩罚 + 5 厘米头离地保护，`0.12.0` 新增）** | - | - | ✓ | - | - | - |

## 课程与动手代码

主线 9 讲人人按顺序学，选修 5 讲给想深入推导的学员。动手代码一讲一个文件夹，文件夹名就是讲次。

| 讲次 | 视频 | 动手代码 |
| --- | --- | --- |
| 主线 01 上手 MiniDuck | [B 站](https://www.bilibili.com/video/BV1rFxe6hEdr) | — |
| 主线 02 强化学习的数学表达 | [B 站](https://www.bilibili.com/video/BV1xExx6jEGW) | [`notebooks/M02-rl-math/`](notebooks/M02-rl-math) |
| 主线 03 一集讲清 PPO | [B 站](https://www.bilibili.com/video/BV1Tzk1zaEnt) | — |
| 主线 04 跑通一次训练 | [B 站](https://www.bilibili.com/video/BV1tEkWziENk) | [`notebooks/M04-train/`](notebooks/M04-train) |
| 主线 05 改奖励，训自己的版本 | [B 站](https://www.bilibili.com/video/BV1H2kazJE5T) | [`notebooks/M05-reward/`](notebooks/M05-reward) |
| 主线 06 仿真建模与真机对齐 | [B 站](https://www.bilibili.com/video/BV1U1CczkE7Y) | — |
| 主线 09 用 Python 控制小鸭子（`pyduck`） | 即将上线 | [`notebooks/M09-pyduck-sdk/`](notebooks/M09-pyduck-sdk) |
| 选修 S01 价值函数与贝尔曼方程 | [B 站](https://www.bilibili.com/video/BV1es4G6ZExV)（与 S02 同一集） | — |
| 选修 S02 时序差分与 DQN | [B 站](https://www.bilibili.com/video/BV1es4G6ZExV)（与 S01 同一集） | [`notebooks/S02-td-dqn/`](notebooks/S02-td-dqn) |
| 选修 S03 策略梯度与 REINFORCE | — | [`notebooks/S03-policy-gradient/`](notebooks/S03-policy-gradient) |
| 选修 S04 Actor-Critic 与广义优势估计 | — | [`notebooks/S04-actor-critic/`](notebooks/S04-actor-critic) |
| 选修 S05 从 TRPO 到 PPO | — | [`notebooks/S05-trpo-ppo/`](notebooks/S05-trpo-ppo) |

装配动画和整套课程表在[手册](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/)里。

## 仓库里有什么

| 路径 | 内容 |
| --- | --- |
| `sim_model/` | 这只鸭子的仿真模型：结构与质量、舵机、供电，按硬件版本组织 |
| `training/` | 训练代码，`uv sync` 时作为 `training` 包装进环境，在任何目录都能导入（`from training.sim import DuckEnv`）。按一只鸭子从仿真到真机的顺序分成几块：`sim/` 仿真环境与硬件版本，`ppo/` 网络与 PPO（`trainer.fit(PPO(net), PPOData(env, net))`），`resume/` 从已有策略接着训，`evaluate.py` 评测与录像，`export/` 导出到真机与策略查看器，`train_ppo.py` 一条命令训完一个动作 |
| `notebooks/` | 课上带着写的代码，一讲一个文件夹，文件夹名就是讲次（`M02-rl-math/` 是主线 02，`M09-pyduck-sdk/` 是主线 09 `pyduck` 仿真 Demo，`S03-policy-gradient/` 是选修 S03）。主线 04、05 用 `training` 里的模块拼一个训练；选修 S03–S05 把 `training/ppo` 一版一版手写出来（v1 REINFORCE → v2 A2C → v3 PPO） |
| `policies/` | 六个出厂策略，与仿真模型按硬件版本对应。`*.mdp` 是传给机器人的文件，仿真器也直接跑它 |
| `firmware/0.14.4/` | 编译好的固件：六个 `.bin` 文件和一份烧写地址，不用自己编译（含单端口 80 界面与网页 OTA） |
| `firmware/tools/` | 电脑端工具：转换并上传策略与音频、解码上电记录 |
| `firmware/lib/policy/` | 策略推理的 C 代码，导出策略时在电脑上编译核对 |
| [`web_sim/`](web_sim/) | **浏览器实时仿真工作台**：内置 MuJoCo WASM + 6 个出厂策略 + 5 联示波器 + int8 `.mdp` 引擎；无需 Node.js，一条 `uv run python web_sim/scripts/serve.py` 即可在浏览器跑并供 `pyduck` 直连 |
| [`sdk/pyduck/`](sdk/pyduck/) | Python 上位机 SDK（`0.2.0`），`uv sync` 一起安装；支持 `Duck.connect("sim")` 直连浏览器仿真工作台或 `"192.168.4.1"` 连真机，附完整 [API.md](sdk/pyduck/API.md) 与例程 |

## 快速上手：网页仿真工作台与 `pyduck` Demo

- **零安装在线试玩**：直接打开[教程站在线仿真台](https://xbotics-embodied-ai-club.github.io/Xbotics-MiniDuck-Course/_static/web-sim/index.html)（含 6 个出厂策略、5 联实时示波器、拖入自训 `.onnx`/`.json`）。
- **本机启动（支持 `pyduck` 直连 + 手机扫码遥控）**：

```bash
git clone https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course.git
cd Xbotics-MiniDuck-Course
uv sync

# 1) 启动本机网页仿真服务（纯 Python，无需 Node.js），浏览器打开 http://127.0.0.1:4173/
uv run python web_sim/scripts/serve.py

# 2) 另开一个终端，直接运行 Jupyter Demo（一行代码切换 "sim" 与真机 "192.168.4.1"）
uv run jupyter lab notebooks/M09-pyduck-sdk/m09_pyduck_web_sim_demo.ipynb
```

桌面原生 MuJoCo 查看器与 GPU 训练（训练需带 NVIDIA 显卡的 Linux 电脑）：

```bash
uv run python training/export/viewer.py --skill velstand-flat   # 在原生 MuJoCo 窗口里看出厂策略走路
```
