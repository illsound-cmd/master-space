export class WaveformScrubber {
  public readonly element: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly onSeek: (seconds: number) => void;

  private peaks: Float32Array = new Float32Array(0);
  private currentTime = 0;
  private duration = 0;
  private isScrubbing = false;
  private activePointerId: number | null = null;
  private width = 220;
  private height = 22;
  private dpr = 1;

  constructor(onSeek: (seconds: number) => void) {
    this.onSeek = onSeek;
    this.element = document.createElement('canvas');
    this.element.className = 'waveform-scrubber-canvas';
    this.element.title = 'Click or drag to scrub playback position';
    this.element.setAttribute('aria-label', 'Waveform Scrubber');
    this.ctx = this.element.getContext('2d');

    this.resize(220, 22);
    this.bindEvents();
  }

  public setPeaks(peaks: Float32Array, duration: number): void {
    this.peaks = peaks;
    this.duration = Math.max(0, duration);
    this.draw();
  }

  public setProgress(currentTime: number, duration: number): void {
    this.currentTime = Math.max(0, currentTime);
    this.duration = Math.max(0, duration);
    this.draw();
  }

  public resize(width: number, height: number): void {
    this.width = Math.max(40, width);
    this.height = Math.max(12, height);
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.element.width = Math.round(this.width * this.dpr);
    this.element.height = Math.round(this.height * this.dpr);
    this.draw();
  }

  private bindEvents(): void {
    const seekAtClientX = (clientX: number) => {
      if (this.duration <= 0) return;
      const rect = this.element.getBoundingClientRect();
      if (rect.width <= 0) return;
      const norm = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
      this.onSeek(norm * this.duration);
    };

    this.element.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.duration <= 0) return;
      e.preventDefault();
      this.isScrubbing = true;
      this.activePointerId = e.pointerId;
      try {
        this.element.setPointerCapture(e.pointerId);
      } catch {
        // Ignore
      }
      seekAtClientX(e.clientX);
    });

    this.element.addEventListener('pointermove', (e) => {
      if (!this.isScrubbing || this.activePointerId !== e.pointerId) return;
      seekAtClientX(e.clientX);
    });

    const stopScrub = (e: PointerEvent) => {
      if (this.activePointerId !== e.pointerId) return;
      this.isScrubbing = false;
      this.activePointerId = null;
      try {
        if (this.element.hasPointerCapture(e.pointerId)) {
          this.element.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
    };

    this.element.addEventListener('pointerup', stopScrub);
    this.element.addEventListener('pointercancel', stopScrub);
  }

  public draw(): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.width;
    const h = this.height;
    ctx.save();
    ctx.scale(this.dpr, this.dpr);

    ctx.fillStyle = '#0c141c';
    ctx.fillRect(0, 0, w, h);

    // Center baseline
    const midY = h * 0.5;
    ctx.strokeStyle = 'rgba(130, 229, 239, 0.14)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.stroke();

    const progress = this.duration > 0 ? Math.min(1, Math.max(0, this.currentTime / this.duration)) : 0;
    const playX = progress * w;

    if (this.peaks.length > 0) {
      const bins = this.peaks.length;
      const step = w / bins;
      const barW = Math.max(1, step * 0.72);
      const maxAmp = h * 0.44;

      for (let i = 0; i < bins; i++) {
        const x = i * step;
        const amp = Math.min(1, Math.max(0.04, this.peaks[i])) * maxAmp;
        ctx.fillStyle = x <= playX ? '#82E5EF' : '#29545E';
        ctx.fillRect(x, midY - amp, barW, amp * 2);
      }
    }

    // Playhead cursor
    ctx.fillStyle = '#E8FCFF';
    ctx.fillRect(Math.max(0, Math.min(w - 1.5, playX)), 0, 1.5, h);

    ctx.restore();
  }
}
