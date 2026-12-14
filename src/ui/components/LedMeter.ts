export type LedMeterMode = 'level' | 'gr';

export interface LedMeterOptions {
  label: string;
  mode?: LedMeterMode;
  tall?: boolean;
  showScale?: boolean;
  id?: string;
}

const SEGMENT_COUNT = 16;

// Mastering-calibrated 16-segment thresholds from bottom (index 0) to top (index 15)
const LEVEL_THRESHOLDS_DB = [
  -48, -42, -36, -32, -28, -24, -21, -18,
  -15, -12, -9, -6, -4.5, -3, -1.5, -0.3
];

// Gain Reduction thresholds (negative dB) from top (index 0) to bottom (index 15)
const GR_THRESHOLDS_DB = [
  -0.25, -0.5, -1.0, -1.5, -2.0, -2.5, -3.0, -4.0,
  -5.0, -6.0, -7.0, -8.0, -9.0, -10.0, -11.0, -12.0
];

export class LedMeter {
  public readonly element: HTMLDivElement;
  private readonly mode: LedMeterMode;
  private readonly segments: HTMLDivElement[] = [];

  private prevLitMask = -1;
  private prevPeakIdx = -1;

  constructor(options: LedMeterOptions) {
    this.mode = options.mode ?? 'level';

    this.element = document.createElement('div');
    this.element.className = `led-meter${options.tall ? ' led-meter--tall' : ''}`;
    if (options.id) {
      this.element.id = options.id;
    }

    const body = document.createElement('div');
    body.className = 'led-meter-body';

    if (options.showScale) {
      const scale = document.createElement('div');
      scale.className = 'led-meter-scale';
      const labels =
        this.mode === 'gr'
          ? ['0', '-2', '-4', '-6', '-9', '-12']
          : ['0', '-3', '-6', '-12', '-24', '-48'];
      for (const text of labels) {
        const span = document.createElement('span');
        span.textContent = text;
        scale.appendChild(span);
      }
      body.appendChild(scale);
    }

    const col = document.createElement('div');
    col.className = 'led-meter-segments';
    col.setAttribute('role', 'meter');
    col.setAttribute('aria-label', `${options.label} meter`);
    col.setAttribute('aria-valuemin', this.mode === 'gr' ? '-12' : '-48');
    col.setAttribute('aria-valuemax', '0');
    col.setAttribute('aria-valuenow', this.mode === 'gr' ? '0' : '-48');

    // DOM order is top-to-bottom (row 0 = top, row 15 = bottom)
    for (let row = 0; row < SEGMENT_COUNT; row++) {
      const seg = document.createElement('div');
      seg.className = 'led-segment';

      if (this.mode === 'level') {
        const fromBottom = SEGMENT_COUNT - 1 - row;
        if (fromBottom >= 14) {
          seg.classList.add('led-red');
        } else if (fromBottom >= 10) {
          seg.classList.add('led-yellow');
        } else {
          seg.classList.add('led-green');
        }
      } else {
        // GR mode: top 8 yellow/amber, lower 8 red
        if (row >= 8) {
          seg.classList.add('led-red');
        } else {
          seg.classList.add('led-yellow');
        }
      }

      this.segments.push(seg);
      col.appendChild(seg);
    }

    body.appendChild(col);

    const labelEl = document.createElement('div');
    labelEl.className = 'led-meter-label';
    labelEl.textContent = options.label;

    this.element.append(body, labelEl);
  }

  public update(valueDb: number, peakHoldDb?: number): void {
    let litMask = 0;
    let peakRow = -1;

    if (this.mode === 'level') {
      for (let fromBottom = 0; fromBottom < SEGMENT_COUNT; fromBottom++) {
        if (valueDb >= LEVEL_THRESHOLDS_DB[fromBottom]) {
          const row = SEGMENT_COUNT - 1 - fromBottom;
          litMask |= 1 << row;
        }
      }
      if (peakHoldDb !== undefined && peakHoldDb >= LEVEL_THRESHOLDS_DB[0]) {
        let highestBottom = -1;
        for (let fromBottom = 0; fromBottom < SEGMENT_COUNT; fromBottom++) {
          if (peakHoldDb >= LEVEL_THRESHOLDS_DB[fromBottom]) {
            highestBottom = fromBottom;
          }
        }
        if (highestBottom >= 0) {
          peakRow = SEGMENT_COUNT - 1 - highestBottom;
        }
      }
    } else {
      // GR mode: valueDb is negative (e.g. -2.4 dB). Illuminate top-down.
      const grVal = Math.min(0, valueDb);
      const holdVal = peakHoldDb !== undefined ? Math.min(0, peakHoldDb) : grVal;
      for (let row = 0; row < SEGMENT_COUNT; row++) {
        if (grVal <= GR_THRESHOLDS_DB[row]) {
          litMask |= 1 << row;
        }
        if (holdVal <= GR_THRESHOLDS_DB[row]) {
          peakRow = row;
        }
      }
    }

    if (litMask === this.prevLitMask && peakRow === this.prevPeakIdx) {
      return;
    }

    for (let row = 0; row < SEGMENT_COUNT; row++) {
      const seg = this.segments[row];
      const isLit = (litMask & (1 << row)) !== 0;
      const isPeak = row === peakRow;
      seg.classList.toggle('is-lit', isLit || isPeak);
      seg.classList.toggle('is-peak-hold', isPeak);
    }

    this.prevLitMask = litMask;
    this.prevPeakIdx = peakRow;
  }
}
