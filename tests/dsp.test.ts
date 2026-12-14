import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CRUSH_FIR_LATENCY_SAMPLES,
  LIMITER_LATENCY_SAMPLES,
  TOTAL_PDC_LATENCY_SAMPLES
} from '../src/core/audioEngineTypes';
import { MasterSpaceState, createDefaultState } from '../src/core/parameterSchema';
import { computeEqResponseCurve, computeSpaceDecayEnvelope } from '../src/audio/dspMath';

interface MockProcessorInstance {
  port: {
    onmessage: ((event: { data: unknown }) => void) | null;
    postMessage: (data: unknown) => void;
  };
  process(
    inputs: Float32Array[][],
    outputs: Float32Array[][],
    parameters: Record<string, Float32Array>
  ): boolean;
}

type ProcessorCtor = new (options?: {
  processorOptions?: { initialParams?: Partial<MasterSpaceState>; isOffline?: boolean };
}) => MockProcessorInstance;

const registry = new Map<string, ProcessorCtor>();

function ensureAudioWorkletGlobals(fs: number): void {
  const g = globalThis as unknown as Record<string, unknown>;
  g.sampleRate = fs;
  if (!g.AudioWorkletProcessor) {
    g.AudioWorkletProcessor = class {
      public port: MockProcessorInstance['port'] = {
        onmessage: null,
        postMessage: () => {}
      };
    };
  }
  if (!g.registerProcessor) {
    g.registerProcessor = (name: string, ctor: ProcessorCtor) => {
      registry.set(name, ctor);
    };
  }
}

async function loadWorklet(
  relPath: string,
  processorName: string,
  fs = 48000
): Promise<ProcessorCtor> {
  ensureAudioWorkletGlobals(fs);
  if (!registry.has(processorName)) {
    const absPath = path.resolve(process.cwd(), relPath);
    await import(pathToFileURL(absPath).href);
  }
  const ctor = registry.get(processorName);
  if (!ctor) {
    throw new Error(`Worklet processor "${processorName}" did not register from ${relPath}`);
  }
  return ctor;
}

function createInstance(
  ctor: ProcessorCtor,
  fs: number,
  initialParams?: Partial<MasterSpaceState>,
  isOffline = false
): { proc: MockProcessorInstance; messages: Record<string, unknown>[] } {
  ensureAudioWorkletGlobals(fs);
  const messages: Record<string, unknown>[] = [];
  const proc = new ctor({ processorOptions: { initialParams, isOffline } });
  proc.port.postMessage = (data: unknown) => {
    if (data && typeof data === 'object') {
      messages.push(data as Record<string, unknown>);
    }
  };
  return { proc, messages };
}

function runStereoBlocks(
  proc: MockProcessorInstance,
  inL: Float32Array,
  inR: Float32Array,
  blockSize = 128
): { outL: Float32Array; outR: Float32Array } {
  const total = inL.length;
  const outL = new Float32Array(total);
  const outR = new Float32Array(total);
  const blkInL = new Float32Array(blockSize);
  const blkInR = new Float32Array(blockSize);
  const blkOutL = new Float32Array(blockSize);
  const blkOutR = new Float32Array(blockSize);

  for (let offset = 0; offset < total; offset += blockSize) {
    const count = Math.min(blockSize, total - offset);
    blkInL.fill(0);
    blkInR.fill(0);
    blkInL.set(inL.subarray(offset, offset + count));
    blkInR.set(inR.subarray(offset, offset + count));
    blkOutL.fill(0);
    blkOutR.fill(0);

    proc.process([[blkInL, blkInR]], [[blkOutL, blkOutR]], {});
    outL.set(blkOutL.subarray(0, count), offset);
    outR.set(blkOutR.subarray(0, count), offset);
  }
  return { outL, outR };
}

function makeSine(length: number, freq: number, fs: number, amp = 1.0, phase = 0): Float32Array {
  const buf = new Float32Array(length);
  const w = (2 * Math.PI * freq) / fs;
  for (let i = 0; i < length; i++) {
    buf[i] = amp * Math.sin(w * i + phase);
  }
  return buf;
}

function rmsDb(buf: Float32Array, start = 0, end = buf.length): number {
  let sum = 0;
  const count = Math.max(1, end - start);
  for (let i = start; i < end; i++) {
    sum += buf[i] * buf[i];
  }
  const rms = Math.sqrt(sum / count);
  return rms > 1e-12 ? 20 * Math.log10(rms) : -240;
}

describe('dspMath.ts', () => {
  it('computes accurate RBJ 5-band static and dynamic EQ curves', () => {
    const state = createDefaultState();
    state.eqBand1On = true;
    state.eqBand1Freq = 40;
    state.eqBand2Gain = 6.0;
    state.eqBand2Freq = 100;
    state.eqBand3Gain = -4.0;
    state.eqBand3Freq = 260;
    state.eqBand3Q = 1.4;
    state.eqBand4Gain = 3.0;
    state.eqBand4Freq = 2800;
    state.eqBand4Q = 1.2;
    state.eqBand5Gain = 4.5;
    state.eqBand5Freq = 10500;

    const freqs = [20, 40, 260, 2800, 10500, 18000];
    const curve = computeEqResponseCurve(state, freqs, -3.0, 48000);
    expect(curve).toHaveLength(freqs.length);

    // 20 Hz rolled off by 12 dB/oct 40 Hz HPF + boosted by +6 dB low shelf (~ -12 + 6 = -6 dB)
    expect(curve[0].staticDb).toBeLessThan(-4);
    // 260 Hz Mud Bell: static ~ -4 dB, dynamic ~ -7 dB (with -3 dB mudDynDb)
    expect(curve[2].dynamicDb - curve[2].staticDb).toBeCloseTo(-3.0, 1);
    // 2800 Hz Presence Bell: boosted positively
    expect(curve[3].staticDb).toBeGreaterThan(2.0);
    // 18 kHz Crispy Air Shelf: approaches +4.5 dB
    expect(curve[5].staticDb).toBeGreaterThan(3.5);
    expect(curve[5].staticDb).toBeLessThan(5.0);

    // Isolated Band 1 HPF at cutoff should be exact -3.01 dB
    const hpfOnly = createDefaultState();
    hpfOnly.eqBand1On = true;
    hpfOnly.eqBand1Freq = 60;
    hpfOnly.eqBand2Gain = 0;
    hpfOnly.eqBand3Gain = 0;
    hpfOnly.eqBand4Gain = 0;
    hpfOnly.eqBand5Gain = 0;
    const hpfCurve = computeEqResponseCurve(hpfOnly, [30, 60, 1000], 0, 48000);
    expect(hpfCurve[0].staticDb).toBeCloseTo(-12.3, 0);
    expect(hpfCurve[1].staticDb).toBeCloseTo(-3.01, 1);
    expect(hpfCurve[2].staticDb).toBeCloseTo(0.0, 1);
  });

  it('computes distinct Space decay envelopes for Cathedral bloom vs Tunnel early peak', () => {
    const catState = createDefaultState();
    catState.spaceMode = 'cathedral';
    catState.spacePreDelay = 40;
    catState.spaceDecay = 6.0;

    const tunState = { ...catState, spaceMode: 'tunnel' as const };

    const catEnv = computeSpaceDecayEnvelope(catState, 240);
    const tunEnv = computeSpaceDecayEnvelope(tunState, 240);

    expect(catEnv).toHaveLength(240);
    // Pre-delay region (< 40ms) is silent
    const prePt = catEnv.find((p) => p.timeSec < 0.035)!;
    expect(prePt.amplitude).toBe(0);
    expect(prePt.levelDb).toBe(-96);

    // Just after pre-delay (~42ms): Tunnel has strong early peak (~0.82) while Cathedral starts low and blooms
    const earlyCat = catEnv.find((p) => p.timeSec >= 0.040 && p.timeSec <= 0.066)!;
    const earlyTun = tunEnv.find((p) => p.timeSec >= 0.040 && p.timeSec <= 0.066)!;
    expect(earlyTun.amplitude).toBeGreaterThan(0.65);
    expect(earlyTun.amplitude).toBeGreaterThan(earlyCat.amplitude);

    // Cathedral reaches bloom peak around +45ms after pre-delay (~85ms)
    const bloomCat = catEnv.find((p) => p.timeSec >= 0.085 && p.timeSec <= 0.120)!;
    expect(bloomCat.amplitude).toBeGreaterThan(earlyCat.amplitude);

    // Tail decays exponentially toward -60 dB at end
    expect(catEnv[catEnv.length - 1].levelDb).toBeLessThan(-55);
  });
});

describe('eq-processor (master-space-eq)', () => {
  it('attenuates sub-bass with Band 1 HPF, boosts 12 kHz air, tames dynamic mud, and bypasses cleanly', async () => {
    const fs = 48000;
    const ctor = await loadWorklet('public/worklets/eq-processor.js', 'master-space-eq', fs);

    // 1) Band 1 HPF (80 Hz) attenuates 25 Hz strongly; Band 5 (+6 dB @ 10 kHz) boosts 12 kHz
    const flatParams: Partial<MasterSpaceState> = {
      eqBypass: false,
      eqBand1On: true,
      eqBand1Freq: 80,
      eqBand2Gain: 0,
      eqBand3Gain: 0,
      eqBand3DynRange: 0,
      eqBand4Gain: 0,
      eqBand5Gain: 6.0,
      eqBand5Freq: 10000
    };
    const { proc: eqProc } = createInstance(ctor, fs, flatParams, true);
    const subIn = makeSine(fs / 2, 25, fs, 0.5);
    const subOut = runStereoBlocks(eqProc, subIn, subIn);
    expect(rmsDb(subOut.outL, 4096) - rmsDb(subIn, 4096)).toBeLessThan(-18);

    const { proc: eqAirProc } = createInstance(ctor, fs, flatParams, true);
    const airIn = makeSine(fs / 4, 12000, fs, 0.25);
    const airOut = runStereoBlocks(eqAirProc, airIn, airIn);
    expect(rmsDb(airOut.outL, 2048) - rmsDb(airIn, 2048)).toBeGreaterThan(3.5);

    // 2) Dynamic Mud compression at 260 Hz
    const dynParams: Partial<MasterSpaceState> = {
      eqBypass: false,
      eqBand1On: false,
      eqBand2Gain: 0,
      eqBand3Gain: 0,
      eqBand3Freq: 260,
      eqBand3Q: 1.4,
      eqBand3DynRange: -6.0,
      eqBand4Gain: 0,
      eqBand5Gain: 0
    };
    const { proc: dynProc, messages: dynMsgs } = createInstance(ctor, fs, dynParams, false);
    const loudMud = makeSine(fs / 4, 260, fs, 0.9);
    const loudOut = runStereoBlocks(dynProc, loudMud, loudMud);
    const mudAttenDb = rmsDb(loudOut.outL, 4096) - rmsDb(loudMud, 4096);
    expect(mudAttenDb).toBeLessThan(-4.0);
    const eqMeterMsg = dynMsgs.find((m) => m.type === 'eqMeter');
    expect(eqMeterMsg).toBeDefined();
    expect(Number(eqMeterMsg!.eqMudDynDb)).toBeLessThan(-4.0);

    // 3) Bypass restores exact unity
    const { proc: bpProc } = createInstance(ctor, fs, { ...flatParams, eqBypass: true }, true);
    const bpOut = runStereoBlocks(bpProc, airIn, airIn);
    let maxDiff = 0;
    for (let i = 0; i < airIn.length; i++) {
      maxDiff = Math.max(maxDiff, Math.abs(bpOut.outL[i] - airIn[i]));
    }
    expect(maxDiff).toBeLessThan(1e-6);
  });
});

describe('comp-processor (master-space-comp)', () => {
  it('compresses above threshold with SC HPF protecting sub-bass', async () => {
    const fs = 48000;
    const ctor = await loadWorklet('public/worklets/comp-processor.js', 'master-space-comp', fs);

    const params: Partial<MasterSpaceState> = {
      compBypass: false,
      compThreshold: -20,
      compRatio: 6.0,
      compAttack: 2.0,
      compRelease: 60,
      compMakeup: 0,
      compScHpf: true
    };

    // 400 Hz loud tone triggers significant GR
    const { proc: midComp, messages: midMsgs } = createInstance(ctor, fs, params, false);
    const tone400 = makeSine(fs / 4, 400, fs, 0.8);
    runStereoBlocks(midComp, tone400, tone400);
    const midLastGr = Number(midMsgs[midMsgs.length - 1].compGrDb);
    expect(midLastGr).toBeLessThan(-6.0);

    // 35 Hz sub-bass tone is strongly rejected by 80 Hz SC HPF -> much less GR
    const { proc: subComp, messages: subMsgs } = createInstance(ctor, fs, params, false);
    const tone35 = makeSine(fs / 4, 35, fs, 0.8);
    runStereoBlocks(subComp, tone35, tone35);
    const subLastGr = Number(subMsgs[subMsgs.length - 1].compGrDb);
    expect(subLastGr).toBeGreaterThan(midLastGr + 5.0);
  });
});

describe('crush-processor (master-space-crush)', () => {
  it('reconstructs exact 32-sample impulse when all bands active and isolates sub-bass in MID-only mode', async () => {
    const fs = 44100;
    const ctor = await loadWorklet('public/worklets/crush-processor.js', 'master-space-crush', fs);

    // 1) Exact 32-sample linear-phase impulse reconstruction (all bands, 24-bit, 44.1k, dither off, 0 dB return)
    const { proc: impProc } = createInstance(
      ctor,
      fs,
      {
        crushBypass: false,
        crushBandLow: true,
        crushBandMid: true,
        crushBandHigh: true,
        crushLoXover: 220,
        crushHiXover: 4200,
        crushBits: 24,
        crushDither: false,
        crushSampleRate: 44100,
        crushJitter: 0,
        crushReturn: 0.0
      },
      true
    );

    const impIn = new Float32Array(256);
    impIn[0] = 1.0;
    const impOut = runStereoBlocks(impProc, impIn, impIn);

    expect(impOut.outL[CRUSH_FIR_LATENCY_SAMPLES]).toBeCloseTo(1.0, 5);
    let maxLeak = 0;
    for (let i = 0; i < impOut.outL.length; i++) {
      if (i !== CRUSH_FIR_LATENCY_SAMPLES) {
        maxLeak = Math.max(maxLeak, Math.abs(impOut.outL[i]));
      }
    }
    expect(maxLeak).toBeLessThan(1e-5);

    // 2) Sub-bass stays silent when only MID band is active
    const { proc: midProc } = createInstance(
      ctor,
      fs,
      {
        crushBypass: false,
        crushBandLow: false,
        crushBandMid: true,
        crushBandHigh: false,
        crushLoXover: 220,
        crushHiXover: 4200,
        crushBits: 24,
        crushDither: false,
        crushSampleRate: 44100,
        crushJitter: 0,
        crushReturn: 0.0
      },
      true
    );

    const sub40 = makeSine(4096, 40, fs, 0.8);
    const subOut = runStereoBlocks(midProc, sub40, sub40);
    expect(rmsDb(subOut.outL, 512) - rmsDb(sub40, 512)).toBeLessThan(-50);

    // 3) Bypass outputs silence
    const { proc: bpProc } = createInstance(ctor, fs, { crushBypass: true, crushReturn: 0 }, true);
    const bpOut = runStereoBlocks(bpProc, sub40, sub40);
    expect(rmsDb(bpOut.outL)).toBeLessThan(-120);
  });
});

describe('space-processor (master-space-reverb)', () => {
  it('renders Cathedral vs Tunnel decay contours and 24 dB/oct LO CUT rejection', async () => {
    const fs = 48000;
    const ctor = await loadWorklet('public/worklets/space-processor.js', 'master-space-reverb', fs);

    // Impulse response comparison: Tunnel (immediate ER) vs Cathedral (45ms bloom + richer late tail)
    const imp = new Float32Array(fs); // 1 second
    imp[0] = 1.0;

    const { proc: catProc } = createInstance(
      ctor,
      fs,
      {
        spaceBypass: false,
        spaceMode: 'cathedral',
        spacePreDelay: 0,
        spaceDecay: 6.0,
        spaceDiffusion: 85,
        spaceModulation: 10,
        spaceLoCut: 20,
        spaceHiCut: 20000,
        spaceReturn: 0
      },
      true
    );
    const catOut = runStereoBlocks(catProc, imp, imp);

    const { proc: tunProc } = createInstance(
      ctor,
      fs,
      {
        spaceBypass: false,
        spaceMode: 'tunnel',
        spacePreDelay: 0,
        spaceDecay: 6.0,
        spaceDiffusion: 85,
        spaceModulation: 10,
        spaceLoCut: 20,
        spaceHiCut: 20000,
        spaceReturn: 0
      },
      true
    );
    const tunOut = runStereoBlocks(tunProc, imp, imp);

    // Early energy (first 30ms) should be significantly higher in Tunnel than Cathedral
    const catEarlyDb = rmsDb(catOut.outL, 0, Math.round(0.03 * fs));
    const tunEarlyDb = rmsDb(tunOut.outL, 0, Math.round(0.03 * fs));
    expect(tunEarlyDb).toBeGreaterThan(catEarlyDb + 4.0);

    // Cathedral bloom: 40..150ms tail energy blooms relative to initial 0..20ms onset and maintains stereo decorrelation
    const catOnsetDb = rmsDb(catOut.outL, 0, Math.round(0.02 * fs));
    const catLateDb = rmsDb(catOut.outL, Math.round(0.04 * fs), Math.round(0.15 * fs));
    expect(catLateDb).toBeGreaterThan(-58);
    expect(catLateDb).toBeGreaterThan(catOnsetDb);
    let stereoDiff = 0;
    for (let i = 2000; i < 6000; i++) {
      stereoDiff += Math.abs(catOut.outL[i] - catOut.outR[i]);
    }
    expect(stereoDiff).toBeGreaterThan(0.1);

    // 24 dB/oct LO CUT at 195 Hz strongly attenuates 60 Hz relative to 500 Hz
    const lo60 = makeSine(fs / 2, 60, fs, 0.5);
    const mid500 = makeSine(fs / 2, 500, fs, 0.5);
    const { proc: loCutProc60 } = createInstance(
      ctor,
      fs,
      { spaceBypass: false, spaceMode: 'tunnel', spacePreDelay: 0, spaceLoCut: 195, spaceReturn: 0 },
      true
    );
    const out60 = runStereoBlocks(loCutProc60, lo60, lo60);

    const { proc: loCutProc500 } = createInstance(
      ctor,
      fs,
      { spaceBypass: false, spaceMode: 'tunnel', spacePreDelay: 0, spaceLoCut: 195, spaceReturn: 0 },
      true
    );
    const out500 = runStereoBlocks(loCutProc500, mid500, mid500);

    expect(rmsDb(out60.outL, 4096)).toBeLessThan(rmsDb(out500.outL, 4096) - 30);
  });
});

describe('pdc-sum-processor (master-space-pdc-sum)', () => {
  it('aligns Dry (t=0) and Space (t=0) by 32 samples to sum coherently with Crush (t=32) to 2.0', async () => {
    const fs = 48000;
    const ctor = await loadWorklet('public/worklets/pdc-sum-processor.js', 'master-space-pdc-sum', fs);
    const { proc } = createInstance(ctor, fs, {}, true);

    const dryL = new Float32Array(128);
    const dryR = new Float32Array(128);
    const crushL = new Float32Array(128);
    const crushR = new Float32Array(128);
    const spaceL = new Float32Array(128);
    const spaceR = new Float32Array(128);

    dryL[0] = 1.0;
    dryR[0] = 1.0;
    crushL[CRUSH_FIR_LATENCY_SAMPLES] = 1.0;
    crushR[CRUSH_FIR_LATENCY_SAMPLES] = 1.0;

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    proc.process(
      [
        [dryL, dryR],
        [crushL, crushR],
        [spaceL, spaceR]
      ],
      [[outL, outR]],
      {}
    );

    expect(outL[CRUSH_FIR_LATENCY_SAMPLES]).toBeCloseTo(2.0, 6);
    expect(outR[CRUSH_FIR_LATENCY_SAMPLES]).toBeCloseTo(2.0, 6);
    for (let i = 0; i < 128; i++) {
      if (i !== CRUSH_FIR_LATENCY_SAMPLES) {
        expect(outL[i]).toBe(0);
      }
    }
  });
});

describe('limiter-processor (master-space-limiter)', () => {
  it('clamps +6 dB sine strictly <= -0.3 dBTP, reports negative GR, and keeps 64-sample latency across 1X/2X/4X', async () => {
    const fs = 48000;
    const ctor = await loadWorklet('public/worklets/limiter-processor.js', 'master-space-limiter', fs);
    const ceilingLin = Math.pow(10, -0.3 / 20);

    const { proc, messages } = createInstance(
      ctor,
      fs,
      {
        limitBypass: false,
        limitDrive: 6.0,
        limitOversampling: 4,
        limitCeiling: -0.3,
        limitTruePeak: true
      },
      false
    );

    const sine = makeSine(fs / 4, 1000, fs, 0.95);
    const { outL, outR } = runStereoBlocks(proc, sine, sine);

    let maxPeak = 0;
    for (let i = 0; i < outL.length; i++) {
      maxPeak = Math.max(maxPeak, Math.abs(outL[i]), Math.abs(outR[i]));
    }
    expect(maxPeak).toBeLessThanOrEqual(ceilingLin + 1e-4);
    expect(maxPeak).toBeGreaterThan(ceilingLin * 0.9);

    const limMsg = messages[messages.length - 1];
    expect(limMsg.type).toBe('limiterMeter');
    expect(Number(limMsg.limiterGrDb)).toBeLessThan(-4.0);
    expect(Number(limMsg.limiterGrPeakHoldDb)).toBeLessThanOrEqual(Number(limMsg.limiterGrDb));

    // Allow 180ms release tail to fully recover in silence, then verify resetPeak clears peak hold
    const releaseSilence = new Float32Array(fs); // 1.0s silence
    runStereoBlocks(proc, releaseSilence, releaseSilence);
    proc.port.onmessage?.({ data: { type: 'resetPeak' } });
    const postResetSilence = new Float32Array(2048);
    runStereoBlocks(proc, postResetSilence, postResetSilence);
    const afterReset = messages[messages.length - 1];
    expect(Number(afterReset.limiterGrPeakHoldDb)).toBeGreaterThan(-0.05);

    // Exact 64-sample latency across 1X, 2X, 4X
    for (const os of [1, 2, 4] as const) {
      const { proc: osProc } = createInstance(
        ctor,
        fs,
        {
          limitBypass: false,
          limitDrive: 0,
          limitOversampling: os,
          limitCeiling: -0.3,
          limitTruePeak: os !== 1
        },
        true
      );
      const imp = new Float32Array(256);
      imp[0] = 0.25;
      const osOut = runStereoBlocks(osProc, imp, imp);
      expect(osOut.outL[LIMITER_LATENCY_SAMPLES]).toBeCloseTo(0.25, 5);
      for (let i = 0; i < 256; i++) {
        if (i !== LIMITER_LATENCY_SAMPLES) {
          expect(Math.abs(osOut.outL[i])).toBeLessThan(1e-6);
        }
      }
    }
  });
});

describe('output-meter-processor (master-space-output-meter)', () => {
  it('aligns 96-sample globalBypass sample-for-sample and applies monoCheck', async () => {
    const fs = 48000;
    const ctor = await loadWorklet(
      'public/worklets/output-meter-processor.js',
      'master-space-output-meter',
      fs
    );

    // 1) globalBypass matches RawInput delayed by exact 96 samples
    const { proc: bpProc } = createInstance(ctor, fs, { globalBypass: true }, true);
    const procL = new Float32Array(256);
    const procR = new Float32Array(256);
    const rawL = makeSine(256, 700, fs, 0.6);
    const rawR = makeSine(256, 1100, fs, 0.4);
    const outL = new Float32Array(256);
    const outR = new Float32Array(256);

    for (let off = 0; off < 256; off += 128) {
      const pL = procL.subarray(off, off + 128);
      const pR = procR.subarray(off, off + 128);
      const rL = rawL.subarray(off, off + 128);
      const rR = rawR.subarray(off, off + 128);
      const oL = new Float32Array(128);
      const oR = new Float32Array(128);
      bpProc.process(
        [
          [pL, pR],
          [rL, rR]
        ],
        [[oL, oR]],
        {}
      );
      outL.set(oL, off);
      outR.set(oR, off);
    }

    for (let i = TOTAL_PDC_LATENCY_SAMPLES; i < 256; i++) {
      expect(outL[i]).toBeCloseTo(rawL[i - TOTAL_PDC_LATENCY_SAMPLES], 6);
      expect(outR[i]).toBeCloseTo(rawR[i - TOTAL_PDC_LATENCY_SAMPLES], 6);
    }

    // 2) monoCheck produces exact 0.5 * (L + R)
    const { proc: monoProc } = createInstance(
      ctor,
      fs,
      { globalBypass: false, monoCheck: true, outputTrim: 0 },
      true
    );
    const leftSig = makeSine(256, 500, fs, 0.8);
    const rightSig = makeSine(256, 1300, fs, -0.4);
    const monoOut = runStereoBlocks(monoProc, leftSig, rightSig);
    for (let i = 0; i < 256; i++) {
      const expected = 0.5 * (leftSig[i] + rightSig[i]);
      expect(monoOut.outL[i]).toBeCloseTo(expected, 5);
      expect(monoOut.outR[i]).toBeCloseTo(expected, 5);
    }
  });

  it('computes dynamic-Fs ITU-R BS.1770-4 K-weighted LUFS accurately at 44.1 kHz and 48 kHz', async () => {
    const ctor = await loadWorklet(
      'public/worklets/output-meter-processor.js',
      'master-space-output-meter',
      44100
    );

    for (const fs of [44100, 48000]) {
      // 1 kHz 0 dBFS stereo sine (L=sin, R=sin) -> exact ITU-R BS.1770-4:
      // Stage 1 pre-filter adds +0.697 dB at 1 kHz, canceling -0.691 -> 0.00 +/- 0.1 LUFS
      const { proc, messages } = createInstance(
        ctor,
        fs,
        { globalBypass: false, monoCheck: false, outputTrim: 0 },
        false
      );
      const durSamples = Math.round(3.2 * fs);
      const sine = makeSine(durSamples, 1000, fs, 1.0);
      runStereoBlocks(proc, sine, sine);

      const last = messages[messages.length - 1];
      expect(last.type).toBe('outputMeter');
      expect(Number(last.lufsShortTerm)).toBeCloseTo(0.0, 1);
      expect(Number(last.lufsMomentary)).toBeCloseTo(0.0, 1);
      expect(Number(last.lufsIntegrated)).toBeCloseTo(0.0, 1);
      expect(Number(last.leftPeakDb)).toBeCloseTo(0.0, 1);
      expect(Number(last.leftRmsDb)).toBeCloseTo(-3.01, 1);

      // Single-channel 0 dBFS 1 kHz sine reads -3.01 LUFS
      const { proc: monoChanProc, messages: monoMsgs } = createInstance(
        ctor,
        fs,
        { globalBypass: false, monoCheck: false, outputTrim: 0 },
        false
      );
      const zeros = new Float32Array(durSamples);
      runStereoBlocks(monoChanProc, sine, zeros);
      const monoLast = monoMsgs[monoMsgs.length - 1];
      expect(Number(monoLast.lufsShortTerm)).toBeCloseTo(-3.01, 1);

      // Verify dynamic K-weighting frequency curve: 4 kHz (+3.97 dB) vs 100 Hz (-1.13 dB) -> ~ +5.10 dB diff
      const { proc: p100, messages: m100 } = createInstance(ctor, fs, { globalBypass: false }, false);
      const s100 = makeSine(fs, 100, fs, 0.5);
      runStereoBlocks(p100, s100, s100);
      const lufs100 = Number(m100[m100.length - 1].lufsMomentary);

      const { proc: p4k, messages: m4k } = createInstance(ctor, fs, { globalBypass: false }, false);
      const s4k = makeSine(fs, 4000, fs, 0.5);
      runStereoBlocks(p4k, s4k, s4k);
      const lufs4k = Number(m4k[m4k.length - 1].lufsMomentary);

      expect(lufs4k - lufs100).toBeCloseTo(5.1, 1);
    }
  });
});

describe('DSP edge cases: true-peak intersample limiting, live param smoothing, stability & channel guards', () => {
  it('detects and limits fs/4 45-deg inter-sample true peaks above ceiling', async () => {
    const fs = 48000;
    const ctor = await loadWorklet('public/worklets/limiter-processor.js', 'master-space-limiter', fs);
    const ceilingDb = -0.3;
    const ceilingLin = Math.pow(10, ceilingDb / 20);

    // Sample values = +/-0.85 (below 0.966 ceiling!), while 45-deg fs/4 true peak = 0.85 * sqrt(2) = 1.202!
    const len = 4096;
    const sig = new Float32Array(len);
    const peakAmp = 0.85 * Math.SQRT2;
    for (let i = 0; i < len; i++) {
      sig[i] = peakAmp * Math.sin(Math.PI * 0.25 + i * Math.PI * 0.5);
    }

    const { proc, messages } = createInstance(
      ctor,
      fs,
      { limitBypass: false, limitDrive: 0, limitOversampling: 4, limitCeiling: ceilingDb, limitTruePeak: true },
      false
    );
    const { outL } = runStereoBlocks(proc, sig, sig);

    // Output sample peak must drop from 0.85 down to ~0.683 (so 0.683 * sqrt(2) <= ceilingLin)
    const steadyStart = 1024;
    let steadyPeak = 0;
    for (let i = steadyStart; i < len; i++) {
      steadyPeak = Math.max(steadyPeak, Math.abs(outL[i]));
    }
    expect(steadyPeak).toBeLessThan(0.71);
    expect(steadyPeak * Math.SQRT2).toBeLessThanOrEqual(ceilingLin + 0.01);
    expect(Number(messages[messages.length - 1].limiterGrDb)).toBeLessThan(-1.5);
  });

  it('handles live port.onmessage param updates, 4-bit quantization, -60 dB mute, HI CUT, and empty/mono channel buffers across all 7 worklets', async () => {
    const fs = 44100;
    const eqCtor = await loadWorklet('public/worklets/eq-processor.js', 'master-space-eq', fs);
    const compCtor = await loadWorklet('public/worklets/comp-processor.js', 'master-space-comp', fs);
    const crushCtor = await loadWorklet('public/worklets/crush-processor.js', 'master-space-crush', fs);
    const spaceCtor = await loadWorklet('public/worklets/space-processor.js', 'master-space-reverb', fs);
    const sumCtor = await loadWorklet('public/worklets/pdc-sum-processor.js', 'master-space-pdc-sum', fs);
    const limCtor = await loadWorklet('public/worklets/limiter-processor.js', 'master-space-limiter', fs);
    const outCtor = await loadWorklet('public/worklets/output-meter-processor.js', 'master-space-output-meter', fs);

    // 4-bit quantization check & -60 dB return = exact silence
    const { proc: qProc } = createInstance(
      crushCtor,
      fs,
      {
        crushBypass: false,
        crushBandLow: true,
        crushBandMid: true,
        crushBandHigh: true,
        crushBits: 4,
        crushDither: false,
        crushSampleRate: 44100,
        crushJitter: 0,
        crushReturn: 0
      },
      true
    );
    const ramp = makeSine(1024, 300, fs, 0.9);
    const qOut = runStereoBlocks(qProc, ramp, ramp);
    for (let i = 128; i < qOut.outL.length; i++) {
      // 4-bit => levels = 2^3 = 8 => every sample is exact multiple of 0.125
      expect(Math.abs(qOut.outL[i] * 8 - Math.round(qOut.outL[i] * 8))).toBeLessThan(1e-5);
    }

    qProc.port.onmessage?.({ data: { type: 'params', data: { crushReturn: -60.0 } } });
    const postMute = runStereoBlocks(qProc, ramp, ramp);
    expect(rmsDb(postMute.outL, 1024 - 128)).toBeLessThan(-90);

    // Space 12 dB/oct HI CUT (1 kHz) and 20s max decay stability
    const { proc: hiProc } = createInstance(
      spaceCtor,
      fs,
      {
        spaceBypass: false,
        spaceMode: 'tunnel',
        spacePreDelay: 0,
        spaceDecay: 20.0,
        spaceLoCut: 20,
        spaceHiCut: 1000,
        spaceReturn: 0
      },
      true
    );
    const s8k = makeSine(fs / 4, 8000, fs, 0.5);
    const s500 = makeSine(fs / 4, 500, fs, 0.5);
    const out8k = runStereoBlocks(hiProc, s8k, s8k);

    const { proc: refProc } = createInstance(
      spaceCtor,
      fs,
      {
        spaceBypass: false,
        spaceMode: 'tunnel',
        spacePreDelay: 0,
        spaceDecay: 20.0,
        spaceLoCut: 20,
        spaceHiCut: 1000,
        spaceReturn: 0
      },
      true
    );
    const out500 = runStereoBlocks(refProc, s500, s500);
    expect(rmsDb(out8k.outL, 2048)).toBeLessThan(rmsDb(out500.outL, 2048) - 24);
    for (let i = 0; i < out500.outL.length; i++) {
      expect(Number.isFinite(out500.outL[i])).toBe(true);
      expect(Math.abs(out500.outL[i])).toBeLessThan(10);
    }

    // Empty inputs & mono input/output safety across all 7 processors
    const allCtors = [eqCtor, compCtor, crushCtor, spaceCtor, sumCtor, limCtor, outCtor];
    const monoIn = makeSine(128, 440, fs, 0.3);
    const monoOut = new Float32Array(128);
    for (const c of allCtors) {
      const { proc } = createInstance(c, fs, {}, true);
      expect(() => proc.process([], [[monoOut]], {})).not.toThrow();
      expect(() => proc.process([[monoIn]], [[monoOut]], {})).not.toThrow();
      expect(() => proc.process([[]], [[]], {})).not.toThrow();
    }
  });
});
