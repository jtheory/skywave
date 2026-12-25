/**
 * Drawing primitives shared by all templates. Everything is sized relative to
 * the canvas so templates work at any resolution / aspect ratio.
 */

import type { Cue } from '../utils/captions';
import { adjust, withAlpha } from './color';

export const FONTS = {
  sans: 'Inter',
  display: 'Bricolage Grotesque',
  serif: 'Fraunces',
} as const;
export type FontKey = keyof typeof FONTS;

export interface TextOpts {
  size: number;
  font?: FontKey;
  weight?: number;
  color?: string;
  align?: CanvasTextAlign;
  maxWidth?: number;
  maxLines?: number;
  lineHeight?: number;
  shadow?: boolean;
  alpha?: number;
  baseline?: CanvasTextBaseline;
}

export class Kit {
  /** 1 unit = 1px on a 1080px-short-side canvas. */
  readonly u: number;
  readonly short: number;

  constructor(
    readonly ctx: CanvasRenderingContext2D,
    readonly W: number,
    readonly H: number,
    readonly accent: string,
    readonly art: CanvasImageSource | null,
    private blurred: HTMLCanvasElement | null,
    readonly title: string,
  ) {
    this.short = Math.min(W, H);
    this.u = this.short / 1080;
  }

  get portrait(): boolean { return this.H / this.W > 1.4; }

  // ---------- backgrounds ----------

  solid(color: string) {
    this.ctx.fillStyle = color;
    this.ctx.fillRect(0, 0, this.W, this.H);
  }

  gradient(top: string, bottom: string) {
    const g = this.ctx.createLinearGradient(0, 0, this.W * 0.4, this.H);
    g.addColorStop(0, top);
    g.addColorStop(1, bottom);
    this.ctx.fillStyle = g;
    this.ctx.fillRect(0, 0, this.W, this.H);
  }

  /** Dark blurred art, or an accent-tinted gradient when there is no art. */
  blurredArt(flash = 0) {
    if (this.blurred) this.ctx.drawImage(this.blurred, 0, 0);
    else this.gradient(adjust(this.accent, { l: 0.16, s: 0.5 }), adjust(this.accent, { l: 0.06, s: 0.4 }));
    if (flash > 0) {
      this.ctx.fillStyle = `rgba(255,255,255,${0.05 * flash})`;
      this.ctx.fillRect(0, 0, this.W, this.H);
    }
  }

  /** Art covering the whole frame (zoomed by `zoom`), dimmed. */
  fullArt(zoom = 1, dim = 0.35) {
    if (!this.art) { this.blurredArt(); return; }
    const { w, h } = this.size(this.art);
    const scale = Math.max(this.W / w, this.H / h) * zoom;
    this.ctx.drawImage(this.art, (this.W - w * scale) / 2, (this.H - h * scale) / 2, w * scale, h * scale);
    this.ctx.fillStyle = `rgba(0,0,0,${dim})`;
    this.ctx.fillRect(0, 0, this.W, this.H);
  }

  /** Vertical darkening from `from` (0-1 of height) to the bottom, for text legibility. */
  scrim(from: number, strength = 0.85, top = false) {
    const g = top
      ? this.ctx.createLinearGradient(0, this.H * from, 0, 0)
      : this.ctx.createLinearGradient(0, this.H * from, 0, this.H);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, `rgba(0,0,0,${strength})`);
    this.ctx.fillStyle = g;
    this.ctx.fillRect(0, 0, this.W, this.H);
  }

  // ---------- album art ----------

  private size(img: CanvasImageSource): { w: number; h: number } {
    const anyImg = img as { width: number; height: number };
    return { w: anyImg.width, h: anyImg.height };
  }

  /** Square (rounded) or circular art, centre-cropped. Placeholder tile if none. */
  artTile(cx: number, cy: number, size: number, opts: { circle?: boolean; rotate?: number; radius?: number; shadow?: boolean } = {}) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(cx, cy);
    if (opts.rotate) ctx.rotate(opts.rotate);
    ctx.beginPath();
    if (opts.circle) ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
    else ctx.roundRect(-size / 2, -size / 2, size, size, opts.radius ?? size * 0.03);
    if (opts.shadow !== false) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 40 * this.u;
      ctx.shadowOffsetY = 12 * this.u;
    }
    ctx.fillStyle = '#111';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.clip();
    if (this.art) {
      const { w, h } = this.size(this.art);
      const s = Math.min(w, h);
      ctx.drawImage(this.art, (w - s) / 2, (h - s) / 2, s, s, -size / 2, -size / 2, size, size);
    } else {
      const g = ctx.createLinearGradient(-size / 2, -size / 2, size / 2, size / 2);
      g.addColorStop(0, adjust(this.accent, { l: 0.55 }));
      g.addColorStop(1, adjust(this.accent, { l: 0.25 }));
      ctx.fillStyle = g;
      ctx.fillRect(-size / 2, -size / 2, size, size);
      const initials = (this.title || '♪').split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.font = `700 ${size * 0.34}px "${FONTS.display}", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initials, 0, size * 0.02);
    }
    ctx.restore();
  }

  /** Vinyl record behind a circular label (the art). */
  vinyl(cx: number, cy: number, size: number, rotate: number) {
    const { ctx } = this;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = 50 * this.u;
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    ctx.fillStyle = '#0b0b0d';
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.lineWidth = Math.max(1, 1.5 * this.u);
    for (let r = size * 0.3; r < size * 0.49; r += size * 0.012) {
      ctx.strokeStyle = `rgba(255,255,255,${0.04 + 0.03 * Math.sin(r)})`;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }
    // light sheen that stays put while the record spins
    const sheen = ctx.createConicGradient(-Math.PI / 4, cx, cy);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.08, 'rgba(255,255,255,0.08)');
    sheen.addColorStop(0.16, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.5, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.58, 'rgba(255,255,255,0.06)');
    sheen.addColorStop(0.66, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    this.artTile(cx, cy, size * 0.56, { circle: true, rotate, shadow: false });
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.018, 0, Math.PI * 2);
    ctx.fillStyle = '#0b0b0d';
    ctx.fill();
  }

  // ---------- visualizers ----------

  /** Sample `n` values spread across the useful part of the spectrum. */
  pick(bands: Float32Array, n: number, span = 0.85): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(bands[Math.min(bands.length - 1, Math.floor((i / n) * bands.length * span))]);
    return out;
  }

  /** Bars fanning out left & right from a centre block (lows nearest the centre). */
  mirrorBars(bands: Float32Array, cx: number, cy: number, innerHalf: number, outerHalf: number, maxH: number, count = 14, color = this.accent) {
    const { ctx } = this;
    const step = (outerHalf - innerHalf) / count;
    const barW = step * 0.55;
    ctx.fillStyle = color;
    this.pick(bands, count, 0.8).forEach((v, i) => {
      const h = Math.max(barW, v * v * maxH);
      const off = innerHalf + i * step + (step - barW) / 2;
      for (const x of [cx + off, cx - off - barW]) {
        ctx.beginPath();
        ctx.roundRect(x, cy - h / 2, barW, h, barW / 2);
        ctx.fill();
      }
    });
  }

  radial(bands: Float32Array, cx: number, cy: number, r0: number, maxLen: number, n = 96, alpha = 1) {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = this.accent;
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(2, ((2 * Math.PI * r0) / n) * 0.5);
    ctx.globalAlpha = alpha;
    for (let i = 0; i < n; i++) {
      const t = i < n / 2 ? i / (n / 2) : (n - i) / (n / 2);
      const v = bands[Math.min(bands.length - 1, Math.floor(t * bands.length * 0.85))];
      const len = 4 * this.u + v * v * maxLen;
      const a = (i / n) * Math.PI * 2 - Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
      ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len));
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Classic bottom-anchored (or centred) spectrum bars inside a rect. */
  spectrum(bands: Float32Array, x: number, y: number, w: number, h: number, opts: { count?: number; centered?: boolean; gap?: number; color?: string } = {}) {
    const { ctx } = this;
    const n = opts.count ?? bands.length;
    const vals = this.pick(bands, n, 0.95);
    const step = w / n;
    const barW = step * (1 - (opts.gap ?? 0.3));
    ctx.fillStyle = opts.color ?? this.accent;
    vals.forEach((v, i) => {
      const bh = Math.max(barW * 0.6, v * v * h);
      const by = opts.centered ? y + (h - bh) / 2 : y + h - bh;
      ctx.beginPath();
      ctx.roundRect(x + i * step + (step - barW) / 2, by, barW, bh, Math.min(barW / 2, 8 * this.u));
      ctx.fill();
    });
  }

  /** Smooth mirrored ribbon through the band levels. */
  ribbon(bands: Float32Array, x: number, cy: number, w: number, amp: number, phase: number) {
    const { ctx } = this;
    const n = 48;
    const vals = this.pick(bands, n, 0.9);
    // symmetric so it looks like a waveform rather than a spectrum
    const pts = vals.map((v, i) => {
      const env = Math.sin((i / (n - 1)) * Math.PI);
      return v * env * amp * (0.75 + 0.25 * Math.sin(phase + i * 0.6));
    });
    const path = (sign: number) => {
      ctx.moveTo(x, cy);
      for (let i = 0; i < n; i++) {
        const px = x + (i / (n - 1)) * w;
        const prevX = x + ((i - 1) / (n - 1)) * w;
        if (i === 0) continue;
        ctx.quadraticCurveTo(prevX, cy + sign * pts[i - 1], (prevX + px) / 2, cy + sign * (pts[i - 1] + pts[i]) / 2);
      }
      ctx.lineTo(x + w, cy);
    };
    ctx.save();
    ctx.beginPath();
    path(-1);
    path(1);
    ctx.fillStyle = withAlpha(this.accent, 0.35);
    ctx.fill();
    ctx.beginPath();
    path(-1);
    ctx.strokeStyle = this.accent;
    ctx.lineWidth = 4 * this.u;
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Whole-clip waveform with the played part highlighted and the bars near the
   * playhead reacting to the live level - the original SkyWave idea, done right.
   */
  clipWave(overview: Float32Array, progress: number, level: number, x: number, y: number, w: number, h: number) {
    const { ctx } = this;
    const n = overview.length;
    const step = w / n;
    const barW = step * 0.6;
    for (let i = 0; i < n; i++) {
      const p = (i + 0.5) / n;
      const near = Math.max(0, 1 - Math.abs(p - progress) * n / 3);
      const v = Math.max(0.06, overview[i]) * (1 + near * level * 0.6);
      const bh = Math.min(h, v * h);
      ctx.fillStyle = p <= progress ? this.accent : 'rgba(255,255,255,0.35)';
      ctx.beginPath();
      ctx.roundRect(x + i * step + (step - barW) / 2, y + (h - bh) / 2, barW, bh, barW / 2);
      ctx.fill();
    }
  }

  progressBar(p: number, y = this.H - 8 * this.u, h = 8 * this.u, color = this.accent) {
    this.ctx.fillStyle = 'rgba(255,255,255,0.18)';
    this.ctx.fillRect(0, y, this.W, h);
    this.ctx.fillStyle = color;
    this.ctx.fillRect(0, y, this.W * p, h);
  }

  // ---------- text ----------

  private font(o: TextOpts): string {
    return `${o.weight ?? 600} ${o.size}px "${FONTS[o.font ?? 'sans']}", system-ui, sans-serif`;
  }

  wrap(text: string, o: TextOpts): string[] {
    const { ctx } = this;
    ctx.font = this.font(o);
    const maxW = o.maxWidth ?? this.W * 0.86;
    const lines: string[] = [];
    for (const para of text.split('\n')) {
      let line = '';
      for (const word of para.split(/\s+/).filter(Boolean)) {
        const test = line ? `${line} ${word}` : word;
        if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = word; }
        else line = test;
      }
      if (line) lines.push(line);
    }
    if (o.maxLines && lines.length > o.maxLines) {
      const kept = lines.slice(0, o.maxLines);
      kept[kept.length - 1] = kept[kept.length - 1].replace(/\s*\S*$/, '') + '…';
      return kept;
    }
    return lines;
  }

  /** Draw wrapped text with its top at y. Returns the height used. */
  text(text: string, x: number, y: number, o: TextOpts): number {
    if (!text) return 0;
    const { ctx } = this;
    const lines = this.wrap(text, o);
    const lh = o.size * (o.lineHeight ?? 1.15);
    ctx.save();
    ctx.font = this.font(o);
    ctx.textAlign = o.align ?? 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = o.color ?? '#fff';
    ctx.globalAlpha = o.alpha ?? 1;
    if (o.shadow !== false) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = o.size * 0.25;
      ctx.shadowOffsetY = o.size * 0.04;
    }
    lines.forEach((l, i) => ctx.fillText(l, x, y + i * lh));
    ctx.restore();
    return lines.length * lh;
  }

  /** Measure the height `text()` would use. */
  textHeight(text: string, o: TextOpts): number {
    return text ? this.wrap(text, o).length * o.size * (o.lineHeight ?? 1.15) : 0;
  }

  /**
   * Karaoke captions: spoken words full white, current word in the accent,
   * upcoming words dimmed. Shrinks the font to fit `maxLines`.
   * `anchor` = 'top' | 'middle' | 'bottom' relative to y.
   */
  captions(cue: Cue | null, time: number, x: number, y: number, o: TextOpts & { anchor?: 'top' | 'middle' | 'bottom'; box?: boolean }): { top: number; height: number } | null {
    if (!cue) return null;
    const { ctx } = this;
    const maxW = o.maxWidth ?? this.W * 0.86;
    const maxLines = o.maxLines ?? 2;
    let size = o.size;
    let lines: { text: string; start: number; end: number; w: number }[][] = [];
    for (let attempt = 0; attempt < 5; attempt++) {
      ctx.font = this.font({ ...o, size });
      const space = ctx.measureText(' ').width;
      lines = [[]];
      let lineW = 0;
      for (const w of cue.words) {
        const ww = ctx.measureText(w.text).width;
        if (lineW + ww > maxW && lines[lines.length - 1].length) { lines.push([]); lineW = 0; }
        lines[lines.length - 1].push({ ...w, w: ww });
        lineW += ww + space;
      }
      if (lines.length <= maxLines) break;
      size *= 0.86;
    }
    const lh = size * (o.lineHeight ?? 1.2);
    const total = lines.length * lh;
    const top = o.anchor === 'bottom' ? y - total : o.anchor === 'middle' ? y - total / 2 : y;
    ctx.save();
    ctx.font = this.font({ ...o, size });
    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    const space = ctx.measureText(' ').width;
    if (o.box) {
      const widest = Math.max(...lines.map((l) => l.reduce((a, w) => a + w.w + space, -space)));
      const padX = size * 0.45, padY = size * 0.25;
      const bx = (o.align === 'left' ? x : x - widest / 2) - padX;
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.beginPath();
      ctx.roundRect(bx, top - padY, widest + padX * 2, total + padY * 2 - (lh - size) , size * 0.3);
      ctx.fill();
    }
    ctx.shadowColor = 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = size * 0.2;
    lines.forEach((line, li) => {
      const lineW = line.reduce((a, w) => a + w.w + space, -space);
      let cx = o.align === 'left' ? x : x - lineW / 2;
      for (const w of line) {
        const current = time >= w.start && time < w.end;
        const spoken = time >= w.end;
        ctx.fillStyle = current ? this.accent : '#fff';
        ctx.globalAlpha = current || spoken ? 1 : 0.42;
        ctx.fillText(w.text, cx, top + li * lh);
        cx += w.w + space;
      }
    });
    ctx.restore();
    return { top, height: total };
  }
}
