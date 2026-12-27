# Claude Code Instructions

## Project Overview

**SkyWave OSS** — An open-source, static web app that lets musicians turn audio files into video posts with waveform visualizations for Bluesky.

### What It Does
- Load audio, pick a template (music or podcast), style it, add captions, choose a clip
- Render audio-reactive visuals from per-frame spectral analysis (live preview == export)
- Encode in-browser with WebCodecs + mediabunny (FFmpeg WASM fallback)
- Post directly to Bluesky

### Architecture
- Static web app (Vite + TypeScript)
- `src/utils/audioFeatures.ts` — per-frame band levels / onsets / kick; best-section finder
- `src/render/` — `kit.ts` drawing primitives, `templates.ts` (one draw() per template), `visualizers.ts` (full-frame visualizers, some with an fx() feedback pass), `engine.ts` (smoothing, feedback buffers, warm-up so preview == export)
- `src/utils/videoExport.ts` — WebCodecs/mediabunny export, FFmpeg fallback (`ffmpegCore.ts`)
- `src/utils/captions.ts` + `src/workers/transcribe.worker.ts` — captions (SRT/VTT, pasted text timing, Whisper)
- Direct Bluesky API integration via @atproto/api
- Deployed on Netlify
- Auth: App passwords stored in localStorage (opt-in)

### Current State
**Working:** 13 templates (4 music, 6 visualizer, 3 podcast) in 1:1 / 4:5 / 9:16, live preview, clip selection + "find the best part", captions (import / paste-and-time / Whisper), WebCodecs export, posting with generated alt text. Editor works without login; Bluesky connect is only needed to post.

**Next priorities:** OAuth instead of app passwords, Bluesky video-service upload with processing status, more templates, user testing with real tracks and episodes.

## Important Rules

- **NEVER commit changes unless explicitly asked** - Always let the user test first before committing
- Only create git commits when the user specifically requests it
- **NEVER proactively create documentation files** unless explicitly requested

## Current Focus

Phase 1 (Branding & Identity) and Phase 2 (Core Polish) — see project_plan.md for full roadmap.

## In-browser ffmpeg (fallback encoder) — production checks

ffmpeg.wasm is only the fallback now (WebCodecs is the main encoder). The
risks noted earlier for this setup are resolved; keep it that way:

- **ESM core, not UMD.** `@ffmpeg/ffmpeg` 0.12 starts a module worker; the
  core is imported as `@ffmpeg/core?url` / `@ffmpeg/core/wasm?url`, which
  resolve to `dist/esm`. Verified on a production build (`vite preview`).
- **No COOP/COEP needed.** The single-threaded core doesn't use
  SharedArrayBuffer, so the host needs no special headers.
- **No stale caches.** Vite fingerprints the core files (`ffmpeg-core-<hash>`);
  nothing lives in `public/ffmpeg/` any more.
- No `ffmpeg-core.worker.js`: that belongs to the multi-threaded core.

## Visualization R&D

`viz-dev.html` (open via the dev server at `/viz-dev.html`) is a standalone
harness for exploring audio-reactive models with live sliders: Flow Field,
Physarum v2, Metaballs, Radial Burst, Raindrops, plus a tempo/phase beat
tracker. Winners get ported into `src/render/` as templates, which must be
deterministic per frame (seeded RNG, warm-up) so preview == export.
