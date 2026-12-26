# pyduck

MiniDuck 的 Python 上位机 SDK，同一套代码既可控制**真机**，也可直连**网页实时仿真台（`web_sim`）**，覆盖运动控制、状态与传感器读取、调参、策略上传运行、舞蹈/配乐文件管理与事件日志。

完整类与方法参考见 [API.md](API.md)。

## 安装

本仓已通过 `uv sync` 自动安装 `pyduck`，在仓库根目录直接用 `uv run python ...` 运行即可。如需在其他环境中独立安装：

```bash
uv add ./sdk/pyduck
```

依赖：`websocket-client>=1.6`、`requests>=2.31`（Python ≥ 3.10）。

## 快速上手

- **连网页仿真台**：先运行 `uv run python web_sim/scripts/serve.py` 并在浏览器打开 `http://127.0.0.1:4173/`，Python 侧传入 `Duck.connect("sim")`（远程仿真台可传完整页面 URL 或设环境变量 `PYDUCK_SIM_URL`）。
- **连真机**：连接机器人热点 `Xbotics-MiniDuck-XXXX`，地址默认 `192.168.4.1`。

```python
import time
import pyduck

with pyduck.Duck.connect("sim") as duck:              # 换真机只需改成 "192.168.4.1"
    print(duck.mode, sorted(duck.capabilities))       # "sim" / "real"
    st = duck.state.get()
    print(st.state_cn, st.battery_v, st.loop_hz)

    with duck.motion.drive() as d:                    # 20 Hz 持续发送，退出时自动匀减速回零
        d.twist(vx=0.2)
        time.sleep(2)
    duck.motion.turn_left(seconds=1)

    duck.motion.sit()
    time.sleep(1)
    duck.motion.stand()

    print(duck.tune.get())
    duck.tune.set(walk_scale=0.6)

    recent = duck.state.history(20)                   # 一次性取最近 20 条事件
    for event in duck.state.events():                 # 持续监听新事件（无限生成器，勿直接 list()）
        print(event["text"])
        break
```

## 常用入口

| 属性 | 主要方法 |
| --- | --- |
| `duck.state` | `get()`、`watch()`、`wait_for()`、`events()`、`history()`、`wait_event()` |
| `duck.motion` | `drive()`、`forward/backward/turn_left/turn_right`、`sit/stand/limp/stop`、`skill()` |
| `duck.servos` | `snapshot()`、`diagnostics()`、`raw_positions()`、标定命令 |
| `duck.tune` | `get()` / `set()` |
| `duck.files` | 列表、上传（策略、舞、配乐、叫声）、删除、恢复出厂、重启 |
| `duck.policy` | 策略列表、上传、热载、运行、停止 |
| `duck.sounds` / `duck.records` / `duck.wifi` | 叫声播放 / 上电记录下载 / 配网 |

> 仿真模式下支持运动、状态、传感器、调参、策略上传与运行、文件与叫声；物理舵机零点标定、板上 Wi-Fi 配网与 Flash 上电记录为真机专属。

## 示例脚本

`examples/` 提供 5 个可直接运行的脚本，通过 `--ip` 切换真机或仿真台：

| 脚本 | 内容 |
| --- | --- |
| `01_state_and_sensors.py` | 读取整机状态、ToF/IMU 采样与舵机诊断 |
| `02_drive_and_avoid.py` | `drive()` 行走 + ToF 闭环避障、坐立 |
| `03_custom_policy.py` | 上传、热载并运行自定义 `.mdp` 策略（`--mdp`） |
| `04_files_and_records.py` | 文件列表与上电记录下载 |
| `05_events_watch.py` | 事件历史查询与实时等待 |

```bash
uv run python sdk/pyduck/examples/01_state_and_sensors.py --ip sim
uv run python sdk/pyduck/examples/02_drive_and_avoid.py --ip 192.168.4.1
uv run python sdk/pyduck/examples/03_custom_policy.py --ip sim --mdp my-policy.mdp
```

## 自定义策略与舞蹈

- **策略导出与上传**：使用 `uv run python -m deploy.export <动作> --checkpoint <权重> --out <输出目录>` 导出 `.mdp`（观测 61 维、动作 14 维），通过 `duck.policy.upload("my-policy.mdp")` 上传并 `load()` / `run()`。自定义名称限 2–15 位 `[A-Za-z0-9_-]`，避开 6 个出厂槽位名（`standup`、`velstand-flat`、`sitstand`、`ground-pick`、`ball-kick`、`roulade`）。
- **舞蹈与配乐**：同名 `<名>.mdm` 与 `<名>.wav` 通过 `duck.files.upload()` 上传；舞蹈重启后生效，配乐上传后即可使用。详见 [API.md](API.md)。

## 使用注意事项

- **运动指令 500 ms 超时归零，坐姿保持锁存**：停止发送速度指令后自动回零；结束坐姿需调用 `motion.stand()`。
- **技能与自定义策略需先站稳**：站立状态稳定至少 1 秒后才会接受一次性动作或自定义策略。
- **仅待机或卸力时写文件**：运动状态下禁止写 Flash，`files.upload()` 会自动检查并拦截；重启状态通过 `boot_seq` 变化确认。
- **事件监听**：`events()` 为无限生成器，一次性获取历史请用 `history(n)`。
