// Self-contained AudioWorkletProcessor for MASTER / SPACE Module 2: Bus Glue VCA Compressor
// Stereo-linked RMS/peak hybrid detector, 80 Hz Butterworth SC HPF, 6 dB soft knee, +18 dBFS soft clip.

class MasterSpaceCompProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    const fs = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.fs = fs;

    const opts = (options && options.processorOptions) || {};
    this.isOffline = Boolean(opts.isOffline);
    const init = opts.initialParams || {};

    this.smoothAlpha = 1 - Math.exp(-1 / (0.0015 * fs));
    this.rmsSmoothCoeff = Math.exp(-1 / (0.005 * fs));
    this.meterInterval = Math.max(1, Math.round(fs / 60));
    this.meterSampleCount = 0;

    // +18 dBFS soft-clip headroom for glue warmth
    this.clipHeadroom = Math.pow(10, 18 / 20);

    // Parameters (immediate init from initialParams for live/offline sample-0 parity)
    this.tBypass = init.compBypass ? 1 : 0;
    this.cBypass = this.tBypass;

    this.tThreshold = this.clamp(init.compThreshold, -40, 0, -14.0);
    this.cThreshold = this.tThreshold;

    this.tRatio = this.clamp(init.compRatio, 1, 20, 2.5);
    this.cRatio = this.tRatio;

    this.tAttack = this.clamp(init.compAttack, 0.1, 100, 18.0);
    this.cAttack = this.tAttack;

    this.tRelease = this.clamp(init.compRelease, 10, 1000, 120);
    this.cRelease = this.tRelease;

    this.tMakeup = this.clamp(init.compMakeup, -12, 12, 1.5);
    this.cMakeup = this.tMakeup;

    this.tScHpf = init.compScHpf !== undefined ? (init.compScHpf ? 1 : 0) : 1;
    this.cScHpf = this.tScHpf;

    // 2nd-order 80 Hz Butterworth sidechain HPF
    const fc = Math.min(fs * 0.45, 80);
    const w0 = (2 * Math.PI * fc) / fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * Math.SQRT1_2);
    const invA0 = 1 / (1 + alpha);
    this.scB0 = (1 + cosW0) * 0.5 * invA0;
    this.scB1 = -(1 + cosW0) * invA0;
    this.scB2 = this.scB0;
    this.scA1 = -2 * cosW0 * invA0;
    this.scA2 = (1 - alpha) * invA0;

    this.scz1L = 0; this.scz2L = 0;
    this.scz1R = 0; this.scz2R = 0;

    this.rmsEnvSq = 0;
    this.grDb = 0;
    this.attCoeff = Math.exp(-1 / (Math.max(0.0001, this.cAttack * 0.001) * fs));
    this.relCoeff = Math.exp(-1 / (Math.max(0.001, this.cRelease * 0.001) * fs));

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || msg.type !== 'params' || !msg.data) return;
      const d = msg.data;
      if (d.compBypass !== undefined) this.tBypass = d.compBypass ? 1 : 0;
      if (d.compThreshold !== undefined) this.tThreshold = this.clamp(d.compThreshold, -40, 0, this.tThreshold);
      if (d.compRatio !== undefined) this.tRatio = this.clamp(d.compRatio, 1, 20, this.tRatio);
      if (d.compAttack !== undefined) this.tAttack = this.clamp(d.compAttack, 0.1, 100, this.tAttack);
      if (d.compRelease !== undefined) this.tRelease = this.clamp(d.compRelease, 10, 1000, this.tRelease);
      if (d.compMakeup !== undefined) this.tMakeup = this.clamp(d.compMakeup, -12, 12, this.tMakeup);
      if (d.compScHpf !== undefined) this.tScHpf = d.compScHpf ? 1 : 0;
    };
  }

  clamp(val, min, max, fallback) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  }

  stepParam(cur, tgt, a) {
    const d = tgt - cur;
    return Math.abs(d) < 1e-6 ? tgt : cur + a * d;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0]) return true;
    const outL = output[0];
    const outR = output[1] || null;
    const input = inputs[0];
    if (!input || !input[0]) {
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const inL = input[0];
    const inR = input[1] || inL;
    const len = outL.length;
    const a = this.smoothAlpha;
    const rmsCoeff = this.rmsSmoothCoeff;
    const headroom = this.clipHeadroom;
    const invHeadroom = 1 / headroom;

    let scz1L = this.scz1L, scz2L = this.scz2L;
    let scz1R = this.scz1R, scz2R = this.scz2R;
    const scB0 = this.scB0, scB1 = this.scB1, scB2 = this.scB2;
    const scA1 = this.scA1, scA2 = this.scA2;

    for (let i = 0; i < len; i++) {
      this.cBypass = this.stepParam(this.cBypass, this.tBypass, a);
      this.cThreshold = this.stepParam(this.cThreshold, this.tThreshold, a);
      this.cRatio = this.stepParam(this.cRatio, this.tRatio, a);
      this.cMakeup = this.stepParam(this.cMakeup, this.tMakeup, a);
      this.cScHpf = this.stepParam(this.cScHpf, this.tScHpf, a);

      const prevAtt = this.cAttack;
      const prevRel = this.cRelease;
      this.cAttack = this.stepParam(this.cAttack, this.tAttack, a);
      this.cRelease = this.stepParam(this.cRelease, this.tRelease, a);
      if (this.cAttack !== prevAtt) {
        this.attCoeff = Math.exp(-1 / (Math.max(0.0001, this.cAttack * 0.001) * this.fs));
      }
      if (this.cRelease !== prevRel) {
        this.relCoeff = Math.exp(-1 / (Math.max(0.001, this.cRelease * 0.001) * this.fs));
      }

      const xL = inL[i];
      const xR = inR[i];

      // 80 Hz Butterworth sidechain HPF (run continuously, crossfade smoothly via cScHpf)
      const hpfL = scB0 * xL + scz1L;
      scz1L = scB1 * xL - scA1 * hpfL + scz2L;
      scz2L = scB2 * xL - scA2 * hpfL;

      const hpfR = scB0 * xR + scz1R;
      scz1R = scB1 * xR - scA1 * hpfR + scz2R;
      scz2R = scB2 * xR - scA2 * hpfR;

      if (Math.abs(scz1L) < 1e-20) scz1L = 0;
      if (Math.abs(scz2L) < 1e-20) scz2L = 0;
      if (Math.abs(scz1R) < 1e-20) scz1R = 0;
      if (Math.abs(scz2R) < 1e-20) scz2R = 0;

      const scL = xL + (hpfL - xL) * this.cScHpf;
      const scR = xR + (hpfR - xR) * this.cScHpf;

      // Stereo-linked RMS/peak hybrid detector (normalized so 0 dBFS sine -> 0 dBFS)
      const instPeak = Math.max(Math.abs(scL), Math.abs(scR));
      const instPower = scL * scL + scR * scR; // A^2 for stereo sine
      this.rmsEnvSq = rmsCoeff * this.rmsEnvSq + (1 - rmsCoeff) * instPower;
      if (this.rmsEnvSq < 1e-20) this.rmsEnvSq = 0;
      const rmsAmp = Math.sqrt(this.rmsEnvSq);
      const hybridAmp = 0.35 * instPeak + 0.65 * rmsAmp;

      const detectorDb = hybridAmp > 1e-10 ? 20 * Math.log10(hybridAmp) : -200;

      // 6 dB soft-knee gain computer
      let targetGrDb = 0;
      if (this.cRatio > 1.0001) {
        const slope = 1 - 1 / this.cRatio;
        const over = detectorDb - this.cThreshold;
        if (over >= 3.0) {
          targetGrDb = -over * slope;
        } else if (over > -3.0) {
          const x = over + 3.0;
          targetGrDb = -slope * ((x * x) / 12.0);
        }
      }

      // Attack/Release ballistics in dB domain (grDb <= 0)
      if (targetGrDb < this.grDb) {
        this.grDb = this.attCoeff * this.grDb + (1 - this.attCoeff) * targetGrDb;
      } else {
        this.grDb = this.relCoeff * this.grDb + (1 - this.relCoeff) * targetGrDb;
      }
      if (Math.abs(this.grDb) < 1e-12) this.grDb = 0;

      const gainLin = Math.pow(10, (this.grDb + this.cMakeup) / 20);
      const wetL = headroom * Math.tanh(xL * gainLin * invHeadroom);
      const wetR = headroom * Math.tanh(xR * gainLin * invHeadroom);

      const bp = this.cBypass;
      outL[i] = wetL + (xL - wetL) * bp;
      if (outR) outR[i] = wetR + (xR - wetR) * bp;
    }

    this.scz1L = scz1L; this.scz2L = scz2L;
    this.scz1R = scz1R; this.scz2R = scz2R;

    if (!this.isOffline) {
      this.meterSampleCount += len;
      if (this.meterSampleCount >= this.meterInterval) {
        this.meterSampleCount = 0;
        const reportedGr = this.cBypass > 0.99 ? 0 : this.grDb * (1 - this.cBypass);
        this.port.postMessage({
          type: 'compMeter',
          compGrDb: reportedGr
        });
      }
    }

    return true;
  }
}

registerProcessor('master-space-comp', MasterSpaceCompProcessor);
