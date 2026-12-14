import {
  AudioTrackInfo,
  ExportResult,
  IMasterSpaceEngine,
  MeterListener,
  MeterSnapshot,
  TOTAL_PDC_LATENCY_SAMPLES,
  TransportListener,
  TransportState,
  WORKLET_FILES,
  WORKLET_PROCESSOR_NAMES,
  createInitialMeterSnapshot
} from '../core/audioEngineTypes';
import { ExportFormat, MasterSpaceState } from '../core/parameterSchema';
import { StateStore } from '../core/stateStore';
import { DEMO_SAMPLE_RATE, generateBoomBapDemo } from './demoBeatGenerator';
import { encodeMp3Stereo320 } from './mp3Encoder';
import { parseNativeAudioHeader } from './sampleRateParser';
import { encodeWavStereo } from './wavEncoder';

interface ProcessingGraph {
  inputGain: GainNode;
  eq: AudioWorkletNode;
  comp: AudioWorkletNode;
  crush: AudioWorkletNode;
  space: AudioWorkletNode;
  pdcSum: AudioWorkletNode;
  limiter: AudioWorkletNode;
  outputMeter: AudioWorkletNode;
}

const WAVEFORM_BINS = 240;

function resolveWorkletUrl(relativePath: string): string {
  if (typeof window === 'undefined') return relativePath;
  const inlineWorklets = (
    window as unknown as { __MASTER_SPACE_INLINE_WORKLETS__?: Record<string, string> }
  ).__MASTER_SPACE_INLINE_WORKLETS__;
  if (inlineWorklets && typeof inlineWorklets[relativePath] === 'string') {
    return inlineWorklets[relativePath];
  }
  const metaEnv = (import.meta as unknown as { env?: { BASE_URL?: string } }).env;
  const base = metaEnv?.BASE_URL ?? './';
  const baseUrl = new URL(base, window.location.href);
  return new URL(relativePath, baseUrl).href;
}

function computeWaveformPeaks(
  left: Float32Array,
  right: Float32Array,
  bins = WAVEFORM_BINS
): Float32Array {
  const peaks = new Float32Array(bins);
  const totalFrames = Math.min(left.length, right.length);
  if (totalFrames <= 0) return peaks;

  const framesPerBin = totalFrames / bins;
  for (let b = 0; b < bins; b++) {
    const start = Math.floor(b * framesPerBin);
    const end = Math.min(totalFrames, Math.max(start + 1, Math.floor((b + 1) * framesPerBin)));
    const step = Math.max(1, Math.floor((end - start) / 512));
    let maxAmp = 0;
    for (let i = start; i < end; i += step) {
      const aL = Math.abs(left[i]);
      const aR = Math.abs(right[i]);
      if (aL > maxAmp) maxAmp = aL;
      if (aR > maxAmp) maxAmp = aR;
    }
    peaks[b] = Math.min(1, maxAmp);
  }
  return peaks;
}

function buildSanitizedBaseName(trackName: string): string {
  const withoutExt = trackName.replace(/\.[^/.]+$/, '');
  const clean = withoutExt.replace(/[^a-zA-Z0-9_\-]+/g, '_').replace(/^_+|_+$/g, '');
  return clean || 'MASTER_SPACE';
}

export class MasterSpaceEngine implements IMasterSpaceEngine {
  private readonly store: StateStore;
  private unsubscribeStore: (() => void) | null = null;
  private latestState: MasterSpaceState;

  private ctx: AudioContext | null = null;
  private graph: ProcessingGraph | null = null;
  private graphReadyPromise: Promise<ProcessingGraph> | null = null;

  private leftRaw: Float32Array | null = null;
  private rightRaw: Float32Array | null = null;
  private audioBuffer: AudioBuffer | null = null;
  private nativeSampleRate = DEMO_SAMPLE_RATE;
  private trackInfo: AudioTrackInfo | null = null;

  private sourceNode: AudioBufferSourceNode | null = null;
  private playStartCtxTime = 0;
  private playStartOffset = 0;
  private pauseOffset = 0;
  private loadGeneration = 0;
  private playAbortSeq = 0;
  private isStartingPlay = false;

  private rafId: number | null = null;
  private intervalId: ReturnType<typeof setInterval> | null = null;

  private meters: MeterSnapshot = createInitialMeterSnapshot();
  private transport: TransportState = {
    isPlaying: false,
    isLooping: true,
    currentTime: 0,
    duration: 0,
    sampleRate: DEMO_SAMPLE_RATE,
    trackName: 'BOOM_BAP_DEMO_88BPM.wav',
    isDemo: true,
    isExporting: false,
    exportProgress: 0,
    statusText: 'INITIALIZING'
  };

  private readonly transportListeners = new Set<TransportListener>();
  private readonly meterListeners = new Set<MeterListener>();

  constructor(store: StateStore) {
    this.store = store;
    this.latestState = store.getState();
    this.unsubscribeStore = store.subscribe((snapshot) => {
      this.applyState(snapshot.state);
    });

    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__MASTER_SPACE_DEBUG__ = {
        getEngine: () => this,
        getContextInfo: () => ({
          state: this.ctx?.state ?? 'uninitialized',
          sampleRate: this.ctx?.sampleRate ?? this.nativeSampleRate,
          trackSampleRate: this.nativeSampleRate,
          duration: this.trackInfo?.duration ?? 0
        }),
        getMeters: () => ({ ...this.meters }),
        getTransport: () => ({ ...this.transport })
      };
    }
  }

  public async initDemo(): Promise<void> {
    if (this.leftRaw && this.rightRaw && this.trackInfo) return;
    await this.loadDemo();
  }

  public async loadDemo(): Promise<AudioTrackInfo> {
    const seq = ++this.loadGeneration;
    this.stop();

    const demo = generateBoomBapDemo(DEMO_SAMPLE_RATE);
    if (seq !== this.loadGeneration && this.trackInfo) {
      return this.trackInfo;
    }

    if (this.ctx && this.ctx.sampleRate !== demo.sampleRate) {
      await this.teardownContext();
    }

    this.leftRaw = demo.left;
    this.rightRaw = demo.right;
    this.audioBuffer = null;
    this.nativeSampleRate = demo.sampleRate;
    this.pauseOffset = 0;

    const peaks = computeWaveformPeaks(demo.left, demo.right, WAVEFORM_BINS);
    const info: AudioTrackInfo = {
      name: 'BOOM_BAP_DEMO_88BPM.wav',
      sampleRate: demo.sampleRate,
      duration: demo.durationSec,
      channels: 2,
      bitDepth: 24,
      isDemo: true,
      waveformPeaks: peaks
    };
    this.trackInfo = info;

    this.transport = {
      ...this.transport,
      isPlaying: false,
      currentTime: 0,
      duration: info.duration,
      sampleRate: info.sampleRate,
      trackName: info.name,
      isDemo: true,
      statusText: 'DEMO LOADED'
    };

    this.resetMeters();
    this.notifyTransport();
    return info;
  }

  public async loadAudioFile(file: File): Promise<AudioTrackInfo> {
    const seq = ++this.loadGeneration;
    this.stop();

    this.transport = {
      ...this.transport,
      statusText: `LOADING ${file.name.toUpperCase()}`
    };
    this.notifyTransport();

    const arrayBuffer = await file.arrayBuffer();
    if (seq !== this.loadGeneration && this.trackInfo) {
      return this.trackInfo;
    }

    const parsed = parseNativeAudioHeader(arrayBuffer);
    let nativeRate = parsed.sampleRate;

    if (!nativeRate || nativeRate < 8000 || nativeRate > 384000) {
      // Probe with OfflineAudioContext (zero autoplay console warning) or fallback AudioContext
      if (typeof OfflineAudioContext !== 'undefined') {
        const probeOff = new OfflineAudioContext(2, 1, 48000);
        const probed = await probeOff.decodeAudioData(arrayBuffer.slice(0));
        nativeRate = probed.sampleRate || 48000;
      } else {
        const probeCtx = new AudioContext();
        try {
          const probed = await probeCtx.decodeAudioData(arrayBuffer.slice(0));
          nativeRate = probed.sampleRate || 48000;
        } finally {
          await probeCtx.close().catch(() => {});
        }
      }
    }

    if (seq !== this.loadGeneration && this.trackInfo) {
      return this.trackInfo;
    }

    if (this.ctx && this.ctx.sampleRate !== nativeRate) {
      await this.teardownContext();
    }

    // Decode strictly at nativeRate using existing AudioContext (if matching) or OfflineAudioContext
    let decoded: AudioBuffer;
    if (this.ctx && this.ctx.sampleRate === nativeRate) {
      decoded = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    } else if (typeof OfflineAudioContext !== 'undefined') {
      const decodeCtx = new OfflineAudioContext(2, 1, nativeRate);
      decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
    } else {
      this.ctx = new AudioContext({ sampleRate: nativeRate });
      decoded = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    }

    if (seq !== this.loadGeneration && this.trackInfo) {
      return this.trackInfo;
    }

    const leftRaw = new Float32Array(decoded.getChannelData(0));
    const rightRaw =
      decoded.numberOfChannels > 1
        ? new Float32Array(decoded.getChannelData(1))
        : new Float32Array(leftRaw);

    this.leftRaw = leftRaw;
    this.rightRaw = rightRaw;
    this.audioBuffer = null;
    this.nativeSampleRate = decoded.sampleRate || nativeRate;
    this.pauseOffset = 0;

    const durationSec = decoded.length / this.nativeSampleRate;
    const peaks = computeWaveformPeaks(leftRaw, rightRaw, WAVEFORM_BINS);
    const info: AudioTrackInfo = {
      name: file.name,
      sampleRate: this.nativeSampleRate,
      duration: durationSec,
      channels: parsed.channels ?? decoded.numberOfChannels,
      bitDepth: parsed.bitDepth ?? undefined,
      isDemo: false,
      waveformPeaks: peaks
    };
    this.trackInfo = info;

    this.transport = {
      ...this.transport,
      isPlaying: false,
      currentTime: 0,
      duration: info.duration,
      sampleRate: info.sampleRate,
      trackName: info.name,
      isDemo: false,
      statusText: 'READY'
    };

    this.resetMeters();
    this.notifyTransport();
    return info;
  }

  public async play(): Promise<void> {
    if (this.transport.isPlaying || this.isStartingPlay) return;
    this.isStartingPlay = true;
    const playSeq = ++this.playAbortSeq;

    try {
      if (!this.leftRaw || !this.rightRaw || !this.trackInfo) {
        await this.initDemo();
      }
      if (playSeq !== this.playAbortSeq) return;

      // Create/reuse AudioContext and resume synchronously before async worklet loading
      // so browser user-activation guarantees first-click playback!
      if (!this.ctx || this.ctx.sampleRate !== this.nativeSampleRate) {
        if (this.ctx) {
          await this.teardownContext();
          if (playSeq !== this.playAbortSeq) return;
        }
        this.ctx = new AudioContext({ sampleRate: this.nativeSampleRate });
      }

      const resumePromise =
        this.ctx.state === 'suspended' ? this.ctx.resume() : Promise.resolve();

      const [, graph] = await Promise.all([resumePromise, this.ensureGraphReady(this.ctx)]);
      if (playSeq !== this.playAbortSeq) return;

      if (!this.leftRaw || !this.rightRaw || !this.trackInfo || !this.ctx) {
        return;
      }

      const buffer = this.ensureAudioBuffer(this.ctx, this.leftRaw, this.rightRaw);
      const duration = buffer.duration;
      let offset = this.pauseOffset;
      if (offset >= duration - 0.001 || offset < 0) {
        offset = 0;
        this.pauseOffset = 0;
      }

      this.startSourceAt(this.ctx, graph, buffer, offset);

      this.transport = {
        ...this.transport,
        isPlaying: true,
        currentTime: offset,
        duration,
        sampleRate: this.ctx.sampleRate,
        statusText: 'PLAYING'
      };

      this.startTransportTicker();
      this.notifyTransport();
    } finally {
      this.isStartingPlay = false;
    }
  }

  public pause(): void {
    this.playAbortSeq++;
    this.isStartingPlay = false;
    if (!this.transport.isPlaying) return;

    const currentPos = this.computeCurrentPlayPosition();
    this.pauseOffset = currentPos;
    this.stopSourceNode();
    this.stopTransportTicker();

    this.transport = {
      ...this.transport,
      isPlaying: false,
      currentTime: currentPos,
      statusText: 'PAUSED'
    };

    this.settleInstantaneousMeters();
    this.notifyTransport();
  }

  public stop(): void {
    this.playAbortSeq++;
    this.isStartingPlay = false;
    this.stopSourceNode();
    this.stopTransportTicker();
    this.pauseOffset = 0;

    if (this.graph) {
      this.graph.outputMeter.port.postMessage({ type: 'resetTransportMeters' });
    }

    this.transport = {
      ...this.transport,
      isPlaying: false,
      currentTime: 0,
      statusText: 'STOPPED'
    };

    this.settleInstantaneousMeters();
    this.notifyTransport();
  }

  public seek(seconds: number): void {
    const duration = this.trackInfo?.duration ?? 0;
    const clamped = Math.max(0, Math.min(seconds, duration));
    this.pauseOffset = clamped;

    if (this.transport.isPlaying && this.ctx && this.graph && this.leftRaw && this.rightRaw) {
      const buffer = this.ensureAudioBuffer(this.ctx, this.leftRaw, this.rightRaw);
      let startOffset = clamped;
      if (startOffset >= duration - 0.001) {
        if (this.transport.isLooping) {
          startOffset = 0;
        } else {
          this.stop();
          return;
        }
      }
      this.startSourceAt(this.ctx, this.graph, buffer, startOffset);
      this.pauseOffset = startOffset;
      this.transport = {
        ...this.transport,
        currentTime: startOffset
      };
    } else {
      this.transport = {
        ...this.transport,
        currentTime: clamped
      };
    }

    this.notifyTransport();
  }

  public setLoop(enabled: boolean): void {
    this.transport = {
      ...this.transport,
      isLooping: enabled
    };
    if (this.sourceNode) {
      this.sourceNode.loop = enabled;
    }
    this.notifyTransport();
  }

  public applyState(state: MasterSpaceState): void {
    this.latestState = { ...state };
    if (!this.graph) return;

    const msg = { type: 'params', data: this.latestState };
    this.graph.eq.port.postMessage(msg);
    this.graph.comp.port.postMessage(msg);
    this.graph.crush.port.postMessage(msg);
    this.graph.space.port.postMessage(msg);
    this.graph.pdcSum.port.postMessage(msg);
    this.graph.limiter.port.postMessage(msg);
    this.graph.outputMeter.port.postMessage(msg);
  }

  public resetMeters(): void {
    this.meters = createInitialMeterSnapshot();
    if (this.graph) {
      this.graph.limiter.port.postMessage({ type: 'resetPeak' });
      this.graph.outputMeter.port.postMessage({ type: 'resetMeters' });
    }
    this.notifyMeters();
  }

  public async exportAudio(
    format: ExportFormat,
    onProgress?: (progress: number) => void
  ): Promise<ExportResult> {
    if (!this.leftRaw || !this.rightRaw || !this.trackInfo) {
      await this.initDemo();
    }
    if (!this.leftRaw || !this.rightRaw || !this.trackInfo) {
      throw new Error('No audio track loaded for export.');
    }

    const sourceLength = this.leftRaw.length;
    const nativeRate = this.nativeSampleRate;
    const renderFrames = sourceLength + TOTAL_PDC_LATENCY_SAMPLES;
    const exportState = this.store.getState();

    const report = (p: number): void => {
      const clamped = Math.max(0, Math.min(1, p));
      this.transport = {
        ...this.transport,
        isExporting: true,
        exportProgress: clamped,
        statusText: `EXPORTING ${Math.round(clamped * 100)}%`
      };
      onProgress?.(clamped);
      this.notifyTransport();
    };

    this.transport = {
      ...this.transport,
      isExporting: true,
      exportProgress: 0,
      statusText: 'EXPORTING...'
    };
    this.notifyTransport();

    let renderPulseTimer: ReturnType<typeof setInterval> | null = null;

    try {
      report(0.04);

      const offlineCtx = new OfflineAudioContext(2, renderFrames, nativeRate);
      await Promise.all(
        Object.values(WORKLET_FILES).map((file) =>
          offlineCtx.audioWorklet.addModule(resolveWorkletUrl(file))
        )
      );
      report(0.14);

      const offlineGraph = this.createProcessingGraph(offlineCtx, exportState, true);
      const offlineBuffer = offlineCtx.createBuffer(2, sourceLength, nativeRate);
      offlineBuffer.getChannelData(0).set(this.leftRaw);
      offlineBuffer.getChannelData(1).set(this.rightRaw);

      const offlineSrc = offlineCtx.createBufferSource();
      offlineSrc.buffer = offlineBuffer;
      offlineSrc.connect(offlineGraph.inputGain);
      offlineSrc.start(0);

      let simulatedP = 0.2;
      report(simulatedP);
      renderPulseTimer = setInterval(() => {
        simulatedP = Math.min(0.6, simulatedP + 0.04);
        report(simulatedP);
      }, 120);

      const rendered = await offlineCtx.startRendering();
      if (renderPulseTimer !== null) {
        clearInterval(renderPulseTimer);
        renderPulseTimer = null;
      }
      report(0.65);

      const ch0 = rendered.getChannelData(0);
      const ch1 = rendered.getChannelData(1);
      const outLeft = ch0.slice(
        TOTAL_PDC_LATENCY_SAMPLES,
        TOTAL_PDC_LATENCY_SAMPLES + sourceLength
      );
      const outRight = ch1.slice(
        TOTAL_PDC_LATENCY_SAMPLES,
        TOTAL_PDC_LATENCY_SAMPLES + sourceLength
      );

      const baseName = buildSanitizedBaseName(this.trackInfo.name);
      let blob: Blob;
      let filename: string;
      let outSampleRate = nativeRate;

      if (format === 'wav24') {
        const wavBuffer = encodeWavStereo(outLeft, outRight, nativeRate, 24);
        blob = new Blob([wavBuffer], { type: 'audio/wav' });
        filename = `${baseName}_MASTER_SPACE.wav`;
        report(1.0);
      } else if (format === 'wav16') {
        const wavBuffer = encodeWavStereo(outLeft, outRight, nativeRate, 16);
        blob = new Blob([wavBuffer], { type: 'audio/wav' });
        filename = `${baseName}_MASTER_SPACE.wav`;
        report(1.0);
      } else {
        const mp3 = await encodeMp3Stereo320(outLeft, outRight, nativeRate, (p) => {
          report(0.65 + 0.35 * p);
        });
        const cleanBytes = new Uint8Array(mp3.buffer.length);
        cleanBytes.set(mp3.buffer);
        blob = new Blob([cleanBytes], { type: 'audio/mpeg' });
        filename = `${baseName}_MASTER_SPACE.mp3`;
        outSampleRate = mp3.encodedSampleRate;
        report(1.0);
      }

      return {
        blob,
        filename,
        sampleRate: outSampleRate,
        frames: outLeft.length,
        durationSec: outLeft.length / nativeRate,
        format
      };
    } finally {
      if (renderPulseTimer !== null) {
        clearInterval(renderPulseTimer);
      }
      this.transport = {
        ...this.transport,
        isExporting: false,
        exportProgress: 0,
        statusText: this.transport.isPlaying ? 'PLAYING' : 'READY'
      };
      this.notifyTransport();
    }
  }

  public getTransportState(): TransportState {
    return { ...this.transport };
  }

  public getTrackInfo(): AudioTrackInfo | null {
    return this.trackInfo;
  }

  public getMeterSnapshot(): MeterSnapshot {
    return { ...this.meters };
  }

  public subscribeTransport(listener: TransportListener): () => void {
    this.transportListeners.add(listener);
    listener(this.getTransportState());
    return () => {
      this.transportListeners.delete(listener);
    };
  }

  public subscribeMeters(listener: MeterListener): () => void {
    this.meterListeners.add(listener);
    listener(this.getMeterSnapshot());
    return () => {
      this.meterListeners.delete(listener);
    };
  }

  public async dispose(): Promise<void> {
    if (this.unsubscribeStore) {
      this.unsubscribeStore();
      this.unsubscribeStore = null;
    }
    this.stop();
    await this.teardownContext();
    this.transportListeners.clear();
    this.meterListeners.clear();
  }

  private async ensureGraphReady(ctx: AudioContext): Promise<ProcessingGraph> {
    if (this.graph) return this.graph;
    if (this.graphReadyPromise) return this.graphReadyPromise;

    this.graphReadyPromise = (async () => {
      await Promise.all(
        Object.values(WORKLET_FILES).map((file) =>
          ctx.audioWorklet.addModule(resolveWorkletUrl(file))
        )
      );

      const graph = this.createProcessingGraph(ctx, this.latestState, false);
      this.attachLiveMeterPorts(graph);
      this.graph = graph;
      // Push latest state once attached in case store updated while modules loaded
      this.applyState(this.latestState);
      return graph;
    })();

    try {
      return await this.graphReadyPromise;
    } catch (err) {
      this.graphReadyPromise = null;
      throw err;
    }
  }

  private createProcessingGraph(
    ctx: BaseAudioContext,
    initialState: MasterSpaceState,
    isOffline: boolean
  ): ProcessingGraph {
    const inputGain = ctx.createGain();
    inputGain.gain.value = 1.0;
    inputGain.channelCount = 2;
    inputGain.channelCountMode = 'explicit';

    const baseOpts = {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit' as ChannelCountMode,
      processorOptions: {
        initialParams: { ...initialState },
        isOffline
      }
    };

    const eq = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.eq, baseOpts);
    const comp = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.comp, baseOpts);
    const crush = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.crush, baseOpts);
    const space = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.space, baseOpts);

    const pdcSum = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.pdcSum, {
      numberOfInputs: 3,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: {
        initialParams: { ...initialState },
        isOffline
      }
    });

    const limiter = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.limiter, baseOpts);

    const outputMeter = new AudioWorkletNode(ctx, WORKLET_PROCESSOR_NAMES.outputMeter, {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      processorOptions: {
        initialParams: { ...initialState },
        isOffline
      }
    });

    // Exact Section 3 Signal Flow
    inputGain.connect(eq);
    eq.connect(comp);
    comp.connect(pdcSum, 0, 0); // Dry Unity
    comp.connect(crush);
    crush.connect(pdcSum, 0, 1); // Crush Parallel
    comp.connect(space);
    space.connect(pdcSum, 0, 2); // Space Parallel
    pdcSum.connect(limiter);
    limiter.connect(outputMeter, 0, 0); // Processed
    inputGain.connect(outputMeter, 0, 1); // RawInput (96-sample PDC Bypass)
    outputMeter.connect(ctx.destination);

    return { inputGain, eq, comp, crush, space, pdcSum, limiter, outputMeter };
  }

  private attachLiveMeterPorts(graph: ProcessingGraph): void {
    graph.eq.port.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg && msg.type === 'eqMeter' && typeof msg.eqMudDynDb === 'number') {
        this.meters.eqMudDynDb = msg.eqMudDynDb;
      }
    };

    graph.comp.port.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg && msg.type === 'compMeter' && typeof msg.compGrDb === 'number') {
        this.meters.compGrDb = msg.compGrDb;
        this.meters.totalGrDb = this.meters.compGrDb + this.meters.limiterGrDb;
      }
    };

    graph.limiter.port.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (msg && msg.type === 'limiterMeter') {
        if (typeof msg.limiterGrDb === 'number') {
          this.meters.limiterGrDb = msg.limiterGrDb;
        }
        if (typeof msg.limiterGrPeakHoldDb === 'number') {
          this.meters.limiterGrPeakHoldDb = msg.limiterGrPeakHoldDb;
        }
        this.meters.totalGrDb = this.meters.compGrDb + this.meters.limiterGrDb;
      }
    };

    graph.outputMeter.port.onmessage = (e: MessageEvent) => {
      const msg = e.data;
      if (!msg || msg.type !== 'outputMeter') return;

      if (Number.isFinite(msg.leftPeakDb)) this.meters.leftPeakDb = msg.leftPeakDb;
      if (Number.isFinite(msg.rightPeakDb)) this.meters.rightPeakDb = msg.rightPeakDb;
      if (Number.isFinite(msg.leftRmsDb)) this.meters.leftRmsDb = msg.leftRmsDb;
      if (Number.isFinite(msg.rightRmsDb)) this.meters.rightRmsDb = msg.rightRmsDb;
      if (Number.isFinite(msg.leftPeakHoldDb)) this.meters.leftPeakHoldDb = msg.leftPeakHoldDb;
      if (Number.isFinite(msg.rightPeakHoldDb)) this.meters.rightPeakHoldDb = msg.rightPeakHoldDb;
      if (Number.isFinite(msg.truePeakDb)) this.meters.truePeakDb = msg.truePeakDb;
      if (Number.isFinite(msg.lufsMomentary)) this.meters.lufsMomentary = msg.lufsMomentary;
      if (Number.isFinite(msg.lufsShortTerm)) this.meters.lufsShortTerm = msg.lufsShortTerm;
      if (Number.isFinite(msg.lufsIntegrated)) this.meters.lufsIntegrated = msg.lufsIntegrated;

      this.notifyMeters();
    };
  }

  private ensureAudioBuffer(
    ctx: AudioContext,
    left: Float32Array,
    right: Float32Array
  ): AudioBuffer {
    if (
      this.audioBuffer &&
      this.audioBuffer.sampleRate === ctx.sampleRate &&
      this.audioBuffer.length === left.length
    ) {
      return this.audioBuffer;
    }

    const frames = Math.min(left.length, right.length);
    const buf = ctx.createBuffer(2, frames, ctx.sampleRate);
    buf.getChannelData(0).set(left.subarray(0, frames));
    buf.getChannelData(1).set(right.subarray(0, frames));
    this.audioBuffer = buf;
    return buf;
  }

  private startSourceAt(
    ctx: AudioContext,
    graph: ProcessingGraph,
    buffer: AudioBuffer,
    offsetSec: number
  ): void {
    this.stopSourceNode();

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = this.transport.isLooping;
    src.loopStart = 0;
    src.loopEnd = buffer.duration;
    src.connect(graph.inputGain);

    src.onended = () => {
      if (this.sourceNode === src && this.transport.isPlaying && !this.transport.isLooping) {
        this.sourceNode = null;
        this.pauseOffset = 0;
        this.stopTransportTicker();
        this.transport = {
          ...this.transport,
          isPlaying: false,
          currentTime: 0,
          statusText: 'READY'
        };
        this.settleInstantaneousMeters();
        this.notifyTransport();
      }
    };

    this.playStartCtxTime = ctx.currentTime;
    this.playStartOffset = offsetSec;
    this.sourceNode = src;
    src.start(0, offsetSec);
  }

  private stopSourceNode(): void {
    const src = this.sourceNode;
    if (!src) return;
    this.sourceNode = null;
    src.onended = null;
    try {
      src.stop();
    } catch {
      // Ignore already-stopped source
    }
    try {
      src.disconnect();
    } catch {
      // Ignore already-disconnected source
    }
  }

  private computeCurrentPlayPosition(): number {
    const duration = this.trackInfo?.duration ?? 0;
    if (!this.ctx || !this.transport.isPlaying || duration <= 0) {
      return this.pauseOffset;
    }
    const elapsed = Math.max(0, this.ctx.currentTime - this.playStartCtxTime);
    const pos = this.playStartOffset + elapsed;
    if (this.transport.isLooping) {
      return pos % duration;
    }
    return Math.min(duration, pos);
  }

  private startTransportTicker(): void {
    this.stopTransportTicker();

    const tick = (): void => {
      if (!this.transport.isPlaying) return;
      const pos = this.computeCurrentPlayPosition();
      if (Math.abs(pos - this.transport.currentTime) >= 1e-4) {
        this.transport = {
          ...this.transport,
          currentTime: pos
        };
        this.notifyTransport();
      }
      if (typeof requestAnimationFrame !== 'undefined') {
        this.rafId = requestAnimationFrame(tick);
      }
    };

    if (typeof requestAnimationFrame !== 'undefined') {
      this.rafId = requestAnimationFrame(tick);
    } else {
      this.intervalId = setInterval(tick, 33);
    }
  }

  private stopTransportTicker(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  private async teardownContext(): Promise<void> {
    this.stopSourceNode();
    this.stopTransportTicker();

    if (this.graph) {
      const nodes = [
        this.graph.eq,
        this.graph.comp,
        this.graph.crush,
        this.graph.space,
        this.graph.pdcSum,
        this.graph.limiter,
        this.graph.outputMeter
      ];
      for (const n of nodes) {
        n.port.onmessage = null;
        try {
          n.disconnect();
        } catch {
          // Ignore
        }
      }
      try {
        this.graph.inputGain.disconnect();
      } catch {
        // Ignore
      }
      this.graph = null;
    }

    this.graphReadyPromise = null;
    this.audioBuffer = null;

    if (this.ctx) {
      const oldCtx = this.ctx;
      this.ctx = null;
      await oldCtx.close().catch(() => {});
    }
  }

  private settleInstantaneousMeters(): void {
    this.meters.leftPeakDb = -96;
    this.meters.rightPeakDb = -96;
    this.meters.leftRmsDb = -96;
    this.meters.rightRmsDb = -96;
    this.meters.compGrDb = 0;
    this.meters.limiterGrDb = 0;
    this.meters.totalGrDb = 0;
    this.meters.eqMudDynDb = 0;
    this.notifyMeters();
  }

  private notifyTransport(): void {
    const snap = this.getTransportState();
    for (const listener of this.transportListeners) {
      listener(snap);
    }
  }

  private notifyMeters(): void {
    const snap = this.getMeterSnapshot();
    for (const listener of this.meterListeners) {
      listener(snap);
    }
  }
}
