# Export Settings

Video is exported with **WebCodecs** (H.264 + AAC, MP4) via mediabunny — see `src/utils/videoExport.ts`:

- Resolution: 1080 on the short side (1080×1080, 1080×1350, 1080×1920)
- 30 fps, keyframe every 2s
- Bitrate scales with pixel count and is capped so a clip stays under ~45 MB (Bluesky's upload limit is 100 MB)
- Audio: AAC 160 kbps; where the browser has no native AAC encoder, `@mediabunny/aac-encoder` (WASM) is used

## Fallback

Browsers without WebCodecs H.264 render JPEG frames at 720p and encode with FFmpeg WASM. Those settings live in `src/config/ffmpegSettings.ts`.
