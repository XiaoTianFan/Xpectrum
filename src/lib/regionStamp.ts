import type { Region } from './dsp/region';
import { frequencyToNormalized, normalizedToFrequency } from './spectrogramView';

// One mel remap for all channels. Keep a single reusable destination, and
// skip rows that still sample the same source, including transparent ones.
export function remapRows(source: Uint32Array, width: number, height: number, rate: number, channels: number) {
  const pane = height / channels;
  const result = new Uint32Array(source.length);
  const rows = new Int32Array(pane).fill(-1);
  const frequencies = Float64Array.from({ length: pane }, (_, i) => normalizedToFrequency((i + 0.5) / pane, rate));
  return (shift: number) => {
    for (let i = 0; i < pane; i++) {
      const hz = frequencies[i] - shift;
      const row =
        hz < 0 || hz >= rate / 2 ? -1 : Math.min(pane - 1, Math.floor(frequencyToNormalized(hz, rate) * pane));
      if (rows[i] === row) continue;
      rows[i] = row;
      for (let c = 0; c < channels; c++) {
        const to = (c * pane + i) * width;
        if (row < 0) result.fill(0, to, to + width);
        else {
          const from = (c * pane + row) * width;
          result.set(source.subarray(from, from + width), to);
        }
      }
    }
    return result;
  };
}

function softwareStamp(canvas: HTMLCanvasElement, stamp: ImageData, clip: Region) {
  const { width, height } = stamp;
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  if (clip.full) return () => ctx.putImageData(stamp, 0, 0);
  const pixels = new Uint32Array(stamp.data.buffer);
  const remap = remapRows(pixels, width, height, clip.audio.sampleRate, clip.audio.numberOfChannels);
  let image: ImageData;
  return (bins: number) => {
    if (!bins) return ctx.putImageData(stamp, 0, 0);
    const rows = remap(bins * clip.step);
    image ??= new ImageData(new Uint8ClampedArray(rows.buffer), width, height);
    ctx.putImageData(image, 0, 0);
  };
}

// Keep the masked pixels on the GPU for the lifetime of a placement.
// Only a single Hz offset changes as the pointer moves vertically.
function gpuStamp(gl: WebGL2RenderingContext, clip: Region) {
  const program = gl.createProgram();
  function attach(type: number, source: string) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  attach(
    gl.VERTEX_SHADER,
    `#version 300 es
    out vec2 uv;
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 2.0 : 0.0, gl_VertexID == 2 ? 2.0 : 0.0);
      gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
      uv = vec2(p.x, 1.0 - p.y);
    }`,
  );
  attach(
    gl.FRAGMENT_SHADER,
    `#version 300 es
    precision highp float;
    in vec2 uv;
    uniform sampler2D stamp;
    uniform float shift, channels, melMax;
    out vec4 color;
    void main() {
      float row = uv.y * channels;
      float hz = exp2((1.0 - fract(row)) * melMax) - shift;
      float y = 1.0 - log2(max(hz, 1.0)) / melMax;
      color = hz < 1.0 || y < 0.0 ? vec4(0) :
        texture(stamp, vec2(uv.x, (floor(row) + min(y, 0.99999)) / channels));
    }`,
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const texture = gl.createTexture();
  const shift = gl.getUniformLocation(program, 'shift');
  gl.uniform1f(gl.getUniformLocation(program, 'channels'), clip.audio.numberOfChannels);
  gl.uniform1f(gl.getUniformLocation(program, 'melMax'), Math.log2(1 + clip.audio.sampleRate / 1400));
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  return (stamp: ImageData) => {
    gl.canvas.width = stamp.width;
    gl.canvas.height = stamp.height;
    gl.viewport(0, 0, stamp.width, stamp.height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, stamp);
    return (bins: number) => {
      gl.uniform1f(shift, (bins * clip.step) / 700);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
  };
}

export function mountStamp(host: HTMLElement, clip: Region) {
  let canvas = document.createElement('canvas');
  const gl =
    clip.minBin !== clip.maxBin &&
    canvas.getContext('webgl2', {
      antialias: false,
      depth: false,
      preserveDrawingBuffer: true,
    });
  let upload = gl && gpuStamp(gl, clip);
  let image: ImageData;
  let lastBins = 0;
  let draw: (bins: number) => void;
  function fallback() {
    const next = document.createElement('canvas');
    canvas.replaceWith(next);
    canvas = next;
    upload = null;
    if (image) {
      draw = softwareStamp(canvas, image, clip);
      draw(lastBins);
    }
  }
  if (gl && !upload) fallback();
  if (upload) canvas.addEventListener('webglcontextlost', fallback, { once: true });
  host.prepend(canvas);
  return {
    paint(stamp: ImageData, bins: number) {
      if (stamp !== image) {
        image = stamp;
        draw = upload ? upload(image) : softwareStamp(canvas, image, clip);
      }
      lastBins = bins;
      draw(bins);
    },
    destroy() {
      canvas.removeEventListener('webglcontextlost', fallback);
      canvas.remove();
      if (gl) gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
