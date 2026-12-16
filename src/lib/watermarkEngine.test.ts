import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stft, istft } from './fft';
import { processFingerprint } from './dsp/fingerprint';
import { wasmKernel } from './dsp/kernel';
import { HOP_SIZE, WINDOW_SIZE } from './audioEngine';
import {
  configFromPublicDetectorToken,
  createPublicDetectorToken,
  detectWatermarkInSTFT,
  embedWatermarkInSTFT,
  generatePrivateEmbedKeyToken,
} from './watermarkEngine';
import { FingerprintConfig } from '../store';

const sampleRate = 44100;
const seconds = 45;
const length = sampleRate * seconds;
const source = makeTestSignal(length, sampleRate);
const analysis = stft(source, WINDOW_SIZE, HOP_SIZE);
const privateEmbedKey = await generatePrivateEmbedKeyToken();

assert.ok(privateEmbedKey.startsWith('xwm-sk1.'));

const config = makeConfig(16);
const publicDetectorToken = await createPublicDetectorToken(config);
const detectConfig = configFromPublicDetectorToken({ ...config, payload: '' }, publicDetectorToken);

assert.ok(publicDetectorToken.startsWith('xwm-pub1.'));
assert.equal('d' in readTokenPayload(publicDetectorToken).publicJwk, false);
assert.equal(detectConfig.redundancy, 16);
assert.equal(detectConfig.privateEmbedKey, config.privateEmbedKey);

await assertRebuildDetection(config, publicDetectorToken);
await assertRedundancyRoundTrip(8);
await assertRedundancyRoundTrip(32);
await assertWrongPublicTokenFails(config, publicDetectorToken);
await assertCapacityFailure();

async function assertRebuildDetection(baseConfig: FingerprintConfig, publicToken: string) {
  const embedded = await embedWatermarkInSTFT({
    stftReal: [analysis.real],
    stftImag: [analysis.imag],
    frames: analysis.frames,
    bins: WINDOW_SIZE / 2,
    sampleRate,
    config: { ...baseConfig, publicDetectorToken: publicToken },
  });

  const rebuilt = istft(embedded.stftReal[0], embedded.stftImag[0], WINDOW_SIZE, HOP_SIZE, length);
  const rebuiltAnalysis = stft(rebuilt, WINDOW_SIZE, HOP_SIZE);
  const detected = await detectWatermarkInSTFT({
    stftReal: [rebuiltAnalysis.real],
    stftImag: [rebuiltAnalysis.imag],
    frames: rebuiltAnalysis.frames,
    bins: WINDOW_SIZE / 2,
    sampleRate,
    config: configFromPublicDetectorToken(baseConfig, publicToken),
  });

  assert.equal(detected.status, 'detected');
  assert.equal(detected.payload, baseConfig.payload);
  assert.equal(detected.validAuth, true);

  // Both directions must work across the full-complex and compact-band
  // implementations, including a real inverse transform in each direction.
  const bytes = await readFile(new URL('./dsp/kernel.wasm', import.meta.url));
  const kernel = wasmKernel((await WebAssembly.instantiate(bytes)).instance);
  const params = { frames: analysis.frames, sampleRate, config: { ...baseConfig, publicDetectorToken: publicToken } };
  const check = await processFingerprint(kernel, {
    ...params, config: { ...params.config, privateEmbedKey: '' }, embed: false, samples: [rebuilt],
  });
  assert.equal(check.detection.payload, baseConfig.payload);
  assert.equal(check.detection.validAuth, true);

  const compact = await processFingerprint(kernel, { ...params, embed: true, samples: [source.slice()] });
  assert.ok(compact.edit);
  const reference = stft(compact.edit.samples[0], WINDOW_SIZE, HOP_SIZE);
  const verification = await detectWatermarkInSTFT({
    ...params, bins: WINDOW_SIZE / 2, stftReal: [reference.real], stftImag: [reference.imag],
  });
  assert.equal(verification.payload, baseConfig.payload);
  assert.equal(verification.validAuth, true);
  const malformed = writePublicToken({ ...readTokenPayload(publicToken), maxFrequency: 'bad' });
  await assert.rejects(processFingerprint(kernel, {
    ...params, embed: false, samples: [source], config: { ...params.config, publicDetectorToken: malformed },
  }), /frequency profile is invalid/);
}

async function assertRedundancyRoundTrip(redundancy: number) {
  const currentConfig = makeConfig(redundancy);
  const publicToken = await createPublicDetectorToken(currentConfig);
  const embedded = await embedWatermarkInSTFT({
    stftReal: [analysis.real],
    stftImag: [analysis.imag],
    frames: analysis.frames,
    bins: WINDOW_SIZE / 2,
    sampleRate,
    config: { ...currentConfig, publicDetectorToken: publicToken },
  });
  const detected = await detectWatermarkInSTFT({
    stftReal: embedded.stftReal,
    stftImag: embedded.stftImag,
    frames: analysis.frames,
    bins: WINDOW_SIZE / 2,
    sampleRate,
    config: configFromPublicDetectorToken(currentConfig, publicToken),
  });

  assert.equal(detected.status, 'detected');
  assert.equal(detected.validAuth, true);
}

async function assertWrongPublicTokenFails(baseConfig: FingerprintConfig, publicToken: string) {
  const wrongPrivateKey = await generatePrivateEmbedKeyToken();
  const wrongPublicToken = await createPublicDetectorToken({ ...baseConfig, privateEmbedKey: wrongPrivateKey });
  const tamperedPublicToken = replacePublicKey(publicToken, wrongPublicToken);
  const embedded = await embedWatermarkInSTFT({
    stftReal: [analysis.real],
    stftImag: [analysis.imag],
    frames: analysis.frames,
    bins: WINDOW_SIZE / 2,
    sampleRate,
    config: { ...baseConfig, publicDetectorToken: publicToken },
  });
  const detected = await detectWatermarkInSTFT({
    stftReal: embedded.stftReal,
    stftImag: embedded.stftImag,
    frames: analysis.frames,
    bins: WINDOW_SIZE / 2,
    sampleRate,
    config: configFromPublicDetectorToken(baseConfig, tamperedPublicToken),
  });

  assert.notEqual(detected.status, 'detected');
  assert.equal(detected.validAuth, false);
}

async function assertCapacityFailure() {
  const shortSource = makeTestSignal(sampleRate * 2, sampleRate);
  const shortAnalysis = stft(shortSource, WINDOW_SIZE, HOP_SIZE);
  const highRedundancyConfig = makeConfig(32);
  const publicToken = await createPublicDetectorToken(highRedundancyConfig);

  await assert.rejects(
    () => embedWatermarkInSTFT({
      stftReal: [shortAnalysis.real],
      stftImag: [shortAnalysis.imag],
      frames: shortAnalysis.frames,
      bins: WINDOW_SIZE / 2,
      sampleRate,
      config: { ...highRedundancyConfig, publicDetectorToken: publicToken },
    }),
    /too short|redundancy/i,
  );
}

function makeConfig(redundancy: number): FingerprintConfig {
  return {
    payload: 'PROJECT-0421-A',
    privateEmbedKey,
    publicDetectorToken: '',
    strength: 80,
    minFrequency: 800,
    maxFrequency: 6500,
    redundancy,
  };
}

function replacePublicKey(originalToken: string, tokenWithReplacementKey: string) {
  const original = readTokenPayload(originalToken);
  const replacement = readTokenPayload(tokenWithReplacementKey);
  return writePublicToken({ ...original, publicJwk: replacement.publicJwk, keyId: replacement.keyId });
}

function readTokenPayload(token: string) {
  return JSON.parse(base64UrlDecode(token.slice('xwm-pub1.'.length)));
}

function writePublicToken(payload: unknown) {
  return `xwm-pub1.${base64UrlEncode(JSON.stringify(payload))}`;
}

function base64UrlEncode(value: string) {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(value: string) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new TextDecoder().decode(bytes);
}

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
