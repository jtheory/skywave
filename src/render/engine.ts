/**
 * Render engine: turns (audio features, clip range, template, text, art) into
 * frames. The live preview and the export both call render(ctx, frame), so
 * what you see is exactly what gets encoded.
 */

import { FrameFeatures, Smoother } from '../utils/audioFeatures';
import { Cue, activeCue } from '../utils/captions';
import { Kit, FONTS } from './kit';
import { Template, FrameState } from './templates';

export interface SceneConfig {
  template: Template;
  width: number;
  height: number;
  art: ImageBitmap | null;
  accent: string;
  title: string;
  subtitle: string;
  captions: Cue[];
  clipStart: number;   // seconds into the source audio
  clipLength: number;  // seconds
}

const WARMUP_FRAMES = 24;

export class Engine {
  private smooth!: Smoother;
  private avg!: Float32Array;
  private punchBuf!: Float32Array;
  private pulse = 0;
  private lastFrame = -999;
  private blurred: HTMLCanvasElement | null = null;
  private blurKey = '';
  private overview = new Float32Array(0);
  private overviewKey = '';

  constructor(private features: FrameFeatures, private cfg: SceneConfig) {
    this.resetState();
  }

  get config(): SceneConfig { return this.cfg; }
  get frameCount(): number { return Math.max(1, Math.round(this.cfg.clipLength * this.features.fps)); }
  get fps(): number { return this.features.fps; }

  update(patch: Partial<SceneConfig>): void {
    this.cfg = { ...this.cfg, ...patch };
    this.lastFrame = -999; // force a warm-up on next render
  }

  setFeatures(features: FrameFeatures): void {
    this.features = features;
    this.overviewKey = '';
    this.resetState();
    this.lastFrame = -999;
  }

  private resetState() {
    const n = this.features.bands[0].length;
    this.smooth = new Smoother(n, 1.0, 0.22);
    this.avg = new Float32Array(n);
    this.punchBuf = new Float32Array(n);
    this.pulse = 0;
  }

  /** Adaptive contrast: each band relative to its own recent average, so hits stand out. */
  private punch(raw: Float32Array): Float32Array {
    for (let i = 0; i < raw.length; i++) {
      this.avg[i] += (raw[i] - this.avg[i]) * 0.08;
      const rel = (raw[i] - 0.75 * this.avg[i]) / Math.max(0.25, 1 - 0.75 * this.avg[i]);
      this.punchBuf[i] = Math.min(1, Math.max(0, 0.25 * raw[i] + 0.75 * rel));
    }
    return this.punchBuf;
  }

  private sourceFrame(clipFrame: number): number {
    const f = Math.round(this.cfg.clipStart * this.features.fps) + clipFrame;
    // Loop short sources (e.g. demo features for thumbnails)
    return ((f % this.features.frameCount) + this.features.frameCount) % this.features.frameCount;
  }

  /** Advance smoothing state by one source frame. */
  private step(clipFrame: number): Float32Array {
    const f = this.sourceFrame(clipFrame);
    const bands = this.smooth.next(this.punch(this.features.bands[f]));
    this.pulse = Math.max(this.pulse * 0.82, this.features.kick[f]);
    return bands;
  }

  private ensureBlur() {
    const { art, width, height } = this.cfg;
    const key = art ? `${width}x${height}:${art.width}x${art.height}:${(art as any).__id ?? ''}` : '';
    if (key === this.blurKey) return;
    this.blurKey = key;
    if (!art) { this.blurred = null; return; }
    const c = document.createElement('canvas');
    c.width = width; c.height = height;
    const g = c.getContext('2d')!;
    g.fillStyle = '#000';
    g.fillRect(0, 0, width, height);
    // Blur without ctx.filter (unsupported in Safari): draw the art tiny, then
    // upscale in steps with smoothing, which yields a soft, even blur.
    const cover = (dst: HTMLCanvasElement) => {
      const s = Math.max(dst.width, dst.height) * 1.25;
      dst.getContext('2d')!.drawImage(art, (dst.width - s) / 2, (dst.height - s) / 2, s, s);
    };
    const step = (src: HTMLCanvasElement, div: number) => {
      const d = document.createElement('canvas');
      d.width = Math.max(2, Math.ceil(width / div)); d.height = Math.max(2, Math.ceil(height / div));
      const dg = d.getContext('2d')!;
      dg.imageSmoothingQuality = 'high';
      dg.drawImage(src, 0, 0, d.width, d.height);
      return d;
    };
    const tiny = document.createElement('canvas');
    tiny.width = Math.max(2, Math.ceil(width / 100)); tiny.height = Math.max(2, Math.ceil(height / 100));
    cover(tiny);
    let up = tiny;
    for (const div of [48, 20, 8, 3]) up = step(up, div);
    g.imageSmoothingQuality = 'high';
    g.drawImage(up, 0, 0, width, height);
    g.fillStyle = 'rgba(0,0,0,0.55)';
    g.fillRect(0, 0, width, height);
    this.blurred = c;
  }

  private ensureOverview() {
    const key = `${this.cfg.clipStart}:${this.cfg.clipLength}`;
    if (key === this.overviewKey) return;
    this.overviewKey = key;
    const n = 64;
    const out = new Float32Array(n);
    const f0 = Math.round(this.cfg.clipStart * this.features.fps);
    const len = this.frameCount;
    for (let i = 0; i < n; i++) {
      let peak = 0;
      const a = f0 + Math.floor((i / n) * len), b = f0 + Math.floor(((i + 1) / n) * len);
      for (let f = a; f < Math.max(a + 1, b); f++) peak = Math.max(peak, this.features.rms[Math.min(f, this.features.frameCount - 1)] || 0);
      out[i] = peak;
    }
    const max = Math.max(...out) || 1;
    for (let i = 0; i < n; i++) out[i] = Math.pow(out[i] / max, 0.8);
    this.overview = out;
  }

  render(ctx: CanvasRenderingContext2D, clipFrame: number): void {
    const frame = Math.max(0, Math.min(this.frameCount - 1, clipFrame));
    if (frame !== this.lastFrame + 1) {
      // Seeking: rebuild smoothing state from the frames just before, so a
      // seek shows the same image the sequential export will produce.
      this.resetState();
      for (let f = Math.max(0, frame - WARMUP_FRAMES); f < frame; f++) this.step(f);
    }
    const bands = this.step(frame);
    this.lastFrame = frame;
    this.ensureBlur();
    this.ensureOverview();

    const src = this.sourceFrame(frame);
    const t = frame / this.features.fps;
    const time = this.cfg.clipStart + t;
    const clipEnd = this.cfg.clipStart + this.cfg.clipLength;
    let level = 0;
    for (let i = 0; i < bands.length; i++) level += bands[i];
    level /= bands.length;

    const state: FrameState = {
      t,
      time,
      progress: frame / Math.max(1, this.frameCount - 1),
      bands,
      level,
      pulse: this.pulse,
      energy: this.features.rms[src],
      cue: activeCue(this.cfg.captions, time),
      hasCaptions: this.cfg.captions.some((c) => c.end > this.cfg.clipStart && c.start < clipEnd),
      overview: this.overview,
      title: this.cfg.title,
      subtitle: this.cfg.subtitle,
    };
    const kit = new Kit(ctx, this.cfg.width, this.cfg.height, this.cfg.accent, this.cfg.art, this.blurred, this.cfg.title);
    ctx.save();
    this.cfg.template.draw(kit, state);
    ctx.restore();
  }
}

/** Make sure the template fonts are loaded before drawing to canvas. */
export async function loadFonts(): Promise<void> {
  const specs = [`700 40px "${FONTS.sans}"`, `500 40px "${FONTS.sans}"`, `600 40px "${FONTS.sans}"`,
    `700 40px "${FONTS.display}"`, `800 40px "${FONTS.display}"`, `600 40px "${FONTS.serif}"`, `700 40px "${FONTS.serif}"`];
  try {
    await Promise.all(specs.map((s) => document.fonts.load(s)));
  } catch {
    // Fall back to system fonts silently
  }
}
