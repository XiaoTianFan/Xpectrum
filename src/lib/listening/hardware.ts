import type { Response } from './response';
import type { ears } from './ears';

export type Angle = keyof typeof ears;
export const neutral = 'Flat reference';
export type Output = {
  amount: number;
  recovery: number;
  character: number;
  drive: number;
  match: boolean;
  trim: number;
};
export type Systems = Output & {
  kind: 'systems';
  model: string;
  monitor: string;
  angle: Angle;
  binaural: boolean;
  width: number;
  room: number;
  motion: number;
};
export type Microphone = Output & {
  kind: 'microphone';
  source: string;
  model: string;
  distance: number;
  sourceDistance: number;
  sourceAngle: number;
  angle: number;
};
export type Hardware = Systems | Microphone;

export type EarModel = {
  angle: Angle;
  width: number;
  binaural: number;
};
export type Cabinet = {
  name: string;
  decay: number;
  preDelay: number;
  damping: number;
  level: number;
};
export type Dynamics = {
  shape: 'tape' | 'tube' | 'soft' | 'diode';
  gain: number;
  blend: number;
  threshold: number;
  ratio: number;
  attack: number;
  release: number;
  excursion?: number;
};
export type AcousticPath = {
  source: Response;
  target: Response;
  tone: Response;
  nonlinear?: Dynamics;
  stage?: EarModel;
  cabinet?: Cabinet;
  wow?: number;
  phone?: boolean;
  bypass: boolean;
};
export type HardwareReadings = {
  input: number;
  output: number;
  gain: number;
  reduction: number;
};
const base: Output = { amount: 100, recovery: 6, character: 100, drive: 0, match: false, trim: 0 };
export const defaultSystems: Systems = {
  ...base,
  kind: 'systems',
  model: 'i-Fone 15 Pro Max',
  monitor: neutral,
  angle: 10,
  binaural: true,
  width: 65,
  room: 100,
  motion: 100,
};
export const defaultMic: Microphone = {
  ...base,
  kind: 'microphone',
  model: 'Neu U-87 Ai',
  source: neutral,
  distance: 100,
  sourceDistance: 100,
  sourceAngle: 0,
  angle: 0,
};
