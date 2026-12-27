/**
 * Per-frame audio feature extraction for audio-reactive visuals.
 *
 * Instead of detecting a global tempo and trying to line animations up with it,
 * we analyse the audio *at each video frame's timestamp*. Anything driven by
 * these features is in sync with the music by construction.
 *
 * Output per frame:
 *  - bands:  N log-spaced frequency band levels (0-1), for bar/radial visualizers
 *  - rms:    overall loudness (0-1)
 *  - onset:  spectral-flux onset strength (0-1), spikes on transients
 *  - kick:   low-frequency onset strength (0-1), spikes on kicks/bass hits
 */

import { trackBeats, type BeatGrid } from './beatTrack';

export interface FrameFeatures {
  bands: Float32Array[];
  rms: Float32Array;
  onset: Float32Array;
  kick: Float32Array;
  frameCount: number;
  fps: number;
  /** Beat grid (music only; null for long files or when nothing was found). */
  beatGrid?: BeatGrid | null;
  /** Per frame: index into beatGrid.beats of the last beat at or before it (-1 before the first). */
  beatIndex?: Int32Array;
  /** Raw mono-ish samples (a reference to the decoded audio, not a copy) for scopes. */
  samples?: Float32Array;
  sampleRate?: number;
  duration: number;
}

const FFT_SIZE = 2048;

/** In-place radix-2 FFT. re/im length must be a power of two. */
function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr; cr = nr;
      }
    }
  }
}

/** Mix all channels down to mono. */
function toMono(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) out[i] += ch[i] / buffer.numberOfChannels;
  }
  return out;
}

/** Normalise an array to 0-1 using a high percentile (robust to single spikes). */
function normalise(arr: Float32Array, percentile = 0.98): void {
  const sorted = Float32Array.from(arr).sort();
  const ref = sorted[Math.floor((sorted.length - 1) * percentile)] || 1e-9;
  for (let i = 0; i < arr.length; i++) arr[i] = Math.min(1, arr[i] / ref);
}

export function extractFrameFeatures(
  buffer: AudioBuffer,
  fps = 30,
  bandCount = 32,
  minHz = 40,
  maxHz = 14000,
): FrameFeatures {
  const sr = buffer.sampleRate;
  const mono = toMono(buffer);
  const frameCount = Math.ceil(buffer.duration * fps);
  const bins = FFT_SIZE / 2;

  // Hann window
  const win = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1));

  // Log-spaced band edges (in FFT bins)
  const edges: number[] = [];
  for (let b = 0; b <= bandCount; b++) {
    const hz = minHz * Math.pow(maxHz / minHz, b / bandCount);
    edges.push(Math.max(1, Math.min(bins - 1, Math.round((hz * FFT_SIZE) / sr))));
  }
  const kickBin = Math.round((150 * FFT_SIZE) / sr);

  const bands: Float32Array[] = [];
  const rms = new Float32Array(frameCount);
  const onset = new Float32Array(frameCount);
  const kick = new Float32Array(frameCount);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  let prevMag = new Float32Array(bins);
  let prevLow = 0;

  for (let f = 0; f < frameCount; f++) {
    // Window centred on this frame's timestamp
    const centre = Math.floor((f / fps) * sr);
    const start = centre - FFT_SIZE / 2;
    let sumSq = 0;
    for (let i = 0; i < FFT_SIZE; i++) {
      const s = mono[start + i] ?? 0;
      sumSq += s * s;
      re[i] = s * win[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(sumSq / FFT_SIZE);
    fft(re, im);

    const mag = new Float32Array(bins);
    for (let k = 0; k < bins; k++) mag[k] = Math.log1p(10 * Math.hypot(re[k], im[k]));

    // Spectral flux (positive changes only) = onset strength
    let flux = 0, low = 0;
    for (let k = 0; k < bins; k++) {
      const d = mag[k] - prevMag[k];
      if (d > 0) flux += d;
      if (k <= kickBin) low += mag[k];
    }
    onset[f] = flux;
    kick[f] = Math.max(0, low - prevLow);
    prevLow = low;
    prevMag = mag;

    const bandVals = new Float32Array(bandCount);
    for (let b = 0; b < bandCount; b++) {
      let sum = 0;
      const lo = edges[b], hi = Math.max(edges[b + 1], lo + 1);
      for (let k = lo; k < hi; k++) sum += mag[k];
      bandVals[b] = sum / (hi - lo);
    }
    bands.push(bandVals);
  }

  normalise(rms);
  normalise(onset);
  normalise(kick);

  // Normalise each band against its own range so highs aren't always tiny
  for (let b = 0; b < bandCount; b++) {
    const col = new Float32Array(frameCount);
    for (let f = 0; f < frameCount; f++) col[f] = bands[f][b];
    const sorted = Float32Array.from(col).sort();
    const lo = sorted[Math.floor(sorted.length * 0.05)];
    const hi = sorted[Math.floor((sorted.length - 1) * 0.98)];
    const range = Math.max(1e-6, hi - lo);
    for (let f = 0; f < frameCount; f++) bands[f][b] = Math.min(1, Math.max(0, (bands[f][b] - lo) / range));
  }

  // Beat grid: skip very long files (podcasts), where it's slow and meaningless
  const beatGrid = buffer.duration <= 20 * 60 ? trackBeats(mono, sr) : null;
  return {
    bands, rms, onset, kick, frameCount, fps, duration: buffer.duration,
    beatGrid, beatIndex: beatGrid ? beatIndexPerFrame(beatGrid, frameCount, fps) : undefined,
    samples: buffer.getChannelData(0), sampleRate: sr,
  };
}

/**
 * Fast-attack / slow-release envelope follower. Makes bars jump on hits and
 * fall smoothly, which reads as "musical" rather than jittery.
 */
/** For each frame, the index of the most recent beat (-1 before the first beat). */
export function beatIndexPerFrame(grid: BeatGrid, frameCount: number, fps: number): Int32Array {
  const out = new Int32Array(frameCount);
  let b = -1;
  for (let f = 0; f < frameCount; f++) {
    const t = f / fps;
    while (b + 1 < grid.beats.length && grid.beats[b + 1] <= t + 1e-6) b++;
    out[f] = b;
  }
  return out;
}

export class Smoother {
  private values: Float32Array;
  constructor(size: number, private attack = 0.7, private release = 0.12) {
    this.values = new Float32Array(size);
  }
  next(target: ArrayLike<number>): Float32Array {
    for (let i = 0; i < this.values.length; i++) {
      const v = this.values[i], t = target[i];
      this.values[i] = v + (t - v) * (t > v ? this.attack : this.release);
    }
    return this.values;
  }
}

/**
 * Find the most energetic section of a given length (e.g. the drop or chorus).
 * Scores each window by mean loudness plus transient density, so a busy
 * chorus beats a long sustained pad. Returns start time in seconds.
 */
export function findBestSection(features: FrameFeatures, lengthSec: number): number {
  const { fps, frameCount, rms, onset } = features;
  const win = Math.min(frameCount, Math.round(lengthSec * fps));
  if (win >= frameCount) return 0;
  const score = new Float32Array(frameCount);
  for (let f = 0; f < frameCount; f++) score[f] = rms[f] + 0.6 * onset[f];
  let sum = 0;
  for (let f = 0; f < win; f++) sum += score[f];
  let best = sum, bestStart = 0;
  for (let f = win; f < frameCount; f++) {
    sum += score[f] - score[f - win];
    if (sum > best) { best = sum; bestStart = f - win + 1; }
  }
  // Snap back to the nearest strong onset just before the window so the clip
  // starts on a hit rather than mid-phrase.
  let snap = bestStart;
  for (let f = bestStart; f >= Math.max(0, bestStart - fps); f--) {
    if (onset[f] > 0.6) { snap = f; break; }
  }
  return snap / fps;
}

/**
 * Synthetic features (a 120 BPM groove) for animating template thumbnails
 * before the user has loaded any audio.
 */
export function demoFeatures(seconds = 8, fps = 30, bandCount = 32): FrameFeatures {
  const frameCount = seconds * fps;
  const bands: Float32Array[] = [];
  const rms = new Float32Array(frameCount);
  const onset = new Float32Array(frameCount);
  const kick = new Float32Array(frameCount);
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let f = 0; f < frameCount; f++) {
    const t = f / fps;
    const beatPhase = (t * 2) % 1;            // 120 BPM
    const hit = Math.exp(-beatPhase * 6);
    const offHit = Math.exp(-((beatPhase + 0.5) % 1) * 10);
    kick[f] = beatPhase < 1 / fps * 2 ? 1 : 0;
    onset[f] = Math.max(kick[f], offHit > 0.9 ? 0.5 : 0);
    rms[f] = 0.35 + 0.6 * hit;
    const b = new Float32Array(bandCount);
    for (let i = 0; i < bandCount; i++) {
      const x = i / bandCount;
      const low = Math.exp(-x * 6) * hit;
      const mid = 0.45 * Math.exp(-Math.pow((x - 0.45) * 4, 2)) * (0.6 + 0.4 * Math.sin(t * 3 + i));
      const high = 0.4 * x * offHit;
      b[i] = Math.min(1, low + mid + high + 0.12 * rand());
    }
    bands.push(b);
  }
  // A small synthetic signal for scope-style thumbnails: kick + bass + chord.
  const sampleRate = 11025;
  const samples = new Float32Array(seconds * sampleRate);
  for (let i = 0; i < samples.length; i++) {
    const t = i / sampleRate;
    const bp = (t * 2) % 1;
    const kickS = Math.sin(2 * Math.PI * (50 * bp + 60) * bp) * Math.exp(-bp * 9);
    const bass = 0.35 * Math.sin(2 * Math.PI * 55 * t) * (0.6 + 0.4 * Math.sin(t * 1.3));
    const chord = 0.18 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t + 1) + Math.sin(2 * Math.PI * 330 * t + 2));
    samples[i] = 0.6 * kickS + bass + chord * (0.5 + 0.5 * Math.sin(t * 0.7));
  }
  const beatGrid: BeatGrid = { bpm: 120, beats: Float64Array.from({ length: seconds * 2 }, (_, i) => i / 2), downbeat: 0, confidence: 1 };
  return { bands, rms, onset, kick, frameCount, fps, duration: seconds, samples, sampleRate,
    beatGrid, beatIndex: beatIndexPerFrame(beatGrid, frameCount, fps) };
}

/** Decode an audio file to an AudioBuffer. */
export async function decodeAudio(file: Blob): Promise<AudioBuffer> {
  const ctx = new AudioContext();
  try {
    return await ctx.decodeAudioData(await file.arrayBuffer());
  } finally {
    ctx.close();
  }
}

/**
 * Copy [start, start+length) seconds out of a buffer, with short fades so the
 * clip doesn't click at the edges (and loops smoothly in the feed).
 */
export function sliceAudio(buffer: AudioBuffer, start: number, length: number): AudioBuffer {
  const sr = buffer.sampleRate;
  const s0 = Math.max(0, Math.floor(start * sr));
  const n = Math.max(1, Math.min(buffer.length - s0, Math.floor(length * sr)));
  const out = new AudioBuffer({ length: n, sampleRate: sr, numberOfChannels: buffer.numberOfChannels });
  const fadeIn = Math.min(n, Math.floor(0.015 * sr));
  const fadeOut = Math.min(n, Math.floor(0.25 * sr));
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const src = buffer.getChannelData(c).subarray(s0, s0 + n);
    const dst = new Float32Array(src);
    for (let i = 0; i < fadeIn; i++) dst[i] *= i / fadeIn;
    for (let i = 0; i < fadeOut; i++) dst[n - 1 - i] *= i / fadeOut;
    out.copyToChannel(dst, c);
  }
  return out;
}
