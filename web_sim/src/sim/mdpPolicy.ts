/**
 * Bit-exact TypeScript port of firmware/lib/policy/src/policy_int8_blob.c & policy_int8.c.
 *
 * Allows the browser simulator to load, CRC-check, self-test, and execute real MiniDuck
 * `.mdp` (v1 / v2) int8 policy blobs uploaded via `pyduck` (`duck.policy.upload/load/run`).
 */

const POLICY_BLOB_MAGIC = "MDPL";
const POLICY_BLOB_HEADER_BYTES = 128;
const POLICY_INT8_MAX_WIDTH = 512;
const POLICY_INT8_MAX_LAYERS = 8;
const POLICY_BLOB_MAX_TESTS = 4096;

const INT32_MIN = -2147483648n;
const INT32_MAX = 2147483647n;
const MASK_31 = (1n << 31n) - 1n;

export interface MdpLayer {
  inLen: number;
  outCh: number;
  inputOffset: number;
  outputOffset: number;
  weights: Int8Array;
  bias: Int32Array;
  mult: Int32Array;
  shift: Int32Array;
  lut: Int8Array | null;
}

export interface MdpPolicy {
  version: number;
  hardwareId: string;
  slot: string;
  name: string;
  obsDim: number;
  actDim: number;
  numLayers: number;
  numTests: number;
  obsMean: Float32Array;
  obsInvStd: Float32Array;
  inInvScale: number;
  inZeroPlusHalf: number;
  outScale: number;
  outZero: number;
  layers: MdpLayer[];
  testObs: Float32Array;
  testOutQ: Int8Array;
  legsAlpha: number;
  headAlpha: number;
  limitJointTargets: boolean;
}

// IEEE 802.3 CRC-32 table (matches zlib.crc32 & policy_blob_crc32)
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

export function crc32(data: Uint8Array, start = 0, len = data.length - start): number {
  let crc = 0xffffffff;
  const end = start + len;
  for (let i = start; i < end; i++) {
    crc = CRC32_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let end = offset;
  const limit = offset + length;
  while (end < limit && bytes[end] !== 0) end++;
  let out = "";
  for (let i = offset; i < end; i++) {
    out += String.fromCharCode(bytes[i]);
  }
  return out;
}

function align16(n: number): number {
  return (n + 15) & ~15;
}

/**
 * Parse and validate a MiniDuck `.mdp` (v1/v2) binary policy blob.
 * Throws an Error with a clear diagnostic message on any structural or CRC error.
 */
export function parseMdpBlob(blob: Uint8Array): MdpPolicy {
  if (blob.byteLength < POLICY_BLOB_HEADER_BYTES) {
    throw new Error("策略文件比 128 字节文件头还短");
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const magic = readAscii(blob, 0, 4);
  if (magic !== POLICY_BLOB_MAGIC) {
    throw new Error(`不是策略文件（magic=${magic}，期望 MDPL）`);
  }
  const version = view.getUint16(4, true);
  const headerBytes = view.getUint16(6, true);
  if ((version !== 1 && version !== 2) || headerBytes !== POLICY_BLOB_HEADER_BYTES) {
    throw new Error(`策略格式版本 ${version} / 头长 ${headerBytes} 不受支持`);
  }
  const payloadLen = view.getUint32(8, true);
  const expectedCrc = view.getUint32(12, true);
  if (payloadLen > blob.byteLength - POLICY_BLOB_HEADER_BYTES) {
    throw new Error("策略数据区被截断");
  }
  if (payloadLen % 16 !== 0) {
    throw new Error(`策略数据区长度 ${payloadLen} 不是 16 的倍数`);
  }
  const actualCrc = crc32(blob, POLICY_BLOB_HEADER_BYTES, payloadLen);
  if (actualCrc !== expectedCrc) {
    throw new Error(
      `策略 CRC-32 校验失败（头声明 0x${expectedCrc.toString(16)}，实际 0x${actualCrc.toString(16)}）`,
    );
  }

  const hardwareId = readAscii(blob, 16, 24);
  const slot = readAscii(blob, 40, 16);
  const name = readAscii(blob, 56, 16);

  const obsDim = view.getInt32(72, true);
  const actDim = view.getInt32(76, true);
  const numLayers = view.getInt32(80, true);
  const numTests = view.getInt32(84, true);
  const inInvScale = Math.fround(view.getFloat32(88, true));
  const inZeroPlusHalf = Math.fround(view.getFloat32(92, true));
  const outScale = Math.fround(view.getFloat32(96, true));
  const outZero = view.getInt32(100, true);
  const lutMask = view.getUint32(104, true);

  if (
    obsDim < 1 ||
    obsDim > POLICY_INT8_MAX_WIDTH ||
    actDim < 1 ||
    actDim > POLICY_INT8_MAX_WIDTH ||
    numLayers < 1 ||
    numLayers > POLICY_INT8_MAX_LAYERS ||
    numTests < 1 ||
    numTests > POLICY_BLOB_MAX_TESTS ||
    lutMask >>> numLayers !== 0
  ) {
    throw new Error("策略维度或层数越限");
  }

  let cursor = 0;
  const payloadBase = POLICY_BLOB_HEADER_BYTES;
  const take = (byteCount: number): number => {
    const padded = align16(byteCount);
    if (cursor + padded > payloadLen) {
      throw new Error("策略数据块越界");
    }
    const start = payloadBase + cursor;
    cursor += padded;
    return start;
  };

  const readInt32Array = (start: number, count: number): Int32Array => {
    const out = new Int32Array(count);
    for (let i = 0; i < count; i++) out[i] = view.getInt32(start + i * 4, true);
    return out;
  };
  const readFloat32Array = (start: number, count: number): Float32Array => {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = view.getFloat32(start + i * 4, true);
    return out;
  };
  const readInt8Array = (start: number, count: number): Int8Array => {
    const out = new Int8Array(count);
    for (let i = 0; i < count; i++) out[i] = view.getInt8(start + i);
    return out;
  };

  const dimsOff = take(4 * 4 * numLayers);
  const rawDims = readInt32Array(dimsOff, 4 * numLayers);
  const obsMean = readFloat32Array(take(4 * obsDim), obsDim);
  const obsInvStd = readFloat32Array(take(4 * obsDim), obsDim);

  const layers: MdpLayer[] = [];
  for (let l = 0; l < numLayers; l++) {
    const inLen = rawDims[l * 4 + 0];
    const outCh = rawDims[l * 4 + 1];
    const inputOffset = rawDims[l * 4 + 2];
    const outputOffset = rawDims[l * 4 + 3];
    if (
      inLen < 1 ||
      inLen > POLICY_INT8_MAX_WIDTH ||
      outCh < 1 ||
      outCh > POLICY_INT8_MAX_WIDTH ||
      (l === 0 && inLen < obsDim) ||
      (l > 0 && inLen !== layers[l - 1].outCh) ||
      (l === numLayers - 1 && outCh !== actDim)
    ) {
      throw new Error(`第 ${l} 层形状 (${inLen} -> ${outCh}) 非法`);
    }
    const weights = readInt8Array(take(inLen * outCh), inLen * outCh);
    const bias = readInt32Array(take(4 * outCh), outCh);
    const mult = readInt32Array(take(4 * outCh), outCh);
    const shift = readInt32Array(take(4 * outCh), outCh);
    const hasLut = ((lutMask >>> l) & 1) !== 0;
    const lut = hasLut ? readInt8Array(take(256), 256) : null;
    layers.push({ inLen, outCh, inputOffset, outputOffset, weights, bias, mult, shift, lut });
  }

  const testObs = readFloat32Array(take(4 * numTests * obsDim), numTests * obsDim);
  const testOutQ = readInt8Array(take(numTests * actDim), numTests * actDim);

  let legsAlpha = 0.7;
  let headAlpha = 0.5;
  let limitJointTargets = false;
  if (version === 2) {
    const cmdOff = take(16);
    const legs = view.getFloat32(cmdOff, true);
    const head = view.getFloat32(cmdOff + 4, true);
    const limited = view.getUint32(cmdOff + 8, true);
    const reserved = view.getUint32(cmdOff + 12, true);
    if (!(legs > 0 && legs <= 1 && head > 0 && head <= 1) || limited > 1 || reserved !== 0) {
      throw new Error("v2 控制参数块无效");
    }
    legsAlpha = legs;
    headAlpha = head;
    limitJointTargets = limited === 1;
  }

  if (cursor !== payloadLen) {
    throw new Error(`策略数据区末尾多出 ${payloadLen - cursor} 字节`);
  }

  return {
    version,
    hardwareId,
    slot,
    name,
    obsDim,
    actDim,
    numLayers,
    numTests,
    obsMean,
    obsInvStd,
    inInvScale,
    inZeroPlusHalf,
    outScale,
    outZero,
    layers,
    testObs,
    testOutQ,
    legsAlpha,
    headAlpha,
    limitJointTargets,
  };
}

function satRoundDoublingHighMul(a: bigint, b: bigint): bigint {
  if (a === INT32_MIN && b === INT32_MIN) return INT32_MAX;
  const neg = (a < 0n) !== (b < 0n);
  const nudge = neg ? 1n - (1n << 30n) : 1n << 30n;
  const product = a * b + nudge;
  const toAdd = product < 0n ? MASK_31 : 0n;
  return (product + toAdd) >> 31n;
}

function divideByPowerOfTwo(value: bigint, exponent: bigint): bigint {
  if (exponent <= 0n) return value;
  const mask = (1n << exponent) - 1n;
  const remainder = value & mask;
  const result = value >> exponent;
  const threshold = (mask >> 1n) + (result < 0n ? 1n : 0n);
  return remainder > threshold ? result + 1n : result;
}

function multiplyByQuantizedMult(x: number, mult: number, shift: number): number {
  const left = shift > 0 ? BigInt(shift) : 0n;
  const right = shift < 0 ? BigInt(-shift) : 0n;
  const scaled = satRoundDoublingHighMul(BigInt(x) << left, BigInt(mult));
  return Number(divideByPowerOfTwo(scaled, right));
}

/**
 * Run quantized forward pass returning final layer int8 outputs (bit-exact with policy_int8_run_q).
 */
export function runMdpInt8Q(
  policy: MdpPolicy,
  obs: ArrayLike<number>,
  obsOffset = 0,
): Int8Array {
  let bufIn = new Int8Array(POLICY_INT8_MAX_WIDTH);
  let bufOut = new Int8Array(POLICY_INT8_MAX_WIDTH);

  // Input standardization + quantization in float32 (no FMA, matching -ffp-contract=off)
  const inLen0 = policy.layers[0].inLen;
  bufIn.fill(0, 0, inLen0);
  for (let i = 0; i < policy.obsDim; i++) {
    const diff = Math.fround(Math.fround(obs[obsOffset + i]) - policy.obsMean[i]);
    const x = Math.fround(diff * policy.obsInvStd[i]);
    const scaled = Math.fround(x * policy.inInvScale);
    const t = Math.fround(scaled + policy.inZeroPlusHalf);
    const f = Math.floor(t);
    bufIn[i] = f < -128 ? -128 : f > 127 ? 127 : f;
  }

  for (let l = 0; l < policy.numLayers; l++) {
    const layer = policy.layers[l];
    const { inLen, outCh, inputOffset, outputOffset, weights, bias, mult, shift, lut } = layer;
    for (let c = 0; c < outCh; c++) {
      let acc = bias[c];
      const wRow = c * inLen;
      for (let j = 0; j < inLen; j++) {
        acc += (bufIn[j] + inputOffset) * weights[wRow + j];
      }
      let q = multiplyByQuantizedMult(acc, mult[c], shift[c]) + outputOffset;
      if (q < -128) q = -128;
      else if (q > 127) q = 127;
      bufOut[c] = lut ? lut[q + 128] : q;
    }
    const tmp = bufIn;
    bufIn = bufOut;
    bufOut = tmp;
  }

  return bufIn.slice(0, policy.actDim);
}

/**
 * Run quantized policy and dequantize to float32 actions (matching ONNX output).
 */
export function runMdpInt8(policy: MdpPolicy, obs: ArrayLike<number>, outAct?: Float32Array): Float32Array {
  const q = runMdpInt8Q(policy, obs, 0);
  const out = outAct ?? new Float32Array(policy.actDim);
  for (let i = 0; i < policy.actDim; i++) {
    out[i] = Math.fround(policy.outScale * (q[i] - policy.outZero));
  }
  return out;
}

/**
 * Execute embedded firmware self-test vectors; returns mismatch count (0 = bit-exact pass).
 */
export function selftestMdp(policy: MdpPolicy): number {
  let mismatches = 0;
  for (let k = 0; k < policy.numTests; k++) {
    const q = runMdpInt8Q(policy, policy.testObs, k * policy.obsDim);
    const expOff = k * policy.actDim;
    for (let i = 0; i < policy.actDim; i++) {
      if (q[i] !== policy.testOutQ[expOff + i]) mismatches++;
    }
  }
  return mismatches;
}
