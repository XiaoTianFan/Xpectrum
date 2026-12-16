import { FingerprintConfig } from '../store';
import { WINDOW_SIZE } from './dsp/kernel';

const WATERMARK_VERSION = 2;
const MAX_PAYLOAD_BYTES = 24;
const SIGNATURE_BYTES = 64;
const CRC_BYTES = 4;
const HEADER_BYTES = 2;
const KEY_ID_BYTES = 8;
const PACKET_BYTES = HEADER_BYTES + KEY_ID_BYTES + MAX_PAYLOAD_BYTES + SIGNATURE_BYTES + CRC_BYTES;
const PACKET_BITS = PACKET_BYTES * 8;
const FEC_BITS = PACKET_BYTES * 14;
const EPSILON = 1e-9;
const PRIVATE_KEY_PREFIX = 'xwm-sk1.';
const PUBLIC_TOKEN_PREFIX = 'xwm-pub1.';
const DEFAULT_MIN_FREQUENCY = 800;
const DEFAULT_MAX_FREQUENCY = 6500;
const DEFAULT_REDUNDANCY = 16;
const MAX_REDUNDANCY = 32;
const BAND_PROFILE = 'mid-v1';
const FEC_PROFILE = 'hamming74-v1';
const SIGNATURE_ALGORITHM = 'ECDSA-P256-SHA256';
const SCHEDULE_ATTEMPTS = 160;
const MIN_LOCAL_ENERGY = 1e-5;

interface PrivateEmbedKeyPayload {
  version: 1;
  keyId: string;
  privateJwk: JsonWebKey;
  publicJwk: JsonWebKey;
  createdAt: number;
}

interface PublicDetectorTokenPayload {
  version: 1;
  keyId: string;
  publicJwk: JsonWebKey;
  scheduleSeed: string;
  bandProfile: typeof BAND_PROFILE;
  minFrequency: number;
  maxFrequency: number;
  redundancy: number;
  fecProfile: typeof FEC_PROFILE;
  signatureAlgorithm: typeof SIGNATURE_ALGORITHM;
}

interface WatermarkProfile {
  keyId: string;
  publicJwk: JsonWebKey;
  scheduleSeed: string;
  minFrequency: number;
  maxFrequency: number;
  redundancy: number;
}

interface DecodePacketResult {
  ok: boolean;
  payload: string | null;
  error?: string;
  validAuth: boolean;
}

export interface WatermarkEmbedRequest {
  stftReal: Float32Array[][];
  stftImag: Float32Array[][];
  frames: number;
  bins: number;
  sampleRate: number;
  config: FingerprintConfig;
  targetBitIndexes?: Set<number>;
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
  lowConfidenceBits?: number[];
}

export async function generatePrivateEmbedKeyToken(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify'],
  );
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const publicJwk = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const keyId = hashString(stableJson(publicJwk)).toString(16).padStart(8, '0');
  const payload: PrivateEmbedKeyPayload = {
    version: 1,
    keyId,
    privateJwk,
    publicJwk,
    createdAt: Date.now(),
  };
  return `${PRIVATE_KEY_PREFIX}${base64UrlEncode(JSON.stringify(payload))}`;
}

export async function createPublicDetectorToken(config: FingerprintConfig): Promise<string> {
  const privateKey = readPrivateEmbedKey(config.privateEmbedKey);
  const payload: PublicDetectorTokenPayload = {
    version: 1,
    keyId: privateKey.keyId,
    publicJwk: privateKey.publicJwk,
    scheduleSeed: createScheduleSeed(),
    bandProfile: BAND_PROFILE,
    minFrequency: DEFAULT_MIN_FREQUENCY,
    maxFrequency: DEFAULT_MAX_FREQUENCY,
    redundancy: normalizeRedundancy(config.redundancy),
    fecProfile: FEC_PROFILE,
    signatureAlgorithm: SIGNATURE_ALGORITHM,
  };
  return `${PUBLIC_TOKEN_PREFIX}${base64UrlEncode(JSON.stringify(payload))}`;
}

export function readPublicDetectorToken(token: string): PublicDetectorTokenPayload {
  const value = token.trim();
  if (!value.startsWith(PUBLIC_TOKEN_PREFIX)) {
    throw new Error('Use the public detector token generated after embedding.');
  }

  const parsed = JSON.parse(base64UrlDecode(value.slice(PUBLIC_TOKEN_PREFIX.length))) as Partial<PublicDetectorTokenPayload>;
  if (parsed.version !== 1 || parsed.bandProfile !== BAND_PROFILE || parsed.fecProfile !== FEC_PROFILE) {
    throw new Error('Detector token profile is not supported by this version of Xpectrum.');
  }

  if (parsed.signatureAlgorithm !== SIGNATURE_ALGORITHM || !parsed.publicJwk || !parsed.keyId || !parsed.scheduleSeed) {
    throw new Error('Detector token is incomplete or invalid.');
  }

  return {
    version: 1,
    keyId: String(parsed.keyId),
    publicJwk: parsed.publicJwk,
    scheduleSeed: String(parsed.scheduleSeed),
    bandProfile: BAND_PROFILE,
    minFrequency: Number(parsed.minFrequency || DEFAULT_MIN_FREQUENCY),
    maxFrequency: Number(parsed.maxFrequency || DEFAULT_MAX_FREQUENCY),
    redundancy: normalizeRedundancy(Number(parsed.redundancy || DEFAULT_REDUNDANCY)),
    fecProfile: FEC_PROFILE,
    signatureAlgorithm: SIGNATURE_ALGORITHM,
  };
}

export function configFromPublicDetectorToken(baseConfig: FingerprintConfig, token: string): FingerprintConfig {
  const profile = readPublicDetectorToken(token);
  return {
    ...baseConfig,
    payload: baseConfig.payload || 'x',
    publicDetectorToken: token,
    minFrequency: profile.minFrequency,
    maxFrequency: profile.maxFrequency,
    redundancy: profile.redundancy,
  };
}

type WatermarkParams = Pick<WatermarkDetectRequest, 'config' | 'frames' | 'bins' | 'sampleRate'>;
type Spectrum = Pick<WatermarkDetectRequest, 'stftReal' | 'stftImag'>;

export async function embedWatermarkInSTFT(request: WatermarkEmbedRequest): Promise<WatermarkEmbedResult> {
  const plan = await prepareWatermark(request, true);
  return plan.embed!(request, request.targetBitIndexes);
}

export async function detectWatermarkInSTFT(request: WatermarkDetectRequest): Promise<WatermarkDetectResult> {
  const plan = await prepareWatermark(request, false);
  return plan.detect(request);
}

// Generate the carrier schedule once for both embedding and verification.
// Reuse the signed packet across reinforcement passes. Re-signing would
// change the ECDSA signature and encode a different bit sequence.
export async function prepareWatermark(request: WatermarkParams, embed: boolean) {
  const { config, sampleRate, frames, bins } = request;
  validateConfig(config, sampleRate, embed);
  const profile = watermarkProfileFromConfig(config);
  const schedule = createCarrierSchedule(profile, FEC_BITS, frames, bins, sampleRate);
  const width = frequencyToBin(profile.maxFrequency, bins, sampleRate) + 1;
  const detect = (data: Spectrum) => readWatermark(data, profile, schedule);
  if (!embed) return { width, detect, embed: null };

  const privateKey = readPrivateEmbedKey(config.privateEmbedKey);
  if (profile.keyId !== privateKey.keyId) {
    throw new Error('Private embed key does not match the public detector token.');
  }
  const packet = await encodePacket(config.payload, privateKey);
  const bits = encodeFecBits(bytesToBits(packet));
  const targetDb = strengthToTargetDb(config.strength);
  return {
    width, detect,
    embed: (data: Spectrum, targetBitIndexes?: Set<number>) =>
      applyWatermark(data, schedule, bits, targetDb, targetBitIndexes),
  };
}

function applyWatermark(
  request: Spectrum,
  schedule: ReturnType<typeof createCarrierSchedule>,
  bits: number[],
  targetDb: number,
  targetBitIndexes?: Set<number>,
) {
  const newReal = request.stftReal.map((channel) => channel.map((frame) => new Float32Array(frame)));
  const newImag = request.stftImag.map((channel) => channel.map((frame) => new Float32Array(frame)));
  const dirty = createDirtyTracker();
  let carriersUsed = 0;

  for (const carrier of schedule) {
    if (targetBitIndexes && !targetBitIndexes.has(carrier.bitIndex)) continue;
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

async function readWatermark(
  request: Spectrum, profile: WatermarkProfile, schedule: ReturnType<typeof createCarrierSchedule>,
): Promise<WatermarkDetectResult> {
  const bitCount = FEC_BITS;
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
  const lowConfidenceBits: number[] = [];

  for (let bitIndex = 0; bitIndex < bitCount; bitIndex++) {
    const averageScore = counts[bitIndex] > 0 ? scores[bitIndex] / counts[bitIndex] : 0;
    decodedBits.push(averageScore >= 0 ? 1 : 0);
    const confidence = Math.min(1, Math.abs(averageScore) / 0.09);
    bitConfidences.push(confidence);
    scoreTotal += confidence;
    if (confidence >= 0.52) {
      confidentBits++;
    } else {
      lowConfidenceBits.push(bitIndex);
    }
  }

  const decoded = await decodeWithCorrection(decodedBits, bitConfidences, profile.publicJwk);
  const confidence = bitCount > 0 ? scoreTotal / bitCount : 0;
  const weak = confidence < 0.42 || confidentBits < bitCount * 0.42;

  if (!decoded.result.ok) {
    return {
      status: weak ? 'not-detected' : 'invalid',
      payload: decoded.result.payload,
      confidence,
      bitErrorRate: null,
      validAuth: false,
      detectedBits: confidentBits,
      totalBits: bitCount,
      lowConfidenceBits,
      message: weak
        ? 'No reliable embedded watermark was detected with the current public token.'
        : decoded.result.error || 'Watermark authentication failed.',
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
    lowConfidenceBits,
    message: weak
      ? 'A valid watermark was decoded, but the evidence is weak. Try a less processed file.'
      : 'Authenticated embedded watermark detected.',
  };
}

export function getWatermarkCapacity(config: FingerprintConfig, frames: number, bins: number, sampleRate: number) {
  try {
    validateConfig({ ...config, payload: config.payload || 'x' }, sampleRate, false);
    const profile = watermarkProfileFromConfig(config);
    const schedule = createCarrierSchedule(profile, FEC_BITS, frames, bins, sampleRate);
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

function readPrivateEmbedKey(token: string): PrivateEmbedKeyPayload {
  const value = token.trim();
  if (!value.startsWith(PRIVATE_KEY_PREFIX)) {
    throw new Error('Generate or paste a private embed key before embedding.');
  }

  const parsed = JSON.parse(base64UrlDecode(value.slice(PRIVATE_KEY_PREFIX.length))) as Partial<PrivateEmbedKeyPayload>;
  if (parsed.version !== 1 || !parsed.privateJwk || !parsed.publicJwk || !parsed.keyId) {
    throw new Error('Private embed key is incomplete or invalid.');
  }

  return {
    version: 1,
    keyId: String(parsed.keyId),
    privateJwk: parsed.privateJwk,
    publicJwk: parsed.publicJwk,
    createdAt: Number(parsed.createdAt || Date.now()),
  };
}

function watermarkProfileFromConfig(config: FingerprintConfig): WatermarkProfile {
  const token = readPublicDetectorToken(config.publicDetectorToken);
  return {
    keyId: token.keyId,
    publicJwk: token.publicJwk,
    scheduleSeed: token.scheduleSeed,
    minFrequency: token.minFrequency,
    maxFrequency: token.maxFrequency,
    redundancy: token.redundancy,
  };
}

function validateConfig(config: FingerprintConfig, sampleRate: number, requirePrivateKey: boolean) {
  const payloadBytes = new TextEncoder().encode(config.payload);
  if (payloadBytes.length > MAX_PAYLOAD_BYTES) {
    throw new Error(`Payload is too long. Use ${MAX_PAYLOAD_BYTES} UTF-8 bytes or fewer.`);
  }

  if (requirePrivateKey) {
    readPrivateEmbedKey(config.privateEmbedKey);
  }

  if (!config.publicDetectorToken.trim()) {
    throw new Error('A public detector token is required for the watermark profile.');
  }

  const token = readPublicDetectorToken(config.publicDetectorToken);
  if (!Number.isFinite(token.minFrequency) || !Number.isFinite(token.maxFrequency) ||
      token.minFrequency < 0 || token.minFrequency >= token.maxFrequency) {
    throw new Error('Watermark frequency profile is invalid.');
  }

  if (token.maxFrequency >= sampleRate / 2) {
    throw new Error('Watermark frequency profile exceeds the Nyquist limit for this audio file.');
  }
}

async function encodePacket(payload: string, privateKey: PrivateEmbedKeyPayload) {
  const payloadBytes = new TextEncoder().encode(payload);
  const packet = new Uint8Array(PACKET_BYTES);
  packet[0] = WATERMARK_VERSION;
  packet[1] = payloadBytes.length;
  writeUint32(packet, HEADER_BYTES, hashString(privateKey.keyId));
  writeUint32(packet, HEADER_BYTES + 4, hashString(stableJson(privateKey.publicJwk)));
  packet.set(payloadBytes, HEADER_BYTES + KEY_ID_BYTES);
  const signedBytes = packet.slice(0, HEADER_BYTES + KEY_ID_BYTES + MAX_PAYLOAD_BYTES);
  const signature = await signPacket(privateKey.privateJwk, signedBytes);
  packet.set(signature, HEADER_BYTES + KEY_ID_BYTES + MAX_PAYLOAD_BYTES);
  writeUint32(packet, PACKET_BYTES - CRC_BYTES, crc32(packet.slice(0, PACKET_BYTES - CRC_BYTES)));
  return packet;
}

async function decodePacket(packet: Uint8Array, publicJwk: JsonWebKey): Promise<DecodePacketResult> {
  if (packet[0] !== WATERMARK_VERSION) {
    return { ok: false, payload: null, validAuth: false, error: 'Watermark packet version did not match.' };
  }

  const payloadLength = packet[1];
  if (payloadLength > MAX_PAYLOAD_BYTES) {
    return { ok: false, payload: null, validAuth: false, error: 'Decoded watermark payload length is invalid.' };
  }

  const expectedCrc = readUint32(packet, PACKET_BYTES - CRC_BYTES);
  const actualCrc = crc32(packet.slice(0, PACKET_BYTES - CRC_BYTES));
  const payloadBytes = packet.slice(HEADER_BYTES + KEY_ID_BYTES, HEADER_BYTES + KEY_ID_BYTES + payloadLength);
  const payload = new TextDecoder().decode(payloadBytes);

  if (expectedCrc !== actualCrc) {
    return { ok: false, payload, validAuth: false, error: 'Watermark CRC failed. The mark may be corrupted.' };
  }

  const signedBytes = packet.slice(0, HEADER_BYTES + KEY_ID_BYTES + MAX_PAYLOAD_BYTES);
  const signature = packet.slice(
    HEADER_BYTES + KEY_ID_BYTES + MAX_PAYLOAD_BYTES,
    HEADER_BYTES + KEY_ID_BYTES + MAX_PAYLOAD_BYTES + SIGNATURE_BYTES,
  );
  const valid = await verifyPacket(publicJwk, signedBytes, signature);
  if (!valid) {
    return { ok: false, payload, validAuth: false, error: 'Watermark signature failed for the supplied public token.' };
  }

  return { ok: true, payload, validAuth: true };
}

async function decodeWithCorrection(bits: number[], confidences: number[], publicJwk: JsonWebKey) {
  const decodedFec = decodeFecBits(bits);
  const first = await decodePacket(bitsToBytes(decodedFec.dataBits), publicJwk);
  if (first.ok) return { result: first, correctedBits: decodedFec.correctedBits };

  const candidates = confidences
    .map((confidence, bitIndex) => ({ confidence, bitIndex }))
    .sort((a, b) => a.confidence - b.confidence)
    .slice(0, 18)
    .map((candidate) => candidate.bitIndex);

  for (const bitIndex of candidates) {
    const corrected = decodeFecBits(flipBits(bits, [bitIndex]));
    const result = await decodePacket(bitsToBytes(corrected.dataBits), publicJwk);
    if (result.ok) return { result, correctedBits: 1 };
  }

  for (let firstIndex = 0; firstIndex < candidates.length; firstIndex++) {
    for (let secondIndex = firstIndex + 1; secondIndex < candidates.length; secondIndex++) {
      const corrected = decodeFecBits(flipBits(bits, [candidates[firstIndex], candidates[secondIndex]]));
      const result = await decodePacket(bitsToBytes(corrected.dataBits), publicJwk);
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
  profile: WatermarkProfile,
  bitCount: number,
  frames: number,
  bins: number,
  sampleRate: number,
) {
  const minBin = frequencyToBin(profile.minFrequency, bins, sampleRate);
  const maxBin = frequencyToBin(profile.maxFrequency, bins, sampleRate);
  const usableFrames = frames - 4;
  const usableBins = maxBin - minBin - 6;
  if (usableFrames < 8 || usableBins < 8) {
    throw new Error('Audio is too short or the selected frequency band is too narrow for watermarking.');
  }

  const carriers: Array<{ bitIndex: number; frame: number; binA: number; binB: number }> = [];
  const repeats = normalizeRedundancy(profile.redundancy);
  const used = new Set<number>();
  const seedPrefix = hashString(`${profile.scheduleSeed}|wm-v${WATERMARK_VERSION}|${BAND_PROFILE}|${profile.redundancy}|`);
  const bandCount = 4;
  const bandWidth = Math.max(8, Math.floor(usableBins / bandCount));

  for (let bitIndex = 0; bitIndex < bitCount; bitIndex++) {
    const bitSeed = hashString(`${bitIndex}|`, seedPrefix);
    for (let repeatIndex = 0; repeatIndex < repeats; repeatIndex++) {
      const repeatSeed = hashString(`${repeatIndex}|`, bitSeed);
      for (let attempt = 0; attempt < SCHEDULE_ATTEMPTS; attempt++) {
        const random = mulberry32(hashString(String(attempt), repeatSeed));
        const frame = 2 + Math.floor(random() * usableFrames);
        const bandIndex = (bitIndex + repeatIndex + attempt) % bandCount;
        const bandStart = minBin + 2 + Math.min(usableBins - 1, bandIndex * bandWidth);
        const bandEnd = Math.min(maxBin - 8, bandStart + bandWidth - 1);
        const span = Math.max(1, bandEnd - bandStart);
        const binA = bandStart + Math.floor(random() * span);
        const gap = 4 + Math.floor(random() * 7);
        const binB = Math.min(maxBin - 1, binA + gap);
        if (used.has(frame * bins + binA) || used.has(frame * bins + binB)) continue;
        used.add(frame * bins + binA);
        used.add(frame * bins + binB);
        carriers.push({ bitIndex, frame, binA, binB });
        break;
      }
    }
  }

  const bitCoverage = new Uint8Array(bitCount);
  for (const carrier of carriers) bitCoverage[carrier.bitIndex]++;
  if (bitCoverage.some((count) => count === 0)) {
    throw new Error('Audio is too short for this redundancy setting. Lower redundancy or use a longer, denser file.');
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
    if (localEnergy < MIN_LOCAL_ENERGY) continue;

    const highBin = bit === 1 ? binA : binB;
    const lowBin = bit === 1 ? binB : binA;
    const highMag = bit === 1 ? magA : magB;
    const lowMag = bit === 1 ? magB : magA;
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
  return Math.max(8, Math.min(MAX_REDUNDANCY, Math.round(redundancy || DEFAULT_REDUNDANCY)));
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

function mirrorBin(real: Float32Array, imag: Float32Array, bin: number) {
  if (real.length < WINDOW_SIZE || bin <= 0 || bin >= WINDOW_SIZE / 2) return;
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

async function signPacket(privateJwk: JsonWebKey, data: Uint8Array) {
  const key = await crypto.subtle.importKey(
    'jwk',
    privateJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  return new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, data));
}

async function verifyPacket(publicJwk: JsonWebKey, data: Uint8Array, signature: Uint8Array) {
  const key = await crypto.subtle.importKey(
    'jwk',
    publicJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify'],
  );
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, data);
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

function hashString(value: string, hash = 2166136261) {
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

function createScheduleSeed() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function stableJson(value: unknown) {
  return JSON.stringify(value, Object.keys(value as Record<string, unknown>).sort());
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
