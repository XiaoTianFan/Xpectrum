import { FingerprintConfig } from '../store';
import { WINDOW_SIZE } from './audioEngine';

const WATERMARK_VERSION = 1;
const MAX_PAYLOAD_BYTES = 24;
const AUTH_BYTES = 4;
const CRC_BYTES = 4;
const HEADER_BYTES = 2;
const PACKET_BYTES = HEADER_BYTES + MAX_PAYLOAD_BYTES + AUTH_BYTES + CRC_BYTES;
const PACKET_BITS = PACKET_BYTES * 8;
const FEC_BITS = PACKET_BYTES * 14;
const EPSILON = 1e-9;
const TOKEN_PREFIX = 'xwm1.';
const DEFAULT_MIN_FREQUENCY = 800;
const DEFAULT_MAX_FREQUENCY = 6500;
const DEFAULT_REDUNDANCY = 8;

export interface WatermarkEmbedRequest {
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
  frames: number;
  bins: number;
  sampleRate: number;
  config: FingerprintConfig;
}

export interface WatermarkEmbedResult {
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
  dirtyFrameRange: { start: number; end: number };
  dirtyBinRange: { start: number; end: number };
  carriersUsed: number;
  totalCarriers: number;
}

export interface WatermarkDetectRequest {
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
  frames: number;
  bins: number;
  sampleRate: number;
  config: FingerprintConfig;
}

export interface WatermarkDetectResult {
  status: 'detected' | 'not-detected' | 'weak' | 'invalid';
  payload: string | null;
  confidence: number;
  bitErrorRate: number | null;
  validAuth: boolean;
  detectedBits: number;
  totalBits: number;
  message: string;
}

export interface DetectorTokenProfile {
  secretKey: string;
  minFrequency: number;
  maxFrequency: number;
  redundancy: number;
}

export async function embedWatermarkInSTFT(request: WatermarkEmbedRequest): Promise<WatermarkEmbedResult> {
  validateConfig(request.config, request.sampleRate);
  const packet = await encodePacket(request.config.payload, request.config.secretKey);
  const bits = encodeFecBits(bytesToBits(packet));
  const schedule = createCarrierSchedule(request.config, bits.length, request.frames, request.bins, request.sampleRate);
  const targetDb = strengthToTargetDb(request.config.strength);
  const newReal = request.stftReal.map((channel) => channel.map((frame) => new Float32Array(frame)));
  const newImag = request.stftImag.map((channel) => channel.map((frame) => new Float32Array(frame)));
  const dirty = createDirtyTracker();
  let carriersUsed = 0;

  for (const carrier of schedule) {
    const bit = bits[carrier.bitIndex];
    const adjusted = applyDifferentialBit(newReal, newImag, carrier.frame, carrier.binA, carrier.binB, bit, targetDb);
    if (adjusted) {
      carriersUsed++;
      dirty.add(carrier.frame - 1, carrier.binA - 1);
      dirty.add(carrier.frame + 1, carrier.binB + 1);
    }
  }

  return {
    stftReal: newReal,
    stftImag: newImag,
    dirtyFrameRange: dirty.frameRange(),
    dirtyBinRange: dirty.binRange(),
    carriersUsed,
    totalCarriers: schedule.length,
  };
}

export async function detectWatermarkInSTFT(request: WatermarkDetectRequest): Promise<WatermarkDetectResult> {
  validateConfig({ ...request.config, payload: request.config.payload || 'x' }, request.sampleRate);
  const bitCount = FEC_BITS;
  const schedule = createCarrierSchedule(request.config, bitCount, request.frames, request.bins, request.sampleRate);
  const scores = new Float64Array(bitCount);
  const counts = new Uint16Array(bitCount);

  for (const carrier of schedule) {
    const score = measureDifferentialBit(
      request.stftReal,
      request.stftImag,
      carrier.frame,
      carrier.binA,
      carrier.binB,
    );
    scores[carrier.bitIndex] += score;
    counts[carrier.bitIndex]++;
  }

  const decodedBits: number[] = [];
  const bitConfidences: number[] = [];
  let confidentBits = 0;
  let scoreTotal = 0;

  for (let bitIndex = 0; bitIndex < bitCount; bitIndex++) {
    const averageScore = counts[bitIndex] > 0 ? scores[bitIndex] / counts[bitIndex] : 0;
    decodedBits.push(averageScore >= 0 ? 1 : 0);
    const confidence = Math.min(1, Math.abs(averageScore) / 0.09);
    bitConfidences.push(confidence);
    scoreTotal += confidence;
    if (confidence >= 0.52) confidentBits++;
  }

  const decoded = await decodeWithCorrection(decodedBits, bitConfidences, request.config.secretKey);
  const confidence = bitCount > 0 ? scoreTotal / bitCount : 0;
  const weak = confidence < 0.42 || confidentBits < bitCount * 0.42;

  if (decoded.result.ok === false) {
    return {
      status: weak ? 'not-detected' : 'invalid',
      payload: decoded.result.payload,
      confidence,
      bitErrorRate: null,
      validAuth: false,
      detectedBits: confidentBits,
      totalBits: bitCount,
      message: weak
        ? 'No reliable embedded watermark was detected with the current key and settings.'
        : decoded.result.error,
    };
  }

  return {
    status: weak ? 'weak' : 'detected',
    payload: decoded.result.payload,
    confidence,
    bitErrorRate: decoded.correctedBits / bitCount,
    validAuth: true,
    detectedBits: confidentBits,
    totalBits: bitCount,
    message: weak
      ? 'A valid watermark was decoded, but the evidence is weak. Try the original key/settings or a less processed file.'
      : 'Authenticated embedded watermark detected.',
  };
}

export function getWatermarkCapacity(config: FingerprintConfig, frames: number, bins: number, sampleRate: number) {
  try {
    const schedule = createCarrierSchedule(config, FEC_BITS, frames, bins, sampleRate);
    return {
      ok: schedule.length > 0,
      requiredBits: FEC_BITS,
      carriers: schedule.length,
      packetBytes: PACKET_BYTES,
      maxPayloadBytes: MAX_PAYLOAD_BYTES,
    };
  } catch (error) {
    return {
      ok: false,
      requiredBits: FEC_BITS,
      carriers: 0,
      packetBytes: PACKET_BYTES,
      maxPayloadBytes: MAX_PAYLOAD_BYTES,
      error: error instanceof Error ? error.message : 'Invalid watermark configuration.',
    };
  }
}

export function createDetectorToken(config: FingerprintConfig) {
  const profile: DetectorTokenProfile = {
    secretKey: config.secretKey.trim(),
    minFrequency: Math.round(config.minFrequency || DEFAULT_MIN_FREQUENCY),
    maxFrequency: Math.round(config.maxFrequency || DEFAULT_MAX_FREQUENCY),
    redundancy: normalizeRedundancy(config.redundancy),
  };
  return `${TOKEN_PREFIX}${base64UrlEncode(JSON.stringify(profile))}`;
}

export function readDetectorToken(token: string): DetectorTokenProfile {
  const value = token.trim();
  if (!value.startsWith(TOKEN_PREFIX)) {
    throw new Error('Use the detector token generated when the watermark was embedded.');
  }

  const parsed = JSON.parse(base64UrlDecode(value.slice(TOKEN_PREFIX.length))) as Partial<DetectorTokenProfile>;
  const profile: DetectorTokenProfile = {
    secretKey: String(parsed.secretKey || '').trim(),
    minFrequency: Number(parsed.minFrequency || DEFAULT_MIN_FREQUENCY),
    maxFrequency: Number(parsed.maxFrequency || DEFAULT_MAX_FREQUENCY),
    redundancy: normalizeRedundancy(Number(parsed.redundancy || DEFAULT_REDUNDANCY)),
  };

  if (!profile.secretKey) {
    throw new Error('Detector token is missing key material.');
  }

  return profile;
}

export function configFromDetectorToken(baseConfig: FingerprintConfig, token: string): FingerprintConfig {
  const profile = readDetectorToken(token);
  return {
    ...baseConfig,
    payload: baseConfig.payload || 'x',
    secretKey: profile.secretKey,
    minFrequency: profile.minFrequency,
    maxFrequency: profile.maxFrequency,
    redundancy: profile.redundancy,
  };
}

function validateConfig(config: FingerprintConfig, sampleRate: number) {
  const payloadBytes = new TextEncoder().encode(config.payload);
  if (payloadBytes.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload is too long. Use ${MAX_PAYLOAD_BYTES} UTF-8 bytes or fewer.`);
  }

  if (!config.secretKey.trim()) {
    throw new Error('A secret key is required for trusted embedding and detection.');
  }

  if (config.minFrequency >= config.maxFrequency) {
    throw new Error('Frequency band minimum must be lower than maximum.');
  }

  if (config.maxFrequency >= sampleRate / 2) {
    throw new Error('Frequency band exceeds the Nyquist limit for this audio file.');
  }
}

async function encodePacket(payload: string, secretKey: string) {
  const payloadBytes = new TextEncoder().encode(payload);
  const packet = new Uint8Array(PACKET_BYTES);
  packet[0] = WATERMARK_VERSION;
  packet[1] = payloadBytes.length;
  packet.set(payloadBytes, HEADER_BYTES);
  const authInput = packet.slice(0, HEADER_BYTES + MAX_PAYLOAD_BYTES);
  const auth = await hmacSha256(secretKey, authInput);
  packet.set(auth.slice(0, AUTH_BYTES), HEADER_BYTES + MAX_PAYLOAD_BYTES);
  writeUint32(packet, PACKET_BYTES - CRC_BYTES, crc32(packet.slice(0, PACKET_BYTES - CRC_BYTES)));
  return packet;
}

async function decodePacket(packet: Uint8Array, secretKey: string): Promise<
  | { ok: true; payload: string }
  | { ok: false; payload: string | null; error: string }
> {
  if (packet[0] !== WATERMARK_VERSION) {
    return { ok: false, payload: null, error: 'Watermark packet version did not match.' };
  }

  const payloadLength = packet[1];
  if (payloadLength > MAX_PAYLOAD_BYTES) {
    return { ok: false, payload: null, error: 'Decoded watermark payload length is invalid.' };
  }

  const expectedCrc = readUint32(packet, PACKET_BYTES - CRC_BYTES);
  const actualCrc = crc32(packet.slice(0, PACKET_BYTES - CRC_BYTES));
  const payloadBytes = packet.slice(HEADER_BYTES, HEADER_BYTES + payloadLength);
  const payload = new TextDecoder().decode(payloadBytes);

  if (expectedCrc !== actualCrc) {
    return { ok: false, payload, error: 'Watermark CRC failed. The mark may be corrupted or the settings may be wrong.' };
  }

  const authInput = packet.slice(0, HEADER_BYTES + MAX_PAYLOAD_BYTES);
  const expectedAuth = await hmacSha256(secretKey, authInput);
  for (let index = 0; index < AUTH_BYTES; index++) {
    if (packet[HEADER_BYTES + MAX_PAYLOAD_BYTES + index] !== expectedAuth[index]) {
      return { ok: false, payload, error: 'Watermark authentication failed for the supplied key.' };
    }
  }

  return { ok: true, payload };
}

async function decodeWithCorrection(bits: number[], confidences: number[], secretKey: string) {
  const decodedFec = decodeFecBits(bits);
  const first = await decodePacket(bitsToBytes(decodedFec.dataBits), secretKey);
  if (first.ok) return { result: first, correctedBits: decodedFec.correctedBits };

  const candidates = confidences
    .map((confidence, bitIndex) => ({ confidence, bitIndex }))
    .sort((a, b) => a.confidence - b.confidence)
    .slice(0, 18)
    .map((candidate) => candidate.bitIndex);

  for (const bitIndex of candidates) {
    const corrected = decodeFecBits(flipBits(bits, [bitIndex]));
    const result = await decodePacket(bitsToBytes(corrected.dataBits), secretKey);
    if (result.ok) return { result, correctedBits: 1 };
  }

  for (let firstIndex = 0; firstIndex < candidates.length; firstIndex++) {
    for (let secondIndex = firstIndex + 1; secondIndex < candidates.length; secondIndex++) {
      const corrected = decodeFecBits(flipBits(bits, [candidates[firstIndex], candidates[secondIndex]]));
      const result = await decodePacket(bitsToBytes(corrected.dataBits), secretKey);
      if (result.ok) return { result, correctedBits: 2 };
    }
  }

  return { result: first, correctedBits: decodedFec.correctedBits };
}

function flipBits(bits: number[], indexes: number[]) {
  const corrected = bits.slice();
  for (const index of indexes) {
    corrected[index] = corrected[index] ? 0 : 1;
  }
  return corrected;
}

function encodeFecBits(bits: number[]) {
  const encoded: number[] = [];
  for (let index = 0; index < bits.length; index += 4) {
    const d1 = bits[index] ?? 0;
    const d2 = bits[index + 1] ?? 0;
    const d3 = bits[index + 2] ?? 0;
    const d4 = bits[index + 3] ?? 0;
    const p1 = d1 ^ d2 ^ d4;
    const p2 = d1 ^ d3 ^ d4;
    const p4 = d2 ^ d3 ^ d4;
    encoded.push(p1, p2, d1, p4, d2, d3, d4);
  }
  return encoded;
}

function decodeFecBits(bits: number[]) {
  const dataBits: number[] = [];
  let correctedBits = 0;

  for (let index = 0; index < bits.length; index += 7) {
    const code = bits.slice(index, index + 7);
    while (code.length < 7) code.push(0);

    const s1 = code[0] ^ code[2] ^ code[4] ^ code[6];
    const s2 = code[1] ^ code[2] ^ code[5] ^ code[6];
    const s4 = code[3] ^ code[4] ^ code[5] ^ code[6];
    const syndrome = s1 + s2 * 2 + s4 * 4;

    if (syndrome >= 1 && syndrome <= 7) {
      code[syndrome - 1] = code[syndrome - 1] ? 0 : 1;
      correctedBits++;
    }

    dataBits.push(code[2], code[4], code[5], code[6]);
  }

  return { dataBits: dataBits.slice(0, PACKET_BITS), correctedBits };
}

function createCarrierSchedule(
  config: FingerprintConfig,
  bitCount: number,
  frames: number,
  bins: number,
  sampleRate: number,
) {
  const minBin = frequencyToBin(config.minFrequency, bins, sampleRate);
  const maxBin = frequencyToBin(config.maxFrequency, bins, sampleRate);
  const usableFrames = frames - 4;
  const usableBins = maxBin - minBin - 6;
  if (usableFrames < 8 || usableBins < 8) {
    throw new Error('Audio is too short or the selected frequency band is too narrow for watermarking.');
  }

  const carriers: Array<{ bitIndex: number; frame: number; binA: number; binB: number }> = [];
  const repeats = normalizeRedundancy(config.redundancy);
  const used = new Set<string>();

  for (let bitIndex = 0; bitIndex < bitCount; bitIndex++) {
    for (let repeatIndex = 0; repeatIndex < repeats; repeatIndex++) {
      for (let attempt = 0; attempt < 24; attempt++) {
        const random = mulberry32(hashString(`${config.secretKey}|wm-v${WATERMARK_VERSION}|${config.minFrequency}|${config.maxFrequency}|${bitIndex}|${repeatIndex}|${attempt}`));
        const frame = 2 + Math.floor(random() * usableFrames);
        const binA = minBin + 2 + Math.floor(random() * usableBins);
        const gap = 4 + Math.floor(random() * 7);
        const binB = Math.min(maxBin - 1, binA + gap);
        if (patchOverlapsUsed(used, frame, binA) || patchOverlapsUsed(used, frame, binB)) continue;
        markPatchUsed(used, frame, binA);
        markPatchUsed(used, frame, binB);
        carriers.push({ bitIndex, frame, binA, binB });
        break;
      }
    }
  }

  const bitCoverage = new Uint8Array(bitCount);
  for (const carrier of carriers) bitCoverage[carrier.bitIndex]++;
  if (bitCoverage.some((count) => count === 0)) {
    throw new Error('Audio is too short or the selected frequency band is too narrow for the detector profile.');
  }

  return carriers;
}

function applyDifferentialBit(
  real: Float32Array[][],
  imag: Float32Array[][],
  frame: number,
  binA: number,
  binB: number,
  bit: number,
  targetDb: number,
) {
  let adjusted = false;
  const targetRatio = Math.pow(10, targetDb / 20);

  for (let channel = 0; channel < real.length; channel++) {
    const magA = patchMagnitude(real[channel], imag[channel], frame, binA);
    const magB = patchMagnitude(real[channel], imag[channel], frame, binB);
    const localEnergy = Math.max(magA, magB);
    if (localEnergy < 1e-5) continue;

    const highBin = bit === 1 ? binA : binB;
    const lowBin = bit === 1 ? binB : binA;
    const highMag = patchMagnitude(real[channel], imag[channel], frame, highBin);
    const lowMag = patchMagnitude(real[channel], imag[channel], frame, lowBin);
    const totalMagnitude = Math.max(EPSILON, highMag + lowMag);
    const desiredHigh = totalMagnitude * (targetRatio / (1 + targetRatio));
    const desiredLow = totalMagnitude * (1 / (1 + targetRatio));
    scalePatchMagnitude(real[channel], imag[channel], frame, highBin, desiredHigh / Math.max(EPSILON, highMag));
    scalePatchMagnitude(real[channel], imag[channel], frame, lowBin, desiredLow / Math.max(EPSILON, lowMag));
    adjusted = true;
  }

  return adjusted;
}

function measureDifferentialBit(
  real: Float32Array[][],
  imag: Float32Array[][],
  frame: number,
  binA: number,
  binB: number,
) {
  let score = 0;
  let channels = 0;

  for (let channel = 0; channel < real.length; channel++) {
    const magA = patchMagnitude(real[channel], imag[channel], frame, binA);
    const magB = patchMagnitude(real[channel], imag[channel], frame, binB);
    score += Math.log(magA + EPSILON) - Math.log(magB + EPSILON);
    channels++;
  }

  return channels > 0 ? score / channels : 0;
}

function strengthToTargetDb(strength: number) {
  return 1.0 + (Math.max(1, Math.min(100, strength)) / 100) * 5.0;
}

function normalizeRedundancy(redundancy: number) {
  return Math.max(1, Math.min(DEFAULT_REDUNDANCY, Math.round(redundancy || DEFAULT_REDUNDANCY)));
}

function setMagnitude(real: Float32Array, imag: Float32Array, bin: number, nextMagnitude: number) {
  const currentMagnitude = magnitude(real[bin], imag[bin]);
  if (currentMagnitude < EPSILON) return;
  const scale = nextMagnitude / currentMagnitude;
  real[bin] *= scale;
  imag[bin] *= scale;
}

function patchMagnitude(real: Float32Array[], imag: Float32Array[], centerFrame: number, centerBin: number) {
  let total = 0;
  let count = 0;
  forEachPatchCell(real.length, centerFrame, centerBin, (frame, bin) => {
    total += magnitude(real[frame][bin], imag[frame][bin]);
    count++;
  });
  return count > 0 ? total / count : 0;
}

function scalePatchMagnitude(
  real: Float32Array[],
  imag: Float32Array[],
  centerFrame: number,
  centerBin: number,
  scale: number,
) {
  forEachPatchCell(real.length, centerFrame, centerBin, (frame, bin) => {
    setMagnitude(real[frame], imag[frame], bin, magnitude(real[frame][bin], imag[frame][bin]) * scale);
    mirrorBin(real[frame], imag[frame], bin);
  });
}

function forEachPatchCell(frameCount: number, centerFrame: number, centerBin: number, visit: (frame: number, bin: number) => void) {
  for (let frameOffset = -1; frameOffset <= 1; frameOffset++) {
    const frame = centerFrame + frameOffset;
    if (frame < 0 || frame >= frameCount) continue;

    for (let binOffset = -1; binOffset <= 1; binOffset++) {
      const bin = centerBin + binOffset;
      if (bin <= 0 || bin >= WINDOW_SIZE / 2) continue;
      visit(frame, bin);
    }
  }
}

function patchOverlapsUsed(used: Set<string>, centerFrame: number, centerBin: number) {
  let overlaps = false;
  forEachPatchCell(Number.MAX_SAFE_INTEGER, centerFrame, centerBin, (frame, bin) => {
    if (used.has(`${frame}:${bin}`)) overlaps = true;
  });
  return overlaps;
}

function markPatchUsed(used: Set<string>, centerFrame: number, centerBin: number) {
  forEachPatchCell(Number.MAX_SAFE_INTEGER, centerFrame, centerBin, (frame, bin) => {
    used.add(`${frame}:${bin}`);
  });
}

function mirrorBin(real: Float32Array, imag: Float32Array, bin: number) {
  if (bin <= 0 || bin >= WINDOW_SIZE / 2) return;
  const mirror = WINDOW_SIZE - bin;
  real[mirror] = real[bin];
  imag[mirror] = -imag[bin];
}

function magnitude(real: number, imag: number) {
  return Math.sqrt(real * real + imag * imag);
}

function frequencyToBin(frequency: number, bins: number, sampleRate: number) {
  const nyquist = sampleRate / 2;
  return Math.max(1, Math.min(bins - 2, Math.round((frequency / nyquist) * bins)));
}

function bytesToBits(bytes: Uint8Array) {
  const bits: number[] = [];
  for (const byte of bytes) {
    for (let bit = 7; bit >= 0; bit--) {
      bits.push((byte >> bit) & 1);
    }
  }
  return bits;
}

function bitsToBytes(bits: number[]) {
  const bytes = new Uint8Array(Math.ceil(bits.length / 8));
  bits.forEach((bit, index) => {
    if (bit) bytes[index >> 3] |= 1 << (7 - (index % 8));
  });
  return bytes;
}

async function hmacSha256(secretKey: string, data: Uint8Array) {
  if (globalThis.crypto?.subtle) {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secretKey),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    return new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
  }

  const fallback = new Uint8Array(32);
  writeUint32(fallback, 0, hashString(`${secretKey}|${Array.from(data).join(',')}`));
  return fallback;
}

function writeUint32(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function readUint32(bytes: Uint8Array, offset: number) {
  return (
    ((bytes[offset] << 24) >>> 0) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]
  ) >>> 0;
}

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function hashString(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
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

function createDirtyTracker() {
  let minFrame = Number.POSITIVE_INFINITY;
  let maxFrame = -1;
  let minBin = Number.POSITIVE_INFINITY;
  let maxBin = -1;

  return {
    add(frame: number, bin: number) {
      minFrame = Math.min(minFrame, frame);
      maxFrame = Math.max(maxFrame, frame);
      minBin = Math.min(minBin, bin);
      maxBin = Math.max(maxBin, bin);
    },
    frameRange() {
      return {
        start: Number.isFinite(minFrame) ? minFrame : 0,
        end: maxFrame >= 0 ? maxFrame : 0,
      };
    },
    binRange() {
      return {
        start: Number.isFinite(minBin) ? minBin : 0,
        end: maxBin >= 0 ? maxBin : 0,
      };
    },
  };
}
