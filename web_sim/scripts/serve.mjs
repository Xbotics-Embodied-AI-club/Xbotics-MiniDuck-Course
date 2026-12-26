#!/usr/bin/env node
/**
 * Zero-dependency static file server + WebSocket room relay for MiniDuck Web Sim.
 *
 * - Serves the pure static Vite build (`dist/`).
 * - Relays `/ws/remote?room=<id>&role=sim|controller` JSON text messages between desktop
 *   3D simulator and mobile phone remote pages (`remote.html`).
 * - Relays `/ws/pyduck?room=<id>&role=sim|client` raw firmware binary frames (4B clientId
 *   muxed on the sim side) and HTTP firmware REST endpoints (`/fs`, `/fs/upload`, `/fs/delete`,
 *   `/fs/restore`, `/reboot`, `/status`, `/play`) plus `/api/sim/info` discovery so `pyduck`
 *   scripts can connect seamlessly via `Duck.connect("sim")`.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const defaultDist = path.resolve(__dirname, "../dist");

function parseArg(flag, fallback) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

const HOST = parseArg("--host", "0.0.0.0");
const PORT = Number(parseArg("--port", "4173"));
const DIST_DIR = path.resolve(parseArg("--dist", defaultDist));
const MAX_WS_BUF = 4 * 1024 * 1024;
const MAX_HTTP_BODY = 4 * 1024 * 1024;

const MIME = {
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
};

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function sendWsText(client, text) {
  if (!client.alive || client.socket.destroyed) return;
  try {
    client.socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
  } catch {
    client.alive = false;
  }
}

function sendWsBinary(client, buf) {
  if (!client.alive || client.socket.destroyed) return;
  try {
    client.socket.write(encodeWsFrame(0x2, buf));
  } catch {
    client.alive = false;
  }
}

function cleanRoomName(raw) {
  return String(raw || "default")
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 24) || "default";
}

const rooms = new Map();
let globalRpcSeq = 1;

function getRoom(name) {
  let r = rooms.get(name);
  if (!r) {
    r = {
      sims: new Set(),
      controllers: new Set(),
      pyduckSims: new Set(),
      pyduckClients: new Map(), // clientId -> client
      nextClientId: 1,
      pendingRpc: new Map(), // id -> { resolve, reject, timer }
    };
    rooms.set(name, r);
  }
  return r;
}

function pruneRoomIfEmpty(roomName) {
  const r = rooms.get(roomName);
  if (!r) return;
  if (
    r.sims.size === 0 &&
    r.controllers.size === 0 &&
    r.pyduckSims.size === 0 &&
    r.pyduckClients.size === 0 &&
    r.pendingRpc.size === 0
  ) {
    rooms.delete(roomName);
  }
}

function broadcastRemotePeers(roomName) {
  const r = rooms.get(roomName);
  if (!r) return;
  const msg = JSON.stringify({
    type: "peers",
    sims: r.sims.size,
    controllers: r.controllers.size,
  });
  for (const s of r.sims) sendWsText(s, msg);
  for (const c of r.controllers) sendWsText(c, msg);
  pruneRoomIfEmpty(roomName);
}

function broadcastPyduckPeers(roomName) {
  const r = rooms.get(roomName);
  if (!r) return;
  const msg = JSON.stringify({
    type: "pyduck_peers",
    clients: r.pyduckClients.size,
    sims: r.pyduckSims.size,
  });
  for (const s of r.pyduckSims) sendWsText(s, msg);
  pruneRoomIfEmpty(roomName);
}

function pickPyduckSim(room) {
  for (const s of room.pyduckSims) {
    if (s.alive && !s.socket.destroyed) return s;
  }
  return null;
}

function createWsReader(client, onMessage, onClose) {
  let fragOpcode = 0;
  let fragChunks = [];

  client.socket.on("data", (chunk) => {
    client.buf = Buffer.concat([client.buf, chunk]);
    if (client.buf.length > MAX_WS_BUF) {
      client.socket.destroy();
      onClose();
      return;
    }
    while (client.buf.length >= 2) {
      const b0 = client.buf[0];
      const b1 = client.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;
      if (payloadLen === 126) {
        if (client.buf.length < 4) break;
        payloadLen = client.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buf.length < 10) break;
        payloadLen = Number(client.buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (client.buf.length < offset + maskLen + payloadLen) break;

      const maskKey = masked ? client.buf.subarray(offset, offset + 4) : null;
      const payload = Buffer.from(
        client.buf.subarray(offset + maskLen, offset + maskLen + payloadLen),
      );
      client.buf = client.buf.subarray(offset + maskLen + payloadLen);

      if (maskKey) {
        for (let i = 0; i < payload.length; i++) {
          payload[i] ^= maskKey[i & 3];
        }
      }

      if (opcode === 0x8) {
        try {
          client.socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
        } catch {
          // Ignore
        }
        client.socket.end();
        onClose();
        return;
      }
      if (opcode === 0x9) {
        try {
          client.socket.write(encodeWsFrame(0xa, payload));
        } catch {
          // Ignore
        }
        continue;
      }
      if (opcode === 0xa) {
        continue;
      }

      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) {
          onMessage(opcode, payload);
        } else {
          fragOpcode = opcode;
          fragChunks = [payload];
        }
      } else if (opcode === 0x0 && fragOpcode !== 0) {
        fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(fragChunks);
          const op = fragOpcode;
          fragOpcode = 0;
          fragChunks = [];
          onMessage(op, full);
        }
      }
    }
  });

  client.socket.on("close", onClose);
  client.socket.on("error", onClose);
}

function attachRemoteWsClient(socket, roomName, role) {
  const client = { socket, roomName, role, alive: true, buf: Buffer.alloc(0) };
  const r = getRoom(roomName);
  if (role === "sim") r.sims.add(client);
  else r.controllers.add(client);
  broadcastRemotePeers(roomName);

  const cleanup = () => {
    if (!client.alive) return;
    client.alive = false;
    r.sims.delete(client);
    r.controllers.delete(client);
    broadcastRemotePeers(roomName);
  };

  createWsReader(
    client,
    (opcode, payload) => {
      if (opcode === 0x1) {
        const text = payload.toString("utf8");
        const targets = role === "controller" ? r.sims : r.controllers;
        for (const t of targets) sendWsText(t, text);
      }
    },
    cleanup,
  );
}

function attachPyduckWsClient(socket, roomName, role) {
  const r = getRoom(roomName);
  const clientId = role === "client" ? r.nextClientId++ : 0;
  const client = { socket, roomName, role, clientId, alive: true, buf: Buffer.alloc(0) };

  if (role === "sim") {
    r.pyduckSims.add(client);
  } else {
    r.pyduckClients.set(clientId, client);
  }
  broadcastPyduckPeers(roomName);

  const cleanup = () => {
    if (!client.alive) return;
    client.alive = false;
    if (role === "sim") {
      r.pyduckSims.delete(client);
      if (r.pyduckSims.size === 0) {
        for (const [id, pending] of r.pendingRpc.entries()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("网页仿真器已断开连接"));
          r.pendingRpc.delete(id);
        }
      }
    } else {
      r.pyduckClients.delete(clientId);
    }
    broadcastPyduckPeers(roomName);
  };

  createWsReader(
    client,
    (opcode, payload) => {
      if (role === "client") {
        if (opcode !== 0x2) return;
        const sim = pickPyduckSim(r);
        if (!sim) return;
        const wrapped = Buffer.allocUnsafe(4 + payload.length);
        wrapped.writeUInt32LE(clientId, 0);
        payload.copy(wrapped, 4);
        sendWsBinary(sim, wrapped);
      } else {
        // role === "sim"
        if (opcode === 0x2 && payload.length >= 4) {
          const targetId = payload.readUInt32LE(0);
          const reply = payload.subarray(4);
          const target = r.pyduckClients.get(targetId);
          if (target) sendWsBinary(target, reply);
        } else if (opcode === 0x1) {
          try {
            const msg = JSON.parse(payload.toString("utf8"));
            if (msg && msg.type === "http_rpc_resp" && typeof msg.id === "string") {
              const pending = r.pendingRpc.get(msg.id);
              if (pending) {
                clearTimeout(pending.timer);
                r.pendingRpc.delete(msg.id);
                pending.resolve({
                  status: Number(msg.status) || 200,
                  body: msg.body && typeof msg.body === "object" ? msg.body : {},
                });
              }
            }
          } catch {
            // Ignore malformed JSON from sim
          }
        }
      }
    },
    cleanup,
  );
}

function sendJson(res, status, obj) {
  const data = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": data.length,
    "Cache-Control": "no-store",
  });
  res.end(data);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_HTTP_BODY) {
        reject(new Error("请求体超过 4 MB 上限"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

const FIRMWARE_HTTP_PATHS = new Set([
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
]);

function proxyFirmwareHttp(req, res, urlObj) {
  const roomName = cleanRoomName(
    req.headers["x-miniduck-room"] || urlObj.searchParams.get("room") || "default",
  );
  const r = rooms.get(roomName);
  const sim = r ? pickPyduckSim(r) : null;
  if (!sim) {
    sendJson(res, 503, {
      ok: false,
      message: `网页仿真器页面尚未打开（room=${roomName}），请先在浏览器打开仿真台页面`,
    });
    return;
  }

  readRequestBody(req)
    .then((bodyBuf) => {
      const rpcId = `rpc-${globalRpcSeq++}`;
      const query = {};
      for (const [k, v] of urlObj.searchParams.entries()) query[k] = v;
      const headers = {};
      for (const [k, v] of Object.entries(req.headers)) {
        if (typeof v === "string") headers[k.toLowerCase()] = v;
      }

      const promise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          r.pendingRpc.delete(rpcId);
          reject(new Error("网页仿真器响应 HTTP RPC 超时"));
        }, 15000);
        r.pendingRpc.set(rpcId, { resolve, reject, timer });
      });

      sendWsText(
        sim,
        JSON.stringify({
          type: "http_rpc",
          id: rpcId,
          method: req.method || "GET",
          path: urlObj.pathname,
          query,
          headers,
          bodyBase64: bodyBuf.length > 0 ? bodyBuf.toString("base64") : undefined,
        }),
      );

      return promise;
    })
    .then((resp) => {
      sendJson(res, resp.status, resp.body);
    })
    .catch((err) => {
      sendJson(res, 502, { ok: false, message: err.message || String(err) });
    });
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const rawPath = decodeURIComponent(urlObj.pathname);

  // Simulator discovery & health endpoint for `pyduck.Duck.connect("sim")`
  if (rawPath === "/api/sim/info" && (req.method === "GET" || req.method === "HEAD")) {
    const roomName = cleanRoomName(
      req.headers["x-miniduck-room"] || urlObj.searchParams.get("room") || "default",
    );
    const r = rooms.get(roomName);
    const sims = r ? r.pyduckSims.size : 0;
    const pyduckClients = r ? r.pyduckClients.size : 0;
    sendJson(res, 200, {
      ok: true,
      mode: "sim",
      room: roomName,
      sim_connected: sims > 0,
      sims,
      pyduck_clients: pyduckClients,
      ws_path: `/ws/pyduck?room=${encodeURIComponent(roomName)}`,
    });
    return;
  }

  // Firmware-compatible REST API proxied to the active browser simulator
  if (FIRMWARE_HTTP_PATHS.has(rawPath)) {
    proxyFirmwareHttp(req, res, urlObj);
    return;
  }

  let reqPath = rawPath;
  if (reqPath === "/" || reqPath === "") reqPath = "/index.html";
  if (reqPath === "/remote" || reqPath === "/remote/") reqPath = "/remote.html";
  if (reqPath === "/dance" || reqPath === "/dance/") reqPath = "/dance.html";

  const resolved = path.resolve(DIST_DIR, "." + reqPath);
  if (!resolved.startsWith(DIST_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.stat(resolved, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const mime = MIME[ext] || "application/octet-stream";
    const isHtml = ext === ".html";
    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Length": stat.size,
      "Cache-Control": isHtml ? "no-cache" : "public, max-age=3600",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(resolved).pipe(res);
  });
});

server.on("upgrade", (req, socket) => {
  const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const isRemote = urlObj.pathname.endsWith("/ws/remote");
  const isPyduck = urlObj.pathname.endsWith("/ws/pyduck");
  if (!isRemote && !isPyduck) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.destroy();
    return;
  }
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
    socket.destroy();
    return;
  }
  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
  );
  const room = cleanRoomName(urlObj.searchParams.get("room") || "default");
  if (isRemote) {
    const role = urlObj.searchParams.get("role") === "sim" ? "sim" : "controller";
    attachRemoteWsClient(socket, room, role);
  } else {
    const role = urlObj.searchParams.get("role") === "sim" ? "sim" : "client";
    attachPyduckWsClient(socket, room, role);
  }
});

setInterval(() => {
  const ping = encodeWsFrame(0x9, Buffer.alloc(0));
  for (const r of rooms.values()) {
    const all = [
      ...r.sims,
      ...r.controllers,
      ...r.pyduckSims,
      ...r.pyduckClients.values(),
    ];
    for (const c of all) {
      if (c.alive && !c.socket.destroyed) {
        try {
          c.socket.write(ping);
        } catch {
          c.alive = false;
        }
      }
    }
  }
}, 20000).unref();

server.listen(PORT, HOST, () => {
  console.log(
    `MiniDuck Web Sim + Phone Remote & pyduck Bridge listening on http://${HOST}:${PORT} (dist=${DIST_DIR})`,
  );
});
