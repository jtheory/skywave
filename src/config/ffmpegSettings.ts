/**
 * Centralized FFmpeg production settings
 * All encoding settings used by the app should be defined here
 */

/**
 * FFmpeg settings for the fallback encoder (frames + audio -> MP4).
 * The primary WebCodecs exporter is configured in utils/videoExport.ts.
 */
export const WAVEFORM_SETTINGS = {
  // Video encoding (when converting frames to video)
  videoPreset: 'fast',
  videoCrf: 23,

  // Audio encoding
  audioCodec: 'aac',
  audioBitrate: '128k',
  audioSampleRate: '44100',
  audioChannels: 2,

  // Optimization flags
  pixelFormat: 'yuv420p',
  movFlags: '+faststart',
  shortest: true,
} as const;
