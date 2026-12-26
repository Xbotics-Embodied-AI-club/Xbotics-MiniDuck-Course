# 架构

三个 Python 包，依赖只往下走，由 `lint-imports` 逐条核对（合同写在 `pyproject.toml`）：

```
deploy/          把策略装上机器人：导出、查看、在电脑上跑机器人的那份文件
   │
training/        两种算法、一个训练入口、一个评测入口
   │
miniduck_sim/    仿真，对外只有 DuckEnv 与动作名称表 SKILLS
```

训练代码不碰模拟器，只认 `DuckEnv`；七个动作互不 import。

## 一拍（20 毫秒）里发生什么

```
策略给出 14 个动作
  → handover.py       这一拍归不归它管；归别的策略管就换成那份的动作；前滚翻时头部偏航清零
  → servo.py Board    加站姿 → 低通 → 夹到关节行程 → 取整到舵机刻度
  → 4 个物理步，每步 5 毫秒：
        servo.py HD1910   通信延迟 → 位置环与直流电机 → 摩擦 → 力矩
        MuJoCo            接触、齿隙、重力（斜坡就是把重力斜过去）
  → tasks/<动作>.py   奖励、终止；倒了或到点的当场重新开局
        randomization.py  新开局的那几只换一台机器人、一块地面
        ground.py         姿势陷进地面的抬到刚好碰地
  → sensors.py        真值 → 延迟 → 零位误差 → 按刻度取整 → 噪声
  → 策略看到的 61 个数
```

`DuckEnv.step` 返回的 `info["mine"]` 说明这一拍是不是正在训练的策略自己在管；不是的话，动作不是它出的，只拿来教价值网络。

## 仿真 `miniduck_sim/`

| 文件 | 负责什么 |
| --- | --- |
| `env.py` | `DuckEnv`：Gymnasium 的 `VectorEnv` 接口；把一个动作配成完整的环境；观测怎么拼 |
| `randomization.py` | 每个回合抽一遍的 19 项误差（`RANGES`）与每次读数的 4 项噪声（`NOISE`），七个动作共用 |
| `sensors.py` | 34 个传感器读数怎么来 |
| `servo.py` | 板子的下发（`Board`）与 HD-1910 舵机（`HD1910`，BAM 的 M6 模型） |
| `ground.py` | 斜坡、开局放稳、头离地多高 |
| `handover.py` | 和机上别的策略交接；读出厂策略的 ONNX；固件下发时的几条规矩（站立乘 0.80、前滚翻不听头部偏航） |
| `mirror.py` | 左右翻过来：观测、动作、参考动作各怎么变 |
| `motions.py` | 参考动作库、学员的舞、可微正运动学、跟踪奖励 |
| `tasks/<动作>.py` | 一个动作一个文件：`WEIGHTS` 奖励权重、`TERMS` 怎么算、`RAMPS` 随训练加重、开局、指令、考试算不算做成 |
| `model/` | 机器人模型、舵机参数、硬件配置，来历见其中 README |

任务的通用奖励函数来自上游 `mjlab_microduck`（代码里叫 `duck`）与 `mjlab`，仿真器是 MuJoCo Warp。

## 训练 `training/`

| 文件 | 负责什么 |
| --- | --- |
| `ppo.py` | `RolloutData` 采样、算优势、切小批；`PPOModule` 两张网络与损失。算子来自 TorchRL，循环交给 Lightning |
| `supermimic.py` | `ReplayData` 回放池；`WorldModel` 学「状态 + 动作 → 下一拍」；`Dream` 在世界模型里往前想象；`SuperMimicModule` 更新三张网络 |
| `callbacks.py` | 随机化由窄到宽（只给 PPO 的动作）、按 KL 调学习率、后期少探索、左右对称、定期考试、记日志 |
| `train.py` | 命令行入口；每个动作练多少轮、额外要哪些回调，写在 `RECIPES` |
| `evaluate.py` | 考试、和出厂策略逐台比、录像与接触印样 |

一轮（Lightning 的一个 epoch）：PPO 是每只走 24 步、用 5 遍；SuperMimic 是走几步、教世界模型 10 批、教策略 1 批。
奖励权重、坡度、推多重按 `env.round`（每只走过的步数 ÷ 24）从易到难，它随权重一起存盘。

**考试**：`DuckEnv(动作, seed=7, exam=True)`，难度最高，256 台机器人的参数由固定种子抽出，两份策略逐台可比。
站立考两场：各种情形都考一遍；全都仰面躺在光滑地上（外壳摩擦 0.10–0.35）。考试按固件的办法下发站立动作：站着乘 0.80，爬起来乘 1。
前滚翻落稳半秒就交回站立，最晚等到第 5 秒，练和考都这样。

## 上机器人 `deploy/`

| 文件 | 负责什么 |
| --- | --- |
| `export.py` | `.ckpt` → ONNX、int8 头文件、`.mdp`、运行配置、清单，并逐道核对 |
| `int8.py` | 量化与整数前向，和固件用的 esp-nn 逐位一致 |
| `policy_config.py` | 固件与浏览器仿真共用的运行配置 `<槽>.json` |
| `viewer.py` | 看一份策略怎么动：`.ckpt`、`.onnx`、`.mdp` 都行 |
| `cpu_duck.py` | 一只标称的鸭子，在 CPU 上跑机器人上的文件；SDK 仿真板与浏览器仿真的核对用它 |

机器人上的文件格式只写在 `firmware/tools/assets.py` 一处，导出直接调它。

## 约定

- 关节次序：左腿 5（髋偏航、髋横滚、髋俯仰、膝、踝）、头颈 4（颈俯仰、头俯仰、头偏航、头横滚）、右腿 5。动作、观测、固件相同。
- 观测 61 个数：角速度 3、重力方向 3、关节角 14（减去站姿）、关节速度 14、上一拍动作 14、指令 13（速度 3、头部姿态 4、身体姿态 6）。
- SuperMimic 的策略输入 430 个数：前 7 拍各 34、这一拍 48、参考动作 144。
- 四元数写成 (w, x, y, z)；长度米、角度弧度、时间秒，别的单位写在名字里（`_deg`、`_ms`）。

## 要改什么，改哪里

| 要改 | 改哪里 |
| --- | --- |
| 一个动作的奖励 | `miniduck_sim/tasks/<动作>.py` 的 `WEIGHTS` |
| 随机化的范围 | `miniduck_sim/randomization.py` 的 `RANGES` |
| 练多少轮、加什么回调 | `training/train.py` 的 `RECIPES` |
| 加一个动作 | 写 `tasks/<动作>.py`，在 `env.py` 的 `TASKS`、`SKILLS` 与 `train.py` 的 `RECIPES` 各加一行 |
| 换了结构件或舵机 | `miniduck_sim/model/`，做法见其中 README |

## 检查

```
uv run ruff check .        # 写法
uv run lint-imports        # 依赖方向
```
