export const DEMO_SAMPLE_RATE = 44100;
export const DEMO_BPM = 88;

export interface DemoBeatResult {
  left: Float32Array;
  right: Float32Array;
  sampleRate: number;
  durationSec: number;
}

class DeterministicRng {
  private state: number;

  constructor(seed = 0x5EED8844) {
    this.state = seed >>> 0;
  }

  public next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 4294967296;
  }

  public nextSigned(): number {
    return this.next() * 2 - 1;
  }
}

function getSwingStepTimeSec(bar: number, step16: number, sixteenthSec: number): number {
  const globalStep = bar * 16 + step16;
  const isSwungOffbeat = (step16 & 1) === 1;
  // Classic ~58% MPC 16th-note swing: odd 16th steps sit slightly late
  const swingOffset = isSwungOffbeat ? 0.16 * sixteenthSec : 0;
  return globalStep * sixteenthSec + swingOffset;
}

function addKick(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  velocity: number,
  sampleRate: number,
  rng: DeterministicRng
): void {
  const durSamples = Math.min(Math.floor(0.32 * sampleRate), left.length - startSample);
  if (durSamples <= 0) return;

  let phase = 0;
  let clickLp = 0;
  const twoPi = 2 * Math.PI;
  const clickAlpha = 1 - Math.exp((-twoPi * 2400) / sampleRate);

  for (let i = 0; i < durSamples; i++) {
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.0015);

    // Pitch-swept MPC punch: 170 Hz -> 48 Hz
    const freq = 48 + 122 * Math.exp(-t / 0.022);
    phase += (twoPi * freq) / sampleRate;

    const bodyEnv = Math.exp(-t / 0.105);
    const body = Math.sin(phase) * bodyEnv;

    // Snappy transient beater click + low-mid thump
    const rawNoise = rng.nextSigned();
    clickLp += clickAlpha * (rawNoise - clickLp);
    const click =
      (Math.sin(twoPi * 1650 * t) * 0.45 + clickLp * 0.65) * Math.exp(-t / 0.0045);

    // Subtle harmonic warmth around 200-280 Hz + soft tape saturation
    const raw = (body * 0.95 + click * 0.38) * attack;
    const sat = Math.tanh(raw * 1.65) * 0.52 * velocity;

    // Fade tail smoothly over final 8 ms
    const tailFade = i > durSamples - 350 ? (durSamples - i) / 350 : 1;
    const sample = sat * tailFade;

    const idx = startSample + i;
    left[idx] += sample;
    right[idx] += sample;
  }
}

function addSnare(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  velocity: number,
  sampleRate: number,
  rngL: DeterministicRng,
  rngR: DeterministicRng
): void {
  const durSamples = Math.min(Math.floor(0.26 * sampleRate), left.length - startSample);
  if (durSamples <= 0) return;

  let phase = 0;
  let hpLPrev = 0;
  let hpLOut = 0;
  let hpRPrev = 0;
  let hpROut = 0;
  let lpL = 0;
  let lpR = 0;

  const twoPi = 2 * Math.PI;
  const hpCoeff = Math.exp((-twoPi * 1150) / sampleRate);
  const lpAlpha = 1 - Math.exp((-twoPi * 11500) / sampleRate);

  for (let i = 0; i < durSamples; i++) {
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.0012);

    // Snare body (~190 Hz core)
    const bodyFreq = 186 + 44 * Math.exp(-t / 0.016);
    phase += (twoPi * bodyFreq) / sampleRate;
    const body = Math.sin(phase) * Math.exp(-t / 0.068) * 0.56;

    // Crisp filtered stereo snare wire crack
    const nL = rngL.nextSigned();
    const nR = rngR.nextSigned();
    hpLOut = hpCoeff * (hpLOut + nL - hpLPrev);
    hpLPrev = nL;
    hpROut = hpCoeff * (hpROut + nR - hpRPrev);
    hpRPrev = nR;

    lpL += lpAlpha * (hpLOut - lpL);
    lpR += lpAlpha * (hpROut - lpR);

    const wireEnv = Math.exp(-t / 0.095) * 0.78 + Math.exp(-t / 0.012) * 0.35;
    const tailFade = i > durSamples - 350 ? (durSamples - i) / 350 : 1;

    const sL = Math.tanh((body + lpL * wireEnv * 0.72) * 1.35) * attack * tailFade * 0.48 * velocity;
    const sR = Math.tanh((body + lpR * wireEnv * 0.72) * 1.35) * attack * tailFade * 0.48 * velocity;

    const idx = startSample + i;
    left[idx] += sL;
    right[idx] += sR;
  }
}

function addHiHat(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  velocity: number,
  isOpen: boolean,
  pan: number,
  sampleRate: number,
  rng: DeterministicRng
): void {
  const maxDur = isOpen ? 0.32 : 0.068;
  const durSamples = Math.min(Math.floor(maxDur * sampleRate), left.length - startSample);
  if (durSamples <= 0) return;

  const twoPi = 2 * Math.PI;
  // Classic 6-oscillator metallic cluster for vintage drum machine / MPC feel
  const partials = [305, 443, 581, 742, 916, 1188];
  const decaySec = isOpen ? 0.14 : 0.022;

  let hpPrev = 0;
  let hpOut = 0;
  const hpCoeff = Math.exp((-twoPi * 6200) / sampleRate);

  const gainL = Math.cos((pan + 1) * 0.25 * Math.PI);
  const gainR = Math.sin((pan + 1) * 0.25 * Math.PI);

  for (let i = 0; i < durSamples; i++) {
    const t = i / sampleRate;
    const attack = Math.min(1, t / 0.0008);

    let metal = 0;
    for (let p = 0; p < partials.length; p++) {
      const sq = Math.sin(twoPi * partials[p] * t) >= 0 ? 1 : -1;
      metal += sq;
    }
    metal /= partials.length;

    const raw = metal * 0.48 + rng.nextSigned() * 0.72;
    hpOut = hpCoeff * (hpOut + raw - hpPrev);
    hpPrev = raw;

    const env = Math.exp(-t / decaySec) * attack;
    const tailFade = i > durSamples - 220 ? (durSamples - i) / 220 : 1;
    const val = hpOut * env * tailFade * 0.26 * velocity;

    const idx = startSample + i;
    left[idx] += val * gainL;
    right[idx] += val * gainR;
  }
}

function addSub808(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSamples: number,
  freqHz: number,
  velocity: number,
  sampleRate: number
): void {
  const durSamples = Math.min(durationSamples, left.length - startSample);
  if (durSamples <= 0) return;

  const twoPi = 2 * Math.PI;
  const attackSamples = Math.max(1, Math.floor(0.012 * sampleRate));
  const releaseSamples = Math.max(1, Math.floor(0.045 * sampleRate));
  let phase = 0;

  for (let i = 0; i < durSamples; i++) {
    const t = i / sampleRate;
    const pitchGlide = 1 + 0.35 * Math.exp(-t / 0.018);
    phase += (twoPi * freqHz * pitchGlide) / sampleRate;

    const attack = i < attackSamples ? i / attackSamples : 1;
    const release =
      i > durSamples - releaseSamples ? (durSamples - i) / releaseSamples : 1;
    const sustainDecay = Math.exp(-t / 1.45);

    // Rich sub + warm 2nd/3rd harmonics so 808 reads cleanly on studio monitors & triggers 80 Hz SC HPF
    const raw =
      Math.sin(phase) * 0.88 +
      Math.sin(phase * 2) * 0.22 +
      Math.sin(phase * 3) * 0.09;
    const sat = Math.tanh(raw * 1.35) * attack * release * sustainDecay * 0.40 * velocity;

    const idx = startSample + i;
    left[idx] += sat;
    right[idx] += sat;
  }
}

function addRhodesChord(
  left: Float32Array,
  right: Float32Array,
  startSample: number,
  durationSamples: number,
  freqs: readonly number[],
  velocity: number,
  sampleRate: number
): void {
  const durSamples = Math.min(durationSamples, left.length - startSample);
  if (durSamples <= 0) return;

  const twoPi = 2 * Math.PI;
  const attackSamples = Math.max(1, Math.floor(0.008 * sampleRate));
  const releaseSamples = Math.max(1, Math.floor(0.08 * sampleRate));

  for (let i = 0; i < durSamples; i++) {
    const t = i / sampleRate;
    const attack = i < attackSamples ? i / attackSamples : 1;
    const release =
      i > durSamples - releaseSamples ? (durSamples - i) / releaseSamples : 1;
    const decayEnv = Math.exp(-t / 0.72);

    // Subtle stereo chorus LFO (~1.6 Hz)
    const chorusMod = Math.sin(twoPi * 1.6 * t) * 0.0025;

    let sumL = 0;
    let sumR = 0;

    for (let n = 0; n < freqs.length; n++) {
      const f = freqs[n];
      // Slight voice pan & detune across the chord
      const voicePan = ((n / Math.max(1, freqs.length - 1)) * 2 - 1) * 0.45;
      const panL = Math.cos((voicePan + 1) * 0.25 * Math.PI);
      const panR = Math.sin((voicePan + 1) * 0.25 * Math.PI);

      const fL = f * (1 - 0.0018 + chorusMod);
      const fR = f * (1 + 0.0018 - chorusMod);

      // Warm fundamental + bell-tine attack harmonics (3x & 4x decay fast)
      const tineEnv = Math.exp(-t / 0.055);
      const sigL =
        Math.sin(twoPi * fL * t) +
        0.28 * Math.sin(twoPi * fL * 2 * t) * Math.exp(-t / 0.24) +
        0.16 * Math.sin(twoPi * fL * 3.01 * t) * tineEnv;
      const sigR =
        Math.sin(twoPi * fR * t) +
        0.28 * Math.sin(twoPi * fR * 2 * t) * Math.exp(-t / 0.24) +
        0.16 * Math.sin(twoPi * fR * 3.01 * t) * tineEnv;

      sumL += sigL * panL;
      sumR += sigR * panR;
    }

    const norm = 1 / freqs.length;
    const env = attack * release * decayEnv * velocity * 0.34;
    const outL = Math.tanh(sumL * norm * 1.4) * env;
    const outR = Math.tanh(sumR * norm * 1.4) * env;

    const idx = startSample + i;
    left[idx] += outL;
    right[idx] += outR;
  }
}

export function generateBoomBapDemo(sampleRate = DEMO_SAMPLE_RATE): DemoBeatResult {
  const beatSec = 60 / DEMO_BPM;
  const barSec = 4 * beatSec;
  const totalSec = 4 * barSec; // 10.90909... s
  const totalFrames = Math.round(totalSec * sampleRate);
  const durationSec = totalFrames / sampleRate;
  const sixteenthSec = beatSec / 4;

  const left = new Float32Array(totalFrames);
  const right = new Float32Array(totalFrames);

  const rngKick = new DeterministicRng(0x12345678);
  const rngSnareL = new DeterministicRng(0x9ABCDEF1);
  const rngSnareR = new DeterministicRng(0x2468ACE1);
  const rngHat = new DeterministicRng(0x13579BDF);
  const rngVinylL = new DeterministicRng(0xCAFEBABE);
  const rngVinylR = new DeterministicRng(0xDEADBEEF);

  // Bass root progression: C1 / Eb1 / G1 / F1
  const bassRoots = [32.703, 38.891, 48.999, 43.654];

  // Dusty minor-9th / minor-7th Rhodes voicings (200 Hz - 420 Hz warm core)
  const chordBars: ReadonlyArray<readonly number[]> = [
    [130.81, 155.56, 196.0, 233.08, 293.66], // Cm9
    [155.56, 196.0, 233.08, 293.66, 349.23], // Ebmaj9
    [196.0, 233.08, 293.66, 349.23, 392.0], // Gm7
    [174.61, 207.65, 261.63, 311.13, 392.0] // Fm9
  ];

  // 4-bar Boom-Bap patterns on 16-step grid
  const kickStepsByBar: ReadonlyArray<ReadonlyArray<[number, number]>> = [
    [
      [0, 1.0],
      [3, 0.72],
      [6, 0.88],
      [10, 0.94]
    ],
    [
      [0, 1.0],
      [6, 0.85],
      [10, 0.92],
      [11, 0.65]
    ],
    [
      [0, 1.0],
      [3, 0.75],
      [6, 0.88],
      [10, 0.95],
      [14, 0.74]
    ],
    [
      [0, 1.0],
      [6, 0.86],
      [10, 0.92],
      [15, 0.68]
    ]
  ];

  const snareStepsByBar: ReadonlyArray<ReadonlyArray<[number, number]>> = [
    [
      [4, 1.0],
      [7, 0.24],
      [12, 0.98]
    ],
    [
      [4, 1.0],
      [12, 0.98],
      [15, 0.26]
    ],
    [
      [4, 1.0],
      [7, 0.22],
      [12, 1.0]
    ],
    [
      [4, 1.0],
      [12, 0.96],
      [14, 0.28],
      [15, 0.34]
    ]
  ];

  for (let bar = 0; bar < 4; bar++) {
    // 1. Kicks
    for (const [step, vel] of kickStepsByBar[bar]) {
      const startSample = Math.round(getSwingStepTimeSec(bar, step, sixteenthSec) * sampleRate);
      addKick(left, right, startSample, vel, sampleRate, rngKick);
    }

    // 2. Snares + ghost hits
    for (const [step, vel] of snareStepsByBar[bar]) {
      const startSample = Math.round(getSwingStepTimeSec(bar, step, sixteenthSec) * sampleRate);
      addSnare(left, right, startSample, vel, sampleRate, rngSnareL, rngSnareR);
    }

    // 3. Swung 16th hi-hats
    for (let step = 0; step < 16; step++) {
      const isEighth = step % 2 === 0;
      const isAccent16 = step === 3 || step === 7 || step === 11 || (bar % 2 === 1 && step === 15);
      if (!isEighth && !isAccent16) continue;

      const isOpen = (bar === 1 || bar === 3) && step === 14;
      const startSample = Math.round(getSwingStepTimeSec(bar, step, sixteenthSec) * sampleRate);
      const vel =
        step % 4 === 0 ? 0.85 : isEighth ? 0.56 : 0.36;
      const pan = isOpen ? 0.24 : -0.18 + ((step % 4) - 1.5) * 0.05;
      addHiHat(left, right, startSample, vel, isOpen, pan, sampleRate, rngHat);
    }

    // 4. Deep 808 / sub-bassline synced with main kicks
    const rootHz = bassRoots[bar];
    const barStart0 = Math.round(getSwingStepTimeSec(bar, 0, sixteenthSec) * sampleRate);
    const barStart6 = Math.round(getSwingStepTimeSec(bar, 6, sixteenthSec) * sampleRate);
    const barStart10 = Math.round(getSwingStepTimeSec(bar, 10, sixteenthSec) * sampleRate);
    const nextBarStart =
      bar < 3 ? Math.round(getSwingStepTimeSec(bar + 1, 0, sixteenthSec) * sampleRate) : totalFrames;

    addSub808(left, right, barStart0, Math.max(1, barStart6 - barStart0 - 64), rootHz, 1.0, sampleRate);
    addSub808(left, right, barStart6, Math.max(1, barStart10 - barStart6 - 64), rootHz, 0.86, sampleRate);
    addSub808(
      left,
      right,
      barStart10,
      Math.max(1, nextBarStart - barStart10 - 128),
      bar === 3 ? rootHz * 1.12246 : rootHz, // turnaround fifth/step nuance on bar 4 end
      0.92,
      sampleRate
    );

    // 5. Dusty Stereo Rhodes Chord Stabs (beat 1 & syncopated "and" of 2 / beat 4)
    const chord = chordBars[bar];
    const stab1Dur = Math.round(beatSec * 1.35 * sampleRate);
    const stab2Start = Math.round(getSwingStepTimeSec(bar, 6, sixteenthSec) * sampleRate);
    const stab2Dur = Math.round(beatSec * 1.65 * sampleRate);
    addRhodesChord(left, right, barStart0, stab1Dur, chord, 0.92, sampleRate);
    addRhodesChord(left, right, stab2Start, stab2Dur, chord, 0.72, sampleRate);
  }

  // 6. Subtle vinyl crackle & warm tape hiss floor (~ -52 dBFS)
  let hissL = 0;
  let hissR = 0;
  let crackleEnv = 0;
  let cracklePan = 0;
  const hissAlpha = 1 - Math.exp((-2 * Math.PI * 3600) / sampleRate);
  const crackleDecay = Math.exp(-1 / (0.00045 * sampleRate));

  for (let i = 0; i < totalFrames; i++) {
    const nL = rngVinylL.nextSigned();
    const nR = rngVinylR.nextSigned();
    hissL += hissAlpha * (nL - hissL);
    hissR += hissAlpha * (nR - hissR);

    if (rngVinylL.next() < 0.00028) {
      crackleEnv = (0.4 + 0.6 * rngVinylR.next()) * 0.0065;
      cracklePan = rngVinylR.nextSigned();
    } else {
      crackleEnv *= crackleDecay;
    }

    const crackL = crackleEnv * (0.5 - 0.35 * cracklePan) * (rngVinylL.nextSigned() * 0.4 + 0.6);
    const crackR = crackleEnv * (0.5 + 0.35 * cracklePan) * (rngVinylR.nextSigned() * 0.4 + 0.6);

    left[i] += hissL * 0.0024 + crackL;
    right[i] += hissR * 0.0024 + crackR;
  }

  // 7. Zero-click loop boundary taper (raised cosine fade-in/fade-out at exact loop edges)
  const fadeInSamples = Math.min(Math.floor(0.002 * sampleRate), Math.floor(totalFrames / 4));
  const fadeOutSamples = Math.min(Math.floor(0.005 * sampleRate), Math.floor(totalFrames / 4));
  for (let i = 0; i < fadeInSamples; i++) {
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeInSamples));
    left[i] *= w;
    right[i] *= w;
  }
  for (let i = 0; i < fadeOutSamples; i++) {
    const idx = totalFrames - 1 - i;
    const w = 0.5 * (1 - Math.cos((Math.PI * i) / fadeOutSamples));
    left[idx] *= w;
    right[idx] *= w;
  }

  // 8. Peak-normalize to -3.0 dBFS (~0.708)
  let peak = 0;
  for (let i = 0; i < totalFrames; i++) {
    const aL = Math.abs(left[i]);
    const aR = Math.abs(right[i]);
    if (aL > peak) peak = aL;
    if (aR > peak) peak = aR;
  }

  const targetPeak = Math.pow(10, -3.0 / 20); // ~0.707946
  if (peak > 1e-6) {
    const gain = targetPeak / peak;
    for (let i = 0; i < totalFrames; i++) {
      left[i] *= gain;
      right[i] *= gain;
    }
  }

  return {
    left,
    right,
    sampleRate,
    durationSec
  };
}
