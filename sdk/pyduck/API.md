# pyduck API 参考

MiniDuck 鸭子 Python 上位机 SDK 的完整 API 文档。适用版本：pyduck 0.2.0，固件协议 `VERSION = 1`。
- 快速上手、例程与「语义陷阱」见 [README.md](README.md)；本文是逐类逐方法的参考。
- 所有协议常量、格式串、枚举的唯一来源是固件仓库 `firmware/tools/protocol.py`，SDK 内以 `pyduck.P` 暴露（见 [§16](#16-协议常量-pyduckp)），本文引用的编码值都以它为准。

## 目录

1. [架构总览](#1-架构总览)
2. [安装与协议来源](#2-安装与协议来源)
3. [连接入口 `pyduck.Duck`](#3-连接入口-pyduckduck)
4. [异常](#4-异常)
5. [`duck.state` —— 状态与事件日志](#5-duckstate--状态与事件日志)
6. [`duck.motion` —— 运动](#6-duckmotion--运动)
7. [`duck.servos` —— 舵机](#7-duckservos--舵机)
8. [`duck.tune` —— 调参](#8-ducktune--调参)
9. [`duck.files` —— 板上文件](#9-duckfiles--板上文件)
10. [`duck.records` —— 上电记录](#10-duckrecords--上电记录)
11. [`duck.sounds` —— 叫声](#11-ducksounds--叫声)
12. [`duck.wifi` —— 配网](#12-duckwifi--配网)
13. [`duck.policy` —— 自定义策略](#13-duckpolicy--自定义策略)
14. [`duck.video` —— 视频（预留）](#14-duckvideo--视频预留)
15. [传输层 `pyduck.transport`](#15-传输层-pyducktransport)
16. [协议常量 `pyduck.P`](#16-协议常量-pyduckp)
17. [语义陷阱速查](#17-语义陷阱速查)

---

## 1. 架构总览

```
Duck.connect(host)                      连接入口，自动对时（TIME）
  └─ transport: WsTransport / UdpTransport   二进制包收发，按 (magic, seq) 配对请求与回复
  └─ 懒属性子模块（首次访问才创建）：
       state    状态轮询、事件日志          STAT→SSTA / EGET→ELOG     （WS/UDP）
       motion   DCMD 运动命令、drive() 会话  DCMD / CCMD                 （WS/UDP）
       servos   快照、诊断、标定            SSTA / DGET→DSTA / CCMD→CPOS（WS/UDP）
       tune     调参                        TGET / TCMD                 （WS/UDP）
       policy   自定义策略                  PCMD→PRSP + HTTP 80 口上传 （WS/UDP + HTTP）
       files    板上文件与 OTA 升级          HTTP 80 口（/fs、/ota*）
       records  上电记录                    HTTP 80 口（/records、/record）
       sounds   叫声                        HTTP 80 口（/status、/play）
       wifi     配网                        HTTP 80 口（/wifi）
       video    视频（预留，构造即抛 NotImplementedError）
```

两条通道并存：

- **WS 88 口 / UDP 5005 口**：同一套二进制包格式。默认 WS；UDP 是 `firmware/tools/` 下脚本用的通道，SDK 强制发送间隔 ≥ 20 ms（固件每个主循环只解析一个入向包）。
- **HTTP 80 口**（自动兼容 ≤0.14.0 的 83/84/85 口）：文件、OTA 升级、上电记录、叫声、配网统一走 80 口（若连接旧固件遇到 404 自动回退到 `P.LEGACY_WEB_PORTS` 并缓存），连接时也可用 `web_ports` 覆盖。

## 2. 安装与协议来源

```bash
cd sdk/pyduck
uv add ./sdk/pyduck
```

依赖：`websocket-client>=1.6`、`requests>=2.31`，Python ≥ 3.10。

协议定义解析顺序（`pyduck._proto`）：

1. 环境变量 `PYDUCK_PROTOCOL=/path/to/protocol.py` 显式指定正本；
2. 从包文件向上逐级找 `firmware/tools/protocol.py`（仓库内开发）；
3. 独立分发安装时使用包内置快照 `pyduck._protocol_snapshot`（随固件协议正本同步更新）。

相关入口：`pyduck.P`（协议模块本体）、`pyduck._proto.protocol_path()`（正本路径，快照时为 `None`）、`pyduck._proto.load_protocol(path)`。

## 3. 连接入口 `pyduck.Duck`

### `Duck.connect(host="sim", transport="ws", timeout=3.0, *, ws_port=None, udp_port=None, web_ports=None, room=None, **transport_options)`

类方法。连接真机或网页实时仿真台（`web_sim`），并自动发一条 `TIME` 对时（让事件日志能把开机毫秒换算成钟点）；对时失败会关闭通道并抛异常。

| 参数 | 类型 / 默认 | 说明 |
| --- | --- | --- |
| `host` | `str` = `"sim"` | 真机 IP（如 `"192.168.4.1"`，没有 mDNS）；或 `"sim"`（默认连本机网页仿真台 `http://127.0.0.1:4173`，可用环境变量 `PYDUCK_SIM_URL` 覆盖）；或完整仿真 URL（如 `"http://<host>:4173/?room=lab"` / `"sim://<host>:4173?room=lab"`） |
| `transport` | `"ws"` \| `"udp"` \| `Transport` | 默认 `"ws"`（真机 88 口 / 仿真台 `/ws/pyduck`）；`"udp"` 仅真机 5005 口；也可传入自定义 `Transport` |
| `timeout` | `3.0` | WebSocket 握手与请求的默认超时（秒），各方法的 `timeout` 参数默认继承它 |
| `ws_port` / `udp_port` | `None` | 覆盖真机默认端口（仅测试或端口被占用时用） |
| `web_ports` | `None` | dict，按 `P.WEB_PORTS` 的键（`remote/servo/calib/files/debug/sound`）覆盖真机 HTTP 端口 |
| `room` | `None` | 网页仿真台房间名（仅仿真模式有效，默认 `"default"`） |
| `**transport_options` | — | 透传给传输层：`WsTransport` 的 `reconnect_interval` / `reconnect_limit` / `request_timeout`，`UdpTransport` 的 `min_gap` / `request_timeout` |

返回 `Duck`。支持 `with` 语句，退出时自动 `close()`。连接网页仿真台前会自动探测 `/api/sim/info`，服务未启动或浏览器页面未打开时直接抛出带可执行中文指引的 `DuckConnectionError`。

```python
with pyduck.Duck.connect("sim") as duck:          # 换真机只需改成 "192.168.4.1"
    print(duck.mode, sorted(duck.capabilities))
```

### 模式与能力属性

| 属性 / 常量 | 类型 | 说明 |
| --- | --- | --- |
| `duck.is_sim` | `bool` | 是否连接到网页仿真台 |
| `duck.mode` | `"sim"` \| `"real"` | 运行模式标识 |
| `duck.sim_room` | `str \| None` | 网页仿真台房间名（真机为 `None`） |
| `duck.capabilities` | `frozenset[str]` | 当前连接支持的能力集合（`SIM_CAPABILITIES` 或 `REAL_CAPABILITIES`） |

仿真模式下调用硬件专属接口（`servos.enter_passive/jog/record_zero/apply_exit/quit`、`wifi.*`、`records.*`）会立即抛出带中文说明的 `DuckCommandError`。

### 实例方法

| 方法 | 说明 |
| --- | --- |
| `sync_time()` | 再发一条 TIME（无回复）。`connect()` 已自动发过一次，一般不需要手动调 |
| `next_seq()` | 取下一个 16 位包序号（透传传输层） |
| `close()` | 关闭连接；幂等。之后所有收发抛 `DuckConnectionError` |

### 懒属性

`state` `motion` `servos` `tune` `files` `records` `sounds` `wifi` `policy` `video`——首次访问时才构造，之后复用同一实例。各属性类型即本文 §5–§14 的类。

## 4. 异常

```
DuckError                     基类
├── DuckTimeoutError          等不到回复 / 状态没按期变化
├── DuckConnectionError       连不上、断线且重连次数用尽、连接已关闭
└── DuckCommandError          设备明确拒绝命令，或回复包格式不对
      .reason: str            固件给出的中文原因
      .status_code: int|None  HTTP 类错误的响应码（WS/UDP 类错误为 None）
```

参数不合法（未知调参键、策略名不合规、`seconds` 越限等）抛的是内置 `ValueError`，不在上面这棵树里。

## 5. `duck.state` —— 状态与事件日志

### `State.get(timeout=None) -> Status`

问一次 STAT，返回解析好的 [`Status`](#status-数据类)。超时抛 `DuckTimeoutError`。

### `State.watch(interval=0.5, timeout=None) -> Iterator[Status]`

按 `interval` 秒轮询，逐帧 yield `Status`。`timeout=None` 时无限生成。

### `State.wait_for(pred, timeout=10.0, interval=0.1) -> Status`

轮询到 `pred(status)` 为真，返回那一帧。超时抛 `DuckTimeoutError`（消息里带最后看到的状态名）。

```python
duck.state.wait_for(lambda s: s.state_cn == "站立", timeout=15)
```

### `State.history(limit=64) -> list[dict]`

取最近 `limit` 条事件（seq 升序）。只向旧翻页到凑够为止，不会拖回全部历史。一次性查看用这个。

### `State.events(since=None, interval=0.5, max_backfill=32) -> Iterator[dict]`

增量跟随事件日志，**无限生成器，不要对它 `list()`**。

- 首次回溯至多 `max_backfill` 条现有记录（`None` 不限制，历史长时慎用；`0` 表示只跟新事件），按从旧到新 yield；
- 之后每 `interval` 秒查一次，只 yield 新出现的；
- 环形缓冲被覆盖导致 seq 跳号时，跳过条数放在下一条事件的 `missed_before` 字段；
- 事件日志被擦除（恢复出厂）时自动从头跟随。

事件 dict 结构：

| 键 | 类型 | 说明 |
| --- | --- | --- |
| `seq` | `int` | 事件序号（单调递增，重启不归零，擦除后重新计） |
| `uptime_ms` | `int` | 事件发生时的开机毫秒 |
| `kind` | `int` | 事件种类编码（见 [事件种类表](#事件种类)） |
| `kind_name` | `str` | 英文种类名，如 `"FALL"` |
| `a` `b` `c` `d` | `int` | 种类相关的 4 个参数（含义见固件 `src/events/events.h`） |
| `text` | `str` | 一句中文描述，如 `"倒地：倾斜过大（重力 z -0.87）"` |
| `missed_before` | `int` | 可选，仅跳号时出现：本条之前被覆盖的事件数 |

### `State.wait_event(kind, timeout=30.0, interval=0.2) -> dict`

等到一条**调用之后**新出现的指定种类事件。`kind` 可为编号（`5`）或英文名（`"FALL"`，未知名抛 `ValueError`）。超时抛 `DuckTimeoutError`。

### `Status` 数据类

SSTA 一帧的解析结果（frozen dataclass）。旧固件（224B 帧）没有 ToF 与头部 IMU 字段，对应属性为 `None`。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `uptime_ms` | `int` | 开机毫秒 |
| `firmware` | `int` | 固件版本编码（主×1000+次×10+修订） |
| `state` | `int` | 状态编码（见 [机器人状态表](#机器人状态)） |
| `policy` | `int` | 当前策略槽位 |
| `servo_kind` | `int` | 舵机种类（0 未配置 / 1 hd1910 / 2 xl330） |
| `servo_count` | `int` | 在线舵机数 |
| `flags` | `int` | 状态标志位（见 `flag_names`） |
| `wifi_stations` | `int` | 热点已连接台数 |
| `battery_mv` | `int` | 电池电压（mV，0 = 无电池检测） |
| `loop_hz10` | `int` | 闭环频率 ×10 |
| `gravity` | `tuple[float,float,float]` | 躯干系单位重力向量（直立 ≈ (0,0,−1)） |
| `gyro` | `tuple[float,float,float]` | 躯干角速度 rad/s |
| `joint` | `tuple[float,...]` | 关节位置 rad，**下标即舵机 ID**（0 号不用，有效 1..15） |
| `target` | `tuple[float,...]` | 关节目标 rad，下标同上 |
| `command` | `tuple[float,float,float]` | 当前生效的运动命令 twist (vx, vy, wz) |
| `hardware_id` | `str` | 硬件版本号，如 `"2026-10-24-xl330"` |
| `policy_source` | `tuple[int,...]` | 前 3 个必备核心策略的来源（0 无 / 1 上传 / 2 出厂）；全部槽位见 `files.list()` |
| `sounds_loaded` | `int` | 已载入叫声段数 |
| `record_file_bytes` | `int` | 本次上电记录已写字节数 |
| `record_motion_s` | `int` | 上电记录里运动帧时长（秒） |
| `boot_seq` | `int` | 启动序号，每重启一次变一次（`files.reboot()` 靠它确认真重启） |
| `tof_mm` | `int \| None` | ToF 测距 mm；-1 = 无目标/离线；旧固件为 `None` |
| `tof_valid` | `bool \| None` | ToF 读数是否有效；旧固件为 `None` |
| `head_gravity` | `tuple[float,float,float] \| None` | 头部 IMU 重力，芯片系**未归一化**，模长 ≈1000 mg |
| `head_gyro` | `tuple[float,float,float] \| None` | 头部角速度 rad/s（芯片系） |
| `received_at` | `float` | 本机收到该帧的 `time.time()`（不参与相等比较） |

派生属性：

| 属性 | 说明 |
| --- | --- |
| `state_name` / `state_cn` | 英文 / 中文状态名，如 `"STANDING"` / `"站立"` |
| `firmware_text` | 点分版本文本，如 `"1.2.3"` |
| `loop_hz` | 闭环频率 Hz（`loop_hz10 / 10`） |
| `battery_v` | 电池电压 V；无电池检测时 `None` |
| `flag_names` | 已置位标志的名字集合（`policies_ok/body_imu/head_imu/voice/writable/battery/direction_ok/all_servos`） |
| `writable` | 固件自报的「现在能写 flash」位 |
| `joint_by_id` / `target_by_id` | `{舵机ID: rad}` 字典（1..15），比裸下标好用 |
| `tof_distance_mm` | `tof_valid` 为真时的 `tof_mm`，否则 `None` |

## 6. `duck.motion` —— 运动

运动命令是 64B 的 DCMD 包：13 维命令 = twist(3) + head(4) + body(6)，flags bit0 = 坐姿、bit1 = 张嘴。
固件 **500 ms 没新包就自动归零**（安全站立），且 DCMD **没有 ACK**——发出去不代表执行了，要看结果查 SSTA。

### 便捷方法

| 方法 | 说明 |
| --- | --- |
| `forward(seconds=2.0, v=None)` | 前进，`vx` 默认 0.2 m/s |
| `backward(seconds=2.0, v=None)` | 后退，`vx` 默认 −0.2 m/s |
| `turn_left(seconds=2.0, v=None)` | 左转，`wz` 默认 0.5 rad/s |
| `turn_right(seconds=2.0, v=None)` | 右转，`wz` 默认 −0.5 rad/s |
| `stop()` | 单发一帧全零命令 |
| `sit()` | 请求坐下。**坐姿是锁存的**：停发命令不会自己站起来 |
| `stand() -> Status` | 起身 / 解除坐姿锁存。待机或卸力时发 CCMD 9 走 `calibrationStandFromLimp`；已在闭环（坐着/站着）时发一帧不带 sit 位的零命令清锁存 |
| `limp() -> Status` | 全身卸力（**先扶住机器人**） |
| `skill(name) -> Status` | 一次性 core 动作：`"ground-pick"` / `"ball-kick"` / `"roulade"`（`SKILLS` 常量）。请求保持 300 ms 再归零；动作异步执行，进度看 SSTA 的 `state` |

以上方法内部都按 20 Hz 连发一段时间保证固件收到；`stand`/`limp`/`skill` 返回发完后的最新 `Status`。

### `Motion.drive() -> DriveSession`

```python
with duck.motion.drive() as d:      # 进入即启动 20 Hz 发送线程
    d.twist(vx=0.2)                 # 改目标：0.5 s 内从当前值线性过渡
    d.head(head_yaw=0.3)
    time.sleep(2)
# 退出：0.5 s 线性减速回零 → 停线程 → 再补 3 帧全零
```

`DriveSession` 方法（都返回 `self`，可链式）：

| 方法 | 说明 |
| --- | --- |
| `twist(vx=0.0, vy=0.0, wz=0.0)` | 线速度 m/s、角速度 rad/s。固件按上限截断：前进 0.35、后退 0.25、横移 0.3、转向 1.0 |
| `head(neck_pitch=0.0, head_pitch=0.0, head_yaw=0.0, head_roll=0.0)` | 颈/头姿态 rad |
| `body(x=0.0, y=0.0, z=0.0, roll=0.0, pitch=0.0, yaw=0.0)` | 机身平移 m 与姿态 rad |
| `mouth(open_)` | 张嘴请求（锁存到下一帧不带这一位） |

模块常量：`SEND_HZ = 20.0`、`RAMP_SECONDS = 0.5`、`FLAG_SIT = 0x01`、`FLAG_MOUTH = 0x02`、`SKILLS = {"ground-pick": 3, "ball-kick": 4, "roulade": 5}`。

注意：

- 一次性动作与自定义策略都要求**站稳 ≥ 1 s 且 standup 已激活**，否则被固件忽略或拒绝；动作期间观测锁零，结束/停止/摔倒/新运动指令都会回到 standup。
- `drive()` 退出后不要立刻发新的高速命令，给固件一个明确的「站着」。

## 7. `duck.servos` —— 舵机

| 方法 | 说明 |
| --- | --- |
| `snapshot() -> dict[int, ServoSnapshot]` | 当前关节位置与目标（rad），键是舵机 ID 1..15（来自 SSTA） |
| `diagnostics(timeout=None) -> Diagnostics` | DGET→DSTA：掉扭矩病因快照（电压/电流/峰值/温度/故障位/64 点电压历史） |
| `raw_positions(timeout=None) -> dict[int, int \| None]` | CCMD 查询：实时位置**原始刻度**；未应答（-1）或总线被闭环占用（-2）的关节值为 `None` |
| `enter_passive() -> CalibrationState` | 进入被动标定：全关节卸扭矩，等人手摆 |
| `jog(joint_id, milli_rad) -> CalibrationState` | 被动标定中把单个关节转一点再转回（核对方向）；`milli_rad` 带符号 |
| `record_zero(joint_id) -> CalibrationState` | 把该关节当前 raw 记为零点（仅 RAM，需 `apply_exit()` 落盘） |
| `apply_exit() -> CalibrationState` | 整表写 NVS 并退出标定（之后机器人保持卸力） |
| `quit() -> CalibrationState` | 放弃本次 RAM 改动并退出标定 |
| `limp()` / `stand()` | 转发到 `duck.motion` 同名方法 |

`jog` / `record_zero` 的 `joint_id` 必须在 1..15，否则 `ValueError`。

### 数据类

`ServoSnapshot`：`id`、`name`（中文关节名）、`position`（rad）、`target`（rad）。

`Diagnostics`：

| 字段 | 说明 |
| --- | --- |
| `uptime_ms` / `servo_count` / `fault_total` | 开机毫秒 / 在线数 / 故障总数 |
| `voltage_min_v` / `voltage_max_v` | 总线电压范围 V |
| `servos` | `dict[int, ServoDiagnostics]`，键是舵机 ID |
| `voltage_history` | `list[float]`，最近若干秒的总线电压（V） |

`ServoDiagnostics`：`id`、`name`、`voltage_v`（无读数为 `None`）、`current_ma`、`peak_ma`、`temperature_c`（无读数为 `None`）、`fault`（故障位）、`fault_tags`（`"VOLT|TQLOST"` 式标记）、`fault_cn`（中文）、`fault_count`。

`CalibrationState`：`state`、`last_id`、`mask`（已标定位图）、`present`（16 关节 raw，负值 = 未应答/被占用）、`zero_raw`、`fault`；属性 `state_name`（如 `"PASSIVE(被动标定)"`）、`calibrated_count`。

## 8. `duck.tune` —— 调参

### `Tune.get(timeout=None) -> dict[str, float]`

TGET 查询，返回全部调参键值。

### `Tune.set(**kwargs) -> None`

TCMD 下发。**没有回复（无 ACK）**，改动立即生效，固件约 2 s 后自动存 NVM。
键名必须在 `TUNE_KEYS` 里（否则 `ValueError`），一次最多 12 项。

调参键（与固件 `WifiTuneKey` 顺序一致）：

| 键 | 含义 |
| --- | --- |
| `walk_scale` / `stand_scale` / `sitstand_scale` | 行走 / 站立 / 坐起策略的动作缩放 |
| `stand_threshold` | 站立判定阈值 |
| `head_lowpass` / `legs_lowpass` | 头 / 腿低通 |
| `fall_gz_max` | 摔倒判定的重力 z 阈值 |
| `walk_p_gain` / `stand_p_gain` | 行走 / 站立位置增益 |

```python
duck.tune.set(walk_scale=0.6, head_lowpass=0.4)
```

## 9. `duck.files` —— 板上文件与 OTA 升级（HTTP 80 口，自动兼容 ≤0.14.0 的 83 口）

写 flash（上传/删除/恢复出厂/OTA 升级/重启）只在 `robotFilesWritable` 时允许：待机、卸力（或标定/舵机编号没在动）。
站立、走路、坐着、起身中写 flash 会让关节顿一下，固件一律拒绝。所有写方法被拒时抛 `DuckCommandError`
（中文原因在 `.reason`）。

| 方法 | 说明 |
| --- | --- |
| `list(timeout=10.0) -> dict` | GET /fs：文件列表、用量、可写状态与原因、策略槽、已载入的舞、叫声统计 |
| `upload(name, data_or_path, precheck=True) -> dict` | 上传文件，板子按文件名分目录（见下表）。`data_or_path` 为 bytes 或本地路径；`precheck=True` 先查一次 SSTA 预判可写，不可写直接本地拒绝，不把请求打到板上 |
| `delete(path) -> dict` | 删除一个上传的文件或旧上电记录（出厂文件删不掉） |
| `restore_factory() -> dict` | 删掉全部上传的策略、舞、配乐与叫声并重启（恢复出厂） |
| `ota_status(timeout=10.0) -> dict` | GET /ota（仅真机）：当前固件版本、运行槽、目标槽、待确认 / 回退状态与可写标志 |
| `upload_firmware(data_or_path, *, name=None, precheck=True, timeout=300.0) -> dict` | POST /ota/upload（仅真机）：上传 `firmware.bin` 写入另一 app 槽并重启，启动失败自动回退旧槽 |
| `upload_assets_image(data_or_path, *, name=None, precheck=True, timeout=600.0) -> dict` | POST /ota/assets（仅真机）：整包替换 LittleFS 文件区（`assets.bin`，自动附带 `X-Hash` SHA-256），完成后重启 |
| `reboot(confirm=True, timeout=30.0) -> Status \| dict` | POST /reboot。`confirm=True` 时轮询 SSTA 的 `boot_seq` 变大才算真的重启（回复 200 只表示「收到了」，固件回复后还会再查一次能不能重启）；超时抛 `DuckTimeoutError` |

模块级辅助：`pyduck.files_writable(status) -> bool`——按 SSTA 预判文件区能不能写（`writable` 位，或状态为 IDLE/LIMP/CALIBRATING/SERVO_SETUP）。

上传的文件放在哪，由文件名决定：

| 文件名 | 板上目录 | 是什么 | 什么时候生效 |
| --- | --- | --- | --- |
| `<模型>.mdp` | `/policy` | 策略 | `duck.policy.load()` 热载，或重启 |
| `<舞名>.mdm` | `/motion` | 舞：动作名就是文件名，改文件名就是给舞改名 | 重启 |
| `<舞名>.wav` | `/music` | 配乐：播同名的舞时，和起跳同一拍出声 | 马上，不用重启 |
| `<叫法>_<0–9>.wav` | `/audio` | 叫声：同名的替换出厂那段，叫法见 [§11](#11-ducksounds--叫声) | 重启 |

舞名 2–15 个字母、数字、`_`、`-`，不能像叫声名（`greet`、`greet_3` 这类）。配乐是 16 kHz 单声道 4 位 IMA ADPCM 的 WAV，
一首至多 512 KB（约 64 秒）；SDK 不转格式，格式不对板子拒收，原因在异常的 `.reason` 里。舞和配乐一般由编舞台「导出到小鸭子」
一次存好；手上只有歌时，用 `uv run firmware/tools/assets.py music 歌.mp3 --for my_dance.mdm` 转。

```python
duck.motion.limp()                                   # 卸力以后才能写文件
duck.files.upload("my_dance.mdm", "my_dance.mdm")    # → /motion/my_dance.mdm
duck.files.upload("my_dance.wav", "my_dance.wav")    # → /music/my_dance.wav，和舞同名就是它的配乐
duck.files.reboot()                                  # 重启后载入新的舞
```

播舞在遥控页点，或用 `uv run firmware/tools/send_command.py --motion-play my_dance`。
在电脑上仿真时，网页仿真台收 `.mdp` 与 `.wav`，目录规则相同，但不收 `.mdm`；本机仿真板 `sdk/sim_board` 只收 `.mdp`。

## 10. `duck.records` —— 上电记录（HTTP 80 口，自动兼容 ≤0.14.0 的 84 口）

| 方法 | 说明 |
| --- | --- |
| `sessions(timeout=10.0) -> dict` | GET /records：本次与历史开机记录列表 |
| `download(session="current", save_path=None, timeout=60.0) -> int` | 流式下载一份记录到本地文件，返回字节数。`session="current"` 是本次开机，数字是之前某次开机的序号；`save_path` 必填（否则 `ValueError`）；板上没有这份记录时抛 `DuckCommandError`（不留空文件） |

下载后的 `.mdr` 用 `uv run firmware/tools/boot_record.py <文件>` 解码（50 Hz 运动帧 + 健康帧 + 文本日志）。

## 11. `duck.sounds` —— 叫声（HTTP 80 口，自动兼容 ≤0.14.0 的 85 口）

| 方法 | 说明 |
| --- | --- |
| `status(timeout=10.0) -> dict` | GET /status：音频是否就绪、已载入几段、可用标签 |
| `play(tag, timeout=10.0) -> dict` | POST /play：播放一个叫声标签 |

标签：`alarm` / `greet` / `inquire` / `peck` / `chirp` / `coo` / `wheee`（以 `status()` 返回的可用标签为准）。

## 12. `duck.wifi` —— 配网（HTTP 80 口，自动兼容 ≤0.14.0 的 83 口）

| 方法 | 说明 |
| --- | --- |
| `status(timeout=10.0) -> dict` | GET /wifi：热点名、已保存的 SSID、连接状态、IP、RSSI、可写状态 |
| `configure(ssid, password, timeout=15.0) -> dict` | POST /wifi：保存手机热点凭据并开始连接（口令只写不读）。写 NVS 与调参同一档：机器人没卸力时固件 400 拒绝 |

约束：SSID ≤ 32 字节；口令 8..63 个可打印 ASCII 字符，或空串（开放网络）。

## 13. `duck.policy` —— 自定义策略

训练/导出约定与训练侧一致：**观测 61 维、动作 14 维**；`.mdp` 由 `uv run firmware/tools/assets.py policy ../policies/<硬件版本>/<动作目录>/` 生成；策略名 2..15 个字符 `[A-Za-z0-9_-]`，且 6 个核心槽位名（`standup`/`velstand-flat`/`sitstand`/`ground-pick`/`ball-kick`/`roulade`）不要占用。

| 方法 | 说明 |
| --- | --- |
| `list() -> list[PolicyInfo]` | PCMD LIST：注册表全部条目（最多 12 个 = 6 核心 + 6 自定义） |
| `upload(path) -> dict` | 上传 `.mdp`。先在本地核对 128B 文件头（MDPL 魔数、格式版本、硬件版本、模型名与文件名主干一致、名字合规、维度 61/14、数据区长度），不合格不发板；通过后 POST 到 83 口 |
| `load(name) -> PolicyReply` | PCMD LOAD：把 `/policy/<name>.mdp` 运行时热载进注册表，不重启 |
| `run(name_or_idx, seconds=None, scale=1.0) -> Status` | PCMD RUN：运行已注册策略并**阻塞到离开 SKILL 状态**（或超时 `seconds+5` s）。`seconds` 必填 1..60；`scale` 0.05..1.5。固件接受后一直没进 SKILL 时 2 s 提前返回。中途可被 `stop()` 或任意运动命令打断 |
| `stop() -> PolicyReply` | PCMD STOP：停止当前运行的策略 |

`run` 的固件拒绝（未站稳/没找到/参数越限等）抛 `DuckCommandError`；参数不合法抛 `ValueError`。

### `PolicyInfo`

`idx`、`status`（0 空 / 1 就绪 / 2 运行中）、`obs_dim`、`act_dim`、`source`（0 none / 1 uploaded / 2 factory）、`name`、`running`；属性 `status_name`、`source_name`。

### `PolicyReply`

`result`（0 成功，其余见下表）、`running_idx`、`running_remain_ms`、`entries`；属性 `result_text`。

| result | 含义 |
| --- | --- |
| 0 | 完成 |
| 1 | 未找到策略 |
| 2 | 机器人未站稳 |
| 3 | 名字非法 |
| 4 | 注册表已满 |
| 5 | 载入失败（文件校验不过） |
| 6 | 参数越限 |

模块常量：`POLICY_MAGIC = b"MDPL"`、`POLICY_BLOB_VERSION = 1`、`POLICY_HEADER_BYTES = 128`、`POLICY_OBS_DIM = 61`、`POLICY_ACT_DIM = 14`、`POLICY_NAME_RE`、`POLICY_SOURCES`。

## 14. `duck.video` —— 视频（预留）

OV2640 摄像头通路尚未接入。`VideoStream` 构造即抛 `NotImplementedError`；规划的接口是
`open(resolution="qvga"|"vga", fps=1..25)` / `read_frame() -> bytes`（一帧 MJPEG）/ `close()`。
当前版本尚未接入摄像头视频流。

## 15. 传输层 `pyduck.transport`

一般不需要直接用——`Duck.connect()` 会建好。需要自己控制连接参数或注入假传输层（测试）时用。

### `Transport`（基类）

| 成员 | 说明 |
| --- | --- |
| `send(pkt)` | 只发不等（TIME、DCMD、TCMD 这类没有回复的包） |
| `request(reply_magic, pkt, timeout=None) -> bytes` | 发出 `pkt` 并等 `magic + seq` 都对上的回复；超时抛 `DuckTimeoutError`，断连抛 `DuckConnectionError` |
| `next_seq() -> int` | 下一个 16 位包序号 |
| `close()` / `closed` | 关闭 / 是否已关闭 |

所有请求/回复包头都是 `<4sHH`（magic、version、seq），分发按 `(magic, seq)` 配对。后台泵线程同时保证 WebSocket 控制帧（ping/pong）被处理。

### `WsTransport(host, port=None, *, timeout=3.0, reconnect_interval=2.0, reconnect_limit=5, request_timeout=2.0)`

WebSocket 88 口。断线后按 `reconnect_interval` 秒间隔自动重连，至多 `reconnect_limit` 次；用尽后挂起的请求收到 `DuckConnectionError`，之后的 `send` 直接抛同一个错误。

### `UdpTransport(host, port=None, *, timeout=3.0, request_timeout=2.0, min_gap=0.020)`

UDP 5005 口。`send` 强制与上一包间隔 ≥ `min_gap` 秒（固件每圈只解析一个入向包，连发会互相覆盖）。

### `make_transport(kind, host, *, timeout=3.0, port=None, **kwargs)`

按名字建传输：`"ws"` / `"udp"`，其余抛 `ValueError`。

## 16. 协议常量 `pyduck.P`

`pyduck.P` 就是加载进来的 `tools/protocol.py` 模块，SDK 全部组包/解包都取自它。常用内容：

### 端口与路径

| 常量 | 值 | 说明 |
| --- | --- | --- |
| `DEFAULT_IP` | `"192.168.4.1"` | SoftAP 地址（热点名 `Xbotics-MiniDuck-XXXX`，开机串口打出全名） |
| `UDP_PORT` / `WS_PORT` | 5005 / 88 | 两条命令通道 |
| `WEB_PORTS` | `{remote:80, servo:81, calib:82, files:83, debug:84, sound:85}` | 网页端口（一个功能一个端口） |
| `FS_LIST_PATH` 等 | `/fs`、`/fs/upload`、`/fs/delete`、`/fs/restore`、`/reboot`、`/record`、`/wifi` | HTTP 接口路径（见 §9–§12） |

### 机器人状态

`ROBOT_STATES` / `ROBOT_STATES_CN`：

| 编码 | 英文 | 中文 |
| --- | --- | --- |
| 0 | IDLE | 待机 |
| 1 | STANDING_UP | 起身中 |
| 2 | STANDING | 站立 |
| 3 | WALKING | 行走 |
| 4 | SITTING | 坐姿 |
| 5 | FALLEN | 倒地 |
| 6 | GETTING_UP | 起身中 |
| 7 | LIMP | 已卸力 |
| 8 | CALIBRATING | 标定中 |
| 9 | CHECKING | 零位检查中 |
| 10 | SERVO_SETUP | 舵机编号中 |
| 11 | SKILL | 做动作 |

### 事件种类

`EVENT_KINDS`：1 BOOT、2 CLOCK、3 CONTROL_START、4 CONTROL_HALT、5 FALL、6 GETUP_START、7 GETUP_DONE、8 GETUP_BLOCKED、9 SERVO_FAULT、10 SERVO_WAITING、11 SERVO_CLEARED、12 GETUP_REST、13 STANDUP、14 POLICY_RUN、15 POLICY_STOP。
配套枚举：`FALL_REASONS`（倒地原因）、`RESET_REASONS`（复位原因）、`POLICY_STOP_REASONS`（策略结束原因）。

### 舵机与故障

- `JOINT_NAMES`：舵机 ID 1..15 → 中文关节名（1 右踝 … 14 头横滚、15 嘴）。
- `JOINT_FAULTS` / `FAULT_CN`：故障位 0x01 VOLT（电压越限）、0x02 HEAT（过热）、0x04 OLOAD（过载）、0x08 POWER（过流/供电不足）、0x10 ENC（编码器）、0x40 NOREPLY（无响应）、0x80 TQLOST（扭矩关闭）。
- `SERVO_KINDS`：`{"hd1910": 1, "xl330": 2}`。
- `CALIB_STATE_NAMES`：0 IDLE、1 PASSIVE、2 CHECK、3 LIMP、4 SETUP。

### 工具函数

| 函数 | 说明 |
| --- | --- |
| `parse_ssta(data) -> dict` | SSTA 帧 → 字段 dict（`Status.from_frame` 用的就是它） |
| `fault_tags(bits)` / `fault_cn(bits)` | 故障位 → `"VOLT|TQLOST"` / `"电压越限、扭矩关闭"` |
| `firmware_text(code)` | 版本编码 → `"1.2.3"` |
| `event_text(kind, a, b, c, d)` | 一条事件 → 一句中文 |
| `format_events(records, uptime_now_ms, now_unix)` | 一批事件 → 按开机分段、按时间排好的中文行（钟点靠 TIME 对时换算） |

## 17. 语义陷阱速查

这些是固件真实行为，写上层逻辑前务必知道（详细解释见 [README.md](README.md#语义陷阱)）：

- **DCMD 没有 ACK**：后到覆盖先到 + 500 ms 没新包归零；执行结果看 SSTA。
- **twist 500 ms 新鲜度，坐姿是锁存的**：站起来要发一帧不带 sit 位的命令（`motion.stand()` 会做）。
- **一次性动作/策略要求站稳 ≥1 s**：否则被拒绝（策略）或直接忽略（skill）。
- **`drive()` 退出是 0.5 s 匀减速**，不要退出后立刻发高速命令。
- **写文件要 `robotFilesWritable`**：`files.upload()` 先查 SSTA 预检，不要绕过。
- **重启要靠 `bootSeq` 确认**：`files.reboot()` 已内置轮询。
- **事件日志从新往旧翻页**：`EGET` 的 `beforeSeq` 只能往前翻；连上自动发 TIME 对时。
- **没有 mDNS**：AP 模式固定 `192.168.4.1`，配网后用路由器分的地址，SDK 不做服务发现。
- **`events()` 是无限生成器**：取固定条数用 `history(n)`，对它 `list()` 会永远卡住。
- **UDP 强制 ≥20 ms 发送间隔**；WS 不需要，但也不要无间隔灌包。
