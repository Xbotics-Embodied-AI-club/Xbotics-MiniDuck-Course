/**
 * Pure TypeScript NumPy `.npy` (format v1.0, little-endian float32) and
 * uncompressed ZIP `.npz` serializer with zero external dependencies.
 *
 * Output archives load directly with Python `numpy.load()` and match
 * `miniduck_sim/motions.py` (`FIELDS`) bit-for-bit.
 */
import { ACT_DIM } from "../sim/types";
import type { CompiledTrajectory } from "./types";

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** Serialize a Float32Array into a standard NumPy v1.0 `.npy` binary buffer. */
export function encodeNpyFloat32(data: Float32Array, shape: readonly number[]): Uint8Array {
  const expected = shape.reduce((a, b) => a * b, 1);
  if (data.length !== expected) {
    throw new Error(`NPY shape ${JSON.stringify(shape)} expects ${expected} floats, got ${data.length}`);
  }
  const shapeStr = shape.length === 1 ? `(${shape[0]},)` : `(${shape.join(", ")})`;
  const dict = `{'descr': '<f4', 'fortran_order': False, 'shape': ${shapeStr}, }`;
  const encoder = new TextEncoder();
  const dictBytes = encoder.encode(dict);
  // Header length = 10 bytes preamble (magic 6 + ver 2 + header_len 2) + dict + padding + '\n'
  const unpadded = 10 + dictBytes.length + 1;
  const padLen = (64 - (unpadded % 64)) % 64;
  const headerLen = dictBytes.length + padLen + 1;
  const payloadBytes = data.byteLength;
  const out = new Uint8Array(10 + headerLen + payloadBytes);

  // Magic: \x93NUMPY v1.0
  out[0] = 0x93;
  out[1] = 0x4e; // N
  out[2] = 0x55; // U
  out[3] = 0x4d; // M
  out[4] = 0x50; // P
  out[5] = 0x59; // Y
  out[6] = 0x01;
  out[7] = 0x00;
  out[8] = headerLen & 0xff;
  out[9] = (headerLen >>> 8) & 0xff;
  out.set(dictBytes, 10);
  for (let i = 0; i < padLen; i++) out[10 + dictBytes.length + i] = 0x20;
  out[10 + dictBytes.length + padLen] = 0x0a;

  // Copy little-endian float32 payload safely regardless of host endianness.
  const view = new DataView(out.buffer, out.byteOffset + 10 + headerLen, payloadBytes);
  for (let i = 0; i < data.length; i++) {
    view.setFloat32(i * 4, data[i], true);
  }
  return out;
}

export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/** Pack entries into a standard uncompressed (STORE method = 0) ZIP archive. */
export function buildZipStore(entries: readonly ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const encodedNames = entries.map((e) => encoder.encode(e.name));
  const crcs = entries.map((e) => crc32(e.data));

  let localTotal = 0;
  let centralTotal = 0;
  for (let i = 0; i < entries.length; i++) {
    localTotal += 30 + encodedNames[i].length + entries[i].data.length;
    centralTotal += 46 + encodedNames[i].length;
  }

  const totalSize = localTotal + centralTotal + 22;
  const out = new Uint8Array(totalSize);
  const dv = new DataView(out.buffer);
  const localOffsets: number[] = [];

  let cursor = 0;
  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encodedNames[i];
    const data = entries[i].data;
    localOffsets.push(cursor);

    // Local file header signature
    dv.setUint32(cursor, 0x04034b50, true);
    dv.setUint16(cursor + 4, 20, true); // version needed
    dv.setUint16(cursor + 6, 0, true); // flags
    dv.setUint16(cursor + 8, 0, true); // compression: STORE
    dv.setUint16(cursor + 10, 0, true); // mod time
    dv.setUint16(cursor + 12, 0x21, true); // mod date
    dv.setUint32(cursor + 14, crcs[i], true);
    dv.setUint32(cursor + 18, data.length, true);
    dv.setUint32(cursor + 22, data.length, true);
    dv.setUint16(cursor + 26, nameBytes.length, true);
    dv.setUint16(cursor + 28, 0, true); // extra len
    cursor += 30;
    out.set(nameBytes, cursor);
    cursor += nameBytes.length;
    out.set(data, cursor);
    cursor += data.length;
  }

  const centralStart = cursor;
  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encodedNames[i];
    const data = entries[i].data;

    dv.setUint32(cursor, 0x02014b50, true);
    dv.setUint16(cursor + 4, 20, true); // version made by
    dv.setUint16(cursor + 6, 20, true); // version needed
    dv.setUint16(cursor + 8, 0, true);
    dv.setUint16(cursor + 10, 0, true); // STORE
    dv.setUint16(cursor + 12, 0, true);
    dv.setUint16(cursor + 14, 0x21, true);
    dv.setUint32(cursor + 16, crcs[i], true);
    dv.setUint32(cursor + 20, data.length, true);
    dv.setUint32(cursor + 24, data.length, true);
    dv.setUint16(cursor + 28, nameBytes.length, true);
    dv.setUint16(cursor + 30, 0, true);
    dv.setUint16(cursor + 32, 0, true);
    dv.setUint16(cursor + 34, 0, true);
    dv.setUint16(cursor + 36, 0, true);
    dv.setUint32(cursor + 38, 0, true);
    dv.setUint32(cursor + 42, localOffsets[i], true);
    cursor += 46;
    out.set(nameBytes, cursor);
    cursor += nameBytes.length;
  }

  const centralSize = cursor - centralStart;
  // End of central directory record
  dv.setUint32(cursor, 0x06054b50, true);
  dv.setUint16(cursor + 4, 0, true);
  dv.setUint16(cursor + 6, 0, true);
  dv.setUint16(cursor + 8, entries.length, true);
  dv.setUint16(cursor + 10, entries.length, true);
  dv.setUint32(cursor + 12, centralSize, true);
  dv.setUint32(cursor + 16, centralStart, true);
  dv.setUint16(cursor + 20, 0, true);
  return out;
}

/**
 * Serialize a compiled 50 Hz MiniDuck dance trajectory directly into a standard
 * SuperMimic `.npz` file containing all 6 canonical `MotionLib` fields plus `beak_pos`.
 */
export function serializeTrajectoryToNpz(traj: CompiledTrajectory): Uint8Array {
  const T = traj.frames;
  const entries: ZipEntry[] = [
    { name: "root_pos.npy", data: encodeNpyFloat32(traj.rootPos, [T, 3]) },
    { name: "root_quat.npy", data: encodeNpyFloat32(traj.rootQuat, [T, 4]) },
    { name: "root_lin_vel.npy", data: encodeNpyFloat32(traj.rootLinVel, [T, 3]) },
    { name: "root_ang_vel.npy", data: encodeNpyFloat32(traj.rootAngVel, [T, 3]) },
    { name: "joint_pos.npy", data: encodeNpyFloat32(traj.jointPos, [T, ACT_DIM]) },
    { name: "joint_vel.npy", data: encodeNpyFloat32(traj.jointVel, [T, ACT_DIM]) },
    { name: "beak_pos.npy", data: encodeNpyFloat32(traj.beakPos, [T]) },
  ];
  return buildZipStore(entries);
}
