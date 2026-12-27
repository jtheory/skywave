/** Small colour helpers for deriving template palettes from album art. */

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const hue = (p: number, q: number, t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
  return [hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255];
}

/** Return the colour with lightness/saturation set (null leaves it unchanged). */
export function adjust(hex: string, { l, s }: { l?: number; s?: number }): string {
  const [h, s0, l0] = rgbToHsl(...hexToRgb(hex));
  return rgbToHex(...hslToRgb(h, s ?? s0, l ?? l0));
}

export function withAlpha(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/**
 * Pick a vivid, legible accent from an image: bucket hues of saturated pixels,
 * take the most common bucket, then lift it so it reads on a dark background.
 */
export function accentFromImage(img: CanvasImageSource): string {
  const c = document.createElement('canvas');
  c.width = c.height = 48;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, 48, 48);
  const data = g.getImageData(0, 0, 48, 48).data;
  const buckets = new Map<number, { w: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 4) {
    const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
    if (s < 0.25 || l < 0.15 || l > 0.9) continue;
    const key = Math.round(h * 18) % 18;
    const w = s * (1 - Math.abs(l - 0.55));
    const bk = buckets.get(key) || { w: 0, r: 0, g: 0, b: 0 };
    bk.w += w; bk.r += data[i] * w; bk.g += data[i + 1] * w; bk.b += data[i + 2] * w;
    buckets.set(key, bk);
  }
  let best: { w: number; r: number; g: number; b: number } | null = null;
  for (const bk of buckets.values()) if (!best || bk.w > best.w) best = bk;
  if (!best || best.w < 1) return '#ffffff';
  const hex = rgbToHex(best.r / best.w, best.g / best.w, best.b / best.w);
  const [, s, l] = rgbToHsl(...hexToRgb(hex));
  return adjust(hex, { s: Math.max(s, 0.6), l: Math.max(0.62, Math.min(l, 0.75)) });
}

/** Hue (0-360) of a hex colour, for templates that cycle colour around the accent. */
export function hueOf(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
