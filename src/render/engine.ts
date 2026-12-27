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

/** Smoothing state converges to <1% of its seed within this many frames. */
const WARMUP_FRAMES = 60;
/** Feedback trails fade to invisible well within this many frames. */
const FX_WARMUP_FRAMES = 60;
/** Small forward jumps (dropped preview frames) are stepped through rather than re-warmed. */
const CATCHUP_FRAMES = 10;

export class Engine {
  private smooth!: Smoother;
  private avg!: Float32Array;
  private punchBuf!: Float32Array;
  private pulse = 0;
  private lastFrame = -999;
  private blurred: HTMLCanvasElement | null = null;
  private blurKey = '';
  private overview = new Float32Array(0);
  private overviewHi = new Float32Array(0);
  private overviewKey = '';
  private driveArr = new Float32Array(0);
  private beatArr = new Int32Array(0);
  private mem: [HTMLCanvasElement, HTMLCanvasElement] | null = null;
  private sim: Record<string, any> = {};
  private memKey = '';
  private lastState: FrameState | null = null;
  private scopeBuf = new Float32Array(0);
  private scopeSig = new Float32Array(0);
  private scopeCyc = new Float32Array(0);
  private scopeMixVal = 0;

  /**
   * @param exact  true (export): every frame is reproduced exactly, however it
   *   was reached. false (live preview, thumbnails): when frames are dropped or
   *   the user seeks, expensive fx() simulation is skipped or shortened so the
   *   UI stays responsive; the picture converges within about a second.
   */
  constructor(private features: FrameFeatures, private cfg: SceneConfig, private exact = true) {
    this.resetState();
    this.computeClocks();
  }

  get config(): SceneConfig { return this.cfg; }
  get frameCount(): number { return Math.max(1, Math.round(this.cfg.clipLength * this.features.fps)); }
  get fps(): number { return this.features.fps; }

  update(patch: Partial<SceneConfig>): void {
    const prev = this.cfg;
    this.cfg = { ...this.cfg, ...patch };
    const structural = (['template', 'width', 'height', 'art', 'accent', 'clipStart', 'clipLength'] as const)
      .some((key) => this.cfg[key] !== prev[key]);
    if (structural) {
      this.lastFrame = -999; // force a warm-up on next render
      this.lastState = null;
    } else if (this.lastState) {
      // Text/caption edits don't touch motion or feedback state: just repaint
      const s = this.lastState;
      const clipEnd = this.cfg.clipStart + this.cfg.clipLength;
      this.lastState = {
        ...s,
        title: this.cfg.title,
        subtitle: this.cfg.subtitle,
        cue: activeCue(this.cfg.captions, s.time),
        hasCaptions: this.cfg.captions.some((c) => c.end > this.cfg.clipStart && c.start < clipEnd),
      };
    }
  }

  setFeatures(features: FrameFeatures): void {
    this.features = features;
    this.overviewKey = '';
    this.computeClocks();
    this.resetState();
    this.lastFrame = -999;
    this.lastState = null;
  }

  private resetState() {
    const n = this.features.bands[0].length;
    this.smooth = new Smoother(n, 1.0, 0.22);
    this.avg = new Float32Array(n);
    this.punchBuf = new Float32Array(n);
    this.pulse = 0;
  }

  /** Prefix sums so music-driven motion is a pure function of the frame number. */
  private computeClocks() {
    const { frameCount, rms, kick, fps } = this.features;
    this.driveArr = new Float32Array(frameCount);
    this.beatArr = new Int32Array(frameCount);
    let d = 0, b = 0;
    for (let f = 0; f < frameCount; f++) {
      d += (0.3 + rms[f] + 1.2 * kick[f]) / fps;
      const isBeat = kick[f] > 0.5 && (f === 0 || kick[f - 1] <= 0.5);
      if (isBeat) b++;
      this.driveArr[f] = d;
      this.beatArr[f] = b;
    }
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
    const build = (n: number) => {
      const out = new Float32Array(n);
      const f0 = Math.round(this.cfg.clipStart * this.features.fps);
      const len = this.frameCount;
      for (let i = 0; i < n; i++) {
        let peak = 0;
        const a = f0 + Math.floor((i / n) * len), b = f0 + Math.floor(((i + 1) / n) * len);
        for (let f = a; f < Math.max(a + 1, b); f++) peak = Math.max(peak, this.features.rms[Math.min(f, this.features.frameCount - 1)] || 0);
        out[i] = peak;
      }
      let max = 0;
      for (let i = 0; i < n; i++) max = Math.max(max, out[i]);
      for (let i = 0; i < n; i++) out[i] = Math.pow(out[i] / (max || 1), 0.8);
      return out;
    };
    this.overview = build(64);
    this.overviewHi = build(160);
  }

  /** Two canvases the size of the output, for templates with an fx() pass. */
  private ensureMemory(): [HTMLCanvasElement, HTMLCanvasElement] | null {
    if (!this.cfg.template.fx) { this.mem = null; this.memKey = ''; return null; }
    const key = `${this.cfg.template.id}:${this.cfg.width}x${this.cfg.height}`;
    if (key !== this.memKey || !this.mem) {
      this.memKey = key;
      const mk = () => {
        const c = document.createElement('canvas');
        c.width = this.cfg.width; c.height = this.cfg.height;
        return c;
      };
      this.mem = [mk(), mk()];
    }
    return this.mem;
  }

  private clearMemory() {
    this.sim = {};
    if (!this.mem) return;
    for (const c of this.mem) {
      const g = c.getContext('2d')!;
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalAlpha = 1;
      g.globalCompositeOperation = 'source-over';
      g.clearRect(0, 0, c.width, c.height);
    }
  }

  /** Absolute beat position (index + phase) of a source frame, or null without a grid. */
  private beatPos(src: number): { pos: number; idx: number; phase: number; period: number } | null {
    const grid = this.features.beatGrid, bi = this.features.beatIndex;
    if (!grid || !bi || grid.beats.length < 2) return null;
    const t = src / this.features.fps;
    const period = 60 / grid.bpm;
    const i = bi[src];
    if (i < 0) {
      const ph = (t - grid.beats[0]) / period; // before the first beat: extrapolate
      return { pos: ph, idx: Math.floor(ph), phase: ph - Math.floor(ph), period };
    }
    const b0 = grid.beats[i], b1 = i + 1 < grid.beats.length ? grid.beats[i + 1] : b0 + period;
    const phase = Math.min(0.9999, Math.max(0, (t - b0) / Math.max(1e-3, b1 - b0)));
    return { pos: i + phase, idx: i, phase, period: b1 - b0 };
  }

  /**
   * Trigger-aligned, auto-gained waveform snapshot for oscilloscope templates.
   *
   * `clean` (0..1) enables scope "averaging mode" for busy mixes: the dominant
   * period of the low-passed signal is found by autocorrelation and the
   * cycles in ~160ms are averaged in sync, so drums and clutter cancel while the bass /
   * tonal shape survives. It is blended in only as the signal gets less
   * periodic (sparse, tonal music is left as-is). Pure function of the frame,
   * so preview == export.
   */
  private scope(src: number, n: number, ms: number, lowpassHz = 0, clean = 0): Float32Array {
    if (this.scopeBuf.length !== n) this.scopeBuf = new Float32Array(n);
    const out = this.scopeBuf;
    this.scopeMixVal = 0;
    const { samples, sampleRate } = this.features;
    if (!samples || !sampleRate) { out.fill(0); return out; }
    const win = Math.max(n, Math.round((sampleRate * ms) / 1000));
    let start = Math.round((src / this.features.fps) * sampleRate);
    // Trigger on a rising zero crossing so the trace holds still like a real scope
    const searchEnd = Math.min(samples.length - win - 1, start + Math.round(win / 2));
    for (let i = start; i < searchEnd; i++) {
      if (samples[i] <= 0 && samples[i + 1] > 0) { start = i; break; }
    }
    start = Math.max(0, Math.min(samples.length - win - 1, start));

    // Low-passed (or raw) signal from `start`, long enough for averaging
    const avgSpan = clean > 0 && lowpassHz > 0 ? Math.round(sampleRate * 0.16) : 0;
    const maxLag = Math.round(sampleRate / 45);
    const acfSpan = avgSpan ? Math.round(sampleRate * 0.12) + maxLag + 16 : 0;
    const len = Math.max(0, Math.min(samples.length - start, Math.max(win, avgSpan + maxLag, acfSpan) + 2));
    if (this.scopeSig.length < len) this.scopeSig = new Float32Array(len);
    const y = this.scopeSig;
    if (lowpassHz > 0) {
      // One-pole low-pass (two passes) so scope figures draw smooth curves
      const a = 1 - Math.exp((-2 * Math.PI * lowpassHz) / sampleRate);
      const pre = Math.min(start, 512);
      let y1 = 0, y2 = 0;
      for (let j = start - pre; j < start + len; j++) {
        y1 += a * ((samples[j] || 0) - y1);
        y2 += a * (y1 - y2);
        if (j >= start) y[j - start] = y2;
      }
    } else {
      for (let j = 0; j < len; j++) y[j] = samples[start + j] || 0;
    }
    const at = (t: number) => {
      const i = Math.floor(t), f = t - i;
      return i + 1 < len ? y[i] + (y[i + 1] - y[i]) * f : y[Math.min(i, len - 1)] || 0;
    };

    // Averaging mode
    let w = 0, period = 0;
    if (avgSpan > 0 && len >= avgSpan + maxLag) {
      const dec = Math.max(1, Math.round(sampleRate / 5500));
      const W = Math.floor(Math.round(sampleRate * 0.12) / dec);
      const lo = Math.max(2, Math.floor(sampleRate / 400 / dec)), hi = Math.floor(maxLag / dec);
      if ((W + hi) * dec < len) {
        let e0 = 0;
        for (let i = 0; i < W; i++) e0 += y[i * dec] * y[i * dec];
        const acf = new Float32Array(hi + 2);
        let best = 0, bestLag = 0;
        for (let l = lo - 1; l <= hi + 1; l++) {
          let c = 0, el = 0;
          for (let i = 0; i < W; i++) {
            const v = y[(i + l) * dec];
            c += y[i * dec] * v;
            el += v * v;
          }
          acf[l] = e0 > 1e-12 && el > 1e-12 ? c / Math.sqrt(e0 * el) : 0;
        }
        for (let l = lo; l <= hi; l++) {
          if (acf[l] > best && acf[l] >= acf[l - 1] && acf[l] >= acf[l + 1]) { best = acf[l]; bestLag = l; }
        }
        if (bestLag) {
          const d = acf[bestLag - 1] - 2 * acf[bestLag] + acf[bestLag + 1];
          const off = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (acf[bestLag - 1] - acf[bestLag + 1])) / d)) : 0;
          period = (bestLag + off) * dec;
          // Fully periodic (r >~ 0.92) -> untouched; noisy (r <~ 0.6) -> averaged
          const x = Math.max(0, Math.min(1, (0.92 - best) / (0.92 - 0.6)));
          w = clean * x * x * (3 - 2 * x);
        }
      }
    }
    this.scopeMixVal = w;
    const P = Math.ceil(period);
    if (w > 0 && P > 1) {
      const K = Math.max(1, Math.floor(avgSpan / period));
      if (this.scopeCyc.length < P) this.scopeCyc = new Float32Array(P);
      const cyc = this.scopeCyc;
      for (let j = 0; j < P; j++) {
        const ph = (j / P) * period;
        let acc = 0;
        for (let k = 0; k < K; k++) acc += at(ph + k * period);
        cyc[j] = acc / K;
      }
      const cycAt = (t: number) => {
        const u = ((t % period) / period) * P;
        const i = Math.floor(u), f = u - i;
        return cyc[i % P] + (cyc[(i + 1) % P] - cyc[i % P]) * f;
      };
      for (let i = 0; i < n; i++) {
        const t = (i / n) * win;
        out[i] = (1 - w) * at(t) + w * cycAt(t);
      }
    } else {
      for (let i = 0; i < n; i++) out[i] = at(Math.floor((i / n) * win));
    }
    let peak = 0;
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(out[i]));
    // Auto-gain, but keep quiet passages visibly smaller than loud ones
    const gain = (0.55 + 0.45 * (this.features.rms[src] || 0)) / Math.max(0.05, peak);
    for (let i = 0; i < n; i++) out[i] *= gain;
    return out;
  }

  private makeState(frame: number, bands: Float32Array): FrameState {
    const src = this.sourceFrame(frame);
    const f0 = this.sourceFrame(0);
    const t = frame / this.features.fps;
    const time = this.cfg.clipStart + t;
    const clipEnd = this.cfg.clipStart + this.cfg.clipLength;
    let level = 0;
    for (let i = 0; i < bands.length; i++) level += bands[i];
    level /= bands.length;
    const fc = this.features.frameCount;
    const kicks = src >= f0 ? this.beatArr[src] - this.beatArr[f0] : this.beatArr[src] + (this.beatArr[fc - 1] - this.beatArr[f0]);
    const grid = this.features.beatGrid;
    const bp = this.beatPos(src), bp0 = this.beatPos(f0);
    const conf = bp && bp0 ? grid!.confidence : 0;
    let beatInfo: Pick<FrameState, 'beat' | 'beatPhase' | 'beatInBar' | 'beatPulse' | 'beatConf' | 'bpm'>;
    if (bp && bp0) {
      const beat = bp.pos - Math.floor(bp0.pos);
      const gridPulse = Math.exp(-bp.phase * bp.period * 9); // ~110ms decay, locked to the grid
      beatInfo = {
        beat: beat < 0 ? beat + (fc / this.features.fps) / bp.period : beat, // demo loop wrap
        beatPhase: bp.phase,
        beatInBar: (((bp.idx - grid!.downbeat) % 4) + 4) % 4,
        beatPulse: conf * gridPulse + (1 - conf) * this.pulse,
        beatConf: conf,
        bpm: grid!.bpm,
      };
    } else {
      // No grid: count kicks, use the kick envelope as the phase
      beatInfo = { beat: kicks + Math.min(0.999, 1 - this.pulse), beatPhase: Math.min(0.999, 1 - this.pulse), beatInBar: kicks % 4, beatPulse: this.pulse, beatConf: 0, bpm: 0 };
    }
    return {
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
      overviewHi: this.overviewHi,
      title: this.cfg.title,
      subtitle: this.cfg.subtitle,
      drive: src >= f0 ? this.driveArr[src] - this.driveArr[f0] : this.driveArr[src] + (this.driveArr[fc - 1] - this.driveArr[f0]),
      kicks,
      ...beatInfo,
      history: (ago: number) => this.features.bands[Math.max(0, src - Math.max(0, Math.round(ago)))],
      scope: (n: number, ms = 40, lowpassHz = 0, clean = 0) => this.scope(src, n, ms, lowpassHz, clean),
      scopeMix: () => this.scopeMixVal,
      memory: this.mem ? this.mem[0] : null,
    };
  }

  /** Advance smoothing and, for fx templates, the feedback buffer by one frame. */
  private advance(frame: number): FrameState {
    const bands = this.step(frame);
    const state = this.makeState(frame, bands);
    const tpl = this.cfg.template;
    if (tpl.fx && this.mem) {
      // Ping-pong: draw the new frame into the back buffer, reading the front
      const [front, back] = this.mem;
      const g = back.getContext('2d')!;
      g.save();
      tpl.fx(new Kit(g, this.cfg.width, this.cfg.height, this.cfg.accent, this.cfg.art, this.blurred, this.cfg.title), state, front, this.sim);
      g.restore();
      this.mem = [back, front];
      state.memory = back;
    }
    return state;
  }

  render(ctx: CanvasRenderingContext2D, clipFrame: number): void {
    const frame = Math.max(0, Math.min(this.frameCount - 1, clipFrame));
    this.ensureBlur();
    this.ensureOverview();
    const hadMem = !!this.mem;
    const mem = this.ensureMemory();
    let state: FrameState;
    if (frame === this.lastFrame && this.lastState && (hadMem || !mem)) {
      state = this.lastState; // repaint the same frame without advancing state
    } else if (frame > this.lastFrame && frame - this.lastFrame <= CATCHUP_FRAMES && (hadMem || !mem)) {
      for (let f = this.lastFrame + 1; f < frame; f++) {
        if (this.exact || !mem) this.advance(f);
        else this.step(f); // preview: keep smoothing in step, skip the costly simulation
      }
      state = this.advance(frame);
    } else {
      // Seeking: rebuild smoothing (and feedback) state from the frames just
      // before, so a seek shows the same image the sequential export produces.
      this.resetState();
      this.clearMemory();
      const warm = mem ? (this.cfg.template.warmup ?? FX_WARMUP_FRAMES) : WARMUP_FRAMES;
      const simFrames = this.exact || !mem ? warm : Math.min(warm, 12);
      for (let f = Math.max(0, frame - Math.max(warm, WARMUP_FRAMES)); f < frame; f++) {
        if (frame - f <= simFrames) this.advance(f);
        else this.step(f);
      }
      state = this.advance(frame);
    }
    this.lastFrame = frame;
    this.lastState = state;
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
