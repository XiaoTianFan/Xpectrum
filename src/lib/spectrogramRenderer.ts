export interface SpectrogramTextureData {
  pixels: Uint8ClampedArray;
  frames: number;
  bins: number;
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
  renderViewport(): void;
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

  gl.useProgram(resources.program);
  gl.uniform1i(resources.textureLocation, 0);
  gl.clearColor(0.96, 0.96, 0.95, 1);

  return {
    mode: 'webgl2',
    uploadSpectrogram(data) {
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, resources.texture);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        data.frames,
        data.bins,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        data.pixels,
      );
      hasTexture = true;
      this.renderViewport();
    },

    updateSpectrogramTile(data) {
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

    renderViewport() {
      gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (!hasTexture) return;

      gl.useProgram(resources.program);
      gl.bindBuffer(gl.ARRAY_BUFFER, resources.positionBuffer);
      gl.enableVertexAttribArray(resources.positionLocation);
      gl.vertexAttribPointer(resources.positionLocation, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, resources.texCoordBuffer);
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
      outColor = vec4(sampleValue.rgb, sampleValue.a * 0.82);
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
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), gl.STATIC_DRAW);

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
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
