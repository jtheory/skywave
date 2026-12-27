/**
 * Video templates. Each one is a small draw() function composed from Kit
 * primitives, called once per frame with that frame's audio state.
 *
 * To add a template: append to TEMPLATES. It must lay out sensibly in all
 * three aspect ratios (1:1, 4:5, 9:16) - use k.W / k.H / k.u, never pixels.
 */

import type { Cue } from '../utils/captions';
import { adjust } from './color';
import type { Kit } from './kit';
import { VISUALIZERS } from './visualizers';

export type Persona = 'music' | 'visual' | 'podcast';
export type Aspect = '1:1' | '4:5' | '9:16';

export const ASPECTS: Record<Aspect, { w: number; h: number; label: string }> = {
  '1:1': { w: 1080, h: 1080, label: 'Square' },
  '4:5': { w: 1080, h: 1350, label: 'Tall' },
  '9:16': { w: 1080, h: 1920, label: 'Vertical' },
};

export interface FrameState {
  t: number;            // seconds since clip start
  time: number;         // seconds in the source audio (for captions)
  progress: number;     // 0-1 through the clip
  bands: Float32Array;  // smoothed, contrast-boosted band levels 0-1
  level: number;        // mean of bands
  pulse: number;        // kick pulse 0-1, decays fast
  energy: number;       // loudness 0-1
  cue: Cue | null;      // caption on screen now
  hasCaptions: boolean; // any captions in this clip at all
  overview: Float32Array; // whole-clip loudness, for clip waveforms (64 bars)
  overviewHi: Float32Array; // same, 160 bars
  title: string;
  subtitle: string;
  /** Music-driven clock: advances faster when the track is loud and on kicks. Deterministic per frame. */
  drive: number;
  /** Number of kicks since the clip started. */
  kicks: number;
  /**
   * Beat-grid position since the clip start: integer part counts beats, the
   * fraction is the phase within the beat. Falls back to a kick-driven count
   * when the track has no reliable beat (see beatConf).
   */
  beat: number;
  /** 0-1 position within the current beat. */
  beatPhase: number;
  /** 0-3 position in a 4/4 bar (0 = downbeat). */
  beatInBar: number;
  /** Grid-locked pulse 0-1 (blended with the kick pulse by beatConf). */
  beatPulse: number;
  /** 0-1: how much to trust the beat grid (0 for rubato, speech, ambient). */
  beatConf: number;
  bpm: number;
  /** Raw (unsmoothed) band levels `ago` frames before this one. */
  history(ago: number): Float32Array;
  /** n waveform samples around this frame, trigger-aligned, auto-gained to roughly -1..1; optional low-pass for smooth curves. */
  /** `clean` 0..1: averaging mode that tidies busy mixes (see Engine.scope). */
  scope(n: number, ms?: number, lowpassHz?: number, clean?: number): Float32Array;
  /** How much averaging the last scope() call applied (0 = raw, 1 = fully averaged). */
  scopeMix(): number;
  /** Persistent feedback buffer for templates with fx(); null otherwise. */
  memory: HTMLCanvasElement | null;
}

export interface Template {
  id: string;
  name: string;
  persona: Persona;
  blurb: string;
  aspect: Aspect;          // recommended default
  captions: 'yes' | 'optional';
  draw(k: Kit, s: FrameState): void;
  /**
   * Optional stateful pass (MilkDrop-style feedback). Called once per frame,
   * including warm-up frames after a seek, with a Kit that draws into the
   * template's memory buffer; `prev` holds the previous frame's buffer.
   * Must depend only on (prev, s) so preview and export match.
   */
  fx?(k: Kit, s: FrameState, prev: HTMLCanvasElement, sim: Record<string, any>): void;
  /**
   * Frames of history fx() needs before a frame is exact (default 60). The
   * `sim` object is cleared at the start of each warm-up, so anything kept in
   * it must be rebuilt deterministically within this many frames.
   */
  warmup?: number;
}

export const TEMPLATES: Template[] = [
  // ------------------------------------------------------------------ music
  {
    id: 'spotlight',
    name: 'Spotlight',
    persona: 'music',
    blurb: 'Cover art centre stage, bars pumping either side.',
    aspect: '1:1',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u } = k;
      k.blurredArt(s.pulse);
      const art = k.portrait ? k.short * 0.58 : Math.min(k.short * 0.5, H * 0.42);
      const titleH = k.textHeight(s.title, { size: 66 * u, font: 'display', weight: 700, maxLines: 2 });
      const subH = s.subtitle ? 50 * u : 0;
      const capH = s.hasCaptions ? 150 * u : 0;
      const block = titleH + subH + 50 * u + art + capH;
      let y = (H - block) / 2;
      y += k.text(s.title, W / 2, y, { size: 66 * u, font: 'display', weight: 700, maxLines: 2 });
      k.text(s.subtitle, W / 2, y + 6 * u, { size: 34 * u, weight: 500, alpha: 0.85 });
      y += subH + 50 * u;
      const cy = y + art / 2;
      k.mirrorBars(s.bands, W / 2, cy, art / 2 + 22 * u, W / 2 - 28 * u, art * 0.95, k.portrait ? 9 : 12);
      k.artTile(W / 2, cy, art * (1 + 0.03 * s.pulse));
      if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, cy + art / 2 + 50 * u, { size: 46 * u, weight: 700, maxLines: 2 });
      k.progressBar(s.progress);
    },
  },
  {
    id: 'vinyl',
    name: 'Vinyl',
    persona: 'music',
    blurb: 'A spinning record with a frequency halo.',
    aspect: '1:1',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u } = k;
      k.blurredArt(s.pulse * 0.6);
      const size = k.short * (k.portrait ? 0.62 : 0.54);
      const halo = k.short * (k.portrait ? 0.12 : 0.13);
      const titleH = k.textHeight(s.title, { size: 60 * u, font: 'display', weight: 700, maxLines: 1 }) + (s.subtitle ? 46 * u : 0);
      const block = size + halo * 2 + 30 * u + titleH;
      const cy = Math.max(halo + size / 2 + 20 * u, (H - block) / 2 + halo + size / 2);
      k.radial(s.bands, W / 2, cy, size / 2 + 6 * u, halo, 120, 0.55 + 0.45 * s.energy);
      k.vinyl(W / 2, cy, size, s.t * 0.9);
      let y = cy + size / 2 + halo + 30 * u;
      y += k.text(s.title, W / 2, y, { size: 60 * u, font: 'display', weight: 700, maxLines: 1 });
      k.text(s.subtitle, W / 2, y + 4 * u, { size: 32 * u, weight: 500, alpha: 0.85 });
      if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, H - 60 * u, { size: 42 * u, weight: 700, anchor: 'bottom', box: true });
      k.progressBar(s.progress, H - 6 * u, 6 * u);
    },
  },
  {
    id: 'stage',
    name: 'Stage',
    persona: 'music',
    blurb: 'Full-bleed art that kicks with the beat. Big type, big bars.',
    aspect: '4:5',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u } = k;
      k.fullArt(1.04 + 0.035 * s.pulse, 0.12 + 0.1 * (1 - s.energy));
      k.scrim(0.4, 0.92);
      const pad = 64 * u;
      const barsH = H * 0.12;
      const barsY = H - pad - barsH;
      k.spectrum(s.bands, pad, barsY, W - pad * 2, barsH, { count: 36, gap: 0.35 });
      const subSize = 38 * u;
      const titleSize = 110 * u;
      const subY = barsY - 40 * u - (s.subtitle ? subSize * 1.2 : 0);
      const titleH = k.textHeight(s.title, { size: titleSize, font: 'display', weight: 800, maxWidth: W - pad * 2, lineHeight: 0.95, maxLines: 3 });
      k.text(s.title, pad, subY - titleH - 6 * u, { size: titleSize, font: 'display', weight: 800, align: 'left', maxWidth: W - pad * 2, lineHeight: 0.95, maxLines: 3 });
      k.text(s.subtitle, pad, subY, { size: subSize, weight: 600, align: 'left', color: k.accent });
      if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, H * 0.3, { size: 50 * u, weight: 700, anchor: 'middle', box: true });
      k.progressBar(s.progress, H - 6 * u, 6 * u);
    },
  },
  {
    id: 'poster',
    name: 'Poster',
    persona: 'music',
    blurb: 'Bold typographic poster with a living waveform ribbon.',
    aspect: '4:5',
    captions: 'optional',
    draw(k, s) {
      const { W, H, u } = k;
      k.gradient(adjust(k.accent, { l: 0.14, s: 0.55 }), adjust(k.accent, { l: 0.05, s: 0.4 }));
      const pad = 72 * u;
      const titleSize = Math.min(170 * u, W * 0.15);
      let y = pad;
      y += k.text((s.title || 'Untitled').toUpperCase(), pad, y, { size: titleSize, font: 'display', weight: 800, align: 'left', maxWidth: W - pad * 2, lineHeight: 0.9, maxLines: 4, shadow: false });
      k.text(s.subtitle, pad, y + 18 * u, { size: 40 * u, weight: 600, align: 'left', color: k.accent, shadow: false });
      const ribbonY = Math.max(y + 180 * u, H * 0.62);
      k.ribbon(s.bands, pad, ribbonY, W - pad * 2, H * 0.13 * (0.8 + 0.4 * s.pulse), s.t * 4);
      const tile = 190 * u;
      k.artTile(W - pad - tile / 2, H - pad - tile / 2, tile, { radius: 10 * u });
      if (s.hasCaptions) k.captions(s.cue, s.time, pad, H - pad - tile / 2, { size: 44 * u, weight: 700, align: 'left', anchor: 'middle', maxWidth: W - pad * 3 - tile });
      k.progressBar(s.progress, H - 6 * u, 6 * u);
    },
  },

  // ------------------------------------------- visualizer (visualizers.ts)
  ...VISUALIZERS,

  // ---------------------------------------------------------------- podcast
  {
    id: 'audiogram',
    name: 'Audiogram',
    persona: 'podcast',
    blurb: 'Show art, live bars, word-by-word captions.',
    aspect: '1:1',
    captions: 'yes',
    draw(k, s) {
      const { W, H, u } = k;
      k.solid('#0c0c10');
      k.blurredArt(0);
      k.solid('rgba(0,0,0,0.35)');
      const pad = 56 * u;
      const capSize = (k.portrait ? 64 : 52) * u;
      const capH = capSize * 1.2 * (k.portrait ? 3 : 2);
      const titleO = { size: 58 * u, font: 'display' as const, weight: 700, maxLines: 2 };
      const subO = { size: 36 * u, weight: 500, alpha: 0.85, maxLines: 2 };
      const headH = k.textHeight(s.title, titleO) + (s.subtitle ? k.textHeight(s.subtitle, subO) + 8 * u : 0);
      const gap = (k.portrait ? 70 : 40) * u;
      const maxArt = H - pad * 2 - headH - capH - gap * 2;
      const art = Math.min(k.short * (k.portrait ? 0.62 : 0.44), maxArt);
      let y = Math.max(pad, (H - (headH + gap + art + gap + capH)) / 2);
      y += k.text(s.title, W / 2, y, titleO);
      if (s.subtitle) y += k.text(s.subtitle, W / 2, y + 8 * u, subO) + 8 * u;
      const cy = y + gap + art / 2;
      k.mirrorBars(s.bands, W / 2, cy, art / 2 + 22 * u, W / 2 - 28 * u, art * 0.9, k.portrait ? 8 : 11, '#ffffff');
      k.artTile(W / 2, cy, art);
      k.captions(s.cue, s.time, W / 2, cy + art / 2 + gap, { size: capSize, weight: 700, maxLines: k.portrait ? 3 : 2 });
      k.progressBar(s.progress, H - 6 * u, 6 * u);
    },
  },
  {
    id: 'quote',
    name: 'Big Quote',
    persona: 'podcast',
    blurb: 'The words are the hero. Great for a punchy soundbite.',
    aspect: '4:5',
    captions: 'yes',
    draw(k, s) {
      const { W, H, u } = k;
      k.gradient(adjust(k.accent, { l: 0.12, s: 0.35 }), '#08080b');
      const pad = 64 * u;
      const tile = 120 * u;
      k.artTile(pad + tile / 2, pad + tile / 2, tile, { radius: 14 * u });
      const textX = pad + tile + 28 * u;
      const maxW = W - textX - pad;
      const tH = k.textHeight(s.title, { size: 40 * u, weight: 700, maxWidth: maxW, maxLines: 1 });
      const sH = s.subtitle ? 36 * u : 0;
      const ty = pad + (tile - tH - sH) / 2;
      k.text(s.title, textX, ty, { size: 40 * u, weight: 700, align: 'left', maxWidth: maxW, maxLines: 1 });
      k.text(s.subtitle, textX, ty + tH + 2 * u, { size: 30 * u, weight: 500, align: 'left', maxWidth: maxW, maxLines: 1, alpha: 0.7 });
      if (s.hasCaptions) {
        const box = k.captions(s.cue, s.time, W / 2, H * 0.52, { size: (k.portrait ? 104 : 92) * u, font: 'serif', weight: 600, anchor: 'middle', maxLines: k.portrait ? 6 : 4, lineHeight: 1.12 });
        // big opening quote mark, sitting just above the text
        const markTop = (box ? box.top : H * 0.4) - 170 * u;
        k.text('“', pad - 10 * u, Math.max(pad + tile, markTop), { size: 220 * u, font: 'serif', weight: 700, align: 'left', color: k.accent, shadow: false, alpha: 0.9 });
      } else {
        k.ribbon(s.bands, pad, H * 0.5, W - pad * 2, H * 0.12, s.t * 4);
      }
      const pillW = 300 * u, pillH = 64 * u;
      k.spectrum(s.bands, (W - pillW) / 2, H - pad - pillH, pillW, pillH, { count: 15, centered: true, gap: 0.45 });
      k.progressBar(s.progress, H - 6 * u, 6 * u);
    },
  },
  {
    id: 'episode',
    name: 'Episode Card',
    persona: 'podcast',
    blurb: 'Art, titles and a clip waveform with a moving playhead.',
    aspect: '9:16',
    captions: 'yes',
    draw(k, s) {
      const { W, H, u } = k;
      k.blurredArt(0);
      k.solid('rgba(0,0,0,0.2)');
      const art = k.portrait ? W * 0.62 : k.short * 0.34;
      const titleSize = (k.portrait ? 64 : 52) * u;
      const parts = [
        art,
        40 * u,
        k.textHeight(s.title, { size: titleSize, font: 'display', weight: 700, maxLines: 2 }),
        s.subtitle ? 48 * u : 0,
        50 * u,
        110 * u, // waveform
        s.hasCaptions ? (k.portrait ? 260 : 150) * u : 0,
      ];
      let y = Math.max(50 * u, (H - parts.reduce((a, b) => a + b, 0)) / 2);
      k.artTile(W / 2, y + art / 2, art, { radius: 18 * u });
      y += art + 40 * u;
      y += k.text(s.title, W / 2, y, { size: titleSize, font: 'display', weight: 700, maxLines: 2 });
      if (s.subtitle) { k.text(s.subtitle, W / 2, y + 8 * u, { size: 34 * u, weight: 500, alpha: 0.85, maxLines: 1 }); y += 48 * u; }
      y += 50 * u;
      const pad = 80 * u;
      k.clipWave(s.overview, s.progress, s.level, pad, y, W - pad * 2, 110 * u);
      y += 110 * u;
      if (s.hasCaptions) k.captions(s.cue, s.time, W / 2, y + 40 * u, { size: (k.portrait ? 58 : 46) * u, weight: 700, maxLines: k.portrait ? 3 : 2 });
    },
  },
];

export function getTemplate(id: string): Template {
  return TEMPLATES.find((t) => t.id === id) ?? TEMPLATES[0];
}
