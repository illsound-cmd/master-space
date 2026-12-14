// Self-contained AudioWorkletProcessor for MASTER / SPACE CREATIVE SUM (PDC-compensated 3-input stereo summer)
// Input 0: Dry (from COMP), Input 1: Crush (already 32-sample FIR delayed), Input 2: Space.
// Delays Dry and Space by EXACTLY 32 samples (CRUSH_FIR_LATENCY_SAMPLES) and sums all three phase-aligned.

class MasterSpacePdcSumProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();

    // Parameters accepted for uniform lifecycle contract
    void options;

    this.delaySamples = 32;
    this.bufMask = 63; // power-of-2 ring buffer size 64
    this.dryDelayL = new Float64Array(64);
    this.dryDelayR = new Float64Array(64);
    this.spaceDelayL = new Float64Array(64);
    this.spaceDelayR = new Float64Array(64);
    this.writeIdx = 0;

    this.port.onmessage = () => {
      // Uniform message handler (no dynamic params required for fixed 32-sample PDC)
    };
  }

  process(inputs, outputs) {
    const output = outputs[0];
    if (!output || !output[0]) return true;

    const outL = output[0];
    const outR = output[1] || null;
    const len = outL.length;

    const dryIn = inputs[0];
    const crushIn = inputs[1];
    const spaceIn = inputs[2];

    const hasDry = Boolean(dryIn && dryIn[0]);
    const hasCrush = Boolean(crushIn && crushIn[0]);
    const hasSpace = Boolean(spaceIn && spaceIn[0]);

    const dryInL = hasDry ? dryIn[0] : null;
    const dryInR = hasDry ? (dryIn[1] || dryIn[0]) : null;
    const crushInL = hasCrush ? crushIn[0] : null;
    const crushInR = hasCrush ? (crushIn[1] || crushIn[0]) : null;
    const spaceInL = hasSpace ? spaceIn[0] : null;
    const spaceInR = hasSpace ? (spaceIn[1] || spaceIn[0]) : null;

    const dryBufL = this.dryDelayL;
    const dryBufR = this.dryDelayR;
    const spaceBufL = this.spaceDelayL;
    const spaceBufR = this.spaceDelayR;
    const mask = this.bufMask;
    const delay = this.delaySamples;

    for (let i = 0; i < len; i++) {
      const wIdx = this.writeIdx;
      const rIdx = (wIdx - delay) & mask;

      const delayedDryL = dryBufL[rIdx];
      const delayedDryR = dryBufR[rIdx];
      const delayedSpaceL = spaceBufL[rIdx];
      const delayedSpaceR = spaceBufR[rIdx];

      dryBufL[wIdx] = dryInL ? dryInL[i] : 0;
      dryBufR[wIdx] = dryInR ? dryInR[i] : 0;
      spaceBufL[wIdx] = spaceInL ? spaceInL[i] : 0;
      spaceBufR[wIdx] = spaceInR ? spaceInR[i] : 0;
      this.writeIdx = (wIdx + 1) & mask;

      const cL = crushInL ? crushInL[i] : 0;
      const cR = crushInR ? crushInR[i] : 0;

      const sumL = delayedDryL + cL + delayedSpaceL;
      const sumR = delayedDryR + cR + delayedSpaceR;

      outL[i] = Math.abs(sumL) < 1e-20 ? 0 : sumL;
      if (outR) outR[i] = Math.abs(sumR) < 1e-20 ? 0 : sumR;
    }

    return true;
  }
}

registerProcessor('master-space-pdc-sum', MasterSpacePdcSumProcessor);
