export interface SpectrogramTextureData {
  pixels: Uint8ClampedArray;
  frames: number;
  bins: number;
}

export interface SpectrogramViewport {
  startX: number;
  endX: number;
}

interface RendererResources {
  program: WebGLProgram;
  positionBuffer: WebGLBuffer;
  texCoordBuffer: WebGLBuffer;
  texture: WebGLTexture;
  positionLocation: number;
  texCoordLocation: number;
  textureLocation: WebGLUniformLocation;
}

export interface SpectrogramRenderer {
  readonly mode: 'webgl2';
  uploadSpectrogram(data: SpectrogramTextureData): void;
  updateSpectrogramTile(data: SpectrogramTextureData & { x: number; y: number }): void;
  renderViewport(view?: SpectrogramViewport): void;
  destroy(): void;
}

export function createSpectrogramRenderer(canvas: HTMLCanvasElement): SpectrogramRenderer | null {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    preserveDrawingBuffer: false,
  });

  if (!gl) return null;

  const resources = createResources(gl);
  let hasTexture = false;
  const maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;

  gl.useProgram(resources.program);
  gl.uniform1i(resources.textureLocation, 0);
  gl.clearColor(242 / 255, 240 / 255, 237 / 255, 1);

  return {
    mode: 'webgl2',
    uploadSpectrogram(data) {
      const textureData = prepareTextureData(data, maxTextureSize);
      if (!textureData) {
        hasTexture = false;
        this.renderViewport();
        return;
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, resources.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        textureData.frames,
        textureData.bins,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        textureData.pixels,
      );
      hasTexture = true;
      this.renderViewport();
    },

    updateSpectrogramTile(data) {
      if (data.frames <= 0 || data.bins <= 0 || data.x < 0 || data.y < 0) {
        return;
      }

      if (!hasTexture) {
        this.uploadSpectrogram(data);
        return;
      }

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, resources.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        data.x,
        data.y,
        data.frames,
        data.bins,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data.pixels,
      );
      this.renderViewport();
    },

    renderViewport(view = { startX: 0, endX: 1 }) {
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!hasTexture) return;

      gl.useProgram(resources.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, resources.positionBuffer);
      gl.enableVertexAttribArray(resources.positionLocation);
      gl.vertexAttribPointer(resources.positionLocation, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, resources.texCoordBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, getTextureCoordinates(view), gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(resources.texCoordLocation);
      gl.vertexAttribPointer(resources.texCoordLocation, 2, gl.FLOAT, false, 0, 0);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, resources.texture);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    },

    destroy() {
      gl.deleteBuffer(resources.positionBuffer);
      gl.deleteBuffer(resources.texCoordBuffer);
      gl.deleteTexture(resources.texture);
      gl.deleteProgram(resources.program);
    },
  };
}

function createResources(gl: WebGL2RenderingContext): RendererResources {
  const vertexShader = compileShader(
    gl,
    gl.VERTEX_SHADER,
    `#version 300 es
    in vec2 a_position;
    in vec2 a_texCoord;
    out vec2 v_texCoord;

    void main() {
      gl_Position = vec4(a_position, 0.0, 1.0);
      v_texCoord = a_texCoord;
    }`,
  );

  const fragmentShader = compileShader(
    gl,
    gl.FRAGMENT_SHADER,
    `#version 300 es
    precision mediump float;

    uniform sampler2D u_spectrogram;
    in vec2 v_texCoord;
    out vec4 outColor;

    void main() {
      vec4 sampleValue = texture(u_spectrogram, v_texCoord);
      outColor = vec4(sampleValue.rgb, 1.0);
    }`,
  );

  const program = gl.createProgram();
  if (!program) throw new Error('Unable to create WebGL program.');

  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);

  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`Unable to link WebGL program: ${info}`);
  }

  const positionBuffer = gl.createBuffer();
  const texCoordBuffer = gl.createBuffer();
  const texture = gl.createTexture();
  const textureLocation = gl.getUniformLocation(program, 'u_spectrogram');

  if (!positionBuffer || !texCoordBuffer || !texture || !textureLocation) {
    throw new Error('Unable to allocate WebGL resources.');
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  gl.bindBuffer(gl.ARRAY_BUFFER, texCoordBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, getTextureCoordinates({ startX: 0, endX: 1 }), gl.DYNAMIC_DRAW);

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  return {
    program,
    positionBuffer,
    texCoordBuffer,
    texture,
    positionLocation: gl.getAttribLocation(program, 'a_position'),
    texCoordLocation: gl.getAttribLocation(program, 'a_texCoord'),
    textureLocation,
  };
}

function getTextureCoordinates(view: SpectrogramViewport) {
  const startX = Math.max(0, Math.min(1, Math.min(view.startX, view.endX)));
  const endX = Math.max(0, Math.min(1, Math.max(view.startX, view.endX)));
  return new Float32Array([startX, 1, endX, 1, startX, 0, endX, 0]);
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to create WebGL shader.');

  gl.shaderSource(shader, source);
  gl.compileShader(shader);

  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'unknown compile error';
    gl.deleteShader(shader);
    throw new Error(`Unable to compile WebGL shader: ${info}`);
  }

  return shader;
}

function prepareTextureData(data: SpectrogramTextureData, maxTextureSize: number): SpectrogramTextureData | null {
  const frames = Math.floor(data.frames);
  const bins = Math.floor(data.bins);

  if (frames <= 0 || bins <= 0 || data.pixels.length < frames * bins * 4) {
    return null;
  }

  if (frames <= maxTextureSize && bins <= maxTextureSize) {
    return {
      pixels: data.pixels,
      frames,
      bins,
    };
  }

  const targetFrames = Math.max(1, Math.min(frames, maxTextureSize));
  const targetBins = Math.max(1, Math.min(bins, maxTextureSize));
  const pixels = new Uint8ClampedArray(targetFrames * targetBins * 4);

  for (let y = 0; y < targetBins; y++) {
    const sourceY = Math.min(bins - 1, Math.floor((y / targetBins) * bins));
    for (let x = 0; x < targetFrames; x++) {
      const sourceX = Math.min(frames - 1, Math.floor((x / targetFrames) * frames));
      const sourceOffset = (sourceY * frames + sourceX) * 4;
      const targetOffset = (y * targetFrames + x) * 4;
      pixels[targetOffset] = data.pixels[sourceOffset];
      pixels[targetOffset + 1] = data.pixels[sourceOffset + 1];
      pixels[targetOffset + 2] = data.pixels[sourceOffset + 2];
      pixels[targetOffset + 3] = data.pixels[sourceOffset + 3];
    }
  }

  return {
    pixels,
    frames: targetFrames,
    bins: targetBins,
  };
}
