function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function encodeWavStereo(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
  bitDepth: 16 | 24
): ArrayBuffer {
  const numFrames = Math.min(left.length, right.length);
  const numChannels = 2;
  const bytesPerSample = bitDepth / 8;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = Math.round(sampleRate) * blockAlign;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk (PCM = 16 bytes)
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, numChannels, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitDepth, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  // Deterministic xorshift32 PRNG for clean TPDF dither
  let rngState = 0x6D2B79F5;
  const nextRand = (): number => {
    let x = rngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    rngState = x >>> 0;
    return rngState / 4294967296;
  };

  if (bitDepth === 16) {
    const scale = 32768;
    const minVal = -32768;
    const maxVal = 32767;
    let offset = 44;

    for (let i = 0; i < numFrames; i++) {
      const lRaw = left[i];
      const rRaw = right[i];
      const lSafe = Number.isFinite(lRaw) ? (lRaw < -1 ? -1 : lRaw > 1 ? 1 : lRaw) : 0;
      const rSafe = Number.isFinite(rRaw) ? (rRaw < -1 ? -1 : rRaw > 1 ? 1 : rRaw) : 0;

      const ditherL = (nextRand() - nextRand()) / scale;
      const ditherR = (nextRand() - nextRand()) / scale;

      let qL = Math.round((lSafe + ditherL) * scale);
      if (qL < minVal) qL = minVal;
      else if (qL > maxVal) qL = maxVal;

      let qR = Math.round((rSafe + ditherR) * scale);
      if (qR < minVal) qR = minVal;
      else if (qR > maxVal) qR = maxVal;

      view.setInt16(offset, qL, true);
      view.setInt16(offset + 2, qR, true);
      offset += 4;
    }
  } else {
    const scale = 8388608;
    const minVal = -8388608;
    const maxVal = 8388607;
    let offset = 44;

    for (let i = 0; i < numFrames; i++) {
      const lRaw = left[i];
      const rRaw = right[i];
      const lSafe = Number.isFinite(lRaw) ? (lRaw < -1 ? -1 : lRaw > 1 ? 1 : lRaw) : 0;
      const rSafe = Number.isFinite(rRaw) ? (rRaw < -1 ? -1 : rRaw > 1 ? 1 : rRaw) : 0;

      const ditherL = (nextRand() - nextRand()) / scale;
      const ditherR = (nextRand() - nextRand()) / scale;

      let qL = Math.round((lSafe + ditherL) * scale);
      if (qL < minVal) qL = minVal;
      else if (qL > maxVal) qL = maxVal;

      let qR = Math.round((rSafe + ditherR) * scale);
      if (qR < minVal) qR = minVal;
      else if (qR > maxVal) qR = maxVal;

      bytes[offset] = qL & 0xFF;
      bytes[offset + 1] = (qL >> 8) & 0xFF;
      bytes[offset + 2] = (qL >> 16) & 0xFF;

      bytes[offset + 3] = qR & 0xFF;
      bytes[offset + 4] = (qR >> 8) & 0xFF;
      bytes[offset + 5] = (qR >> 16) & 0xFF;

      offset += 6;
    }
  }

  return buffer;
}
