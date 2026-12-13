# 仿真器与网页仿真工作台

仓库里的仿真模型和你手上的小鸭子是同一个硬件版本 {{hardware}}，六个出厂策略可以直接在浏览器或电脑上实时运行，也可以用 `pyduck` 跑同一套 Python 控制代码。

<div class="duck-hero">
  <div>
    <p class="duck-kicker">MUJOCO WASM · 网页实时仿真工作台</p>
    <p class="duck-lead">打开浏览器就能跑真机策略，还能用 pyduck 一行代码直连</p>
    <p>内置 MuJoCo 物理仿真、6 个 {{firmware}} 出厂策略与 5 联实时示波器。在线免安装即可体验；本机启动一条命令就能接入 <code>pyduck</code> 与手机扫码遥控。</p>
    <p><a class="duck-action" href="_static/web-sim/index.html" target="_blank" rel="noopener">打开在线网页仿真台</a></p>
  </div>
  <img src="_static/deck/web-sim-hero.webp" width="1440" height="900" alt="MiniDuck 网页实时仿真工作台：左侧 3D 小鸭子与控制栏，右侧 5 联 IMU 与 61 维观测示波器">
</div>

## 如何打开仿真平台

网页仿真工作台提供**在线免安装**和**本机完整版**两种打开方式，物理模型与策略推理完全一致：

| 打开方式 | 适合场景 | 需要安装什么 | 支持的功能 |
| --- | --- | --- | --- |
| **在线网页仿真台** | 立刻上手体验、拖入自训 `.onnx`/`.json` 试跑 | **无需安装**，浏览器直接打开 | 6 个出厂动作、键盘/推倒扰动、5 联示波器、放球测试、拖入本地策略 |
| **本机网页仿真工作台** | 跑 `pyduck` Python Demo、测试自定义 `.mdp`、手机扫码遥控 | 学员仓 + `uv sync`（纯 Python，无需 Node.js） | 以上全部 + **`pyduck` 实时直连** + **手机扫码遥控** + **int8 `.mdp` 上传热载** |

### 方式一：零安装直接在线打开

点击上方按钮，或直接访问 <a href="_static/web-sim/index.html" target="_blank" rel="noopener">在线网页仿真台（新窗口打开）</a>。页面加载完成后（约 2 秒）小鸭子自动站立，右侧示波器开始实时滚动：

- **键盘操作**：`W/S` 前后行走、`A/D` 左右平移、`Q/E` 左右转向、方向键转头、`J` 坐下、`K` 起立、`1/2/3` 捡东西/踢球/前滚翻、`M` 张嘴、`L` 卸力、`Space` 急停、`R` 站立复位。
- **抗扰与传感器测试**：按住 `Shift` + 左键拖动机身可实时推倒扰动；点左上角 **「放球到脚前」** 可在头部 ToF 测距前方放置小球。
- **试跑自己训练的策略**：点右上角 **「载入本地 .onnx / .json」**（或直接把训练导出的 `.onnx` + `.json` 拖进页面），不用刷固件就能立刻看真机同口径的步态表现。

### 方式二：本机打开网页仿真工作台（支持 `pyduck` 与手机遥控）

先克隆并同步课程仓库（需要 [uv](https://docs.astral.sh/uv/)；已克隆过的同学运行 `git pull && uv sync`）：

```{code-block} bash
:class: duck-wrap-code

git clone https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course.git
cd Xbotics-MiniDuck-Course
uv sync
```

在仓库根目录启动纯 Python 中继服务（无需安装 Node.js、无需编译、无需管理员权限）：

```{code-block} bash
:class: duck-wrap-code

uv run python web_sim/scripts/serve.py
```

看到终端输出 `http://127.0.0.1:4173/` 后，用电脑浏览器打开该地址：

- 左上角 `pyduck` 指示灯就绪，等待 Python 脚本或 Jupyter Notebook 接入。
- 点击右上角 **「手机遥控」**，手机与电脑在同一局域网下扫码即可直接当无线手柄遥控仿真鸭。

## 用 `pyduck` 直连网页仿真工作台与 Jupyter Demo

学员仓自带 `pyduck 0.2.0`（`uv sync` 时自动安装）。同一份控制代码只需修改连接目标这一行，即可在**浏览器实时仿真工作台**与**真机**之间无感切换：

```{code-block} python
:class: duck-wrap-code

from pyduck import Duck

# 连本机网页仿真工作台（先打开 http://127.0.0.1:4173/）
TARGET = "sim"
# 切回真机时，只需把上面这一行改成真机热点或局域网 IP：
# TARGET = "192.168.4.1"

with Duck.connect(TARGET, timeout=5.0) as duck:
    st = duck.state.get()
    print(f"[{duck.mode}] 状态={st.state_cn} 闭环={st.loop_hz:.1f}Hz 电池={st.battery_v:.2f}V")
    with duck.motion.drive() as d:
        d.twist(vx=0.22)  # 20 Hz 持续保活前进；离开 with 块自动 0.5 s 平滑减速停步
```

### 一键运行 Jupyter Notebook Demo

仓库提供了可直接按格运行的完整教学 Demo：[notebooks/M09-pyduck-sdk/m09_pyduck_web_sim_demo.ipynb](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/notebooks/M09-pyduck-sdk/m09_pyduck_web_sim_demo.ipynb)。

在仓库根目录另开一个终端启动 JupyterLab：

```{code-block} bash
:class: duck-wrap-code

uv run jupyter lab notebooks/M09-pyduck-sdk/m09_pyduck_web_sim_demo.ipynb
```

依次运行 8 个代码格即可在浏览器画面里实时看到完整闭环（第 1 格也会自动检测 `4173` 端口，若未手动启动 `serve.py` 会自动后台拉起并打印浏览器打开链接）：

1. 自动检测 / 启动本机 `web_sim` 服务并确认浏览器连接状态；
2. `Duck.connect("sim")` 建连，读取状态、双 IMU、ToF 测距与 `duck.capabilities`；
3. 读取 15 路舵机实时角度、目标值与健康诊断；
4. `drive()` 连续行走 + 自动平滑减速、原地转向、坐下、起立、播放叫声；
5. ToF 测距与避障闭环（点击网页左上角 **「放球到脚前」** 即可实时触发避障刹车）；
6. 在线调参（`duck.tune`）与 `tune_deviated` 偏离告警检测、一键恢复默认；
7. 自定义 int8 策略（`.mdp`）全链路：卸力 → `upload` → `load` → 站稳 1 s → `run` → 事件日志回看；
8. 仿真与真机能力边界演示：硬件专属接口自动拦截并抛出明确提示。

<figure class="duck-figure">
  <img src="_static/deck/web-sim-pyduck.webp" width="1440" height="900" alt="pyduck 已连接网页仿真工作台，左上角显示 pyduck 已连 (1)，右侧示波器实时跟踪行走指令与关节响应">
  <figcaption>运行 Jupyter Demo 时，左上角 <code>pyduck 已连 (1)</code> 亮起，右侧 5 联示波器实时显示速度指令、关节目标/实测与 61 维网络输入。</figcaption>
</figure>

### 仿真与真机能力边界

| 能力 | 网页仿真（`Duck.connect("sim")`） | 真机（`Duck.connect("192.168.4.1")`） |
| --- | --- | --- |
| 状态、双 IMU、ToF、15 路舵机读取与诊断 | 支持（与真机二进制协议一致） | 支持 |
| `motion` 行走/转向/坐立/技能/卸力、`sounds` 发声 | 支持 | 支持 |
| `tune` 在线调参与 `tune_deviated` 偏离告警 | 支持 | 支持 |
| `policy` 自定义 `.mdp`（int8）上传、热载、定时运行、事件日志 | 支持（浏览器内逐位对齐 int8 推理） | 支持 |
| `wifi` 板上配网、物理零位标定、Flash 上电黑匣子记录 | 明确拦截并抛 `DuckCommandError`（见 `duck.capabilities`） | 支持 |

全部接口参数见 [pyduck API.md](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/blob/main/sdk/pyduck/API.md)。仓库 `sdk/pyduck/examples/` 下的所有命令行例程同样支持直接加 `--ip sim` 连网页仿真台。

## 用 Python 连接真机

在学员仓根目录运行 `uv sync` 会一并安装 `pyduck`。让电脑连上小鸭子的热点 `MiniDuck`（默认 IP `192.168.4.1`），把 `--ip` 或 Notebook 里的 `TARGET` 设为 `192.168.4.1` 即可运行同一份代码：

```{code-block} bash
:class: duck-wrap-code

# 只读整机状态、双 IMU、ToF 与 15 路舵机
uv run python sdk/pyduck/examples/01_state_and_sensors.py --ip 192.168.4.1

# 改回 --ip sim 即可在网页仿真工作台先试跑同一例程
uv run python sdk/pyduck/examples/01_state_and_sensors.py --ip sim
```

其他例程与说明见 [sdk/pyduck](https://github.com/Xbotics-Embodied-AI-club/Xbotics-MiniDuck-Course/tree/main/sdk/pyduck)。

## 桌面原生 MuJoCo 查看器

除网页仿真工作台外，仓库也保留了桌面原生 MuJoCo 窗口（`viewer.py`），适合本地训练后快速回放单个策略或做离线评测：

```{code-block} bash
:class: duck-wrap-code

uv run python training/export/viewer.py --skill velstand-flat
```

<figure class="duck-figure">
  <video class="duck-motion" controls muted playsinline preload="none" width="540" height="540" poster="_static/deck/walk.webp" src="_static/deck/walk.mp4" aria-label="小鸭子仿真行走动画"></video>
  <figcaption>桌面原生查看器行走效果；在启动命令的终端里按键控制，按键见下表。</figcaption>
</figure>

| 按键 | 动作 |
| --- | --- |
| 长按 `W` | 持续向前走，松开后停下 |
| `S` | 后退 |
| `A`、`D` | 转向 |
| `J`、`L` | 横向平移 |
| 空格 | 清零运动指令，停止行走 |
| `R` | 重置仿真 |
| `Q` | 关闭查看器并返回终端 |

查看其他出厂动作：

```{code-block} bash
:class: duck-wrap-code

# 从趴下的姿势起身
uv run python training/export/viewer.py --skill standup --start prone

# 坐下 / 保持站立
uv run python training/export/viewer.py --skill sitstand --vx 1
uv run python training/export/viewer.py --skill sitstand
```

主线 M04 与选修 S03–S05 训练的是平地直走。用查看器看这些课程策略时，用 `W` 观察前进步态；后退和转向不是这两个训练任务的目标。

## 打包与运行自定义策略

训练并导出自己的策略后（以导出到 `result/mypick-export` 的 `ground-pick` 为例），用 `assets.py policy` 打包成 `.mdp`：

```{code-block} bash
:class: duck-wrap-code

uv run python firmware/tools/assets.py policy \
  result/mypick-export/2026-11-26-hd1910/ground-pick --as mypick
```

`--as mypick` 把板端名称写进 `mypick.mdp` 文件头（2–15 个英文字母、数字、下划线或连字符，避开出厂策略名；不要直接重命名 `.mdp` 文件）。

先打开本机网页仿真工作台（`uv run python web_sim/scripts/serve.py` 并打开 `http://127.0.0.1:4173/`，点一次「卸力」进入 `LIMP`），即可用同一条命令把 `.mdp` 上传到仿真工作台热载试跑；确认无误后再把 `--ip sim` 换成 `--ip 192.168.4.1` 部署到真机：

```{code-block} bash
:class: duck-wrap-code

uv run python sdk/pyduck/examples/03_custom_policy.py --ip sim \
  --mdp result/mypick-export/2026-11-26-hd1910/ground-pick/mypick.mdp
```

## 用 Python 连接本机仿真板

> **推荐优先使用上方的网页实时仿真工作台（`Duck.connect("sim")`）**：无需管理员权限，带 3D 实时画面、5 联示波器、放球测试与手机扫码遥控。

如果你需要在无图形界面的终端 / CI 环境里跑纯无头仿真，仓库仍保留旧版无头仿真板 `sdk.sim_board.server`（监听 `127.0.0.1` 的 88 / 83 端口）：

```{code-block} bash
:class: duck-wrap-code

uv run --locked python -m sdk.sim_board.server
# Linux 非 root 若无法监听 88/83 端口，改用：
# sudo "$(uv run --locked python -c 'import sys; print(sys.executable)')" -m sdk.sim_board.server

# 另开终端连接 127.0.0.1：
uv run --locked python sdk/pyduck/examples/02_drive_and_avoid.py --ip 127.0.0.1
```
