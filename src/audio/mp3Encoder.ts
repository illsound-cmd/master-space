import { Mp3Encoder } from '@breezystack/lamejs';

export interface Mp3EncodeResult {
  buffer: Uint8Array;
  encodedSampleRate: number;
}

const VALID_MPEG_RATES = new Set([
  8000, 11025, 12000, 16000, 22050, 24000, 32000, 44100, 48000
]);

function pickTargetSampleRate(sampleRate: number): number {
  const rounded = Math.round(sampleRate);
  if (rounded <= 48000 && VALID_MPEG_RATES.has(rounded)) {
    return rounded;
  }
  if (rounded % 48000 === 0 || rounded % 16000 === 0) {
    return 48000;
  }
  return 44100;
}

function resampleSincChannel(
  input: Float32Array,
  srcRate: number,
  dstRate: number
): Float32Array {
  const srcLen = input.length;
  const dstLen = Math.max(1, Math.round((srcLen * dstRate) / srcRate));
  const output = new Float32Array(dstLen);
  const ratio = srcRate / dstRate;
  const cutoff = dstRate < srcRate ? (dstRate / srcRate) * 0.92 : 0.95;
  const halfTaps = 16;

  for (let i = 0; i < dstLen; i++) {
    const center = i * ratio;
    const base = Math.floor(center);
    let acc = 0;
    let weightSum = 0;

    for (let k = -halfTaps + 1; k <= halfTaps; k++) {
      const idx = base + k;
      if (idx < 0 || idx >= srcLen) continue;
      const dx = center - idx;
      const sincArg = Math.PI * cutoff * dx;
      const sinc = Math.abs(sincArg) < 1e-8 ? 1 : Math.sin(sincArg) / sincArg;
      const u = (dx + halfTaps) / (2 * halfTaps);
      const blackman =
        0.42 - 0.5 * Math.cos(2 * Math.PI * u) + 0.08 * Math.cos(4 * Math.PI * u);
      const w = sinc * blackman;
      acc += input[idx] * w;
      weightSum += w;
    }

    output[i] = weightSum > 1e-8 ? acc / weightSum : 0;
  }

  return output;
}

async function resampleStereoIfNeeded(
  left: Float32Array,
  right: Float32Array,
  srcRate: number,
  dstRate: number
): Promise<{ left: Float32Array; right: Float32Array }> {
  const numFrames = Math.min(left.length, right.length);
  const srcL = left.length === numFrames ? left : left.subarray(0, numFrames);
  const srcR = right.length === numFrames ? right : right.subarray(0, numFrames);

  if (srcRate === dstRate) {
    return { left: srcL, right: srcR };
  }

  if (typeof OfflineAudioContext !== 'undefined') {
    try {
      const dstFrames = Math.max(1, Math.round((numFrames * dstRate) / srcRate));
      const offlineCtx = new OfflineAudioContext(2, dstFrames, dstRate);
      const buf = offlineCtx.createBuffer(2, numFrames, srcRate);
      buf.getChannelData(0).set(srcL);
      buf.getChannelData(1).set(srcR);
      const source = offlineCtx.createBufferSource();
      source.buffer = buf;
      source.connect(offlineCtx.destination);
      source.start(0);
      const rendered = await offlineCtx.startRendering();
      return {
        left: rendered.getChannelData(0),
        right: rendered.getChannelData(1)
      };
    } catch {
      // Fallback to pure JS windowed-sinc resampler
    }
  }

  return {
    left: resampleSincChannel(srcL, srcRate, dstRate),
    right: resampleSincChannel(srcR, srcRate, dstRate)
  };
}

function floatToInt16WithTpdf(samples: Float32Array, seedInit: number): Int16Array {
  const len = samples.length;
  const out = new Int16Array(len);
  const scale = 32768;
  let rng = seedInit >>> 0;

  const nextRand = (): number => {
    let x = rng;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rng = x >>> 0;
    return rng / 4294967296;
  };

  for (let i = 0; i < len; i++) {
    const raw = samples[i];
    const clamped = Number.isFinite(raw) ? (raw < -1 ? -1 : raw > 1 ? 1 : raw) : 0;
    const dither = (nextRand() - nextRand()) / scale;
    let q = Math.round((clamped + dither) * scale);
    if (q < -32768) q = -32768;
    else if (q > 32767) q = 32767;
    out[i] = q;
  }

  return out;
}

function toUint8Slice(chunk: Int8Array | Uint8Array): Uint8Array {
  return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

export async function encodeMp3Stereo320(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  onProgress?: (p: number) => void
): Promise<Mp3EncodeResult> {
  const targetRate = pickTargetSampleRate(sampleRate);
  onProgress?.(0.02);

  const resampled = await resampleStereoIfNeeded(left, right, sampleRate, targetRate);
  const numFrames = Math.min(resampled.left.length, resampled.right.length);

  const pcmLeft = floatToInt16WithTpdf(resampled.left.subarray(0, numFrames), 0xA1B2C3D4);
  const pcmRight = floatToInt16WithTpdf(resampled.right.subarray(0, numFrames), 0x5E6F7A8B);

  const encoder = new Mp3Encoder(2, targetRate, 320);
  const blockSize = 1152;
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let blockCount = 0;

  for (let offset = 0; offset < numFrames; offset += blockSize) {
    const end = Math.min(offset + blockSize, numFrames);
    const lChunk = pcmLeft.subarray(offset, end);
    const rChunk = pcmRight.subarray(offset, end);

    const encoded = encoder.encodeBuffer(lChunk, rChunk) as unknown as Int8Array | Uint8Array;
    if (encoded && encoded.length > 0) {
      const u8 = toUint8Slice(encoded);
      chunks.push(u8);
      totalBytes += u8.length;
    }

    blockCount++;
    if (blockCount % 150 === 0) {
      onProgress?.(0.05 + 0.9 * (end / numFrames));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  const flushed = encoder.flush() as unknown as Int8Array | Uint8Array;
  if (flushed && flushed.length > 0) {
    const u8 = toUint8Slice(flushed);
    chunks.push(u8);
    totalBytes += u8.length;
  }

  const output = new Uint8Array(totalBytes);
  let writeOffset = 0;
  for (let i = 0; i < chunks.length; i++) {
    output.set(chunks[i], writeOffset);
    writeOffset += chunks[i].length;
  }

  onProgress?.(1.0);
  return {
    buffer: output,
    encodedSampleRate: targetRate
  };
}
