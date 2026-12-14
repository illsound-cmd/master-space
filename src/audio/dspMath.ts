import { EqCurvePoint, SpaceDecayPoint } from '../core/audioEngineTypes';
import { MasterSpaceState } from '../core/parameterSchema';

interface BiquadCoeffs {
  b0: number;
  b1: number;
  b2: number;
  a0: number;
  a1: number;
  a2: number;
}

function clampFreq(freq: number, sampleRate: number): number {
  const maxFreq = Math.max(20, sampleRate * 0.495);
  return Math.min(maxFreq, Math.max(5, freq));
}

function designButterworthHpf(freq: number, sampleRate: number): BiquadCoeffs {
  const fc = clampFreq(freq, sampleRate);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * Math.SQRT1_2);
  return {
    b0: (1 + cosW0) * 0.5,
    b1: -(1 + cosW0),
    b2: (1 + cosW0) * 0.5,
    a0: 1 + alpha,
    a1: -2 * cosW0,
    a2: 1 - alpha
  };
}

function designLowShelf(freq: number, gainDb: number, slope: number, sampleRate: number): BiquadCoeffs {
  const fc = clampFreq(freq, sampleRate);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  const inner = Math.max(0, (A + 1 / A) * (1 / slope - 1) + 2);
  const alpha = (sinW0 * 0.5) * Math.sqrt(inner);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  return {
    b0: A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha),
    b1: 2 * A * (A - 1 - (A + 1) * cosW0),
    b2: A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha),
    a0: A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha,
    a1: -2 * (A - 1 + (A + 1) * cosW0),
    a2: A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha
  };
}

function designHighShelf(freq: number, gainDb: number, slope: number, sampleRate: number): BiquadCoeffs {
  const fc = clampFreq(freq, sampleRate);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  const inner = Math.max(0, (A + 1 / A) * (1 / slope - 1) + 2);
  const alpha = (sinW0 * 0.5) * Math.sqrt(inner);
  const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
  return {
    b0: A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha),
    b1: -2 * A * (A - 1 + (A + 1) * cosW0),
    b2: A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha),
    a0: A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha,
    a1: 2 * (A - 1 - (A + 1) * cosW0),
    a2: A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha
  };
}

function designPeakingEq(freq: number, gainDb: number, q: number, sampleRate: number): BiquadCoeffs {
  const fc = clampFreq(freq, sampleRate);
  const safeQ = Math.max(0.1, q);
  const w0 = (2 * Math.PI * fc) / sampleRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const A = Math.pow(10, gainDb / 40);
  const alpha = sinW0 / (2 * safeQ);
  return {
    b0: 1 + alpha * A,
    b1: -2 * cosW0,
    b2: 1 - alpha * A,
    a0: 1 + alpha / A,
    a1: -2 * cosW0,
    a2: 1 - alpha / A
  };
}

function biquadMagnitudeDb(c: BiquadCoeffs, freq: number, sampleRate: number): number {
  const w = (2 * Math.PI * Math.max(0.1, Math.min(sampleRate * 0.499, freq))) / sampleRate;
  const sinHalf = Math.sin(w * 0.5);
  const phi = sinHalf * sinHalf;

  const bSum = c.b0 + c.b1 + c.b2;
  const aSum = c.a0 + c.a1 + c.a2;

  const numSq =
    bSum * bSum -
    4 * (c.b0 * c.b1 + c.b1 * c.b2 + 4 * c.b0 * c.b2) * phi +
    16 * c.b0 * c.b2 * phi * phi;

  const denSq =
    aSum * aSum -
    4 * (c.a0 * c.a1 + c.a1 * c.a2 + 4 * c.a0 * c.a2) * phi +
    16 * c.a0 * c.a2 * phi * phi;

  const ratio = Math.max(1e-24, numSq) / Math.max(1e-24, denSq);
  return 10 * Math.log10(ratio);
}

/**
 * Computes exact combined RBJ biquad magnitude response (static & live dynamic curves)
 * across the provided frequency grid.
 */
export function computeEqResponseCurve(
  state: MasterSpaceState,
  freqs: number[],
  mudDynDb = 0,
  sampleRate = 48000
): EqCurvePoint[] {
  const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const dynDelta = Number.isFinite(mudDynDb) ? mudDynDb : 0;

  const band1 = state.eqBand1On ? designButterworthHpf(state.eqBand1Freq, fs) : null;
  const band2 = designLowShelf(state.eqBand2Freq, state.eqBand2Gain, 0.8, fs);
  const band3Static = designPeakingEq(state.eqBand3Freq, state.eqBand3Gain, state.eqBand3Q, fs);
  const band3Dynamic =
    Math.abs(dynDelta) < 1e-6
      ? band3Static
      : designPeakingEq(state.eqBand3Freq, state.eqBand3Gain + dynDelta, state.eqBand3Q, fs);
  const band4 = designPeakingEq(state.eqBand4Freq, state.eqBand4Gain, state.eqBand4Q, fs);
  const band5 = designHighShelf(state.eqBand5Freq, state.eqBand5Gain, 0.65, fs);

  const out: EqCurvePoint[] = new Array(freqs.length);
  for (let i = 0; i < freqs.length; i++) {
    const f = freqs[i];
    const b1Db = band1 ? biquadMagnitudeDb(band1, f, fs) : 0;
    const b2Db = biquadMagnitudeDb(band2, f, fs);
    const b3StaticDb = biquadMagnitudeDb(band3Static, f, fs);
    const b3DynDb = band3Dynamic === band3Static ? b3StaticDb : biquadMagnitudeDb(band3Dynamic, f, fs);
    const b4Db = biquadMagnitudeDb(band4, f, fs);
    const b5Db = biquadMagnitudeDb(band5, f, fs);

    const sharedDb = b1Db + b2Db + b4Db + b5Db;
    out[i] = {
      freq: f,
      staticDb: sharedDb + b3StaticDb,
      dynamicDb: sharedDb + b3DynDb
    };
  }
  return out;
}

/**
 * Models pre-delay, mode bloom / early reflections (cathedral ~45ms bloom vs tunnel 82% early peak),
 * and exponential RT60 decay envelope across `spaceDecay` seconds.
 */
export function computeSpaceDecayEnvelope(
  state: MasterSpaceState,
  numPoints = 96
): SpaceDecayPoint[] {
  const count = Math.max(2, Math.floor(numPoints));
  const preDelaySec = Math.max(0, state.spacePreDelay) / 1000;
  const decaySec = Math.max(0.5, state.spaceDecay);
  const diffNorm = Math.min(1, Math.max(0, state.spaceDiffusion / 100));
  const totalSec = preDelaySec + decaySec;
  const isTunnel = state.spaceMode === 'tunnel';

  const points: SpaceDecayPoint[] = new Array(count);
  for (let i = 0; i < count; i++) {
    const timeSec = (i / (count - 1)) * totalSec;
    let amplitude = 0;

    if (timeSec >= preDelaySec) {
      const dt = timeSec - preDelaySec;
      const rt60Env = Math.pow(10, (-3 * dt) / decaySec);

      if (isTunnel) {
        // Tunnel: prominent 82% early reflection peak, faster early decay into sparser late tail
        const earlyCluster = 0.82 * Math.exp(-dt / Math.min(0.14, decaySec * 0.16));
        const lateGain = 0.45 * (0.35 + 0.65 * diffNorm);
        const lateTail = lateGain * (1 - Math.exp(-dt / 0.008));
        amplitude = Math.min(1, (earlyCluster + lateTail * (1 - 0.35 * Math.exp(-dt / 0.08))) * rt60Env);
      } else {
        // Cathedral: subtle ~18% early reflections + ~45ms smooth bloom into dense tail
        const bloomShape = 0.18 + 0.82 * (1 - Math.exp(-dt / 0.015));
        const densityScale = 0.85 + 0.15 * diffNorm;
        amplitude = Math.min(1, bloomShape * densityScale * rt60Env);
      }
    }

    amplitude = Math.min(1, Math.max(0, amplitude));
    const levelDb = amplitude > 1e-5 ? Math.max(-96, 20 * Math.log10(amplitude)) : -96;
    points[i] = {
      timeSec,
      levelDb,
      amplitude
    };
  }
  return points;
}
