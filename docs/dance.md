# 让小鸭子跳舞

一支舞由两个同名文件组成：动作 `<名>.mdm` 和配乐 `<名>.wav`。在浏览器中编排并导出，上传到小鸭子的文件页，它就能随音乐跳舞。没有小鸭子时，也可以在编舞台中编排和试跳。

<p class="duck-buttons"><a class="duck-button is-main" href="_static/web-sim/dance.html" target="_blank" rel="noopener">打开编舞台</a><a class="duck-button" href="_static/web-sim/dance.html?preset=happy_new_year" target="_blank" rel="noopener">预设：新年快乐鸭</a><a class="duck-button" href="_static/web-sim/dance.html?preset=merry_christmas" target="_blank" rel="noopener">预设：圣诞快乐鸭</a></p>

第一次使用，可以先打开「新年快乐鸭」（《恭喜发财》41.0 秒）或「圣诞快乐鸭」（41.5 秒）：这两支舞都已经编排好并配好音乐，点播放键看一遍，再修改或直接导出。学员仓的 [`motions/`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/firmware/1.0.0-alpha.1/motions) 中还有 5 支样例，下载之后直接按[传到小鸭子](#传到小鸭子)操作。

## 编一支舞

编舞台不需要安装，在电脑、平板和手机上都能使用。

1. **选择音乐**。点「选本地音乐」，载入 MP3、WAV、M4A 或 OGG，歌曲只在浏览器中处理，不会上传。节拍没有对齐时，点「敲拍」，跟随音乐连续点 4 次。没有歌曲时使用内置节拍。
2. **编排动作**。左边有 20 张动作卡片、9 种表情和叫声，拖入时间轴即可。需要其他姿态时，在「自捏姿势」中用滑块编辑，双脚会自动贴合地面。
3. **试跳**。点「物理试跳」，再点播放键，小鸭子在物理仿真中执行整支舞，重力、摩擦和舵机的力矩都参与计算。无法完成的片段会使它摔倒，并停在那里，可以把这一段放慢，或者换成其他动作。
4. **导出**。点右上角「导出到小鸭子」，输入名称，点「导出动作 + 配乐」，得到两个同名文件。歌曲会自动截取到舞蹈的长度。

<figure>
  <img src="_static/deck/dance-export.webp" width="1440" height="900" loading="lazy" alt="编舞台，正中是「导出到小鸭子」对话框：板上动作名 my_dance，动作 10 秒，配乐同长">
  <figcaption>导出之前，对话框会显示动作和配乐的时长与大小，并检查名称是否可用。</figcaption>
</figure>

名称使用 2–15 个字母、数字、`_` 或 `-`，不支持中文。点「存舞谱」可以把编排保存成一个文件，以后点「打开舞谱」继续编辑；舞谱中不包含歌曲，需要自行保存。

### 在时间轴上编排

同一时刻只能执行一个身体动作，所以身体轨道上的动作不会重叠：延长或插入一个动作时，后面的动作自动顺延，与动作绑定的表情和叫声一起移动。表情和叫声可以同时出现，重叠时分行显示。

<figure>
  <div class="duck-scroll"><img src="_static/deck/dance-timeline.webp" width="1440" height="272" loading="lazy" alt="按住「蓄力稳站」右端向右拉长：青色竖线标出右端落在第 6 小节第 3 拍，后面的「招牌前滚翻」与「礼貌鞠躬」跟着推后 1 秒"></div>
  <figcaption>按住「蓄力稳站」的右端向右拖动：青色竖线标出它对齐到第 6 小节第 3 拍，<span class="duck-nowrap">后面的「招牌前滚翻」</span>「礼貌鞠躬」随之推后 1 秒，与翻滚绑定的「起飞」叫声也一起后移。</figcaption>
</figure>

| 操作 | 方法 |
| --- | --- |
| 调整顺序 | 拖动动作块；超过相邻动作的一半时，两个动作交换位置 |
| 修改时长 | 拖动动作块的左端或右端；前滚翻按真机的原速播放，时长固定 |
| 插入动作 | 把卡片拖入轨道（手机上先长按），或点卡片上的「＋」添加到末尾 |
| 接前滚翻 | 可以放在任何动作之后；翻滚之前 1 秒自动原地踏步，使双脚对齐 |
| 对齐 | 靠近相邻动作、播放头或节拍线时自动吸附；点「吸附对齐」可关闭 |
| 撤销与重做 | {kbd}`Ctrl+Z`、{kbd}`Ctrl+Shift+Z`；拖动过程中按 {kbd}`Esc` 取消 |
| 滚动与缩放 | 滚轮左右滚动，{kbd}`Ctrl` + 滚轮缩放 |

### 前滚翻使用的策略

「高难动作」按钮有两个选项，试跳和导出都按它执行，可以分别试跳之后再选择：

- **专用策略**（默认）：执行到前滚翻时切换到出厂的前滚翻策略，落地站稳之后由 SuperMimic 继续。
- **SuperMimic**：整支舞由一个策略完成。

## 传到小鸭子

::::{container} duck-split
:::{container}
1. 用手机或电脑连接小鸭子的热点，打开文件页 `http://192.168.4.1/files`。刚上电、仍处于「锁定」状态时可以直接上传；如果已经点过「启动」，先扶住它，在遥控页点「卸力」。
2. 把 `.mdm` 和 `.wav` 一起拖入「上传」区域，点「上传」。
3. 点「重启生效」。热点断开约 15 秒，恢复之后重新连接。

- **修改名称**：机器人按文件名识别舞蹈，上传之前可以在「板上的名字」中修改，也可以直接修改文件名。动作和配乐要一起修改。
- **只更换配乐**：上传之后立即可用，不需要重启。
- **容量**：一首配乐最长约 64 秒（512 KB）；机器人上最多保存 12 支舞，合计约 160 秒。超出时页面会提示，需要先在「板上文件」中删除几支。
:::
<figure>
  <img src="_static/deck/files-dance.webp" width="744" height="928" loading="lazy" alt="文件页的上传卡片：动作 my_dance.mdm 16 秒，配乐「夜曲.mp3」配给 my_dance，取开头 16 秒">
  <figcaption>没有 <code>.wav</code> 时，可以直接拖入歌曲，选择对应的舞蹈，浏览器会转换格式、截取到舞蹈的长度，再上传。</figcaption>
</figure>
::::

## 播放

::::{container} duck-split is-small
:::{container}
1. 小鸭子起立之后点「启动」，站稳 5 秒。
2. 在遥控页点舞蹈的名称，带 ♪ 的有配乐。它先读取配乐，不到一秒，然后音乐和舞蹈同时开始。

点停止、推动摇杆、卸力或者摔倒时，音乐和舞蹈一起停止。在翻滚过程中点停止，会等它落地站稳再停；需要立即卸力时，点「卸力」。

| 现象 | 处理方法 |
| --- | --- |
| 舞蹈的按钮是灰色的，或提示「请先站稳后再播舞」 | 点「启动」，站稳 5 秒之后再点 |
| 有 ♪ 但没有声音，页面显示「配乐没放出来」 | 重新上传这首配乐；保存的舞蹈较多时，删除几支再重启 |
| 上传时提示「板上的舞放不下了」 | 在「板上文件」中删除不再使用的舞蹈 |
:::
<figure>
  <img src="_static/deck/remote-dance.webp" width="555" height="1201" loading="lazy" alt="遥控页：正在播放 moonwalk，按钮变成绿色的「停止 moonwalk」">
  <figcaption>正在播放的舞蹈，<span class="duck-nowrap">按钮变成绿色的「停止」。</span><span class="duck-nowrap">点左边的「单次」可以切换成循环播放。</span></figcaption>
</figure>
::::

## 在电脑上转换格式

也可以不使用浏览器。先[安装课程环境](course/01-miniduck.md#安装课程环境)，再在学员仓根目录用命令转换并上传：

```{code-block} bash
:class: duck-wrap-code

# 把编舞台右上角「.npz」导出的参考动作转换成 my_dance.mdm
uv run firmware/tools/assets.py motion my_dance.npz --as my_dance
# 把歌曲转换成 my_dance.wav，并截取到舞蹈的长度
uv run firmware/tools/assets.py music 我的歌.mp3 --for my_dance.mdm
# 电脑连接小鸭子的热点之后上传，再重启
uv run firmware/tools/assets.py upload my_dance.mdm my_dance.wav --reboot
```

换一支舞不需要重新训练，用的是同一份策略。想知道它怎样训练出来，从[课程表](course/index.md)开始，按顺序学到主线 10。
