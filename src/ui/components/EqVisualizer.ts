import { computeEqResponseCurve } from '../../audio/dspMath';
import {
  MasterSpaceState,
  NumericParamId,
  PARAM_SPECS,
  clampParam
} from '../../core/parameterSchema';
import { StateStore } from '../../core/stateStore';

interface EqNodeDef {
  index: number;
  label: string;
  freqParam: NumericParamId;
  gainParam: NumericParamId | null;
  isHero?: boolean;
}

const EQ_NODES: EqNodeDef[] = [
  { index: 1, label: '1', freqParam: 'eqBand1Freq', gainParam: null },
  { index: 2, label: '2', freqParam: 'eqBand2Freq', gainParam: 'eqBand2Gain' },
  { index: 3, label: '3', freqParam: 'eqBand3Freq', gainParam: 'eqBand3Gain' },
  { index: 4, label: '4', freqParam: 'eqBand4Freq', gainParam: 'eqBand4Gain' },
  { index: 5, label: '5', freqParam: 'eqBand5Freq', gainParam: 'eqBand5Gain', isHero: true }
];

const FREQ_GRID_LINES = [20, 30, 50, 100, 200, 300, 500, 1000, 2000, 3000, 5000, 10000, 20000];
const FREQ_GRID_LABELS: Record<number, string> = {
  20: '20',
  50: '50',
  100: '100',
  200: '200',
  500: '500',
  1000: '1k',
  2000: '2k',
  5000: '5k',
  10000: '10k',
  20000: '20k'
};
const DB_GRID_LINES = [12, 6, 0, -6, -12];

const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const MIN_DB = -14;
const MAX_DB = 14;
const NUM_CURVE_POINTS = 240;

export class EqVisualizer {
  public readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly store: StateStore;

  private readonly freqGrid: number[];
  private width = 1120;
  private height = 206;
  private dpr = 1;

  private readonly padLeft = 34;
  private readonly padRight = 14;
  private readonly padTop = 12;
  private readonly padBottom = 20;

  private state: MasterSpaceState;
  private mudDynDb = 0;
  private sampleRate = 48000;

  private hoveredNodeIdx: number | null = null;
  private draggingNodeIdx: number | null = null;
  private activePointerId: number | null = null;
  private lastX = 0;
  private lastY = 0;
  private dragFreqNorm = 0;
  private dragGainVal = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor(store: StateStore) {
    this.store = store;
    this.state = store.getState();

    this.element = document.createElement('canvas');
    this.element.className = 'eq-canvas';
    this.element.setAttribute('aria-label', '5-Band Parametric EQ Frequency Response');
    this.ctx = this.element.getContext('2d');

    this.freqGrid = new Array(NUM_CURVE_POINTS);
    const minL = Math.log(MIN_FREQ);
    const maxL = Math.log(MAX_FREQ);
    for (let i = 0; i < NUM_CURVE_POINTS; i++) {
      this.freqGrid[i] = Math.exp(minL + (i / (NUM_CURVE_POINTS - 1)) * (maxL - minL));
    }

    this.resize(1120, 206);
    this.bindEvents();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const w = entry.contentRect.width;
          const h = entry.contentRect.height;
          if (w > 40 && h > 40) {
            this.resize(w, h);
          }
        }
      });
      this.resizeObserver.observe(this.element);
    }
  }

  public update(state: MasterSpaceState, mudDynDb: number, sampleRate: number): void {
    this.state = state;
    this.mudDynDb = mudDynDb;
    this.sampleRate = sampleRate > 0 ? sampleRate : 48000;
    this.draw();
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(200, width);
    this.height = Math.max(100, height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.element.width = Math.round(this.width * this.dpr);
    this.element.height = Math.round(this.height * this.dpr);
    this.draw();
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  private freqToX(freq: number): number {
    const plotW = this.width - this.padLeft - this.padRight;
    const minL = Math.log(MIN_FREQ);
    const maxL = Math.log(MAX_FREQ);
    const t = (Math.log(Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq))) - minL) / (maxL - minL);
    return this.padLeft + t * plotW;
  }

  private dbToY(db: number): number {
    const plotH = this.height - this.padTop - this.padBottom;
    const clamped = Math.max(MIN_DB, Math.min(MAX_DB, db));
    const norm = (clamped - MIN_DB) / (MAX_DB - MIN_DB);
    return this.padTop + (1 - norm) * plotH;
  }

  private getNodeCoordinates(node: EqNodeDef): { x: number; y: number; freq: number; gain: number } {
    const freq = this.state[node.freqParam];
    const gain = node.gainParam ? this.state[node.gainParam] : 0;
    return {
      x: this.freqToX(freq),
      y: this.dbToY(gain),
      freq,
      gain
    };
  }

  private clientToCanvas(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: ((clientX - rect.left) / rect.width) * this.width,
      y: ((clientY - rect.top) / rect.height) * this.height
    };
  }

  private findNearestNode(cx: number, cy: number): number | null {
    let bestIdx: number | null = null;
    let bestDist = 18;
    for (let i = 0; i < EQ_NODES.length; i++) {
      const pos = this.getNodeCoordinates(EQ_NODES[i]);
      const d = Math.hypot(cx - pos.x, cy - pos.y);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    return bestIdx;
  }

  private bindEvents(): void {
    this.element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const pt = this.clientToCanvas(e.clientX, e.clientY);
      const hitIdx = this.findNearestNode(pt.x, pt.y);
      if (hitIdx === null) return;

      e.preventDefault();
      this.draggingNodeIdx = hitIdx;
      this.activePointerId = e.pointerId;
      this.lastX = pt.x;
      this.lastY = pt.y;

      const node = EQ_NODES[hitIdx];
      const fSpec = PARAM_SPECS[node.freqParam];
      const curFreq = this.state[node.freqParam];
      this.dragFreqNorm =
        (Math.log(curFreq) - Math.log(fSpec.min)) / (Math.log(fSpec.max) - Math.log(fSpec.min));
      this.dragGainVal = node.gainParam ? this.state[node.gainParam] : 0;

      this.store.beginGesture();
      try {
        this.element.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      this.draw();
    });

    this.element.addEventListener('pointermove', (e) => {
      const pt = this.clientToCanvas(e.clientX, e.clientY);
      if (this.draggingNodeIdx !== null && this.activePointerId === e.pointerId) {
        const node = EQ_NODES[this.draggingNodeIdx];
        const dx = pt.x - this.lastX;
        const dy = pt.y - this.lastY;
        this.lastX = pt.x;
        this.lastY = pt.y;

        const scale = e.shiftKey ? 0.15 : 1.0;
        const plotW = Math.max(100, this.width - this.padLeft - this.padRight);
        const plotH = Math.max(60, this.height - this.padTop - this.padBottom);

        const fSpec = PARAM_SPECS[node.freqParam];
        // Map horizontal pixels proportionally across the node's own frequency span
        const fullMinL = Math.log(MIN_FREQ);
        const fullMaxL = Math.log(MAX_FREQ);
        const bandMinL = Math.log(fSpec.min);
        const bandMaxL = Math.log(fSpec.max);
        const bandSpanRatio = (bandMaxL - bandMinL) / (fullMaxL - fullMinL);
        const dfNorm = ((dx * scale) / (plotW * Math.max(0.08, bandSpanRatio)));

        this.dragFreqNorm = Math.min(1, Math.max(0, this.dragFreqNorm + dfNorm));
        const nextFreq = clampParam(
          node.freqParam,
          Math.exp(bandMinL + this.dragFreqNorm * (bandMaxL - bandMinL))
        );

        const updates: Partial<MasterSpaceState> = {
          [node.freqParam]: nextFreq
        };

        if (node.gainParam) {
          const gSpec = PARAM_SPECS[node.gainParam];
          const dbPerPx = (MAX_DB - MIN_DB) / plotH;
          this.dragGainVal = Math.min(
            gSpec.max,
            Math.max(gSpec.min, this.dragGainVal - dy * dbPerPx * scale)
          );
          updates[node.gainParam] = clampParam(node.gainParam, this.dragGainVal);
        }

        this.store.setParams(updates);
        return;
      }

      const hoverIdx = this.findNearestNode(pt.x, pt.y);
      if (hoverIdx !== this.hoveredNodeIdx) {
        this.hoveredNodeIdx = hoverIdx;
        this.element.style.cursor = hoverIdx !== null ? 'grab' : 'crosshair';
        this.draw();
      }
    });

    const endDrag = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.draggingNodeIdx = null;
      this.activePointerId = null;
      this.element.style.cursor = this.hoveredNodeIdx !== null ? 'grab' : 'crosshair';
      try {
        if (this.element.hasPointerCapture(e.pointerId)) {
          this.element.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      this.store.endGesture();
      this.draw();
    };

    this.element.addEventListener('pointerup', endDrag);
    this.element.addEventListener('pointercancel', endDrag);
    this.element.addEventListener('pointerleave', () => {
      if (this.draggingNodeIdx === null && this.hoveredNodeIdx !== null) {
        this.hoveredNodeIdx = null;
        this.draw();
      }
    });

    this.element.addEventListener('dblclick', (e) => {
      const pt = this.clientToCanvas(e.clientX, e.clientY);
      const hitIdx = this.findNearestNode(pt.x, pt.y);
      if (hitIdx === null) return;
      const node = EQ_NODES[hitIdx];
      const updates: Partial<MasterSpaceState> = {
        [node.freqParam]: PARAM_SPECS[node.freqParam].defaultValue
      };
      if (node.gainParam) {
        updates[node.gainParam] = PARAM_SPECS[node.gainParam].defaultValue;
      }
      this.store.setParams(updates);
    });
  }

  public draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.width;
    const h = this.height;
    const plotBottom = h - this.padBottom;
    const plotRight = w - this.padRight;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    // VFD Background
    ctx.fillStyle = '#0d1620';
    ctx.fillRect(0, 0, w, h);

    // Vertical Frequency Grid
    ctx.font = '500 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    for (const f of FREQ_GRID_LINES) {
      const x = Math.round(this.freqToX(f)) + 0.5;
      ctx.strokeStyle = f === 100 || f === 1000 || f === 10000 ? '#1d3140' : '#14232e';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, this.padTop);
      ctx.lineTo(x, plotBottom);
      ctx.stroke();

      const lbl = FREQ_GRID_LABELS[f];
      if (lbl) {
        ctx.fillStyle = '#4c7985';
        ctx.fillText(lbl, x, plotBottom + 5);
      }
    }

    // Horizontal dB Grid
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const db of DB_GRID_LINES) {
      const y = Math.round(this.dbToY(db)) + 0.5;
      ctx.strokeStyle = db === 0 ? '#294858' : '#14232e';
      ctx.lineWidth = db === 0 ? 1.2 : 1;
      ctx.beginPath();
      ctx.moveTo(this.padLeft, y);
      ctx.lineTo(plotRight, y);
      ctx.stroke();

      ctx.fillStyle = db === 0 ? '#79bcc6' : '#4c7985';
      ctx.fillText(`${db > 0 ? '+' : ''}${db}`, this.padLeft - 5, y);
    }

    // Evaluate combined RBJ biquad curve from dspMath
    const points = computeEqResponseCurve(
      this.state,
      this.freqGrid,
      this.mudDynDb,
      this.sampleRate
    );
    const zeroY = this.dbToY(0);
    const isBypassed = this.state.eqBypass || this.state.globalBypass;

    // Static curve fill toward 0 dB
    ctx.save();
    ctx.beginPath();
    ctx.rect(this.padLeft, this.padTop, plotRight - this.padLeft, plotBottom - this.padTop);
    ctx.clip();

    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const x = this.freqToX(points[i].freq);
      const y = this.dbToY(points[i].staticDb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.lineTo(this.freqToX(points[points.length - 1].freq), zeroY);
    ctx.lineTo(this.freqToX(points[0].freq), zeroY);
    ctx.closePath();
    ctx.fillStyle = isBypassed ? 'rgba(130, 229, 239, 0.03)' : 'rgba(130, 229, 239, 0.09)';
    ctx.fill();

    // Dynamic Mud Band dashed amber curve
    if (Math.abs(this.mudDynDb) > 0.04 || Math.abs(this.state.eqBand3DynRange) > 0.05) {
      ctx.beginPath();
      for (let i = 0; i < points.length; i++) {
        const x = this.freqToX(points[i].freq);
        const y = this.dbToY(points[i].dynamicDb);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = isBypassed ? 'rgba(213, 187, 67, 0.3)' : '#D5BB43';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Main Static Turquoise Curve
    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const x = this.freqToX(points[i].freq);
      const y = this.dbToY(points[i].staticDb);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = isBypassed ? 'rgba(130, 229, 239, 0.35)' : '#82E5EF';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();

    // 5 Band Control Nodes
    for (let i = 0; i < EQ_NODES.length; i++) {
      const node = EQ_NODES[i];
      const pos = this.getNodeCoordinates(node);
      const isOff = i === 0 && !this.state.eqBand1On;
      const isActive = this.draggingNodeIdx === i || this.hoveredNodeIdx === i;
      const r = node.isHero ? 7.5 : 6;

      // Halo
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r + (isActive ? 5 : 3), 0, Math.PI * 2);
      ctx.fillStyle = isOff || isBypassed ? 'rgba(130, 229, 239, 0.08)' : 'rgba(130, 229, 239, 0.22)';
      ctx.fill();

      // Node core
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, r, 0, Math.PI * 2);
      ctx.fillStyle = isOff ? '#1b2c35' : node.isHero ? '#b4f3f9' : '#82E5EF';
      ctx.fill();
      ctx.lineWidth = isActive ? 2 : 1.2;
      ctx.strokeStyle = isActive ? '#ffffff' : '#0c141c';
      ctx.stroke();

      // Band number inside node
      ctx.fillStyle = isOff ? '#658b95' : '#09131a';
      ctx.font = '700 8.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(node.label, pos.x, pos.y + 0.5);
    }

    // Active drag/hover HUD pill
    const activeIdx = this.draggingNodeIdx ?? this.hoveredNodeIdx;
    if (activeIdx !== null) {
      const node = EQ_NODES[activeIdx];
      const freqStr = PARAM_SPECS[node.freqParam].format(this.state[node.freqParam]);
      const gainStr = node.gainParam
        ? PARAM_SPECS[node.gainParam].format(this.state[node.gainParam])
        : this.state.eqBand1On
          ? 'HPF ON'
          : 'HPF OFF';
      const hudText = `B${node.index}: ${freqStr}  ${gainStr}`;
      ctx.fillStyle = 'rgba(16, 25, 35, 0.92)';
      ctx.fillRect(plotRight - 172, this.padTop + 2, 168, 18);
      ctx.strokeStyle = '#2d4d5c';
      ctx.lineWidth = 1;
      ctx.strokeRect(plotRight - 172, this.padTop + 2, 168, 18);
      ctx.fillStyle = '#82E5EF';
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(hudText, plotRight - 88, this.padTop + 11.5);
    }

    ctx.restore();
  }
}
