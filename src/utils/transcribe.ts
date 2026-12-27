/**
 * Main-thread side of transcription: resample the clip to 16kHz mono and hand
 * it to the Whisper worker. Returns words with times relative to the full file.
 */
import type { Word } from './captions';

export type TranscribeProgress = (message: string, fraction?: number) => void;

let worker: Worker | null = null;

async function to16kMono(buffer: AudioBuffer, start: number, length: number): Promise<Float32Array> {
  const sr = 16000;
  const ctx = new OfflineAudioContext(1, Math.ceil(length * sr), sr);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.connect(ctx.destination);
  src.start(0, start, length);
  const out = await ctx.startRendering();
  return out.getChannelData(0);
}

export async function transcribe(buffer: AudioBuffer, start: number, length: number, language: string, onProgress: TranscribeProgress): Promise<Word[]> {
  onProgress('Preparing audio…');
  const audio = await to16kMono(buffer, start, length);
  worker ??= new Worker(new URL('../workers/transcribe.worker.ts', import.meta.url), { type: 'module' });
  const files = new Map<string, { loaded: number; total: number }>();
  return new Promise((resolve, reject) => {
    worker!.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'download') {
        files.set(m.file, { loaded: m.loaded, total: m.total });
        let loaded = 0, total = 0;
        for (const f of files.values()) { loaded += f.loaded; total += f.total; }
        onProgress(`Downloading speech model (first time only) — ${Math.round(loaded / 1e6)} / ${Math.round(total / 1e6)} MB`, total ? loaded / total : undefined);
      } else if (m.type === 'status') {
        onProgress(m.message);
      } else if (m.type === 'result') {
        resolve(dedupeWords(m.words as Word[]).map((w) => ({ ...w, start: w.start + start, end: w.end + start })));
      } else if (m.type === 'error') {
        reject(new Error(m.message));
      }
    };
    worker!.onerror = (e) => reject(new Error(e.message || 'Transcription worker failed'));
    worker!.postMessage({ audio, language }, [audio.buffer]);
  });
}

/**
 * Whisper runs in 30s windows that overlap by 5s, and where they overlap the
 * same words can come back twice with near-identical times. Drop a word if it
 * repeats a recently kept word's text within 0.3s (real repetition like
 * "no, no" is spaced further apart than that). Words arrive in window order,
 * and a later window has more context for the overlap, so its copy wins
 * (e.g. its punctuation: "died," rather than a premature "died.").
 */
export function dedupeWords(words: Word[]): Word[] {
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
  const out: Word[] = [];
  for (const w of words) {
    const n = norm(w.text);
    let dup = -1;
    for (let i = out.length - 1; i >= 0 && i >= out.length - 40; i--) {
      if (Math.abs(out[i].start - w.start) < 0.3 && norm(out[i].text) === n) { dup = i; break; }
    }
    if (dup >= 0) out[dup] = w;
    else out.push(w);
  }
  return out.sort((a, b) => a.start - b.start);
}
