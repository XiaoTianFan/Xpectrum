import type { Spectrogram, SpectrumTile } from './audioEngine';
import type { SpectrogramTimeView } from '../store';
import { BINS, BLOCK } from './dsp/kernel';

export interface SpectrogramRenderer {
  render(data: Spectrogram, view: SpectrogramTimeView): void;
  destroy(): void;
}

// A single-channel texture with one extra column for filtering across seams.
// Keep the GPU cache below 33 MiB even for very long recordings.
const MAX_LAYERS = 128;
const STRIDE = BLOCK + 1;

// A packed level is the top 16 significant bits of a positive float's bit
// pattern (exponent and 8 mantissa bits). Only the visible 80 dB need logs.
function intensities(peak: number) {
  const table = new Uint8Array(65536);
  const power = new Float32Array(1);
  const bits = new Uint32Array(power.buffer);
  power[0] = Math.max(peak, 1e-20);
  const last = bits[0] >>> 15;
  const peakDb = 10 * Math.log10(power[0]);
  table.fill(255, last + 1);
  for (let i = last; i > 0; i--) {
    bits[0] = i << 15;
    const level = 1 + (10 * Math.log10(power[0]) - peakDb) / 80;
    if (level <= 0) break;
    table[i] = Math.round(level * 255);
  }
  return table;
}

export function createSpectrogramRenderer(canvas: HTMLCanvasElement, software = false): SpectrogramRenderer {
  // This is an event-driven canvas. Preserve completed frames between paints
  // (including on WebKit) and redraw just the changed columns after an edit.
  const gl = !software && canvas.getContext('webgl2', {
    antialias: false, depth: false, alpha: false, preserveDrawingBuffer: true,
  });
  if (!gl) return canvasRenderer(canvas.getContext('2d')!);

  const program = gl.createProgram()!;
  const vertex = compile(gl, gl.VERTEX_SHADER, `#version 300 es
    out vec2 uv;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
      uv = vec2(p.x, 1.0 - p.y);
    }`);
  const fragment = compile(gl, gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float;
    uniform highp sampler2DArray tiles;
    uniform vec2 timeRange;
    uniform float lastFrame;
    uniform float layers;
    in vec2 uv;
    out vec4 color;
    void main() {
      float f = clamp(mix(timeRange.x, timeRange.y, uv.x) - 0.5, 0.0, lastFrame);
      float tile = floor(f / ${BLOCK}.0);
      float column = (f - tile * ${BLOCK}.0 + 0.5) / ${STRIDE}.0;
      float level = texture(tiles, vec3(uv.y, column, mod(tile, layers))).r;
      vec3 rgb = mix(vec3(242,240,237), vec3(0,47,167), level);
      color = vec4(rgb / 255.0, 1.0);
    }`);
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'Shader link failed');
  gl.useProgram(program);
  const timeRange = gl.getUniformLocation(program, 'timeRange');
  const lastFrame = gl.getUniformLocation(program, 'lastFrame');
  const layers = gl.getUniformLocation(program, 'layers');
  const target = gl.TEXTURE_2D_ARRAY;
  const scratch = new Uint8Array(STRIDE * BINS);
  let table: Uint8Array;
  let lastPeak = -1;
  let texture: WebGLTexture | null = null;
  // Track the copied border independently. Its neighbor may have been
  // edited and redrawn while this layer was outside the viewport.
  let cached: ({ tile: SpectrumTile; border?: SpectrumTile } | undefined)[] = [];
  let viewport: { start: number; end: number; width: number; height: number } | undefined;

  function upload(layer: number, count: number) {
    gl.texSubImage3D(target, 0, 0, 0, layer, BINS, count, 1, gl.RED, gl.UNSIGNED_BYTE, scratch);
  }

  function pack(levels: Uint16Array, start: number, offset: number, length: number) {
    for (let i = 0; i < length; i++) scratch[offset + i] = table[levels[start + i]];
  }

  return {
    render(data, view) {
      const start = view.startX * data.frames;
      const end = view.endX * data.frames;
      const first = Math.max(0, Math.floor((start - 1) / BLOCK));
      const last = Math.min(data.tiles.length, Math.ceil((end + 1) / BLOCK));
      const { width, height } = canvas;
      // Returning from Console should cost screen pixels, not minutes
      // of audio. Allocate just the overview on first paint. Keep room
      // for a sliding full-resolution window once zoomed in.
      const overview = end - start > 4 * width || last - first > MAX_LAYERS;
      const capacity = Math.min(MAX_LAYERS, data.tiles.length, Math.ceil(4 * width / BLOCK) + 2);
      const depth = overview
        ? Math.min(capacity, Math.max(cached.length, Math.ceil(width / BLOCK)))
        : capacity;
      if (depth !== cached.length) {
        viewport = undefined;
        gl.deleteTexture(texture);
        texture = gl.createTexture();
        gl.bindTexture(target, texture);
        gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(target, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(target, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texStorage3D(target, 1, gl.R8, BINS, STRIDE, depth);
        cached = new Array(depth);
        gl.uniform1f(layers, depth);
      }
      if (lastPeak !== data.peakPower) {
        lastPeak = data.peakPower;
        table = intensities(lastPeak);
        cached.fill(undefined);
      }

      let left = 0;
      let right = width;
      if (overview) {
        // Interpolate the same two frames as the full-resolution shader,
        // including across tile seams. Only the GPU copy is screen-sized.
        const columns = Math.min(canvas.width, depth * BLOCK);
        for (let x = 0; x < columns; x++) {
          const f = Math.min(data.frames - 1, Math.max(0, start + (x + 0.5) * (end - start) / columns - 0.5));
          const frame = Math.floor(f);
          const next = Math.min(frame + 1, data.frames - 1);
          const a = data.tiles[Math.floor(frame / BLOCK)].levels;
          const b = data.tiles[Math.floor(next / BLOCK)].levels;
          const from = (frame % BLOCK) * BINS;
          const to = (next % BLOCK) * BINS;
          const mix = f - frame;
          const dest = x % BLOCK;
          for (let j = 0; j < BINS; j++) {
            const level = table[a[from + j]];
            scratch[dest * BINS + j] = level + (table[b[to + j]] - level) * mix + 0.5;
          }
          const layer = Math.floor(x / BLOCK);
          if (dest === 0 && x > 0) {
            gl.texSubImage3D(target, 0, 0, BLOCK, layer - 1, BINS, 1, 1, gl.RED, gl.UNSIGNED_BYTE, scratch);
          }
          if (dest === BLOCK - 1 || x === columns - 1) {
            cached[layer] = undefined;
            upload(layer, dest + 1);
          }
        }
        gl.uniform1f(lastFrame, columns - 1);
        gl.uniform2f(timeRange, 0, columns);
        viewport = undefined;
      } else {
        let dirtyStart = Infinity, dirtyEnd = -Infinity;
        for (let i = first; i < last; i++) {
          const layer = i % depth;
          const tile = data.tiles[i];
          const next = data.tiles[i + 1];
          const previous = cached[layer];
          if (previous?.tile === tile && previous.border === next) continue;
          pack(tile.levels, 0, 0, tile.levels.length);
          if (next) pack(next.levels, 0, BLOCK * BINS, BINS);
          upload(layer, next ? STRIDE : tile.peaks.length);
          cached[layer] = { tile, border: next };
          const changed = previous?.tile === tile ? i + 1 : i;
          dirtyStart = Math.min(dirtyStart, changed * BLOCK - 1);
          dirtyEnd = Math.max(dirtyEnd, (i + 1) * BLOCK + 1);
        }
        if (viewport?.start === start && viewport.end === end && viewport.width === width && viewport.height === height) {
          const scale = width / (end - start);
          left = Math.max(0, Math.floor((dirtyStart - start) * scale));
          right = Math.min(width, Math.ceil((dirtyEnd - start) * scale));
          if (right <= left) return;
        }
        viewport = { start, end, width, height };
        gl.uniform1f(lastFrame, data.frames - 1);
        gl.uniform2f(timeRange, start, end);
      }
      gl.viewport(0, 0, width, height);
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(left, 0, right - left, height);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    destroy() {
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
    },
  };
}

function compile(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type)!;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'Shader compilation failed');
  return shader;
}

// Only rasterize the viewport in browsers without WebGL2. A compact lookup
// table avoids repeating logarithms per screen pixel on every pan.
function canvasRenderer(ctx: CanvasRenderingContext2D): SpectrogramRenderer {
  const palette = new Uint32Array(65536);
  const rgba = new Uint8ClampedArray(palette.buffer);
  let lastPeak = -1;
  let image: ImageData;
  return {
    render(data, view) {
      const { width, height } = ctx.canvas;
      if (lastPeak !== data.peakPower) {
        lastPeak = data.peakPower;
        const table = intensities(lastPeak);
        for (let i = 0; i < palette.length; i++) {
          const k = table[i] / 255;
          rgba[4*i] = 242 * (1-k);
          rgba[4*i+1] = 240 - k * 193;
          rgba[4*i+2] = 237 - k * 70;
          rgba[4*i+3] = 255;
        }
      }
      if (image?.width !== width || image?.height !== height) image = ctx.createImageData(width, height);
      const out = new Uint32Array(image.data.buffer);
      for (let x = 0; x < width; x++) {
        const pos = view.startX + (x + 0.5) / width * (view.endX - view.startX);
        const frame = Math.floor(pos * data.frames);
        const tile = data.tiles[Math.floor(frame / BLOCK)];
        const offset = (frame % BLOCK) * BINS;
        for (let y = 0; y < height; y++) {
          const row = Math.floor((y + 0.5) / height * BINS);
          out[y * width + x] = palette[tile.levels[offset + row]];
        }
      }
      ctx.putImageData(image, 0, 0);
    },
    destroy() {},
  };
}
