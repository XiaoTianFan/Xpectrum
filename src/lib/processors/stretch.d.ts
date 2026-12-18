declare module 'virtual:offline-stretch' {
  const init: () => Promise<{
    HEAP8: Int8Array;
    _main(): void;
    _reset(): void;
    _presetDefault(channels: number, rate: number): void;
    _inputLatency(): number;
    _outputLatency(): number;
    _setBuffers(channels: number, length: number): number;
    _setTransposeSemitones(semitones: number, tonality: number): void;
    _seek(length: number, speed: number): void;
    _process(input: number, output: number): void;
  }>;
  export default init;
}
