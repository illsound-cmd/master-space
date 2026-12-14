// Self-contained AudioWorkletProcessor for MASTER / SPACE Output Trim, Mono Check,
// 96-sample PDC-aligned Global Bypass, 4x Polyphase True Peak, and dynamic-Fs ITU-R BS.1770-4 LUFS Metering.

class MasterSpaceOutputMeterProcessor extends AudioWorkletProcessor {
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

    // Parameters (instant init from initialParams for sample-0 parity)
    this.tGlobalBypass = init.globalBypass ? 1 : 0;
    this.cGlobalBypass = this.tGlobalBypass;

    this.tMonoCheck = init.monoCheck ? 1 : 0;
    this.cMonoCheck = this.tMonoCheck;

    this.tOutputTrimDb = this.clamp(init.outputTrim, -24, 12, 0.0);
    this.cOutputTrimLin = Math.pow(10, this.tOutputTrimDb / 20);
    this.tOutputTrimLin = this.cOutputTrimLin;

    // 96-sample PDC ring buffer for Input 1 (RawInput) alignment
    this.pdcDelay = 96;
    this.pdcMask = 127;
    this.rawDelayL = new Float64Array(128);
    this.rawDelayR = new Float64Array(128);
    this.rawWriteIdx = 0;

    // 4x12 Polyphase True-Peak Interpolator (phases 1, 2, 3 + exact sample 0)
    this.tpHistMask = 15;
    this.tpHistL = new Float64Array(16);
    this.tpHistR = new Float64Array(16);
    this.tpHistIdx = 0;
    this.tpPhases = [
      new Float64Array(12),
      new Float64Array(12),
      new Float64Array(12),
      new Float64Array(12)
    ];
    for (let p = 0; p < 4; p++) {
      const taps = this.tpPhases[p];
      let sum = 0;
      for (let m = 0; m < 12; m++) {
        const t = (m - 6) + p * 0.25;
        if (Math.abs(t) >= 6) { taps[m] = 0; continue; }
        const s = Math.abs(t) < 1e-9 ? 1.0 : Math.sin(Math.PI * t) / (Math.PI * t);
        const w = 0.42 + 0.5 * Math.cos((Math.PI * t) / 6) + 0.08 * Math.cos((2 * Math.PI * t) / 6);
        taps[m] = s * w;
        sum += taps[m];
      }
      const invSum = sum !== 0 ? 1 / sum : 1;
      for (let m = 0; m < 12; m++) taps[m] *= invSum;
    }

    // ITU-R BS.1770-4 K-Weighting filters computed dynamically for actual sampleRate
    // Stage 1: Head acoustic high-shelf
    const f0_1 = 1681.974450955533;
    const G_1 = 3.999843853973347;
    const Q_1 = 0.7071752369554196;
    const K1 = Math.tan((Math.PI * f0_1) / fs);
    const Vh = Math.pow(10, G_1 / 20);
    const Vb = Math.pow(Vh, 0.4996667741545416);
    const a0_1 = 1 + K1 / Q_1 + K1 * K1;
    this.kw1 = {
      b0: (Vh + (Vb * K1) / Q_1 + K1 * K1) / a0_1,
      b1: (2 * (K1 * K1 - Vh)) / a0_1,
      b2: (Vh - (Vb * K1) / Q_1 + K1 * K1) / a0_1,
      a1: (2 * (K1 * K1 - 1)) / a0_1,
      a2: (1 - K1 / Q_1 + K1 * K1) / a0_1
    };

    // Stage 2: RLB 2nd-order HPF (exact ITU-R BS.1770-4 bilinear coefficients)
    const f0_2 = 38.13547087602444;
    const Q_2 = 0.5003270373238773;
    const K2 = Math.tan((Math.PI * f0_2) / fs);
    const a0_2 = 1 + K2 / Q_2 + K2 * K2;
    this.kw2 = {
      b0: 1.0,
      b1: -2.0,
      b2: 1.0,
      a1: (2 * (K2 * K2 - 1)) / a0_2,
      a2: (1 - K2 / Q_2 + K2 * K2) / a0_2
    };

    this.kw1z1L = 0; this.kw1z2L = 0; this.kw1z1R = 0; this.kw1z2R = 0;
    this.kw2z1L = 0; this.kw2z2L = 0; this.kw2z1R = 0; this.kw2z2R = 0;

    // Peak & RMS tracking
    this.peakDecayPerFrame = Math.pow(10, (-20 / 20) * (this.meterInterval / fs));
    this.rmsSmoothCoeff = Math.exp(-1 / (0.300 * fs));
    this.framePeakL = 0;
    this.framePeakR = 0;
    this.displayPeakL = 0;
    this.displayPeakR = 0;
    this.rmsSqL = 0;
    this.rmsSqR = 0;
    this.leftPeakHoldDb = -96;
    this.rightPeakHoldDb = -96;
    this.truePeakDb = -96;

    // ITU-R BS.1770-4 Loudness Windows (50ms sub-blocks -> 8 = 400ms Momentary, 60 = 3s Short-Term, hop 2 = 100ms for Integrated)
    this.subBlockSamples = Math.max(1, Math.round(0.05 * fs));
    this.subBlockCounter = 0;
    this.subBlockSumSqL = 0;
    this.subBlockSumSqR = 0;

    this.numSubBlocks = 60; // 60 * 50ms = 3.0s
    this.subPowerL = new Float64Array(60);
    this.subPowerR = new Float64Array(60);
    this.subWriteIdx = 0;
    this.subFilledCount = 0;
    this.hopCounter = 0;

    // 0.1 LU histogram bins from -70.0 to +30.0 LUFS for zero-allocation exact gated Integrated LUFS
    this.binPowerSum = new Float64Array(1000);
    this.binCount = new Uint32Array(1000);
    this.absPowerSum = 0;
    this.absBlockCount = 0;

    this.lufsMomentary = -70;
    this.lufsShortTerm = -70;
    this.lufsIntegrated = -70;

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg) return;
      if (msg.type === 'resetMeters') {
        this.resetAllMeters(true);
        return;
      }
      if (msg.type === 'resetTransportMeters') {
        this.resetAllMeters(false);
        return;
      }
      if (msg.type === 'params' && msg.data) {
        const d = msg.data;
        if (d.globalBypass !== undefined) this.tGlobalBypass = d.globalBypass ? 1 : 0;
        if (d.monoCheck !== undefined) this.tMonoCheck = d.monoCheck ? 1 : 0;
        if (d.outputTrim !== undefined) {
          this.tOutputTrimDb = this.clamp(d.outputTrim, -24, 12, this.tOutputTrimDb);
          this.tOutputTrimLin = Math.pow(10, this.tOutputTrimDb / 20);
        }
      }
    };
  }

  resetAllMeters(clearDisplayBars) {
    this.leftPeakHoldDb = -96;
    this.rightPeakHoldDb = -96;
    this.truePeakDb = -96;
    if (clearDisplayBars) {
      this.framePeakL = 0;
      this.framePeakR = 0;
      this.displayPeakL = 0;
      this.displayPeakR = 0;
      this.rmsSqL = 0;
      this.rmsSqR = 0;
    }
    this.subBlockCounter = 0;
    this.subBlockSumSqL = 0;
    this.subBlockSumSqR = 0;
    this.subPowerL.fill(0);
    this.subPowerR.fill(0);
    this.subWriteIdx = 0;
    this.subFilledCount = 0;
    this.hopCounter = 0;
    this.binPowerSum.fill(0);
    this.binCount.fill(0);
    this.absPowerSum = 0;
    this.absBlockCount = 0;
    this.lufsMomentary = -70;
    this.lufsShortTerm = -70;
    this.lufsIntegrated = -70;
  }

  clamp(val, min, max, fallback) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  }

  stepParam(cur, tgt, a) {
    const d = tgt - cur;
    return Math.abs(d) < 1e-6 ? tgt : cur + a * d;
  }

  ampToDb(amp) {
    return amp > 1.584893e-5 ? Math.max(-96, 20 * Math.log10(amp)) : -96;
  }

  powerToDb(pow) {
    return pow > 2.511886e-10 ? Math.max(-96, 10 * Math.log10(pow)) : -96;
  }

  commitSubBlock() {
    const invN = 1 / this.subBlockSamples;
    const meanL = this.subBlockSumSqL * invN;
    const meanR = this.subBlockSumSqR * invN;
    this.subBlockSumSqL = 0;
    this.subBlockSumSqR = 0;
    this.subBlockCounter = 0;

    const wIdx = this.subWriteIdx;
    this.subPowerL[wIdx] = meanL;
    this.subPowerR[wIdx] = meanR;
    this.subWriteIdx = (wIdx + 1) % 60;
    if (this.subFilledCount < 60) this.subFilledCount++;

    // Momentary LUFS (last 8 x 50ms = 400ms, or available blocks before 400ms)
    const momCount = Math.min(8, this.subFilledCount);
    let momSum = 0;
    for (let k = 0; k < momCount; k++) {
      let idx = wIdx - k;
      if (idx < 0) idx += 60;
      momSum += this.subPowerL[idx] + this.subPowerR[idx];
    }
    const momPow = momSum / momCount;
    this.lufsMomentary = momPow > 1e-12 ? Math.max(-70, -0.691 + 10 * Math.log10(momPow)) : -70;

    // Short-Term LUFS (last 60 x 50ms = 3.0s, or available blocks before 3.0s)
    const stCount = this.subFilledCount;
    let stSum = 0;
    for (let k = 0; k < stCount; k++) {
      let idx = wIdx - k;
      if (idx < 0) idx += 60;
      stSum += this.subPowerL[idx] + this.subPowerR[idx];
    }
    const stPow = stSum / stCount;
    this.lufsShortTerm = stPow > 1e-12 ? Math.max(-70, -0.691 + 10 * Math.log10(stPow)) : -70;

    // Integrated LUFS: evaluate 400ms block every 100ms hop (2 x 50ms = 75% overlap)
    this.hopCounter++;
    if (this.subFilledCount >= 8 && (this.hopCounter & 1) === 0) {
      let blkSum = 0;
      for (let k = 0; k < 8; k++) {
        let idx = wIdx - k;
        if (idx < 0) idx += 60;
        blkSum += this.subPowerL[idx] + this.subPowerR[idx];
      }
      const blkPow = blkSum * 0.125; // / 8
      if (blkPow > 1e-12) {
        const blkLufs = -0.691 + 10 * Math.log10(blkPow);
        if (blkLufs > -70.0) {
          this.absPowerSum += blkPow;
          this.absBlockCount++;
          const bin = Math.min(999, Math.max(0, Math.floor((blkLufs + 70.0) * 10)));
          this.binPowerSum[bin] += blkPow;
          this.binCount[bin]++;

          const ungatedLufs = -0.691 + 10 * Math.log10(this.absPowerSum / this.absBlockCount);
          const relThreshold = ungatedLufs - 10.0;
          const startBin = Math.min(999, Math.max(0, Math.floor((relThreshold + 70.0) * 10)));

          let gatedPower = 0;
          let gatedCount = 0;
          for (let b = startBin; b < 1000; b++) {
            const c = this.binCount[b];
            if (c > 0) {
              gatedPower += this.binPowerSum[b];
              gatedCount += c;
            }
          }
          if (gatedCount > 0) {
            this.lufsIntegrated = Math.max(-70, -0.691 + 10 * Math.log10(gatedPower / gatedCount));
          }
        }
      }
    }
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0]) return true;
    const outL = output[0];
    const outR = output[1] || null;
    const len = outL.length;

    const procIn = inputs[0];
    const rawIn = inputs[1];
    const hasProc = Boolean(procIn && procIn[0]);
    const hasRaw = Boolean(rawIn && rawIn[0]);

    const procL = hasProc ? procIn[0] : null;
    const procR = hasProc ? (procIn[1] || procIn[0]) : null;
    const rawL = hasRaw ? rawIn[0] : null;
    const rawR = hasRaw ? (rawIn[1] || rawIn[0]) : null;

    const a = this.smoothAlpha;
    const rmsC = this.rmsSmoothCoeff;
    const pdcDelay = this.pdcDelay;
    const pdcMask = this.pdcMask;
    const tpMask = this.tpHistMask;
    const tp1 = this.tpPhases[1];
    const tp2 = this.tpPhases[2];
    const tp3 = this.tpPhases[3];

    const kw1 = this.kw1;
    const kw2 = this.kw2;
    let kw1z1L = this.kw1z1L, kw1z2L = this.kw1z2L, kw1z1R = this.kw1z1R, kw1z2R = this.kw1z2R;
    let kw2z1L = this.kw2z1L, kw2z2L = this.kw2z2L, kw2z1R = this.kw2z1R, kw2z2R = this.kw2z2R;

    for (let i = 0; i < len; i++) {
      this.cGlobalBypass = this.stepParam(this.cGlobalBypass, this.tGlobalBypass, a);
      this.cMonoCheck = this.stepParam(this.cMonoCheck, this.tMonoCheck, a);
      this.cOutputTrimLin = this.stepParam(this.cOutputTrimLin, this.tOutputTrimLin, a);

      // 96-sample PDC delay on RawInput
      const wIdx = this.rawWriteIdx;
      const rIdx = (wIdx - pdcDelay) & pdcMask;
      const dRawL = this.rawDelayL[rIdx];
      const dRawR = this.rawDelayR[rIdx];
      this.rawDelayL[wIdx] = rawL ? rawL[i] : 0;
      this.rawDelayR[wIdx] = rawR ? rawR[i] : 0;
      this.rawWriteIdx = (wIdx + 1) & pdcMask;

      // Processed path -> outputTrim -> monoCheck
      let pL = (procL ? procL[i] : 0) * this.cOutputTrimLin;
      let pR = (procR ? procR[i] : 0) * this.cOutputTrimLin;

      const monoMix = this.cMonoCheck;
      if (monoMix > 1e-6) {
        const mono = 0.5 * (pL + pR);
        pL = pL + (mono - pL) * monoMix;
        pR = pR + (mono - pR) * monoMix;
      }

      // Crossfade processed vs 96-sample-aligned raw bypass
      const bp = this.cGlobalBypass;
      const yL = pL + (dRawL - pL) * bp;
      const yR = pR + (dRawR - pR) * bp;

      const cleanL = Math.abs(yL) < 1e-20 ? 0 : yL;
      const cleanR = Math.abs(yR) < 1e-20 ? 0 : yR;
      outL[i] = cleanL;
      if (outR) outR[i] = cleanR;

      // Peak & RMS metering on final output
      const absL = Math.abs(cleanL);
      const absR = Math.abs(cleanR);
      if (absL > this.framePeakL) this.framePeakL = absL;
      if (absR > this.framePeakR) this.framePeakR = absR;

      const pkDbL = this.ampToDb(absL);
      const pkDbR = this.ampToDb(absR);
      if (pkDbL > this.leftPeakHoldDb) this.leftPeakHoldDb = pkDbL;
      if (pkDbR > this.rightPeakHoldDb) this.rightPeakHoldDb = pkDbR;

      this.rmsSqL = rmsC * this.rmsSqL + (1 - rmsC) * (cleanL * cleanL);
      this.rmsSqR = rmsC * this.rmsSqR + (1 - rmsC) * (cleanR * cleanR);
      if (this.rmsSqL < 1e-20) this.rmsSqL = 0;
      if (this.rmsSqR < 1e-20) this.rmsSqR = 0;

      // 4x Polyphase True Peak
      const tIdx = this.tpHistIdx;
      this.tpHistL[tIdx] = cleanL;
      this.tpHistR[tIdx] = cleanR;
      const d6Idx = (tIdx - 6) & tpMask;
      let tpMax = Math.max(Math.abs(this.tpHistL[d6Idx]), Math.abs(this.tpHistR[d6Idx]));
      let a1L = 0, a1R = 0, a2L = 0, a2R = 0, a3L = 0, a3R = 0;
      for (let m = 0; m < 12; m++) {
        const idx = (tIdx - m) & tpMask;
        const sL = this.tpHistL[idx];
        const sR = this.tpHistR[idx];
        a1L += tp1[m] * sL; a1R += tp1[m] * sR;
        a2L += tp2[m] * sL; a2R += tp2[m] * sR;
        a3L += tp3[m] * sL; a3R += tp3[m] * sR;
      }
      this.tpHistIdx = (tIdx + 1) & tpMask;

      const tpk1 = Math.max(Math.abs(a1L), Math.abs(a1R));
      const tpk2 = Math.max(Math.abs(a2L), Math.abs(a2R));
      const tpk3 = Math.max(Math.abs(a3L), Math.abs(a3R));
      if (tpk1 > tpMax) tpMax = tpk1;
      if (tpk2 > tpMax) tpMax = tpk2;
      if (tpk3 > tpMax) tpMax = tpk3;
      const tpDb = this.ampToDb(tpMax);
      if (tpDb > this.truePeakDb) this.truePeakDb = tpDb;

      // ITU-R BS.1770-4 K-weighting Stage 1 + Stage 2
      const k1L = kw1.b0 * cleanL + kw1z1L;
      kw1z1L = kw1.b1 * cleanL - kw1.a1 * k1L + kw1z2L;
      kw1z2L = kw1.b2 * cleanL - kw1.a2 * k1L;
      const k1R = kw1.b0 * cleanR + kw1z1R;
      kw1z1R = kw1.b1 * cleanR - kw1.a1 * k1R + kw1z2R;
      kw1z2R = kw1.b2 * cleanR - kw1.a2 * k1R;

      const k2L = kw2.b0 * k1L + kw2z1L;
      kw2z1L = kw2.b1 * k1L - kw2.a1 * k2L + kw2z2L;
      kw2z2L = kw2.b2 * k1L - kw2.a2 * k2L;
      const k2R = kw2.b0 * k1R + kw2z1R;
      kw2z1R = kw2.b1 * k1R - kw2.a1 * k2R + kw2z2R;
      kw2z2R = kw2.b2 * k1R - kw2.a2 * k2R;

      if (Math.abs(kw1z1L) < 1e-20) kw1z1L = 0; if (Math.abs(kw1z2L) < 1e-20) kw1z2L = 0;
      if (Math.abs(kw1z1R) < 1e-20) kw1z1R = 0; if (Math.abs(kw1z2R) < 1e-20) kw1z2R = 0;
      if (Math.abs(kw2z1L) < 1e-20) kw2z1L = 0; if (Math.abs(kw2z2L) < 1e-20) kw2z2L = 0;
      if (Math.abs(kw2z1R) < 1e-20) kw2z1R = 0; if (Math.abs(kw2z2R) < 1e-20) kw2z2R = 0;

      this.subBlockSumSqL += k2L * k2L;
      this.subBlockSumSqR += k2R * k2R;
      this.subBlockCounter++;
      if (this.subBlockCounter >= this.subBlockSamples) {
        this.commitSubBlock();
      }
    }

    this.kw1z1L = kw1z1L; this.kw1z2L = kw1z2L; this.kw1z1R = kw1z1R; this.kw1z2R = kw1z2R;
    this.kw2z1L = kw2z1L; this.kw2z2L = kw2z2L; this.kw2z1R = kw2z1R; this.kw2z2R = kw2z2R;

    this.meterSampleCount += len;
    if (this.meterSampleCount >= this.meterInterval) {
      this.meterSampleCount = 0;

      this.displayPeakL = Math.max(this.framePeakL, this.displayPeakL * this.peakDecayPerFrame);
      this.displayPeakR = Math.max(this.framePeakR, this.displayPeakR * this.peakDecayPerFrame);
      this.framePeakL = 0;
      this.framePeakR = 0;

      if (!this.isOffline) {
        this.port.postMessage({
          type: 'outputMeter',
          leftPeakDb: this.ampToDb(this.displayPeakL),
          rightPeakDb: this.ampToDb(this.displayPeakR),
          leftRmsDb: this.powerToDb(this.rmsSqL),
          rightRmsDb: this.powerToDb(this.rmsSqR),
          leftPeakHoldDb: this.leftPeakHoldDb,
          rightPeakHoldDb: this.rightPeakHoldDb,
          truePeakDb: this.truePeakDb,
          lufsMomentary: this.lufsMomentary,
          lufsShortTerm: this.lufsShortTerm,
          lufsIntegrated: this.lufsIntegrated
        });
      }
    }

    return true;
  }
}

registerProcessor('master-space-output-meter', MasterSpaceOutputMeterProcessor);
