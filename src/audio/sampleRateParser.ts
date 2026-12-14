export interface ParsedAudioHeader {
  format: 'wav' | 'mp3' | 'flac' | 'unknown';
  sampleRate: number | null;
  channels: number | null;
  bitDepth: number | null;
}

const UNKNOWN_HEADER: ParsedAudioHeader = {
  format: 'unknown',
  sampleRate: null,
  channels: null,
  bitDepth: null
};

const MPEG_SAMPLE_RATES: Record<number, readonly [number, number, number]> = {
  3: [44100, 48000, 32000], // MPEG 1
  2: [22050, 24000, 16000], // MPEG 2
  0: [11025, 12000, 8000] // MPEG 2.5
};

// Bitrates in kbps for indices 1..14
const BITRATES_V1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
const BITRATES_V1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
const BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
const BITRATES_V2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

interface MpegFrameHeader {
  version: number;
  layer: number;
  srIdx: number;
  sampleRate: number;
  channels: number;
  frameSize: number | null;
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]);
  }
  return out;
}

function parseWavHeader(bytes: Uint8Array, view: DataView): ParsedAudioHeader {
  let offset = 12;
  const len = view.byteLength;

  while (offset + 8 <= len) {
    const chunkId = readAscii(bytes, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkId === 'fmt ') {
      if (offset + 8 + 16 > len || chunkSize < 16) {
        return { format: 'wav', sampleRate: null, channels: null, bitDepth: null };
      }
      const audioFormat = view.getUint16(offset + 8, true);
      const channels = view.getUint16(offset + 10, true);
      const sampleRate = view.getUint32(offset + 12, true);
      const bitsPerSample = view.getUint16(offset + 22, true);

      let bitDepth = bitsPerSample > 0 ? bitsPerSample : null;
      if (audioFormat === 0xFFFE && chunkSize >= 40 && offset + 28 <= len) {
        const validBitsPerSample = view.getUint16(offset + 26, true);
        if (validBitsPerSample > 0 && (bitDepth === null || validBitsPerSample <= bitDepth)) {
          bitDepth = validBitsPerSample;
        }
      }

      return {
        format: 'wav',
        sampleRate: sampleRate > 0 ? sampleRate : null,
        channels: channels > 0 ? channels : null,
        bitDepth
      };
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = offset + 8 + paddedSize;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  return { format: 'wav', sampleRate: null, channels: null, bitDepth: null };
}

function parseFlacHeader(bytes: Uint8Array): ParsedAudioHeader {
  let offset = 4;
  const len = bytes.length;

  while (offset + 4 <= len) {
    const headerByte = bytes[offset];
    const isLast = (headerByte & 0x80) !== 0;
    const blockType = headerByte & 0x7F;
    const blockLength =
      (bytes[offset + 1] << 16) | (bytes[offset + 2] << 8) | bytes[offset + 3];
    const dataOffset = offset + 4;

    if (blockType === 0) {
      if (dataOffset + 18 > len || blockLength < 18) {
        return { format: 'flac', sampleRate: null, channels: null, bitDepth: null };
      }
      const p = dataOffset + 10;
      const b0 = bytes[p];
      const b1 = bytes[p + 1];
      const b2 = bytes[p + 2];
      const b3 = bytes[p + 3];

      const sampleRate = (b0 << 12) | (b1 << 4) | (b2 >>> 4);
      const channels = ((b2 >>> 1) & 0x07) + 1;
      const bitDepth = (((b2 & 0x01) << 4) | (b3 >>> 4)) + 1;

      return {
        format: 'flac',
        sampleRate: sampleRate > 0 ? sampleRate : null,
        channels,
        bitDepth
      };
    }

    if (isLast) break;
    const nextOffset = dataOffset + blockLength;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  return { format: 'flac', sampleRate: null, channels: null, bitDepth: null };
}

function getMpegBitrateBps(version: number, layer: number, bitrateIdx: number): number | null {
  if (bitrateIdx <= 0 || bitrateIdx >= 15) return null;
  let kbps = 0;
  if (version === 3) {
    if (layer === 3) kbps = BITRATES_V1_L1[bitrateIdx];
    else if (layer === 2) kbps = BITRATES_V1_L2[bitrateIdx];
    else if (layer === 1) kbps = BITRATES_V1_L3[bitrateIdx];
  } else {
    if (layer === 3) kbps = BITRATES_V2_L1[bitrateIdx];
    else kbps = BITRATES_V2_L23[bitrateIdx];
  }
  return kbps > 0 ? kbps * 1000 : null;
}

function tryParseMpegFrameHeader(bytes: Uint8Array, pos: number): MpegFrameHeader | null {
  const b0 = bytes[pos];
  const b1 = bytes[pos + 1];
  const b2 = bytes[pos + 2];
  const b3 = bytes[pos + 3];

  // 11-bit frame sync 0xFFE
  if (b0 !== 0xFF || (b1 & 0xE0) !== 0xE0) return null;

  const version = (b1 >>> 3) & 0x03; // 0=2.5, 1=reserved, 2=2, 3=1
  if (version === 1) return null;

  const layer = (b1 >>> 1) & 0x03; // 0=reserved, 1=III, 2=II, 3=I
  if (layer === 0) return null;

  const bitrateIdx = (b2 >>> 4) & 0x0F;
  if (bitrateIdx === 15) return null;

  const srIdx = (b2 >>> 2) & 0x03;
  if (srIdx === 3) return null;

  const rateTable = MPEG_SAMPLE_RATES[version];
  if (!rateTable) return null;
  const sampleRate = rateTable[srIdx];

  const channelMode = (b3 >>> 6) & 0x03;
  const channels = channelMode === 3 ? 1 : 2;

  const padding = (b2 >>> 1) & 0x01;
  const bitrateBps = getMpegBitrateBps(version, layer, bitrateIdx);
  let frameSize: number | null = null;
  if (bitrateBps !== null) {
    if (layer === 3) {
      frameSize = Math.floor(((12 * bitrateBps) / sampleRate + padding) * 4);
    } else if (layer === 2) {
      frameSize = Math.floor((144 * bitrateBps) / sampleRate) + padding;
    } else {
      const coef = version === 3 ? 144 : 72;
      frameSize = Math.floor((coef * bitrateBps) / sampleRate) + padding;
    }
  }

  return { version, layer, srIdx, sampleRate, channels, frameSize };
}

function parseMp3Header(bytes: Uint8Array): ParsedAudioHeader | null {
  let offset = 0;
  const len = bytes.length;

  // Skip one or more ID3v2 tags if present
  while (
    offset + 10 <= len &&
    bytes[offset] === 0x49 && // 'I'
    bytes[offset + 1] === 0x44 && // 'D'
    bytes[offset + 2] === 0x33 // '3'
  ) {
    const flags = bytes[offset + 5];
    const hasFooter = (flags & 0x10) !== 0;
    const tagSize =
      ((bytes[offset + 6] & 0x7F) << 21) |
      ((bytes[offset + 7] & 0x7F) << 14) |
      ((bytes[offset + 8] & 0x7F) << 7) |
      (bytes[offset + 9] & 0x7F);
    const nextOffset = offset + 10 + tagSize + (hasFooter ? 10 : 0);
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  let firstCandidate: MpegFrameHeader | null = null;

  for (let i = offset; i <= len - 4; i++) {
    if (bytes[i] !== 0xFF) continue;
    const frame = tryParseMpegFrameHeader(bytes, i);
    if (!frame) continue;

    if (!firstCandidate) {
      firstCandidate = frame;
    }

    if (frame.frameSize !== null && frame.frameSize >= 4) {
      const nextPos = i + frame.frameSize;
      if (nextPos + 4 <= len) {
        const nextFrame = tryParseMpegFrameHeader(bytes, nextPos);
        if (
          nextFrame &&
          nextFrame.version === frame.version &&
          nextFrame.layer === frame.layer &&
          nextFrame.srIdx === frame.srIdx
        ) {
          return {
            format: 'mp3',
            sampleRate: frame.sampleRate,
            channels: frame.channels,
            bitDepth: null
          };
        }
      } else {
        // Buffer doesn't contain a full second frame (e.g. synthetic single-frame test)
        return {
          format: 'mp3',
          sampleRate: frame.sampleRate,
          channels: frame.channels,
          bitDepth: null
        };
      }
    }
  }

  if (firstCandidate) {
    return {
      format: 'mp3',
      sampleRate: firstCandidate.sampleRate,
      channels: firstCandidate.channels,
      bitDepth: null
    };
  }

  return null;
}

export function parseNativeAudioHeader(buffer: ArrayBuffer): ParsedAudioHeader {
  if (!buffer || buffer.byteLength < 4) {
    return { ...UNKNOWN_HEADER };
  }

  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // WAV: RIFF....WAVE
  if (
    bytes.length >= 12 &&
    readAscii(bytes, 0, 4) === 'RIFF' &&
    readAscii(bytes, 8, 4) === 'WAVE'
  ) {
    return parseWavHeader(bytes, view);
  }

  // FLAC: fLaC
  if (bytes.length >= 4 && readAscii(bytes, 0, 4) === 'fLaC') {
    return parseFlacHeader(bytes);
  }

  // Reject non-MP3 containers so arbitrary payload bytes aren't mistaken for MPEG sync
  const magic4 = readAscii(bytes, 0, 4);
  if (magic4 === 'OggS' || magic4 === 'FORM') {
    return { ...UNKNOWN_HEADER };
  }
  if (bytes.length >= 8 && readAscii(bytes, 4, 4) === 'ftyp') {
    return { ...UNKNOWN_HEADER };
  }

  // MP3 (with optional ID3v2 prefix)
  const mp3 = parseMp3Header(bytes);
  if (mp3) {
    return mp3;
  }

  return { ...UNKNOWN_HEADER };
}
