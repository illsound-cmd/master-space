// Self-contained AudioWorkletProcessor for MASTER / SPACE Module 1: 5-Band Parametric + Dynamic Mud EQ
// Zero external imports, zero per-sample allocations, denormal-safe, live/offline parity.

class MasterSpaceEqProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    const fs = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.fs = fs;

    const opts = (options && options.processorOptions) || {};
    this.isOffline = Boolean(opts.isOffline);
    const init = opts.initialParams || {};

    this.smoothAlpha = 1 - Math.exp(-1 / (0.0015 * fs));
    this.scAttCoeff = Math.exp(-1 / (0.010 * fs));
    this.scRelCoeff = Math.exp(-1 / (0.080 * fs));
    this.meterInterval = Math.max(1, Math.round(fs / 60));
    this.meterSampleCount = 0;

    // Parameter targets and smoothed current states (initialized directly from initialParams for sample-0 parity)
    this.tBypass = init.eqBypass ? 1 : 0;
    this.cBypass = this.tBypass;

    this.tBand1On = init.eqBand1On !== undefined ? (init.eqBand1On ? 1 : 0) : 1;
    this.cBand1On = this.tBand1On;

    this.tB1Freq = this.clamp(init.eqBand1Freq, 20, 160, 30);
    this.cB1Freq = this.tB1Freq;

    this.tB2Gain = this.clamp(init.eqBand2Gain, -12, 12, 1.2);
    this.cB2Gain = this.tB2Gain;
    this.tB2Freq = this.clamp(init.eqBand2Freq, 40, 250, 95);
    this.cB2Freq = this.tB2Freq;

    this.tB3Gain = this.clamp(init.eqBand3Gain, -12, 6, -2.0);
    this.cB3Gain = this.tB3Gain;
    this.tB3Freq = this.clamp(init.eqBand3Freq, 150, 600, 260);
    this.cB3Freq = this.tB3Freq;
    this.tB3Q = this.clamp(init.eqBand3Q, 0.4, 6.0, 1.4);
    this.cB3Q = this.tB3Q;
    this.tB3Dyn = this.clamp(init.eqBand3DynRange, -12, 12, -1.5);
    this.cB3Dyn = this.tB3Dyn;

    this.tB4Gain = this.clamp(init.eqBand4Gain, -12, 12, 1.5);
    this.cB4Gain = this.tB4Gain;
    this.tB4Freq = this.clamp(init.eqBand4Freq, 1000, 6000, 2800);
    this.cB4Freq = this.tB4Freq;
    this.tB4Q = this.clamp(init.eqBand4Q, 0.4, 6.0, 1.0);
    this.cB4Q = this.tB4Q;

    this.tB5Gain = this.clamp(init.eqBand5Gain, -12, 12, 3.2);
    this.cB5Gain = this.tB5Gain;
    this.tB5Freq = this.clamp(init.eqBand5Freq, 6000, 16000, 10500);
    this.cB5Freq = this.tB5Freq;

    // DF2T filter states (L/R) for Bands 1..5 + Sidechain Band 3 BPF
    this.b1z1L = 0; this.b1z2L = 0; this.b1z1R = 0; this.b1z2R = 0;
    this.b2z1L = 0; this.b2z2L = 0; this.b2z1R = 0; this.b2z2R = 0;
    this.b3z1L = 0; this.b3z2L = 0; this.b3z1R = 0; this.b3z2R = 0;
    this.b4z1L = 0; this.b4z2L = 0; this.b4z1R = 0; this.b4z2R = 0;
    this.b5z1L = 0; this.b5z2L = 0; this.b5z1R = 0; this.b5z2R = 0;
    this.scz1L = 0; this.scz2L = 0; this.scz1R = 0; this.scz2R = 0;

    // Normalized coefficients per band
    this.b1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.b2 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.b3 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.b4 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.b5 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.sc = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };

    this.scEnvPower = 0;
    this.eqMudDynDb = 0;
    this.lastCoeffDynDb = 0;

    this.updateBand1Coeffs();
    this.updateBand2Coeffs();
    this.updateBand3Coeffs();
    this.updateBand4Coeffs();
    this.updateBand5Coeffs();
    this.updateScCoeffs();

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || msg.type !== 'params' || !msg.data) return;
      const d = msg.data;
      if (d.eqBypass !== undefined) this.tBypass = d.eqBypass ? 1 : 0;
      if (d.eqBand1On !== undefined) this.tBand1On = d.eqBand1On ? 1 : 0;
      if (d.eqBand1Freq !== undefined) this.tB1Freq = this.clamp(d.eqBand1Freq, 20, 160, this.tB1Freq);
      if (d.eqBand2Gain !== undefined) this.tB2Gain = this.clamp(d.eqBand2Gain, -12, 12, this.tB2Gain);
      if (d.eqBand2Freq !== undefined) this.tB2Freq = this.clamp(d.eqBand2Freq, 40, 250, this.tB2Freq);
      if (d.eqBand3Gain !== undefined) this.tB3Gain = this.clamp(d.eqBand3Gain, -12, 6, this.tB3Gain);
      if (d.eqBand3Freq !== undefined) this.tB3Freq = this.clamp(d.eqBand3Freq, 150, 600, this.tB3Freq);
      if (d.eqBand3Q !== undefined) this.tB3Q = this.clamp(d.eqBand3Q, 0.4, 6.0, this.tB3Q);
      if (d.eqBand3DynRange !== undefined) this.tB3Dyn = this.clamp(d.eqBand3DynRange, -12, 12, this.tB3Dyn);
      if (d.eqBand4Gain !== undefined) this.tB4Gain = this.clamp(d.eqBand4Gain, -12, 12, this.tB4Gain);
      if (d.eqBand4Freq !== undefined) this.tB4Freq = this.clamp(d.eqBand4Freq, 1000, 6000, this.tB4Freq);
      if (d.eqBand4Q !== undefined) this.tB4Q = this.clamp(d.eqBand4Q, 0.4, 6.0, this.tB4Q);
      if (d.eqBand5Gain !== undefined) this.tB5Gain = this.clamp(d.eqBand5Gain, -12, 12, this.tB5Gain);
      if (d.eqBand5Freq !== undefined) this.tB5Freq = this.clamp(d.eqBand5Freq, 6000, 16000, this.tB5Freq);
    };
  }

  clamp(val, min, max, fallback) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
    return Math.min(max, Math.max(min, val));
  }

  clampFreq(freq) {
    return Math.min(this.fs * 0.495, Math.max(10, freq));
  }

  updateBand1Coeffs() {
    const fc = this.clampFreq(this.cB1Freq);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * Math.SQRT1_2);
    const invA0 = 1 / (1 + alpha);
    const c = this.b1;
    c.b0 = (1 + cosW0) * 0.5 * invA0;
    c.b1 = -(1 + cosW0) * invA0;
    c.b2 = c.b0;
    c.a1 = -2 * cosW0 * invA0;
    c.a2 = (1 - alpha) * invA0;
  }

  updateBand2Coeffs() {
    const fc = this.clampFreq(this.cB2Freq);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const A = Math.pow(10, this.cB2Gain / 40);
    const S = 0.8;
    const alpha = (sinW0 * 0.5) * Math.sqrt(Math.max(0, (A + 1 / A) * (1 / S - 1) + 2));
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const a0 = A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha;
    const invA0 = 1 / a0;
    const c = this.b2;
    c.b0 = A * (A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha) * invA0;
    c.b1 = 2 * A * (A - 1 - (A + 1) * cosW0) * invA0;
    c.b2 = A * (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;
    c.a1 = -2 * (A - 1 + (A + 1) * cosW0) * invA0;
    c.a2 = (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;
  }

  updateBand3Coeffs() {
    const fc = this.clampFreq(this.cB3Freq);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const totalGain = this.cB3Gain + this.eqMudDynDb;
    const A = Math.pow(10, totalGain / 40);
    const alpha = sinW0 / (2 * Math.max(0.1, this.cB3Q));
    const invA0 = 1 / (1 + alpha / A);
    const c = this.b3;
    c.b0 = (1 + alpha * A) * invA0;
    c.b1 = -2 * cosW0 * invA0;
    c.b2 = (1 - alpha * A) * invA0;
    c.a1 = -2 * cosW0 * invA0;
    c.a2 = (1 - alpha / A) * invA0;
    this.lastCoeffDynDb = this.eqMudDynDb;
  }

  updateScCoeffs() {
    const fc = this.clampFreq(this.cB3Freq);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const q = Math.max(0.7, this.cB3Q);
    const alpha = sinW0 / (2 * q);
    const invA0 = 1 / (1 + alpha);
    const c = this.sc;
    c.b0 = alpha * invA0;
    c.b1 = 0;
    c.b2 = -alpha * invA0;
    c.a1 = -2 * cosW0 * invA0;
    c.a2 = (1 - alpha) * invA0;
  }

  updateBand4Coeffs() {
    const fc = this.clampFreq(this.cB4Freq);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const A = Math.pow(10, this.cB4Gain / 40);
    const alpha = sinW0 / (2 * Math.max(0.1, this.cB4Q));
    const invA0 = 1 / (1 + alpha / A);
    const c = this.b4;
    c.b0 = (1 + alpha * A) * invA0;
    c.b1 = -2 * cosW0 * invA0;
    c.b2 = (1 - alpha * A) * invA0;
    c.a1 = -2 * cosW0 * invA0;
    c.a2 = (1 - alpha / A) * invA0;
  }

  updateBand5Coeffs() {
    const fc = this.clampFreq(this.cB5Freq);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const A = Math.pow(10, this.cB5Gain / 40);
    const S = 0.65;
    const alpha = (sinW0 * 0.5) * Math.sqrt(Math.max(0, (A + 1 / A) * (1 / S - 1) + 2));
    const twoSqrtAAlpha = 2 * Math.sqrt(A) * alpha;
    const a0 = A + 1 - (A - 1) * cosW0 + twoSqrtAAlpha;
    const invA0 = 1 / a0;
    const c = this.b5;
    c.b0 = A * (A + 1 + (A - 1) * cosW0 + twoSqrtAAlpha) * invA0;
    c.b1 = -2 * A * (A - 1 + (A + 1) * cosW0) * invA0;
    c.b2 = A * (A + 1 + (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;
    c.a1 = 2 * (A - 1 - (A + 1) * cosW0) * invA0;
    c.a2 = (A + 1 - (A - 1) * cosW0 - twoSqrtAAlpha) * invA0;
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
    const scAtt = this.scAttCoeff;
    const scRel = this.scRelCoeff;

    let b1z1L = this.b1z1L, b1z2L = this.b1z2L, b1z1R = this.b1z1R, b1z2R = this.b1z2R;
    let b2z1L = this.b2z1L, b2z2L = this.b2z2L, b2z1R = this.b2z1R, b2z2R = this.b2z2R;
    let b3z1L = this.b3z1L, b3z2L = this.b3z2L, b3z1R = this.b3z1R, b3z2R = this.b3z2R;
    let b4z1L = this.b4z1L, b4z2L = this.b4z2L, b4z1R = this.b4z1R, b4z2R = this.b4z2R;
    let b5z1L = this.b5z1L, b5z2L = this.b5z2L, b5z1R = this.b5z1R, b5z2R = this.b5z2R;
    let scz1L = this.scz1L, scz2L = this.scz2L, scz1R = this.scz1R, scz2R = this.scz2R;

    let b1 = this.b1;
    let b2 = this.b2;
    let b3 = this.b3;
    let b4 = this.b4;
    let b5 = this.b5;
    let sc = this.sc;

    for (let i = 0; i < len; i++) {
      // Smooth parameter targets
      this.cBypass = this.stepParam(this.cBypass, this.tBypass, a);
      this.cBand1On = this.stepParam(this.cBand1On, this.tBand1On, a);

      const prevB1Freq = this.cB1Freq;
      this.cB1Freq = this.stepParam(this.cB1Freq, this.tB1Freq, a);

      const prevB2Gain = this.cB2Gain;
      const prevB2Freq = this.cB2Freq;
      this.cB2Gain = this.stepParam(this.cB2Gain, this.tB2Gain, a);
      this.cB2Freq = this.stepParam(this.cB2Freq, this.tB2Freq, a);

      const prevB3Gain = this.cB3Gain;
      const prevB3Freq = this.cB3Freq;
      const prevB3Q = this.cB3Q;
      this.cB3Gain = this.stepParam(this.cB3Gain, this.tB3Gain, a);
      this.cB3Freq = this.stepParam(this.cB3Freq, this.tB3Freq, a);
      this.cB3Q = this.stepParam(this.cB3Q, this.tB3Q, a);
      this.cB3Dyn = this.stepParam(this.cB3Dyn, this.tB3Dyn, a);

      const prevB4Gain = this.cB4Gain;
      const prevB4Freq = this.cB4Freq;
      const prevB4Q = this.cB4Q;
      this.cB4Gain = this.stepParam(this.cB4Gain, this.tB4Gain, a);
      this.cB4Freq = this.stepParam(this.cB4Freq, this.tB4Freq, a);
      this.cB4Q = this.stepParam(this.cB4Q, this.tB4Q, a);

      const prevB5Gain = this.cB5Gain;
      const prevB5Freq = this.cB5Freq;
      this.cB5Gain = this.stepParam(this.cB5Gain, this.tB5Gain, a);
      this.cB5Freq = this.stepParam(this.cB5Freq, this.tB5Freq, a);

      // Update coefficients at sub-block boundaries (every 16 samples) when parameters or dynamic delta move
      if ((i & 15) === 0) {
        if (this.cB1Freq !== prevB1Freq) this.updateBand1Coeffs();
        if (this.cB2Gain !== prevB2Gain || this.cB2Freq !== prevB2Freq) this.updateBand2Coeffs();
        if (this.cB3Freq !== prevB3Freq || this.cB3Q !== prevB3Q) this.updateScCoeffs();
        if (
          this.cB3Gain !== prevB3Gain ||
          this.cB3Freq !== prevB3Freq ||
          this.cB3Q !== prevB3Q ||
          Math.abs(this.eqMudDynDb - this.lastCoeffDynDb) > 0.01
        ) {
          this.updateBand3Coeffs();
        }
        if (this.cB4Gain !== prevB4Gain || this.cB4Freq !== prevB4Freq || this.cB4Q !== prevB4Q) {
          this.updateBand4Coeffs();
        }
        if (this.cB5Gain !== prevB5Gain || this.cB5Freq !== prevB5Freq) this.updateBand5Coeffs();
      }

      const dryL = inL[i];
      const dryR = inR[i];

      // Band 1: 12 dB/oct Butterworth HPF with smooth engage mix
      const hpfL = b1.b0 * dryL + b1z1L;
      b1z1L = b1.b1 * dryL - b1.a1 * hpfL + b1z2L;
      b1z2L = b1.b2 * dryL - b1.a2 * hpfL;
      const hpfR = b1.b0 * dryR + b1z1R;
      b1z1R = b1.b1 * dryR - b1.a1 * hpfR + b1z2R;
      b1z2R = b1.b2 * dryR - b1.a2 * hpfR;

      const b1Mix = this.cBand1On;
      const x1L = dryL + (hpfL - dryL) * b1Mix;
      const x1R = dryR + (hpfR - dryR) * b1Mix;

      // Band 2: Low Shelf
      const x2L = b2.b0 * x1L + b2z1L;
      b2z1L = b2.b1 * x1L - b2.a1 * x2L + b2z2L;
      b2z2L = b2.b2 * x1L - b2.a2 * x2L;
      const x2R = b2.b0 * x1R + b2z1R;
      b2z1R = b2.b1 * x1R - b2.a1 * x2R + b2z2R;
      b2z2R = b2.b2 * x1R - b2.a2 * x2R;

      // Sidechain Bandpass Detector around Band 3 frequency
      const scL = sc.b0 * x2L + scz1L;
      scz1L = sc.b1 * x2L - sc.a1 * scL + scz2L;
      scz2L = sc.b2 * x2L - sc.a2 * scL;
      const scR = sc.b0 * x2R + scz1R;
      scz1R = sc.b1 * x2R - sc.a1 * scR + scz2R;
      scz2R = sc.b2 * x2R - sc.a2 * scR;

      const instPower = scL * scL + scR * scR;
      const envCoeff = instPower > this.scEnvPower ? scAtt : scRel;
      this.scEnvPower = envCoeff * this.scEnvPower + (1 - envCoeff) * instPower;
      if (this.scEnvPower < 1e-20) this.scEnvPower = 0;

      if (Math.abs(this.cB3Dyn) > 1e-5 && this.cBypass < 0.999) {
        const scDb = this.scEnvPower > 1e-12 ? 10 * Math.log10(this.scEnvPower) : -120;
        const excess = Math.max(0, scDb + 24.0);
        const ratio = Math.min(1.0, excess / 18.0);
        this.eqMudDynDb = this.cB3Dyn * ratio * (1 - this.cBypass);
      } else {
        this.eqMudDynDb = 0;
      }

      // Band 3: Mud Bell (static + dynamic)
      const x3L = b3.b0 * x2L + b3z1L;
      b3z1L = b3.b1 * x2L - b3.a1 * x3L + b3z2L;
      b3z2L = b3.b2 * x2L - b3.a2 * x3L;
      const x3R = b3.b0 * x2R + b3z1R;
      b3z1R = b3.b1 * x2R - b3.a1 * x3R + b3z2R;
      b3z2R = b3.b2 * x2R - b3.a2 * x3R;

      // Band 4: Presence Bell
      const x4L = b4.b0 * x3L + b4z1L;
      b4z1L = b4.b1 * x3L - b4.a1 * x4L + b4z2L;
      b4z2L = b4.b2 * x3L - b4.a2 * x4L;
      const x4R = b4.b0 * x3R + b4z1R;
      b4z1R = b4.b1 * x3R - b4.a1 * x4R + b4z2R;
      b4z2R = b4.b2 * x3R - b4.a2 * x4R;

      // Band 5: Crispy Air Shelf
      const x5L = b5.b0 * x4L + b5z1L;
      b5z1L = b5.b1 * x4L - b5.a1 * x5L + b5z2L;
      b5z2L = b5.b2 * x4L - b5.a2 * x5L;
      const x5R = b5.b0 * x4R + b5z1R;
      b5z1R = b5.b1 * x4R - b5.a1 * x5R + b5z2R;
      b5z2R = b5.b2 * x4R - b5.a2 * x5R;

      const bp = this.cBypass;
      outL[i] = x5L + (dryL - x5L) * bp;
      if (outR) outR[i] = x5R + (dryR - x5R) * bp;

      // Flush denormals
      if (Math.abs(b1z1L) < 1e-20) b1z1L = 0; if (Math.abs(b1z2L) < 1e-20) b1z2L = 0;
      if (Math.abs(b1z1R) < 1e-20) b1z1R = 0; if (Math.abs(b1z2R) < 1e-20) b1z2R = 0;
      if (Math.abs(b2z1L) < 1e-20) b2z1L = 0; if (Math.abs(b2z2L) < 1e-20) b2z2L = 0;
      if (Math.abs(b2z1R) < 1e-20) b2z1R = 0; if (Math.abs(b2z2R) < 1e-20) b2z2R = 0;
      if (Math.abs(b3z1L) < 1e-20) b3z1L = 0; if (Math.abs(b3z2L) < 1e-20) b3z2L = 0;
      if (Math.abs(b3z1R) < 1e-20) b3z1R = 0; if (Math.abs(b3z2R) < 1e-20) b3z2R = 0;
      if (Math.abs(b4z1L) < 1e-20) b4z1L = 0; if (Math.abs(b4z2L) < 1e-20) b4z2L = 0;
      if (Math.abs(b4z1R) < 1e-20) b4z1R = 0; if (Math.abs(b4z2R) < 1e-20) b4z2R = 0;
      if (Math.abs(b5z1L) < 1e-20) b5z1L = 0; if (Math.abs(b5z2L) < 1e-20) b5z2L = 0;
      if (Math.abs(b5z1R) < 1e-20) b5z1R = 0; if (Math.abs(b5z2R) < 1e-20) b5z2R = 0;
      if (Math.abs(scz1L) < 1e-20) scz1L = 0; if (Math.abs(scz2L) < 1e-20) scz2L = 0;
      if (Math.abs(scz1R) < 1e-20) scz1R = 0; if (Math.abs(scz2R) < 1e-20) scz2R = 0;
    }

    this.b1z1L = b1z1L; this.b1z2L = b1z2L; this.b1z1R = b1z1R; this.b1z2R = b1z2R;
    this.b2z1L = b2z1L; this.b2z2L = b2z2L; this.b2z1R = b2z1R; this.b2z2R = b2z2R;
    this.b3z1L = b3z1L; this.b3z2L = b3z2L; this.b3z1R = b3z1R; this.b3z2R = b3z2R;
    this.b4z1L = b4z1L; this.b4z2L = b4z2L; this.b4z1R = b4z1R; this.b4z2R = b4z2R;
    this.b5z1L = b5z1L; this.b5z2L = b5z2L; this.b5z1R = b5z1R; this.b5z2R = b5z2R;
    this.scz1L = scz1L; this.scz2L = scz2L; this.scz1R = scz1R; this.scz2R = scz2R;

    if (!this.isOffline) {
      this.meterSampleCount += len;
      if (this.meterSampleCount >= this.meterInterval) {
        this.meterSampleCount = 0;
        this.port.postMessage({
          type: 'eqMeter',
          eqMudDynDb: this.eqMudDynDb
        });
      }
    }

    return true;
  }
}

registerProcessor('master-space-eq', MasterSpaceEqProcessor);
