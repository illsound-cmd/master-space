// Self-contained AudioWorkletProcessor for MASTER / SPACE Module 4: SPACE [PAR]
// Clean-room MIT algorithmic stereo reverb (pre-delay, 4-stage modulated allpass diffuser, 8-tap early reflections,
// 8-channel orthogonal Hadamard FDN with RT60 feedback, LP damping, passive 20 Hz DC blocker,
// Cathedral/Tunnel macros, and separated 24 dB/oct LO CUT + 12 dB/oct HI CUT Butterworth return filters).

class MasterSpaceReverbProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    const fs = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 48000;
    this.fs = fs;
    const rateScale = fs / 48000;

    const opts = (options && options.processorOptions) || {};
    this.isOffline = Boolean(opts.isOffline);
    const init = opts.initialParams || {};

    this.smoothAlpha = 1 - Math.exp(-1 / (0.0015 * fs));

    // Parameters (instant init from initialParams for live/offline parity)
    this.tBypass = init.spaceBypass ? 1 : 0;
    this.tTunnel = init.spaceMode === 'tunnel' ? 1 : 0;
    this.cTunnel = this.tTunnel;

    this.tDecay = this.clamp(init.spaceDecay, 0.5, 20.0, 7.5);
    this.cDecay = this.tDecay;
    this.tPreDelay = this.clamp(init.spacePreDelay, 0, 250, 36);
    this.cPreDelay = this.tPreDelay;
    this.tDiffusion = this.clamp(init.spaceDiffusion, 0, 100, 85);
    this.cDiffusion = this.tDiffusion;
    this.tModulation = this.clamp(init.spaceModulation, 0, 100, 22);
    this.cModulation = this.tModulation;
    this.tLoCut = this.clamp(init.spaceLoCut, 20, 1000, 195);
    this.cLoCut = this.tLoCut;
    this.tHiCut = this.clamp(init.spaceHiCut, 1000, 20000, 6500);
    this.cHiCut = this.tHiCut;

    this.tReturnDb = this.clamp(init.spaceReturn, -60, 6, -21.0);
    this.tReturnLin = (this.tBypass || this.tReturnDb <= -59.95) ? 0 : Math.pow(10, this.tReturnDb / 20);
    this.cReturnLin = this.tReturnLin;

    // 1. Stereo Pre-Delay Ring Buffer (up to 300ms)
    this.preBufSize = Math.ceil(0.3 * fs) + 16;
    this.preBufL = new Float64Array(this.preBufSize);
    this.preBufR = new Float64Array(this.preBufSize);
    this.preWriteIdx = 0;

    // 2. 4-Stage Series Allpass Input Diffuser per channel
    const apBaseL = [142, 211, 317, 449];
    const apBaseR = [151, 223, 331, 463];
    const apPad = Math.ceil(24 * rateScale) + 8;
    this.apBaseLenL = new Float64Array(4);
    this.apBaseLenR = new Float64Array(4);
    this.apBufL = [];
    this.apBufR = [];
    this.apSizeL = new Int32Array(4);
    this.apSizeR = new Int32Array(4);
    this.apIdxL = new Int32Array(4);
    this.apIdxR = new Int32Array(4);

    for (let s = 0; s < 4; s++) {
      const lenL = Math.max(8, Math.round(apBaseL[s] * rateScale));
      const lenR = Math.max(8, Math.round(apBaseR[s] * rateScale));
      this.apBaseLenL[s] = lenL;
      this.apBaseLenR[s] = lenR;
      this.apSizeL[s] = lenL + apPad;
      this.apSizeR[s] = lenR + apPad;
      this.apBufL.push(new Float64Array(this.apSizeL[s]));
      this.apBufR.push(new Float64Array(this.apSizeR[s]));
    }

    // 3. 8-Tap Early Reflection Network + Cathedral 45ms Bloom Delay Buffer
    this.erBufSize = Math.ceil(0.14 * fs) + 16;
    this.erBufL = new Float64Array(this.erBufSize);
    this.erBufR = new Float64Array(this.erBufSize);
    this.erWriteIdx = 0;
    this.erTapMsL = new Float64Array([5.3, 11.7, 17.9, 24.3, 31.1, 39.7, 48.9, 59.3]);
    this.erTapMsR = new Float64Array([6.1, 13.1, 19.3, 26.9, 34.7, 42.1, 52.3, 63.7]);
    this.erTapGains = new Float64Array([0.48, -0.41, 0.36, -0.32, 0.28, -0.24, 0.20, -0.17]);

    // Bloom buffer (up to 60ms) for ~45ms Cathedral late tank attack
    this.bloomBufSize = Math.ceil(0.065 * fs) + 8;
    this.bloomBufL = new Float64Array(this.bloomBufSize);
    this.bloomBufR = new Float64Array(this.bloomBufSize);
    this.bloomWriteIdx = 0;
    this.bloomOffsets = new Int32Array([
      Math.max(1, Math.round(0.006 * fs)),
      Math.max(2, Math.round(0.017 * fs)),
      Math.max(3, Math.round(0.030 * fs)),
      Math.max(4, Math.round(0.045 * fs))
    ]);

    // 4. 8-Channel Orthogonal Hadamard FDN Tank
    const fdnPrimes = [1499, 1747, 2029, 2347, 2689, 3049, 3391, 3733];
    this.fdnBaseSamples = new Float64Array(8);
    this.fdnBufs = [];
    this.fdnSizes = new Int32Array(8);
    this.fdnWriteIdx = new Int32Array(8);
    const fdnModPad = Math.ceil(16 * rateScale) + 8;

    for (let k = 0; k < 8; k++) {
      const base = fdnPrimes[k] * rateScale;
      this.fdnBaseSamples[k] = base;
      const sz = Math.ceil(base * 1.05) + fdnModPad;
      this.fdnSizes[k] = sz;
      this.fdnBufs.push(new Float64Array(sz));
    }

    // Per-line late allpass diffusers inside FDN (for diffusion density without breaking Hadamard unitarity)
    const tankApPrimes = [173, 199, 229, 257, 283, 313, 349, 383];
    this.tankApBufs = [];
    this.tankApSizes = new Int32Array(8);
    this.tankApIdx = new Int32Array(8);
    for (let k = 0; k < 8; k++) {
      const sz = Math.max(8, Math.round(tankApPrimes[k] * rateScale));
      this.tankApSizes[k] = sz;
      this.tankApBufs.push(new Float64Array(sz));
    }

    // Per-line LP damping + 20 Hz passive DC blocker state
    this.fdnLpState = new Float64Array(8);
    this.dcPrevIn = new Float64Array(8);
    this.dcPrevOut = new Float64Array(8);
    this.fdnTapVec = new Float64Array(8);
    this.fdnMixVec = new Float64Array(8);

    // Passive DC blocker coeff
    this.dcR = 1 - (2 * Math.PI * 20) / fs;
    this.dcScale = (1 + this.dcR) * 0.5;

    // LFO quadrature oscillators (0.67 Hz and 1.09 Hz)
    const wLfo1 = (2 * Math.PI * 0.67) / fs;
    const wLfo2 = (2 * Math.PI * 1.09) / fs;
    this.lfo1CosD = Math.cos(wLfo1);
    this.lfo1SinD = Math.sin(wLfo1);
    this.lfo2CosD = Math.cos(wLfo2);
    this.lfo2SinD = Math.sin(wLfo2);
    this.lfo1C = 1; this.lfo1S = 0;
    this.lfo2C = 1; this.lfo2S = 0;

    // Tunnel resonant mid-band emphasis peaking EQ (~880 Hz, Q=0.85, +5.5 dB)
    this.tunnelMid = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.tmz1L = 0; this.tmz2L = 0; this.tmz1R = 0; this.tmz2R = 0;
    this.initTunnelMidFilter();

    // Post-tank separated Butterworth return filters:
    // LO CUT: 24 dB/oct = 2 cascaded 2nd-order Butterworth HPF (Q1=0.54119610, Q2=1.30656296)
    // HI CUT: 12 dB/oct = 1 2nd-order Butterworth LPF (Q=0.70710678)
    this.hp1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.hp2 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.lp1 = { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0 };
    this.hp1z1L = 0; this.hp1z2L = 0; this.hp1z1R = 0; this.hp1z2R = 0;
    this.hp2z1L = 0; this.hp2z2L = 0; this.hp2z1R = 0; this.hp2z2R = 0;
    this.lp1z1L = 0; this.lp1z2L = 0; this.lp1z1R = 0; this.lp1z2R = 0;

    this.updateLoCutCoeffs();
    this.updateHiCutCoeffs();

    this.port.onmessage = (event) => {
      const msg = event && event.data;
      if (!msg || msg.type !== 'params' || !msg.data) return;
      const d = msg.data;
      if (d.spaceBypass !== undefined) this.tBypass = d.spaceBypass ? 1 : 0;
      if (d.spaceMode !== undefined) this.tTunnel = d.spaceMode === 'tunnel' ? 1 : 0;
      if (d.spaceDecay !== undefined) this.tDecay = this.clamp(d.spaceDecay, 0.5, 20.0, this.tDecay);
      if (d.spacePreDelay !== undefined) this.tPreDelay = this.clamp(d.spacePreDelay, 0, 250, this.tPreDelay);
      if (d.spaceDiffusion !== undefined) this.tDiffusion = this.clamp(d.spaceDiffusion, 0, 100, this.tDiffusion);
      if (d.spaceModulation !== undefined) this.tModulation = this.clamp(d.spaceModulation, 0, 100, this.tModulation);
      if (d.spaceLoCut !== undefined) this.tLoCut = this.clamp(d.spaceLoCut, 20, 1000, this.tLoCut);
      if (d.spaceHiCut !== undefined) this.tHiCut = this.clamp(d.spaceHiCut, 1000, 20000, this.tHiCut);
      if (d.spaceReturn !== undefined) this.tReturnDb = this.clamp(d.spaceReturn, -60, 6, this.tReturnDb);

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

  initTunnelMidFilter() {
    const fc = Math.min(this.fs * 0.45, 880);
    const w0 = (2 * Math.PI * fc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const A = Math.pow(10, 5.5 / 40);
    const alpha = sinW0 / (2 * 0.85);
    const invA0 = 1 / (1 + alpha / A);
    const c = this.tunnelMid;
    c.b0 = (1 + alpha * A) * invA0;
    c.b1 = -2 * cosW0 * invA0;
    c.b2 = (1 - alpha * A) * invA0;
    c.a1 = -2 * cosW0 * invA0;
    c.a2 = (1 - alpha / A) * invA0;
  }

  designHpf(target, fc, q) {
    const safeFc = Math.min(this.fs * 0.48, Math.max(10, fc));
    const w0 = (2 * Math.PI * safeFc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * q);
    const invA0 = 1 / (1 + alpha);
    target.b0 = (1 + cosW0) * 0.5 * invA0;
    target.b1 = -(1 + cosW0) * invA0;
    target.b2 = target.b0;
    target.a1 = -2 * cosW0 * invA0;
    target.a2 = (1 - alpha) * invA0;
  }

  updateLoCutCoeffs() {
    this.designHpf(this.hp1, this.cLoCut, 0.5411961);
    this.designHpf(this.hp2, this.cLoCut, 1.30656296);
  }

  updateHiCutCoeffs() {
    const safeFc = Math.min(this.fs * 0.48, Math.max(200, this.cHiCut));
    const w0 = (2 * Math.PI * safeFc) / this.fs;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * Math.SQRT1_2);
    const invA0 = 1 / (1 + alpha);
    const c = this.lp1;
    c.b0 = (1 - cosW0) * 0.5 * invA0;
    c.b1 = (1 - cosW0) * invA0;
    c.b2 = c.b0;
    c.a1 = -2 * cosW0 * invA0;
    c.a2 = (1 - alpha) * invA0;
  }

  readLinear(buf, size, writeIdx, delaySamples) {
    let rPos = writeIdx - delaySamples;
    while (rPos < 0) rPos += size;
    while (rPos >= size) rPos -= size;
    const idx0 = Math.floor(rPos);
    const idx1 = idx0 + 1 >= size ? 0 : idx0 + 1;
    const frac = rPos - idx0;
    return buf[idx0] + frac * (buf[idx1] - buf[idx0]);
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
    const fs = this.fs;
    const rateScale = fs / 48000;
    const invSqrt8 = 0.3535533905932738;
    const invMsFs = 0.001 * fs;
    const dcR = this.dcR;
    const dcScale = this.dcScale;

    const fdnTapVec = this.fdnTapVec;
    const fdnMixVec = this.fdnMixVec;

    let hp1z1L = this.hp1z1L, hp1z2L = this.hp1z2L, hp1z1R = this.hp1z1R, hp1z2R = this.hp1z2R;
    let hp2z1L = this.hp2z1L, hp2z2L = this.hp2z2L, hp2z1R = this.hp2z1R, hp2z2R = this.hp2z2R;
    let lp1z1L = this.lp1z1L, lp1z2L = this.lp1z2L, lp1z1R = this.lp1z1R, lp1z2R = this.lp1z2R;
    let tmz1L = this.tmz1L, tmz2L = this.tmz2L, tmz1R = this.tmz1R, tmz2R = this.tmz2R;

    const hp1 = this.hp1, hp2 = this.hp2, lp1 = this.lp1, tm = this.tunnelMid;

    for (let i = 0; i < len; i++) {
      this.cReturnLin = this.stepParam(this.cReturnLin, this.tReturnLin, a);
      this.cTunnel = this.stepParam(this.cTunnel, this.tTunnel, a);
      this.cDecay = this.stepParam(this.cDecay, this.tDecay, a);
      this.cPreDelay = this.stepParam(this.cPreDelay, this.tPreDelay, a);
      this.cDiffusion = this.stepParam(this.cDiffusion, this.tDiffusion, a);
      this.cModulation = this.stepParam(this.cModulation, this.tModulation, a);

      const prevLoCut = this.cLoCut;
      const prevHiCut = this.cHiCut;
      this.cLoCut = this.stepParam(this.cLoCut, this.tLoCut, a);
      this.cHiCut = this.stepParam(this.cHiCut, this.tHiCut, a);
      if ((i & 15) === 0) {
        if (this.cLoCut !== prevLoCut) this.updateLoCutCoeffs();
        if (this.cHiCut !== prevHiCut) this.updateHiCutCoeffs();
      }

      // Advance LFO quadrature oscillators
      const nc1 = this.lfo1C * this.lfo1CosD - this.lfo1S * this.lfo1SinD;
      const ns1 = this.lfo1S * this.lfo1CosD + this.lfo1C * this.lfo1SinD;
      this.lfo1C = nc1; this.lfo1S = ns1;

      const nc2 = this.lfo2C * this.lfo2CosD - this.lfo2S * this.lfo2SinD;
      const ns2 = this.lfo2S * this.lfo2CosD + this.lfo2C * this.lfo2SinD;
      this.lfo2C = nc2; this.lfo2S = ns2;

      const xL = inL ? inL[i] : 0;
      const xR = inR ? inR[i] : 0;

      // 1. Pre-delay
      const preDelaySamples = Math.min(this.preBufSize - 4, Math.max(0, this.cPreDelay * invMsFs));
      this.preBufL[this.preWriteIdx] = Math.abs(xL) < 1e-20 ? 0 : xL;
      this.preBufR[this.preWriteIdx] = Math.abs(xR) < 1e-20 ? 0 : xR;
      const pdL = this.readLinear(this.preBufL, this.preBufSize, this.preWriteIdx, preDelaySamples);
      const pdR = this.readLinear(this.preBufR, this.preBufSize, this.preWriteIdx, preDelaySamples);
      this.preWriteIdx = this.preWriteIdx + 1 >= this.preBufSize ? 0 : this.preWriteIdx + 1;

      const diffNorm = this.cDiffusion * 0.01;
      const tun = this.cTunnel;
      const cat = 1 - tun;

      // Macro mapping: Cathedral (0.88 * diff) vs Tunnel (0.45 * diff)
      const lateDiff = (cat * 0.88 + tun * 0.45) * diffNorm;
      const apGain = 0.30 + 0.32 * lateDiff;
      const modDepth = (this.cModulation * 0.01) * 5.0 * rateScale;

      // 2. 4-Stage Series Allpass Input Diffuser (L/R)
      let dL = pdL;
      let dR = pdR;
      for (let s = 0; s < 4; s++) {
        const modVal = (s & 1) === 0 ? (s === 0 ? nc1 : ns2) : (s === 1 ? ns1 : nc2);
        const modOff = modDepth * modVal;

        const szL = this.apSizeL[s];
        const wL = this.apIdxL[s];
        const bufL = this.apBufL[s];
        const delL = Math.min(szL - 3, Math.max(2, this.apBaseLenL[s] + modOff));
        const tapL = this.readLinear(bufL, szL, wL, delL);
        let vL = dL + apGain * tapL;
        if (Math.abs(vL) < 1e-20) vL = 0;
        bufL[wL] = vL;
        dL = tapL - apGain * vL;
        this.apIdxL[s] = wL + 1 >= szL ? 0 : wL + 1;

        const szR = this.apSizeR[s];
        const wR = this.apIdxR[s];
        const bufR = this.apBufR[s];
        const delR = Math.min(szR - 3, Math.max(2, this.apBaseLenR[s] - modOff));
        const tapR = this.readLinear(bufR, szR, wR, delR);
        let vR = dR + apGain * tapR;
        if (Math.abs(vR) < 1e-20) vR = 0;
        bufR[wR] = vR;
        dR = tapR - apGain * vR;
        this.apIdxR[s] = wR + 1 >= szR ? 0 : wR + 1;
      }

      // 3. 8-Tap Early Reflections Network
      const erTapScale = cat * 1.0 + tun * 0.65;
      let erL = 0;
      let erR = 0;
      for (let t = 0; t < 8; t++) {
        const tapSampL = Math.max(1, this.erTapMsL[t] * erTapScale * invMsFs);
        const tapSampR = Math.max(1, this.erTapMsR[t] * erTapScale * invMsFs);
        const g = this.erTapGains[t];
        erL += g * this.readLinear(this.erBufL, this.erBufSize, this.erWriteIdx, tapSampL);
        erR += g * this.readLinear(this.erBufR, this.erBufSize, this.erWriteIdx, tapSampR);
      }
      const erFb = tun * 0.32;
      let erInL = dL + erFb * erL;
      let erInR = dR + erFb * erR;
      if (Math.abs(erInL) < 1e-20) erInL = 0;
      if (Math.abs(erInR) < 1e-20) erInR = 0;
      this.erBufL[this.erWriteIdx] = erInL;
      this.erBufR[this.erWriteIdx] = erInR;
      this.erWriteIdx = this.erWriteIdx + 1 >= this.erBufSize ? 0 : this.erWriteIdx + 1;

      // Cathedral ~45ms bloom attack shaping on late tank input vs direct Tunnel injection
      this.bloomBufL[this.bloomWriteIdx] = dL;
      this.bloomBufR[this.bloomWriteIdx] = dR;
      let bloomL = 0;
      let bloomR = 0;
      const bSz = this.bloomBufSize;
      const bW = this.bloomWriteIdx;
      const bWeights0 = 0.15, bWeights1 = 0.25, bWeights2 = 0.30, bWeights3 = 0.30;
      let idx = bW - this.bloomOffsets[0]; if (idx < 0) idx += bSz;
      bloomL += bWeights0 * this.bloomBufL[idx]; bloomR += bWeights0 * this.bloomBufR[idx];
      idx = bW - this.bloomOffsets[1]; if (idx < 0) idx += bSz;
      bloomL += bWeights1 * this.bloomBufL[idx]; bloomR += bWeights1 * this.bloomBufR[idx];
      idx = bW - this.bloomOffsets[2]; if (idx < 0) idx += bSz;
      bloomL += bWeights2 * this.bloomBufL[idx]; bloomR += bWeights2 * this.bloomBufR[idx];
      idx = bW - this.bloomOffsets[3]; if (idx < 0) idx += bSz;
      bloomL += bWeights3 * this.bloomBufL[idx]; bloomR += bWeights3 * this.bloomBufR[idx];
      this.bloomWriteIdx = bW + 1 >= bSz ? 0 : bW + 1;

      const tankInL = bloomL * cat + (dL + 0.35 * erL) * tun;
      const tankInR = bloomR * cat + (dR + 0.35 * erR) * tun;

      // 4. 8-Channel Orthogonal Hadamard FDN Tank
      const modeDelayScale = cat * 0.92 + tun * 0.28;
      const dampFreq = cat * 4200 + tun * 6200;
      const dampCoeff = 1 - Math.exp((-2 * Math.PI * dampFreq) / fs);
      const tankApGain = 0.52 * lateDiff;
      const fdnModAmp = (this.cModulation * 0.01) * 3.5 * rateScale;

      for (let k = 0; k < 8; k++) {
        const modVal = k === 0 ? nc1 : k === 2 ? ns1 : k === 4 ? nc2 : k === 6 ? ns2 : 0;
        const delSamples = Math.min(
          this.fdnSizes[k] - 3,
          Math.max(8, this.fdnBaseSamples[k] * modeDelayScale + fdnModAmp * modVal)
        );
        const rawTap = this.readLinear(this.fdnBufs[k], this.fdnSizes[k], this.fdnWriteIdx[k], delSamples);

        // Late per-line allpass diffuser
        const tApBuf = this.tankApBufs[k];
        const tApSz = this.tankApSizes[k];
        const tApI = this.tankApIdx[k];
        const tApOut = tApBuf[tApI];
        let vAp = rawTap + tankApGain * tApOut;
        if (Math.abs(vAp) < 1e-20) vAp = 0;
        tApBuf[tApI] = vAp;
        const diffTap = tApOut - tankApGain * vAp;
        this.tankApIdx[k] = tApI + 1 >= tApSz ? 0 : tApI + 1;

        // 1-pole LP damping
        let lp = this.fdnLpState[k] + dampCoeff * (diffTap - this.fdnLpState[k]);
        if (Math.abs(lp) < 1e-20) lp = 0;
        this.fdnLpState[k] = lp;

        // 20 Hz passive DC blocker
        let dcOut = dcScale * (lp - this.dcPrevIn[k]) + dcR * this.dcPrevOut[k];
        if (Math.abs(dcOut) < 1e-20) dcOut = 0;
        this.dcPrevIn[k] = lp;
        this.dcPrevOut[k] = dcOut;

        // Per-line RT60 feedback gain
        const delaySec = delSamples / fs;
        const gRt60 = Math.min(0.9992, Math.pow(10, (-3 * delaySec) / this.cDecay));
        const val = dcOut * gRt60;
        fdnTapVec[k] = val;
        fdnMixVec[k] = val;
      }

      // Fast 8-point Sylvester Walsh-Hadamard transform (in-place, 24 ops, strictly unitary)
      // Stage 1 (stride 1)
      let a0 = fdnMixVec[0], a1 = fdnMixVec[1], a2 = fdnMixVec[2], a3 = fdnMixVec[3];
      let a4 = fdnMixVec[4], a5 = fdnMixVec[5], a6 = fdnMixVec[6], a7 = fdnMixVec[7];
      let b0 = a0 + a1, b1 = a0 - a1, b2 = a2 + a3, b3 = a2 - a3;
      let b4 = a4 + a5, b5 = a4 - a5, b6 = a6 + a7, b7 = a6 - a7;
      // Stage 2 (stride 2)
      let c0 = b0 + b2, c1 = b1 + b3, c2 = b0 - b2, c3 = b1 - b3;
      let c4 = b4 + b6, c5 = b5 + b7, c6 = b4 - b6, c7 = b5 - b7;
      // Stage 3 (stride 4) & 1/sqrt(8) scaling
      fdnMixVec[0] = (c0 + c4) * invSqrt8;
      fdnMixVec[1] = (c1 + c5) * invSqrt8;
      fdnMixVec[2] = (c2 + c6) * invSqrt8;
      fdnMixVec[3] = (c3 + c7) * invSqrt8;
      fdnMixVec[4] = (c0 - c4) * invSqrt8;
      fdnMixVec[5] = (c1 - c5) * invSqrt8;
      fdnMixVec[6] = (c2 - c6) * invSqrt8;
      fdnMixVec[7] = (c3 - c7) * invSqrt8;

      const injScale = 0.35;
      for (let k = 0; k < 8; k++) {
        const inj = (k & 1) === 0 ? tankInL : tankInR;
        let nextVal = fdnMixVec[k] + inj * injScale;
        if (Math.abs(nextVal) < 1e-20) nextVal = 0;
        const w = this.fdnWriteIdx[k];
        this.fdnBufs[k][w] = nextVal;
        this.fdnWriteIdx[k] = w + 1 >= this.fdnSizes[k] ? 0 : w + 1;
      }

      // Decorrelated stereo tank output
      const tankL = 0.80 * (fdnTapVec[0] - fdnTapVec[2] + fdnTapVec[4] - fdnTapVec[6]);
      const tankR = 0.80 * (fdnTapVec[1] - fdnTapVec[3] + fdnTapVec[5] - fdnTapVec[7]);

      const erWeight = cat * 0.18 + tun * 0.82;
      const lateWeight = cat * 1.0 + tun * 0.65;

      let wetL = erWeight * erL + lateWeight * tankL;
      let wetR = erWeight * erR + lateWeight * tankR;

      // Tunnel resonant mid-band emphasis (400 Hz - 1.8 kHz)
      const tmOutL = tm.b0 * wetL + tmz1L;
      tmz1L = tm.b1 * wetL - tm.a1 * tmOutL + tmz2L;
      tmz2L = tm.b2 * wetL - tm.a2 * tmOutL;
      const tmOutR = tm.b0 * wetR + tmz1R;
      tmz1R = tm.b1 * wetR - tm.a1 * tmOutR + tmz2R;
      tmz2R = tm.b2 * wetR - tm.a2 * tmOutR;

      wetL += (tmOutL - wetL) * tun;
      wetR += (tmOutR - wetR) * tun;

      // 5. Separated Butterworth Post-Tank Return Filters
      // LO CUT: 24 dB/oct (2 cascaded 2nd-order Butterworth HPF)
      const h1L = hp1.b0 * wetL + hp1z1L;
      hp1z1L = hp1.b1 * wetL - hp1.a1 * h1L + hp1z2L;
      hp1z2L = hp1.b2 * wetL - hp1.a2 * h1L;
      const h1R = hp1.b0 * wetR + hp1z1R;
      hp1z1R = hp1.b1 * wetR - hp1.a1 * h1R + hp1z2R;
      hp1z2R = hp1.b2 * wetR - hp1.a2 * h1R;

      const h2L = hp2.b0 * h1L + hp2z1L;
      hp2z1L = hp2.b1 * h1L - hp2.a1 * h2L + hp2z2L;
      hp2z2L = hp2.b2 * h1L - hp2.a2 * h2L;
      const h2R = hp2.b0 * h1R + hp2z1R;
      hp2z1R = hp2.b1 * h1R - hp2.a1 * h2R + hp2z2R;
      hp2z2R = hp2.b2 * h1R - hp2.a2 * h2R;

      // HI CUT: 12 dB/oct Butterworth LPF
      const fL = lp1.b0 * h2L + lp1z1L;
      lp1z1L = lp1.b1 * h2L - lp1.a1 * fL + lp1z2L;
      lp1z2L = lp1.b2 * h2L - lp1.a2 * fL;
      const fR = lp1.b0 * h2R + lp1z1R;
      lp1z1R = lp1.b1 * h2R - lp1.a1 * fR + lp1z2R;
      lp1z2R = lp1.b2 * h2R - lp1.a2 * fR;

      const ret = this.cReturnLin;
      const yL = fL * ret;
      const yR = fR * ret;
      outL[i] = Math.abs(yL) < 1e-20 ? 0 : yL;
      if (outR) outR[i] = Math.abs(yR) < 1e-20 ? 0 : yR;

      // Denormal flushing on Biquads
      if (Math.abs(tmz1L) < 1e-20) tmz1L = 0; if (Math.abs(tmz2L) < 1e-20) tmz2L = 0;
      if (Math.abs(tmz1R) < 1e-20) tmz1R = 0; if (Math.abs(tmz2R) < 1e-20) tmz2R = 0;
      if (Math.abs(hp1z1L) < 1e-20) hp1z1L = 0; if (Math.abs(hp1z2L) < 1e-20) hp1z2L = 0;
      if (Math.abs(hp1z1R) < 1e-20) hp1z1R = 0; if (Math.abs(hp1z2R) < 1e-20) hp1z2R = 0;
      if (Math.abs(hp2z1L) < 1e-20) hp2z1L = 0; if (Math.abs(hp2z2L) < 1e-20) hp2z2L = 0;
      if (Math.abs(hp2z1R) < 1e-20) hp2z1R = 0; if (Math.abs(hp2z2R) < 1e-20) hp2z2R = 0;
      if (Math.abs(lp1z1L) < 1e-20) lp1z1L = 0; if (Math.abs(lp1z2L) < 1e-20) lp1z2L = 0;
      if (Math.abs(lp1z1R) < 1e-20) lp1z1R = 0; if (Math.abs(lp1z2R) < 1e-20) lp1z2R = 0;
    }

    // Periodically renormalize LFO phasors to avoid drift
    const mag1 = Math.hypot(this.lfo1C, this.lfo1S);
    if (mag1 > 0) { this.lfo1C /= mag1; this.lfo1S /= mag1; }
    const mag2 = Math.hypot(this.lfo2C, this.lfo2S);
    if (mag2 > 0) { this.lfo2C /= mag2; this.lfo2S /= mag2; }

    this.hp1z1L = hp1z1L; this.hp1z2L = hp1z2L; this.hp1z1R = hp1z1R; this.hp1z2R = hp1z2R;
    this.hp2z1L = hp2z1L; this.hp2z2L = hp2z2L; this.hp2z1R = hp2z1R; this.hp2z2R = hp2z2R;
    this.lp1z1L = lp1z1L; this.lp1z2L = lp1z2L; this.lp1z1R = lp1z1R; this.lp1z2R = lp1z2R;
    this.tmz1L = tmz1L; this.tmz2L = tmz2L; this.tmz1R = tmz1R; this.tmz2R = tmz2R;

    return true;
  }
}

registerProcessor('master-space-reverb', MasterSpaceReverbProcessor);
