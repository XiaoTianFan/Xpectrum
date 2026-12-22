import { z } from 'zod';
import type { VideoSource } from '../importAudio';
import type { VideoLane } from './video';
import { maxTime, type Library } from './model';

const seconds = z.number().min(0).max(maxTime);
export const videoLanesSchema = z
  .array(
    z
      .object({
        source: z.int().min(0).max(65535),
        heightScale: z.number().min(0.1).max(8).optional(),
        start: seconds,
        offset: seconds,
        duration: seconds.positive(),
        length: seconds.positive(),
        bytes: z.int().positive(),
        enabled: z.boolean(),
        audioStart: z.number().nonnegative(),
        audioOffset: seconds,
        signature: z
          .string()
          .regex(/^[0-9a-f]{64}$/)
          .optional(),
      })
      .refine(
        (lane) =>
          lane.offset + lane.length <= lane.duration + 1e-8 &&
          lane.start + lane.length <= maxTime + 1e-8 &&
          lane.audioOffset <= lane.audioStart + 1e-8,
      ),
  )
  .max(512)
  .refine(
    (lanes) => new Set(lanes.map((v) => v.source)).size === lanes.length && lanes.filter((v) => v.enabled).length <= 1,
  );

// Catch accidental relinking to a different take even when filenames or
// recording lengths coincide. Bound I/O for long movies to 192 KiB per source.
async function movieSignature(file: File) {
  if (!globalThis.crypto?.subtle) return;
  const n = 64 * 1024;
  const parts =
    file.size <= n * 3
      ? [file]
      : [file.slice(0, n), file.slice((file.size - n) / 2, (file.size + n) / 2), file.slice(-n)];
  const data = await new Blob(parts).arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function identifyVideos(videos: VideoLane[], lib: Library, signal: AbortSignal) {
  for (const lane of videos) {
    signal.throwIfAborted();
    const file = lib.get(lane.source)?.video?.file;
    // An unavailable original must not prevent saving the audio project.
    if (file && !lane.signature) lane.signature = await movieSignature(file).catch(() => undefined);
  }
}

export async function openLinkedVideo(lane: VideoLane, file: File): Promise<VideoSource> {
  if (file.size !== lane.bytes || (lane.signature && lane.signature !== (await movieSignature(file))))
    throw new Error('This file does not match the original video. Choose the same recording used in the session.');
  const head = new DataView(await file.slice(0, 65536).arrayBuffer());
  const video: VideoSource = { file, offset: lane.audioOffset, audioStart: lane.audioStart, videoEnd: lane.duration };
  if (head.byteLength >= 12 && head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x41564920) {
    const { extractAviTrack } = await import('../aviAudio');
    const avi = await extractAviTrack(file, head);
    if (avi?.hasVideo) return { ...video, jpeg: avi.jpeg };
  } else {
    const { openVideoInput } = await import('../videoAudio');
    const input = openVideoInput(file, head);
    try {
      if ((await input.canRead()) && (await input.getPrimaryVideoTrack())) return video;
    } finally {
      input.dispose();
    }
  }
  throw new Error('Could not find a video stream. Choose the original video file.');
}
