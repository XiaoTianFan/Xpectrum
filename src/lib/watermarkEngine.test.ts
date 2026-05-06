import assert from 'node:assert/strict';
import { stft, istft } from './fft';
import { HOP_SIZE, WINDOW_SIZE } from './audioEngine';
import {
  configFromDetectorToken,
  createDetectorToken,
  detectWatermarkInSTFT,
  embedWatermarkInSTFT,
} from './watermarkEngine';
import { FingerprintConfig } from '../store';

const sampleRate = 44100;
const seconds = 8;
const length = sampleRate * seconds;
const source = makeTestSignal(length, sampleRate);
const analysis = stft(source, WINDOW_SIZE, HOP_SIZE);

const config: FingerprintConfig = {
  payload: 'PROJECT-0421-A',
  secretKey: '00112233445566778899aabbccddeeff',
  detectorToken: '',
  strength: 80,
  minFrequency: 800,
  maxFrequency: 6500,
  redundancy: 8,
};

const token = createDetectorToken(config);
const detectConfig = configFromDetectorToken({ ...config, payload: '' }, token);

assert.equal(detectConfig.secretKey, config.secretKey);
assert.equal(detectConfig.minFrequency, config.minFrequency);
assert.equal(detectConfig.maxFrequency, config.maxFrequency);
assert.equal(detectConfig.redundancy, config.redundancy);

const embedded = await embedWatermarkInSTFT({
  stftReal: [analysis.real],
  stftImag: [analysis.imag],
  frames: analysis.frames,
  bins: WINDOW_SIZE / 2,
  sampleRate,
  config,
});

const rebuilt = istft(embedded.stftReal[0], embedded.stftImag[0], WINDOW_SIZE, HOP_SIZE, length);
const rebuiltAnalysis = stft(rebuilt, WINDOW_SIZE, HOP_SIZE);
const detected = await detectWatermarkInSTFT({
  stftReal: [rebuiltAnalysis.real],
  stftImag: [rebuiltAnalysis.imag],
  frames: rebuiltAnalysis.frames,
  bins: WINDOW_SIZE / 2,
  sampleRate,
  config: detectConfig,
});

assert.equal(detected.status, 'detected');
assert.equal(detected.payload, config.payload);
assert.equal(detected.validAuth, true);

const wrongConfig = {
  ...configFromDetectorToken({ ...config, payload: '' }, token),
  minFrequency: 1200,
  maxFrequency: 7200,
};
const wrongSettings = await detectWatermarkInSTFT({
  stftReal: [rebuiltAnalysis.real],
  stftImag: [rebuiltAnalysis.imag],
  frames: rebuiltAnalysis.frames,
  bins: WINDOW_SIZE / 2,
  sampleRate,
  config: wrongConfig,
});

assert.notEqual(wrongSettings.status, 'detected');

function makeTestSignal(size: number, rate: number) {
  const signal = new Float32Array(size);
  let seed = 123456;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };

  for (let index = 0; index < size; index++) {
    signal[index] =
      0.08 * Math.sin((2 * Math.PI * 440 * index) / rate) +
      0.06 * Math.sin((2 * Math.PI * 1800 * index) / rate) +
      0.05 * Math.sin((2 * Math.PI * 4200 * index) / rate) +
      0.015 * (random() * 2 - 1);
  }

  return signal;
}
