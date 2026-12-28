# 版本与更新日志

仓库、硬件、固件和策略各有版本号，对应关系统一写在学员仓根目录的 [`versions.toml`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/versions.toml)。

## 核对版本

连接小鸭子的热点，打开文件页 `http://192.168.4.1/files`，把页面顶部的硬件和固件版本与下面的卡片对照。

## 当前版本

:::::{container} duck-grid duck-facts
:::{container} duck-card
学员仓

{{course_version}}
:::
:::{container} duck-card
当前硬件

{{hardware}} · [{{servo}}]{.duck-nowrap}
:::
:::{container} duck-card
当前固件

{{firmware}} · [更新步骤](firmware.md)
:::
:::::

:::{container} duck-stack
| 对象 | 版本号的格式 | 规则 |
| --- | --- | --- |
| 手册与代码 | `v主.次.修订`，预发布版在后面加 `-alpha.1` 这样的序号 | 每次发布对应一个标签，发布之后不再修改 |
| 硬件 | `<日期>-<舵机>` | 硬件改变时增加一个版本；仿真模型和策略使用同一个版本号 |
| 固件 | `主.次.修订`，预发布版同样加序号 | 显示在文件页的顶部 |
:::

## 更新日志

### v1.0.0-alpha.3

全部 15 讲课程视频链接与在线直接播放齐备，见 [Release `v1.0.0-alpha.3`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.3)。

- **全套 15 讲视频与课件**：[课程表](course/index.md)中全部 15 讲的「课件」和「视频」均可直接点击跳转；每一讲页面均内置 B 站播放器与 B 站观看链接，网页内即可边看视频边翻课件。
- **主线 01 更新**：[01 上手 MiniDuck](course/01-miniduck.md) 更新为 46 页新版课件与视频，开场加入圣诞舞演示、学完能做出的成果展示与 15 讲学习指引，新增网页无线升级与 USB 烧录固件章节。
- **学员仓同步**：仓库 README 课程表补全全部 15 讲在线手册入口与 B 站视频链接。

### v1.0.0-alpha.2

编舞台新增新年预设舞，见 [Release `v1.0.0-alpha.2`](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases/tag/v1.0.0-alpha.2)。

- **新年快乐鸭 · 恭喜发财版（`happy_new_year`）**：配乐采用《恭喜发财》双副歌（41.0 秒、130 BPM），包含踏步、斜滑步、踢腿、深蹲、陀螺转、太空步、招牌前滚翻与三段式拜年鞠躬。打开<a href="_static/web-sim/dance.html?preset=happy_new_year" target="_blank" rel="noopener">在线编舞台（新年快乐鸭）</a>即可试跳，或一键导出 `.mdm` 与 `.wav` 上传小鸭子，步骤见[让小鸭子跳舞](dance.md)。

### v1.0.0-alpha.1

1.0 的第一个预发布版。训练代码、固件、仿真台、编舞台和手册同时更新，小鸭子跳舞时可以播放配乐。

#### 升级步骤

- **真机**：`0x10000_firmware.bin` 和 `0xa70000_assets.bin` 必须一起更新，步骤见[固件与策略更新](firmware.md)。更新文件区会清除自己上传的策略、舞蹈、配乐、叫声和上电记录，请先备份；零点标定会保留。
- **学员仓**：运行 `git pull` 和 `uv sync`。目录和接口都有变化，自己编写的脚本需要按[架构说明](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/ARCHITECTURE.md)修改。
- 固件和策略已经通过仿真与电脑端的测试，还没有在真机上逐项验证。更新之后第一次开机时，把小鸭子放在平地上，周围留出空间，扶住它再点「启动」。

#### 固件

- **舞蹈配乐**：动作 `<名>.mdm` 和配乐 `<名>.wav` 一起上传，音乐与舞蹈同时开始，停止、摔倒或卸力时音乐立即停止，见[让小鸭子跳舞](dance.md)。
- **在文件页上传歌曲**：拖入 MP3、WAV、M4A 或 OGG，浏览器自动转换格式，一首最长约 64 秒，上传之后不需要重启。
- **修改文件名就是修改舞蹈的名称**，上传之前也可以在文件页修改。
- **走路和踢球使用新训练的策略**：指令是 0.3 米/秒时，仿真中的实际速度约为 0.28 米/秒。
- **速度上限**：前进最快 0.35 米/秒，后退最快 0.25 米/秒，遥控页、键盘和 `pyduck` 相同，见[走路](basic-use.md#走路)。
- **站立更稳定**：站立时动作缩放默认是 0.80，倒地起身仍使用完整幅度。

#### 编舞台与仿真台

- <a href="_static/web-sim/dance.html" target="_blank" rel="noopener">编舞台</a>可以同时导出动作和配乐；试跳与音乐保持同步；支持手机和平板；内置合唱配乐的预设舞「圣诞快乐鸭」，见[让小鸭子跳舞](dance.md)。
- <a href="_static/web-sim/index.html" target="_blank" rel="noopener">在线仿真台</a>更新为 1.0 的出厂策略，速度上限和直行时自动保持方向的规则与真机相同；把自己训练的 `.mdp` 拖入页面就能试跑。

#### 手册与课件

- 全部 15 讲的课件都可以在线阅读，选修 5 讲各有单独的一页，见[课程表](course/index.md)。
- 首页按读者的情况分成四条路线，左侧目录按用途分成六组。

#### 训练代码

- 代码分为三个包，依赖关系是单向的：`miniduck_sim/` 是仿真，对外只有一个 `DuckEnv`；`training/` 是 PPO 与 SuperMimic 两种算法；`deploy/` 把策略部署到机器人。
- 训练的接口是一行 `fit(model, data)`，七个动作共用一条命令，例如 `uv run python -m training.train walk --out runs/walk`。
- 七个动作共用一套随机化：每个回合重新抽取 19 项参数，每次读取传感器时再加入 4 项噪声。
- SuperMimic 的训练代码和 352 段参考动作一起公开，见[SuperMimic 通用动作跟踪](course/10-supermimic.md)。课程的 notebook 全部按新代码重写。

各版本的完整记录在学员仓的 [CHANGELOG](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/CHANGELOG.md) 和 [Releases](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/releases)。
