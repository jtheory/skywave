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

export interface FrameFeatures {
  bands: Float32Array[];
  rms: Float32Array;
  onset: Float32Array;
  kick: Float32Array;
  frameCount: number;
  fps: number;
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

  return { bands, rms, onset, kick, frameCount, fps, duration: buffer.duration };
}

/**
 * Fast-attack / slow-release envelope follower. Makes bars jump on hits and
 * fall smoothly, which reads as "musical" rather than jittery.
 */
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
