import { MeterSnapshot } from '../../core/audioEngineTypes';
import {
  ModuleId,
  NumericParamId,
  OversamplingFactor,
  PARAM_SPECS
} from '../../core/parameterSchema';
import { StateStore, StoreSnapshot } from '../../core/stateStore';
import { EqVisualizer } from '../components/EqVisualizer';
import { LedMeter } from '../components/LedMeter';
import { KnobTier, RotaryKnob } from '../components/RotaryKnob';
import { SpaceDecayVisualizer } from '../components/SpaceDecayVisualizer';

interface ToggleBtnRef {
  btn: HTMLButtonElement;
  led: HTMLSpanElement;
  textEl?: HTMLSpanElement;
}

export class ModuleWorkspace {
  public readonly element: HTMLElement;
  private readonly store: StateStore;

  private readonly panels = new Map<ModuleId, HTMLElement>();
  private readonly bypassPills = new Map<ModuleId, HTMLSpanElement>();
  private readonly knobs = new Map<NumericParamId, RotaryKnob>();

  // Module 1: EQ
  private readonly eqVisualizer: EqVisualizer;
  private eqBand1Btn!: ToggleBtnRef;
  private eqDynMeterVal!: HTMLSpanElement;

  // Module 2: COMP
  private compVfdThresh!: HTMLDivElement;
  private compVfdSub!: HTMLDivElement;
  private compScHpfBtn!: ToggleBtnRef;
  private readonly compGrMeter: LedMeter;
  private compGrReadout!: HTMLDivElement;

  // Module 3: CRUSH
  private crushLowBtn!: ToggleBtnRef;
  private crushMidBtn!: ToggleBtnRef;
  private crushHighBtn!: ToggleBtnRef;
  private crushDitherBtn!: ToggleBtnRef;
  private crushSpecLow!: HTMLDivElement;
  private crushSpecMid!: HTMLDivElement;
  private crushSpecHigh!: HTMLDivElement;
  private crushSpecLoLabel!: HTMLSpanElement;
  private crushSpecMidLabel!: HTMLSpanElement;
  private crushSpecHiLabel!: HTMLSpanElement;
  private crushBitsVfd!: HTMLDivElement;
  private crushRateVfd!: HTMLDivElement;

  // Module 4: SPACE
  private spaceCathedralBtn!: ToggleBtnRef;
  private spaceTunnelBtn!: ToggleBtnRef;
  private readonly spaceDecayVisualizer: SpaceDecayVisualizer;
  private spaceSpecBox!: HTMLDivElement;

  // Module 5: LIMIT
  private limitOsBtns = new Map<OversamplingFactor, ToggleBtnRef>();
  private limitTruePeakBtn!: ToggleBtnRef;
  private limitCeilingVfd!: HTMLDivElement;
  private readonly limitGrMeter: LedMeter;
  private limitGrReadout!: HTMLDivElement;
  private limitGrPeakSub!: HTMLDivElement;

  private lastSampleRate = 48000;
  private lastMudDynDb = 0;
  private lastFocusedModule: ModuleId = 'eq';

  constructor(store: StateStore) {
    this.store = store;

    this.element = document.createElement('section');
    this.element.className = 'module-workspace';
    this.element.setAttribute('aria-label', 'Active Mastering Module Workspace');

    this.eqVisualizer = new EqVisualizer(this.store);
    this.compGrMeter = new LedMeter({
      label: 'GR dB',
      mode: 'gr',
      tall: true,
      showScale: true,
      id: 'meter-comp-gr'
    });
    this.spaceDecayVisualizer = new SpaceDecayVisualizer();
    this.limitGrMeter = new LedMeter({
      label: 'LIM GR',
      mode: 'gr',
      tall: true,
      showScale: true,
      id: 'meter-limit-gr'
    });

    this.element.append(
      this.buildEqPanel(),
      this.buildCompPanel(),
      this.buildCrushPanel(),
      this.buildSpacePanel(),
      this.buildLimitPanel()
    );
  }

  private createKnob(paramId: NumericParamId, tier: KnobTier, label?: string): HTMLElement {
    const knob = new RotaryKnob({ paramId, store: this.store, tier, label });
    this.knobs.set(paramId, knob);
    return knob.element;
  }

  private createToggleButton(
    id: string,
    label: string,
    title: string,
    onClick: () => void,
    dynamicText?: boolean
  ): ToggleBtnRef {
    const btn = document.createElement('button');
    btn.id = id;
    btn.type = 'button';
    btn.className = 'rack-btn rack-btn--dark';
    btn.title = title;
    btn.setAttribute('aria-pressed', 'false');

    const led = document.createElement('span');
    led.className = 'hw-led';

    const span = document.createElement('span');
    span.textContent = label;

    btn.append(led, span);
    btn.addEventListener('click', onClick);

    return { btn, led, textEl: dynamicText ? span : undefined };
  }

  private createPanelHeader(
    moduleId: ModuleId,
    titleText: string,
    specText: string
  ): HTMLDivElement {
    const header = document.createElement('div');
    header.className = 'module-header-strip';

    const title = document.createElement('span');
    title.className = 'module-header-title';
    title.textContent = titleText;

    const right = document.createElement('div');
    right.className = 'btn-row';

    const spec = document.createElement('span');
    spec.className = 'module-header-spec';
    spec.textContent = specText;

    const pill = document.createElement('span');
    pill.className = 'module-bypass-pill';
    pill.textContent = 'ACTIVE';
    this.bypassPills.set(moduleId, pill);

    right.append(spec, pill);
    header.append(title, right);
    return header;
  }

  private createSubpanel(titleText: string, badgeText?: string): {
    panel: HTMLDivElement;
    titleEl: HTMLDivElement;
  } {
    const panel = document.createElement('div');
    panel.className = 'chassis-subpanel';

    const titleEl = document.createElement('div');
    titleEl.className = 'subpanel-title';
    const lbl = document.createElement('span');
    lbl.textContent = titleText;
    titleEl.appendChild(lbl);

    if (badgeText) {
      const badge = document.createElement('span');
      badge.className = 'subpanel-badge';
      badge.textContent = badgeText;
      titleEl.appendChild(badge);
    }

    panel.appendChild(titleEl);
    return { panel, titleEl };
  }

  // =========================================================================
  // MODULE 1: EQ
  // =========================================================================
  private buildEqPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'module-panel is-active';
    panel.dataset.panel = 'eq';

    const header = this.createPanelHeader(
      'eq',
      'MODULE 01 // 5-BAND PARAMETRIC & DYNAMIC EQ',
      'RBJ BIQUAD • DYNAMIC MUD CONTROL • ZERO LATENCY'
    );

    const vizFrame = document.createElement('div');
    vizFrame.className = 'vfd-screen eq-visualizer-frame';
    vizFrame.appendChild(this.eqVisualizer.element);

    const cols = document.createElement('div');
    cols.className = 'eq-columns-grid';

    // Band 1: HPF
    const b1 = document.createElement('div');
    b1.className = 'eq-band-col';
    b1.innerHTML = `<div class="eq-band-title">BAND 1 // HPF</div>`;
    this.eqBand1Btn = this.createToggleButton(
      'btn-eq-band1',
      'HPF ON',
      'Toggle 12 dB/oct Sub-Rumble High-Pass Filter',
      () => {
        const cur = this.store.getState().eqBand1On;
        this.store.setParam('eqBand1On', !cur);
      },
      true
    );
    const b1Spec = document.createElement('div');
    b1Spec.className = 'silkscreen-note';
    b1Spec.textContent = '12 dB/OCT BUTTERWORTH';
    b1.append(this.eqBand1Btn.btn, this.createKnob('eqBand1Freq', 'standard', 'FREQ'), b1Spec);

    // Band 2: Low Shelf
    const b2 = document.createElement('div');
    b2.className = 'eq-band-col';
    b2.innerHTML = `<div class="eq-band-title">BAND 2 // LOW SHELF</div>`;
    const b2Spec = document.createElement('div');
    b2Spec.className = 'silkscreen-note';
    b2Spec.textContent = 'SUB & 808 WEIGHT';
    b2.append(
      this.createKnob('eqBand2Gain', 'standard', 'GAIN'),
      this.createKnob('eqBand2Freq', 'trim', 'FREQ'),
      b2Spec
    );

    // Band 3: Mud Bell + Dynamic Range
    const b3 = document.createElement('div');
    b3.className = 'eq-band-col';
    b3.innerHTML = `<div class="eq-band-title">BAND 3 // MUD BELL</div>`;
    const b3Sub = document.createElement('div');
    b3Sub.className = 'eq-band-subgrid';

    const dynVfd = document.createElement('div');
    dynVfd.className = 'vfd-screen eq-dyn-meter-box';
    const dynLbl = document.createElement('span');
    dynLbl.className = 'eq-dyn-meter-label';
    dynLbl.textContent = 'MUD DYN';
    this.eqDynMeterVal = document.createElement('span');
    this.eqDynMeterVal.className = 'eq-dyn-meter-val';
    this.eqDynMeterVal.textContent = '0.0 dB';
    dynVfd.append(dynLbl, this.eqDynMeterVal);

    b3Sub.append(
      this.createKnob('eqBand3Freq', 'trim', 'FREQ'),
      this.createKnob('eqBand3Q', 'trim', 'Q'),
      this.createKnob('eqBand3DynRange', 'trim', 'DYN RANGE'),
      dynVfd
    );
    b3.append(this.createKnob('eqBand3Gain', 'standard', 'GAIN'), b3Sub);

    // Band 4: Presence Bell
    const b4 = document.createElement('div');
    b4.className = 'eq-band-col';
    b4.innerHTML = `<div class="eq-band-title">BAND 4 // PRESENCE</div>`;
    const b4Sub = document.createElement('div');
    b4Sub.className = 'eq-band-subgrid';
    b4Sub.append(
      this.createKnob('eqBand4Freq', 'trim', 'FREQ'),
      this.createKnob('eqBand4Q', 'trim', 'Q')
    );
    const b4Spec = document.createElement('div');
    b4Spec.className = 'silkscreen-note';
    b4Spec.textContent = 'VOCAL & SNARE SNAP';
    b4.append(this.createKnob('eqBand4Gain', 'standard', 'GAIN'), b4Sub, b4Spec);

    // Band 5: Crispy Air Shelf (Hero Focus)
    const b5 = document.createElement('div');
    b5.className = 'eq-band-col eq-band-col--hero';
    b5.innerHTML = `<div class="eq-band-title">BAND 5 // CRISPY AIR</div>`;
    const b5Spec = document.createElement('div');
    b5Spec.className = 'silkscreen-note';
    b5Spec.textContent = 'SILKY S=0.65 AIR SHELF';
    b5.append(
      this.createKnob('eqBand5Gain', 'hero', 'AIR GAIN'),
      this.createKnob('eqBand5Freq', 'standard', 'AIR FREQ'),
      b5Spec
    );

    cols.append(b1, b2, b3, b4, b5);
    panel.append(header, vizFrame, cols);
    this.panels.set('eq', panel);
    return panel;
  }

  // =========================================================================
  // MODULE 2: COMP
  // =========================================================================
  private buildCompPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'module-panel';
    panel.dataset.panel = 'comp';

    const header = this.createPanelHeader(
      'comp',
      'MODULE 02 // MASTER BUS GLUE COMPRESSOR',
      'VCA HYBRID DETECTOR • 6 dB SOFT KNEE • ZERO LATENCY'
    );

    const grid = document.createElement('div');
    grid.className = 'comp-grid';

    // Left Hero Threshold
    const leftSub = this.createSubpanel('DETECTOR THRESHOLD', 'HERO STAGE');
    const leftBody = document.createElement('div');
    leftBody.className = 'comp-hero-body';

    const threshVfd = document.createElement('div');
    threshVfd.className = 'vfd-screen vfd-readout-box';
    const threshLbl = document.createElement('span');
    threshLbl.className = 'vfd-readout-label';
    threshLbl.textContent = 'THRESHOLD LEVEL';
    this.compVfdThresh = document.createElement('div');
    this.compVfdThresh.className = 'vfd-readout-big';
    this.compVfdSub = document.createElement('div');
    this.compVfdSub.className = 'vfd-readout-sub';
    threshVfd.append(threshLbl, this.compVfdThresh, this.compVfdSub);

    leftBody.append(this.createKnob('compThreshold', 'hero', 'THRESHOLD'), threshVfd);
    leftSub.panel.appendChild(leftBody);

    // Center Ballistics + SC HPF
    const centerSub = this.createSubpanel('BALLISTICS & GAIN STAGING', 'STEREO LINKED');
    const centerBody = document.createElement('div');
    centerBody.className = 'comp-ballistics-body';

    const knobsGrid = document.createElement('div');
    knobsGrid.className = 'comp-knobs-grid';
    knobsGrid.append(
      this.createKnob('compRatio', 'standard', 'RATIO'),
      this.createKnob('compAttack', 'standard', 'ATTACK'),
      this.createKnob('compRelease', 'standard', 'RELEASE'),
      this.createKnob('compMakeup', 'standard', 'MAKEUP')
    );

    const scBar = document.createElement('div');
    scBar.className = 'comp-sc-bar';
    this.compScHpfBtn = this.createToggleButton(
      'btn-comp-schpf',
      'SC HPF 80 Hz',
      'Toggle 80 Hz Sidechain High-Pass Filter to protect 808 sub-bass',
      () => {
        const cur = this.store.getState().compScHpf;
        this.store.setParam('compScHpf', !cur);
      }
    );
    const scNote = document.createElement('span');
    scNote.className = 'silkscreen-note';
    scNote.textContent = 'PROTECTS KICK & 808 SUB FROM UNWANTED PUMPING';
    scBar.append(this.compScHpfBtn.btn, scNote);

    centerBody.append(knobsGrid, scBar);
    centerSub.panel.appendChild(centerBody);

    // Right GR Meter
    const rightSub = this.createSubpanel('GAIN REDUCTION', 'VCA GR');
    const rightBody = document.createElement('div');
    rightBody.className = 'comp-meter-body';

    const grBox = document.createElement('div');
    grBox.className = 'vfd-screen vfd-readout-box';
    const grLbl = document.createElement('span');
    grLbl.className = 'vfd-readout-label';
    grLbl.textContent = 'BUS GR';
    this.compGrReadout = document.createElement('div');
    this.compGrReadout.className = 'vfd-readout-big';
    this.compGrReadout.textContent = '0.0 dB';
    grBox.append(grLbl, this.compGrReadout);

    rightBody.append(this.compGrMeter.element, grBox);
    rightSub.panel.appendChild(rightBody);

    grid.append(leftSub.panel, centerSub.panel, rightSub.panel);
    panel.append(header, grid);
    this.panels.set('comp', panel);
    return panel;
  }

  // =========================================================================
  // MODULE 3: CRUSH [PAR]
  // =========================================================================
  private buildCrushPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'module-panel';
    panel.dataset.panel = 'crush';

    const header = this.createPanelHeader(
      'crush',
      'MODULE 03 // MULTIBAND BITCRUSHER & RESAMPLER [PAR]',
      '65-TAP LINEAR-PHASE FIR XOVER (32-SAMPLE PDC) • ZOH RESAMPLER'
    );

    // Top Crossover Bar
    const xoverBar = document.createElement('div');
    xoverBar.className = 'chassis-subpanel crush-xover-bar';

    const bandWrap = document.createElement('div');
    bandWrap.className = 'crush-band-btns';
    const bandLabel = document.createElement('div');
    bandLabel.className = 'silkscreen-note';
    bandLabel.style.textAlign = 'left';
    bandLabel.textContent = 'BAND FOCUS (SOLO/SUM TO CRUSHER)';
    const bandRow = document.createElement('div');
    bandRow.className = 'btn-row';

    this.crushLowBtn = this.createToggleButton(
      'btn-crush-low',
      'LOW',
      'Route Low Band (< LO XOVER) through Bitcrusher',
      () => this.store.setParam('crushBandLow', !this.store.getState().crushBandLow)
    );
    this.crushMidBtn = this.createToggleButton(
      'btn-crush-mid',
      'MID',
      'Route Mid Band (LO..HI XOVER) through Bitcrusher',
      () => this.store.setParam('crushBandMid', !this.store.getState().crushBandMid)
    );
    this.crushHighBtn = this.createToggleButton(
      'btn-crush-high',
      'HIGH',
      'Route High Band (> HI XOVER) through Bitcrusher',
      () => this.store.setParam('crushBandHigh', !this.store.getState().crushBandHigh)
    );
    bandRow.append(this.crushLowBtn.btn, this.crushMidBtn.btn, this.crushHighBtn.btn);
    bandWrap.append(bandLabel, bandRow);

    const xoverKnobs = document.createElement('div');
    xoverKnobs.className = 'crush-xover-knobs';
    xoverKnobs.append(
      this.createKnob('crushLoXover', 'trim', 'LO XOVER'),
      this.createKnob('crushHiXover', 'trim', 'HI XOVER')
    );

    const specVfd = document.createElement('div');
    specVfd.className = 'vfd-screen crush-spectrum-vfd';
    const specTop = document.createElement('div');
    specTop.className = 'preset-vfd-top';
    specTop.innerHTML = '<span>PARALLEL CROSSOVER SPECTRUM</span><span>DRY SUB KEPT CLEAN</span>';

    const bars = document.createElement('div');
    bars.className = 'crush-spectrum-bars';

    this.crushSpecLow = document.createElement('div');
    this.crushSpecLow.className = 'crush-spec-seg';
    this.crushSpecLoLabel = document.createElement('span');
    this.crushSpecLow.append(document.createTextNode('LOW'), this.crushSpecLoLabel);

    this.crushSpecMid = document.createElement('div');
    this.crushSpecMid.className = 'crush-spec-seg';
    this.crushSpecMidLabel = document.createElement('span');
    this.crushSpecMid.append(document.createTextNode('MID'), this.crushSpecMidLabel);

    this.crushSpecHigh = document.createElement('div');
    this.crushSpecHigh.className = 'crush-spec-seg';
    this.crushSpecHiLabel = document.createElement('span');
    this.crushSpecHigh.append(document.createTextNode('HIGH'), this.crushSpecHiLabel);

    bars.append(this.crushSpecLow, this.crushSpecMid, this.crushSpecHigh);
    specVfd.append(specTop, bars);

    xoverBar.append(bandWrap, xoverKnobs, specVfd);

    // Bottom 3 Sub-Sections
    const mainGrid = document.createElement('div');
    mainGrid.className = 'crush-main-grid';

    // Left: Quantizer
    const quantSub = this.createSubpanel('QUANTIZER', 'MPC/SP1200 GRIT');
    const quantBody = document.createElement('div');
    quantBody.className = 'crush-section-body';

    const bitsVfd = document.createElement('div');
    bitsVfd.className = 'vfd-screen vfd-readout-box';
    const bitsLbl = document.createElement('span');
    bitsLbl.className = 'vfd-readout-label';
    bitsLbl.textContent = 'WORD LENGTH';
    this.crushBitsVfd = document.createElement('div');
    this.crushBitsVfd.className = 'vfd-digit-huge';
    this.crushBitsVfd.textContent = '12 BIT';
    bitsVfd.append(bitsLbl, this.crushBitsVfd);

    this.crushDitherBtn = this.createToggleButton(
      'btn-crush-dither',
      'DITHER',
      'Toggle Triangular TPDF Dither prior to quantization',
      () => this.store.setParam('crushDither', !this.store.getState().crushDither)
    );

    quantBody.append(
      bitsVfd,
      this.createKnob('crushBits', 'standard', 'RESOLUTION'),
      this.crushDitherBtn.btn
    );
    quantSub.panel.appendChild(quantBody);

    // Center: Resampler (Hero)
    const resampSub = this.createSubpanel('RESAMPLER', 'ZERO-ORDER HOLD');
    const resampBody = document.createElement('div');
    resampBody.className = 'crush-section-body';

    const rateVfd = document.createElement('div');
    rateVfd.className = 'vfd-screen vfd-readout-box';
    const rateLbl = document.createElement('span');
    rateLbl.className = 'vfd-readout-label';
    rateLbl.textContent = 'VIRTUAL DAC CLOCK';
    this.crushRateVfd = document.createElement('div');
    this.crushRateVfd.className = 'vfd-readout-big';
    this.crushRateVfd.textContent = '18.5 kHz';
    rateVfd.append(rateLbl, this.crushRateVfd);

    resampBody.append(
      this.createKnob('crushSampleRate', 'hero', 'SAMPLE RATE'),
      rateVfd,
      this.createKnob('crushJitter', 'trim', 'JITTER')
    );
    resampSub.panel.appendChild(resampBody);

    // Right: Parallel Bus
    const busSub = this.createSubpanel('PARALLEL BUS', '0 dB FIXED SEND');
    const busBody = document.createElement('div');
    busBody.className = 'crush-section-body';
    const busNote = document.createElement('div');
    busNote.className = 'silkscreen-note';
    busNote.innerHTML = 'POST-COMP PARALLEL RETURN<br/>-60 dB = -INF SILENCE';
    busBody.append(
      this.createKnob('crushReturn', 'standard', 'CRUSH RETURN'),
      busNote
    );
    busSub.panel.appendChild(busBody);

    mainGrid.append(quantSub.panel, resampSub.panel, busSub.panel);
    panel.append(header, xoverBar, mainGrid);
    this.panels.set('crush', panel);
    return panel;
  }

  // =========================================================================
  // MODULE 4: SPACE [PAR]
  // =========================================================================
  private buildSpacePanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'module-panel';
    panel.dataset.panel = 'space';

    const header = this.createPanelHeader(
      'space',
      'MODULE 04 // ALGORITHMIC CATHEDRAL / TUNNEL SPACE [PAR]',
      '8-CHANNEL HADAMARD FDN • BUTTERWORTH RETURN FILTERS'
    );

    const grid = document.createElement('div');
    grid.className = 'space-grid';

    // Left: Algorithm Mode + 2D Decay Envelope Visualizer
    const modeSub = this.createSubpanel('ALGORITHM MODE', 'MACRO TOPOLOGY');
    const modeBtns = document.createElement('div');
    modeBtns.className = 'space-mode-btns';

    this.spaceCathedralBtn = this.createToggleButton(
      'btn-space-cathedral',
      'CATHEDRAL',
      'Long delay lines (92%), 88% late diffusion, ~45 ms smooth bloom, 4.2 kHz warm damping',
      () => this.store.setParam('spaceMode', 'cathedral')
    );
    this.spaceTunnelBtn = this.createToggleButton(
      'btn-space-tunnel',
      'TUNNEL',
      'Prominent early reflections (82%), short delay lines (28%), concrete corridor mid emphasis',
      () => this.store.setParam('spaceMode', 'tunnel')
    );
    modeBtns.append(this.spaceCathedralBtn.btn, this.spaceTunnelBtn.btn);

    const decayVfd = document.createElement('div');
    decayVfd.className = 'vfd-screen space-decay-vfd';
    decayVfd.appendChild(this.spaceDecayVisualizer.element);

    this.spaceSpecBox = document.createElement('div');
    this.spaceSpecBox.className = 'space-spec-box';

    modeSub.panel.append(modeBtns, decayVfd, this.spaceSpecBox);

    // Center: Space Engine (Hero Decay + Pre-Delay / Diffusion / Modulation)
    const engineSub = this.createSubpanel('SPACE ENGINE', 'MODULATED FDN TANK');
    const engineBody = document.createElement('div');
    engineBody.className = 'space-engine-body';

    const trio = document.createElement('div');
    trio.className = 'space-trio-row';
    trio.append(
      this.createKnob('spacePreDelay', 'standard', 'PRE-DELAY'),
      this.createKnob('spaceDiffusion', 'standard', 'DIFFUSION'),
      this.createKnob('spaceModulation', 'standard', 'MODULATION')
    );

    engineBody.append(this.createKnob('spaceDecay', 'hero', 'DECAY'), trio);
    engineSub.panel.appendChild(engineBody);

    // Right: Return Filter & Space Return
    const rightStack = document.createElement('div');
    rightStack.className = 'space-right-stack';

    const filterSub = this.createSubpanel('RETURN FILTER', 'BUTTERWORTH 24/12');
    const filterPair = document.createElement('div');
    filterPair.className = 'space-filter-pair';
    filterPair.append(
      this.createKnob('spaceLoCut', 'standard', 'LO CUT'),
      this.createKnob('spaceHiCut', 'standard', 'HI CUT')
    );
    const filterNote = document.createElement('div');
    filterNote.className = 'silkscreen-note';
    filterNote.textContent = 'LO CUT 24 dB/OCT KEEPS 808 SUB CLEAN';
    filterSub.panel.append(filterPair, filterNote);
    filterSub.panel.style.flex = '1.2';

    const returnSub = this.createSubpanel('PARALLEL BUS', '0 dB FIXED SEND');
    const returnBody = document.createElement('div');
    returnBody.className = 'crush-section-body';
    const returnNote = document.createElement('div');
    returnNote.className = 'silkscreen-note';
    returnNote.textContent = 'POST-COMP PARALLEL RETURN';
    returnBody.append(this.createKnob('spaceReturn', 'standard', 'SPACE RETURN'), returnNote);
    returnSub.panel.appendChild(returnBody);
    returnSub.panel.style.flex = '1';

    rightStack.append(filterSub.panel, returnSub.panel);
    grid.append(modeSub.panel, engineSub.panel, rightStack);
    panel.append(header, grid);
    this.panels.set('space', panel);
    return panel;
  }

  // =========================================================================
  // MODULE 5: LIMIT
  // =========================================================================
  private buildLimitPanel(): HTMLElement {
    const panel = document.createElement('div');
    panel.className = 'module-panel';
    panel.dataset.panel = 'limit';

    const header = this.createPanelHeader(
      'limit',
      'MODULE 05 // TRUE-PEAK BRICKWALL MASTERING LIMITER',
      '4X POLYPHASE OVERSAMPLED ISP • 64-SAMPLE LOOKAHEAD PDC'
    );

    const grid = document.createElement('div');
    grid.className = 'limit-grid';

    // Left: Drive + Oversampling
    const leftSub = this.createSubpanel('INPUT DRIVE & OVERSAMPLING', '64-SMP FIXED PDC');
    const leftBody = document.createElement('div');
    leftBody.className = 'limit-col-body';

    const osWrap = document.createElement('div');
    osWrap.className = 'crush-band-btns';
    osWrap.style.alignItems = 'center';
    const osLbl = document.createElement('div');
    osLbl.className = 'silkscreen-note';
    osLbl.textContent = 'OVERSAMPLING FACTOR';
    const osRow = document.createElement('div');
    osRow.className = 'btn-row';

    for (const factor of [1, 2, 4] as OversamplingFactor[]) {
      const btnRef = this.createToggleButton(
        `btn-limit-os-${factor}`,
        `${factor}X`,
        `Set Limiter oversampling to ${factor}X (constant 64-sample PDC across all modes)`,
        () => this.store.setParam('limitOversampling', factor)
      );
      this.limitOsBtns.set(factor, btnRef);
      osRow.appendChild(btnRef.btn);
    }
    osWrap.append(osLbl, osRow);

    leftBody.append(this.createKnob('limitDrive', 'standard', 'INPUT DRIVE'), osWrap);
    leftSub.panel.appendChild(leftBody);

    // Center: Hero Ceiling + True Peak
    const centerSub = this.createSubpanel('BRICKWALL CEILING', 'HERO STAGE');
    const centerBody = document.createElement('div');
    centerBody.className = 'limit-col-body';

    const ceilVfd = document.createElement('div');
    ceilVfd.className = 'vfd-screen vfd-readout-box';
    const ceilLbl = document.createElement('span');
    ceilLbl.className = 'vfd-readout-label';
    ceilLbl.textContent = 'OUTPUT CEILING';
    this.limitCeilingVfd = document.createElement('div');
    this.limitCeilingVfd.className = 'vfd-readout-big';
    this.limitCeilingVfd.textContent = '-0.3 dBTP';
    ceilVfd.append(ceilLbl, this.limitCeilingVfd);

    this.limitTruePeakBtn = this.createToggleButton(
      'btn-limit-truepeak',
      'TRUE PEAK',
      'Enable 4X Inter-Sample True-Peak Brickwall Protection',
      () => this.store.setParam('limitTruePeak', !this.store.getState().limitTruePeak)
    );

    centerBody.append(
      this.createKnob('limitCeiling', 'hero', 'CEILING'),
      ceilVfd,
      this.limitTruePeakBtn.btn
    );
    centerSub.panel.appendChild(centerBody);

    // Right: Limiter GR Meter
    const rightSub = this.createSubpanel('LIMITER GR', 'FAST PEAK HOLD');
    const rightBody = document.createElement('div');
    rightBody.className = 'comp-meter-body';

    const grVfd = document.createElement('div');
    grVfd.className = 'vfd-screen vfd-readout-box';
    const grLbl = document.createElement('span');
    grLbl.className = 'vfd-readout-label';
    grLbl.textContent = 'ATTENUATION';
    this.limitGrReadout = document.createElement('div');
    this.limitGrReadout.className = 'vfd-readout-big';
    this.limitGrReadout.textContent = '0.0 dB';
    this.limitGrPeakSub = document.createElement('div');
    this.limitGrPeakSub.className = 'vfd-readout-sub';
    this.limitGrPeakSub.textContent = 'PEAK HOLD: 0.0 dB';
    grVfd.append(grLbl, this.limitGrReadout, this.limitGrPeakSub);

    rightBody.append(this.limitGrMeter.element, grVfd);
    rightSub.panel.appendChild(rightBody);

    grid.append(leftSub.panel, centerSub.panel, rightSub.panel);
    panel.append(header, grid);
    this.panels.set('limit', panel);
    return panel;
  }

  private setToggleState(ref: ToggleBtnRef, active: boolean, activeText?: string, offText?: string): void {
    ref.btn.setAttribute('aria-pressed', String(active));
    ref.btn.classList.toggle('is-depressed', active);
    ref.led.classList.toggle('is-lit', active);
    if (ref.textEl && activeText && offText) {
      ref.textEl.textContent = active ? activeText : offText;
    }
  }

  public updateFromStore(snapshot: StoreSnapshot): void {
    const { state, focusedModule } = snapshot;

    // Switch visible module panel
    for (const [id, panel] of this.panels) {
      panel.classList.toggle('is-active', id === focusedModule);
    }

    // Update all rotary knobs
    for (const [paramId, knob] of this.knobs) {
      knob.update(state[paramId]);
    }

    // Bypass header pills
    this.updateBypassPill('eq', state.eqBypass, false);
    this.updateBypassPill('comp', state.compBypass, false);
    this.updateBypassPill('crush', state.crushBypass, true);
    this.updateBypassPill('space', state.spaceBypass, true);
    this.updateBypassPill('limit', state.limitBypass, false);

    // Module 1: EQ
    this.setToggleState(this.eqBand1Btn, state.eqBand1On, 'HPF ON', 'HPF OFF');
    this.eqVisualizer.update(state, this.lastMudDynDb, this.lastSampleRate);

    // Module 2: COMP
    this.compVfdThresh.textContent = PARAM_SPECS.compThreshold.format(state.compThreshold);
    this.compVfdSub.textContent = `RATIO ${PARAM_SPECS.compRatio.format(state.compRatio)} • 6 dB SOFT KNEE`;
    this.setToggleState(this.compScHpfBtn, state.compScHpf);

    // Module 3: CRUSH
    this.setToggleState(this.crushLowBtn, state.crushBandLow);
    this.setToggleState(this.crushMidBtn, state.crushBandMid);
    this.setToggleState(this.crushHighBtn, state.crushBandHigh);
    this.setToggleState(this.crushDitherBtn, state.crushDither);

    this.crushSpecLow.classList.toggle('is-crushed', state.crushBandLow && !state.crushBypass);
    this.crushSpecMid.classList.toggle('is-crushed', state.crushBandMid && !state.crushBypass);
    this.crushSpecHigh.classList.toggle('is-crushed', state.crushBandHigh && !state.crushBypass);

    const loStr = `${Math.round(state.crushLoXover)}Hz`;
    const hiStr = PARAM_SPECS.crushHiXover.format(state.crushHiXover);
    this.crushSpecLoLabel.textContent = `20Hz–${loStr}`;
    this.crushSpecMidLabel.textContent = `${loStr}–${hiStr}`;
    this.crushSpecHiLabel.textContent = `${hiStr}–20k`;

    this.crushBitsVfd.textContent = `${Math.round(state.crushBits)} BIT`;
    this.crushRateVfd.textContent = PARAM_SPECS.crushSampleRate.format(state.crushSampleRate);

    // Module 4: SPACE
    const isCathedral = state.spaceMode === 'cathedral';
    this.setToggleState(this.spaceCathedralBtn, isCathedral);
    this.setToggleState(this.spaceTunnelBtn, !isCathedral);
    this.spaceSpecBox.innerHTML = isCathedral
      ? 'MODE: CATHEDRAL • LATE DIFFUSION 88%<br/>DELAY SCALE 92% • BLOOM ~45ms • DAMP 4.2kHz'
      : 'MODE: TUNNEL • EARLY REFLECTIONS 82%<br/>DELAY SCALE 28% • CORRIDOR RESONANCE 0.4–1.8kHz';
    this.spaceDecayVisualizer.update(state);

    // Module 5: LIMIT
    for (const [factor, ref] of this.limitOsBtns) {
      this.setToggleState(ref, state.limitOversampling === factor);
    }
    this.limitCeilingVfd.textContent = PARAM_SPECS.limitCeiling.format(state.limitCeiling);
    this.setToggleState(this.limitTruePeakBtn, state.limitTruePeak);

    // Ensure freshly revealed canvases redraw cleanly
    if (focusedModule !== this.lastFocusedModule) {
      this.lastFocusedModule = focusedModule;
      if (focusedModule === 'eq') {
        requestAnimationFrame(() => this.eqVisualizer.draw());
      } else if (focusedModule === 'space') {
        requestAnimationFrame(() => this.spaceDecayVisualizer.draw());
      }
    }
  }

  private updateBypassPill(id: ModuleId, bypassed: boolean, isParallel: boolean): void {
    const pill = this.bypassPills.get(id);
    if (!pill) return;
    pill.classList.toggle('is-bypassed', bypassed);
    pill.textContent = bypassed ? (isParallel ? 'MUTED' : 'BYPASSED') : 'ACTIVE';
  }

  public updateMeters(meters: MeterSnapshot, sampleRate: number): void {
    this.lastSampleRate = sampleRate > 0 ? sampleRate : 48000;
    this.lastMudDynDb = meters.eqMudDynDb;

    if (this.lastFocusedModule === 'eq') {
      const dynVal = Math.abs(meters.eqMudDynDb) < 0.05 ? 0 : meters.eqMudDynDb;
      this.eqDynMeterVal.textContent = `${dynVal > 0 ? '+' : ''}${dynVal.toFixed(1)} dB`;
      this.eqVisualizer.update(this.store.getState(), meters.eqMudDynDb, this.lastSampleRate);
    }

    this.compGrMeter.update(meters.compGrDb);
    const compGr = Math.abs(meters.compGrDb) < 0.05 ? 0 : meters.compGrDb;
    this.compGrReadout.textContent = `${compGr.toFixed(1)} dB`;

    this.limitGrMeter.update(meters.limiterGrDb, meters.limiterGrPeakHoldDb);
    const limGr = Math.abs(meters.limiterGrDb) < 0.05 ? 0 : meters.limiterGrDb;
    const limHold = Math.abs(meters.limiterGrPeakHoldDb) < 0.05 ? 0 : meters.limiterGrPeakHoldDb;
    this.limitGrReadout.textContent = `${limGr.toFixed(1)} dB`;
    this.limitGrPeakSub.textContent = `PEAK HOLD: ${limHold.toFixed(1)} dB`;
  }

  public dispose(): void {
    this.eqVisualizer.dispose();
    this.spaceDecayVisualizer.dispose();
  }
}
