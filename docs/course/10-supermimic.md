# 10 SuperMimic 通用动作跟踪

前面的走路、起身、踢球，每个动作设计一套奖励，训练一个策略。SuperMimic 只训练一个策略，由参考动作规定它做什么：更换动作时只更换参考动作，策略不变。本讲说明它的训练方法，再走完训练的全部步骤，最后让它执行自己编排的舞蹈。

## 视频

<div class="bili"><iframe src="https://player.bilibili.com/player.html?isOutside=true&amp;aid=117862173777686&amp;bvid=BV13P2WzDETi&amp;cid=44848972699&amp;p=1&amp;autoplay=0" loading="lazy" title="课程 10：SuperMimic 通用动作跟踪" allowfullscreen></iframe></div>

[在 B 站观看](https://www.bilibili.com/video/BV13P2WzDETi)

## 课件

```{include} ../_slides/M10-supermimic.md
```

## 训练方法

1. **策略的输入**：过去 7 步和当前一步的传感器读数，以及从当前到 0.4 秒之后的 6 帧参考动作，共 430 个数。对照过去几步的指令与关节响应，策略能够推断这台机器人的摩擦、延迟和舵机力矩。
2. **训练世界模型**：用仿真中采集的数据训练一个网络，由当前状态和动作预测下一步的状态。
3. **基于世界模型更新策略**：策略在世界模型中向前推演 32 步，每一步与参考动作比较，计算奖励。世界模型是神经网络，可以求导，从总奖励反向传播就能得到每一步动作的改进方向；PPO 使用的仿真器不能求导，只能大量采样，再比较奖励。
4. **重新采集数据**：用更新后的策略在仿真中运行，回到第 2 步。

奖励衡量躯干和双脚的位置，以及 14 个关节的角度。关节角度的误差在 3° 以内时奖励不减少，因为真机的零位本身就可能有几度的偏差。

## 动手：走完训练流程

打开 [`m10_supermimic.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M10-supermimic/m10_supermimic.ipynb)（[怎样打开](index.md#打开-notebook)），需要一张 NVIDIA 显卡，约占 8 GB 显存。

| 步骤 | 内容 |
| --- | --- |
| 参考动作库 | 下载、校验、解压；336 段用于训练，16 段留作评测 |
| 训练 | `fit(model, data)` 训练 200 轮，查看世界模型的误差和策略的跟踪时长 |
| 评测未参与训练的动作 | 使用出厂策略，256 台机器人执行留作评测的 16 段 |
| 执行自己编排的舞蹈 | 策略不变，只更换参考动作 |
| 导出 | 策略导出成 `.mdp`，动作和配乐导出成 `.mdm`、`.wav` |

### 参考动作库

{{motions_link}}，24 MB，共 352 段，约 54 分钟，包内 `ref-motions/ATTRIBUTION.md` 附有全部动作来源与作者署名。notebook 会自动下载、校验并解压。使用命令行时，在学员仓根目录运行下面的命令，显示 `OK` 说明下载完整：

```{code-block} bash
:class: duck-wrap-code

RELEASE=https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/download/v1.0.0-alpha.1
curl -LO $RELEASE/supermimic-ref-motions-v1.0-alpha.tar.gz
sha256sum -c << EOF
befdcc4512d28b2416de328e4bc4a51b5545a72e622a20b9e2bb181d2d0e8bb8  supermimic-ref-motions-v1.0-alpha.tar.gz
EOF
mkdir -p data && tar -xzf supermimic-ref-motions-v1.0-alpha.tar.gz -C data
```

### 从零训练

训练的代码与走路相同，只更换环境、模型和数据：

```python
import lightning as L
from miniduck_sim import DuckEnv
from training.supermimic import ReplayData, SuperMimicModule

env = DuckEnv("track", num_envs=1024, seed=1)      # 每台机器人各跟踪一段参考动作
model = SuperMimicModule(env.context_size)         # 世界模型、策略、价值网络
data = ReplayData(env, model, dreams=2048)         # 回放池；每一轮推演 2048 段
L.Trainer(max_epochs=200, reload_dataloaders_every_n_epochs=1).fit(model, data)
```

完整训练需要 30000 轮。在学员仓根目录用一条命令启动，途中定期评测、保存权重；中断之后加上 `--resume` 继续：

```{code-block} bash
:class: duck-wrap-code

source .envrc
uv run python -m training.train supermimic --out runs/mimic
```

默认 4096 台机器人、每轮推演 4096 段，约需 21 GB 显存。使用 12 GB 的显卡时，在后面加上 `--num-envs 1024 --dreams 2048`，每轮约 2.2 秒，加上途中的评测，完成全部训练约需 20 小时。

训练完成之后导出：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.export supermimic --checkpoint runs/mimic/last.ckpt \
  --out runs/mimic/2026-11-26-hd1910/smimic
```

小鸭子跳舞时按名称 `smimic` 查找策略，所以输出目录命名为 `smimic`。得到的 `smimic.mdp` 从文件页上传，重启之后代替出厂的策略；需要恢复时，在「板上文件」中删除它，再重启。

### 执行自己编排的舞蹈

不需要再训练。出厂的 `smimic` 就是一份训练完成的通用策略：在[编舞台](../dance.md)中编排并试跳，点「导出到小鸭子」，把 `.mdm` 和 `.wav` 一起上传就能执行，步骤见[传到小鸭子](../dance.md#传到小鸭子)。

要先在电脑上查看，点编舞台右上角「.npz」导出参考动作，再运行：

```{code-block} bash
:class: duck-wrap-code

uv run python -m deploy.viewer supermimic --dance my_dance.npz \
  --policy policies/2026-11-26-hd1910/smimic/smimic.mdp
```

主线到这里结束。想知道算法怎样推导出来，从选修[S01 价值函数与贝尔曼方程](s01-value-bellman.md)开始，按顺序读到[S05 从 TRPO 到 PPO](s05-trpo-ppo.md)。
