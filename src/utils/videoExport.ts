/**
 * Video export.
 *
 * Primary path: WebCodecs (hardware H.264 where available) muxed to MP4 by
 * mediabunny. Frames are drawn straight to a canvas and handed to the encoder,
 * so a 30s 1080p clip typically exports in a few seconds.
 *
 * AAC encoding isn't available natively everywhere (e.g. Firefox, Linux
 * Chromium); there we register mediabunny's WASM AAC encoder.
 *
 * Fallback: browsers without WebCodecs H.264 render JPEG frames at 720p and
 * encode with FFmpeg WASM (slow, but works).
 */

import type { Engine } from '../render/engine';

export interface ExportResult {
  blob: Blob;
  width: number;
  height: number;
  ms: number;
  method: 'webcodecs' | 'ffmpeg';
}

export type ProgressFn = (fraction: number, label: string) => void;

/** Stay comfortably under Bluesky's upload size limit. */
const TARGET_MAX_BYTES = 45 * 1024 * 1024;

function pickBitrate(w: number, h: number, seconds: number): number {
  const byPixels = 5e6 * ((w * h) / (1080 * 1080));
  const bySize = (TARGET_MAX_BYTES * 8) / Math.max(1, seconds) - 192e3;
  return Math.round(Math.max(1.5e6, Math.min(8e6, byPixels, bySize)));
}

export async function canUseWebCodecs(w: number, h: number): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return false;
  try {
    const { canEncodeVideo } = await import('mediabunny');
    return await canEncodeVideo('avc', { width: w, height: h, bitrate: 4e6 });
  } catch {
    return false;
  }
}

export async function exportVideo(engine: Engine, audio: AudioBuffer, onProgress: ProgressFn, signal?: AbortSignal): Promise<ExportResult> {
  const { width, height } = engine.config;
  if (await canUseWebCodecs(width, height)) return exportWebCodecs(engine, audio, onProgress, signal);
  return exportFfmpeg(engine, audio, onProgress, signal);
}

const yieldToUI = () => new Promise((r) => setTimeout(r, 0));

async function exportWebCodecs(engine: Engine, audio: AudioBuffer, onProgress: ProgressFn, signal?: AbortSignal): Promise<ExportResult> {
  const t0 = performance.now();
  const mb = await import('mediabunny');
  if (!(await mb.canEncodeAudio('aac'))) {
    onProgress(0, 'Loading audio encoder…');
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
  }
  const { width, height } = engine.config;
  const fps = engine.fps;
  const frames = engine.frameCount;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  const target = new mb.BufferTarget();
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target });
  const video = new mb.CanvasSource(canvas, {
    codec: 'avc',
    bitrate: pickBitrate(width, height, frames / fps),
    keyFrameInterval: 2,
  });
  const sound = new mb.AudioBufferSource({ codec: 'aac', bitrate: 160e3 });
  output.addVideoTrack(video, { frameRate: fps });
  output.addAudioTrack(sound);
  await output.start();

  try {
    onProgress(0, 'Encoding audio…');
    await sound.add(audio);
    sound.close();
    for (let i = 0; i < frames; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      engine.render(ctx, i);
      await video.add(i / fps, 1 / fps);
      if (i % 15 === 0) {
        onProgress(i / frames, 'Rendering video…');
        await yieldToUI();
      }
    }
    video.close();
    onProgress(1, 'Finishing…');
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  return {
    blob: new Blob([target.buffer!], { type: 'video/mp4' }),
    width,
    height,
    ms: performance.now() - t0,
    method: 'webcodecs',
  };
}

/** 16-bit PCM WAV, for handing the trimmed audio to FFmpeg. */
export function audioBufferToWav(buf: AudioBuffer): Uint8Array {
  const ch = Math.min(2, buf.numberOfChannels), sr = buf.sampleRate, n = buf.length;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const str = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
  str(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) {
    const s = Math.max(-1, Math.min(1, data[c][i]));
    out.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new Uint8Array(out.buffer);
}

async function exportFfmpeg(engine: Engine, audio: AudioBuffer, onProgress: ProgressFn, signal?: AbortSignal): Promise<ExportResult> {
  const t0 = performance.now();
  const { createVideoFromFrames } = await import('./ffmpegCore');
  // Software encoding is slow: render at 720 on the short side.
  const full = engine.config;
  const scale = 720 / Math.min(full.width, full.height);
  const width = Math.round(full.width * scale / 2) * 2;
  const height = Math.round(full.height * scale / 2) * 2;
  engine.update({ width, height });
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d')!;
    const frames: Blob[] = [];
    for (let i = 0; i < engine.frameCount; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');
      engine.render(ctx, i);
      frames.push(await new Promise<Blob>((r) => canvas.toBlob((b) => r(b!), 'image/jpeg', 0.9)));
      if (i % 10 === 0) onProgress((i / engine.frameCount) * 0.5, 'Rendering frames (compatibility mode)…');
    }
    const blob = await createVideoFromFrames(frames, audioBufferToWav(audio), engine.fps, 'wav', (cur) => {
      onProgress(0.5 + (cur / 100) * 0.5, 'Encoding (compatibility mode, this is slow)…');
    });
    return { blob, width, height, ms: performance.now() - t0, method: 'ffmpeg' };
  } finally {
    engine.update({ width: full.width, height: full.height });
  }
}
