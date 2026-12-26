# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""MiniDuck 关节零点标定工具（WiFi UDP，CCMD/CPOS 标定通道；先连机器人的热点 Xbotics-MiniDuck-XXXX）

做什么：把所有关节卸扭矩 → 你手动把每个关节掰到**官方装配零位** → 每掰好一个按回车，
        固件当场读回该舵机 raw 记为该关节零点 → 全部走完 APPLY 落 NVS。
        固件随后按 rad = 方向 × (raw - zeroRaw[id]) / 651.899 换算（站立目标/观测默认位/策略下发）。
        两种舵机（飞特 HD-1910、Dynamixel XL330）都是 4096 刻度/圈，零点表各存一份
        （NVS 命名空间 duck_ft / duckhead），换舵机不会串用对方的零点。

    uv run tools/calibrate_joints.py                 # 按 ID 1..15 顺序标定
    uv run tools/calibrate_joints.py --ids 1,5,7     # 只标定指定关节（其余保持原值）
    uv run tools/calibrate_joints.py --dump          # 只看当前零点表与实时位置（不改动；持续刷新，Ctrl+C 退出）
    uv run tools/calibrate_joints.py --no-live       # 关掉实时读数刷新（慢链路用）
    uv run tools/calibrate_joints.py --jog           # 逐个关节点动，对照方向图核对方向表（不改零点）

点动核对方向（--jog，换了舵机或重新装配后做一次）：
    固件把一个关节按仿真模型里的正方向转 --rad（默认 0.3 rad）、停 0.8 秒、转回来，其余关节无力。
    对照 docs/joint-directions/ 里同一关节的图（仿真里从 0 转到 +0.4 rad 的样子）：
    转向一样回 y，相反回 n。全部走完打印要取反的关节，改 src/hardware/hardware_profile.cpp 里该舵机的
    directionById（对应位置 1 ↔ -1），全部一致后把 directionVerified 改成 true 重新刷固件。

流程中的按键（Windows 控制台与 Linux/macOS 终端都可用）：
    回车    记录当前关节（固件读回 raw 作零点）
    s       跳过该关节（保持原值）
    b       回上一个关节重做
    q       提前结束，进入汇总
    Ctrl+C  中止 → 问你是否放弃本次改动

⚠ 进入标定会**立刻卸掉所有关节扭矩**，机器人会瘫下来：先扶着或放到支架上。
⚠ 标定期间固件让位策略闭环/倾倒检测，不自动超时退出（自动退出会丢掉记到一半的零点）。
   结束（保存或放弃）后机器人保持卸力：启动请在遥控页点「启动」，或 send_command.py --stand。
   中途撒手不管也没关系：机器人保持无力，重新运行本工具接着做。

判读：记录的 raw 与 2048 的差值 = 该舵机出厂中位与官方装配零位的偏差
      （1 raw = 0.0879°）。|差值| > 100 raw（≈8.8°）会提示复核——通常是没摆到位或看错关节。
      只接了部分舵机时也能用：没应答的关节显示 "-"，记录它会失败，其余照常。
"""

import argparse
import json
import os
import socket
import struct
import sys
import time
from datetime import datetime

from protocol import (
    CALIB_CMD,
    CALIB_POS,
    CALIB_STATE_NAMES,
    CCMD_FMT,
    CMD_APPLY_EXIT,
    CMD_ENTER_PASSIVE,
    CMD_EXIT_DISCARD,
    CMD_JOG,
    CMD_QUERY,
    CMD_RECORD,
    CPOS_FMT,
    DEFAULT_IP,
    JOINT_NAMES,
    UDP_PORT,
    VERSION,
    fault_tags,
)

CPOS_SIZE = struct.calcsize(CPOS_FMT)     # 156，与固件 WifiCalibPacket 一致
JOG_SECONDS = 2 * (0.6 + 0.8)     # 固件一次点动全程：转过去 + 停 + 转回来 + 停（JOG_RAMP_MS / JOG_HOLD_MS）
DEFAULT_RAW = 2048
RAW_PER_RAD = 651.899
WARN_RAW = 100
OFFSET_MAX_RAW = 1024     # 固件 CALIB_OFFSET_MAX_RAW：|Δvs2048| 超过它记录被拒（舵盘装偏，回中重装）
ALL_IDS = list(range(1, 16))


# ---------------------------------------------------------------------------
# 协议
# ---------------------------------------------------------------------------

class Firmware:
    """CCMD/CPOS 通道客户端（每次请求一发一收，超时 1s）"""

    def __init__(self, ip: str, port: int):
        self.addr = (ip, port)
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        self.sock.settimeout(1.0)
        self.seq = 0

    def cmd(self, cmd: int, joint: int = 0, timeout: float = 1.0, jog_rad: float = 0.0):
        """发一条标定命令并解析 CPOS 回复；失败返回 None。"""
        self.seq = (self.seq + 1) & 0xFFFF
        pkt = struct.pack(CCMD_FMT, CALIB_CMD, VERSION, self.seq, cmd, joint, round(jog_rad * 1000))
        self.sock.sendto(pkt, self.addr)
        self.sock.settimeout(timeout)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                data, _ = self.sock.recvfrom(512)
            except TimeoutError:
                return None
            if len(data) != CPOS_SIZE or data[:4] != CALIB_POS:
                continue        # 可能是其它通道的回复，忽略
            # 布局见 lib/comm/src/wifi/WifiCommand.h：4s magic | H ver | H seq | B state |
            #   B lastId | H mask | 16i present | 16i zeroRaw | 16B fault
            f = struct.unpack(CPOS_FMT, data)
            return {
                "state":  f[3],
                "lastId": f[4],
                "mask":   f[5],
                "present": list(f[6:22]),
                "zeroRaw": list(f[22:38]),
                "fault":   list(f[38:54]),
            }
        return None


def parse_reply(raw):
    """把 CPOS 解包结果整理成按 ID 索引的字典（下标 1..15）。"""
    out = {"state": raw["state"], "lastId": raw["lastId"], "mask": raw["mask"],
           "present": {}, "zero": {}, "fault": {}}
    for i in ALL_IDS:
        out["present"][i] = raw["present"][i]
        out["zero"][i] = raw["zeroRaw"][i]
        out["fault"][i] = raw["fault"][i]
    return out


def deg(raw_delta: float) -> float:
    return raw_delta / RAW_PER_RAD * 180.0 / 3.141592653589793


# ---------------------------------------------------------------------------
# 终端按键：一边刷新实时读数一边等单键，不用回车确认
# ---------------------------------------------------------------------------

class Keys:
    """非阻塞读单键（回车 / s / b / q / Esc）。with 块内有效，退出时还原终端。"""

    _POSIX_KEYS = {"\n": "enter", "\r": "enter", "s": "s", "b": "b", "q": "q", "\x1b": "esc"}

    def __enter__(self):
        if sys.platform == "win32":
            import msvcrt
            self._msvcrt = msvcrt
        else:
            import termios
            import tty
            self._fd = sys.stdin.fileno()
            self._saved = termios.tcgetattr(self._fd)
            tty.setcbreak(self._fd)       # 单键即读，Ctrl+C 仍然是中断
        return self

    def __exit__(self, *exc):
        if sys.platform != "win32":
            import termios
            termios.tcsetattr(self._fd, termios.TCSADRAIN, self._saved)

    def poll(self):
        """返回刚按下的键名；没有按键返回 None。"""
        if sys.platform == "win32":
            if not self._msvcrt.kbhit():
                return None
            ch = self._msvcrt.getwch()
            return {"\r": "enter", "s": "s", "b": "b", "q": "q", "\x1b": "esc"}.get(ch.lower())
        import select
        if not select.select([sys.stdin], [], [], 0)[0]:
            return None
        return self._POSIX_KEYS.get(sys.stdin.read(1).lower())


def show_line(text: str):
    """单行原地刷新（\r + 清到行尾）。"""
    sys.stdout.write("\r" + text.ljust(100)[:100])
    sys.stdout.flush()


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def print_table(d: dict) -> None:
    """一张零点表与实时位置（d = parse_reply 的结果）。"""
    print(f"状态: {CALIB_STATE_NAMES.get(d['state'], d['state'])}   "
          f"已标定 {bin(d['mask']).count('1')}/15   最近记录: {d['lastId'] or '-'}")
    print(f"{'id':>3} {'关节':<10} {'zeroRaw':>8} {'Δ vs 2048':>10} {'Δ/deg':>7} "
          f"{'present':>8} {'fault':<16}")
    for i in ALL_IDS:
        z, p, e = d["zero"][i], d["present"][i], d["fault"][i]
        delta = z - DEFAULT_RAW
        mark = "" if not d["mask"] & (1 << (i - 1)) else " *"   # * = 已标定
        pres = f"{p}" if p >= 0 else "-"
        print(f"{i:>3} {JOINT_NAMES[i]:<10} {z:>8} {delta:>+10} {deg(delta):>+7.2f} "
              f"{pres:>8} {fault_tags(e):<16}{mark}")


def dump_once(fw: Firmware):
    """查一次、打一张表；没回复返回 None。"""
    r = fw.cmd(CMD_QUERY)
    if r is None:
        print("无回复：检查是否连上机器人的热点 Xbotics-MiniDuck-XXXX、固件是否支持 CCMD 通道")
        return None
    d = parse_reply(r)
    print_table(d)
    return d


def dump(fw: Firmware):
    """--dump：持续轮询刷新，按 Ctrl+C 退出。"""
    print("dump 模式：持续轮询中，按 Ctrl+C 退出。")
    while True:
        try:
            r = fw.cmd(CMD_QUERY)   # 先查再清屏：等回复的那一下屏幕上还留着上一张表，不闪
            os.system("cls" if sys.platform == "win32" else "clear")
            print("dump 模式：持续轮询中，按 Ctrl+C 退出。")
            if r is None:
                print("无回复：检查是否连上机器人的热点 Xbotics-MiniDuck-XXXX、固件是否支持 CCMD 通道")
                time.sleep(0.5)
                continue
            print_table(parse_reply(r))
            time.sleep(0.5)
        except KeyboardInterrupt:
            print("\n已退出 dump 模式")
            return


def calibrate(fw: Firmware, ids, live: bool, out_path: str):
    st = fw.cmd(CMD_QUERY)
    if st is None:
        raise SystemExit("无回复：检查是否连上机器人的热点 Xbotics-MiniDuck-XXXX、固件是否支持 CCMD 通道")
    before = parse_reply(st)
    print(f"当前状态: {CALIB_STATE_NAMES.get(before['state'], before['state'])}，"
          f"已标定 {bin(before['mask']).count('1')}/15")
    print(f"本次要标定的关节: {', '.join(f'{i}({JOINT_NAMES[i]})' for i in ids)}")

    print("\n⚠ 进入标定会立刻卸掉所有关节扭矩，机器人会瘫下来 —— 先扶稳或放到支架上。")
    input("   准备好后按回车进入标定（Ctrl+C 取消）... ")

    r = fw.cmd(CMD_ENTER_PASSIVE)
    if r is None or parse_reply(r)["state"] != 1:
        raise SystemExit("进入被动标定失败：固件未回复")
    cur = parse_reply(r)
    print("已进入被动标定：全部关节已卸扭矩。\n")
    for i in ALL_IDS:
        if cur["fault"][i]:
            print(f"  ⚠ ID {i}({JOINT_NAMES[i]}) 报故障位 {cur['fault'][i]:#04x}"
                  f" [{fault_tags(cur['fault'][i])}]：当前位置仍可记录，但该舵机回扭矩可能无效"
                  f"（XL330 的故障锁存到重启；站立后由固件的舵机保护处理）")

    recorded = {}          # id -> zeroRaw（本次会话记录的）
    idx = 0
    aborted = False
    try:
        with Keys() as keys:
            while idx < len(ids):
                jid = ids[idx]
                print(f"\n[{idx + 1}/{len(ids)}] ID {jid} ({JOINT_NAMES[jid]})："
                      f"把该关节掰到官方零位，回车记录  (s=跳过 b=上一个 q=结束)")
                while True:
                    r = fw.cmd(CMD_QUERY, timeout=0.6)
                    if r is not None:
                        d = parse_reply(r)
                        p = d["present"][jid]
                        txt = (f"    ID {jid:<2} {JOINT_NAMES[jid]:<10} present="
                               f"{p if p >= 0 else '----'}   "
                               f"Δvs2048={p - DEFAULT_RAW:+5d} raw ({deg(p - DEFAULT_RAW):+.2f}°)"
                               if p >= 0 else f"    ID {jid} 读不到该舵机（掉线？）")
                        if live:
                            show_line(txt)
                    k = keys.poll()
                    if k is None:
                        time.sleep(0.08)
                        continue
                    if k == "enter":
                        rr = fw.cmd(CMD_RECORD, joint=jid)
                        if rr is None:
                            print("\n    记录失败：无回复，重试")
                            continue
                        d = parse_reply(rr)
                        if d["lastId"] != jid:
                            print(f"\n    记录失败：固件未接受（lastId={d['lastId']}；该舵机没应答，"
                                  f"或 |Δvs2048| 超过 {OFFSET_MAX_RAW} 被拒——"
                                  f"舵盘安装角度偏差过大，请回中后重新安装；原因见串口日志）")
                            continue
                        z = d["zero"][jid]
                        delta = z - DEFAULT_RAW
                        recorded[jid] = z
                        flag = "  ← 偏大，请复核是否摆到位" if abs(delta) > WARN_RAW else ""
                        print(f"\n    记录 ID {jid}: zeroRaw={z} "
                              f"(Δ {delta:+d} raw = {deg(delta):+.2f}°){flag}")
                        idx += 1
                        break
                    if k == "s":
                        print(f"\n    跳过 ID {jid}（保持原值 {cur['zero'][jid]}）")
                        idx += 1
                        break
                    if k == "b":
                        if idx == 0:
                            print("\n    已经是第一个了")
                            continue
                        idx -= 1
                        recorded.pop(ids[idx], None)
                        print(f"\n    回到 ID {ids[idx]}")
                        break
                    if k in ("q", "esc"):
                        print("\n    结束标定，进入汇总")
                        idx = len(ids)
                        break
    except KeyboardInterrupt:
        aborted = True
        print("\n\n收到 Ctrl+C：中止标定。")

    # ---- 汇总 ----
    r = fw.cmd(CMD_QUERY)
    after = parse_reply(r) if r is not None else before
    print("\n" + "=" * 78)
    print(f"{'id':>3} {'关节':<10} {'原 zeroRaw':>10} {'新 zeroRaw':>10} "
          f"{'Δ vs 2048':>10} {'Δ/deg':>7}  本次记录")
    for i in ALL_IDS:
        old, new = before["zero"][i], after["zero"][i]
        delta = new - DEFAULT_RAW
        print(f"{i:>3} {JOINT_NAMES[i]:<10} {old:>10} {new:>10} {delta:>+10} "
              f"{deg(delta):>+7.2f}  {'✓' if i in recorded else ''}")
    print("=" * 78)

    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    log = {
        "saved_at": stamp,
        "zero_raw_by_id": {str(i): after["zero"][i] for i in ALL_IDS},
        "mask": after["mask"],
        "recorded_this_session": {str(k): v for k, v in recorded.items()},
        "before": {str(i): before["zero"][i] for i in ALL_IDS},
        "note": "rad = 方向 × (raw - zero_raw_by_id[id]) / 651.899；1 raw = 0.0879 deg",
    }
    path = out_path.format(stamp=stamp)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(log, f, ensure_ascii=False, indent=2)
    print(f"本次会话已存盘: {path}")

    if not recorded:
        print("没有记录任何关节 → 放弃改动并退出。")
        fw.cmd(CMD_EXIT_DISCARD)
        return

    if aborted:
        ans = input("中止后仍有已记录改动。应用并退出？(y=应用 / 其他=放弃) ").strip().lower()
        apply_it = ans == "y"
    else:
        ans = input("应用这份零点表并退出？(回车=应用 / d=放弃 / c=继续标定) ").strip().lower()
        if ans == "c":
            fw.cmd(CMD_EXIT_DISCARD)
            print("已放弃本次改动（继续标定请重新运行）；机器人保持卸力")
            return
        apply_it = ans != "d"

    r = fw.cmd(CMD_APPLY_EXIT if apply_it else CMD_EXIT_DISCARD, timeout=2.0)
    if r is None:
        print("固件未回复退出命令：串口看 CAL 标签的日志确认。")
        return
    d = parse_reply(r)
    print(f"固件状态: {CALIB_STATE_NAMES.get(d['state'], d['state'])}"
          f" → 已{'应用并落盘 NVS' if apply_it else '放弃改动'}"
          f"；机器人保持卸力，启动请在遥控页点「启动」或 send_command.py --stand")
    if apply_it:
        print("注意：站立目标与观测默认位已按新零点表换算，站立时按新零点摆到站立位。")


def jog_once(fw: Firmware, jid: int, rad: float):
    """点动一次并跟着读位置；返回过程中相对起点的最大刻度位移（带符号），读不到该舵机返回 None。"""
    before = fw.cmd(CMD_QUERY)
    if before is None or parse_reply(before)["present"][jid] < 0:
        return None
    start = parse_reply(before)["present"][jid]
    fw.cmd(CMD_JOG, joint=jid, jog_rad=rad)
    peak = 0
    deadline = time.monotonic() + JOG_SECONDS + 0.3
    while time.monotonic() < deadline:
        r = fw.cmd(CMD_QUERY, timeout=0.3)
        if r is not None:
            p = parse_reply(r)["present"][jid]
            if p >= 0 and abs(p - start) > abs(peak):
                peak = p - start
        time.sleep(0.05)
    return peak


def jog_check(fw: Firmware, ids, rad: float):
    """逐个关节点动，人对照方向图判断转向；最后给出方向表该怎么改（不改零点表）。"""
    if fw.cmd(CMD_QUERY) is None:
        raise SystemExit("无回复：检查是否连上机器人的热点 Xbotics-MiniDuck-XXXX、固件是否支持 CCMD 通道")
    print(f"本次要核对的关节: {', '.join(f'{i}({JOINT_NAMES[i]})' for i in ids)}；每次转 {rad:+.2f} rad")
    print("方向图在固件目录 docs/joint-directions/ 下（<ID>-<关节>.png，仿真里从 0 转到 +0.4 rad），"
          "先打开对着看；嘴没有仿真模型，正方向 = 张嘴。")
    print("\n⚠ 会先卸掉所有关节扭矩（机器人瘫下来），再逐个让单个关节动：先把机器人架在支架上、腿悬空。")
    input("   准备好后按回车开始（Ctrl+C 取消）... ")
    r = fw.cmd(CMD_ENTER_PASSIVE)
    if r is None or parse_reply(r)["state"] != 1:
        raise SystemExit("进入被动标定失败：固件未回复")

    table = {}      # id -> (固件方向表里的值, 转向对不对)
    idx = 0
    try:
        while idx < len(ids):
            jid = ids[idx]
            ans = input(f"\n[{idx + 1}/{len(ids)}] ID {jid} {JOINT_NAMES[jid]}：看着它，"
                        f"回车点动（s=跳过 q=结束） ").strip().lower()
            if ans == "q":
                break
            if ans == "s":
                idx += 1
                continue
            peak = jog_once(fw, jid, rad)
            if peak is None:
                print("    读不到这个舵机（没接或掉线），跳过")
                idx += 1
                continue
            if abs(peak) < 0.3 * abs(rad) * RAW_PER_RAD:
                print(f"    几乎没动（最大 {peak:+d} 刻度）：没上扭矩或被卡住，看串口 CAL 标签的日志；"
                      f"回车重试")
                continue
            current = 1 if (peak > 0) == (rad > 0) else -1      # 刻度走向反推固件方向表里的值
            ans = input(f"    转了 {peak:+d} 刻度。转向和图里一样吗？(y=一样 / n=相反 / r=再来一次) ")
            ans = ans.strip().lower()
            if ans == "r":
                continue
            if ans in ("y", "n"):
                table[jid] = (current, ans == "y")
            idx += 1
    except KeyboardInterrupt:
        print("\n\n收到 Ctrl+C：中止核对。")
    finally:
        fw.cmd(CMD_EXIT_DISCARD, timeout=2.0)   # 零点表不动；固件回到卸力

    if not table:
        print("没有核对任何关节。")
        return
    print("\n" + "=" * 60)
    print(f"{'id':>3} {'关节':<10} {'方向表现值':>8} {'转向':>6} {'应为':>6}")
    for jid, (current, ok) in sorted(table.items()):
        want = current if ok else -current
        print(f"{jid:>3} {JOINT_NAMES[jid]:<10} {current:>+8d} {'对' if ok else '反':>6} {want:>+6d}")
    print("=" * 60)
    wrong = [jid for jid, (_, ok) in table.items() if not ok]
    if len(table) == len(ALL_IDS):
        row = ", ".join(["0"] + [str(table[i][0] if table[i][1] else -table[i][0]) for i in ALL_IDS])
        print(f"src/hardware/hardware_profile.cpp 里在用舵机的 directionById 应为：\n    {{ {row} }}")
        if not wrong:
            print("15 个关节全部一致：把 directionVerified 改成 true，重新编译刷写。")
    elif wrong:
        print(f"要取反的关节：{', '.join(map(str, sorted(wrong)))}（还有关节没核对，核对完再改 directionVerified）")


def main():
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ip", default=DEFAULT_IP)
    p.add_argument("--port", type=int, default=UDP_PORT)
    p.add_argument("--ids", default="1-15",
                   help="要标定的关节（默认 1-15；支持 1,5,7 或 1-5,9 混写）")
    p.add_argument("--dump", action="store_true", help="只打印当前零点表与实时位置，不改动")
    p.add_argument("--no-live", action="store_true", help="关闭实时读数刷新")
    p.add_argument("--jog", action="store_true", help="逐个关节点动，对照方向图核对方向表（不改零点）")
    p.add_argument("--rad", type=float, default=0.3, help="点动幅度（rad，默认 0.3，固件上限 0.5）")
    p.add_argument("--out", default="joint_calib_{stamp}.json",
                   help="标定记录输出文件名（{stamp} = 时间戳）")
    args = p.parse_args()

    ids = []
    for part in args.ids.split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            a, b = part.split("-", 1)
            ids.extend(range(int(a), int(b) + 1))
        else:
            ids.append(int(part))
    ids = [i for i in ids if i in ALL_IDS]
    if not ids and not args.dump:
        raise SystemExit("--ids 里没有合法关节（1..15）")

    fw = Firmware(args.ip, args.port)
    if args.dump:
        dump(fw)
        return
    if args.jog:
        if not 0 < abs(args.rad) <= 0.5:
            raise SystemExit("--rad 要在 0 到 0.5 rad 之间（固件 JOG_MAX_RAD）")
        jog_check(fw, ids, args.rad)
        return
    calibrate(fw, ids, not args.no_live, args.out)


if __name__ == "__main__":
    main()
