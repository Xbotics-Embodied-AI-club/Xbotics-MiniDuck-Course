"""pyduck —— MiniDuck 鸭子的 Python 上位机 SDK。

    import pyduck

    with pyduck.Duck.connect("192.168.4.1") as duck:
        print(duck.state.get().state_cn)
        with duck.motion.drive() as drive:
            drive.twist(vx=0.2)
            time.sleep(2)

协议常量与格式串全部来自 ``firmware/tools/protocol.py``（见 :mod:`pyduck._proto`），
这里只负责组包、收发与语义封装。
"""

from __future__ import annotations

import os
import struct
import time
from collections.abc import Mapping
from typing import Any
from urllib.parse import parse_qs, quote, urlparse

import requests
from ._proto import P
from .errors import DuckCommandError, DuckConnectionError, DuckError, DuckTimeoutError
from .files import Files, files_writable
from .motion import DriveSession, Motion, SKILLS
from .policy import Policy, PolicyInfo, PolicyReply
from .records import Records
from .servos import CalibrationState, Diagnostics, ServoDiagnostics, ServoSnapshot, Servos
from .sounds import Sounds
from .state import Status, State
from .transport import Transport, UdpTransport, WsTransport, make_transport
from .tune import Tune
from .video import VideoStream
from .wifi import Wifi


REAL_CAPABILITIES: frozenset[str] = frozenset({
    "state", "motion", "servos_read", "servo_calibration",
    "tune", "policy", "files", "ota", "records", "sounds", "wifi", "events",
})
SIM_CAPABILITIES: frozenset[str] = frozenset({
    "state", "motion", "servos_read",
    "tune", "policy", "files", "sounds", "events",
})
_DEFAULT_SIM_URL = "http://127.0.0.1:4173"


def _parse_sim_target(host: str, room_override: str | None = None) -> tuple[str, str, str, str] | None:
    """把 ``"sim"`` / ``sim://`` / ``http(s)://`` / ``ws(s)://`` 解析成网页仿真台连接信息。

    普通 IP（如 ``192.168.4.1``）返回 ``None``，继续走真机直连。
    """
    raw = host.strip()
    low = raw.lower()
    if low == "sim":
        raw = os.environ.get("PYDUCK_SIM_URL", _DEFAULT_SIM_URL).strip() or _DEFAULT_SIM_URL
        low = raw.lower()
    elif low.startswith("sim://"):
        raw = "http://" + raw[6:]
        low = raw.lower()
    elif not low.startswith(("http://", "https://", "ws://", "wss://")):
        return None

    parsed = urlparse(raw)
    if not parsed.hostname:
        raise ValueError(f"仿真地址无效：{host!r}")
    scheme = parsed.scheme.lower()
    is_secure = scheme in ("https", "wss")
    http_scheme = "https" if is_secure else "http"
    ws_scheme = "wss" if is_secure else "ws"

    netloc = parsed.netloc
    if parsed.port is None and scheme in ("http", "ws") and low == host.strip().lower():
        pass
    qs = parse_qs(parsed.query)
    room = (room_override or (qs.get("room", ["default"])[0]) or "default").strip() or "default"

    path = parsed.path or ""
    if path.endswith("/ws/pyduck"):
        base_path = path[:-len("/ws/pyduck")].rstrip("/")
    elif path.endswith("/index.html"):
        base_path = path[:-len("/index.html")].rstrip("/")
    else:
        base_path = path.rstrip("/")

    http_base = f"{http_scheme}://{netloc}{base_path}"
    ws_url = f"{ws_scheme}://{netloc}{base_path}/ws/pyduck?room={quote(room, safe='')}"
    return http_base, ws_url, parsed.hostname, room


def _probe_sim_server(http_base: str, display_host: str, room: str, timeout: float) -> None:
    """连接网页仿真台前先探测 /api/sim/info，给出清晰中文指引而非底层 socket 报错。"""
    proxies = {"http": None, "https": None} if display_host in ("127.0.0.1", "localhost", "::1") else None
    info_url = f"{http_base}/api/sim/info"
    try:
        resp = requests.get(info_url, params={"room": room}, proxies=proxies, timeout=min(timeout, 3.0))
    except requests.RequestException as exc:
        raise DuckConnectionError(
            f"连不上网页仿真服务（{http_base}）：{exc}。\n"
            f"请先启动仿真服务：uv run python web_sim/scripts/serve.py（或 node web_sim/scripts/serve.mjs）\n"
            f"再用浏览器打开：{http_base}/"
        ) from exc
    if resp.status_code != 200:
        raise DuckConnectionError(
            f"地址 {http_base} 返回 HTTP {resp.status_code}，不是支持 pyduck 桥接的 MiniDuck 网页仿真服务。"
        )
    try:
        info = resp.json()
    except ValueError as exc:
        raise DuckConnectionError(f"地址 {http_base}/api/sim/info 返回非 JSON 内容") from exc
    if not info.get("sim_connected"):
        page_url = f"{http_base}/" if room == "default" else f"{http_base}/?room={room}"
        raise DuckConnectionError(
            f"网页仿真服务（{http_base}）已启动，但房间 {room!r} 里还没有打开仿真器页面。\n"
            f"请先在浏览器打开：{page_url}，等待小鸭子站立后再运行脚本。"
        )


class Duck:
    """一台 MiniDuck（真机或网页仿真台）。用法见 :func:`connect` 与 README。"""

    def __init__(self, host: str, transport: Transport, *, timeout: float = 3.0,
                 web_ports: Mapping[str, int] | None = None,
                 is_sim: bool = False, sim_room: str | None = None,
                 http_base_url: str | None = None) -> None:
        self.host = host
        self.transport = transport
        self.timeout = timeout
        self.web_ports = dict(P.WEB_PORTS)
        self._custom_web_ports = bool(web_ports)
        if web_ports:
            self.web_ports.update(web_ports)
        self._legacy_web_ports: dict[str, int] = dict(getattr(P, "LEGACY_WEB_PORTS", {}))
        self.is_sim = is_sim
        self.mode = "sim" if is_sim else "real"
        self.sim_room = sim_room
        self.capabilities: frozenset[str] = SIM_CAPABILITIES if is_sim else REAL_CAPABILITIES
        self._http_base_url = http_base_url.rstrip("/") if http_base_url else None
        self._http_headers: dict[str, str] = {"X-MiniDuck-Room": sim_room} if (is_sim and sim_room) else {}
        self._state: State | None = None
        self._motion: Motion | None = None
        self._servos: Servos | None = None
        self._tune: Tune | None = None
        self._files: Files | None = None
        self._records: Records | None = None
        self._sounds: Sounds | None = None
        self._wifi: Wifi | None = None
        self._policy: Policy | None = None
        self._video: VideoStream | None = None
        self._closed = False

    def _require_real(self, feature: str) -> None:
        if self.is_sim:
            raise DuckCommandError(f"当前连接的是网页仿真器（sim），不支持{feature}（仅真机可用）")

    # ---- 连接 ---------------------------------------------------------
    @classmethod
    def connect(cls, host: str = "sim", transport: str | Transport = "ws", timeout: float = 3.0, *,
                ws_port: int | None = None, udp_port: int | None = None,
                web_ports: Mapping[str, int] | None = None,
                room: str | None = None,
                **transport_options: Any) -> Duck:
        """连接鸭子（真机 IP 或网页仿真台 ``"sim"``）并给设备对时。

        Args:
            host: 真机 IP（如 ``"192.168.4.1"``），或 ``"sim"``（连本机网页仿真台
                ``http://127.0.0.1:4173``，可用环境变量 ``PYDUCK_SIM_URL`` 覆盖），
                或完整仿真台 URL（如 ``"http://192.168.1.50:4173/?room=lab"`` /
                ``"sim://192.168.1.50:4173?room=lab"``）。
            transport: ``"ws"``（默认）或 ``"udp"``（仅真机 5005 口），也可传现成的
                :class:`~pyduck.transport.Transport`。
            timeout: WebSocket 握手 / 请求的默认超时。
            ws_port / udp_port / web_ports: 只在测试或真机端口被占用时覆盖默认端口。
            room: 网页仿真台房间名（仅仿真模式有效，默认 ``"default"``）。
            **transport_options: 传给传输层（如 ``reconnect_limit``、``request_timeout``）。
        """
        sim_target = _parse_sim_target(host, room_override=room) if not isinstance(transport, Transport) else None
        if sim_target is not None:
            if transport != "ws":
                raise ValueError(
                    f"网页仿真器仅支持 WebSocket 桥接（transport='ws'），不支持 {transport!r}"
                )
            http_base, ws_url, display_host, sim_room = sim_target
            _probe_sim_server(http_base, display_host, sim_room, timeout)
            channel: Transport = WsTransport(display_host, timeout=timeout, url=ws_url, **transport_options)
            duck = cls(
                display_host, channel, timeout=timeout, web_ports=web_ports,
                is_sim=True, sim_room=sim_room, http_base_url=http_base,
            )
        else:
            if isinstance(transport, Transport):
                channel = transport
            else:
                port = ws_port if transport == "ws" else udp_port
                channel = make_transport(transport, host, timeout=timeout, port=port,
                                         **transport_options)
            duck = cls(host, channel, timeout=timeout, web_ports=web_ports)
        try:
            duck.sync_time()
        except Exception:
            channel.close()
            raise
        return duck

    def sync_time(self) -> None:
        """发一条 TIME（无回复），让事件日志能把开机毫秒换算成钟点。"""
        seq = self.next_seq()
        pkt = struct.pack(P.TIME_FMT, P.CLOCK_SET, P.VERSION, seq, int(time.time()))
        self.transport.send(pkt)
    def next_seq(self) -> int:
        return self.transport.next_seq()

    def _request(self, reply_magic: bytes, pkt: bytes, timeout: float | None = None) -> bytes:
        return self.transport.request(reply_magic, pkt, self.timeout if timeout is None else timeout)

    # ---- 懒属性 -------------------------------------------------------
    @property
    def state(self) -> State:
        if self._state is None:
            self._state = State(self)
        return self._state

    @property
    def motion(self) -> Motion:
        if self._motion is None:
            self._motion = Motion(self)
        return self._motion

    @property
    def servos(self) -> Servos:
        if self._servos is None:
            self._servos = Servos(self)
        return self._servos

    @property
    def tune(self) -> Tune:
        if self._tune is None:
            self._tune = Tune(self)
        return self._tune

    @property
    def files(self) -> Files:
        if self._files is None:
            self._files = Files(self)
        return self._files

    @property
    def records(self) -> Records:
        if self._records is None:
            self._records = Records(self)
        return self._records

    @property
    def sounds(self) -> Sounds:
        if self._sounds is None:
            self._sounds = Sounds(self)
        return self._sounds

    @property
    def wifi(self) -> Wifi:
        if self._wifi is None:
            self._wifi = Wifi(self)
        return self._wifi

    @property
    def policy(self) -> Policy:
        if self._policy is None:
            self._policy = Policy(self)
        return self._policy

    @property
    def video(self) -> VideoStream:
        if self._video is None:
            self._video = VideoStream()
        return self._video

    # ---- 收尾 ---------------------------------------------------------
    def close(self) -> None:
        if not self._closed:
            self._closed = True
            self.transport.close()

    def __enter__(self) -> Duck:
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        self.close()


__all__ = [
    "Duck",
    "REAL_CAPABILITIES",
    "SIM_CAPABILITIES",
    "DuckError",
    "DuckConnectionError",
    "DuckCommandError",
    "Status",
    "State",
    "Motion",
    "DriveSession",
    "Servos",
    "ServoSnapshot",
    "ServoDiagnostics",
    "Diagnostics",
    "CalibrationState",
    "Tune",
    "Files",
    "files_writable",
    "Records",
    "Sounds",
    "Wifi",
    "Policy",
    "PolicyInfo",
    "PolicyReply",
    "VideoStream",
    "SKILLS",
    "P",
    "Transport",
    "WsTransport",
    "UdpTransport",
    "make_transport",
]
