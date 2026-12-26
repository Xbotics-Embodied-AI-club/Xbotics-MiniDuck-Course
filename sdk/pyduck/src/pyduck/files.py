"""板上文件与 OTA 升级（80 口，自动兼容 ≤0.14.0 的 83 口）：列表、上传、删除、恢复出厂、重启、固件/文件区升级。"""

from __future__ import annotations

import hashlib
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any

from . import _http
from ._proto import P
from .errors import DuckCommandError, DuckError, DuckTimeoutError

if TYPE_CHECKING:
    from . import Duck
    from .state import Status

_NOT_WRITABLE = "机器人未卸力，请先卸力（motion.limp()）再写文件"


def files_writable(status: Status) -> bool:
    """按 SSTA 预判文件区能不能写。

    固件判据是 ``robotFlashQuiet() && state != FALLEN``：待机、卸力为真；标定 / 舵机编号
    不正在动也为真。站立、走路、坐着、起身中都在驱动舵机，不能写。
    """
    if status.writable:
        return True
    return status.state in (0, 7, 8, 10)      # IDLE / LIMP / CALIBRATING / SERVO_SETUP


def _read_binary(data_or_path: bytes | bytearray | str | Path, default_name: str,
                 explicit_name: str | None = None) -> tuple[str, bytes]:
    if isinstance(data_or_path, (str, Path)):
        path = Path(data_or_path)
        name = explicit_name or path.name
        data = path.read_bytes()
    elif isinstance(data_or_path, (bytes, bytearray)):
        name = explicit_name or default_name
        data = bytes(data_or_path)
    else:
        raise TypeError("data_or_path 必须是 bytes 或路径")
    return name, data


class Files:
    """``duck.files``。"""

    def __init__(self, duck: Duck) -> None:
        self._duck = duck

    def list(self, timeout: float = 10.0) -> dict[str, Any]:
        """GET /fs：文件列表、用量、可写状态、策略槽、已载入的舞与叫声统计。"""
        return _http.get_json(self._duck, "files", P.FS_LIST_PATH, timeout=timeout)

    def upload(self, name: str, data_or_path: bytes | str | Path,
               precheck: bool = True) -> dict[str, Any]:
        """上传一个文件，板子按文件名分目录。

        ``.mdp`` → /policy；``.mdm`` → /motion（舞）；``.wav`` 叫 ``<叫法>_<0–9>`` 的 → /audio（叫声），
        其余 → /music（同名那支舞的配乐）。配乐传完马上能用，舞和叫声重启后载入。

        Args:
            name: 板上文件名（含扩展名）。
            data_or_path: 文件内容（bytes）或本地路径。
            precheck: 先问一次 SSTA，按 ``robotFilesWritable`` 预判；不能写就直接拒绝，
                不让请求打到板上。
        """
        if precheck:
            status = self._duck.state.get()
            if not files_writable(status):
                raise DuckCommandError(_NOT_WRITABLE)
        data = Path(data_or_path).read_bytes() if isinstance(data_or_path, (str, Path)) else data_or_path
        if not isinstance(data, (bytes, bytearray)):
            raise TypeError("data_or_path 必须是 bytes 或路径")
        return _http.post_json(
            self._duck, "files", P.FS_UPLOAD_PATH,
            data=bytes(data), headers={P.FS_UPLOAD_NAME_HEADER: name}, timeout=120.0,
        )

    def delete(self, path: str) -> dict[str, Any]:
        """删除一个上传的文件或旧的上电记录（出厂文件删不掉）。"""
        return _http.post_json(self._duck, "files", P.FS_DELETE_PATH,
                               params={"path": path}, timeout=15.0)

    def restore_factory(self) -> dict[str, Any]:
        """删掉全部上传的策略、舞、配乐与叫声并重启（恢复出厂）。"""
        return _http.post_json(self._duck, "files", P.FS_RESTORE_PATH, timeout=30.0)

    def ota_status(self, timeout: float = 10.0) -> dict[str, Any]:
        """GET /ota：当前固件版本、运行槽、将写入槽、待确认 / 回退信息与可写标志。"""
        self._duck._require_real("固件升级（OTA）")
        return _http.get_json(self._duck, "files", P.OTA_STATUS_PATH, timeout=timeout)

    def upload_firmware(self, data_or_path: bytes | str | Path, *, name: str | None = None,
                        precheck: bool = True, timeout: float = 300.0) -> dict[str, Any]:
        """POST /ota/upload：上传 ``firmware.bin`` 写入另一 app 槽，校验通过后板子自动重启。

        Args:
            data_or_path: 固件镜像（bytes 或本地 ``.bin`` 路径）。
            name: 传给 ``X-Name`` 请求头的文件名；省略时取路径文件名或 ``"firmware.bin"``。
            precheck: 先查 SSTA 确认已卸力可写，并预检 ``/ota``（顺带在旧版 0.14.0 上锁定 83 口）。
            timeout: HTTP 上传与板端校验超时（秒），默认 300 s。
        """
        self._duck._require_real("固件升级（OTA）")
        filename, data = _read_binary(data_or_path, "firmware.bin", name)
        if not filename.lower().endswith(".bin"):
            raise ValueError(f"固件升级只接受 .bin 文件，收到 {filename!r}")
        if not data:
            raise ValueError("固件镜像为空")
        if precheck:
            status = self._duck.state.get()
            if not files_writable(status):
                raise DuckCommandError(_NOT_WRITABLE)
            ota = self.ota_status()
            if ota.get("writable") is False:
                raise DuckCommandError(_NOT_WRITABLE)
        return _http.post_json(
            self._duck, "files", P.OTA_UPLOAD_PATH,
            data=data,
            headers={
                "Content-Type": "application/octet-stream",
                P.FS_UPLOAD_NAME_HEADER: filename,
            },
            timeout=timeout,
        )

    def upload_assets_image(self, data_or_path: bytes | str | Path, *, name: str | None = None,
                            precheck: bool = True, timeout: float = 600.0) -> dict[str, Any]:
        """POST /ota/assets：整包替换 LittleFS 文件区（``assets.bin``），自动附带 SHA-256（``X-Hash``）。

        会清除全部上传的策略、舞、配乐、叫声与上电记录，完成后板子自动重启。
        ``precheck=True`` 会校验镜像大小与板上文件区总容量一致且机器人已卸力。
        """
        self._duck._require_real("文件区整包升级（OTA）")
        filename, data = _read_binary(data_or_path, "assets.bin", name)
        if not filename.lower().endswith(".bin"):
            raise ValueError(f"文件区镜像只接受 .bin 文件，收到 {filename!r}")
        if not data:
            raise ValueError("文件区镜像为空")
        if precheck:
            status = self._duck.state.get()
            if not files_writable(status):
                raise DuckCommandError(_NOT_WRITABLE)
            fs_state = self.list()
            if not fs_state.get("writable", True):
                raise DuckCommandError(fs_state.get("why") or _NOT_WRITABLE)
            total = fs_state.get("total")
            if isinstance(total, int) and len(data) != total:
                raise ValueError(
                    f"{filename} 大小 {len(data)} 字节与板上文件区 {total} 字节不符；"
                    "请传 buildfs 产物或发布包里的 assets.bin"
                )
        digest = hashlib.sha256(data).hexdigest()
        return _http.post_json(
            self._duck, "files", P.OTA_ASSETS_PATH,
            data=data,
            headers={
                "Content-Type": "application/octet-stream",
                P.FS_UPLOAD_NAME_HEADER: filename,
                "X-Hash": digest,
            },
            timeout=timeout,
        )

    def reboot(self, confirm: bool = True, timeout: float = 30.0) -> Status | dict[str, Any]:
        """POST /reboot；``confirm`` 时轮询 SSTA 的 ``boot_seq`` 变大。

        Raises:
            DuckCommandError: 固件拒绝重启（例如机器人没卸力）。
            DuckTimeoutError: ``timeout`` 秒内没看到 ``boot_seq`` 变化。
        """
        before = self._duck.state.get().boot_seq
        reply = _http.post_json(self._duck, "files", P.FS_REBOOT_PATH, timeout=15.0)
        if not confirm:
            return reply
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                status = self._duck.state.get(timeout=1.0)
            except DuckError:
                time.sleep(0.2)
                continue
            if status.boot_seq != before:
                return status
            time.sleep(0.2)
        raise DuckTimeoutError(f"重启后 {timeout:.0f} 秒内没看到 bootSeq 变化")
