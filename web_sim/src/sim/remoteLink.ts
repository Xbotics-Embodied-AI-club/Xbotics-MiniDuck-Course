import type { RobotStateMode, SoundTag } from "./types";

export interface RemoteCmdPacket {
  type: "cmd";
  vx: number;
  vy: number;
  wz: number;
  headPitch: number;
  headYaw: number;
  sit?: boolean;
  mouth?: boolean;
  skill?: string | null;
  hardStop?: boolean;
  limpOp?: "limp" | "start" | null;
  sound?: SoundTag | null;
}

export interface RemoteStatusPacket {
  type: "status";
  state: RobotStateMode;
  activeSlot: string;
  activeLabel: string;
  busVoltage: number;
  mouthOpen: boolean;
  sitting: boolean;
  limp: boolean;
  eulerDeg: [number, number];
}

export interface RemotePeersPacket {
  type: "peers";
  sims: number;
  controllers: number;
}

export type RemoteWireMessage = RemoteCmdPacket | RemoteStatusPacket | RemotePeersPacket;

export function getRoomFromUrl(): string {
  const params = new URLSearchParams(window.location.search);
  const raw = (params.get("room") ?? "default").trim();
  const clean = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 24);
  return clean || "default";
}

export function buildRemotePageUrl(room: string): string {
  const url = new URL("./remote.html", window.location.href);
  if (room && room !== "default") {
    url.searchParams.set("room", room);
  }
  return url.toString();
}

export function buildRemoteWsUrl(role: "sim" | "controller", room: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const basePath = window.location.pathname.replace(/[^/]*$/, "");
  const wsPath = `${basePath}ws/remote`.replace(/\/{2,}/g, "/");
  return `${proto}//${window.location.host}${wsPath}?role=${role}&room=${encodeURIComponent(room)}`;
}

export function buildPyduckSimWsUrl(room: string): string {
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  const basePath = window.location.pathname.replace(/[^/]*$/, "");
  const wsPath = `${basePath}ws/pyduck`.replace(/\/{2,}/g, "/");
  return `${proto}//${window.location.host}${wsPath}?role=sim&room=${encodeURIComponent(room)}`;
}

export function buildSimInfoUrl(
  room: string,
  loc: Pick<Location, "origin" | "pathname"> = window.location,
): string {
  const basePath = loc.pathname.replace(/[^/]*$/, "");
  const apiPath = `${basePath}api/sim/info`.replace(/\/{2,}/g, "/");
  return `${loc.origin}${apiPath}?room=${encodeURIComponent(room)}`;
}

export async function probeRelaySupport(
  room: string,
  fetchImpl: typeof fetch = window.fetch.bind(window),
  loc: Pick<Location, "origin" | "pathname" | "protocol"> = window.location,
): Promise<boolean> {
  if (loc.protocol !== "http:" && loc.protocol !== "https:") return false;
  const url = buildSimInfoUrl(room, loc);
  const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 2500) : null;
  try {
    const resp = await fetchImpl(url, {
      method: "GET",
      cache: "no-store",
      signal: ctrl?.signal,
    });
    if (!resp.ok) return false;
    const data = (await resp.json()) as { ok?: unknown; mode?: unknown } | null;
    return Boolean(data && data.ok === true && data.mode === "sim");
  } catch {
    return false;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
