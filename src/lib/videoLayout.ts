export type VideoPlacement = { x: number; y: number; width?: number };
export type VideoArea = { width: number; height: number; ratio: number };
export const initialPlacement: VideoPlacement = { x: 1, y: 0 };

function clamp(n: number, max: number) {
  return Math.min(max, Math.max(0, n));
}

// Persist position as a fraction of the free space. Rotating a tablet or
// switching views never leaves the window or either handle off the screen.
export function videoRect(area: VideoArea, placement: VideoPlacement) {
  const { width: w, height: h, ratio } = area;
  const gap = Math.min(w / 8, h / 8, w < 600 || h < 260 ? 6 : 12);
  const available = h - gap * 2;
  const minimum = Math.min(144, w - 2 * gap);
  const maximum = Math.min(w - gap * 2, Math.max(minimum, available * ratio));
  const preferred = Math.min(w < 600 ? 192 : 380, w < 600 ? w * .49 : w * .31, available * .52 * ratio);
  const width = Math.min(maximum, Math.max(minimum, placement.width ?? preferred));
  const height = Math.min(available, width / ratio);
  const spaceX = Math.max(0, w - gap * 2 - width);
  const spaceY = Math.max(0, h - gap * 2 - height);
  return { left: gap + spaceX * placement.x, top: gap + spaceY * placement.y, width, height, spaceX, spaceY, gap };
}

export function placeVideo(area: VideoArea, left: number, top: number, requestedWidth: number): VideoPlacement {
  const { width, spaceX, spaceY, gap } = videoRect(area, { ...initialPlacement, width: requestedWidth });
  return {
    width,
    x: spaceX ? clamp((left - gap) / spaceX, 1) : 1,
    y: spaceY ? clamp((top - gap) / spaceY, 1) : 0,
  };
}
