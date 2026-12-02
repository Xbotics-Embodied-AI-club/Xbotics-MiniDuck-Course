# 03 一集讲清 PPO：沿着回报往上爬

同一个网络从第 0 轮站不稳练到第 6000 轮整齐地走，网络结构没变，变的是参数。这一讲讲每一轮训练怎样改参数：把多局的平均回报写成参数的函数，用梯度决定往哪个方向调；用采到的动作估计梯度，用价值网络给优势找参照；用概率比值和裁剪限制每次更新走多远；最后落到小鸭子的一轮训练。

<div class="deck"><iframe src="../slides/M03-ppo/index.html" loading="lazy" title="主线 03 课件：一集讲清 PPO" allow="fullscreen; autoplay" allowfullscreen></iframe></div>

<p class="deck-actions"><a class="duck-action" href="../slides/M03-ppo/index.html" target="_blank" rel="noopener">新窗口打开</a><a class="duck-action" href="../slides/M03-ppo/小鸭子带你学强化学习-主线03-一集讲清PPO-v4.pdf" download>下载 PDF</a></p>

电脑上点一下课件，用方向键或空格翻页，按 F 全屏；手机上左右滑动翻页，横过来看更清楚。

学完这一讲，你能用三格走廊手算一次参数更新，说清 PPO 为什么看优势、在哪里裁剪，以及小鸭子的一轮训练分哪三步。下一讲[主线 04](index.md)用同一套 PPO 从零练平地直走。
