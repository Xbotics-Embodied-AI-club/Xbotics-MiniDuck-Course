# 04 跑通一次训练：从零练平地直走

这一讲在显卡上从随机初始化的网络开始，练出一个能在平地上直走的策略。先找到仿真、训练和训练产物各在哪里，把 `fit(model, data)` 拆开，看训练器怎样采样、怎样更新参数；再看策略网络和价值网络各读什么、输出什么，以及部署时为什么不再随机采样；接着在 notebook 里拼出一次 300 轮的训练，再用命令开 6000 轮的正式训练；最后对着奖励和摔倒曲线读训练过程，用评测、导出和仿真器里的键盘操作检验练出来的策略。

<div class="bili"><iframe src="https://player.bilibili.com/player.html?bvid=BV1tEkWziENk&amp;page=1&amp;autoplay=0" loading="lazy" title="课程 04：跑通一次训练" allowfullscreen></iframe></div>

```{include} ../_slides/M04-train.md
```

## 动手：从零练平地直走

打开 [`notebooks/M04-train/m04_train.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M04-train/m04_train.ipynb)，用仓库里的 PPO 从随机初始化的网络开始训练。Notebook 用 `course-walk` 演示 300 轮；要跑完整的 6000 轮，按[动手代码说明](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks#课上的动手代码)里的命令启动。小鸭子先练平地向前走，随后训练加入质心变化和轻推。评测时看它能否持续向前、保持方向。这一讲不练后退、转圈或跌倒起身。
