# 固件与策略更新

从 `0.14.0` 及以上升级，可直接在网页文件页（`/files`）无线 OTA 升级固件与文件区；从 `0.12.0` 或更早旧版升级因分区表变更，首次需要用 USB 烧写全部六个文件。只替换同硬件版本的单个策略时，随时可以用网页上传。

::::{container} duck-grid
:::{container} duck-card
[网页更新策略](#网页更新策略)

只换动作模型：手机或电脑连小鸭子的热点即可。
:::
:::{container} duck-card
[网页 OTA 升级](#网页-ota-升级固件与文件区)

已在 `0.14.0` 及以上固件：无需插线，在 `/files` 页直接无线升级。
:::
:::{container} duck-card
[烧写固件](#烧写固件)

从 `0.12.0` 及更早旧版升级、初始化新板或整块恢复：需要 Windows 电脑和 USB-C 数据线。
:::
::::

当前版本：固件 {{firmware}}，硬件版本 {{hardware}}。

## 网页更新策略

策略是 `.mdp` 文件，文件名就是模型名。

| 文件 | 模型 |
| --- | --- |
| `standup.mdp` | 站立与倒地起身 |
| `velstand-flat.mdp` | 行走 |
| `sitstand.mdp` | 坐下与起立 |
| `ground-pick.mdp` | 捡东西 |
| `ball-kick.mdp` | 踢球 |
| `roulade.mdp` | 翻滚 |

出厂策略的 `.mdp` 文件在仓库的 {{policy_dir}} 目录下。只能上传同一个硬件版本训练出来的策略，版本不对时板子会拒收。

旧硬件版本的策略不能上传到新版固件。从旧版升级请按下文[烧写固件](#烧写固件)全刷，不要把旧策略传回板上。

1. 手机或电脑连上小鸭子的热点。
2. 打开遥控页 `http://192.168.4.1`，点「卸力」。站立和行走时不能上传，文件页的上传、重启按钮是灰的。
3. 打开文件页 `http://192.168.4.1/files`，在「上传」一栏选择 `.mdp` 文件（可以多选），点「上传」。页面提示「已保存，重启后生效」。

   ![上传完成：页面提示重启后生效](images/web-files-uploaded.jpg){w=320px}

4. 点「重启」。热点断开约 15 秒后恢复，重新连上。
5. 回到文件页，「当前策略」表里这个模型的来源变成「上传」。

   ```{figure} images/web-files-after.jpg
   :alt: 文件页的「当前策略」表
   :width: 320px
   :class: duck-figure

   旧版界面示例：`velstand-flat` 的来源是「上传」，其余模型是「出厂」。
   ```

上传的文件损坏、硬件版本不对或文件名不是模型名时，板子当场拒收，原来的文件不动。上传的策略开机载入失败时，自动退回出厂策略，来源一栏会写明原因。

**恢复出厂**：文件页最下面的「恢复出厂」删除全部上传的策略和叫声并重启，回到出厂文件。出厂文件不会被删除。

也可以在电脑上用仓库里的命令行工具上传。先在能上网时按[仿真器](simulator.md)页装好环境，再连小鸭子的热点，然后在仓库根目录运行：

{{policy_upload_example}}

查看板上的文件，或恢复出厂：

```bash
uv run firmware/tools/assets.py ls        # 列出板上的文件
uv run firmware/tools/assets.py restore   # 恢复出厂
```

## 更换叫声

叫声是 16 kHz 单声道 WAV，文件名是 `<叫法>_<变体号>.wav`。叫法有 `alarm`、`greet`、`inquire`、`peck`、`chirp`、`coo`、`wheee_start`、`wheee_loop`、`wheee_end`，变体号 0–9。同名文件替换出厂的那一段，新的变体号是增加一段。

常见音频可以用工具转换成板上的格式，再按上面的步骤在文件页上传。在仓库根目录运行：

```bash
uv run firmware/tools/assets.py audio 我的叫声.mp3 --as greet_3
```

## 网页 OTA 升级固件与文件区

板子上已经是 **`0.14.0` 或更新的固件**（新双 app 槽分区表）时，无需拆线连电脑，可直接在文件页 `http://192.168.4.1/files` 无线升级：

1. 连上小鸭子的热点，在遥控页 `http://192.168.4.1` 点「卸力」。
2. 打开文件页 `http://192.168.4.1/files`，找到固件与文件区升级入口：
   - **从 `0.14.0`–`0.14.3` 升级 `2026-11-26-hd1910` 到 `0.14.4`**：`0.14.4` 更新了出厂策略，请先备份自定义文件与上电记录，再先后上传 `0x10000_firmware.bin` 与 `0xa70000_assets.bin`（只传 `firmware.bin` 不会装上新出厂策略）。零点标定与舵机种类保留，旧调参首次开机自动恢复成训练值。
   - **板子上已是 `0.14.4` 或更新、且后续仅升级固件（出厂策略未变）**：只需上传 `0x10000_firmware.bin`，零点标定、上传文件和上电记录全部保留；写入另一应用槽失败时自动回退原槽。
3. 也可以在电脑连上热点后，用命令行工具完成无线 OTA：

```bash
uv run firmware/tools/assets.py upload-fw firmware/0.14.4/0x10000_firmware.bin
# 如需同时更新出厂策略文件区（会清空上传文件与上电记录，请先备份）：
uv run firmware/tools/assets.py upload-assets firmware/0.14.4/0xa70000_assets.bin
```

## 烧写固件

需要一台 Windows 10 或 11 电脑和一根能传数据的 USB-C 线。

### 下载

| 文件 | 说明 |
| --- | --- |
| {{firmware_link}} | 编译好的固件，就在仓库里：六个 `.bin` 文件和一份 `烧写地址.txt` |
| {{tool_link}} | 乐鑫 Flash 下载工具，解压就能用，不用安装 |

已经 `git clone` 过仓库的，先在仓库目录运行 `git pull`，再用 {{firmware_dir}} 下的文件。没有的话，在[仓库主页](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course)点 Code → Download ZIP 下载整个仓库。

烧写工具读不了含中文的路径。把烧写工具和仓库里的 {{firmware_dir}} 文件夹放在不含中文的路径下，比如 `C:\MiniDuck\`。

### 连接电脑

USB-C 线一头插头板，一头插电脑。打开「设备管理器」→「端口 (COM 和 LPT)」，找到 `USB-SERIAL CH340 (COMx)` 这一行，记下串口号。

没有这一行时，先换一根能传数据的线；还没有就安装[沁恒 CH341SER 驱动](https://www.wch.cn/downloads/CH341SER_EXE.html)，装完拔插一次 USB 线。

### 打开工具

运行 `flash_download_tool_3.9.11.exe`，ChipType 选 **ESP32-S3**，WorkMode 选 Develop，LoadMode 选 UART，点 OK。

![ChipType 选 ESP32-S3，另外两项不动](images/flash-01-mode.png){w=320px}

### 填文件和地址

刷文件区会清掉上传文件和上电记录。烧写前，备份原先上传的策略和叫声文件，并到调试页下载要保留的上电记录。零点标定和调参存放在非易失性配置区（NVS）；按下文烧写而不擦除整片闪存，不用重新标定。

在 SPIDownload 页逐行选择文件：点行尾的「...」选文件，在 `@` 后面填地址，勾上最左边的框。填对后，文件框和地址框都变绿。文件名前面就是它的地址。

:::{container} duck-flash-addresses
| 地址 | 文件 |
| --- | --- |
| `0x0` | `0x0_bootloader.bin` |
| `0x8000` | `0x8000_partitions.bin` |
| `0xe000` | `0xe000_ota_data_initial.bin` |
| `0x10000` | `0x10000_firmware.bin` |
| `0x750000` | `0x750000_srmodels.bin` |
| `0xa70000` | `0xa70000_assets.bin` |
:::

能打开文件页时，先查看顶部的固件和硬件版本，再检查「当前策略」表。版本号正确不代表文件区也刷好了。

| 情况 | 勾选哪些文件 |
| --- | --- |
| 固件和硬件版本都与本页一致、六个模型都已载入，且不需要整块恢复 | 不用烧写 |
| 板子上已是 `0.14.4` 或更新的固件（且仅更新固件） | 只勾 `0x10000_firmware.bin`（零点标定、上传文件与上电记录都留着） |
| 板子上已是 `0.14.0`–`0.14.3` 的 `2026-11-26-hd1910` 固件 | 勾 `0x10000_firmware.bin` 与 `0xa70000_assets.bin` 两行（先备份上传文件与上电记录；也可用上方网页 OTA 升级） |
| 从 `0.12.0` 及更早旧固件升级、有模型未载入、新板或需要整块恢复 | 六行全填、全勾（新双 app 槽分区表必须六文件全烧） |

保持 DoNotChgBin 勾选。右下角 COM 选刚才记下的串口号，BAUD 选 921600。

<figure class="duck-figure">
  <img src="_static/deck/flash-addresses.webp" width="1100" height="498" loading="lazy" alt="现场课烧写工具截图，六个固件文件与对应地址都已填好并变绿">
  <figcaption>旧版界面示例：填对后，文件名和地址应显示为绿色。不要照抄图里的文件名；请使用上表所列文件。</figcaption>
</figure>

### 烧写

点 START。工具自动让板子进入下载模式，状态块走完后显示「FINISH 完成」。

:::{container} duck-note
**不要点 ERASE。** 它会擦掉整片闪存，零点标定和调参也会丢失。
:::

```{figure} images/flash-rows.png
:alt: 烧写工具完整主窗口。中间有 DoNotChgBin，左下角是 START、STOP、ERASE，右下角是 COM 和 BAUD。
:class: duck-figure

旧版界面示例：右下角选 COM 和 BAUD，左下角点 START；不要点同一排的 ERASE。文件名以上表为准。
```

烧完拔掉 USB 线再插上；身体板电源开着的话，关一下再开。

弹出「2-sync fail」时，板子没有进入下载模式。

```{figure} images/flash-04-sync-fail.png
:alt: 烧写工具的 2-sync fail 报错弹窗
:width: 320px
:class: duck-figure

旧版界面示例：只用于辨认报错，不要照抄文件名和串口号。
```

1. 核对 COM 号，关掉占用这个串口的软件，BAUD 改成 115200 再试。
2. 还不行就手动进入下载模式：头板 USB-C 口旁边有复位和下载两个按键。按住下载键，按一下复位键，松开下载键，然后点 START。

### 核对

连上小鸭子的热点，打开文件页 `http://192.168.4.1/files`。顶部的固件版本应为 {{firmware}}，硬件版本应为 {{hardware}}。「当前策略」表里六个模型的来源都应为「出厂」。

如果有模型缺失或来源显示「无」，即使顶部版本正确也不要启动。重新烧写全部六个文件。
