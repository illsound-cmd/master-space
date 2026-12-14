import {
  NumericParamId,
  PARAM_SPECS,
  clampParam,
  denormalizeParam,
  normalizeParam
} from '../../core/parameterSchema';
import { StateStore } from '../../core/stateStore';

export type KnobTier = 'hero' | 'standard' | 'trim';

export interface RotaryKnobOptions {
  paramId: NumericParamId;
  store: StateStore;
  tier?: KnobTier;
  label?: string;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function polarToSvg(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad)
  };
}

function buildArcPath(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
  const diff = endDeg - startDeg;
  if (Math.abs(diff) < 0.75) return '';
  const p1 = polarToSvg(cx, cy, r, startDeg);
  const p2 = polarToSvg(cx, cy, r, endDeg);
  const largeArc = Math.abs(diff) > 180 ? 1 : 0;
  const sweep = diff >= 0 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweep} ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

export class RotaryKnob {
  public readonly element: HTMLDivElement;
  private readonly paramId: NumericParamId;
  private readonly store: StateStore;
  private readonly spec;
  private readonly rotorEl: HTMLDivElement;
  private readonly activeArcPath: SVGPathElement;
  private readonly valueBtn: HTMLButtonElement;
  private readonly valueWrap: HTMLDivElement;

  private readonly arcRadius: number;
  private readonly startAngleDeg: number;
  private currentValue: number;
  private isEditing = false;

  private activePointerId: number | null = null;
  private lastClientY = 0;
  private dragNorm = 0;
  private scaleCompFactor = 1;

  constructor(options: RotaryKnobOptions) {
    this.paramId = options.paramId;
    this.store = options.store;
    this.spec = PARAM_SPECS[this.paramId];
    const tier: KnobTier = options.tier ?? 'standard';
    const labelText = options.label ?? this.spec.shortLabel;

    this.currentValue = this.store.getState()[this.paramId];

    const radii =
      tier === 'hero'
        ? { arc: 42.2, tickIn: 44.2, tickOut: 48.2, majorOut: 49.0 }
        : tier === 'standard'
          ? { arc: 38.6, tickIn: 41.2, tickOut: 47.0, majorOut: 48.5 }
          : { arc: 37.8, tickIn: 40.6, tickOut: 47.2, majorOut: 48.8 };

    this.arcRadius = radii.arc;
    const isBipolar = this.spec.min < 0 && this.spec.max > 0;
    const startNorm = isBipolar ? normalizeParam(this.paramId, 0) : 0;
    this.startAngleDeg = -135 + startNorm * 270;

    this.element = document.createElement('div');
    this.element.className = `rotary-knob knob-tier-${tier}`;
    this.element.dataset.param = this.paramId;
    this.element.setAttribute('role', 'slider');
    this.element.tabIndex = 0;
    this.element.setAttribute(
      'aria-label',
      `${this.spec.label}${this.spec.unit ? ` (${this.spec.unit})` : ''}`
    );
    this.element.setAttribute('aria-valuemin', String(this.spec.min));
    this.element.setAttribute('aria-valuemax', String(this.spec.max));
    this.element.title = `${this.spec.label} (${this.spec.min}..${this.spec.max}${
      this.spec.unit ? ` ${this.spec.unit}` : ''
    }) — Drag: Adjust | Shift+Drag: Fine | Double-click: Reset | Click value: Type`;

    const labelEl = document.createElement('div');
    labelEl.className = 'knob-label';
    labelEl.textContent = labelText;

    const dialWrap = document.createElement('div');
    dialWrap.className = 'knob-dial-wrap';

    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.classList.add('knob-ring-svg');

    // Background arc track
    const trackArc = document.createElementNS(SVG_NS, 'path');
    trackArc.classList.add('knob-arc-track');
    trackArc.setAttribute('d', buildArcPath(50, 50, this.arcRadius, -135, 135));
    svg.appendChild(trackArc);

    // Active turquoise arc
    this.activeArcPath = document.createElementNS(SVG_NS, 'path');
    this.activeArcPath.classList.add('knob-arc-active');
    svg.appendChild(this.activeArcPath);

    // 15 precision tick marks across [-135°, +135°]
    const totalTicks = 15;
    for (let i = 0; i < totalTicks; i++) {
      const deg = -135 + (i / (totalTicks - 1)) * 270;
      const isMajor = i === 0 || i === 7 || i === 14;
      const pIn = polarToSvg(50, 50, radii.tickIn, deg);
      const pOut = polarToSvg(50, 50, isMajor ? radii.majorOut : radii.tickOut, deg);
      const line = document.createElementNS(SVG_NS, 'line');
      line.classList.add('knob-tick');
      if (isMajor) line.classList.add('is-major');
      line.setAttribute('x1', pIn.x.toFixed(2));
      line.setAttribute('y1', pIn.y.toFixed(2));
      line.setAttribute('x2', pOut.x.toFixed(2));
      line.setAttribute('y2', pOut.y.toFixed(2));
      svg.appendChild(line);
    }

    const cap = document.createElement('div');
    cap.className = 'knob-cap';

    this.rotorEl = document.createElement('div');
    this.rotorEl.className = 'knob-pointer-rotor';

    const pointerLine = document.createElement('div');
    pointerLine.className = 'knob-pointer-line';
    this.rotorEl.appendChild(pointerLine);
    cap.appendChild(this.rotorEl);

    dialWrap.append(svg, cap);

    this.valueWrap = document.createElement('div');
    this.valueWrap.className = 'knob-value-wrap';

    this.valueBtn = document.createElement('button');
    this.valueBtn.type = 'button';
    this.valueBtn.className = 'knob-value';
    this.valueBtn.tabIndex = -1;
    this.valueBtn.title = `Click to enter exact ${this.spec.label} value`;
    this.valueWrap.appendChild(this.valueBtn);

    this.element.append(labelEl, dialWrap, this.valueWrap);

    this.bindEvents();
    this.update(this.currentValue);
  }

  public update(value: number): void {
    this.currentValue = value;
    const norm = normalizeParam(this.paramId, value);
    const angleDeg = -135 + norm * 270;

    this.rotorEl.style.transform = `rotate(${angleDeg.toFixed(2)}deg)`;
    const arcD = buildArcPath(50, 50, this.arcRadius, this.startAngleDeg, angleDeg);
    this.activeArcPath.setAttribute('d', arcD);

    const formatted = this.spec.format(value);
    if (!this.isEditing) {
      this.valueBtn.textContent = formatted;
    }

    this.element.setAttribute('aria-valuenow', String(value));
    this.element.setAttribute('aria-valuetext', formatted);
  }

  private bindEvents(): void {
    // Prevent value-box interactions from initiating drag or double-click reset
    this.valueWrap.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
    });
    this.valueWrap.addEventListener('dblclick', (e) => {
      e.stopPropagation();
    });
    this.valueBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.openNumericEditor();
    });

    // Vertical drag anywhere on knob (outside value box)
    this.element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      if (this.isEditing) return;
      if ((e.target as HTMLElement | null)?.closest('.knob-value-wrap')) return;

      e.preventDefault();
      this.element.focus({ preventScroll: true });

      const rect = this.element.getBoundingClientRect();
      const offsetH = this.element.offsetHeight;
      this.scaleCompFactor = offsetH > 0 && rect.height > 0 ? rect.height / offsetH : 1;

      this.activePointerId = e.pointerId;
      this.lastClientY = e.clientY;
      this.dragNorm = normalizeParam(this.paramId, this.store.getState()[this.paramId]);

      this.store.beginGesture();
      try {
        this.element.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events in tests may not support pointer capture
      }
    });

    this.element.addEventListener('pointermove', (e) => {
      if (this.activePointerId !== e.pointerId) return;
      const dyRaw = e.clientY - this.lastClientY;
      if (dyRaw === 0) return;
      this.lastClientY = e.clientY;

      const dyUnscaled = dyRaw / this.scaleCompFactor;
      const pixelsPerFullSweep = e.shiftKey ? 2000 : 200;
      const deltaNorm = -dyUnscaled / pixelsPerFullSweep;

      this.dragNorm = Math.min(1, Math.max(0, this.dragNorm + deltaNorm));
      const nextValue = denormalizeParam(this.paramId, this.dragNorm);
      this.store.setParam(this.paramId, nextValue);
    });

    const endPointerDrag = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.activePointerId = null;
      try {
        if (this.element.hasPointerCapture(e.pointerId)) {
          this.element.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      this.store.endGesture();
    };

    this.element.addEventListener('pointerup', endPointerDrag);
    this.element.addEventListener('pointercancel', endPointerDrag);

    // Double-click resets to factory default
    this.element.addEventListener('dblclick', (e) => {
      if (this.isEditing) return;
      if ((e.target as HTMLElement | null)?.closest('.knob-value-wrap')) return;
      e.preventDefault();
      this.store.resetParam(this.paramId);
    });

    // Keyboard control while slider has focus
    this.element.addEventListener('keydown', (e) => {
      if (this.isEditing) return;

      const step = e.shiftKey ? this.spec.fineStep : this.spec.step;
      const current = this.store.getState()[this.paramId];

      switch (e.key) {
        case 'ArrowUp':
        case 'ArrowRight':
          e.preventDefault();
          this.store.setParam(this.paramId, clampParam(this.paramId, current + step));
          break;
        case 'ArrowDown':
        case 'ArrowLeft':
          e.preventDefault();
          this.store.setParam(this.paramId, clampParam(this.paramId, current - step));
          break;
        case 'PageUp':
          e.preventDefault();
          this.store.setParam(this.paramId, clampParam(this.paramId, current + this.spec.step * 10));
          break;
        case 'PageDown':
          e.preventDefault();
          this.store.setParam(this.paramId, clampParam(this.paramId, current - this.spec.step * 10));
          break;
        case 'Home':
          e.preventDefault();
          this.store.setParam(this.paramId, this.spec.min);
          break;
        case 'End':
          e.preventDefault();
          this.store.setParam(this.paramId, this.spec.max);
          break;
        case 'Enter':
          e.preventDefault();
          this.openNumericEditor();
          break;
      }
    });
  }

  private openNumericEditor(): void {
    if (this.isEditing) return;
    this.isEditing = true;

    const current = this.store.getState()[this.paramId];
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'knob-value-input';
    input.value = current.toFixed(this.spec.decimals);
    input.setAttribute('aria-label', `Enter ${this.spec.label}`);

    this.valueBtn.style.display = 'none';
    this.valueWrap.appendChild(input);

    let finished = false;
    const cleanup = (refocusKnob: boolean) => {
      if (finished) return;
      finished = true;
      this.isEditing = false;
      input.remove();
      this.valueBtn.style.display = '';
      this.valueBtn.textContent = this.spec.format(this.store.getState()[this.paramId]);
      if (refocusKnob) {
        this.element.focus({ preventScroll: true });
      }
    };

    const commit = (refocusKnob: boolean) => {
      if (finished) return;
      const parsed = this.spec.parse(input.value);
      if (parsed !== null) {
        this.store.setParam(this.paramId, clampParam(this.paramId, parsed));
      }
      cleanup(refocusKnob);
    };

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        cleanup(true);
      }
    });

    input.addEventListener('blur', () => {
      commit(false);
    });

    input.focus();
    input.select();
  }
}
