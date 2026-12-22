import type { VideoSource } from '../importAudio';
import { clamp, maxTime, type Project } from './model';

// Times in the arrangement and in the container are separate. The recording
// id locates the local File, never its path. A trim never changes extracted PCM.
export type VideoLane = {
  source: number;
  heightScale?: number;
  start: number;
  offset: number;
  length: number;
  duration: number;
  enabled: boolean;
  bytes: number;
  audioStart: number;
  audioOffset: number;
  signature?: string;
};

export function addVideo(project: Project, id: number, movie: VideoSource, audioDuration: number, at: number) {
  const prior = project.videos ?? [];
  // A saved arrangement can be reopened with only its audio. Relinking
  // restores the decoder without changing the clip's placement or trims.
  if (prior.some((v) => v.source === id)) return project;
  const end = movie.jpeg
    ? movie.jpeg.frames.length / (2 * movie.jpeg.rate)
    : (movie.videoEnd ?? audioDuration + movie.offset);
  const duration = Math.min(end, maxTime);
  const start = Math.max(0, at - movie.offset);
  const offset = Math.max(0, movie.offset - at);
  const length = Math.min(duration - offset, maxTime - start);
  if (!(length > 0)) return project;
  const lane: VideoLane = {
    source: id,
    start,
    offset,
    length,
    duration,
    enabled: !prior.length,
    bytes: movie.file.size,
    audioStart: movie.audioStart,
    audioOffset: movie.offset,
  };
  const trackOrder = project.trackOrder?.slice();
  if (trackOrder) {
    let at = trackOrder.length;
    while (at > 0 && typeof trackOrder[at - 1] === 'string') at--;
    trackOrder.splice(at, 0, id);
  }
  return { ...project, ...(trackOrder && { trackOrder }), videos: [...prior, lane] };
}

export function removeVideo(project: Project, id: number) {
  if (!project.videos?.some((v) => v.source === id)) return project;
  const videos = project.videos.filter((v) => v.source !== id);
  return {
    ...project,
    ...(project.trackOrder && { trackOrder: project.trackOrder.filter((key) => key !== id) }),
    videos: videos.length ? videos : undefined,
  };
}

export function enableVideo(project: Project, id?: number) {
  if (
    !project.videos ||
    project.videos.find((v) => v.enabled)?.source === id ||
    (id != null && !project.videos.some((v) => v.source === id))
  )
    return project;
  return {
    ...project,
    videos: project.videos.map((v) => (v.enabled === (v.source === id) ? v : { ...v, enabled: v.source === id })),
  };
}

export type VideoEdge = 'left' | 'right' | 'move';
export function adjustVideo(lane: VideoLane, edge: VideoEdge, time: number): VideoLane {
  const end = lane.start + lane.length;
  const min = Math.min(0.01, lane.length);
  if (edge === 'left') {
    const start = clamp(time, Math.max(0, lane.start - lane.offset), end - min);
    if (start === lane.start) return lane;
    return { ...lane, start, offset: Math.max(0, lane.offset + start - lane.start), length: end - start };
  }
  if (edge === 'right') {
    const length = clamp(time - lane.start, min, Math.min(lane.duration - lane.offset, maxTime - lane.start));
    return length === lane.length ? lane : { ...lane, length };
  }
  const start = clamp(time, 0, maxTime - lane.length);
  return start === lane.start ? lane : { ...lane, start };
}

// The shared picture decoder expects audio-relative time, then applies the
// container offset. Keep the first / last in-trim frame parked outside the clip.
export function videoCursor(lane: VideoLane, seconds: number) {
  const t = seconds - lane.start;
  return {
    inside: t >= 0 && t < lane.length,
    time: lane.offset + clamp(t, 0, Math.max(0, lane.length - 0.001)) - lane.audioOffset,
  };
}
