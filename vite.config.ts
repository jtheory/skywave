import { defineConfig } from 'vite'

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    port: 3003,
  },
  optimizeDeps: {
    // FFmpeg and transformers.js load their own workers/WASM at runtime
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util', '@huggingface/transformers'],
  },
  worker: {
    format: 'es',
  },
})
