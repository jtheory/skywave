/**
 * FFmpeg WASM fallback encoder, used only when the browser can't encode H.264
 * with WebCodecs. Loaded lazily (the core is ~32MB).
 */
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile } from '@ffmpeg/util';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import { WAVEFORM_SETTINGS } from '../config/ffmpegSettings';

let ffmpeg: FFmpeg | null = null;
let loadingPromise: Promise<FFmpeg> | null = null;
let lastFFmpegError = '';
let currentProgressCallback: ((current: number, total: number, stage: string) => void) | null = null;

export async function getFFmpeg(): Promise<FFmpeg> {
  if (ffmpeg) return ffmpeg;
  loadingPromise ??= (async () => {
    const ff = new FFmpeg();
    ff.on('log', ({ message }) => {
      if (message.includes('Error') || message.includes('failed')) lastFFmpegError = message;
    });
    ff.on('progress', ({ progress }) => {
      if (currentProgressCallback && progress >= 0) currentProgressCallback(Math.round(progress * 100), 100, 'Encoding video');
    });
    // Single-threaded core bundled by Vite from the @ffmpeg/core package
    await ff.load({ coreURL, wasmURL });
    ffmpeg = ff;
    return ff;
  })().catch((e) => { loadingPromise = null; throw new Error(`Failed to load FFmpeg: ${e}`); });
  return loadingPromise;
}

/**
 * Create video from frame sequence and audio
 */
export async function createVideoFromFrames(
  frames: Blob[],
  audioFile: File | Uint8Array,
  fps: number = 10,
  audioExt: string = 'mp3',
  onProgress?: (current: number, total: number, stage: string) => void
): Promise<Blob> {
  const ff = await getFFmpeg();
  lastFFmpegError = '';

  console.log(`Creating video from ${frames.length} frames at ${fps} fps...`);

  try {
    // Clean up any existing files
    for (let i = 0; i < frames.length; i++) {
      try {
        await ff.deleteFile(`frame_${i.toString().padStart(5, '0')}.jpg`);
      } catch {}
    }
    try {
      await ff.deleteFile(`audio.${audioExt}`);
      await ff.deleteFile('output.mp4');
    } catch {}

    // Write frames to FFmpeg filesystem
    console.log('Writing frames to FFmpeg...');
    for (let i = 0; i < frames.length; i++) {
      const frameData = await fetchFile(frames[i]);
      const frameFileName = `frame_${i.toString().padStart(5, '0')}.jpg`;
      await ff.writeFile(frameFileName, frameData);

      // Log progress every 25%
      if (i % Math.floor(frames.length / 4) === 0) {
        console.log(`Wrote ${i + 1}/${frames.length} frames`);
      }
    }

    // Write audio file
    console.log('Writing audio file...');
    const audioData = audioFile instanceof File ? await fetchFile(audioFile) : audioFile;
    await ff.writeFile(`audio.${audioExt}`, audioData);

    // Create video from frames and audio (uses WAVEFORM_SETTINGS)
    console.log('Combining frames and audio...');

    // Set up progress callback for FFmpeg
    currentProgressCallback = onProgress || null;

    // Report encoding start
    if (onProgress) {
      onProgress(0, 100, 'Encoding video');
    }

    const result = await ff.exec([
      '-framerate', fps.toString(),
      '-i', 'frame_%05d.jpg',  // Input pattern for frame sequence
      '-i', `audio.${audioExt}`,
      '-c:v', 'libx264',
      '-preset', WAVEFORM_SETTINGS.videoPreset,
      '-crf', String(WAVEFORM_SETTINGS.videoCrf),
      '-c:a', WAVEFORM_SETTINGS.audioCodec,
      '-b:a', WAVEFORM_SETTINGS.audioBitrate,
      '-ar', WAVEFORM_SETTINGS.audioSampleRate,
      '-ac', String(WAVEFORM_SETTINGS.audioChannels),
      '-pix_fmt', WAVEFORM_SETTINGS.pixelFormat,
      '-shortest',              // Stop when audio ends
      '-movflags', WAVEFORM_SETTINGS.movFlags,
      'output.mp4'
    ]);

    // Clear progress callback
    currentProgressCallback = null;

    // Report encoding complete
    if (onProgress) {
      onProgress(100, 100, 'Encoding video');
    }

    if (result !== 0) {
      const errorDetail = lastFFmpegError || 'Unknown error during frame video creation';
      throw new Error(`FFmpeg frame video failed with code ${result}: ${errorDetail}`);
    }

    // Read output
    const data = await ff.readFile('output.mp4');
    const blobData = data instanceof Uint8Array ? data : new Uint8Array(data as any);

    console.log('Video created successfully from frames');
    return new Blob([blobData], { type: 'video/mp4' });

  } catch (error) {
    console.error('Frame video creation error:', error);
    throw error;
  } finally {
    // Cleanup
    console.log('Cleaning up temporary files...');
    try {
      // Clean up frames
      for (let i = 0; i < frames.length; i++) {
        try {
          await ff.deleteFile(`frame_${i.toString().padStart(5, '0')}.jpg`);
        } catch {}
      }
      // Clean up audio and output
      await ff.deleteFile(`audio.${audioExt}`);
      await ff.deleteFile('output.mp4');
    } catch {
      // Ignore cleanup errors
    }
  }
}