import { ExportFormat, MasterSpaceState } from './parameterSchema';

export const CRUSH_FIR_LATENCY_SAMPLES = 32;
export const LIMITER_LATENCY_SAMPLES = 64;
export const TOTAL_PDC_LATENCY_SAMPLES = CRUSH_FIR_LATENCY_SAMPLES + LIMITER_LATENCY_SAMPLES; // 96 samples

export const WORKLET_PROCESSOR_NAMES = {
  eq: 'master-space-eq',
  comp: 'master-space-comp',
  crush: 'master-space-crush',
  space: 'master-space-reverb',
  pdcSum: 'master-space-pdc-sum',
  limiter: 'master-space-limiter',
  outputMeter: 'master-space-output-meter'
} as const;

export const WORKLET_FILES = {
  eq: 'worklets/eq-processor.js',
  comp: 'worklets/comp-processor.js',
  crush: 'worklets/crush-processor.js',
  space: 'worklets/space-processor.js',
  pdcSum: 'worklets/pdc-sum-processor.js',
  limiter: 'worklets/limiter-processor.js',
  outputMeter: 'worklets/output-meter-processor.js'
} as const;

export interface MeterSnapshot {
  leftPeakDb: number;
  rightPeakDb: number;
  leftRmsDb: number;
  rightRmsDb: number;
  leftPeakHoldDb: number;
  rightPeakHoldDb: number;
  truePeakDb: number;
  lufsMomentary: number;
  lufsShortTerm: number;
  lufsIntegrated: number;
  compGrDb: number;
  limiterGrDb: number;
  limiterGrPeakHoldDb: number;
  totalGrDb: number;
  eqMudDynDb: number;
}

export interface TransportState {
  isPlaying: boolean;
  isLooping: boolean;
  currentTime: number;
  duration: number;
  sampleRate: number;
  trackName: string;
  isDemo: boolean;
  isExporting: boolean;
  exportProgress: number;
  statusText: string;
}

export interface AudioTrackInfo {
  name: string;
  sampleRate: number;
  duration: number;
  channels: number;
  bitDepth?: number;
  isDemo: boolean;
  waveformPeaks: Float32Array;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  sampleRate: number;
  frames: number;
  durationSec: number;
  format: ExportFormat;
}

export interface EqCurvePoint {
  freq: number;
  staticDb: number;
  dynamicDb: number;
}

export interface SpaceDecayPoint {
  timeSec: number;
  levelDb: number;
  amplitude: number;
}

export type TransportListener = (transport: TransportState) => void;
export type MeterListener = (meters: MeterSnapshot) => void;

export interface IMasterSpaceEngine {
  initDemo(): Promise<void>;
  loadAudioFile(file: File): Promise<AudioTrackInfo>;
  loadDemo(): Promise<AudioTrackInfo>;
  play(): Promise<void>;
  pause(): void;
  stop(): void;
  seek(seconds: number): void;
  setLoop(enabled: boolean): void;
  applyState(state: MasterSpaceState): void;
  resetMeters(): void;
  exportAudio(format: ExportFormat, onProgress?: (progress: number) => void): Promise<ExportResult>;
  getTransportState(): TransportState;
  getTrackInfo(): AudioTrackInfo | null;
  getMeterSnapshot(): MeterSnapshot;
  subscribeTransport(listener: TransportListener): () => void;
  subscribeMeters(listener: MeterListener): () => void;
  dispose(): Promise<void>;
}

export function createInitialMeterSnapshot(): MeterSnapshot {
  return {
    leftPeakDb: -96,
    rightPeakDb: -96,
    leftRmsDb: -96,
    rightRmsDb: -96,
    leftPeakHoldDb: -96,
    rightPeakHoldDb: -96,
    truePeakDb: -96,
    lufsMomentary: -70,
    lufsShortTerm: -70,
    lufsIntegrated: -70,
    compGrDb: 0,
    limiterGrDb: 0,
    limiterGrPeakHoldDb: 0,
    totalGrDb: 0,
    eqMudDynDb: 0
  };
}
