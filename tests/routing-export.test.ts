import { describe, expect, it } from 'vitest';
import {
  DEMO_BPM,
  DEMO_SAMPLE_RATE,
  generateBoomBapDemo
} from '../src/audio/demoBeatGenerator';
import { MasterSpaceEngine } from '../src/audio/masterSpaceEngine';
import { encodeMp3Stereo320 } from '../src/audio/mp3Encoder';
import { parseNativeAudioHeader } from '../src/audio/sampleRateParser';
import { encodeWavStereo } from '../src/audio/wavEncoder';
import { StateStore } from '../src/core/stateStore';

function createSynchsafeInt(value: number): [number, number, number, number] {
  return [
    (value >>> 21) & 0x7F,
    (value >>> 14) & 0x7F,
    (value >>> 7) & 0x7F,
    value & 0x7F
  ];
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

describe('sampleRateParser', () => {
  it('parses 44.1 kHz 16-bit and 48 kHz 24-bit WAV headers accurately', () => {
    const l44 = new Float32Array(256);
    const r44 = new Float32Array(256);
    const wav44 = encodeWavStereo(l44, r44, 44100, 16);
    expect(parseNativeAudioHeader(wav44)).toEqual({
      format: 'wav',
      sampleRate: 44100,
      channels: 2,
      bitDepth: 16
    });

    const wav48 = encodeWavStereo(l44, r44, 48000, 24);
    expect(parseNativeAudioHeader(wav48)).toEqual({
      format: 'wav',
      sampleRate: 48000,
      channels: 2,
      bitDepth: 24
    });
  });

  it('scans WAV subchunks past JUNK chunk and handles WAVE_FORMAT_EXTENSIBLE (0xFFFE)', () => {
    // RIFF(12) + JUNK(8 + 6 = 14) + fmt(8 + 40 = 48) = 74 bytes
    const buf = new ArrayBuffer(74);
    const view = new DataView(buf);
    const write = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };

    write(0, 'RIFF');
    view.setUint32(4, 66, true);
    write(8, 'WAVE');

    // JUNK chunk with odd size (5) -> padded to 6 bytes
    write(12, 'JUNK');
    view.setUint32(16, 5, true);

    // WAVE_FORMAT_EXTENSIBLE fmt chunk at offset 26
    const fmtOff = 26;
    write(fmtOff, 'fmt ');
    view.setUint32(fmtOff + 4, 40, true);
    view.setUint16(fmtOff + 8, 0xFFFE, true); // WAVE_FORMAT_EXTENSIBLE
    view.setUint16(fmtOff + 10, 2, true); // channels
    view.setUint32(fmtOff + 12, 96000, true); // sampleRate
    view.setUint32(fmtOff + 16, 96000 * 8, true); // byteRate
    view.setUint16(fmtOff + 20, 8, true); // blockAlign
    view.setUint16(fmtOff + 22, 32, true); // container bitsPerSample
    view.setUint16(fmtOff + 24, 22, true); // cbSize
    view.setUint16(fmtOff + 26, 24, true); // validBitsPerSample

    expect(parseNativeAudioHeader(buf)).toEqual({
      format: 'wav',
      sampleRate: 96000,
      channels: 2,
      bitDepth: 24
    });
  });

  it('skips ID3v2 tag (including fake 0xFF sync bytes inside tag) and parses MPEG frame headers', () => {
    const id3PayloadSize = 140;
    const [s0, s1, s2, s3] = createSynchsafeInt(id3PayloadSize);
    const total = 10 + id3PayloadSize + 4;
    const bytes = new Uint8Array(total);

    // 'ID3' v2.3.0
    bytes[0] = 0x49;
    bytes[1] = 0x44;
    bytes[2] = 0x33;
    bytes[3] = 0x03;
    bytes[4] = 0x00;
    bytes[5] = 0x00;
    bytes[6] = s0;
    bytes[7] = s1;
    bytes[8] = s2;
    bytes[9] = s3;

    // Put misleading 0xFF 0xFB 0xE0 0x04 inside ID3 payload (44.1 kHz)
    bytes[30] = 0xFF;
    bytes[31] = 0xFB;
    bytes[32] = 0xE0;
    bytes[33] = 0x04;

    // Actual MPEG-1 Layer III frame at offset 150: 48000 Hz, mono, 192 kbps
    // b1 = 0xFB (sync=111, ver=3 MPEG1, layer=1 L3, noCRC=1)
    // b2 = 0xB4 (bitrateIdx=11 -> 192k, srIdx=1 -> 48000, pad=0, priv=0)
    // b3 = 0xC4 (channelMode=3 -> mono, rest=0x04)
    const frameOff = 10 + id3PayloadSize;
    bytes[frameOff] = 0xFF;
    bytes[frameOff + 1] = 0xFB;
    bytes[frameOff + 2] = 0xB4;
    bytes[frameOff + 3] = 0xC4;

    expect(parseNativeAudioHeader(bytes.buffer)).toEqual({
      format: 'mp3',
      sampleRate: 48000,
      channels: 1,
      bitDepth: null
    });

    // Also test MPEG-2 Layer III (24000 Hz, stereo) without ID3
    const mpeg2 = new Uint8Array([0xFF, 0xF3, 0x94, 0x04]);
    expect(parseNativeAudioHeader(mpeg2.buffer)).toEqual({
      format: 'mp3',
      sampleRate: 24000,
      channels: 2,
      bitDepth: null
    });
  });

  it('parses FLAC STREAMINFO metadata block', () => {
    const bytes = new Uint8Array(42);
    // 'fLaC'
    bytes[0] = 0x66;
    bytes[1] = 0x4C;
    bytes[2] = 0x61;
    bytes[3] = 0x43;
    // Last metadata block = 1, type = 0 (STREAMINFO), length = 34
    bytes[4] = 0x80;
    bytes[5] = 0x00;
    bytes[6] = 0x00;
    bytes[7] = 34;

    // At offset 8 + 10 = 18: 20-bit sampleRate (96000 = 0x17700), 3-bit (channels-1=1), 5-bit (bps-1=23)
    const sr = 96000;
    const chMinus1 = 1; // 2 channels
    const bpsMinus1 = 23; // 24 bit
    bytes[18] = (sr >>> 12) & 0xFF;
    bytes[19] = (sr >>> 4) & 0xFF;
    bytes[20] = ((sr & 0x0F) << 4) | (chMinus1 << 1) | ((bpsMinus1 >>> 4) & 0x01);
    bytes[21] = (bpsMinus1 & 0x0F) << 4;

    expect(parseNativeAudioHeader(bytes.buffer)).toEqual({
      format: 'flac',
      sampleRate: 96000,
      channels: 2,
      bitDepth: 24
    });
  });

  it('returns unknown for unrecognized or unsupported containers', () => {
    expect(parseNativeAudioHeader(new ArrayBuffer(0)).format).toBe('unknown');
    const ogg = new Uint8Array([0x4F, 0x67, 0x67, 0x53, 0xFF, 0xFB, 0xE0, 0x00]);
    expect(parseNativeAudioHeader(ogg.buffer).format).toBe('unknown');
  });
});

describe('demoBeatGenerator', () => {
  it('generates exact 4-bar 88 BPM stereo loop at 44100 Hz with clean loop boundaries', () => {
    expect(DEMO_SAMPLE_RATE).toBe(44100);
    expect(DEMO_BPM).toBe(88);

    const demo = generateBoomBapDemo(44100);
    const expectedFrames = Math.round(4 * 4 * (60 / 88) * 44100);
    expect(demo.sampleRate).toBe(44100);
    expect(demo.left.length).toBe(expectedFrames);
    expect(demo.right.length).toBe(expectedFrames);
    expect(demo.durationSec).toBeCloseTo(expectedFrames / 44100, 6);

    let peak = 0;
    let sumSq = 0;
    let maxStereoDiff = 0;
    let nonFiniteCount = 0;
    for (let i = 0; i < expectedFrames; i++) {
      const l = demo.left[i];
      const r = demo.right[i];
      if (!Number.isFinite(l) || !Number.isFinite(r)) {
        nonFiniteCount++;
      }
      peak = Math.max(peak, Math.abs(l), Math.abs(r));
      sumSq += 0.5 * (l * l + r * r);
      maxStereoDiff = Math.max(maxStereoDiff, Math.abs(l - r));
    }
    expect(nonFiniteCount).toBe(0);

    // Peak normalized to ~ -3.0 dBFS (~0.708)
    expect(peak).toBeGreaterThan(0.69);
    expect(peak).toBeLessThan(0.72);
    // Substantial RMS energy (not silent)
    const rmsDb = 10 * Math.log10(sumSq / expectedFrames);
    expect(rmsDb).toBeGreaterThan(-24);
    // True stereo content
    expect(maxStereoDiff).toBeGreaterThan(0.05);

    // Loop boundary click-free
    expect(Math.abs(demo.left[0])).toBeLessThan(1e-4);
    expect(Math.abs(demo.right[0])).toBeLessThan(1e-4);
    expect(Math.abs(demo.left[expectedFrames - 1])).toBeLessThan(1e-3);
    expect(Math.abs(demo.right[expectedFrames - 1])).toBeLessThan(1e-3);
    expect(Math.abs(demo.left[0] - demo.left[expectedFrames - 1])).toBeLessThan(1e-3);

    // Deterministic output
    const demo2 = generateBoomBapDemo(44100);
    expect(demo2.left[12345]).toBe(demo.left[12345]);
    expect(demo2.right[98765]).toBe(demo.right[98765]);
  });
});

describe('wavEncoder', () => {
  it('writes valid 16-bit PCM WAV headers and round-trips amplitude accurately', () => {
    const frames = 2048;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / 44100);
      right[i] = -0.25 * Math.cos((2 * Math.PI * 880 * i) / 44100);
    }
    // Check overshoot clamping at end
    left[frames - 1] = 1.75;
    right[frames - 1] = -1.75;

    const wav = encodeWavStereo(left, right, 44100, 16);
    expect(wav.byteLength).toBe(44 + frames * 4);

    const view = new DataView(wav);
    expect(readAscii(view, 0, 4)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + frames * 4);
    expect(readAscii(view, 8, 4)).toBe('WAVE');
    expect(readAscii(view, 12, 4)).toBe('fmt ');
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(28, true)).toBe(44100 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(readAscii(view, 36, 4)).toBe('data');
    expect(view.getUint32(40, true)).toBe(frames * 4);

    for (let i = 0; i < frames - 1; i++) {
      const decL = view.getInt16(44 + i * 4, true) / 32768;
      const decR = view.getInt16(44 + i * 4 + 2, true) / 32768;
      expect(Math.abs(decL - left[i])).toBeLessThan(1e-4);
      expect(Math.abs(decR - right[i])).toBeLessThan(1e-4);
    }

    expect(view.getInt16(44 + (frames - 1) * 4, true)).toBe(32767);
    expect(view.getInt16(44 + (frames - 1) * 4 + 2, true)).toBe(-32768);
  });

  it('writes valid 24-bit PCM WAV headers and round-trips amplitude accurately', () => {
    const frames = 1024;
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      left[i] = 0.75 * Math.sin((2 * Math.PI * 1000 * i) / 48000);
      right[i] = -0.6 * Math.sin((2 * Math.PI * 500 * i) / 48000);
    }
    left[frames - 1] = 1.25;
    right[frames - 1] = -1.25;

    const wav = encodeWavStereo(left, right, 48000, 24);
    expect(wav.byteLength).toBe(44 + frames * 6);

    const view = new DataView(wav);
    const bytes = new Uint8Array(wav);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(48000 * 6);
    expect(view.getUint16(32, true)).toBe(6);
    expect(view.getUint16(34, true)).toBe(24);
    expect(view.getUint32(40, true)).toBe(frames * 6);

    const readSigned24 = (offset: number): number => {
      let val = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
      if (val & 0x800000) val -= 0x1000000;
      return val;
    };

    for (let i = 0; i < frames - 1; i++) {
      const decL = readSigned24(44 + i * 6) / 8388608;
      const decR = readSigned24(44 + i * 6 + 3) / 8388608;
      expect(Math.abs(decL - left[i])).toBeLessThan(1e-6);
      expect(Math.abs(decR - right[i])).toBeLessThan(1e-6);
    }

    expect(readSigned24(44 + (frames - 1) * 6)).toBe(8388607);
    expect(readSigned24(44 + (frames - 1) * 6 + 3)).toBe(-8388608);
  });
});

describe('mp3Encoder', () => {
  it('encodes 48 kHz and 44.1 kHz stereo audio at 320 kbps with zero resampling', async () => {
    const makeSine = (sr: number, sec: number) => {
      const n = Math.floor(sr * sec);
      const left = new Float32Array(n);
      const right = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        left[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
        right[i] = 0.5 * Math.sin((2 * Math.PI * 660 * i) / sr);
      }
      return { left, right };
    };

    const sig48 = makeSine(48000, 0.35);
    const progressEvents: number[] = [];
    const res48 = await encodeMp3Stereo320(sig48.left, sig48.right, 48000, (p) => {
      progressEvents.push(p);
    });

    expect(res48.encodedSampleRate).toBe(48000);
    expect(res48.buffer.byteLength).toBeGreaterThan(8000);
    expect(progressEvents[progressEvents.length - 1]).toBe(1.0);
    // MPEG-1 Layer III frame sync + 320 kbps (0xE) + 48000 Hz (srIdx=1)
    expect(res48.buffer[0]).toBe(0xFF);
    expect(res48.buffer[1] & 0xFE).toBe(0xFA); // MPEG1, Layer III
    expect((res48.buffer[2] >>> 4) & 0x0F).toBe(0xE); // 320 kbps
    expect((res48.buffer[2] >>> 2) & 0x03).toBe(1); // 48000 Hz

    const parsed48 = parseNativeAudioHeader(res48.buffer.buffer as ArrayBuffer);
    expect(parsed48).toEqual({
      format: 'mp3',
      sampleRate: 48000,
      channels: 2,
      bitDepth: null
    });

    const sig44 = makeSine(44100, 0.35);
    const res44 = await encodeMp3Stereo320(sig44.left, sig44.right, 44100);
    expect(res44.encodedSampleRate).toBe(44100);
    expect(res44.buffer[0]).toBe(0xFF);
    expect(res44.buffer[1] & 0xFE).toBe(0xFA);
    expect((res44.buffer[2] >>> 4) & 0x0F).toBe(0xE); // 320 kbps
    expect((res44.buffer[2] >>> 2) & 0x03).toBe(0); // 44100 Hz

    const parsed44 = parseNativeAudioHeader(res44.buffer.buffer as ArrayBuffer);
    expect(parsed44).toEqual({
      format: 'mp3',
      sampleRate: 44100,
      channels: 2,
      bitDepth: null
    });
  });

  it('downsamples >48 kHz (96 kHz -> 48 kHz) cleanly when encoding MP3 320 kbps', async () => {
    const n = Math.floor(96000 * 0.2);
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const s = 0.4 * Math.sin((2 * Math.PI * 1000 * i) / 96000);
      left[i] = s;
      right[i] = s;
    }

    const res = await encodeMp3Stereo320(left, right, 96000);
    expect(res.encodedSampleRate).toBe(48000);
    expect((res.buffer[2] >>> 4) & 0x0F).toBe(0xE);
    expect((res.buffer[2] >>> 2) & 0x03).toBe(1);
  });
});

describe('MasterSpaceEngine initialization', () => {
  it('initializes demo metadata & 240-bin waveform peaks synchronously without requiring AudioContext', async () => {
    const store = new StateStore([]);
    const engine = new MasterSpaceEngine(store);
    await engine.initDemo();

    const transport = engine.getTransportState();
    const info = engine.getTrackInfo();

    expect(transport.sampleRate).toBe(44100);
    expect(transport.trackName).toBe('BOOM_BAP_DEMO_88BPM.wav');
    expect(transport.isDemo).toBe(true);
    expect(transport.duration).toBeCloseTo(10.90909, 4);

    expect(info).not.toBeNull();
    expect(info?.waveformPeaks.length).toBe(240);
    let maxBin = 0;
    for (const v of info!.waveformPeaks) {
      if (v > maxBin) maxBin = v;
    }
    expect(maxBin).toBeGreaterThan(0.5);

    await engine.dispose();
  });
});
