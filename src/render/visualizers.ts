/**
 * "Visualizer" templates: full-frame, Winamp/MilkDrop-flavoured visuals for
 * beat-driven music. Same contract as templates.ts; a few use the optional
 * fx() feedback pass, which the engine warms up on seek so preview == export.
 *
 * Motion that should speed up with the music uses s.drive (an energy-weighted
 * clock) rather than accumulating state, so any frame can be rendered alone.
 */

import { adjust, hueOf } from './color';
import type { Kit } from './kit';
import type { FrameState, Template } from './templates';

const TAU = Math.PI * 2;
const FPS = 30;

function hsl(h: number, s: number, l: number, a = 1): string {
  return `hsla(${((h % 360) + 360) % 360}, ${s}%, ${l}%, ${a})`;
}

function fract(x: number): number {
  return x - Math.floor(x);
}

/** Cheap deterministic hash noise in 0-1. */
function hash(x: number, y: number): number {
  return fract(Math.sin(x * 12.9898 + y * 78.233) * 43758.5453);
}

/** Title (and subtitle) centred near the bottom, captions above them. */
function footer(k: Kit, s: FrameState, opts: { scrim?: boolean; lift?: number } = {}) {
  const { W, H, u } = k;
  const pad = 64 * u;
  const maxWidth = W - pad * 2;
  const tOpts = { size: 54 * u, font: 'display' as const, weight: 700, maxLines: 2, maxWidth };
  const th = k.textHeight(s.title, tOpts);
  const sh = s.subtitle ? 44 * u : 0;
  const y = H - pad - th - sh - (k.portrait ? 120 * u : 0) - (opts.lift ?? 0);
  if (opts.scrim) k.scrim(0.5, 0.85);
  if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, y - 36 * u, { size: 48 * u, weight: 700, maxLines: 2, anchor: 'bottom' });
  k.text(s.title, W / 2, y, tOpts);
  k.text(s.subtitle, W / 2, y + th + 6 * u, { size: 32 * u, weight: 500, alpha: 0.8, maxWidth });
}

function vignette(k: Kit, strength = 0.7) {
  const { ctx, W, H } = k;
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.hypot(W, H) / 2);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, `rgba(0,0,0,${strength})`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

// Starfield: fixed seeded stars; position is a pure function of s.drive.
const STAR_COUNT = 520;
const STARS = (() => {
  let seed = 1234567;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  return Array.from({ length: STAR_COUNT }, () => ({
    a: rand() * TAU,
    z: rand(),
    band: Math.floor(rand() * 26),
    speed: 0.6 + rand() * 0.8,
    size: 0.6 + rand() * 1.4,
    white: rand() < 0.45,
  }));
})();

// Generated stand-in for the kaleidoscope when there's no artwork.
let fallbackTile: { key: string; canvas: HTMLCanvasElement } | null = null;
function kaleidoSource(k: Kit): CanvasImageSource {
  if (k.art) return k.art;
  if (fallbackTile?.key === k.accent) return fallbackTile.canvas;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  const base = hueOf(k.accent);
  const bg = g.createLinearGradient(0, 0, 512, 512);
  bg.addColorStop(0, hsl(base - 40, 70, 18));
  bg.addColorStop(1, hsl(base + 40, 70, 30));
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 46; i++) {
    const x = hash(i, 1) * 512, y = hash(i, 2) * 512, r = 10 + hash(i, 3) * 90;
    g.fillStyle = hsl(base + (hash(i, 4) - 0.5) * 140, 85, 45 + hash(i, 5) * 30, 0.55);
    g.beginPath();
    if (i % 3 === 0) g.rect(x - r / 2, y - r / 6, r, r / 3);
    else g.arc(x, y, r / 2, 0, TAU);
    g.fill();
  }
  fallbackTile = { key: k.accent, canvas: c };
  return c;
}


// Seeded gradient noise (port of the viz-dev.html curl-noise helper, but with
// a fixed permutation so every render of a frame is identical).
const Noise = (() => {
  const perm = new Uint8Array(512);
  const base = new Uint8Array(256);
  for (let i = 0; i < 256; i++) base[i] = i;
  let seed = 9001;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 255; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); const t = base[i]; base[i] = base[j]; base[j] = t; }
  for (let i = 0; i < 512; i++) perm[i] = base[i & 255];
  const fade = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const grad = (h: number, x: number, y: number) => {
    const g = h & 7, u = g < 4 ? x : y, w = g < 4 ? y : x;
    return ((g & 1) ? -u : u) + ((g & 2) ? -2 * w : 2 * w);
  };
  return (x: number, y: number) => {
    const X = Math.floor(x) & 255, Y = Math.floor(y) & 255;
    x -= Math.floor(x); y -= Math.floor(y);
    const u = fade(x), w = fade(y);
    const A = perm[X] + Y, B = perm[X + 1] + Y;
    return lerp(lerp(grad(perm[A], x, y), grad(perm[B], x - 1, y), u),
      lerp(grad(perm[A + 1], x, y - 1), grad(perm[B + 1], x - 1, y - 1), u), w);
  };
})();

function bandAvg(b: Float32Array, from: number, to: number): number {
  const a = Math.floor(from * b.length), z = Math.max(a + 1, Math.floor(to * b.length));
  let sum = 0;
  for (let i = a; i < z; i++) sum += b[i];
  return sum / (z - a);
}

const FLOW_LIFE = 36; // frames a particle lives before respawning

export const VISUALIZERS: Template[] = [
  {
    // The original SkyWave idea, revived: the whole clip as one waveform, a
    // soft glow sweeping across instead of a hard playhead, now beat-reactive.
    id: 'timeline',
    name: 'Timeline',
    persona: 'visual',
    blurb: 'The whole clip as a waveform, with a glow that sweeps across on the beat.',
    aspect: '1:1',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u, ctx } = k;
      if (k.art) k.blurredArt(s.beatPulse * 0.2);
      else k.gradient(adjust(k.accent, { l: 0.14 }), '#050507');
      const pad = 72 * u;
      let y = pad + (k.portrait ? 110 * u : 0);
      y += k.text(s.title, pad, y, { size: 78 * u, font: 'display', weight: 800, align: 'left', maxLines: 2, maxWidth: W - pad * 2 });
      k.text(s.subtitle, pad, y + 8 * u, { size: 36 * u, weight: 500, align: 'left', alpha: 0.8, maxWidth: W - pad * 2 });

      const ov = s.overviewHi;
      const n = ov.length;
      const x0 = pad, w = W - pad * 2, bw = w / n;
      const cy = k.portrait ? H * 0.54 : H / k.W > 1.1 ? H * 0.6 : H * 0.62;
      const maxH = k.portrait ? W * 0.62 : Math.min(H * 0.32, W * 0.44);
      const px = x0 + s.progress * w;
      const glowW = 110 * u;

      // Glow pool behind the play position
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(px, cy, 0, px, cy, maxH * 0.95);
      g.addColorStop(0, adjust(k.accent, { l: 0.6 }));
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.18 + 0.4 * s.pulse;
      ctx.fillStyle = g;
      ctx.fillRect(px - maxH, cy - maxH, maxH * 2, maxH * 2);
      ctx.restore();

      const nb = Math.floor(s.bands.length * 0.8);
      for (let i = 0; i < n; i++) {
        const x = x0 + i * bw;
        const d = (x + bw / 2 - px) / glowW;
        const near = Math.exp(-d * d);
        const live = s.bands[(i * 5) % nb];
        const v = Math.max(0.05, ov[i]);
        const h = maxH * v * (1 + near * (0.15 + 0.9 * live));
        const played = x + bw / 2 <= px;
        ctx.fillStyle = played ? k.accent : 'rgba(255,255,255,0.32)';
        const bwDraw = bw * 0.62, bx = x + (bw - bwDraw) / 2;
        ctx.beginPath();
        ctx.roundRect(bx, cy - h / 2, bwDraw, h / 2, bwDraw / 2);
        ctx.fill();
        ctx.globalAlpha = 0.45;
        ctx.beginPath();
        ctx.roundRect(bx, cy + 3 * u, bwDraw, h / 2 * 0.8, bwDraw / 2);
        ctx.fill();
        ctx.globalAlpha = 1;
        if (near > 0.04) {
          // brighten bars in the glow, like the original play-area glow
          ctx.fillStyle = `rgba(255,255,255,${near * 0.75})`;
          ctx.beginPath();
          ctx.roundRect(bx, cy - h / 2, bwDraw, h / 2, bwDraw / 2);
          ctx.fill();
        }
      }
      if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, cy - maxH / 2 - 50 * u, { size: 46 * u, weight: 700, maxLines: 2, anchor: 'bottom' });
    },
  },
  {
    // MilkDrop-style feedback: each frame re-draws the last one slightly
    // zoomed and swirled, then a fresh circular scope on top -> a tunnel of
    // trails whose speed and colour follow the music.
    id: 'afterglow',
    name: 'Afterglow',
    persona: 'visual',
    blurb: 'A feedback tunnel of scope trails that surge on every kick.',
    aspect: '1:1',
    captions: 'optional',
    fx(k, s, prev) {
      const { W, H, u, ctx: g } = k;
      const cx = W / 2, cy = H / 2;
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      const zoom = 1.022 + 0.06 * s.pulse + 0.015 * s.energy;
      const rot = 0.014 * Math.sin(s.drive * 0.35) + 0.003;
      g.save();
      g.globalAlpha = 0.88;
      g.translate(cx, cy);
      g.rotate(rot);
      g.scale(zoom, zoom);
      g.drawImage(prev, -cx, -cy);
      g.restore();

      const hue = hueOf(k.accent) + 30 * Math.sin(s.drive * 0.22);
      const N = 220;
      const wave = s.scope(N, 32, 900);
      const r = k.short * (0.15 + 0.05 * s.pulse);
      const amp = k.short * 0.06 * (0.5 + s.energy);
      g.globalCompositeOperation = 'lighter';
      g.lineJoin = 'round';
      g.lineWidth = (3 + 4 * s.pulse) * u;
      g.strokeStyle = hsl(hue, 90, 58, 0.95);
      g.beginPath();
      for (let i = 0; i <= N; i++) {
        const a = (i / N) * TAU + s.drive * 0.4;
        const rr = r + wave[i % N] * amp;
        const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr;
        if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      // Treble sparks fly off the ring
      const nb = s.bands.length;
      for (let j = 0; j < 8; j++) {
        const v = s.bands[Math.floor(nb * 0.55) + (j % Math.floor(nb * 0.4))];
        if (v < 0.45) continue;
        const a = (j / 8) * TAU + s.drive * 0.9;
        g.fillStyle = hsl(hue + 40, 90, 75, v);
        g.beginPath();
        g.arc(cx + Math.cos(a) * r * 1.5, cy + Math.sin(a) * r * 1.5, (3 + 6 * v) * u, 0, TAU);
        g.fill();
      }
      g.globalCompositeOperation = 'source-over';
    },
    draw(k, s) {
      const { W, H, ctx } = k;
      k.solid('#000');
      if (s.memory) ctx.drawImage(s.memory, 0, 0, W, H);
      if (k.art) k.artTile(W / 2, H / 2, k.short * 0.17 * (1 + 0.06 * s.pulse), { circle: true });
      vignette(k, 0.6);
      footer(k, s);
    },
  },
  {
    // Phosphor oscilloscope: a phase-space figure of the waveform (sample vs.
    // a slightly delayed sample) with CRT persistence, graticule and scanlines.
    id: 'oscilloscope',
    name: 'Oscilloscope',
    persona: 'visual',
    blurb: 'A glowing CRT scope tracing the actual waveform.',
    aspect: '1:1',
    captions: 'optional',
    fx(k, s, prev) {
      const { W, H, u, ctx: g } = k;
      g.fillStyle = '#000';
      g.fillRect(0, 0, W, H);
      // Busy mixes get scope averaging (a clean, morphing loop) and a shorter
      // phosphor trail so successive shapes don't pile up into a scribble.
      const N = 700, D = 26;
      const wave = Float32Array.from(s.scope(N + D, 48, 320, 1));
      g.globalAlpha = 0.74 - 0.24 * s.scopeMix();
      g.drawImage(prev, 0, 0);
      g.globalAlpha = 1;
      const cx = W / 2, cy = k.portrait ? H * 0.44 : H * 0.46;
      const R = k.short * 0.3 * (1 + 0.08 * s.pulse);
      const hue = hueOf(k.accent);
      const trace = () => {
        g.beginPath();
        for (let i = 0; i < N; i++) {
          const a = wave[i], b = wave[i + D];
          const x = cx + (a - b) * R * 1.1;
          const y = cy - (a + b) * R * 0.5;
          if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
        }
        g.stroke();
      };
      g.globalCompositeOperation = 'lighter';
      g.lineJoin = 'round';
      g.strokeStyle = hsl(hue, 90, 55, 0.22 + 0.2 * s.pulse);
      g.lineWidth = 9 * u;
      trace();
      g.strokeStyle = hsl(hue, 70, 78, 0.85);
      g.lineWidth = 2.2 * u;
      trace();
      g.globalCompositeOperation = 'source-over';
    },
    draw(k, s) {
      const { W, H, u, ctx } = k;
      k.solid(adjust(k.accent, { l: 0.05, s: 0.4 }));
      const cx = W / 2, cy = k.portrait ? H * 0.44 : H * 0.46;
      const side = k.short * 0.86, half = side / 2;
      // Graticule
      ctx.save();
      ctx.strokeStyle = 'rgba(255,255,255,0.07)';
      ctx.lineWidth = 1.5 * u;
      for (let i = 0; i <= 8; i++) {
        const o = -half + (i / 8) * side;
        ctx.beginPath(); ctx.moveTo(cx + o, cy - half); ctx.lineTo(cx + o, cy + half); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - half, cy + o); ctx.lineTo(cx + half, cy + o); ctx.stroke();
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      for (let i = 0; i <= 40; i++) {
        const o = -half + (i / 40) * side, t = i % 5 === 0 ? 10 * u : 5 * u;
        ctx.beginPath(); ctx.moveTo(cx + o, cy - t); ctx.lineTo(cx + o, cy + t); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(cx - t, cy + o); ctx.lineTo(cx + t, cy + o); ctx.stroke();
      }
      ctx.restore();
      if (s.memory) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(s.memory, 0, 0, W, H);
        ctx.restore();
      }
      // Scanlines
      ctx.fillStyle = 'rgba(0,0,0,0.22)';
      const step = 4 * u;
      for (let y = 0; y < H; y += step) ctx.fillRect(0, y, W, step * 0.4);
      vignette(k, 0.75);
      footer(k, s);
    },
  },
  {
    // Starfield warp. Stateless: star depth = fract(seed - drive), so speed
    // follows loudness and every kick throws you forward.
    id: 'hyperspace',
    name: 'Hyperspace',
    persona: 'visual',
    blurb: 'A starfield warp that surges forward with every kick.',
    aspect: '9:16',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u, ctx } = k;
      const cx = W / 2, cy = k.portrait ? H * 0.42 : H * 0.44;
      k.solid('#03030a');
      ctx.save();
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, k.short * 0.7);
      glow.addColorStop(0, adjust(k.accent, { l: 0.35 }));
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.25 + 0.45 * s.pulse;
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();

      const hue = hueOf(k.accent);
      const travel = s.drive * 0.5;
      const streak = 0.012 + 0.05 * s.energy + 0.14 * s.pulse;
      const focal = k.short * 0.05;
      const maxR = Math.hypot(W, H) * 0.6;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.lineCap = 'round';
      for (const st of STARS) {
        const z = 0.04 + fract(st.z - travel * st.speed) * 0.96;
        const r1 = focal / z, r2 = focal / (z + streak);
        if (r2 > maxR) continue;
        const v = s.bands[st.band] ?? 0;
        const alpha = Math.min(1, (1 - z) * 1.3) * (0.35 + 0.65 * v);
        ctx.strokeStyle = st.white ? `rgba(255,255,255,${alpha})` : hsl(hue + (st.band - 13) * 2.5, 85, 68, alpha);
        ctx.lineWidth = st.size * (1 + 3 * (1 - z)) * u;
        const c = Math.cos(st.a), sn = Math.sin(st.a);
        ctx.beginPath();
        ctx.moveTo(cx + c * r2, cy + sn * r2);
        ctx.lineTo(cx + c * r1, cy + sn * r1);
        ctx.stroke();
      }
      ctx.restore();

      const art = k.short * (k.portrait ? 0.36 : 0.3);
      k.radial(s.bands, cx, cy, art / 2 + 16 * u, 90 * u, 96, 0.9);
      k.artTile(cx, cy, art * (1 + 0.04 * s.pulse), { circle: true });
      footer(k, s);
    },
  },
  {
    // Kaleidoscope of the artwork: mirrored wedges that turn with the music
    // and punch in on kicks.
    id: 'kaleidoscope',
    name: 'Kaleidoscope',
    persona: 'visual',
    blurb: 'Your artwork, mirrored and turning with the music.',
    aspect: '1:1',
    captions: 'optional',
    draw(k, s) {
      const { W, H, ctx } = k;
      const cx = W / 2, cy = H / 2;
      const R = Math.hypot(W, H) / 2 + 4;
      const segs = 10, wedge = TAU / segs;
      const src = kaleidoSource(k);
      const { w, h } = k.size(src);
      const S = Math.min(w, h);
      // Turns steadily with the music, and clicks round a notch on each beat
      const notch = Math.floor(s.beat) - 1 + (1 - Math.pow(1 - Math.min(1, s.beatPhase * 4), 3));
      const rot = s.drive * 0.08 + notch * wedge * 0.25;
      const zoom = (R / (S * 0.4)) * (1 + 0.1 * s.pulse);
      const pan = s.drive * 0.16;
      const ox = w / 2 + Math.cos(pan) * S * 0.08;
      const oy = h / 2 + Math.sin(pan * 1.3) * S * 0.08;
      k.solid('#000');
      for (let i = 0; i < segs; i++) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(i * wedge + rot);
        if (i % 2) ctx.scale(1, -1);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.arc(0, 0, R, -wedge / 2 - 0.004, wedge / 2 + 0.004);
        ctx.closePath();
        ctx.clip();
        ctx.rotate(-s.drive * 0.05);
        ctx.scale(zoom, zoom);
        ctx.drawImage(src, -ox, -oy);
        ctx.restore();
      }
      ctx.fillStyle = 'rgba(0,0,0,0.25)';
      ctx.fillRect(0, 0, W, H);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, k.short * 0.5);
      g.addColorStop(0, `rgba(255,255,255,${0.35 * s.pulse})`);
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
      vignette(k, 0.65);
      footer(k, s, { scrim: true });
    },
  },
  {
    // Stacked spectra receding into the distance: the last couple of seconds
    // of the track drawn as a mountain range, newest in front.
    id: 'ridgeline',
    name: 'Ridgeline',
    persona: 'visual',
    blurb: 'The last few seconds of sound as a moving mountain range.',
    aspect: '4:5',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u, ctx } = k;
      const bg = '#07070a';
      k.solid(bg);
      const pad = 72 * u;
      let y = pad + (k.portrait ? 110 * u : 0);
      const tOpts = { size: 64 * u, font: 'display' as const, weight: 800, maxLines: 2, maxWidth: W - pad * 2 };
      y += k.text(s.title, W / 2, y, tOpts);
      y += k.text(s.subtitle, W / 2, y + 6 * u, { size: 32 * u, weight: 500, alpha: 0.75 });

      const rows = 32, spacing = 2;
      const frame = Math.round(s.t * FPS);
      const phase = frame % spacing;
      const top = y + 120 * u;
      const bottom = H - (s.hasCaptions ? 230 * u : 110 * u) - (k.portrait ? 100 * u : 0);
      const gap = (bottom - top) / rows;
      const P = 56;
      const nb = s.bands.length;
      ctx.lineJoin = 'round';
      for (let r = rows; r >= 0; r--) {
        const ago = r * spacing + phase;
        const ry = bottom - (r + phase / spacing) * gap;
        const bands = r === 0 ? s.bands : s.history(ago);
        const depth = r / rows;
        const rw = (W - pad * 2) * (1 - depth * 0.22);
        const x0 = (W - rw) / 2;
        const rowFrame = frame - ago;
        const pts: number[] = [];
        for (let p = 0; p < P; p++) {
          const t = p / (P - 1);
          const c = Math.abs(t - 0.5) * 2;
          const env = Math.max(0, 1 - Math.pow(c / 0.82, 3));
          const bf = c * (nb - 1) * 0.75, bi = Math.floor(bf);
          const raw = bands[bi] + (bands[Math.min(nb - 1, bi + 1)] - bands[bi]) * (bf - bi);
          const v = Math.max(0, (raw - 0.2) / 0.8);
          const jitter = 0.8 + 0.4 * hash(p, rowFrame);
          const hgt = Math.min(ry - top + gap * 2, gap * 7 * env * Math.pow(v, 1.4) * jitter);
          pts.push(x0 + t * rw, ry - hgt);
        }
        const line = () => {
          ctx.beginPath();
          for (let i = 0; i < pts.length; i += 2) {
            if (i === 0) ctx.moveTo(pts[i], pts[i + 1]); else ctx.lineTo(pts[i], pts[i + 1]);
          }
        };
        // Fill below with the background so nearer ridges hide farther ones
        line();
        ctx.lineTo(x0 + rw, ry + gap * 2);
        ctx.lineTo(x0, ry + gap * 2);
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();
        line();
        ctx.strokeStyle = r === 0 ? k.accent : `rgba(255,255,255,${0.15 + 0.75 * (1 - depth)})`;
        ctx.lineWidth = (r === 0 ? 4 : 2.4) * u;
        ctx.stroke();
      }
      ctx.fillStyle = bg;
      ctx.fillRect(0, bottom + gap * 2, W, H);
      if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, bottom + 70 * u, { size: 46 * u, weight: 700, maxLines: 2 });
      k.progressBar(s.progress);
    },
  },
  {
    // Flow Field (from viz-dev.html): thousands of particles riding a curl-noise
    // current. Loudness sets the speed, bass widens the swirls, treble makes
    // finer eddies, and each beat sends a ripple through the water.
    // Deterministic: seeded spawns + fixed lifetimes, so any frame is exact
    // after `warmup` frames of simulation.
    id: 'flowfield',
    name: 'Flow Field',
    persona: 'visual',
    blurb: 'Silky currents of light that surge with loudness and ripple on the beat.',
    aspect: '9:16',
    captions: 'optional',
    warmup: FLOW_LIFE + 45,
    fx(k, s, prev, sim) {
      const { W, H, ctx: g } = k;
      const SC = W / 360; // the harness was tuned at 360px wide
      const count = Math.min(4500, Math.round(3500 * (W * H) / (360 * 640) / 8));
      if (!sim.ps || sim.count !== count) {
        sim.ps = new Float32Array(count * 4);
        sim.birth = new Int32Array(count).fill(-1);
        sim.count = count;
      }
      const ps = sim.ps as Float32Array, birth = sim.birth as Int32Array;
      const frame = Math.round(s.t * FPS);

      // Trails: previous frame, faded (transparent canvas so it sits on any background)
      g.clearRect(0, 0, W, H);
      g.globalAlpha = 0.9 - 0.04 * s.energy;
      g.drawImage(prev, 0, 0);
      g.globalAlpha = 1;

      // Raw bands over a fixed 3-frame window (not the smoothed s.bands): the flow
      // is chaotic, so its inputs must be exactly reproducible after a seek.
      let bass = 0, treble = 0;
      for (let a = 0; a < 3; a++) { const h = s.history(a); bass += bandAvg(h, 0, 0.25) / 3; treble += bandAvg(h, 0.6, 1) / 3; }
      const scale = (2.2 * 0.004 + treble * 0.004) / SC;
      const speed = (1.2 + s.energy * 3.5) * SC;
      const drift = s.drive * 0.05;
      const swirl = 1 + bass * 1.5;
      // Beat ripple from a point chosen per beat (hashed, so it's repeatable)
      const bi = Math.floor(s.beat);
      const rx = W * (0.3 + 0.4 * hash(bi, 11)), ry = H * (0.3 + 0.4 * hash(bi, 12));
      const ripple = s.beatPulse * 2.5;

      g.globalCompositeOperation = 'lighter';
      g.lineCap = 'round';
      g.lineWidth = (0.6 + bass * 1.4) * SC;
      const hue = hueOf(k.accent) + 50 * (treble - 0.4) + 20 * Math.sin(s.drive * 0.1);
      g.strokeStyle = hsl(hue, 90, 55 + s.beatPulse * 25, 0.9);
      g.beginPath();
      for (let i = 0; i < count; i++) {
        // Respawn on a fixed schedule, at a seeded position
        const offset = Math.floor(hash(i, 1) * FLOW_LIFE);
        const b = Math.floor((frame + offset) / FLOW_LIFE);
        const o = i * 4;
        if (birth[i] !== b) {
          birth[i] = b;
          ps[o] = hash(i, b * 2 + 7) * W;
          ps[o + 1] = hash(i, b * 2 + 8) * H;
          ps[o + 2] = 0; ps[o + 3] = 0;
          continue; // start drawing next frame
        }
        let x = ps[o], y = ps[o + 1], vx = ps[o + 2], vy = ps[o + 3];
        for (let sub = 0; sub < 2; sub++) { // harness ran at 60fps; we run at 30
          const e = 1.5 * SC;
          const n1 = Noise(x * scale + drift, y * scale * swirl);
          const nx = Noise((x + e) * scale + drift, y * scale * swirl) - n1;
          const ny = Noise(x * scale + drift, (y + e) * scale * swirl) - n1;
          let ax = ny, ay = -nx;
          if (ripple > 0.01) {
            const dx = (x - rx) / SC, dy = (y - ry) / SC;
            const kk = ripple * 4000 / (dx * dx + dy * dy + 1) * 0.0006;
            ax += dx * kk; ay += dy * kk;
          }
          vx = vx * 0.82 + ax * speed;
          vy = vy * 0.82 + ay * speed;
          const px = x, py = y;
          x += vx; y += vy;
          if (x < 0) x += W; else if (x >= W) x -= W;
          if (y < 0) y += H; else if (y >= H) y -= H;
          if (Math.abs(x - px) < 40 * SC && Math.abs(y - py) < 40 * SC) { g.moveTo(px, py); g.lineTo(x, y); }
        }
        ps[o] = x; ps[o + 1] = y; ps[o + 2] = vx; ps[o + 3] = vy;
      }
      g.stroke();
      g.globalCompositeOperation = 'source-over';
    },
    draw(k, s) {
      const { W, H, ctx } = k;
      if (k.art) k.blurredArt(s.beatPulse * 0.3);
      else k.gradient(adjust(k.accent, { l: 0.08 }), '#030306');
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(0, 0, W, H);
      if (s.memory) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        ctx.drawImage(s.memory, 0, 0, W, H);
        ctx.restore();
      }
      footer(k, s, { scrim: true });
    },
  },
  {
    // Raindrops (from viz-dev.html): an even grid of sparks that steps down one
    // row per beat and swings left/right on alternate beats, flaring on hits.
    // Stateless: the grid offset is a function of the beat position.
    id: 'raindrops',
    name: 'Raindrops',
    persona: 'visual',
    blurb: 'A grid of sparks that steps down one row on every beat.',
    aspect: '9:16',
    captions: 'optional',
    draw(k, s) {
      const { W, H, ctx } = k;
      k.solid('#040409');
      const SC = W / 360;
      const cols = 4;
      const colSp = W / cols;
      const rows = Math.max(2, Math.round(H / colSp));
      const rowSp = H / rows;
      const period = rows * rowSp;
      const snap = 0.3;
      // Ease after each beat: fraction of the step completed (snap per 60fps frame in the harness)
      const ease = (ph: number) => 1 - Math.pow(1 - snap, ph * 60 * (60 / Math.max(60, s.bpm || 120)));
      const bi = Math.floor(s.beat), e = ease(s.beatPhase);
      const scroll = (bi - 1 + e) * rowSp + s.drive * 6 * SC; // one row per beat + slow drift
      const sidePrev = bi % 2 === 0 ? 1 : -1, side = -sidePrev;
      const sway = colSp * 0.33 * (sidePrev + (side - sidePrev) * e);
      const level = Math.min(1, (bandAvg(s.bands, 0, 0.25) * 0.5 + bandAvg(s.bands, 0.25, 0.6) * 0.4 + bandAvg(s.bands, 0.6, 1) * 0.55) * 1.8);
      const hueLow = hueOf(k.accent) - 60, hueHot = hueOf(k.accent) + 20;
      const baseHue = hueLow + (hueHot - hueLow) * Math.min(1, level);
      const downbeat = s.beatInBar === 0 ? s.beatPulse : 0;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      let i = 0;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++, i++) {
          const band = i % s.bands.length;
          let y = ((r + 0.5) * rowSp + scroll) % period;
          if (y < 0) y += period;
          const x = (c + 0.5) * colSp + sway;
          const bandE = s.bands[band];
          const tw = 0.25 * (0.5 + 0.5 * Math.sin(s.t * 2.4 + i * 0.61803 * TAU));
          const flash = 0.6 * (s.beatPulse * 0.6 + downbeat * 0.8);
          const bright = Math.min(1, 0.04 + level * 0.7 + bandE * 0.3 + tw + flash);
          if (bright < 0.015) continue;
          const rad = 2.2 * SC * (1 + bandE * 1.5 + flash * 2.5);
          const hue = baseHue + bandE * 30;
          // soft halo, spark, glint
          const halo = ctx.createRadialGradient(x, y, 0, x, y, rad * 4);
          halo.addColorStop(0, hsl(hue, 95, 60, bright * 0.35));
          halo.addColorStop(1, hsl(hue, 95, 60, 0));
          ctx.fillStyle = halo;
          ctx.fillRect(x - rad * 4, y - rad * 4, rad * 8, rad * 8);
          ctx.fillStyle = hsl(hue, 95, 45 + bright * 45, bright);
          ctx.beginPath(); ctx.arc(x, y, rad, 0, TAU); ctx.fill();
          if (flash > 0.3 || bright > 0.8) {
            ctx.fillStyle = hsl(hue, 60, 95, bright);
            ctx.beginPath(); ctx.arc(x, y, rad * 0.4, 0, TAU); ctx.fill();
          }
        }
      }
      ctx.restore();
      footer(k, s, { scrim: true });
    },
  },
];
