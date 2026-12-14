import { IMasterSpaceEngine, MeterSnapshot } from '../../core/audioEngineTypes';
import { StateStore, StoreSnapshot } from '../../core/stateStore';
import { LedMeter } from '../components/LedMeter';
import { RotaryKnob } from '../components/RotaryKnob';

function formatLufs(val: number): string {
  if (!Number.isFinite(val) || val <= -69.5) return '-INF LUFS';
  return `${val.toFixed(1)} LUFS`;
}

function formatTruePeak(val: number): string {
  if (!Number.isFinite(val) || val <= -80) return '-INF dBTP';
  return `${val.toFixed(1)} dBTP`;
}

export class OutputPanel {
  public readonly element: HTMLElement;
  private readonly store: StateStore;
  private readonly engine: IMasterSpaceEngine;

  private readonly outputTrimKnob: RotaryKnob;
  private readonly meterL: LedMeter;
  private readonly meterR: LedMeter;
  private readonly meterGr: LedMeter;

  private readonly vfdShortLufs: HTMLSpanElement;
  private readonly vfdIntLufs: HTMLSpanElement;
  private readonly vfdTruePeak: HTMLSpanElement;

  private readonly btnResetMeters: HTMLButtonElement;
  private readonly btnMono: HTMLButtonElement;
  private readonly monoLed: HTMLSpanElement;

  constructor(store: StateStore, engine: IMasterSpaceEngine) {
    this.store = store;
    this.engine = engine;

    this.element = document.createElement('aside');
    this.element.className = 'output-panel';
    this.element.setAttribute('aria-label', 'Master Output & Metering');

    const header = document.createElement('div');
    header.className = 'output-header';
    header.innerHTML = `
      <span class="output-title">OUTPUT</span>
      <span class="subpanel-badge">BS.1770-4</span>
    `;

    const trimWrap = document.createElement('div');
    trimWrap.className = 'output-trim-wrap';
    this.outputTrimKnob = new RotaryKnob({
      paramId: 'outputTrim',
      store: this.store,
      tier: 'standard',
      label: 'OUTPUT TRIM'
    });
    trimWrap.appendChild(this.outputTrimKnob.element);

    const metersBay = document.createElement('div');
    metersBay.className = 'output-meters-bay';
    this.meterL = new LedMeter({ label: 'L', mode: 'level', showScale: true, id: 'meter-out-l' });
    this.meterR = new LedMeter({ label: 'R', mode: 'level', id: 'meter-out-r' });
    this.meterGr = new LedMeter({ label: 'GR', mode: 'gr', showScale: true, id: 'meter-out-gr' });
    metersBay.append(this.meterL.element, this.meterR.element, this.meterGr.element);

    const vfdBox = document.createElement('div');
    vfdBox.className = 'vfd-screen output-vfd-readouts';

    const rowShort = this.createVfdRow('SHORT', '-INF LUFS');
    this.vfdShortLufs = rowShort.valEl;
    const rowInt = this.createVfdRow('INT', '-INF LUFS');
    this.vfdIntLufs = rowInt.valEl;
    const rowPeak = this.createVfdRow('PEAK', '-INF dBTP');
    this.vfdTruePeak = rowPeak.valEl;

    vfdBox.append(rowShort.row, rowInt.row, rowPeak.row);

    const controlsRow = document.createElement('div');
    controlsRow.className = 'output-controls-row';

    this.btnResetMeters = document.createElement('button');
    this.btnResetMeters.id = 'btn-reset-meters';
    this.btnResetMeters.type = 'button';
    this.btnResetMeters.className = 'rack-btn rack-btn--dark';
    this.btnResetMeters.textContent = 'RESET';
    this.btnResetMeters.title = 'Reset peak hold and integrated LUFS meters';

    this.btnMono = document.createElement('button');
    this.btnMono.id = 'btn-mono';
    this.btnMono.type = 'button';
    this.btnMono.className = 'rack-btn rack-btn--dark';
    this.btnMono.setAttribute('aria-pressed', 'false');
    this.btnMono.title = 'Sum output stereo to Mono 0.5*(L+R) phase compatibility check';
    this.monoLed = document.createElement('span');
    this.monoLed.className = 'hw-led';
    const monoLbl = document.createElement('span');
    monoLbl.textContent = 'MONO';
    this.btnMono.append(this.monoLed, monoLbl);

    controlsRow.append(this.btnResetMeters, this.btnMono);

    this.element.append(header, trimWrap, metersBay, vfdBox, controlsRow);

    this.bindEvents();
  }

  private createVfdRow(keyText: string, initialVal: string): {
    row: HTMLDivElement;
    valEl: HTMLSpanElement;
  } {
    const row = document.createElement('div');
    row.className = 'output-vfd-row';
    const keyEl = document.createElement('span');
    keyEl.className = 'output-vfd-key';
    keyEl.textContent = keyText;
    const valEl = document.createElement('span');
    valEl.className = 'output-vfd-val';
    valEl.textContent = initialVal;
    row.append(keyEl, valEl);
    return { row, valEl };
  }

  private bindEvents(): void {
    this.btnResetMeters.addEventListener('click', () => {
      this.engine.resetMeters();
    });

    this.btnMono.addEventListener('click', () => {
      const cur = this.store.getState().monoCheck;
      this.store.setParam('monoCheck', !cur);
    });
  }

  public updateFromStore(snapshot: StoreSnapshot): void {
    const { state } = snapshot;
    this.outputTrimKnob.update(state.outputTrim);
    this.btnMono.setAttribute('aria-pressed', String(state.monoCheck));
    this.btnMono.classList.toggle('is-depressed', state.monoCheck);
    this.monoLed.classList.toggle('is-lit', state.monoCheck);
  }

  public updateMeters(meters: MeterSnapshot): void {
    this.meterL.update(meters.leftPeakDb, meters.leftPeakHoldDb);
    this.meterR.update(meters.rightPeakDb, meters.rightPeakHoldDb);
    this.meterGr.update(meters.totalGrDb, meters.limiterGrPeakHoldDb);

    this.vfdShortLufs.textContent = formatLufs(meters.lufsShortTerm);
    this.vfdIntLufs.textContent = formatLufs(meters.lufsIntegrated);
    this.vfdTruePeak.textContent = formatTruePeak(meters.truePeakDb);
    this.vfdTruePeak.classList.toggle('is-hot', meters.truePeakDb > 0.0);
  }
}
