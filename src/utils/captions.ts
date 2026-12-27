/**
 * Caption cues for burned-in subtitles.
 *
 * Sources, best to worst timing accuracy:
 *  1. Auto-transcription (Whisper) - real per-word timestamps
 *  2. Imported .srt / .vtt          - real per-cue timing, words interpolated
 *  3. Pasted plain text             - spread over detected speech, approximate
 *
 * All times are in seconds relative to the start of the *full* audio file, so
 * cues survive the user changing the trim range.
 */

import type { FrameFeatures } from './audioFeatures';

export interface Word { text: string; start: number; end: number }
export interface Cue { start: number; end: number; text: string; words: Word[] }

const MAX_WORDS_PER_CUE = 7;
const MAX_CUE_SECONDS = 3.2;

function parseTimestamp(ts: string): number {
  const m = ts.trim().replace(',', '.').match(/(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)/);
  if (!m) return NaN;
  return (Number(m[1] || 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
}

/** Split a cue's text into words, timing each by its share of characters. */
export function interpolateWords(text: string, start: number, end: number): Word[] {
  const tokens = text.split(/\s+/).filter(Boolean);
  const total = tokens.reduce((a, w) => a + w.length + 1, 0) || 1;
  let t = start;
  return tokens.map((w) => {
    const d = ((w.length + 1) / total) * (end - start);
    const word = { text: w, start: t, end: t + d };
    t += d;
    return word;
  });
}

/** Parse SRT or WebVTT. Returns [] if nothing parseable is found. */
export function parseSubtitles(src: string): Cue[] {
  const cues: Cue[] = [];
  const blocks = src.replace(/\r/g, '').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n').map((l) => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex((l) => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [a, b] = lines[timeIdx].split('-->');
    const start = parseTimestamp(a);
    const end = parseTimestamp(b.split(/\s+/).filter(Boolean)[0] || '');
    const text = lines.slice(timeIdx + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (!text || isNaN(start) || isNaN(end) || end <= start) continue;
    cues.push({ start, end, text, words: interpolateWords(text, start, end) });
  }
  return cues;
}

/** Group timed words (e.g. from Whisper) into short, readable cues. */
export function wordsToCues(words: Word[]): Cue[] {
  // 1. Split into phrases: always at sentence ends and pauses, at clause
  //    punctuation (, ; : —) once a phrase has a few words, and at the
  //    word/time limits as a last resort.
  const groups: Word[][] = [];
  let cur: Word[] = [];
  const flush = () => { if (cur.length) groups.push(cur); cur = []; };
  for (const w of words) {
    const gap = cur.length ? w.start - cur[cur.length - 1].end : 0;
    const tooLong = cur.length && w.end - cur[0].start > MAX_CUE_SECONDS;
    if (cur.length >= MAX_WORDS_PER_CUE || tooLong || gap > 0.7) flush();
    cur.push(w);
    if (/[.?!…]["”')]*$/.test(w.text)) flush();
    else if (cur.length >= 3 && /[,;:—–]["”')]*$|^[-—–]$/.test(w.text)) flush();
  }
  flush();
  // 2. Fold orphans (one or two words, under ~0.8s) into a neighbour when
  //    the result still fits, so nothing flashes up on its own.
  const dur = (g: Word[]) => g[g.length - 1].end - g[0].start;
  const fits = (a: Word[], b: Word[]) => a.length + b.length <= MAX_WORDS_PER_CUE + 2 && b[b.length - 1].end - a[0].start <= MAX_CUE_SECONDS + 1;
  for (let i = 0; i < groups.length; i++) {
    const g = groups[i];
    if (g.length > 2 || dur(g) > 0.8) continue;
    const prev = groups[i - 1], next = groups[i + 1];
    const gapPrev = prev ? g[0].start - prev[prev.length - 1].end : Infinity;
    const gapNext = next ? next[0].start - g[g.length - 1].end : Infinity;
    const endsSentence = /[.?!…]["”')]*$/.test(g[g.length - 1].text);
    // Attach to whichever side it belongs with: the previous phrase if it
    // finishes a sentence or sits closer to it, otherwise the next one.
    if (prev && gapPrev < 0.7 && (endsSentence || gapPrev <= gapNext) && fits(prev, g)) {
      groups[i - 1] = prev.concat(g); groups.splice(i, 1); i--;
    } else if (next && gapNext < 0.7 && !endsSentence && fits(g, next)) {
      groups[i + 1] = g.concat(next); groups.splice(i, 1); i--;
    }
  }
  return groups.map((g) => ({ start: g[0].start, end: g[g.length - 1].end, text: g.map((w) => w.text).join(' '), words: g }));
}

/** Silent stretches (>= minSec) within [f0, f1), in frames. */
function findPauses(rms: Float32Array, f0: number, f1: number, thresh: number, minFrames: number): { start: number; end: number }[] {
  const pauses: { start: number; end: number }[] = [];
  let runStart = -1;
  for (let f = f0; f <= f1; f++) {
    const quiet = f < f1 && rms[f] <= thresh;
    if (quiet && runStart < 0) runStart = f;
    if (!quiet && runStart >= 0) {
      if (f - runStart >= minFrames && runStart > f0) pauses.push({ start: runStart, end: f });
      runStart = -1;
    }
  }
  return pauses;
}

/**
 * Time pasted plain text against the audio in [start, end).
 *
 * 1. Split the text into sentences. Sentence ends almost always fall on a
 *    pause, so each sentence boundary is snapped to the detected pause nearest
 *    its character-proportional estimate.
 * 2. Within each sentence, words are spread over the voiced frames by length.
 *
 * Approximate, but lands sentence starts within a few hundred ms on steady
 * speech; the user can fine-tune in the SRT editor or use auto-transcribe.
 */
export function timePlainText(text: string, features: FrameFeatures, start: number, end: number): Cue[] {
  const tokens = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!tokens.length) return [];
  const { fps, rms } = features;
  const f0 = Math.floor(start * fps), f1 = Math.min(features.frameCount, Math.ceil(end * fps));
  const slice = Array.from(rms.slice(f0, f1)).sort((a, b) => a - b);
  const thresh = (slice[Math.floor(slice.length * 0.5)] || 0) * 0.35;
  const voiced: number[] = [];
  for (let f = f0; f < f1; f++) if (rms[f] > thresh) voiced.push(f);
  if (!voiced.length) return [];
  // Trim leading/trailing silence
  const sStart = voiced[0], sEnd = voiced[voiced.length - 1] + 1;

  // Sentences as token index ranges
  const sentences: [number, number][] = [];
  let from = 0;
  tokens.forEach((t, i) => {
    if (/[.?!…]["”')]*$/.test(t) || i === tokens.length - 1) { sentences.push([from, i + 1]); from = i + 1; }
  });
  const chars = (a: number, b: number) => tokens.slice(a, b).reduce((n, w) => n + w.length + 1, 0);
  const totalChars = chars(0, tokens.length);

  // Snap each sentence boundary to the best pause near its estimate
  const pauses = findPauses(rms, sStart, sEnd, thresh, Math.round(0.2 * fps));
  const voicedAt = (frac: number) => voiced[Math.min(voiced.length - 1, Math.floor(frac * voiced.length))];
  const bounds: { end: number; next: number }[] = []; // frame where sentence i ends / i+1 starts
  let acc = 0, minPause = 0;
  for (let i = 0; i < sentences.length - 1; i++) {
    acc += chars(...sentences[i]);
    const est = voicedAt(acc / totalChars);
    let best = -1, bestCost = Infinity;
    for (let p = minPause; p < pauses.length; p++) {
      const cost = Math.abs(pauses[p].start - est) / fps - 0.15 * Math.min(1, (pauses[p].end - pauses[p].start) / fps);
      if (Math.abs(pauses[p].start - est) / fps < 2.5 && cost < bestCost) { best = p; bestCost = cost; }
    }
    if (best >= 0) { bounds.push({ end: pauses[best].start, next: pauses[best].end }); minPause = best + 1; }
    else bounds.push({ end: est, next: est });
  }

  // Distribute words within each sentence over its voiced frames
  const words: Word[] = [];
  sentences.forEach(([a, b], i) => {
    const segStart = i === 0 ? sStart : bounds[i - 1].next;
    const segEnd = i === sentences.length - 1 ? sEnd : bounds[i].end;
    const seg = voiced.filter((f) => f >= segStart && f < segEnd);
    const frames = seg.length ? seg : [segStart];
    const n = chars(a, b);
    let c = 0;
    for (let k = a; k < b; k++) {
      const wa = frames[Math.min(frames.length - 1, Math.floor((c / n) * frames.length))];
      c += tokens[k].length + 1;
      const wb = k === b - 1 ? segEnd : frames[Math.min(frames.length - 1, Math.floor((c / n) * frames.length))];
      words.push({ text: tokens[k], start: wa / fps, end: Math.max(wa + 1, wb) / fps });
    }
  });
  return wordsToCues(words);
}

function fmt(t: number, sep: ',' | '.'): string {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}${sep}${String(ms % 1000).padStart(3, '0')}`;
}

export function cuesToSrt(cues: Cue[]): string {
  return cues.map((c, i) => `${i + 1}\n${fmt(c.start, ',')} --> ${fmt(c.end, ',')}\n${c.text}\n`).join('\n');
}

/** WebVTT with times shifted so the clip starts at 0 (for Bluesky's caption track). */
export function cuesToVtt(cues: Cue[], clipStart: number, clipEnd: number): string {
  const lines = ['WEBVTT', ''];
  for (const c of cues) {
    if (c.end <= clipStart || c.start >= clipEnd) continue;
    const s = Math.max(0, c.start - clipStart), e = Math.min(clipEnd, c.end) - clipStart;
    lines.push(`${fmt(s, '.')} --> ${fmt(e, '.')}`, c.text, '');
  }
  return lines.join('\n');
}

/** The cue on screen at time t (holds the previous cue briefly across short gaps). */
export function activeCue(cues: Cue[], t: number): Cue | null {
  let prev: Cue | null = null;
  for (const c of cues) {
    if (t >= c.start && t < c.end) return c;
    if (c.end <= t) prev = c;
    else break;
  }
  return prev && t - prev.end < 0.6 ? prev : null;
}

export function transcriptText(cues: Cue[], start: number, end: number): string {
  return cues.filter((c) => c.end > start && c.start < end).map((c) => c.text).join(' ');
}
