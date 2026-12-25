/**
 * Whole-track overview with a draggable clip window and a playhead.
 * Drag the window to move it, drag its edges to resize, click outside it to seek.
 */

export interface ClipRange { start: number; length: number }

export class ClipSelector {
  private peaks = new Float32Array(0);
  private duration = 0;
  private range: ClipRange = { start: 0, length: 0 };
  private playhead = -1;
  private drag: { mode: 'move' | 'start' | 'end'; x0: number; r0: ClipRange } | null = null;
  private ctx: CanvasRenderingContext2D;

  constructor(
    private canvas: HTMLCanvasElement,
    private opts: { min: number; max: number; onChange: (r: ClipRange, final: boolean) => void; onSeek: (t: number) => void },
  ) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('pointerdown', (e) => this.down(e));
    canvas.addEventListener('pointermove', (e) => this.move(e));
    canvas.addEventListener('pointerup', (e) => this.up(e));
    canvas.addEventListener('pointercancel', (e) => this.up(e));
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  setTrack(rms: Float32Array, duration: number) {
    const n = 200;
    this.peaks = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor((i / n) * rms.length), b = Math.max(a + 1, Math.floor(((i + 1) / n) * rms.length));
      let p = 0;
      for (let j = a; j < b; j++) p = Math.max(p, rms[j]);
      this.peaks[i] = p;
    }
    this.duration = duration;
    this.draw();
  }

  setRange(r: ClipRange) { this.range = r; this.draw(); }
  setPlayhead(t: number) { this.playhead = t; this.draw(); }

  private x2t(x: number): number {
    const rect = this.canvas.getBoundingClientRect();
    return Math.max(0, Math.min(this.duration, ((x - rect.left) / rect.width) * this.duration));
  }

  private down(e: PointerEvent) {
    if (!this.duration) return;
    const t = this.x2t(e.clientX);
    const rect = this.canvas.getBoundingClientRect();
    const edge = (8 / rect.width) * this.duration;
    const { start, length } = this.range;
    let mode: 'move' | 'start' | 'end' | null = null;
    if (Math.abs(t - start) < edge) mode = 'start';
    else if (Math.abs(t - (start + length)) < edge) mode = 'end';
    else if (t > start && t < start + length) mode = 'move';
    if (!mode) { this.opts.onSeek(t); return; }
    this.drag = { mode, x0: t, r0: { ...this.range } };
    this.canvas.setPointerCapture(e.pointerId);
  }

  private move(e: PointerEvent) {
    const rect = this.canvas.getBoundingClientRect();
    const t = this.x2t(e.clientX);
    if (!this.drag) {
      const edge = (8 / rect.width) * this.duration;
      const { start, length } = this.range;
      const onEdge = Math.abs(t - start) < edge || Math.abs(t - start - length) < edge;
      this.canvas.style.cursor = onEdge ? 'ew-resize' : t > start && t < start + length ? 'grab' : 'pointer';
      return;
    }
    const { mode, x0, r0 } = this.drag;
    const d = t - x0;
    const { min, max } = this.opts;
    let { start, length } = r0;
    if (mode === 'move') start = Math.max(0, Math.min(this.duration - length, r0.start + d));
    if (mode === 'start') {
      const end = r0.start + r0.length;
      start = Math.max(0, Math.min(end - min, r0.start + d, ));
      start = Math.max(start, end - max);
      length = end - start;
    }
    if (mode === 'end') length = Math.max(min, Math.min(max, this.duration - start, r0.length + d));
    this.range = { start, length };
    this.draw();
    this.opts.onChange(this.range, false);
  }

  private up(e: PointerEvent) {
    if (!this.drag) return;
    this.drag = null;
    this.canvas.releasePointerCapture(e.pointerId);
    this.opts.onChange(this.range, true);
  }

  draw() {
    const dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth, h = this.canvas.clientHeight;
    if (!w || !h) return;
    if (this.canvas.width !== Math.round(w * dpr)) { this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr); }
    const { ctx } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const css = getComputedStyle(this.canvas);
    const accent = css.getPropertyValue('--color-accent').trim() || '#38bdf8';
    const muted = css.getPropertyValue('--color-text-muted').trim() || '#888';
    const n = this.peaks.length;
    if (!n || !this.duration) return;
    const sx = this.range.start / this.duration * w, sw = this.range.length / this.duration * w;
    ctx.fillStyle = css.getPropertyValue('--color-accent-bg').trim() || 'rgba(56,189,248,0.1)';
    ctx.beginPath();
    ctx.roundRect(sx, 0, sw, h, 6);
    ctx.fill();
    const step = w / n;
    for (let i = 0; i < n; i++) {
      const x = i * step;
      const bh = Math.max(2, this.peaks[i] * (h - 12));
      const inside = x + step / 2 >= sx && x + step / 2 <= sx + sw;
      ctx.fillStyle = inside ? accent : muted;
      ctx.fillRect(x + step * 0.2, (h - bh) / 2, step * 0.6, bh);
    }
    ctx.strokeStyle = accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(sx + 1, 1, sw - 2, h - 2, 6);
    ctx.stroke();
    // handles
    ctx.fillStyle = accent;
    for (const x of [sx, sx + sw]) { ctx.beginPath(); ctx.roundRect(x - 3, h / 2 - 12, 6, 24, 3); ctx.fill(); }
    if (this.playhead >= 0) {
      const px = this.playhead / this.duration * w;
      ctx.fillStyle = css.getPropertyValue('--color-text-primary').trim() || '#fff';
      ctx.fillRect(px - 1, 0, 2, h);
    }
  }
}
