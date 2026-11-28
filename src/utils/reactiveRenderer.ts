/**
 * Audio-reactive frame renderer (prototype).
 *
 * Pure function of (features at frame N, smoothed state) -> canvas, so the same
 * code drives both the live preview (synced to <audio>.currentTime) and the
 * offline export (frame by frame).
 */

import { FrameFeatures, Smoother } from './audioFeatures';

export type ReactiveStyle = 'mirror-bars' | 'radial' | 'spectrum';

export interface ReactiveOptions {
  style: ReactiveStyle;
  width: number;
  height: number;
  art?: HTMLImageElement | ImageBitmap | null;
  title?: string;
  subtitle?: string;
  accent: string;      // bar colour
  background: string;  // used when no art, and as base under blurred art
}

export class ReactiveRenderer {
  private smooth: Smoother;
  private avg: Float32Array;
  private punchBuf: Float32Array;
  private pulse = 0;
  private blurredBg: HTMLCanvasElement | null = null;

  constructor(private features: FrameFeatures, private opts: ReactiveOptions) {
    this.smooth = new Smoother(features.bands[0].length, 1.0, 0.22);
    this.avg = new Float32Array(features.bands[0].length);
    this.punchBuf = new Float32Array(features.bands[0].length);
    if (opts.art) this.blurredBg = this.makeBlurredBackground(opts.art);
  }

  /** Reset smoothing state (call before seeking/re-rendering from start). */
  reset(): void {
    this.smooth = new Smoother(this.features.bands[0].length, 1.0, 0.22);
    this.avg.fill(0);
    this.pulse = 0;
  }

  /**
   * Adaptive contrast: compare each band to its own recent average so hits
   * stand out even over sustained pads/bass. Without this, dense mixes keep
   * every bar near max and nothing visibly "hits".
   */
  private punch(raw: Float32Array): Float32Array {
    const out = this.punchBuf;
    for (let i = 0; i < raw.length; i++) {
      this.avg[i] += (raw[i] - this.avg[i]) * 0.08;  // ~0.4s memory at 30fps
      const rel = (raw[i] - 0.75 * this.avg[i]) / Math.max(0.25, 1 - 0.75 * this.avg[i]);
      out[i] = Math.min(1, Math.max(0, 0.25 * raw[i] + 0.75 * rel));
    }
    return out;
  }

  private makeBlurredBackground(art: CanvasImageSource): HTMLCanvasElement {
    const { width, height } = this.opts;
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    const g = c.getContext('2d')!;
    g.filter = 'blur(40px) saturate(1.3) brightness(0.45)';
    const s = Math.max(width, height) * 1.2;
    g.drawImage(art, (width - s) / 2, (height - s) / 2, s, s);
    return c;
  }

  render(ctx: CanvasRenderingContext2D, frame: number): void {
    const { width: W, height: H, style } = this.opts;
    const f = Math.max(0, Math.min(this.features.frameCount - 1, frame));
    const bands = this.smooth.next(this.punch(this.features.bands[f]));
    // Kick pulse: jump on low-end onsets, decay quickly
    this.pulse = Math.max(this.pulse * 0.82, this.features.kick[f]);
    const energy = this.features.rms[f];

    // Background: blurred art (or flat colour), brightening a touch with energy
    ctx.fillStyle = this.opts.background;
    ctx.fillRect(0, 0, W, H);
    if (this.blurredBg) ctx.drawImage(this.blurredBg, 0, 0);
    ctx.fillStyle = `rgba(255,255,255,${0.06 * this.pulse})`;
    ctx.fillRect(0, 0, W, H);

    const artSize = Math.min(W, H) * (style === 'radial' ? 0.4 : style === 'spectrum' ? 0.46 : 0.5);
    const scale = 1 + 0.035 * this.pulse;
    const cx = W / 2;
    const cy = style === 'spectrum' ? H * 0.47 : style === 'radial' ? H * 0.44 : H / 2;

    if (style === 'mirror-bars') this.drawMirrorBars(ctx, bands, cx, cy, artSize);
    if (style === 'radial') this.drawRadial(ctx, bands, cx, cy, artSize * scale, energy);

    this.drawArt(ctx, cx, cy, artSize * scale, style === 'radial');

    if (style === 'spectrum') this.drawSpectrum(ctx, bands);

    this.drawText(ctx, artSize, cy);
    this.drawProgress(ctx, f / Math.max(1, this.features.frameCount - 1));
  }

  private drawArt(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number, round: boolean) {
    const art = this.opts.art;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 30;
    ctx.beginPath();
    if (round) ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    else ctx.roundRect(cx - size / 2, cy - size / 2, size, size, size * 0.03);
    ctx.fillStyle = '#222';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
    if (art) {
      // centre-crop to square
      const aw = (art as HTMLImageElement).width, ah = (art as HTMLImageElement).height;
      const s = Math.min(aw, ah);
      ctx.drawImage(art, (aw - s) / 2, (ah - s) / 2, s, s, cx - size / 2, cy - size / 2, size, size);
    }
    ctx.restore();
  }

  /** Bars extending left & right from the art, low freqs nearest the art. */
  private drawMirrorBars(ctx: CanvasRenderingContext2D, bands: Float32Array, cx: number, cy: number, artSize: number) {
    const { width: W } = this.opts;
    const n = Math.min(14, bands.length);
    const gutter = 14;
    const span = (W - artSize) / 2 - gutter * 2;
    const step = span / n;
    const barW = step * 0.55;
    const maxH = artSize * 0.9;
    ctx.fillStyle = this.opts.accent;
    for (let i = 0; i < n; i++) {
      // sample bands across the spectrum (lows near the art)
      const v = bands[Math.floor((i / n) * bands.length * 0.8)];
      const h = Math.max(barW, v * v * maxH);
      const offset = artSize / 2 + gutter + i * step + (step - barW) / 2;
      for (const x of [cx + offset, cx - offset - barW]) {
        ctx.beginPath();
        ctx.roundRect(x, cy - h / 2, barW, h, barW / 2);
        ctx.fill();
      }
    }
  }

  private drawRadial(ctx: CanvasRenderingContext2D, bands: Float32Array, cx: number, cy: number, artSize: number, energy: number) {
    const n = 96;
    const r0 = artSize / 2 + 10;
    const maxLen = Math.min(this.opts.width, this.opts.height) * 0.17;
    ctx.save();
    ctx.strokeStyle = this.opts.accent;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(3, (2 * Math.PI * r0) / n * 0.5);
    ctx.globalAlpha = 0.6 + 0.4 * energy;
    for (let i = 0; i < n; i++) {
      // mirror spectrum around the circle so it's symmetric
      const t = i < n / 2 ? i / (n / 2) : (n - i) / (n / 2);
      const v = bands[Math.min(bands.length - 1, Math.floor(t * bands.length * 0.85))];
      const len = 4 + v * v * maxLen;
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawSpectrum(ctx: CanvasRenderingContext2D, bands: Float32Array) {
    const { width: W, height: H } = this.opts;
    const n = bands.length;
    const pad = W * 0.06;
    const step = (W - pad * 2) / n;
    const barW = step * 0.7;
    const base = H * 0.9;
    const maxH = H * 0.16;
    ctx.fillStyle = this.opts.accent;
    for (let i = 0; i < n; i++) {
      const h = Math.max(barW * 0.6, bands[i] * bands[i] * maxH);
      ctx.beginPath();
      ctx.roundRect(pad + i * step, base - h, barW, h, barW / 2);
      ctx.fill();
    }
  }

  private drawText(ctx: CanvasRenderingContext2D, artSize: number, cy: number) {
    const { width: W, height: H, title, subtitle, style } = this.opts;
    if (!title && !subtitle) return;
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff';
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 12;
    // Above the art, except radial (ring needs the room) where it goes below
    const topOfArt = cy - artSize / 2;
    let y = Math.max(H * 0.1, topOfArt - H * 0.1);
    if (style === 'radial') y = H * 0.9;
    const titlePx = Math.round(W * 0.065);
    if (title) {
      ctx.font = `700 ${titlePx}px Inter, system-ui, sans-serif`;
      ctx.fillText(title, W / 2, y, W * 0.9);
    }
    if (subtitle) {
      ctx.font = `500 ${Math.round(titlePx * 0.55)}px Inter, system-ui, sans-serif`;
      ctx.globalAlpha = 0.85;
      ctx.fillText(subtitle, W / 2, y + titlePx * 0.85, W * 0.9);
    }
    ctx.restore();
  }

  private drawProgress(ctx: CanvasRenderingContext2D, p: number) {
    const { width: W, height: H } = this.opts;
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(0, H - 6, W, 6);
    ctx.fillStyle = this.opts.accent;
    ctx.fillRect(0, H - 6, W * p, 6);
  }
}
