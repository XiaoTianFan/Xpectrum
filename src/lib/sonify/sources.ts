import { limits, type Raster, type Settings } from './model';
import { checkText } from './text';

export async function readText(file: File, signal: AbortSignal) {
  if (file.size > limits.maxBytes) throw Error('Choose plain text under 1 MB or paste a shorter excerpt.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const encoding =
    bytes[0] === 255 && bytes[1] === 254
      ? 'utf-16le'
      : bytes[0] === 254 && bytes[1] === 255
        ? 'utf-16be'
        : 'utf-8';
  let text: string;
  try {
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    throw Error('Save the text as UTF-8 or UTF-16 and try again.');
  }
  return checkText(text);
}

function canvas(width: number, height: number) {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  const ctx = element.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw Error('The browser could not allocate an image canvas.');
  return ctx;
}

function read(ctx: CanvasRenderingContext2D): Raster {
  const { width, height } = ctx.canvas;
  try {
    return { kind: 'image', width, height, rgba: ctx.getImageData(0, 0, width, height).data };
  } finally {
    ctx.canvas.width = 0;
  }
}

export async function readImage(file: File, signal: AbortSignal): Promise<Raster> {
  if (!file.size) throw Error('The image is empty.');
  signal.throwIfAborted();
  // Decode the first frame only. An <img> fallback handles browser-native
  // formats that do not yet have an ImageBitmap decoder (notably on Safari).
  const width = 1024,
    height = 384;
  const draw = (source: CanvasImageSource) => {
    signal.throwIfAborted();
    const ctx = canvas(width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    return read(ctx);
  };
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file, {
      resizeWidth: width,
      resizeHeight: height,
      resizeQuality: 'high',
    }).catch(() => null);
    if (bitmap)
      try {
        return draw(bitmap);
      } finally {
        bitmap.close();
      }
  }
  signal.throwIfAborted();
  const url = URL.createObjectURL(file);
  const img = new Image();
  const abort = () => img.removeAttribute('src');
  signal.addEventListener('abort', abort, { once: true });
  try {
    img.src = url;
    await img.decode();
    return draw(img);
  } catch {
    signal.throwIfAborted();
    throw Error('This browser could not open that picture. Try PNG, JPEG or WebP.');
  } finally {
    signal.removeEventListener('abort', abort);
    URL.revokeObjectURL(url);
  }
}

export function typeset(text: string, weight: Settings['weight']): Raster {
  const label = checkText(text).trim().replace(/\s+/gu, ' ');
  if ([...label].length > limits.maxGlyphs)
    throw Error('Use at most 160 characters for visible text, or switch to Token pulses.');
  // Let the browser shape joined scripts, combining marks and emoji in
  // one run. Fit the actual ink bounds, including descenders and accents.
  const ctx = canvas(32, 32);
  const font = (weight === 'bold' ? '700' : '400') + ' 192px system-ui, sans-serif';
  ctx.font = font;
  ctx.textAlign = 'left';
  const m = ctx.measureText(label);
  const left = m.actualBoundingBoxLeft || 0,
    top = m.actualBoundingBoxAscent || 158;
  const w = Math.max(1, left + (m.actualBoundingBoxRight || m.width)),
    h = Math.max(1, top + (m.actualBoundingBoxDescent || 0));
  ctx.canvas.width = Math.max(512, Math.min(4096, Math.ceil(w)));
  ctx.canvas.height = 256;
  ctx.font = font;
  ctx.textAlign = 'left';
  ctx.fillStyle = 'white';
  ctx.scale((ctx.canvas.width * 0.94) / w, (ctx.canvas.height * 0.85) / h);
  ctx.fillText(label, left + (w * 0.03) / 0.94, top + (h * 0.075) / 0.85);
  // Glyph coverage, not the color of an emoji, sets amplitude.
  const out = read(ctx);
  const a = out.rgba;
  for (let p = 0; p < a.length; p += 4) {
    a[p] = a[p + 1] = a[p + 2] = a[p + 3];
    a[p + 3] = 255;
  }
  return out;
}
