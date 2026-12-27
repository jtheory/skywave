<p align="center">
  <img src="public/logo.svg" alt="SkyWave OSS" width="300">
</p>

<p align="center">
  <strong>Turn audio files into waveform videos for Bluesky — no backend required.</strong>
</p>

An open-source, static web app that lets musicians and audio creators share their work on Bluesky with animated waveform visualizations. Everything happens in your browser: no uploads, no server processing, no subscriptions.

## Features

- **Templates for musicians and podcasters** — Spotlight, Vinyl, Stage and Poster for tracks; Audiogram, Big Quote and Episode Card for shows
- **Visualizers** — Winamp-style full-frame visuals: Timeline, Afterglow (feedback tunnel), Oscilloscope, Hyperspace, Kaleidoscope, Ridgeline, Flow Field, Raindrops — locked to a beat grid detected from the whole track
- **Audio-reactive visuals** — bars, rings and ribbons driven by per-frame spectral analysis, so they hit on the beat by construction
- **Live preview** — what you see while it plays is exactly what gets exported
- **Captions** — auto-transcribe in the browser (Whisper), import .srt/.vtt, or paste text and let SkyWave time it; burned in word-by-word
- **Smart clipping** — pick any range up to Bluesky's 3-minute limit, or let "Find the best part" choose the most energetic section
- **1:1, 4:5 and 9:16** — every template adapts to each shape
- **Fast in-browser encoding** — WebCodecs H.264 + AAC (FFmpeg WASM fallback); nothing is uploaded until you post
- **Direct Bluesky posting** — with alt text generated from your title and transcript

## Why SkyWave?

Existing tools like Headliner and Wavve are paid SaaS platforms. Desktop tools like Wav2Bar require installation. SkyWave is free, open-source, and runs entirely in your browser.

Perfect for musicians sharing:
- Track previews & teasers
- Album announcements
- Work-in-progress clips
- Beat snippets
- Podcast audio highlights

## Tech Stack

- **Frontend:** Vite + TypeScript (vanilla, no framework)
- **Rendering:** Canvas 2D templates (`src/render/`) fed by per-frame audio features (`src/utils/audioFeatures.ts`)
- **Video encoding:** WebCodecs via [mediabunny](https://mediabunny.dev); FFmpeg.wasm fallback
- **Transcription:** transformers.js running Whisper in a Web Worker (model downloaded on first use)
- **Bluesky API:** @atproto/api
- **Hosting:** Netlify (or any static host)
- **License:** AGPL-3.0

## Getting Started

### Prerequisites

- [Bun](https://bun.sh) (or Node.js 20+ and npm)
- A Bluesky account

### Installation

```bash
# Clone the repo
git clone https://github.com/yourusername/skywave.git
cd skywave

# Install dependencies
bun install

# Start dev server
bun run dev
```

### Usage

1. **Load audio** — drop in a track or episode (MP3, WAV, M4A, FLAC…)
2. **Pick a template** — Music or Podcast tab
3. **Style it** — title, subtitle, artwork, accent colour, shape
4. **Captions** — auto-transcribe, import, or paste (recommended for speech: the feed autoplays muted)
5. **Clip** — drag the window, or "Find the best part"
6. **Create video, then post** — you only need to connect Bluesky (app password) at the moment you post

## Bluesky Video Limits

- **Max duration:** 3 minutes
- **Max file size:** 100 MB (50 MB if under 1 minute)
- **Daily limit:** 25 videos or 10 GB
- **Recommended format:** MP4 + H.264

## Roadmap

See [project_plan.md](./project_plan.md) for the full roadmap. Current priorities:

- **Phase 1:** Branding, logo, landing page
- **Phase 2:** Multiple visualization styles, aspect ratio options, encoding UX
- **Phase 3:** Audio trimming, captions, batch posting
- **Phase 4:** Community features, starter pack, showcase gallery

## Contributing

Contributions welcome! This project is in active development. Check out the [project plan](./project_plan.md) for planned features and open issues.

### Development

```bash
bun run dev          # Start dev server
bun run build        # Type-check and build for production
bun run preview      # Preview production build
```

## Security & Privacy

- **No tracking:** We don't collect analytics or user data
- **Local processing:** Audio/video never leaves your device until you choose to post (transcription runs locally too)
- **App passwords:** Use dedicated Bluesky app passwords (never your main password)
- **localStorage:** Optional credential storage (opt-in only) for convenience
- Future: OAuth integration when atproto client-side OAuth matures

## License

AGPL-3.0 — See [LICENSE](./LICENSE) for details.

## Acknowledgments

Built for the Bluesky music community. Inspired by Headliner, Wavve, and the need for an open-source alternative.

---

Made with ❤️ for musicians on Bluesky
