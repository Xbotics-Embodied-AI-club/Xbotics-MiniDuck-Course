#!/usr/bin/env python3
"""MiniDuck 网页实时仿真台本地服务（Python / aiohttp 版，与 serve.mjs 协议完全一致）。

无需安装 Node.js：只要在仓库目录运行过 ``uv sync``，直接执行：

    uv run python web_sim/scripts/serve.py

默认监听 ``http://0.0.0.0:4173``，同时提供：
- 静态仿真台页面（``/`` -> ``index.html``，``/remote`` -> ``remote.html``）；
- 手机遥控 WebSocket 房间中继（``/ws/remote?room=<id>&role=sim|controller``）；
- ``pyduck`` Python SDK 协议桥接（``/ws/pyduck?room=<id>&role=sim|client``）；
- 发现接口（``GET /api/sim/info``）与固件同款 HTTP REST 代理（``/fs``、``/fs/upload``、
  ``/fs/delete``、``/fs/restore``、``/reboot``、``/status``、``/play``、``/wifi``、``/records``）。
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import json
import mimetypes
import re
import struct
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from aiohttp import WSMsgType, web

DEFAULT_DIST = Path(__file__).resolve().parent.parent / "dist"
MAX_BODY_BYTES = 4 * 1024 * 1024
RPC_TIMEOUT_S = 15.0

EXTRA_MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".xml": "application/xml; charset=utf-8",
    ".wasm": "application/wasm",
    ".onnx": "application/octet-stream",
    ".mdp": "application/octet-stream",
    ".mdm": "application/octet-stream",
    ".bin": "application/octet-stream",
    ".npz": "application/octet-stream",
    ".glb": "model/gltf-binary",
    ".stl": "model/stl",
    ".wav": "audio/wav",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".ttf": "font/ttf",
}

FIRMWARE_HTTP_PATHS = frozenset({
    "/fs",
    "/fs/upload",
    "/fs/delete",
    "/fs/restore",
    "/reboot",
    "/status",
    "/play",
    "/wifi",
    "/records",
    "/record",
})


def clean_room(raw: str | None) -> str:
    cleaned = re.sub(r"[^a-zA-Z0-9_-]", "", (raw or "default").strip())[:24]
    return cleaned or "default"


@dataclass
class Room:
    remote_sims: set[web.WebSocketResponse] = field(default_factory=set)
    remote_controllers: set[web.WebSocketResponse] = field(default_factory=set)
    pyduck_sims: set[web.WebSocketResponse] = field(default_factory=set)
    pyduck_clients: dict[int, web.WebSocketResponse] = field(default_factory=dict)
    next_client_id: int = 1
    pending_rpc: dict[str, asyncio.Future[tuple[int, dict[str, Any]]]] = field(default_factory=dict)


class RelayState:
    def __init__(self, dist_dir: Path) -> None:
        self.dist_dir = dist_dir.resolve()
        self.rooms: dict[str, Room] = {}
        self._rpc_seq = 1

    def get_room(self, name: str) -> Room:
        room = self.rooms.get(name)
        if room is None:
            room = Room()
            self.rooms[name] = room
        return room

    def prune_room(self, name: str) -> None:
        r = self.rooms.get(name)
        if r is None:
            return
        if (
            not r.remote_sims
            and not r.remote_controllers
            and not r.pyduck_sims
            and not r.pyduck_clients
            and not r.pending_rpc
        ):
            self.rooms.pop(name, None)

    def pick_pyduck_sim(self, room: Room) -> web.WebSocketResponse | None:
        for ws in room.pyduck_sims:
            if not ws.closed:
                return ws
        return None

    def next_rpc_id(self) -> str:
        val = f"rpc-{self._rpc_seq}"
        self._rpc_seq += 1
        return val

    async def broadcast_remote_peers(self, room_name: str) -> None:
        r = self.rooms.get(room_name)
        if r is None:
            return
        payload = json.dumps({
            "type": "peers",
            "sims": len(r.remote_sims),
            "controllers": len(r.remote_controllers),
        })
        for ws in list(r.remote_sims) + list(r.remote_controllers):
            if not ws.closed:
                try:
                    await ws.send_str(payload)
                except Exception:
                    pass
        self.prune_room(room_name)

    async def broadcast_pyduck_peers(self, room_name: str) -> None:
        r = self.rooms.get(room_name)
        if r is None:
            return
        payload = json.dumps({
            "type": "pyduck_peers",
            "clients": len(r.pyduck_clients),
            "sims": len(r.pyduck_sims),
        })
        for ws in list(r.pyduck_sims):
            if not ws.closed:
                try:
                    await ws.send_str(payload)
                except Exception:
                    pass
        self.prune_room(room_name)


def build_app(dist_dir: Path) -> web.Application:
    state = RelayState(dist_dir)
    app = web.Application(client_max_size=MAX_BODY_BYTES)

    async def handle_ws_remote(request: web.Request) -> web.WebSocketResponse:
        room_name = clean_room(request.query.get("room"))
        role = "sim" if request.query.get("role") == "sim" else "controller"
        ws = web.WebSocketResponse(heartbeat=20.0, max_msg_size=MAX_BODY_BYTES)
        await ws.prepare(request)

        r = state.get_room(room_name)
        if role == "sim":
            r.remote_sims.add(ws)
        else:
            r.remote_controllers.add(ws)
        await state.broadcast_remote_peers(room_name)

        try:
            async for msg in ws:
                if msg.type == WSMsgType.TEXT:
                    targets = r.remote_sims if role == "controller" else r.remote_controllers
                    for target in list(targets):
                        if not target.closed:
                            try:
                                await target.send_str(msg.data)
                            except Exception:
                                pass
        finally:
            r.remote_sims.discard(ws)
            r.remote_controllers.discard(ws)
            await state.broadcast_remote_peers(room_name)
        return ws

    async def handle_ws_pyduck(request: web.Request) -> web.WebSocketResponse:
        room_name = clean_room(request.query.get("room"))
        role = "sim" if request.query.get("role") == "sim" else "client"
        ws = web.WebSocketResponse(heartbeat=20.0, max_msg_size=MAX_BODY_BYTES)
        await ws.prepare(request)

        r = state.get_room(room_name)
        client_id = 0
        if role == "sim":
            r.pyduck_sims.add(ws)
        else:
            client_id = r.next_client_id
            r.next_client_id += 1
            r.pyduck_clients[client_id] = ws
        await state.broadcast_pyduck_peers(room_name)

        try:
            async for msg in ws:
                if role == "client":
                    if msg.type != WSMsgType.BINARY:
                        continue
                    sim = state.pick_pyduck_sim(r)
                    if sim is None:
                        continue
                    wrapped = struct.pack("<I", client_id) + bytes(msg.data)
                    try:
                        await sim.send_bytes(wrapped)
                    except Exception:
                        pass
                else:
                    if msg.type == WSMsgType.BINARY and len(msg.data) >= 4:
                        target_id = struct.unpack_from("<I", msg.data, 0)[0]
                        target = r.pyduck_clients.get(target_id)
                        if target is not None and not target.closed:
                            try:
                                await target.send_bytes(msg.data[4:])
                            except Exception:
                                pass
                    elif msg.type == WSMsgType.TEXT:
                        try:
                            data = json.loads(msg.data)
                        except ValueError:
                            continue
                        if (
                            isinstance(data, dict)
                            and data.get("type") == "http_rpc_resp"
                            and isinstance(data.get("id"), str)
                        ):
                            fut = r.pending_rpc.pop(data["id"], None)
                            if fut is not None and not fut.done():
                                status = int(data.get("status", 200))
                                body = data.get("body") if isinstance(data.get("body"), dict) else {}
                                fut.set_result((status, body))
        finally:
            if role == "sim":
                r.pyduck_sims.discard(ws)
                if not r.pyduck_sims:
                    for rpc_id in list(r.pending_rpc):
                        fut = r.pending_rpc.pop(rpc_id, None)
                        if fut is not None and not fut.done():
                            fut.set_exception(RuntimeError("网页仿真器已断开连接"))
            else:
                r.pyduck_clients.pop(client_id, None)
            await state.broadcast_pyduck_peers(room_name)
        return ws

    async def handle_sim_info(request: web.Request) -> web.Response:
        room_name = clean_room(request.headers.get("X-MiniDuck-Room") or request.query.get("room"))
        r = state.rooms.get(room_name)
        sims = len(r.pyduck_sims) if r else 0
        clients = len(r.pyduck_clients) if r else 0
        return web.json_response(
            {
                "ok": True,
                "mode": "sim",
                "room": room_name,
                "sim_connected": sims > 0,
                "sims": sims,
                "pyduck_clients": clients,
                "ws_path": f"/ws/pyduck?room={room_name}",
            },
            headers={"Cache-Control": "no-store"},
        )

    async def handle_firmware_http(request: web.Request) -> web.Response:
        room_name = clean_room(request.headers.get("X-MiniDuck-Room") or request.query.get("room"))
        r = state.rooms.get(room_name)
        sim = state.pick_pyduck_sim(r) if r else None
        if sim is None or r is None:
            return web.json_response(
                {
                    "ok": False,
                    "message": f"网页仿真器页面尚未打开（room={room_name}），请先在浏览器打开仿真台页面",
                },
                status=503,
                headers={"Cache-Control": "no-store"},
            )

        body_bytes = await request.read()
        rpc_id = state.next_rpc_id()
        loop = asyncio.get_running_loop()
        fut: asyncio.Future[tuple[int, dict[str, Any]]] = loop.create_future()
        r.pending_rpc[rpc_id] = fut

        rpc_msg: dict[str, Any] = {
            "type": "http_rpc",
            "id": rpc_id,
            "method": request.method.upper(),
            "path": request.path,
            "query": dict(request.query),
            "headers": {k.lower(): v for k, v in request.headers.items()},
        }
        if body_bytes:
            rpc_msg["bodyBase64"] = base64.b64encode(body_bytes).decode("ascii")

        try:
            await sim.send_str(json.dumps(rpc_msg))
            status, body = await asyncio.wait_for(fut, timeout=RPC_TIMEOUT_S)
            return web.json_response(body, status=status, headers={"Cache-Control": "no-store"})
        except TimeoutError:
            r.pending_rpc.pop(rpc_id, None)
            return web.json_response(
                {"ok": False, "message": "网页仿真器响应 HTTP RPC 超时"},
                status=502,
                headers={"Cache-Control": "no-store"},
            )
        except Exception as exc:
            r.pending_rpc.pop(rpc_id, None)
            return web.json_response(
                {"ok": False, "message": str(exc)},
                status=502,
                headers={"Cache-Control": "no-store"},
            )

    async def handle_static(request: web.Request) -> web.StreamResponse:
        rel = request.path
        if rel in ("", "/"):
            rel = "/index.html"
        elif rel in ("/remote", "/remote/"):
            rel = "/remote.html"
        elif rel in ("/dance", "/dance/"):
            rel = "/dance.html"

        target = (state.dist_dir / rel.lstrip("/")).resolve()
        try:
            target.relative_to(state.dist_dir)
        except ValueError:
            return web.Response(status=403, text="Forbidden")

        if not target.is_file():
            return web.Response(status=404, text="Not Found")

        ext = target.suffix.lower()
        ctype = EXTRA_MIME.get(ext) or mimetypes.guess_type(str(target))[0] or "application/octet-stream"
        cache_ctl = "no-cache" if ext == ".html" else "public, max-age=3600"
        headers = {"Content-Type": ctype, "Cache-Control": cache_ctl}
        if request.method == "HEAD":
            headers["Content-Length"] = str(target.stat().st_size)
            return web.Response(status=200, headers=headers)
        return web.FileResponse(target, headers=headers)

    app.router.add_get("/ws/remote", handle_ws_remote)
    app.router.add_get("/ws/pyduck", handle_ws_pyduck)
    app.router.add_get("/api/sim/info", handle_sim_info)
    for fw_path in FIRMWARE_HTTP_PATHS:
        app.router.add_route("*", fw_path, handle_firmware_http)
    app.router.add_get("/{tail:.*}", handle_static)
    return app


def main() -> None:
    parser = argparse.ArgumentParser(description="MiniDuck 网页实时仿真台与 pyduck 中继服务")
    parser.add_argument("--host", default="0.0.0.0", help="监听地址（默认 0.0.0.0）")
    parser.add_argument("--port", type=int, default=4173, help="监听端口（默认 4173）")
    parser.add_argument("--dist", type=Path, default=DEFAULT_DIST, help="静态产物目录（默认 web_sim/dist）")
    args = parser.parse_args()

    dist_dir = args.dist.resolve()
    if not (dist_dir / "index.html").is_file():
        raise SystemExit(
            f"找不到仿真台静态文件：{dist_dir / 'index.html'}\n"
            "若在开发仓运行，请先执行 cd web_sim && npm install && npm run build。"
        )

    display_host = "127.0.0.1" if args.host in ("0.0.0.0", "::") else args.host
    print(
        f"MiniDuck 网页实时仿真台已启动：http://{display_host}:{args.port}/\n"
        f"  - 浏览器打开上述地址即可看到 3D 小鸭子与 5 联示波器\n"
        f"  - Python 脚本连接：pyduck.Duck.connect(\"sim\")（若改端口传 http://{display_host}:{args.port}/）\n"
        f"  - 静态目录：{dist_dir}",
        flush=True,
    )
    web.run_app(build_app(dist_dir), host=args.host, port=args.port, print=None)


if __name__ == "__main__":
    main()
