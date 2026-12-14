// Self-contained AudioWorkletProcessor for MASTER / SPACE Module 5: True-Peak Brickwall Lookahead Limiter
// 48-tap (4x12 polyphase) Blackman-windowed sinc oversampled true-peak detector (6-sample group delay)
// + 58-sample lookahead ring buffer = EXACT 64-sample fixed latency (LIMITER_LATENCY_SAMPLES) in ALL 1X/2X/4X modes.

class MasterSpaceLimiterProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    const fs = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.fs = fs;

    const opts = (options && options.processorOptions) || {};
    this.isOffline = Boolean(opts.isOffline);
    const init = opts.initialParams || {};

    this.smoothAlpha = 1 - Math.exp(-1 / (0.0015 * fs));
    this.meterInterval = Math.max(1, Math.round(fs / 60));
    this.meterSampleCount = 0;

    // Parameters (instant init from initialParams for live/offline sample-0 parity)
    this.tBypass = init.limitBypass ? 1 : 0;
    this.cBypass = this.tBypass;

    this.tDriveDb = this.clamp(init.limitDrive, 0, 12, 1.5);
    this.cDriveDb = this.tDriveDb;

    this.oversampling = (init.limitOversampling === 1 || init.limitOversampling === 2 || init.limitOversampling === 4)
      ? init.limitOversampling
      : 4;
    this.truePeak = init.limitTruePeak !== undefined ? Boolean(init.limitTruePeak) : true;

    this.tCeilingDb = this.clamp(init.limitCeiling, -6.0, -0.1, -0.3);
    this.cCeilingDb = this.tCeilingDb;

    // Build 48-tap (4 polyphase branches x 12 taps) Blackman-windowed sinc interpolator
    // Phase 0 is centered at m=6 (exact 6-sample integer delay: [0,0,0,0,0,0, 1, 0,0,0,0,0])
    this.phaseTaps = [
      new Float64Array(12),
      new Float64Array(12),
      new Float64Array(12),
      new Float64Array(12)
    ];
    for (let p = 0; p < 4; p++) {
      const taps = this.phaseTaps[p];
      let sum = 0;
      for (let m = 0; m < 12; m++) {
        const t = (m - 6) + p * 0.25;
        if (Math.abs(t) >= 6) {
          taps[m] = 0;
          continue;
        }
        const s = Math.abs(t) < 1e-9 ? 1.0 : Math.sin(Math.PI * t) / (Math.PI * t);
        const w = 0.42 + 0.5 * Math.cos((Math.PI * t) / 6) + 0.08 * Math.cos((2 * Math.PI * t) / 6);
        taps[m] = s * w;
        sum += taps[m];
      }
      const invSum = sum !== 0 ? 1 / sum : 1;
      for (let m = 0; m < 12; m++) taps[m] *= invSum;
    }

    // 16-sample history buffer for 12-tap polyphase filter (6-sample group delay)
    this.histMask = 15;
    this.histDrivenL = new Float64Array(16);
    this.histDrivenR = new Float64Array(16);
    this.histDryL = new Float64Array(16);
    this.histDryR = new Float64Array(16);
    this.histIdx = 0;

    // 58-sample lookahead ring buffer (6 + 58 = 64 samples total latency)
    this.laLen = 58;
    this.laMask = 63;
    this.laDrivenL = new Float64Array(64);
    this.laDrivenR = new Float64Array(64);
    this.laDryL = new Float64Array(64);
    this.laDryR = new Float64Array(64);
    this.laReqGain = new Float64Array(64);
    this.laReqGain.fill(1.0);
    this.laWriteIdx = 0;

    // Lookahead attack & dual-stage release ballistics (in dB <= 0)
    this.fastAttCoeff = Math.exp(-1 / 8.0); // ~99.93% settled across 58-sample lookahead
    this.slowAttCoeff = Math.exp(-1 / (0.020 * fs));
    this.fastRelCoeff = Math.exp(-1 / (0.035 * fs));
    this.slowRelCoeff = Math.exp(-1 / (0.180 * fs));

    this.fastGrDb = 0;
    this.slowGrDb = 0;
    this.currentGrDb = 0;
    this.peakHoldGrDb = 0;

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg) return;
      if (msg.type === 'resetPeak' || msg.type === 'resetMeters') {
        this.peakHoldGrDb = 0;
        return;
      }
      if (msg.type === 'params' && msg.data) {
        const d = msg.data;
        if (d.limitBypass !== undefined) this.tBypass = d.limitBypass ? 1 : 0;
        if (d.limitDrive !== undefined) this.tDriveDb = this.clamp(d.limitDrive, 0, 12, this.tDriveDb);
        if (d.limitCeiling !== undefined) this.tCeilingDb = this.clamp(d.limitCeiling, -6.0, -0.1, this.tCeilingDb);
        if (d.limitOversampling === 1 || d.limitOversampling === 2 || d.limitOversampling === 4) {
          this.oversampling = d.limitOversampling;
        }
        if (d.limitTruePeak !== undefined) this.truePeak = Boolean(d.limitTruePeak);
      }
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
    const hasIn = Boolean(input && input[0]);
    const inL = hasIn ? input[0] : null;
    const inR = hasIn ? (input[1] || input[0]) : null;
    const len = outL.length;

    const a = this.smoothAlpha;
    const hMask = this.histMask;
    const laMask = this.laMask;
    const laLen = this.laLen;

    const p0 = this.phaseTaps[0];
    const p1 = this.phaseTaps[1];
    const p2 = this.phaseTaps[2];
    const p3 = this.phaseTaps[3];

    for (let i = 0; i < len; i++) {
      this.cBypass = this.stepParam(this.cBypass, this.tBypass, a);
      this.cDriveDb = this.stepParam(this.cDriveDb, this.tDriveDb, a);
      this.cCeilingDb = this.stepParam(this.cCeilingDb, this.tCeilingDb, a);

      const driveLin = Math.pow(10, this.cDriveDb / 20);
      const ceilingLin = Math.pow(10, this.cCeilingDb / 20);

      const rawL = inL ? inL[i] : 0;
      const rawR = inR ? inR[i] : 0;

      // Push into 16-sample polyphase history buffer (6-sample group delay)
      const hIdx = this.histIdx;
      this.histDryL[hIdx] = rawL;
      this.histDryR[hIdx] = rawR;
      this.histDrivenL[hIdx] = rawL * driveLin;
      this.histDrivenR[hIdx] = rawR * driveLin;

      const delayed6Idx = (hIdx - 6) & hMask;
      const d6DryL = this.histDryL[delayed6Idx];
      const d6DryR = this.histDryR[delayed6Idx];
      const d6DrvL = this.histDrivenL[delayed6Idx];
      const d6DrvR = this.histDrivenR[delayed6Idx];

      // Inter-sample peak detection across polyphase phases (exact 6-sample alignment)
      let peak = Math.max(Math.abs(d6DrvL), Math.abs(d6DrvR));

      const check4x = this.truePeak || this.oversampling === 4;
      const check2x = !check4x && this.oversampling === 2;

      if (check4x) {
        let acc1L = 0, acc1R = 0;
        let acc2L = 0, acc2R = 0;
        let acc3L = 0, acc3R = 0;
        for (let m = 0; m < 12; m++) {
          const rIdx = (hIdx - m) & hMask;
          const sL = this.histDrivenL[rIdx];
          const sR = this.histDrivenR[rIdx];
          acc1L += p1[m] * sL; acc1R += p1[m] * sR;
          acc2L += p2[m] * sL; acc2R += p2[m] * sR;
          acc3L += p3[m] * sL; acc3R += p3[m] * sR;
        }
        // p0 is centered at m=6 (exact d6DrvL/R), already checked above; include p0 sum if needed
        void p0;
        const pk1 = Math.max(Math.abs(acc1L), Math.abs(acc1R));
        const pk2 = Math.max(Math.abs(acc2L), Math.abs(acc2R));
        const pk3 = Math.max(Math.abs(acc3L), Math.abs(acc3R));
        if (pk1 > peak) peak = pk1;
        if (pk2 > peak) peak = pk2;
        if (pk3 > peak) peak = pk3;
      } else if (check2x) {
        let acc2L = 0, acc2R = 0;
        for (let m = 0; m < 12; m++) {
          const rIdx = (hIdx - m) & hMask;
          acc2L += p2[m] * this.histDrivenL[rIdx];
          acc2R += p2[m] * this.histDrivenR[rIdx];
        }
        const pk2 = Math.max(Math.abs(acc2L), Math.abs(acc2R));
        if (pk2 > peak) peak = pk2;
      }

      this.histIdx = (hIdx + 1) & hMask;

      // Push into 58-sample lookahead ring buffer (total latency = 6 + 58 = 64 samples)
      const laW = this.laWriteIdx;
      const laOutIdx = (laW - laLen) & laMask;

      const outDryL = this.laDryL[laOutIdx];
      const outDryR = this.laDryR[laOutIdx];
      const outDrvL = this.laDrivenL[laOutIdx];
      const outDrvR = this.laDrivenR[laOutIdx];

      const reqGain = peak > ceilingLin ? ceilingLin / peak : 1.0;
      const exitReqGain = this.laReqGain[laOutIdx];
      this.laDryL[laW] = d6DryL;
      this.laDryR[laW] = d6DryR;
      this.laDrivenL[laW] = d6DrvL;
      this.laDrivenR[laW] = d6DrvR;
      this.laReqGain[laW] = reqGain;

      // Sliding window minimum required gain across upcoming 58 samples
      let windowMinGain = 1.0;
      for (let k = 0; k < laLen; k++) {
        const g = this.laReqGain[(laW - k) & laMask];
        if (g < windowMinGain) windowMinGain = g;
      }
      this.laWriteIdx = (laW + 1) & laMask;

      const targetGrDb = windowMinGain < 1.0 ? 20 * Math.log10(windowMinGain) : 0;
      const exitGrDb = exitReqGain < 1.0 ? 20 * Math.log10(exitReqGain) : 0;

      // Dual-stage release (35ms fast transient / 180ms slow sustain) + fast lookahead attack
      if (targetGrDb < this.slowGrDb) {
        this.slowGrDb = this.slowAttCoeff * this.slowGrDb + (1 - this.slowAttCoeff) * targetGrDb;
      } else {
        this.slowGrDb = this.slowRelCoeff * this.slowGrDb + (1 - this.slowRelCoeff) * targetGrDb;
      }

      if (targetGrDb < this.fastGrDb) {
        this.fastGrDb = this.fastAttCoeff * this.fastGrDb + (1 - this.fastAttCoeff) * targetGrDb;
      } else {
        const relTarget = Math.max(targetGrDb, this.slowGrDb);
        this.fastGrDb = this.fastRelCoeff * this.fastGrDb + (1 - this.fastRelCoeff) * relTarget;
      }
      if (Math.abs(this.fastGrDb) < 1e-12) this.fastGrDb = 0;
      if (Math.abs(this.slowGrDb) < 1e-12) this.slowGrDb = 0;

      const appliedGrDb = Math.min(0, Math.min(this.fastGrDb, exitGrDb));
      const gainLin = appliedGrDb < -1e-6 ? Math.pow(10, appliedGrDb / 20) : 1.0;

      let limL = outDrvL * gainLin;
      let limR = outDrvR * gainLin;

      // Brickwall final safety clamp at ceilingLin
      if (limL > ceilingLin) limL = ceilingLin;
      else if (limL < -ceilingLin) limL = -ceilingLin;
      if (limR > ceilingLin) limR = ceilingLin;
      else if (limR < -ceilingLin) limR = -ceilingLin;

      const bp = this.cBypass;
      const yL = limL + (outDryL - limL) * bp;
      const yR = limR + (outDryR - limR) * bp;

      outL[i] = Math.abs(yL) < 1e-20 ? 0 : yL;
      if (outR) outR[i] = Math.abs(yR) < 1e-20 ? 0 : yR;

      const activeGr = appliedGrDb * (1 - bp);
      this.currentGrDb = activeGr;
      if (activeGr < this.peakHoldGrDb) {
        this.peakHoldGrDb = activeGr;
      }
    }

    if (!this.isOffline) {
      this.meterSampleCount += len;
      if (this.meterSampleCount >= this.meterInterval) {
        this.meterSampleCount = 0;
        this.port.postMessage({
          type: 'limiterMeter',
          limiterGrDb: this.currentGrDb,
          limiterGrPeakHoldDb: this.peakHoldGrDb
        });
      }
    }

    return true;
  }
}

registerProcessor('master-space-limiter', MasterSpaceLimiterProcessor);
