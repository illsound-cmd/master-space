import {
  MasterSpaceState,
  PresetDefinition,
  createDefaultState
} from '../core/parameterSchema';

function buildPresetState(overrides: Partial<MasterSpaceState>): MasterSpaceState {
  return {
    ...createDefaultState(),
    ...overrides
  };
}

export const FACTORY_PRESETS: PresetDefinition[] = [
  {
    id: '01_CATHEDRAL_CRISPY_MASTER',
    name: '01_CATHEDRAL_CRISPY_MASTER',
    description:
      'Signature Boom-Bap master: controlled sub-mud, silky 10.5 kHz air, subtle 12-bit mid grit, and deep Cathedral bloom.',
    isFactory: true,
    state: buildPresetState({
      eqBand1On: true,
      eqBand1Freq: 30,
      eqBand2Gain: 1.2,
      eqBand2Freq: 95,
      eqBand3Gain: -2.0,
      eqBand3Freq: 260,
      eqBand3Q: 1.4,
      eqBand3DynRange: -1.5,
      eqBand4Gain: 1.5,
      eqBand4Freq: 2800,
      eqBand4Q: 1.0,
      eqBand5Gain: 3.2,
      eqBand5Freq: 10500,

      compThreshold: -14.0,
      compRatio: 2.5,
      compAttack: 18.0,
      compRelease: 120,
      compMakeup: 1.5,
      compScHpf: true,

      crushBandLow: false,
      crushBandMid: true,
      crushBandHigh: false,
      crushLoXover: 220,
      crushHiXover: 4200,
      crushBits: 12,
      crushDither: true,
      crushSampleRate: 18500,
      crushJitter: 18,
      crushReturn: -22.0,

      spaceMode: 'cathedral',
      spaceDecay: 7.5,
      spacePreDelay: 36,
      spaceDiffusion: 85,
      spaceModulation: 22,
      spaceLoCut: 195,
      spaceHiCut: 6500,
      spaceReturn: -21.0,

      limitDrive: 1.5,
      limitOversampling: 4,
      limitCeiling: -0.3,
      limitTruePeak: true
    })
  },
  {
    id: '02_LOFI_MPC_GRIT_88',
    name: '02_LOFI_MPC_GRIT_88',
    description:
      'Punchy 11-bit MPC3000/SP-1200 sampler crunch on mids & highs with warm low shelf, snappy glue, and tight tunnel tail.',
    isFactory: true,
    state: buildPresetState({
      eqBand2Gain: 2.0,
      eqBand5Gain: 2.2,
      eqBand5Freq: 9200,

      compThreshold: -16.0,
      compRatio: 3.5,
      compAttack: 24.0,
      compRelease: 90,

      crushBandLow: false,
      crushBandMid: true,
      crushBandHigh: true,
      crushBits: 11,
      crushDither: false,
      crushSampleRate: 14200,
      crushJitter: 34,
      crushReturn: -14.5,

      spaceMode: 'tunnel',
      spaceDecay: 2.8,
      spaceReturn: -26.0,

      limitDrive: 2.2
    })
  },
  {
    id: '03_TUNNEL_SUB_GLUE',
    name: '03_TUNNEL_SUB_GLUE',
    description:
      'Dark underground Boom-Bap concrete tunnel corridor with tight 808 sub glue, scooped mud, and crisp upper sheen.',
    isFactory: true,
    state: buildPresetState({
      eqBand2Gain: 1.8,
      eqBand2Freq: 80,
      eqBand3Gain: -2.8,
      eqBand3Freq: 240,
      eqBand5Gain: 2.8,
      eqBand5Freq: 11500,

      compThreshold: -15.5,
      compRatio: 3.0,
      compScHpf: true,

      spaceMode: 'tunnel',
      spaceDecay: 3.4,
      spacePreDelay: 22,
      spaceDiffusion: 48,
      spaceLoCut: 220,
      spaceHiCut: 4800,
      spaceReturn: -17.5
    })
  },
  {
    id: '04_CLEAN_AIR_TRANSPARENCY',
    name: '04_CLEAN_AIR_TRANSPARENCY',
    description:
      'Commercial open transparent master with bitcrusher bypassed, gentle 2:1 bus glue, 12 kHz air lift, and subtle Cathedral sheen.',
    isFactory: true,
    state: buildPresetState({
      eqBand1Freq: 28,
      eqBand2Gain: 0.8,
      eqBand2Freq: 85,
      eqBand3Gain: -1.2,
      eqBand3Freq: 280,
      eqBand3DynRange: -0.8,
      eqBand4Gain: 1.0,
      eqBand4Freq: 3200,
      eqBand5Gain: 4.0,
      eqBand5Freq: 12000,

      compThreshold: -11.5,
      compRatio: 2.0,
      compAttack: 28.0,
      compRelease: 160,

      crushBypass: true,

      spaceMode: 'cathedral',
      spaceDecay: 6.2,
      spaceLoCut: 240,
      spaceReturn: -26.5,

      limitDrive: 1.0,
      limitCeiling: -0.2
    })
  }
];
