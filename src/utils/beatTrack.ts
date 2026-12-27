/**
 * Offline beat tracking. Because we have the whole file, we can do better than
 * a live tracker: estimate one tempo from the entire track, then find the
 * globally best beat sequence with dynamic programming (Ellis 2007, the method
 * behind librosa's beat_track). The result is an evenly spaced grid that holds
 * through breakdowns and ignores off-grid hits.
 *
 *   1. Onset envelope at 100 Hz: log-magnitude spectral flux, local-mean removed.
 *   2. Tempo: autocorrelation of the envelope, reinforced at 2x/3x the period,
 *      weighted toward ~120 BPM so we land on the felt pulse, not the hi-hats.
 *   3. Beats: DP maximising onset strength at beats minus a penalty for any
 *      interval that strays from the tempo period.
 *   4. Downbeats: assume 4/4 and pick the beat phase with the most low-end punch.
 */

export interface BeatGrid {
  bpm: number;
  /** Beat times in seconds. */
  beats: Float64Array;
  /** Index into `beats` of the first downbeat (0-3). */
  downbeat: number;
  /** 0-1: how strongly onsets line up with the grid (low for speech/ambient). */
  confidence: number;
}

const HOP_RATE = 100; // envelope frames per second
const N_FFT = 1024;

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
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

const N_BANDS = 24;

/**
 * Onset strength, low-band onset (kick) and a coarse log spectrum, at HOP_RATE.
 * Flux is computed per log-spaced band and the bands are weighted equally, so
 * a kick drum (a few low bins) counts as much as a hi-hat (hundreds of bins).
 */
function onsetEnvelopes(mono: Float32Array, sr: number): { env: Float32Array; low: Float32Array; body: Float32Array; spec: Float32Array } {
  const hop = sr / HOP_RATE;
  const n = Math.max(1, Math.floor(mono.length / hop));
  const bins = N_FFT / 2;
  const win = new Float32Array(N_FFT);
  for (let i = 0; i < N_FFT; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (N_FFT - 1));
  const edges: number[] = [];
  for (let b = 0; b <= N_BANDS; b++) {
    const hz = 30 * Math.pow(11000 / 30, b / N_BANDS);
    edges.push(Math.max(1, Math.min(bins - 1, Math.round((hz * N_FFT) / sr))));
  }
  const lowBands = edges.findIndex((e) => e * sr / N_FFT > 160);
  const bodyBands = edges.findIndex((e) => e * sr / N_FFT > 500);
  const re = new Float32Array(N_FFT), im = new Float32Array(N_FFT);
  const spec = new Float32Array(n * N_BANDS);
  const env = new Float32Array(n), low = new Float32Array(n), body = new Float32Array(n);
  const mag = new Float32Array(bins);
  for (let f = 0; f < n; f++) {
    const start = Math.round(f * hop) - N_FFT / 2;
    for (let i = 0; i < N_FFT; i++) {
      re[i] = (mono[start + i] ?? 0) * win[i];
      im[i] = 0;
    }
    fft(re, im);
    for (let k = 1; k < bins; k++) mag[k] = Math.hypot(re[k], im[k]);
    let flux = 0, lf = 0, bf = 0;
    for (let b = 0; b < N_BANDS; b++) {
      const lo = edges[b], hi = Math.max(edges[b + 1], lo + 1);
      let sum = 0;
      for (let k = lo; k < hi; k++) sum += mag[k];
      const v = Math.log1p(100 * (sum / (hi - lo)));
      spec[f * N_BANDS + b] = v;
      const d = f > 0 ? v - spec[(f - 1) * N_BANDS + b] : 0;
      if (d > 0) {
        flux += d;
        if (b < lowBands) lf += d;
        if (b < bodyBands) bf += d;
      }
    }
    env[f] = flux;
    low[f] = lf;
    body[f] = bf;
  }
  // Remove the slowly varying level so only transients count, then rectify
  const detrend = (x: Float32Array) => {
    const w = Math.round(HOP_RATE * 0.4);
    const out = new Float32Array(x.length);
    let acc = 0;
    for (let i = 0; i < x.length + w; i++) {
      if (i < x.length) acc += x[i];
      if (i - 2 * w - 1 >= 0) acc -= x[i - 2 * w - 1];
      const c = i - w;
      if (c >= 0 && c < x.length) {
        const span = Math.min(x.length - 1, c + w) - Math.max(0, c - w) + 1;
        out[c] = Math.max(0, x[c] - acc / span);
      }
    }
    let sq = 0;
    for (let i = 0; i < out.length; i++) sq += out[i] * out[i];
    const sd = Math.sqrt(sq / Math.max(1, out.length)) || 1;
    for (let i = 0; i < out.length; i++) out[i] /= sd;
    return out;
  };
  return { env: detrend(env), low: detrend(low), body: detrend(body), spec };
}

/** Tempo period in envelope frames (fractional). */
function estimatePeriod(env: Float32Array): { period: number; strength: number } {
  const minLag = Math.floor((HOP_RATE * 60) / 220); // 220 BPM
  const maxLag = Math.ceil((HOP_RATE * 60) / 50);   // 50 BPM
  const n = env.length;
  const acf = new Float32Array(maxLag * 3 + 2);
  for (let lag = 0; lag < acf.length; lag++) {
    let s = 0;
    for (let i = lag; i < n; i++) s += env[i] * env[i - lag];
    acf[lag] = s / Math.max(1, n - lag);
  }
  const at = (x: number) => {
    const i = Math.floor(x), t = x - i;
    return i + 1 < acf.length ? acf[i] * (1 - t) + acf[i + 1] * t : 0;
  };
  let best = minLag, bestScore = -Infinity;
  const scores = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (HOP_RATE * 60) / lag;
    // Felt-pulse prior: log-gaussian around 120 BPM, ~1 octave wide
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 120) / 0.9, 2));
    const s = prior * (at(lag) + 0.5 * at(2 * lag) + 0.25 * at(3 * lag) + 0.25 * at(lag / 2));
    scores[lag] = s;
    if (s > bestScore) { bestScore = s; best = lag; }
  }
  // Parabolic refinement for a fractional period
  let period = best;
  if (best > minLag && best < maxLag) {
    const a = scores[best - 1], b = scores[best], c = scores[best + 1];
    const d = a - 2 * b + c;
    if (d < 0) period = best + 0.5 * (a - c) / d;
  }
  // Pulse clarity: how sharply the autocorrelation peaks at the beat period
  // compared with the dip between beats. Steady grooves score high; rubato
  // or speech has a smooth autocorrelation and scores near zero.
  const peak = Math.max(at(period), at(period * 2) * 0.9);
  const dip = Math.min(at(period * 0.5), at(period * 1.5));
  const clarity = acf[0] > 0 ? Math.max(0, (peak - dip) / acf[0]) : 0;
  return { period, strength: clarity };
}

/** Ellis-style dynamic programming beat tracker. Returns beat positions in envelope frames. */
function dpBeats(env: Float32Array, period: number, tightness = 100): number[] {
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2), hi = Math.round(period * 2);
  for (let t = 0; t < n; t++) {
    let bestPrev = -1, bestVal = 0;
    for (let tau = t - hi; tau <= t - lo; tau++) {
      if (tau < 0) continue;
      const pen = Math.log((t - tau) / period);
      const v = score[tau] - tightness * pen * pen;
      if (bestPrev < 0 || v > bestVal) { bestVal = v; bestPrev = tau; }
    }
    score[t] = env[t] + (bestPrev >= 0 ? Math.max(0, bestVal) : 0);
    back[t] = bestPrev >= 0 && bestVal > 0 ? bestPrev : -1;
  }
  // Start backtracking from the best-scoring frame in the last period
  let end = n - 1, endVal = -Infinity;
  for (let t = Math.max(0, n - Math.ceil(period)); t < n; t++) {
    if (score[t] > endVal) { endVal = score[t]; end = t; }
  }
  const beats: number[] = [];
  for (let t = end; t >= 0; t = back[t]) {
    beats.push(t);
    if (back[t] < 0) break;
  }
  beats.reverse();
  // Extend the grid through quiet intros/outros so it covers the whole file
  while (beats.length && beats[0] - period >= 0) beats.unshift(beats[0] - period);
  while (beats.length && beats[beats.length - 1] + period < n) beats.push(beats[beats.length - 1] + period);
  return beats;
}

/** Nudge a beat to the strongest onset within a few ms (sub-frame accuracy). */
function refine(env: Float32Array, t: number): number {
  const r = 3;
  let best = Math.round(t), bv = -1;
  for (let i = Math.round(t) - r; i <= Math.round(t) + r; i++) {
    if (i >= 0 && i < env.length && env[i] > bv) { bv = env[i]; best = i; }
  }
  if (bv < 0.5) return t; // no clear onset: keep the predicted grid position
  if (best > 0 && best < env.length - 1) {
    const a = env[best - 1], b = env[best], c = env[best + 1];
    const d = a - 2 * b + c;
    if (d < 0) return best + 0.5 * (a - c) / d;
  }
  return best;
}

export function trackBeats(mono: Float32Array, sampleRate: number): BeatGrid | null {
  if (mono.length < sampleRate * 4) return null;
  const { env, low, body, spec } = onsetEnvelopes(mono, sampleRate);
  const est = estimatePeriod(env);
  let period = est.period;
  const strength = est.strength;
  const raw = dpBeats(env, period);
  if (raw.length < 4) return null;
  let pos = raw.map((t) => refine(env, t));

  // Felt-pulse fold (the idea from the live tracker in viz-dev.html): a fast
  // grid whose beats alternate strong/weak is really counting 8th notes, e.g.
  // 16th hats over an 84 BPM groove read as 168. Keep the strong half.
  const near0 = (x: Float32Array, t: number) => {
    let m = 0;
    for (let i = Math.round(t) - 3; i <= Math.round(t) + 3; i++) if (i >= 0 && i < x.length) m = Math.max(m, x[i]);
    return m;
  };
  if ((HOP_RATE * 60) / period >= 140) {
    const sums = [0, 0];
    pos.forEach((t, i) => { sums[i % 2] += near0(body, t); });
    const strong = sums[0] >= sums[1] ? 0 : 1;
    const ratio = sums[strong] / Math.max(1e-6, sums[1 - strong]);
    if (ratio > 1.35) {
      pos = pos.filter((_, i) => i % 2 === strong);
      period *= 2;
    }
  }

  // Downbeat: the phase (mod 4) whose beats carry the most low-end onset
  const near = (x: Float32Array, t: number) => {
    let m = 0;
    for (let i = Math.round(t) - 3; i <= Math.round(t) + 3; i++) if (i >= 0 && i < x.length) m = Math.max(m, x[i]);
    return m;
  };
  // Harmonic novelty per beat: how much the (low-mid) spectrum changes from the
  // previous beat's span to this one. Chords tend to change on the downbeat.
  const span = (i: number) => {
    const v = new Float32Array(N_BANDS);
    const a = Math.round(pos[i]), b = Math.round(i + 1 < pos.length ? pos[i + 1] : pos[i] + period);
    let c = 0;
    for (let t = a; t < b && t < env.length; t++) {
      for (let k = 3; k < 16; k++) v[k] += spec[t * N_BANDS + k];
      c++;
    }
    if (c) for (let k = 0; k < N_BANDS; k++) v[k] /= c;
    return v;
  };
  const novelty = new Float32Array(pos.length);
  let prevSpan = span(0);
  for (let i = 1; i < pos.length; i++) {
    const cur = span(i);
    let d = 0;
    for (let k = 0; k < N_BANDS; k++) d += Math.abs(cur[k] - prevSpan[k]);
    novelty[i] = d;
    prevSpan = cur;
  }
  const norm = (x: number[]) => { const m = Math.max(1e-9, ...x.map(Math.abs)); return x.map((v) => v / m); };
  const lowAt = norm(pos.map((t) => near(low, t)));
  const novAt = norm(Array.from(novelty));
  const phaseScore = [0, 0, 0, 0], phaseCount = [0, 0, 0, 0];
  pos.forEach((_, i) => { phaseScore[i % 4] += lowAt[i] + novAt[i]; phaseCount[i % 4]++; });
  let downbeat = 0;
  for (let m = 1; m < 4; m++) if (phaseScore[m] / phaseCount[m] > phaseScore[downbeat] / phaseCount[downbeat]) downbeat = m;

  // Confidence from pulse clarity, calibrated on real recordings: rubato solo
  // violin ~0.02, speech ~0.05, live band ~0.04-0.07, steady groove >= 0.12.
  const c = Math.max(0, Math.min(1, (strength - 0.025) / (0.12 - 0.025)));
  const confidence = c * c * (3 - 2 * c);

  const beats = Float64Array.from(pos, (t) => t / HOP_RATE);
  // Report tempo from the actual grid (median interval), which absorbs drift
  const ivs = [];
  for (let i = 1; i < beats.length; i++) ivs.push(beats[i] - beats[i - 1]);
  ivs.sort((a, b) => a - b);
  const bpm = 60 / ivs[Math.floor(ivs.length / 2)];
  return { bpm, beats, downbeat, confidence };
}
