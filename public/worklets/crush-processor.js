// Self-contained AudioWorkletProcessor for MASTER / SPACE Module 3: Multiband Bitcrusher & Resampler [PAR]
// Exact constant 32-sample linear-phase FIR latency (N=65, D=32), complementary bands, TPDF dither, ZOH + jitter.

class MasterSpaceCrushProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    const fs = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.fs = fs;

    const opts = (options && options.processorOptions) || {};
    this.isOffline = Boolean(opts.isOffline);
    const init = opts.initialParams || {};

    this.smoothAlpha = 1 - Math.exp(-1 / (0.0015 * fs));

    // Parameters
    this.tBypass = init.crushBypass ? 1 : 0;
    this.tBandLow = init.crushBandLow !== undefined ? Boolean(init.crushBandLow) : false;
    this.tBandMid = init.crushBandMid !== undefined ? Boolean(init.crushBandMid) : true;
    this.tBandHigh = init.crushBandHigh !== undefined ? Boolean(init.crushBandHigh) : false;

    this.tLoXover = this.clamp(init.crushLoXover, 80, 600, 220);
    this.cLoXover = this.tLoXover;
    this.tHiXover = this.clamp(init.crushHiXover, 1500, 10000, 4200);
    this.cHiXover = this.tHiXover;

    this.tBits = Math.round(this.clamp(init.crushBits, 4, 24, 12));
    this.cBits = this.tBits;
    this.tDither = init.crushDither !== undefined ? Boolean(init.crushDither) : true;
    this.tSampleRate = this.clamp(init.crushSampleRate, 1000, 44100, 18500);
    this.cSampleRate = this.tSampleRate;
    this.tJitter = this.clamp(init.crushJitter, 0, 100, 18);
    this.cJitter = this.tJitter;

    this.tReturnDb = this.clamp(init.crushReturn, -60, 0, -22.0);
    this.tReturnLin = (this.tBypass || this.tReturnDb <= -59.95) ? 0 : Math.pow(10, this.tReturnDb / 20);
    this.cReturnLin = this.tReturnLin;

    // Smooth band enable weights (still 100% instant at sample 0 from initialParams)
    this.cLowWeight = this.tBandLow ? 1 : 0;
    this.cMidWeight = this.tBandMid ? 1 : 0;
    this.cHighWeight = this.tBandHigh ? 1 : 0;

    // 65-tap symmetric FIR (D = 32 sample delay), circular buffer size 128
    this.firTaps = 65;
    this.firDelay = 32;
    this.bufMask = 127;
    this.delayL = new Float64Array(128);
    this.delayR = new Float64Array(128);
    this.writeIdx = 0;

    this.hLo = new Float64Array(65);
    this.hHi = new Float64Array(65);
    this.blackmanWindow = new Float64Array(65);
    for (let k = 0; k < 65; k++) {
      this.blackmanWindow[k] =
        0.42 - 0.5 * Math.cos((2 * Math.PI * k) / 64) + 0.08 * Math.cos((4 * Math.PI * k) / 64);
    }

    this.buildFirKernel(this.hLo, this.cLoXover);
    this.buildFirKernel(this.hHi, Math.max(this.cLoXover + 50, this.cHiXover));
    this.lastLoKernelFreq = this.cLoXover;
    this.lastHiKernelFreq = this.cHiXover;

    // ZOH resampler & deterministic xorshift32 PRNG
    this.zohPhase = 1.0;
    this.zohStep = Math.min(1.0, this.cSampleRate / fs);
    this.holdL = 0;
    this.holdR = 0;
    this.rngState = 0x12345678;

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || msg.type !== 'params' || !msg.data) return;
      const d = msg.data;
      if (d.crushBypass !== undefined) this.tBypass = d.crushBypass ? 1 : 0;
      if (d.crushBandLow !== undefined) this.tBandLow = Boolean(d.crushBandLow);
      if (d.crushBandMid !== undefined) this.tBandMid = Boolean(d.crushBandMid);
      if (d.crushBandHigh !== undefined) this.tBandHigh = Boolean(d.crushBandHigh);
      if (d.crushLoXover !== undefined) this.tLoXover = this.clamp(d.crushLoXover, 80, 600, this.tLoXover);
      if (d.crushHiXover !== undefined) this.tHiXover = this.clamp(d.crushHiXover, 1500, 10000, this.tHiXover);
      if (d.crushBits !== undefined) this.tBits = Math.round(this.clamp(d.crushBits, 4, 24, this.tBits));
      if (d.crushDither !== undefined) this.tDither = Boolean(d.crushDither);
      if (d.crushSampleRate !== undefined) {
        this.tSampleRate = this.clamp(d.crushSampleRate, 1000, 44100, this.tSampleRate);
      }
      if (d.crushJitter !== undefined) this.tJitter = this.clamp(d.crushJitter, 0, 100, this.tJitter);
      if (d.crushReturn !== undefined) this.tReturnDb = this.clamp(d.crushReturn, -60, 0, this.tReturnDb);

      this.tReturnLin = (this.tBypass || this.tReturnDb <= -59.95) ? 0 : Math.pow(10, this.tReturnDb / 20);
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

  nextRand() {
    let s = this.rngState;
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    this.rngState = s >>> 0;
    return this.rngState / 4294967296;
  }

  buildFirKernel(target, cutoffHz) {
    const fc = Math.min(this.fs * 0.475, Math.max(20, cutoffHz));
    const wc = (2 * Math.PI * fc) / this.fs;
    const win = this.blackmanWindow;
    let sum = 0;
    for (let k = 0; k < 65; k++) {
      const m = k - 32;
      const sinc = m === 0 ? wc / Math.PI : Math.sin(wc * m) / (Math.PI * m);
      const v = sinc * win[k];
      target[k] = v;
      sum += v;
    }
    const invSum = sum !== 0 ? 1 / sum : 1;
    for (let k = 0; k < 65; k++) {
      target[k] *= invSum;
    }
  }

  quantizeSample(x, levels, useDither) {
    let val = x;
    if (useDither) {
      const tpdf = (this.nextRand() + this.nextRand() - 1.0) / levels;
      val += tpdf;
    }
    const q = Math.round(val * levels) / levels;
    return Math.abs(q) < 1e-20 ? 0 : q;
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0]) return true;
    const outL = output[0];
    const outR = output[1] || null;
    const input = inputs[0];

    const delayL = this.delayL;
    const delayR = this.delayR;
    const mask = this.bufMask;
    const hLo = this.hLo;
    const hHi = this.hHi;

    if (!input || !input[0]) {
      // Advance delay lines with zero to preserve latency alignment
      const len = outL.length;
      for (let i = 0; i < len; i++) {
        delayL[this.writeIdx] = 0;
        delayR[this.writeIdx] = 0;
        this.writeIdx = (this.writeIdx + 1) & mask;
      }
      outL.fill(0);
      if (outR) outR.fill(0);
      return true;
    }

    const inL = input[0];
    const inR = input[1] || inL;
    const len = outL.length;
    const a = this.smoothAlpha;

    for (let i = 0; i < len; i++) {
      this.cReturnLin = this.stepParam(this.cReturnLin, this.tReturnLin, a);
      this.cLowWeight = this.stepParam(this.cLowWeight, this.tBandLow ? 1 : 0, a);
      this.cMidWeight = this.stepParam(this.cMidWeight, this.tBandMid ? 1 : 0, a);
      this.cHighWeight = this.stepParam(this.cHighWeight, this.tBandHigh ? 1 : 0, a);
      this.cLoXover = this.stepParam(this.cLoXover, this.tLoXover, a);
      this.cHiXover = this.stepParam(this.cHiXover, this.tHiXover, a);
      this.cBits = this.stepParam(this.cBits, this.tBits, a);
      this.cSampleRate = this.stepParam(this.cSampleRate, this.tSampleRate, a);
      this.cJitter = this.stepParam(this.cJitter, this.tJitter, a);

      if ((i & 15) === 0) {
        if (Math.abs(this.cLoXover - this.lastLoKernelFreq) > 0.25) {
          this.buildFirKernel(hLo, this.cLoXover);
          this.lastLoKernelFreq = this.cLoXover;
        }
        if (Math.abs(this.cHiXover - this.lastHiKernelFreq) > 0.5) {
          this.buildFirKernel(hHi, Math.max(this.cLoXover + 50, this.cHiXover));
          this.lastHiKernelFreq = this.cHiXover;
        }
      }

      const wIdx = this.writeIdx;
      const xL = inL[i];
      const xR = inR[i];
      delayL[wIdx] = Math.abs(xL) < 1e-20 ? 0 : xL;
      delayR[wIdx] = Math.abs(xR) < 1e-20 ? 0 : xR;

      // Exact complementary 3-band linear-phase FIR decomposition (latency = 32 samples)
      let lowL = 0, hiLpL = 0;
      let lowR = 0, hiLpR = 0;
      for (let k = 0; k < 65; k++) {
        const rIdx = (wIdx - k) & mask;
        const sL = delayL[rIdx];
        const sR = delayR[rIdx];
        const cLo = hLo[k];
        const cHi = hHi[k];
        lowL += cLo * sL;
        hiLpL += cHi * sL;
        lowR += cLo * sR;
        hiLpR += cHi * sR;
      }

      const centerIdx = (wIdx - 32) & mask;
      const centerL = delayL[centerIdx];
      const centerR = delayR[centerIdx];

      const midL = hiLpL - lowL;
      const midR = hiLpR - lowR;
      const highL = centerL - hiLpL;
      const highR = centerR - hiLpR;

      const crushInL = lowL * this.cLowWeight + midL * this.cMidWeight + highL * this.cHighWeight;
      const crushInR = lowR * this.cLowWeight + midR * this.cMidWeight + highR * this.cHighWeight;

      this.writeIdx = (wIdx + 1) & mask;

      // Zero-Order-Hold resampler with optional jitter + bit quantizer
      if (this.zohPhase >= 1.0) {
        this.zohPhase -= 1.0;
        if (this.zohPhase >= 1.0) this.zohPhase = this.zohPhase % 1.0;

        const levels = Math.pow(2, this.cBits - 1);
        this.holdL = this.quantizeSample(crushInL, levels, this.tDither);
        this.holdR = this.quantizeSample(crushInR, levels, this.tDither);

        const baseStep = Math.min(1.0, this.cSampleRate / this.fs);
        if (this.cJitter > 0.01) {
          const jitterRand = this.nextRand() * 2 - 1;
          const jitterNorm = this.cJitter * 0.01;
          this.zohStep = Math.max(0.005, baseStep * (1 + 0.45 * jitterNorm * jitterRand));
        } else {
          this.zohStep = baseStep;
        }
      }
      this.zohPhase += this.zohStep;

      const ret = this.cReturnLin;
      const yL = this.holdL * ret;
      const yR = this.holdR * ret;
      outL[i] = Math.abs(yL) < 1e-20 ? 0 : yL;
      if (outR) outR[i] = Math.abs(yR) < 1e-20 ? 0 : yR;
    }

    return true;
  }
}

registerProcessor('master-space-crush', MasterSpaceCrushProcessor);
