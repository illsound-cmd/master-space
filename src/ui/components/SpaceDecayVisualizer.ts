import { computeSpaceDecayEnvelope } from '../../audio/dspMath';
import { MasterSpaceState } from '../../core/parameterSchema';

export class SpaceDecayVisualizer {
  public readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private width = 336;
  private height = 198;
  private dpr = 1;
  private state: MasterSpaceState | null = null;
  private resizeObserver: ResizeObserver | null = null;

  constructor() {
    this.element = document.createElement('canvas');
    this.element.className = 'space-decay-canvas';
    this.element.setAttribute('aria-label', 'Reverb Decay Envelope Visualizer');
    this.ctx = this.element.getContext('2d');

    this.resize(336, 198);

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

  public update(state: MasterSpaceState): void {
    this.state = state;
    this.draw();
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(140, width);
    this.height = Math.max(90, height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.element.width = Math.round(this.width * this.dpr);
    this.element.height = Math.round(this.height * this.dpr);
    this.draw();
  }

  public dispose(): void {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  }

  public draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.width;
    const h = this.height;
    const padL = 30;
    const padR = 10;
    const padT = 18;
    const padB = 20;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    ctx.fillStyle = '#0d1620';
    ctx.fillRect(0, 0, w, h);

    // Horizontal dB Gridlines (0 to -60 dB)
    const dbLevels = [0, -20, -40, -60];
    ctx.font = '500 8.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (const db of dbLevels) {
      const norm = (db + 60) / 60;
      const y = Math.round(padT + (1 - norm) * plotH) + 0.5;
      ctx.strokeStyle = db === 0 ? '#243c4a' : '#152530';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();

      ctx.fillStyle = '#4f7d89';
      ctx.fillText(`${db}`, padL - 4, y);
    }

    if (!this.state) {
      ctx.restore();
      return;
    }

    const points = computeSpaceDecayEnvelope(this.state, 108);
    const totalSec = points[points.length - 1]?.timeSec || 1;
    const preDelaySec = Math.max(0, this.state.spacePreDelay) / 1000;
    const isMuted = this.state.spaceBypass || this.state.globalBypass;

    // Vertical time ticks
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i <= 4; i++) {
      const t = (i / 4) * totalSec;
      const x = Math.round(padL + (i / 4) * plotW) + 0.5;
      ctx.strokeStyle = '#152530';
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, padT + plotH);
      ctx.stroke();

      ctx.fillStyle = '#4f7d89';
      ctx.fillText(`${t.toFixed(1)}s`, x, padT + plotH + 5);
    }

    // Pre-delay boundary marker
    const preX = padL + Math.min(1, preDelaySec / totalSec) * plotW;
    if (preDelaySec > 0.001) {
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = '#D5BB43';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(preX, padT);
      ctx.lineTo(preX, padT + plotH);
      ctx.stroke();
      ctx.restore();
    }

    // Plot dB decay envelope
    const mapPoint = (pt: { timeSec: number; levelDb: number }) => {
      const x = padL + (pt.timeSec / totalSec) * plotW;
      const clampedDb = Math.max(-60, Math.min(0, pt.levelDb));
      const norm = (clampedDb + 60) / 60;
      const y = padT + (1 - norm) * plotH;
      return { x, y };
    };

    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, plotW, plotH);
    ctx.clip();

    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const { x, y } = mapPoint(points[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.lineTo(padL + plotW, padT + plotH);
    ctx.lineTo(padL, padT + plotH);
    ctx.closePath();
    ctx.fillStyle = isMuted ? 'rgba(130, 229, 239, 0.04)' : 'rgba(130, 229, 239, 0.14)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < points.length; i++) {
      const { x, y } = mapPoint(points[i]);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = isMuted ? 'rgba(130, 229, 239, 0.35)' : '#82E5EF';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();

    // Header badge
    const modeLabel = this.state.spaceMode === 'tunnel' ? 'TUNNEL' : 'CATHEDRAL';
    ctx.fillStyle = '#82E5EF';
    ctx.font = '600 9px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`${modeLabel} ENVELOPE`, padL + 2, 4);

    ctx.fillStyle = '#D5BB43';
    ctx.textAlign = 'right';
    ctx.fillText(
      `PRE ${Math.round(this.state.spacePreDelay)}ms • RT60 ${this.state.spaceDecay.toFixed(1)}s`,
      w - padR,
      4
    );

    ctx.restore();
  }
}
