# /// script
# requires-python = ">=3.10"
# dependencies = []
# ///
"""MiniDuck 键盘遥控（Windows 控制台；先连机器人的热点 Xbotics-MiniDuck-XXXX）

    W/S      前进 / 后退（按住匀加速至满速，松开匀减速到 0）
    A/D      左移 / 右移
    Q/E      左转 / 右转
    空格     急停（立即归零）
    J        坐下（再按 J 无效；随时可用 K 起立）
    K        起立（rise 1.2s 后交还站立策略）
    L        卸力 / 启动（和遥控页 80 口的按钮同一条命令；卸力前先扶住鸭子）
    C        零位检查开关（关节驱到各自标定零点并读回，读回表在串口 CAL 标签下；关掉后保持卸力，按 L 启动）
    Esc      退出（起立请求清除 + 发送零命令；卸力的保持卸力）

（关节**零点标定**是独立的交互流程，用 tools/calibrate_joints.py：卸扭矩、手动摆零位、
回车逐个记录、APPLY 落 NVS。本脚本只遥控运动与开关零位检查。）

匀加速/减速时长可用 --ramp / --stop 调（默认 1.0s 到满速、0.5s 减到 0）。
命令以 20Hz 持续发送（保 fresh）；按键状态直读物理键盘（GetAsyncKeyState），
控制台失焦也有效。这个"按住/松开"的读法只有 Windows 有；其它系统用浏览器打开
http://192.168.4.1/ 的网页遥控（同一套命令包）。
"""

import argparse
import ctypes
import socket
import struct
import time

from protocol import (
    CALIB_CMD,
    CCMD_FMT,
    CMD_ENTER_CHECK,
    CMD_EXIT_DISCARD,
    CMD_LIMP,
    CMD_STAND,
    DEFAULT_IP,
    MAX_VX_BACK,
    MAX_VX_FWD,
    MAX_VY,
    MAX_WZ,
    MOTION,
    MOTION_FMT,
    TWIST_DEADZONE,
    TWIST_SNAP,
    UDP_PORT,
    VERSION,
)

VK = {"w": ord("W"), "s": ord("S"), "a": ord("A"), "d": ord("D"),
      "q": ord("Q"), "e": ord("E"), "space": 0x20,
      "j": ord("J"), "k": ord("K"), "l": ord("L"), "c": ord("C"), "esc": 0x1B}
KEYS_HELP = (
    "键位: 按住 W/S=前/后  A/D=左/右移  Q/E=左/右转（松开减速到0）  "
    "空格=急停  J=坐下  K=起立  L=卸力/启动  C=零位检查  Esc=退出"
)


def key_down(vk: int) -> bool:
    return bool(ctypes.windll.user32.GetAsyncKeyState(vk) & 0x8000)


def forward_speed(way: int) -> float:
    """W/S 的方向（1 前进、-1 后退、0 没按或同时按）→ 目标速度：后退的上限低一些。"""
    return way * (MAX_VX_BACK if way < 0 else MAX_VX_FWD)


def deadzone(vx: float, vy: float, wz: float) -> tuple[float, float, float]:
    """|(vx, vy, wz)| < TWIST_DEADZONE 时整组发 0：走路策略不在微弱的残留指令下原地踏步（坑 #91）。"""
    if (vx * vx + vy * vy + wz * wz) ** 0.5 < TWIST_DEADZONE:
        return 0.0, 0.0, 0.0
    return vx, vy, wz


def pack_cmd(seq: int, vx: float, vy: float, wz: float, sit: bool) -> bytes:
    vx, vy, wz = deadzone(vx, vy, wz)
    return struct.pack(MOTION_FMT, MOTION, VERSION, seq & 0xFFFF, 0, 1 if sit else 0, 0,
                       vx, vy, wz, 0.0, 0.0, 0.0, 0.0,
                       0.0, 0.0, 0.0, 0.0, 0.0, 0.0)


def calib_cmd(sock, addr, cmd: int) -> None:
    """标定通道 CCMD：零位检查开 / 关、卸力、站立"""
    sock.sendto(struct.pack(CCMD_FMT, CALIB_CMD, VERSION, 0, cmd, 0, 0), addr)


def ramp(value: float, target: float, vmax: float,
         ramp_t: float, stop_t: float, dt: float) -> float:
    """匀速趋近 target：远离 0（加速）用 vmax/ramp_t，朝 0（减速/换向）用 vmax/stop_t。
    换向时先快减过 0，再按加速率爬向反向满速。松手（target = 0）减到 TWIST_SNAP 以下直接归零（坑 #91）。"""
    if value == target:
        return value
    if target == 0.0 and abs(value) < TWIST_SNAP:
        return 0.0
    if abs(target) > abs(value) and (value == 0 or (value > 0) == (target > 0)):
        rate = vmax / ramp_t
    else:
        rate = vmax / stop_t
    if value < target:
        return min(target, value + rate * dt)
    return max(target, value - rate * dt)


def show(vx: float, vy: float, wz: float, tvx: float, tvy: float, twz: float,
         sit: bool, check: bool, limp: bool) -> None:
    if check:
        state = "零位检查"
    elif limp:
        state = "卸力"
    elif sit:
        state = "坐下"
    else:
        state = "行走" if (vx or vy or wz) else "站立"
    tgt = f"目标 {tvx:+.2f}/{tvy:+.2f}/{twz:+.2f}"
    print(f"\r  vx={vx:+.2f} vy={vy:+.2f} wz={wz:+.2f}  [{state}]  {tgt}      ",
          end="")


def main() -> None:
    p = argparse.ArgumentParser(description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--ip", default=DEFAULT_IP)
    p.add_argument("--port", type=int, default=UDP_PORT)
    p.add_argument("--hz", type=float, default=20.0, help="发送频率（UDP 无需 50Hz，20Hz 足够）")
    p.add_argument("--ramp", type=float, default=1.0, help="加速时长：0→满速（秒）")
    p.add_argument("--stop", type=float, default=0.5, help="减速时长：满速→0（秒）")
    args = p.parse_args()

    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    addr = (args.ip, args.port)

    vx = vy = wz = 0.0
    sit = False
    check = False
    limp = False
    seq = 0
    prev = dict.fromkeys(VK, False)
    last_t = time.monotonic()
    next_show = 0.0
    print(KEYS_HELP)
    try:
        while True:
            now = time.monotonic()
            dt = min(now - last_t, 0.1)   # 防休眠后跳变
            last_t = now

            st = {k: key_down(v) for k, v in VK.items()}

            # 边沿触发键：Esc 退出 / J 坐 / K 起（按住不重复触发）
            if st["esc"] and not prev["esc"]:
                raise KeyboardInterrupt
            if st["j"] and not prev["j"]:
                sit = True
            if st["k"] and not prev["k"]:
                sit = False
            if st["l"] and not prev["l"]:
                limp = not limp
                calib_cmd(sock, addr, CMD_LIMP if limp else CMD_STAND)
                print(f"\r  [{'卸力' if limp else '启动：起身到站立姿态'}]{'' : <40}")
            if st["c"] and not prev["c"]:
                check = not check
                calib_cmd(sock, addr, CMD_ENTER_CHECK if check else CMD_EXIT_DISCARD)
                if not check:
                    limp = True   # 零位检查结束后固件回到卸力
                print(f"\r  [零位检查{'开' if check else '关'}]"
                      f"{' 串口 CAL 标签下看逐关节结果' if check else ' 保持卸力，按 L 启动' : <44}")
            prev = st

            # 按住量 → 目标速度（同轴双向互斥，同时按 = 0）
            tvx = forward_speed(st["w"] - st["s"])
            tvy = (MAX_VY if st["a"] else 0.0) - (MAX_VY if st["d"] else 0.0)
            twz = (MAX_WZ if st["q"] else 0.0) - (MAX_WZ if st["e"] else 0.0)

            # 空格急停：目标与当前值立即归零
            if st["space"]:
                tvx = tvy = twz = 0.0
                vx = vy = wz = 0.0
            else:
                vx = ramp(vx, tvx, MAX_VX_FWD, args.ramp, args.stop, dt)
                vy = ramp(vy, tvy, MAX_VY, args.ramp, args.stop, dt)
                wz = ramp(wz, twz, MAX_WZ, args.ramp, args.stop, dt)

            if now >= next_show:
                show(vx, vy, wz, tvx, tvy, twz, sit, check, limp)
                next_show = now + 0.1
            sock.sendto(pack_cmd(seq, vx, vy, wz, sit), addr)
            seq += 1
            time.sleep(1.0 / args.hz)
    except KeyboardInterrupt:
        pass
    finally:
        if check:
            calib_cmd(sock, addr, CMD_EXIT_DISCARD)   # 结束零位检查（固件回到卸力）
        for i in range(3):
            sock.sendto(pack_cmd(seq + i, 0.0, 0.0, 0.0, False), addr)   # 起立请求清除 + 零命令
        print("\n已退出：命令归零、起立请求清除" + ("、零位检查已结束（保持卸力）" if check else ""))


if __name__ == "__main__":
    main()
