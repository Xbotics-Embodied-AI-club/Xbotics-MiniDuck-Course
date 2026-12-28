# 固件烧录与更新

当前版本：固件 {{firmware}}，硬件版本 {{hardware}}。固件由两部分组成：`firmware.bin` 是机器人上运行的程序，`assets.bin` 是出厂文件区，包含七份策略和 27 段叫声。

## 下载当前固件

:::{container} duck-stack
| 文件 | 说明 |
| --- | --- |
| {{firmware_link}} | 学员仓中编译好的固件：六个 `.bin` 文件和一份 `烧写地址.txt`（也可在[仓库主页](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course)点 Code → Download ZIP） |
| {{tool_link}} | 乐鑫 Flash 下载工具（仅 USB 烧录需要），解压之后直接使用，不需要安装 |
:::

:::{container} duck-note
**`firmware.bin` 和 `assets.bin` 必须一起更新**。1.0 的固件只能使用 1.0 的站立策略；如果只更新固件，小鸭子无法站立。
:::

更新文件区会清除自己上传的策略、舞蹈、配乐、叫声和上电记录。需要保留的内容先备份：文件保留原件，上电记录在调试页 `http://192.168.4.1/debug` 下载。零点标定和舵机型号会保留，不需要重新标定；调整过的参数恢复成默认值。

## 选择烧录方式

::::{container} duck-grid
:::{container} duck-card
[方式一：网页无线升级](#方式一网页无线升级)

文件页顶部显示的固件版本是 `0.14.0` 或更新时，连接热点就能升级，不需要数据线。
:::
:::{container} duck-card
[方式二：USB 烧录](#方式二usb-烧录)

新的控制板、更早的固件，或者需要完整恢复时使用。需要一台 Windows 电脑和一根 USB-C 数据线。
:::
:::{container} duck-card
[更换策略](#更换策略)

只更换一个动作的策略：把 `.mdp` 拖入文件页，重启之后生效。
:::
:::{container} duck-card
[更换叫声](#更换叫声)

把录音拖入文件页，浏览器转换格式之后上传。
:::
::::

## 方式一：网页无线升级

先按上方[下载当前固件](#下载当前固件)准备好 `0x10000_firmware.bin` 和 `0xa70000_assets.bin`。

1. 把小鸭子放在平地上，周围留出空间：它每次上电或重启之后，几秒内会自动起立。
2. 连接小鸭子的热点，打开文件页 `http://192.168.4.1/files`。刚上电、仍处于「锁定」状态时可以直接上传；如果已经点过「启动」，先扶住它，在遥控页点「卸力」。
3. 在「固件升级」中选择 `0x10000_firmware.bin`，点「上传升级」并确认。等待它重启，重新连接热点。
4. 再选择 `0xa70000_assets.bin`，同样上传并确认，等待它再次重启。先上传固件，再上传文件区，顺序不能颠倒。
5. 按下面的步骤[核对](#核对)。

新固件写入另一个分区，如果无法启动，会自动恢复到原来的固件。

也可以在电脑上使用命令行。先在能够联网时[安装课程环境](course/01-miniduck.md#安装课程环境)，再连接小鸭子的热点，在学员仓根目录运行：

{{firmware_upload_example}}

## 方式二：USB 烧录

需要一台 Windows 10 或 11 电脑和一根支持数据传输的 USB-C 线，全过程约 2 分钟。

烧写工具不支持含中文的路径。先按上方[下载当前固件](#下载当前固件)准备好固件包与乐鑫烧写工具，把烧写工具和 {{firmware_dir}} 文件夹放在不含中文的路径下，例如 `C:\MiniDuck\`。

### 连接电脑

用 USB-C 线连接电脑和头部的主控板（头板），身体背面的 USB-C 口是充电用的，不要接错。打开「设备管理器」→「端口 (COM 和 LPT)」，找到 `USB-SERIAL CH340 (COMx)`，记录串口号。

如果没有这一项，先更换一根支持数据传输的线；仍然没有时，安装[沁恒 CH341SER 驱动](https://www.wch.cn/downloads/CH341SER_EXE.html)，安装之后重新插拔 USB 线。

### 填文件和地址

1. ::::{container} duck-split is-narrow
   运行 `flash_download_tool_3.9.11.exe`，ChipType 选 [**ESP32-S3**]{.duck-nowrap}，WorkMode 选 Develop，LoadMode 选 UART，点 OK。

   ```{image} images/flash-01-mode.png
   :alt: ChipType 选 ESP32-S3，另外两项不动
   :class: duck-image duck-window
   ```
   ::::

2. 在 SPIDownload 页逐行填写：点行尾的「...」选择文件，在 `@` 后面填写地址，勾选最左边的方框。文件名的开头就是它的地址，填写正确时文件框和地址框都变成绿色。

   <figure>
     <img class="duck-window" src="_static/deck/flash-addresses.webp" width="1100" height="454" loading="lazy" alt="烧写工具的六行：每行一个文件和它的地址，都已勾选、都是绿的">
     <figcaption>六行都已勾选，并且都是绿色。</figcaption>
   </figure>

   :::{container} duck-stack is-named
   | 地址 | 文件 | 内容 |
   | --- | --- | --- |
   | `0x0` | `0x0_bootloader.bin` | 引导程序，上电之后首先运行 |
   | `0x8000` | `0x8000_partitions.bin` | 分区表 |
   | `0xe000` | `0xe000_ota_data_initial.bin` | 记录从哪个固件分区启动 |
   | `0x10000` | `0x10000_firmware.bin` | 固件本体 |
   | `0x750000` | `0x750000_srmodels.bin` | 语音识别模型 |
   | `0xa70000` | `0xa70000_assets.bin` | 出厂文件区 |
   :::

3. 保持 DoNotChgBin 勾选。右下角 COM 选择前面记录的串口号，BAUD 选择 921600。

原来的固件是 `0.14.0` 或更新时，只勾选 `0x10000_firmware.bin` 和 `0xa70000_assets.bin` 两行；其他情况六行全部勾选。

### 烧写

::::{container} duck-split is-wide is-middle
点 START。工具自动让控制板进入下载模式，完成之后状态块显示「FINISH 完成」。

```{image} images/flash-panel.png
:alt: 烧写工具左下角是 START、STOP、ERASE 三个按钮，右边是串口号和波特率
:class: duck-image duck-window
```
::::

:::{container} duck-note
**不要点 ERASE**。它会擦掉整片闪存，零点标定和调参也会丢失。
:::

烧写完成之后，重新插拔 USB 线；如果身体板的电源已经打开，关闭之后再打开。

::::{container} duck-split is-wide
:::{container}
弹出「2-sync fail」说明控制板没有进入下载模式：

1. 核对 COM 号，关闭占用这个串口的软件，把 BAUD 改成 115200 再试。
2. 如果仍然失败，手动进入下载模式：头板 USB-C 口旁边有复位和下载两个按键。按住下载键，按一次复位键，松开下载键，然后点 START。
:::
```{image} images/flash-sync-fail.png
:alt: 烧写工具的 2-sync fail 报错弹窗
:class: duck-image duck-window
```
::::

## 核对

连接小鸭子的热点，打开文件页 `http://192.168.4.1/files`：

- 页面顶部显示硬件版本 {{hardware}}、固件 {{firmware}}；
- 「策略」表中的六个动作、「自定义 / 跟踪策略」中的 `smimic`，来源都是「出厂」。

如果有策略缺失，或来源显示「无」，说明文件区没有更新成功：不要点「启动」，重新上传 `0xa70000_assets.bin`；仍然不正常时，用 USB 烧写全部六个文件。

版本和策略都正确之后，按[基础使用](basic-use.md#启动与卸力)启动。

## 更换策略

策略是 `.mdp` 文件，文件名就是策略的名称。上传同名的文件，就会代替出厂的策略：

| 文件 | 动作 |
| --- | --- |
| `standup.mdp` | 站立与倒地起身 |
| `velstand-flat.mdp` | 行走 |
| `sitstand.mdp` | 坐下与起立 |
| `ground-pick.mdp` | 捡东西 |
| `ball-kick.mdp` | 踢球 |
| `roulade.mdp` | 翻滚 |
| `smimic.mdp` | 跳舞 |

把自己训练的策略导出成 `.mdp` 的方法见[模型量化与真机部署](course/08-quant-deploy.md)；出厂策略在学员仓的 {{policy_dir}} 中。

1. 连接小鸭子的热点，打开文件页 `http://192.168.4.1/files`。如果已经点过「启动」，先扶住它，在遥控页点「卸力」；没有卸力时，上传和重启按钮是灰色的。
2. ::::{container} duck-split
   把 `.mdp` 拖入「上传」区域（可以一次拖入多个），点「上传」。页面提示「已保存，重启后生效」。

   ```{image} images/files-uploaded.webp
   :alt: 上传完成：velstand-flat.mdp 已保存，重启后生效
   :width: 390px
   :class: duck-image
   ```
   ::::

3. 点「重启生效」。热点断开约 15 秒，恢复之后重新连接。
4. 回到文件页，「策略」表中这份策略的来源变成「上传」。

文件损坏或硬件版本不符时，机器人会拒绝接收，原来的文件不变。开机时载入失败，会自动恢复使用出厂策略，并在来源一栏说明原因。

也可以在电脑上用命令行上传：

{{policy_upload_example}}

## 更换叫声

叫声的文件名是 `<类别>_<序号>`，类别有 `alarm`、`greet`、`inquire`、`peck`、`chirp`、`coo`、`wheee_start`、`wheee_loop`、`wheee_end`，序号是 0–9。同名的文件代替出厂的叫声，新的序号增加一段叫声，播放时从同一类别中随机选择。

把录音命名成 `greet_3.mp3` 这样的形式，拖入文件页上传，浏览器会转换格式，重启之后生效。上传之后，在文件页的「叫声」一栏点按钮可以试听。

## 恢复出厂

文件页底部的「恢复出厂」会删除全部上传的策略、舞蹈、配乐和叫声，并重启，恢复使用出厂文件。出厂文件不会被删除。

也可以使用命令行：

```bash
# 列出机器人上的文件，以及开机时载入的内容
uv run firmware/tools/assets.py ls
# 恢复出厂
uv run firmware/tools/assets.py restore
```

## 常见问题

::::{container} duck-stack
| 现象 | 原因 | 处理方法 |
| --- | --- | --- |
| 上传、重启按钮是灰色的 | 正在站立、行走，或倒地之后即将起身 | 扶住它，在遥控页点「卸力」 |
| 提示「硬件版本不符」 | 这份策略是为其他硬件版本训练的 | 换成 {{hardware}} 的策略 |
| 来源一栏显示原因和「已回退」 | 上传的文件没有载入，当前使用出厂策略 | 按提示重新导出并上传，或点「恢复出厂」 |
| 烧写之后反复重启 | 遗漏了引导程序或分区表，或者文件不属于同一个固件包 | 重新烧写全部六个文件，零点标定不受影响 |
| 设备管理器中没有 CH340 | 没有安装驱动，或数据线只支持充电 | 安装上面的驱动，或更换数据线 |
::::
