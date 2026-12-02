# 05 改奖励，训自己的版本

同一个 PPO 训练器练出了走路、起身、坐站、捡东西、踢球、翻滚六个动作，各个任务换的是场景、开局、指令和奖励。这一讲先用一次走路回放把一步的奖励拆开来算，再从单项得分回到整个回合，分清超时截断和摔倒终止；接着看钟形得分、分阶段惩罚，以及六个动作怎样设开局；最后从同一个起点续训两次，只改滞空权重，比较抬脚的时长和高度。

<div class="deck"><iframe src="../slides/M05-reward/index.html" loading="lazy" title="主线 05 课件：改奖励，训自己的版本" allow="fullscreen; autoplay" allowfullscreen></iframe></div>

<p class="deck-actions"><a class="duck-action" href="../slides/M05-reward/index.html" target="_blank" rel="noopener">新窗口打开</a><a class="duck-action" href="../slides/M05-reward/小鸭子带你学强化学习-主线05-改奖励训自己的版本-v8.pdf" download>下载 PDF</a></p>

电脑上点一下课件，用方向键或空格翻页，按 F 全屏；手机上左右滑动翻页，横过来看更清楚。

## 动手：从出厂走路权重续训

打开 [`notebooks/M05-reward/m05_reward.ipynb`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/notebooks/M05-reward)。两组都读仓库自带的 `checkpoints/m05_factory_walk.pt`，在 `course-walk` 各续训 300 轮。一组保留脚的滞空奖励，另一组把这项权重设为零。训练结束后对照录像，再比较左右脚的腾空时长和抬脚高度。`policies/` 里的 `.mdp` 是推理文件，不能替代训练检查点。
