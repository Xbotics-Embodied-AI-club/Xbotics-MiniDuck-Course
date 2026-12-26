import { ACT_DIM } from "../sim/types";
import { fetchBytesWithProgress } from "./kinematics";
import {
  BODY_STRIDE,
  EMOTION_STRIDE,
  type BodyClipMeta,
  type DanceManifest,
  type EmotionClipData,
  type EmotionClipMeta,
  type MotionClipData,
  ROLL_LEAD_IN_ID,
} from "./types";

export interface LoadedDanceLibrary {
  manifest: DanceManifest;
  bodyMetas: BodyClipMeta[];
  emotionMetas: EmotionClipMeta[];
  bodyMetaMap: Map<string, BodyClipMeta>;
  bodyDataMap: Map<string, MotionClipData>;
  emotionMetaMap: Map<string, EmotionClipMeta>;
  emotionDataMap: Map<string, EmotionClipData>;
}

function unpackBodyClip(meta: Pick<BodyClipMeta, "id" | "frames" | "byteOffset">, buffer: ArrayBuffer): MotionClipData {
  const flat = new Float32Array(buffer, meta.byteOffset, meta.frames * BODY_STRIDE);
  const T = meta.frames;
  const rootPos = new Float32Array(T * 3);
  const rootQuat = new Float32Array(T * 4);
  const rootLinVel = new Float32Array(T * 3);
  const rootAngVel = new Float32Array(T * 3);
  const jointPos = new Float32Array(T * ACT_DIM);
  const jointVel = new Float32Array(T * ACT_DIM);

  for (let i = 0; i < T; i++) {
    const b = i * BODY_STRIDE;
    rootPos[i * 3] = flat[b];
    rootPos[i * 3 + 1] = flat[b + 1];
    rootPos[i * 3 + 2] = flat[b + 2];

    rootQuat[i * 4] = flat[b + 3];
    rootQuat[i * 4 + 1] = flat[b + 4];
    rootQuat[i * 4 + 2] = flat[b + 5];
    rootQuat[i * 4 + 3] = flat[b + 6];

    rootLinVel[i * 3] = flat[b + 7];
    rootLinVel[i * 3 + 1] = flat[b + 8];
    rootLinVel[i * 3 + 2] = flat[b + 9];

    rootAngVel[i * 3] = flat[b + 10];
    rootAngVel[i * 3 + 1] = flat[b + 11];
    rootAngVel[i * 3 + 2] = flat[b + 12];

    for (let j = 0; j < ACT_DIM; j++) {
      jointPos[i * ACT_DIM + j] = flat[b + 13 + j];
      jointVel[i * ACT_DIM + j] = flat[b + 27 + j];
    }
  }

  return { id: meta.id, frames: T, rootPos, rootQuat, rootLinVel, rootAngVel, jointPos, jointVel };
}

function unpackEmotionClip(meta: EmotionClipMeta, buffer: ArrayBuffer): EmotionClipData {
  const view = new Float32Array(buffer, meta.byteOffset, meta.frames * EMOTION_STRIDE);
  const headDelta = new Float32Array(view.length);
  headDelta.set(view);
  return { id: meta.id, frames: meta.frames, headDelta };
}

export async function loadDanceLibrary(
  onProgress?: (loadedBytes: number, totalBytes: number) => void,
): Promise<LoadedDanceLibrary> {
  const base = new URL("./", window.location.href);
  const manifestBytes = await fetchBytesWithProgress(
    new URL("miniduck/dance/manifest.json", base).href,
    { cache: "no-cache" },
  );
  const manifest = JSON.parse(new TextDecoder().decode(manifestBytes)) as DanceManifest;
  const binUrl = new URL(`miniduck/${manifest.binary}`, base);
  binUrl.searchParams.set("v", String(manifest.totalBytes));
  const binBytes = await fetchBytesWithProgress(binUrl.href, {
    cache: "no-cache",
    expectedBytes: manifest.totalBytes,
    onProgress,
  });
  const buf = binBytes.buffer.slice(binBytes.byteOffset, binBytes.byteOffset + binBytes.byteLength) as ArrayBuffer;

  const bodyMetaMap = new Map<string, BodyClipMeta>();
  const bodyDataMap = new Map<string, MotionClipData>();
  for (const m of manifest.bodyClips) {
    bodyMetaMap.set(m.id, m);
    bodyDataMap.set(m.id, unpackBodyClip(m, buf));
  }
  if (manifest.rollLeadIn) bodyDataMap.set(ROLL_LEAD_IN_ID, unpackBodyClip(manifest.rollLeadIn, buf));

  const emotionMetaMap = new Map<string, EmotionClipMeta>();
  const emotionDataMap = new Map<string, EmotionClipData>();
  for (const m of manifest.emotionClips) {
    emotionMetaMap.set(m.id, m);
    emotionDataMap.set(m.id, unpackEmotionClip(m, buf));
  }

  return {
    manifest,
    bodyMetas: manifest.bodyClips,
    emotionMetas: manifest.emotionClips,
    bodyMetaMap,
    bodyDataMap,
    emotionMetaMap,
    emotionDataMap,
  };
}
