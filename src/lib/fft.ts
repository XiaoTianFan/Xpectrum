type Samples = Float32Array | Float64Array;

export function fft(real: Samples, imag: Samples) {
  const n = real.length;
  if ((n & (n - 1)) !== 0) throw new Error("n must be a power of 2");
  
  // Bit reversal
  let j = 0;
  for (let i = 0; i < n - 1; i++) {
    if (i < j) {
      let temp = real[i]; real[i] = real[j]; real[j] = temp;
      temp = imag[i]; imag[i] = imag[j]; imag[j] = temp;
    }
    let m = n >> 1;
    while (j >= m) { j -= m; m >>= 1; }
    j += m;
  }
  
  // Butterflies
  for (let m = 2; m <= n; m <<= 1) {
    let m2 = m >> 1;
    let wmReal = Math.cos(-2 * Math.PI / m);
    let wmImag = Math.sin(-2 * Math.PI / m);
    for (let k = 0; k < n; k += m) {
      let wReal = 1;
      let wImag = 0;
      for (let j = 0; j < m2; j++) {
        let i = k + j;
        let i_m2 = i + m2;
        let tReal = wReal * real[i_m2] - wImag * imag[i_m2];
        let tImag = wReal * imag[i_m2] + wImag * real[i_m2];
        let uReal = real[i];
        let uImag = imag[i];
        real[i] = uReal + tReal;
        imag[i] = uImag + tImag;
        real[i_m2] = uReal - tReal;
        imag[i_m2] = uImag - tImag;
        let wTemp = wReal * wmReal - wImag * wmImag;
        wImag = wReal * wmImag + wImag * wmReal;
        wReal = wTemp;
      }
    }
  }
}

export function inverseFft(real: Samples, imag: Samples) {
  const n = real.length;
  fft(imag, real);
  for (let i = 0; i < n; i++) {
    real[i] /= n;
    imag[i] /= n;
  }
}

export function stft(buffer: Float32Array, windowSize: number, hopSize: number) {
  const frames = Math.max(1, Math.floor((buffer.length - windowSize) / hopSize) + 1);
  const outReal: Float32Array[] = [];
  const outImag: Float32Array[] = [];
  
  const window = new Float32Array(windowSize);
  for(let i=0; i<windowSize; i++) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (windowSize - 1)));
  }
  
  for (let i = 0; i < frames; i++) {
    const offset = i * hopSize;
    const r = new Float32Array(windowSize);
    const im = new Float32Array(windowSize);
    for (let j = 0; j < windowSize; j++) {
      r[j] = (buffer[offset + j] ?? 0) * window[j];
    }
    fft(r, im);
    outReal.push(r);
    outImag.push(im);
  }
  return { real: outReal, imag: outImag, frames };
}

export function istft(stftReal: Float32Array[], stftImag: Float32Array[], windowSize: number, hopSize: number, length: number) {
  const out = new Float32Array(length);
  const overlapCount = new Float32Array(length);
  
  const window = new Float32Array(windowSize);
  for(let i=0; i<windowSize; i++) {
    window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (windowSize - 1)));
  }
  
  for (let i = 0; i < stftReal.length; i++) {
    const r = new Float32Array(stftReal[i]);
    const im = new Float32Array(stftImag[i]);
    inverseFft(r, im);
    
    const offset = i * hopSize;
    for (let j = 0; j < windowSize; j++) {
      const sample = r[j] * window[j];
      if (offset + j < length) {
        out[offset + j] += sample;
        overlapCount[offset + j] += (window[j] * window[j]);
      }
    }
  }
  
  for (let i = 0; i < length; i++) {
    if (overlapCount[i] > 1e-10) {
      out[i] /= overlapCount[i];
    }
  }
  return out;
}
