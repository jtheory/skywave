/**
 * Whisper speech-to-text in a Web Worker (transformers.js), so the UI stays
 * responsive. Model files (~210MB) download from the Hugging Face hub on
 * first use and are cached by the browser afterwards.
 */
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
// Serve the ONNX runtime from our own bundle instead of transformers.js's
// default (cdn.jsdelivr.net): one less third-party host, works offline.
// The asyncify build is needed for WebGPU; the plain build is for WASM-only.
import ortAsyncMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortAsyncWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

const MODEL = 'onnx-community/whisper-base_timestamped';
let asr: Promise<AutomaticSpeechRecognitionPipeline> | null = null;

/** navigator.gpu can exist without a usable adapter (e.g. blocklisted GPUs, headless). */
async function hasWebGPU(): Promise<boolean> {
  try {
    const gpu = (navigator as any).gpu;
    return !!(gpu && (await gpu.requestAdapter()));
  } catch {
    return false;
  }
}

function create(webgpu: boolean): Promise<AutomaticSpeechRecognitionPipeline> {
  const wasm = env.backends.onnx.wasm;
  if (wasm) wasm.wasmPaths = webgpu ? { mjs: ortAsyncMjs, wasm: ortAsyncWasm } : { mjs: ortMjs, wasm: ortWasm };
  return pipeline('automatic-speech-recognition', MODEL, {
    device: webgpu ? 'webgpu' : 'wasm',
    dtype: webgpu ? { encoder_model: 'fp32', decoder_model_merged: 'q4' } : 'q8',
    progress_callback: (p: any) => {
      if (p.status === 'progress') self.postMessage({ type: 'download', file: p.file, loaded: p.loaded, total: p.total });
    },
  }) as Promise<AutomaticSpeechRecognitionPipeline>;
}

function load(): Promise<AutomaticSpeechRecognitionPipeline> {
  asr ??= (async () => {
    if (await hasWebGPU()) {
      try {
        return await create(true);
      } catch (e) {
        console.warn('WebGPU transcription unavailable, falling back to WASM', e);
      }
    }
    self.postMessage({ type: 'status', message: 'Loading speech model…' });
    return create(false);
  })();
  asr.catch(() => { asr = null; });
  return asr;
}

self.onmessage = async (e: MessageEvent<{ audio: Float32Array; language?: string }>) => {
  try {
    const model = await load();
    self.postMessage({ type: 'status', message: 'Transcribing…' });
    const out: any = await model(e.data.audio, {
      return_timestamps: 'word',
      chunk_length_s: 30,
      stride_length_s: 5,
      ...(e.data.language ? { language: e.data.language } : {}),
    });
    const words = (out.chunks || [])
      .map((c: any) => ({ text: String(c.text).trim(), start: c.timestamp[0], end: c.timestamp[1] ?? c.timestamp[0] + 0.3 }))
      .filter((w: any) => w.text);
    self.postMessage({ type: 'result', words });
  } catch (err: any) {
    self.postMessage({ type: 'error', message: err?.message || String(err) });
  }
};
