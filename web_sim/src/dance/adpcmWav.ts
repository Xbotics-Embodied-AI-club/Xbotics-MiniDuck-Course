/**
 * Music files the robot can play: 16 kHz mono 4-bit IMA ADPCM in a WAV container, 8 KB per second.
 *
 * The board decodes them with firmware/lib/voice/src/playback/{wav_file,ima_adpcm}.c. The same encoder exists twice
 * more: in firmware/tools/assets.py for the desktop and in the robot's own upload page (page_files.h). All three write
 * the same bytes for the same samples; tests/boardMusic.test.ts and firmware/test/test_wav hold them to it.
 */
export const BOARD_RATE = 16000;
/** Largest music file the board takes (`ASSET_MUSIC_MAX_BYTES`): it has to fit into free memory while the duck dances. */
export const MUSIC_MAX_BYTES = 512 * 1024;

const BLOCK_BYTES = 256;
const BLOCK_SAMPLES = (BLOCK_BYTES - 4) * 2 + 1;
const HEADER_BYTES = 60;

const STEP = new Int16Array([
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118,
  130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449, 494, 544, 598, 658, 724, 796, 876, 963, 1060,
  1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132,
  7845, 8630, 9493, 10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
]);
const INDEX_ADJUST = [-1, -1, -1, -1, 2, 4, 6, 8];

function dataBytes(samples: number): number {
  const rest = samples % BLOCK_SAMPLES;
  return Math.floor(samples / BLOCK_SAMPLES) * BLOCK_BYTES + (rest > 0 ? 4 + (rest >> 1) : 0);
}

/** Size of the file `encodeAdpcmWav` makes from this many samples. */
export function adpcmWavBytes(samples: number): number {
  const data = dataBytes(samples);
  return HEADER_BYTES + data + (data & 1);
}

/** Most samples that still fit into `MUSIC_MAX_BYTES`, about 64 s. */
export const MUSIC_MAX_SAMPLES = Math.floor((MUSIC_MAX_BYTES - HEADER_BYTES) / BLOCK_BYTES) * BLOCK_SAMPLES;

/** 16 kHz mono samples → a complete board-ready WAV file. */
export function encodeAdpcmWav(pcm: Int16Array): Uint8Array {
  const out = new Uint8Array(adpcmWavBytes(pcm.length));
  const dv = new DataView(out.buffer);
  const tag = (at: number, text: string) => {
    for (let i = 0; i < 4; i++) out[at + i] = text.charCodeAt(i);
  };
  tag(0, "RIFF");
  dv.setUint32(4, out.length - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  dv.setUint32(16, 20, true);
  dv.setUint16(20, 0x11, true); // IMA ADPCM
  dv.setUint16(22, 1, true);
  dv.setUint32(24, BOARD_RATE, true);
  dv.setUint32(28, Math.floor((BOARD_RATE * BLOCK_BYTES) / BLOCK_SAMPLES), true);
  dv.setUint16(32, BLOCK_BYTES, true);
  dv.setUint16(34, 4, true);
  dv.setUint16(36, 2, true); // size of the extension, which is the next field
  dv.setUint16(38, BLOCK_SAMPLES, true);
  tag(40, "fact"); // exact number of samples: the last block may be padded by one
  dv.setUint32(44, 4, true);
  dv.setUint32(48, pcm.length, true);
  tag(52, "data");
  dv.setUint32(56, dataBytes(pcm.length), true);

  let at = HEADER_BYTES;
  for (let start = 0; start < pcm.length; start += BLOCK_SAMPLES) {
    const end = Math.min(pcm.length, start + BLOCK_SAMPLES);
    let pred = pcm[start];
    let index = 0;
    // Start with a step that matches the first jump: from the smallest one the first few samples could not catch up.
    if (end - start > 1) while (index < 88 && STEP[index] < Math.abs(pcm[start + 1] - pcm[start])) index++;
    dv.setInt16(at, pred, true);
    out[at + 2] = index;
    at += 4;
    for (let i = start + 1; i < end; i++) {
      const step = STEP[index];
      let diff = pcm[i] - pred;
      let code = 0;
      if (diff < 0) {
        code = 8;
        diff = -diff;
      }
      // `change` is what the decoder will make of the code: following it keeps both sides on the same prediction.
      let change = step >> 3;
      if (diff >= step) {
        code |= 4;
        diff -= step;
        change += step;
      }
      if (diff >= step >> 1) {
        code |= 2;
        diff -= step >> 1;
        change += step >> 1;
      }
      if (diff >= step >> 2) {
        code |= 1;
        change += step >> 2;
      }
      pred = Math.max(-32768, Math.min(32767, code & 8 ? pred - change : pred + change));
      index = Math.max(0, Math.min(88, index + INDEX_ADJUST[code & 7]));
      if ((i - start) & 1) out[at] = code;
      else out[at++] |= code << 4;
    }
    if ((end - start) % 2 === 0) at++; // an odd number of codes leaves half a byte empty
  }
  return out;
}
