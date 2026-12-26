# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""MiniDuck WiFi 命令发送工具（AP 模式：先连机器人的热点 Xbotics-MiniDuck-XXXX，默认 192.168.4.1:5005/UDP）

一次性动作（站着才接受，做完自己回站立）：
    uv run tools/send_command.py --skill ground-pick   # ground-pick 捡东西 / ball-kick 踢球 / roulade 翻滚

运动命令（默认模式）：按指定频率持续发送，Ctrl+C 退出时自动补发一帧全零命令（回站立）：
    uv run tools/send_command.py --vx 0.2              # 前进 0.2 m/s
    uv run tools/send_command.py --wz 0.5 --dur 3      # 原地左转 3 秒后停

卸力 / 启动（和遥控页 80 口的那个按钮是同一条命令）：
    uv run tools/send_command.py --limp     # 全身卸力：先扶住机器人
    uv run tools/send_command.py --stand    # 启动：锁定保持时直接开闭环；卸力时先缓动起身（3 秒）再交给闭环

调参（改动立即生效，固件防抖 2s 后自动写入 NVM，掉电不丢）：
    uv run tools/send_command.py --get                        # 查询全部参数
    uv run tools/send_command.py --set walk_scale=0.6         # 改走步力度
    uv run tools/send_command.py --set walk_scale=0.7 stand_scale=0.8 stand_p_gain=6

舵机种类（飞特 HD-1910 / Dynamixel XL330；存在板子 NVS 里，重启后生效）：
    uv run tools/send_command.py --servo query     # 看配置的、在用的、扫到几颗
    uv run tools/send_command.py --servo hd1910    # 改成飞特，然后给板子重新上电
  没配置过的板子开机自动探测（先飞特后 Dynamixel）并记下来；配置与总线上实际的
  不一致时固件不会自己换，串口打 ERROR 说明，用这条命令改。

舵机掉扭矩诊断（RAM 快照查询，不落串口；故障后再查，看 fault/peak/电压历史）：
    uv run tools/send_command.py --diag
  fault 标记（JointFault，两种舵机统一）：VOLT=输入电压越限(电池) HEAT=过热
               OLOAD=过载(机械堵转) POWER=电流冲击/供电不足 ENC=编码器
               NOREPLY=不应答(线松/掉电重启中) TQLOST=扭矩被静默卸掉(深度欠压/掉电复位)

事件日志（断电不丢：摔倒、起身、舵机保护与恢复、开机原因；按开机分段、按时间排好）：
    uv run tools/send_command.py --events          # 最近 200 条
    uv run tools/send_command.py --events 1000
  连上时顺带给板子对时，之后记的事件能换算成钟点。调试页（84 口）的事件日志看的是同一份。

零位检查（把所有关节驱到各自**标定零点**并读回，读回表在串口 CAL 标签下）：
    uv run tools/send_command.py --check-center            # 进入自检并保持（Ctrl+C 退出）
    uv run tools/send_command.py --check-center --dur 30   # 保持 30 秒后自动退出
  结束后机器人保持卸力，启动用 --stand（或遥控页的「启动」）。零点标定本身请用：
    uv run tools/calibrate_joints.py        # 卸扭矩 → 手动摆零位 → 回车逐个记录 → APPLY
    uv run tools/calibrate_joints.py --dump # 只看当前零点表与实时位置

参数键（与固件 WifiTuneKey 一致）：
    walk_scale(0.05~1.5)   行走动作缩放
    stand_scale(0.05~1.5)  站立动作缩放
    sitstand_scale(0.05~1.5) 起身动作缩放
    stand_threshold(0~0.5) stand/walk 切换阈值 |twist|
    head_lowpass(0.05~0.95) 头颈 target 低通 α
    legs_lowpass(0.05~0.95) 腿 target 低通 α
    fall_gz_max(-1~-0.2)   倾倒检测重力阈值
    walk_p_gain            行走位置环 P（HD-1910: 1~32，训练值 5；XL330: 50~300，训练值 200）
    stand_p_gain           站立/起身位置环 P（范围同上；超出在用舵机范围的固件拒收并打 WARN）
"""

import argparse
import socket
import struct
import time

from protocol import (
    CALIB_CMD,
    CALIB_POS,
    CALIB_STATE_NAMES,
    CCMD_FMT,
    CLOCK_SET,
    CMD_ENTER_CHECK,
    CMD_EXIT_DISCARD,
    CMD_LIMP,
    CMD_STAND,
    CPOS_FMT,
    DEFAULT_IP,
    DIAG_FMT,
    DIAG_GET,
    DIAG_REQ_FMT,
    DIAG_STA,
    EGET_FMT,
    ELOG_FMT,
    ELOG_HEAD_FMT,
    EVENT_FMT,
    EVENT_GET,
    EVENT_LOG,
    MAX_VX_BACK,
    MAX_VX_FWD,
    MCMD_CMDS,
    MCMD_FLAGS,
    MCMD_FMT,
    MCMD_MAGIC,
    MOTION,
    MOTION_FMT,
    MOTION_MAX_TOTAL,
    MRSP_FMT,
    MRSP_MAGIC,
    PCMD_RESULTS,
    ROBOT_STATES,
    ROBOT_STATES_CN,
    SCFG_FMT,
    SERVO_CFG,
    SERVO_KINDS,
    SSTA_FMT,
    STAT_REQ_FMT,
    STATUS_GET,
    STATUS_REPLY,
    TIME_FMT,
    TUNE_FMT,
    TUNE_GET,
    TUNE_KEYS,
    TUNE_OPS,
    TUNE_SET,
    UDP_PORT,
    VERSION,
    fault_tags,
    format_events,
)


# 一次性动作的模型号（固件 include/system_config.h 的 POLICY_IDX_*）
SKILLS = {"ground-pick": 3, "ball-kick": 4, "roulade": 5}


def build(seq: int, args, skill: int = 0) -> bytes:
    return struct.pack(
        MOTION_FMT, MOTION, VERSION, seq & 0xFFFF, skill, 0, 0,
        args.vx, args.vy, args.wz,
        args.neck, args.head_pitch, args.head_yaw, args.head_roll,
        args.body_x, args.body_y, args.body_z,
        args.body_roll, args.body_pitch, args.body_yaw,
    )


def calib_cmd(sock: socket.socket, addr, cmd: int, joint: int = 0, timeout: float = 1.0):
    """发一条 CCMD 命令并解析 CPOS 回复；失败返回 None。"""
    sock.sendto(struct.pack(CCMD_FMT, CALIB_CMD, VERSION, 0, cmd, joint, 0), addr)
    sock.settimeout(timeout)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        try:
            data, _ = sock.recvfrom(512)
        except TimeoutError:
            return None
        if len(data) == struct.calcsize(CPOS_FMT) and data[:4] == CALIB_POS:
            f = struct.unpack(CPOS_FMT, data)
            return {"state": f[3], "lastId": f[4], "mask": f[5],
                    "present": list(f[6:22]), "zeroRaw": list(f[22:38]),
                    "fault": list(f[38:54])}
    return None


def check_center(sock: socket.socket, addr, dur: float) -> None:
    """进入零位检查（固件把关节驱到各自标定零点并读回，读回表在串口 CAL 标签下）"""
    r = calib_cmd(sock, addr, CMD_ENTER_CHECK, timeout=1.5)
    if r is None or r["state"] != 2:
        print("进入零位检查失败：无回复（固件是否为最新版？）或舵机不在线")
        return
    print("已进入零位检查：关节正驱向各自标定零点并读回。读回表在串口 CAL 标签下。")
    print(f"已标定关节 {bin(r['mask']).count('1')}/15"
          f"（未标定的按默认零点 {2048} 处理）")
    print("按 Ctrl+C 结束自检（结束后保持卸力）...")
    t0 = time.monotonic()
    try:
        while dur <= 0 or time.monotonic() - t0 < dur:
            time.sleep(0.2)
    except KeyboardInterrupt:
        pass
    r = calib_cmd(sock, addr, CMD_EXIT_DISCARD, timeout=2.0)
    print("零位检查结束：机器人保持卸力，启动用 --stand 或遥控页的「启动」"
          if r is not None else "结束命令无回复：串口看 CAL 标签的日志确认")


def robot_state(sock: socket.socket, addr) -> int | None:
    """问一次机器人状态（STAT → SSTA 里的 RobotState）；没回复返回 None。"""
    sock.sendto(struct.pack(STAT_REQ_FMT, STATUS_GET, VERSION, 0), addr)
    sock.settimeout(1.0)
    try:
        data, _ = sock.recvfrom(512)
    except TimeoutError:
        return None
    if data[:4] != STATUS_REPLY or len(data) != struct.calcsize(SSTA_FMT):
        return None
    return struct.unpack(SSTA_FMT, data)[5]


def limp_or_stand(sock: socket.socket, addr, stand: bool) -> None:
    """卸力 / 启动（CCMD 通道，与遥控页的按钮同一条命令）"""
    st = robot_state(sock, addr)
    name = ROBOT_STATES.get(st)
    # 固件这时会忽略「启动」：已经在站、走、坐、起身，或者倒地后它自己会起身
    if stand and name in ("STANDING_UP", "STANDING", "WALKING", "SITTING", "GETTING_UP"):
        print(f"无需启动：机器人现在是「{ROBOT_STATES_CN.get(st, st)}」")
        return
    if stand and name == "FALLEN":
        print("无需启动：倒地后它自己会起身（连续起身失败会先冷却 20 秒）；要它别动用 --limp")
        return
    if not stand and name == "LIMP":
        print("已经卸力了")
        return
    r = calib_cmd(sock, addr, CMD_STAND if stand else CMD_LIMP, timeout=1.5)
    if r is None:
        print("无回复（连着机器人的热点吗？）")
        return
    state = CALIB_STATE_NAMES.get(r["state"], r["state"])
    if stand:
        if r["state"] == 0:
            print("已发送「启动」：开闭环（卸力时需先缓动起身约 3 秒到站立姿态）")
        elif r["state"] == 5:
            print("未能开启闭环：机器人仍在锁定保持（串口 CTL 日志有原因，检查模型、身体 IMU 与方向表）")
        else:
            print(f"未能启动：机器人在 {state}，先在标定页 / 舵机编号页结束它（串口 CAL 标签有原因）")
    else:
        print("已卸力，启动用 --stand 或遥控页的「启动」" if r["state"] in (3, 4) else
              f"卸力后的状态是 {state}（串口 CAL 标签有原因）")


def build_tune(seq: int, pairs, op: int = TUNE_OPS["SET"]) -> bytes:
    keys = [0] * 12
    vals = [0.0] * 12
    for i, (k, v) in enumerate(pairs[:12]):
        keys[i] = k
        vals[i] = v
    return struct.pack(TUNE_FMT, TUNE_SET, VERSION, seq & 0xFFFF, len(pairs),
                       bytes((op, 0, 0)), *keys, *vals)


def tune_get(sock: socket.socket, addr, reset: bool = False) -> None:
    """查询全部调参并打印；reset=True 先让固件全部恢复训练默认值（回复同样是全量）。"""
    if reset:
        sock.sendto(build_tune(0, [], TUNE_OPS["RESET"]), addr)
    else:
        sock.sendto(struct.pack(TUNE_FMT, TUNE_GET, VERSION, 0, 0, b"\0\0\0",
                                *([0] * 12), *([0.0] * 12)), addr)
    sock.settimeout(1.0)
    try:
        data, _ = sock.recvfrom(256)
    except TimeoutError:
        print("超时：未收到回复（检查固件版本是否支持调参）")
        return
    if len(data) != struct.calcsize(TUNE_FMT) or data[:4] != TUNE_SET:
        print(f"回复异常：{len(data)}B magic={data[:4]!r}")
        return
    fields = struct.unpack(TUNE_FMT, data)   # 12B/12f 会展开为独立值
    count = fields[3]
    keys = fields[5:5 + 12]
    vals = fields[5 + 12:5 + 24]
    for i in range(min(count, len(TUNE_KEYS))):
        name = TUNE_KEYS[keys[i]] if keys[i] < len(TUNE_KEYS) else f"key{keys[i]}"
        print(f"{name} = {vals[i]:g}")


def tune_set(sock: socket.socket, addr, kv_list) -> None:
    pairs = []
    for kv in kv_list:
        name, _, raw = kv.partition("=")
        if name not in TUNE_KEYS:
            raise SystemExit(f"未知参数键: {name}（可选: {', '.join(TUNE_KEYS)}）")
        pairs.append((TUNE_KEYS.index(name), float(raw)))
    sock.sendto(build_tune(0, pairs), addr)
    print(f"已发送 {len(pairs)} 项（立即生效，2s 后自动存入 NVM）: " +
          ", ".join(f"{n}={v:g}" for n, v in
                    [(TUNE_KEYS[k], v) for k, v in pairs]))


def diag_get(sock: socket.socket, addr) -> None:
    sock.sendto(struct.pack(DIAG_REQ_FMT, DIAG_GET, VERSION, 0), addr)
    sock.settimeout(1.0)
    try:
        data, _ = sock.recvfrom(512)
    except TimeoutError:
        print("超时：未收到回复（检查固件版本是否支持诊断查询）")
        return
    if len(data) != struct.calcsize(DIAG_FMT) or data[:4] != DIAG_STA:
        print(f"回复异常：{len(data)}B magic={data[:4]!r}")
        return
    f = struct.unpack(DIAG_FMT, data)
    uptime, count, hist_cnt, fault_total = f[3] / 1000.0, f[4], f[5], f[6]
    print(f"uptime={uptime:.0f}s  faultEvents={fault_total}  voltLimit={f[8]/10:.1f}..{f[9]/10:.1f}V")
    print(f"{'id':>3} {'fault':<16} {'volt':>5} {'cur(mA)':>8} {'peak(mA)':>9} {'faults':>6} {'temp':>5}")
    base = 10
    for i in range(count):
        sid, fault, volt, cur, peak, fcnt, temp = f[base + i * 7: base + i * 7 + 7]
        temp_s = f"{temp}C" if temp != 0xFF else "-"
        volt_s = f"{volt/10:.1f}V" if volt != 0xFFFF else "-"   # 非 3 路供电抽样代表
        print(f"{sid:>3} {fault_tags(fault):<16} {volt_s:>5} {cur:>8} {peak:>9} {fcnt:>6} {temp_s:>5}")
    hist = f[base + 16 * 7:]
    vals = [f"{3.0 + v / 10:.1f}" for v in hist[:hist_cnt]]
    print(f"bus volt hist(1s/pt, oldest..newest, {hist_cnt}pt): {' '.join(vals)}")


def events_get(sock: socket.socket, addr, limit: int) -> None:
    """对时，再从新往旧分页取事件日志，按开机分段打印。"""
    sock.sendto(struct.pack(TIME_FMT, CLOCK_SET, VERSION, 0, int(time.time())), addr)
    records, before, uptime_ms, persistent = [], 0, 0, True
    head_len = struct.calcsize(ELOG_HEAD_FMT)
    rec_len = struct.calcsize(EVENT_FMT)
    while len(records) < limit:
        sock.sendto(struct.pack(EGET_FMT, EVENT_GET, VERSION, 0, before), addr)
        sock.settimeout(1.0)
        try:
            data, _ = sock.recvfrom(1024)
        except TimeoutError:
            print("超时：未收到回复（固件是否为 0.5 以后、带事件日志的版本？）")
            break
        if len(data) != struct.calcsize(ELOG_FMT) or data[:4] != EVENT_LOG:
            print(f"回复异常：{len(data)}B magic={data[:4]!r}")
            return
        _, _, _, uptime_ms, _newest, count, flags, _ = struct.unpack_from(ELOG_HEAD_FMT, data)
        persistent = bool(flags & 0x01)
        if count == 0:
            break
        for i in range(count):
            records.append(struct.unpack_from(EVENT_FMT, data, head_len + i * rec_len))
        before = records[-1][0]
    if not records:
        print("没有事件记录")
        return
    if not persistent:
        print("注意：板子上的事件日志分区不可用，这些记录断电就没了（重新刷一次固件会写分区表）")
    for line in format_events(records[:limit], uptime_ms, time.time()):
        print(line)


def servo_config(sock: socket.socket, addr, choice: str) -> None:
    """查询或改写板子上配置的舵机种类（SCFG 通道）。"""
    kind = SERVO_KINDS.get(choice, 0)
    sock.sendto(struct.pack(SCFG_FMT, SERVO_CFG, VERSION, 0, kind, 0, 0, 0), addr)
    sock.settimeout(1.0)
    try:
        data, _ = sock.recvfrom(64)
    except TimeoutError:
        print("超时：未收到回复（固件是否为支持两种舵机的版本？）")
        return
    if len(data) != struct.calcsize(SCFG_FMT) or data[:4] != SERVO_CFG:
        print(f"回复异常：{len(data)}B magic={data[:4]!r}")
        return
    _, _, _, configured, active, count, reboot = struct.unpack(SCFG_FMT, data)
    names = {v: k for k, v in SERVO_KINDS.items()}
    print(f"配置的舵机：{names.get(configured, '没配置过（开机自动探测）')}")
    print(f"这次开机在用：{names.get(active, '?')}，扫到 {count} 颗")
    if reboot:
        print("配置与在用的不同：给板子重新上电后生效")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ip", default=DEFAULT_IP)
    p.add_argument("--port", type=int, default=UDP_PORT)
    # 运动命令
    p.add_argument("--hz", type=float, default=20.0, help="发送频率（UDP 无需 50Hz，20Hz 足够）")
    p.add_argument("--dur", type=float, default=0.0, help="持续秒数（0 = 直到 Ctrl+C）")
    p.add_argument("--vx", type=float, default=0.0, help=f"前进速度 m/s，负数后退（固件限在 -{MAX_VX_BACK} 到 {MAX_VX_FWD}）")
    p.add_argument("--vy", type=float, default=0.0, help="横移速度 m/s（±0.3）")
    p.add_argument("--wz", type=float, default=0.0, help="偏航角速度 rad/s（±1.0）")
    p.add_argument("--neck", type=float, default=0.0, help="脖俯仰 rad")
    p.add_argument("--head-pitch", type=float, default=0.0)
    p.add_argument("--head-yaw", type=float, default=0.0)
    p.add_argument("--head-roll", type=float, default=0.0)
    p.add_argument("--body-x", type=float, default=0.0, help="机身平移 m（探索功能，±0.03）")
    p.add_argument("--body-y", type=float, default=0.0)
    p.add_argument("--body-z", type=float, default=0.0)
    p.add_argument("--body-roll", type=float, default=0.0, help="机身姿态 rad（±0.35）")
    p.add_argument("--body-pitch", type=float, default=0.0)
    p.add_argument("--body-yaw", type=float, default=0.0)
    p.add_argument("--skill", choices=list(SKILLS), help="一次性动作：站着才接受，做完自己回站立")
    # SuperMimic 参考动作播放（MCMD → MRSP）
    p.add_argument("--motion-list", action="store_true", help="查询板上已载入的 .mdm 参考动作与 SuperMimic 跟踪器")
    p.add_argument("--motion-play", metavar="NAME", help="用 SuperMimic 播放板上已载入的 .mdm 动作（站稳时有效）")
    p.add_argument("--motion-stop", action="store_true", help="停止当前正在播放的 SuperMimic 动作")
    p.add_argument("--motion-loop", action="store_true", help="配合 --motion-play 循环播放")
    p.add_argument("--motion-tracker-only", action="store_true",
                   help="配合 --motion-play：不用动作文件里标的专用策略，前滚翻等片段也由 SuperMimic 跳")
    p.add_argument("--motion-scale", type=float, default=1.0, help="配合 --motion-play 的动作缩放（0.05..1.5，默认 1.0）")
    p.add_argument("--motion-policy", default="", help="配合 --motion-play 指定跟踪策略名（默认自动选 smimic）")
    # 调参
    p.add_argument("--get", action="store_true", help="查询全部调参并打印")
    p.add_argument("--set", nargs="+", metavar="KEY=VALUE",
                   help="设置调参（可多项；改动立即生效并自动持久化）")
    p.add_argument("--tune-reset", action="store_true",
                   help="调参全部恢复训练默认值（刚度、动作缩放、阈值、低通），打印恢复后的值")
    p.add_argument("--diag", action="store_true", help="查询舵机掉扭矩诊断快照（需固件支持 DGET）")
    p.add_argument("--events", type=int, nargs="?", const=200, metavar="N",
                   help="读断电不丢的事件日志（最近 N 条，缺省 200；顺带给板子对时）")
    p.add_argument("--check-center", action="store_true",
                   help="零位检查：把关节驱到各自标定零点并读回（读回表在串口 CAL 标签下；配 --dur 限时）")
    p.add_argument("--limp", action="store_true", help="卸力：全部卸扭矩、闭环让位（先扶住鸭子）")
    p.add_argument("--stand", action="store_true", help="启动：开启策略闭环（卸力时先起身到站立位，锁定保持时直接开闭环）")
    p.add_argument("--servo", choices=["query", *SERVO_KINDS],
                   help="舵机种类：query 只查询；hd1910 / xl330 写入板子 NVS，重新上电生效")
    args = p.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    addr = (args.ip, args.port)

    if args.servo:
        servo_config(sock, addr, args.servo)
        return
    if args.get:
        tune_get(sock, addr)
        return
    if args.set:
        tune_set(sock, addr, args.set)
        return
    if args.tune_reset:
        tune_get(sock, addr, reset=True)
        return
    if args.diag:
        diag_get(sock, addr)
        return
    if args.events:
        events_get(sock, addr, args.events)
        return
    if args.check_center:
        check_center(sock, addr, args.dur)
        return
    if args.limp or args.stand:
        limp_or_stand(sock, addr, args.stand)
        return
    if args.motion_list or args.motion_play or args.motion_stop:
        cmd = MCMD_CMDS["PLAY"] if args.motion_play else (MCMD_CMDS["STOP"] if args.motion_stop else MCMD_CMDS["LIST"])
        flags = ((MCMD_FLAGS["LOOP"] if args.motion_loop else 0)
                 | (MCMD_FLAGS["TRACKER_ONLY"] if args.motion_tracker_only else 0))
        pkt = struct.pack(MCMD_FMT, MCMD_MAGIC, VERSION, 1, cmd, 0, flags, 0, float(args.motion_scale),
                          (args.motion_play or "").encode()[:15], args.motion_policy.encode()[:15])
        sock.sendto(pkt, addr)
        sock.settimeout(1.5)
        try:
            data, _ = sock.recvfrom(512)
        except TimeoutError:
            print("无回复（要连着机器人热点）")
            return
        if len(data) != struct.calcsize(MRSP_FMT) or data[:4] != MRSP_MAGIC:
            print(f"回复格式异常（{len(data)} 字节）")
            return
        u = struct.unpack(MRSP_FMT, data)
        res, cnt, run_idx, trk_idx, trk_obs, cur_f, tot_f = u[3], u[4], u[5], u[6], u[7], u[8], u[9]
        print(f"结果：{PCMD_RESULTS.get(res, res)} | 跟踪器："
              + (f"槽 {trk_idx} (obs={trk_obs})" if trk_idx != 0xFF else "未载入"))
        if run_idx != 0xFF:
            print(f"正在播放：槽 {run_idx}（{cur_f}/{tot_f} 帧）")
        for i in range(min(cnt, MOTION_MAX_TOTAL)):
            base = 11 + i * 6
            idx_e, st_e, src_e, fl_e, nf_e, name_e = u[base:base + 6]
            if st_e:
                nm = name_e.rstrip(b"\0").decode("ascii", "replace")
                tag = "播放中" if st_e == 2 else ("上传" if src_e == 1 else "出厂")
                print(f"  [{idx_e:2d}] {nm:15s} {nf_e:4d} 帧 ({nf_e / 50.0:5.1f}s) [{tag}]")
        return

    if args.skill:
        # 带 0.3 s 防丢包；固件认边沿，只做一次
        for seq in range(int(0.3 * args.hz)):
            sock.sendto(build(seq, args, SKILLS[args.skill]), addr)
            time.sleep(1.0 / args.hz)
        print(f"已请求 {args.skill}")
        return

    period = 1.0 / args.hz
    seq = 0
    t0 = time.monotonic()
    print(f"-> {addr} hz={args.hz} vx={args.vx} vy={args.vy} wz={args.wz} "
          f"(Ctrl+C 发送零命令退出)")
    try:
        while True:
            sock.sendto(build(seq, args), addr)
            seq += 1
            if args.dur > 0 and time.monotonic() - t0 >= args.dur:
                break
            time.sleep(period)
    except KeyboardInterrupt:
        pass
    finally:
        zero = struct.pack(MOTION_FMT, MOTION, VERSION, (seq + 1) & 0xFFFF, 0, 0, 0,
                           *([0.0] * 13))
        for _ in range(3):
            sock.sendto(zero, addr)
        print("已发送零命令（站立）")


if __name__ == "__main__":
    main()
