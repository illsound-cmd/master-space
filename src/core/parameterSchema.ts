export type ModuleId = 'eq' | 'comp' | 'crush' | 'space' | 'limit';
export type SpaceMode = 'cathedral' | 'tunnel';
export type OversamplingFactor = 1 | 2 | 4;
export type ExportFormat = 'wav24' | 'wav16' | 'mp3_320';

export interface MasterSpaceState {
  // Global & Output
  globalBypass: boolean;
  monoCheck: boolean;
  outputTrim: number;

  // Per-module bypasses
  eqBypass: boolean;
  compBypass: boolean;
  crushBypass: boolean;
  spaceBypass: boolean;
  limitBypass: boolean;

  // Module 1: EQ (5-Band Parametric + Dynamic Mud Control + Crispy Air Shelf)
  eqBand1On: boolean;
  eqBand1Freq: number;
  eqBand2Gain: number;
  eqBand2Freq: number;
  eqBand3Gain: number;
  eqBand3Freq: number;
  eqBand3Q: number;
  eqBand3DynRange: number;
  eqBand4Gain: number;
  eqBand4Freq: number;
  eqBand4Q: number;
  eqBand5Gain: number;
  eqBand5Freq: number;

  // Module 2: COMP (Master Bus Glue Compressor)
  compThreshold: number;
  compRatio: number;
  compAttack: number;
  compRelease: number;
  compMakeup: number;
  compScHpf: boolean;

  // Module 3: CRUSH [PAR] (Multiband Bitcrusher & Resampler)
  crushBandLow: boolean;
  crushBandMid: boolean;
  crushBandHigh: boolean;
  crushLoXover: number;
  crushHiXover: number;
  crushBits: number;
  crushDither: boolean;
  crushSampleRate: number;
  crushJitter: number;
  crushReturn: number;

  // Module 4: SPACE [PAR] (Cathedral / Tunnel Reverb + Return Filter)
  spaceMode: SpaceMode;
  spaceDecay: number;
  spacePreDelay: number;
  spaceDiffusion: number;
  spaceModulation: number;
  spaceLoCut: number;
  spaceHiCut: number;
  spaceReturn: number;

  // Module 5: LIMIT (Final True-Peak Brickwall Limiter)
  limitDrive: number;
  limitOversampling: OversamplingFactor;
  limitCeiling: number;
  limitTruePeak: boolean;
}

export type NumericParamId = {
  [K in keyof MasterSpaceState]: number extends MasterSpaceState[K] ? K : never;
}[keyof MasterSpaceState];

export type ParamKey = keyof MasterSpaceState;

export interface NumericParamSpec {
  id: NumericParamId;
  module: ModuleId | 'output';
  label: string;
  shortLabel: string;
  unit: string;
  min: number;
  max: number;
  defaultValue: number;
  step: number;
  fineStep: number;
  scale: 'linear' | 'log';
  decimals: number;
  negInfAtMin?: boolean;
  format: (value: number) => string;
  parse: (input: string) => number | null;
}

export interface PresetDefinition {
  id: string;
  name: string;
  description: string;
  isFactory: boolean;
  state: MasterSpaceState;
}

function parseNumericString(raw: string): number | null {
  const cleaned = raw.trim().replace(/[^\d.+\-]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function formatSigned(value: number, decimals: number, unit: string): string {
  const fixed = Math.abs(value) < Math.pow(10, -decimals - 1) ? 0 : value;
  const sign = fixed > 0 ? '+' : '';
  return `${sign}${fixed.toFixed(decimals)}${unit ? ` ${unit}` : ''}`;
}

function formatFreq(hz: number): string {
  if (hz >= 1000) {
    const khz = hz / 1000;
    return `${khz >= 10 ? khz.toFixed(1) : khz.toFixed(2).replace(/\.?0+$/, '')} kHz`;
  }
  return `${Math.round(hz)} Hz`;
}

function parseFreq(input: string): number | null {
  const trimmed = input.trim().toLowerCase();
  const num = parseNumericString(trimmed);
  if (num === null) return null;
  if (trimmed.includes('k')) return num * 1000;
  return num;
}

function formatReturnDb(value: number): string {
  if (value <= -59.95) return '-INF dB';
  return formatSigned(value, 1, 'dB');
}

function parseReturnDb(input: string): number | null {
  const trimmed = input.trim().toLowerCase();
  if (trimmed === '-inf' || trimmed === 'inf' || trimmed === '-∞') return -60.0;
  return parseNumericString(trimmed);
}

export const PARAM_SPECS: Record<NumericParamId, NumericParamSpec> = {
  outputTrim: {
    id: 'outputTrim',
    module: 'output',
    label: 'OUTPUT TRIM',
    shortLabel: 'TRIM',
    unit: 'dB',
    min: -24.0,
    max: 12.0,
    defaultValue: 0.0,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },

  // EQ
  eqBand1Freq: {
    id: 'eqBand1Freq',
    module: 'eq',
    label: 'HPF FREQ',
    shortLabel: 'FREQ',
    unit: 'Hz',
    min: 20,
    max: 160,
    defaultValue: 30,
    step: 1,
    fineStep: 0.5,
    scale: 'log',
    decimals: 0,
    format: (v) => `${Math.round(v)} Hz`,
    parse: parseFreq
  },
  eqBand2Gain: {
    id: 'eqBand2Gain',
    module: 'eq',
    label: 'LOW SHELF GAIN',
    shortLabel: 'GAIN',
    unit: 'dB',
    min: -12.0,
    max: 12.0,
    defaultValue: 1.2,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },
  eqBand2Freq: {
    id: 'eqBand2Freq',
    module: 'eq',
    label: 'LOW SHELF FREQ',
    shortLabel: 'FREQ',
    unit: 'Hz',
    min: 40,
    max: 250,
    defaultValue: 95,
    step: 1,
    fineStep: 0.5,
    scale: 'log',
    decimals: 0,
    format: (v) => `${Math.round(v)} Hz`,
    parse: parseFreq
  },
  eqBand3Gain: {
    id: 'eqBand3Gain',
    module: 'eq',
    label: 'MUD BELL GAIN',
    shortLabel: 'GAIN',
    unit: 'dB',
    min: -12.0,
    max: 6.0,
    defaultValue: -2.0,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },
  eqBand3Freq: {
    id: 'eqBand3Freq',
    module: 'eq',
    label: 'MUD BELL FREQ',
    shortLabel: 'FREQ',
    unit: 'Hz',
    min: 150,
    max: 600,
    defaultValue: 260,
    step: 1,
    fineStep: 0.5,
    scale: 'log',
    decimals: 0,
    format: (v) => `${Math.round(v)} Hz`,
    parse: parseFreq
  },
  eqBand3Q: {
    id: 'eqBand3Q',
    module: 'eq',
    label: 'MUD BELL Q',
    shortLabel: 'Q',
    unit: '',
    min: 0.4,
    max: 6.0,
    defaultValue: 1.4,
    step: 0.05,
    fineStep: 0.01,
    scale: 'log',
    decimals: 2,
    format: (v) => v.toFixed(2),
    parse: parseNumericString
  },
  eqBand3DynRange: {
    id: 'eqBand3DynRange',
    module: 'eq',
    label: 'MUD DYN RANGE',
    shortLabel: 'DYN',
    unit: 'dB',
    min: -12.0,
    max: 12.0,
    defaultValue: -1.5,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },
  eqBand4Gain: {
    id: 'eqBand4Gain',
    module: 'eq',
    label: 'PRESENCE GAIN',
    shortLabel: 'GAIN',
    unit: 'dB',
    min: -12.0,
    max: 12.0,
    defaultValue: 1.5,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },
  eqBand4Freq: {
    id: 'eqBand4Freq',
    module: 'eq',
    label: 'PRESENCE FREQ',
    shortLabel: 'FREQ',
    unit: 'Hz',
    min: 1000,
    max: 6000,
    defaultValue: 2800,
    step: 10,
    fineStep: 5,
    scale: 'log',
    decimals: 0,
    format: formatFreq,
    parse: parseFreq
  },
  eqBand4Q: {
    id: 'eqBand4Q',
    module: 'eq',
    label: 'PRESENCE Q',
    shortLabel: 'Q',
    unit: '',
    min: 0.4,
    max: 6.0,
    defaultValue: 1.0,
    step: 0.05,
    fineStep: 0.01,
    scale: 'log',
    decimals: 2,
    format: (v) => v.toFixed(2),
    parse: parseNumericString
  },
  eqBand5Gain: {
    id: 'eqBand5Gain',
    module: 'eq',
    label: 'AIR GAIN',
    shortLabel: 'AIR GAIN',
    unit: 'dB',
    min: -12.0,
    max: 12.0,
    defaultValue: 3.2,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },
  eqBand5Freq: {
    id: 'eqBand5Freq',
    module: 'eq',
    label: 'AIR FREQ',
    shortLabel: 'AIR FREQ',
    unit: 'Hz',
    min: 6000,
    max: 16000,
    defaultValue: 10500,
    step: 50,
    fineStep: 10,
    scale: 'log',
    decimals: 0,
    format: formatFreq,
    parse: parseFreq
  },

  // COMP
  compThreshold: {
    id: 'compThreshold',
    module: 'comp',
    label: 'THRESHOLD',
    shortLabel: 'THRESHOLD',
    unit: 'dB',
    min: -40.0,
    max: 0.0,
    defaultValue: -14.0,
    step: 0.2,
    fineStep: 0.1,
    scale: 'linear',
    decimals: 1,
    format: (v) => `${v.toFixed(1)} dB`,
    parse: parseNumericString
  },
  compRatio: {
    id: 'compRatio',
    module: 'comp',
    label: 'RATIO',
    shortLabel: 'RATIO',
    unit: ':1',
    min: 1.0,
    max: 20.0,
    defaultValue: 2.5,
    step: 0.1,
    fineStep: 0.05,
    scale: 'log',
    decimals: 1,
    format: (v) => `${v.toFixed(1)}:1`,
    parse: parseNumericString
  },
  compAttack: {
    id: 'compAttack',
    module: 'comp',
    label: 'ATTACK',
    shortLabel: 'ATTACK',
    unit: 'ms',
    min: 0.1,
    max: 100.0,
    defaultValue: 18.0,
    step: 0.2,
    fineStep: 0.1,
    scale: 'log',
    decimals: 1,
    format: (v) => `${v.toFixed(1)} ms`,
    parse: parseNumericString
  },
  compRelease: {
    id: 'compRelease',
    module: 'comp',
    label: 'RELEASE',
    shortLabel: 'RELEASE',
    unit: 'ms',
    min: 10,
    max: 1000,
    defaultValue: 120,
    step: 1,
    fineStep: 0.5,
    scale: 'log',
    decimals: 0,
    format: (v) => `${Math.round(v)} ms`,
    parse: parseNumericString
  },
  compMakeup: {
    id: 'compMakeup',
    module: 'comp',
    label: 'MAKEUP',
    shortLabel: 'MAKEUP',
    unit: 'dB',
    min: -12.0,
    max: 12.0,
    defaultValue: 1.5,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },

  // CRUSH
  crushLoXover: {
    id: 'crushLoXover',
    module: 'crush',
    label: 'LO XOVER',
    shortLabel: 'LO XOVER',
    unit: 'Hz',
    min: 80,
    max: 600,
    defaultValue: 220,
    step: 1,
    fineStep: 0.5,
    scale: 'log',
    decimals: 0,
    format: (v) => `${Math.round(v)} Hz`,
    parse: parseFreq
  },
  crushHiXover: {
    id: 'crushHiXover',
    module: 'crush',
    label: 'HI XOVER',
    shortLabel: 'HI XOVER',
    unit: 'Hz',
    min: 1500,
    max: 10000,
    defaultValue: 4200,
    step: 10,
    fineStep: 5,
    scale: 'log',
    decimals: 0,
    format: formatFreq,
    parse: parseFreq
  },
  crushBits: {
    id: 'crushBits',
    module: 'crush',
    label: 'RESOLUTION',
    shortLabel: 'BITS',
    unit: 'BIT',
    min: 4,
    max: 24,
    defaultValue: 12,
    step: 1,
    fineStep: 1,
    scale: 'linear',
    decimals: 0,
    format: (v) => `${Math.round(v)} BIT`,
    parse: parseNumericString
  },
  crushSampleRate: {
    id: 'crushSampleRate',
    module: 'crush',
    label: 'SAMPLE RATE',
    shortLabel: 'SRATE',
    unit: 'Hz',
    min: 1000,
    max: 44100,
    defaultValue: 18500,
    step: 50,
    fineStep: 10,
    scale: 'log',
    decimals: 0,
    format: formatFreq,
    parse: parseFreq
  },
  crushJitter: {
    id: 'crushJitter',
    module: 'crush',
    label: 'JITTER',
    shortLabel: 'JITTER',
    unit: '%',
    min: 0,
    max: 100,
    defaultValue: 18,
    step: 1,
    fineStep: 0.5,
    scale: 'linear',
    decimals: 0,
    format: (v) => `${Math.round(v)}%`,
    parse: parseNumericString
  },
  crushReturn: {
    id: 'crushReturn',
    module: 'crush',
    label: 'CRUSH RETURN',
    shortLabel: 'RETURN',
    unit: 'dB',
    min: -60.0,
    max: 0.0,
    defaultValue: -22.0,
    step: 0.2,
    fineStep: 0.1,
    scale: 'linear',
    decimals: 1,
    negInfAtMin: true,
    format: formatReturnDb,
    parse: parseReturnDb
  },

  // SPACE
  spaceDecay: {
    id: 'spaceDecay',
    module: 'space',
    label: 'DECAY',
    shortLabel: 'DECAY',
    unit: 's',
    min: 0.5,
    max: 20.0,
    defaultValue: 7.5,
    step: 0.1,
    fineStep: 0.05,
    scale: 'log',
    decimals: 1,
    format: (v) => `${v.toFixed(1)} s`,
    parse: parseNumericString
  },
  spacePreDelay: {
    id: 'spacePreDelay',
    module: 'space',
    label: 'PRE-DELAY',
    shortLabel: 'PRE-DLY',
    unit: 'ms',
    min: 0,
    max: 250,
    defaultValue: 36,
    step: 1,
    fineStep: 0.5,
    scale: 'linear',
    decimals: 0,
    format: (v) => `${Math.round(v)} ms`,
    parse: parseNumericString
  },
  spaceDiffusion: {
    id: 'spaceDiffusion',
    module: 'space',
    label: 'DIFFUSION',
    shortLabel: 'DIFF',
    unit: '%',
    min: 0,
    max: 100,
    defaultValue: 85,
    step: 1,
    fineStep: 0.5,
    scale: 'linear',
    decimals: 0,
    format: (v) => `${Math.round(v)}%`,
    parse: parseNumericString
  },
  spaceModulation: {
    id: 'spaceModulation',
    module: 'space',
    label: 'MODULATION',
    shortLabel: 'MOD',
    unit: '%',
    min: 0,
    max: 100,
    defaultValue: 22,
    step: 1,
    fineStep: 0.5,
    scale: 'linear',
    decimals: 0,
    format: (v) => `${Math.round(v)}%`,
    parse: parseNumericString
  },
  spaceLoCut: {
    id: 'spaceLoCut',
    module: 'space',
    label: 'LO CUT',
    shortLabel: 'LO CUT',
    unit: 'Hz',
    min: 20,
    max: 1000,
    defaultValue: 195,
    step: 1,
    fineStep: 0.5,
    scale: 'log',
    decimals: 0,
    format: (v) => `${Math.round(v)} Hz`,
    parse: parseFreq
  },
  spaceHiCut: {
    id: 'spaceHiCut',
    module: 'space',
    label: 'HI CUT',
    shortLabel: 'HI CUT',
    unit: 'Hz',
    min: 1000,
    max: 20000,
    defaultValue: 6500,
    step: 50,
    fineStep: 10,
    scale: 'log',
    decimals: 0,
    format: formatFreq,
    parse: parseFreq
  },
  spaceReturn: {
    id: 'spaceReturn',
    module: 'space',
    label: 'SPACE RETURN',
    shortLabel: 'RETURN',
    unit: 'dB',
    min: -60.0,
    max: 6.0,
    defaultValue: -21.0,
    step: 0.2,
    fineStep: 0.1,
    scale: 'linear',
    decimals: 1,
    negInfAtMin: true,
    format: formatReturnDb,
    parse: parseReturnDb
  },

  // LIMIT
  limitDrive: {
    id: 'limitDrive',
    module: 'limit',
    label: 'INPUT DRIVE',
    shortLabel: 'DRIVE',
    unit: 'dB',
    min: 0.0,
    max: 12.0,
    defaultValue: 1.5,
    step: 0.1,
    fineStep: 0.05,
    scale: 'linear',
    decimals: 1,
    format: (v) => formatSigned(v, 1, 'dB'),
    parse: parseNumericString
  },
  limitCeiling: {
    id: 'limitCeiling',
    module: 'limit',
    label: 'CEILING',
    shortLabel: 'CEILING',
    unit: 'dBTP',
    min: -6.0,
    max: -0.1,
    defaultValue: -0.3,
    step: 0.05,
    fineStep: 0.01,
    scale: 'linear',
    decimals: 1,
    format: (v) => `${v.toFixed(1)} dBTP`,
    parse: parseNumericString
  }
};

export function clampParam(id: NumericParamId, value: number): number {
  const spec = PARAM_SPECS[id];
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  if (id === 'crushBits') return Math.round(clamped);
  return Number(clamped.toFixed(4));
}

export function normalizeParam(id: NumericParamId, value: number): number {
  const spec = PARAM_SPECS[id];
  const v = clampParam(id, value);
  if (spec.scale === 'log') {
    const minL = Math.log(spec.min);
    const maxL = Math.log(spec.max);
    return (Math.log(v) - minL) / (maxL - minL);
  }
  return (v - spec.min) / (spec.max - spec.min);
}

export function denormalizeParam(id: NumericParamId, norm: number): number {
  const spec = PARAM_SPECS[id];
  const n = Math.min(1, Math.max(0, norm));
  let val: number;
  if (spec.scale === 'log') {
    const minL = Math.log(spec.min);
    const maxL = Math.log(spec.max);
    val = Math.exp(minL + n * (maxL - minL));
  } else {
    val = spec.min + n * (spec.max - spec.min);
  }
  return clampParam(id, val);
}

export function createDefaultState(): MasterSpaceState {
  return {
    globalBypass: false,
    monoCheck: false,
    outputTrim: 0.0,

    eqBypass: false,
    compBypass: false,
    crushBypass: false,
    spaceBypass: false,
    limitBypass: false,

    eqBand1On: true,
    eqBand1Freq: 30,
    eqBand2Gain: 1.2,
    eqBand2Freq: 95,
    eqBand3Gain: -2.0,
    eqBand3Freq: 260,
    eqBand3Q: 1.4,
    eqBand3DynRange: -1.5,
    eqBand4Gain: 1.5,
    eqBand4Freq: 2800,
    eqBand4Q: 1.0,
    eqBand5Gain: 3.2,
    eqBand5Freq: 10500,

    compThreshold: -14.0,
    compRatio: 2.5,
    compAttack: 18.0,
    compRelease: 120,
    compMakeup: 1.5,
    compScHpf: true,

    crushBandLow: false,
    crushBandMid: true,
    crushBandHigh: false,
    crushLoXover: 220,
    crushHiXover: 4200,
    crushBits: 12,
    crushDither: true,
    crushSampleRate: 18500,
    crushJitter: 18,
    crushReturn: -22.0,

    spaceMode: 'cathedral',
    spaceDecay: 7.5,
    spacePreDelay: 36,
    spaceDiffusion: 85,
    spaceModulation: 22,
    spaceLoCut: 195,
    spaceHiCut: 6500,
    spaceReturn: -21.0,

    limitDrive: 1.5,
    limitOversampling: 4,
    limitCeiling: -0.3,
    limitTruePeak: true
  };
}

export function statesEqual(a: MasterSpaceState, b: MasterSpaceState): boolean {
  const keys = Object.keys(a) as ParamKey[];
  for (const k of keys) {
    const va = a[k];
    const vb = b[k];
    if (typeof va === 'number' && typeof vb === 'number') {
      if (Math.abs(va - vb) > 1e-4) return false;
    } else if (va !== vb) {
      return false;
    }
  }
  return true;
}

export function isNumericParam(key: ParamKey): key is NumericParamId {
  return key in PARAM_SPECS;
}
