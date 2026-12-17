import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Analyzer, type Readings } from './analyzer';
import { defaults, type Settings } from './settings';
import { belowGate, describePitch, samePitchDisplay, voicing } from './notation';
import type { MeterId } from './catalog';

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);
const close = (actual: number, expected: number, tolerance = 0.15) =>
  assert.ok(Math.abs(actual - expected) < tolerance, actual + ' differs from ' + expected);
type Signal = (seconds: number) => number;
const sine = (frequency: number, scale = 0.15): Signal => t => scale * Math.sin(2 * Math.PI * frequency * t);
const tone = (frequency: number, db: number) => sine(frequency, 10 ** (db / 20));
const mix = (...tones: Signal[]): Signal => t => tones.reduce((total, voice) => total + voice(t), 0);
const chord = (...notes: number[]) => mix(...notes.map(n => sine(hz(n))));
const pitches = (frame: Readings) => voicing(frame.pitch.frequencies, defaults.pitch).notes.map(n => n.midi);

function play(analyzer: Analyzer, left: Signal, right?: Signal, meters: MeterId[] = ['pitch'], duration = 0.5) {
  const rate = analyzer.rate;
  let frame: Readings;
  const count = Math.round(rate * duration);
  const block = Math.floor(rate * 0.04);
  for (let start = 0; start < count; start += block) {
    const channel = (tone: Signal) => Float32Array.from({ length: Math.min(block, count - start) },
      (_, i) => tone((start + i) / rate));
    frame = analyzer.process(right ? [channel(left), channel(right)] : [channel(left)], meters);
  }
  return frame;
}

test('pitch interpolates off-bin fundamentals from bass to treble, preserving opposite-polarity stereo', () => {
  for (const rate of [8000, 44100, 48000, 96000]) {
    for (const midi of [21, 45, 60, 69, 89, 101]) {
      const frequency = hz(midi);
      const frame = play(new Analyzer(rate), sine(frequency), sine(frequency, -0.15), ['pitch'], 0.75);
      assert.deepEqual(pitches(frame), [midi]);
      close(frame.pitch.frequencies[0], frequency);
      assert.equal(frame.spectrum, undefined);
    }
  }
});

test('strong upper partials and a missing fundamental are grouped into a single note', () => {
  const frequency = hz(40);
  for (const amplitudes of [[0.1, 1], [0.05, 0.15, 1, 0.55, 0.22], [0, 1, 0.75, 0.5]]) {
    const tone = mix(...amplitudes.map((a, i) => sine(frequency * (i + 1), 0.3 * a)));
    const frame = play(new Analyzer(48000), tone);
    assert.deepEqual(pitches(frame), [40]);
    close(frame.pitch.frequencies[0], frequency);
  }
});

test('polyphonic detection separates chords, an inversion, a fifth, and six simultaneous pitches', () => {
  for (const notes of [[60, 64, 67], [57, 60, 64, 67], [64, 67, 72], [55, 62], [50, 57, 60, 64, 66, 71]]) {
    const frame = play(new Analyzer(48000), chord(...notes));
    assert.deepEqual(pitches(frame), notes);
    assert.ok(frame.pitch.frequencies.every(Number.isFinite));
  }
  // The upper G is almost exactly the third harmonic of the low C.
  const open = play(new Analyzer(48000), chord(48, 64, 67));
  assert.deepEqual(pitches(open), [48, 64, 67]);
  const third = play(new Analyzer(48000), mix(sine(110), sine(330, 0.10)));
  assert.deepEqual(pitches(third), [45]);
  const stereo = play(new Analyzer(44100), sine(220), sine(440));
  assert.deepEqual(pitches(stereo), [57, 69]);
});

test('a panned D4 close to the third partial of G2 remains audible in a wide G7', () => {
  const notes = [43, 59, 62, 65];
  const signal = (side: number) => mix(...notes.map((midi, i) => mix(...[1, 0.5, 0.28, 0.1].map(
    (level, k) => sine(hz(midi) * (k + 1), 0.1 * level * (1 + side * (i - 1.5) * 0.12))))));
  const frame = play(new Analyzer(48000), signal(-1), signal(1), ['pitch'], 1.6);
  assert.deepEqual(pitches(frame), notes);
  assert.equal(voicing(frame.pitch.frequencies, defaults.pitch).chord.symbol, 'G7');
});

test('silence, white noise, isolated impulses and very low levels do not produce notes', () => {
  let seed = 2026;
  const noise = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32 - 0.5) * 0.4;
  for (const input of [() => 0, noise, (t: number) => t === 0.25 ? 1 : 0, sine(440, 0.00001)]) {
    const data = play(new Analyzer(48000), input).pitch;
    assert.deepEqual(data.frequencies, []);
    assert.deepEqual(data.previous, []);
  }
});

const gated = (threshold: number | 'off', response: Settings['pitch']['response'] = 140): Settings => ({
  ...defaults,
  pitch: { ...defaults.pitch, response, ...threshold === 'off' ? { gate: 'off' } : { gateDb: threshold } },
});

test('the default gate rejects a steady background tone on its own, under a note and under a chord', () => {
  const hum = tone(60, -57);
  const solo = tone(440, -44);
  const triad = mix(...[60, 64, 67].map(key => tone(hz(key), -43)));
  assert.equal(defaults.pitch.gate, 'on');
  assert.equal(defaults.pitch.gateDb, -54);
  for (const response of [0, 60, 140] as const) {
    const analyzer = new Analyzer(48000, gated(defaults.pitch.gateDb, response));
    const quiet = play(analyzer, hum).pitch;
    close(quiet.peakDb, -57);
    assert.ok(belowGate(quiet, defaults.pitch));
    assert.deepEqual(quiet.previous, []);
    assert.deepEqual(pitches(play(analyzer, mix(solo, hum))), [69]);
    assert.deepEqual(pitches(play(analyzer, mix(triad, hum))), [60, 64, 67]);
    assert.ok(belowGate(play(analyzer, hum).pitch, defaults.pitch));
  }
  const off = play(new Analyzer(48000, gated('off')), mix(solo, hum)).pitch;
  assert.equal(off.frequencies.length, 2);
  close(off.frequencies[0], 440);
  close(off.frequencies[1], 60);
});

test('a gated hum cannot claim a louder harmonic as its own, but clear partials can support a faint root', () => {
  const hum = mix(tone(60, -57), tone(120, -58), tone(180, -59));
  for (const frequency of [120, 180, 240]) {
    const instrument = mix(tone(frequency, -44), tone(frequency * 2, -46), tone(frequency * 3, -49));
    const data = play(new Analyzer(48000), mix(hum, instrument)).pitch;
    assert.equal(data.frequencies.length, 1);
    close(data.frequencies[0], frequency);
  }
  const bass = mix(tone(110, -57), tone(220, -40), tone(330, -46));
  assert.deepEqual(pitches(play(new Analyzer(48000), bass)), [45]);
});

test('the gate uses the louder channel in dBFS even for off-bin, one-sided and opposite-polarity audio', () => {
  const silence = () => 0;
  for (const rate of [8000, 44100, 48000, 96000]) {
    for (const [gate, db] of [[-36, -36.5], [-36, -35.5], [-78, -77.5], [-6, -6.5]]) {
      const a = tone(442.7, db);
      for (const [l, r] of [[a, silence], [silence, a], [a, (t: number) => -a(t)]]) {
        const frame = play(new Analyzer(rate, gated(gate)), l, r, ['pitch'], 0.8);
        close(frame.pitch.peakDb, db, 0.08);
        assert.deepEqual(pitches(frame), db < gate ? [] : [69]);
      }
    }
  }
});

test('adjusting or bypassing the gate clears only Pitch and applies to each voice', () => {
  const ids: MeterId[] = ['pitch', 'spectrum', 'levels', 'history'];
  const analyzer = new Analyzer(48000);
  const reference = new Analyzer(48000);
  const hum = tone(60, -42);
  const music = mix(hum, tone(440, -31));
  for (const signal of [hum, music]) {
    play(reference, signal, undefined, ids);
    play(analyzer, signal, undefined, ids);
  }
  analyzer.configure(gated(-36));
  const samples = [new Float32Array(1920)];
  const next = analyzer.process(samples, ids);
  const baseline = reference.process(samples, ids);
  assert.equal(next.pitch, undefined);
  assert.equal(baseline.pitch.frequencies.length, 2);
  assert.ok(baseline.pitch.previous.length > 0);
  for (const key of ['spectrum', 'left', 'history'] as const) assert.deepEqual(next[key], baseline[key]);
  const filtered = play(analyzer, music, undefined, ids);
  assert.deepEqual(pitches(filtered), [69]);
  assert.deepEqual(filtered.pitch.previous, []);
  analyzer.configure(gated(-25));
  assert.ok(belowGate(play(analyzer, music).pitch, gated(-25).pitch));
  analyzer.configure(gated('off'));
  assert.equal(play(analyzer, music).pitch.frequencies.length, 2);
});

test('the staff redraws when the gate status changes and ignores level fluctuations under the gate', () => {
  const noTone = { frequencies: [], previous: [], peakDb: -Infinity };
  const quiet = { ...noTone, peakDb: -57 };
  assert.ok(!belowGate(noTone, defaults.pitch));
  assert.ok(!belowGate(quiet, gated('off').pitch));
  assert.ok(!samePitchDisplay(noTone, quiet, defaults.pitch));
  assert.ok(samePitchDisplay(quiet, { ...quiet, peakDb: -60 }, defaults.pitch));
  assert.ok(!samePitchDisplay(quiet, { ...quiet, peakDb: -48 }, defaults.pitch));
});

test('pitch history is bounded, holds stable notes once and clears independently of the shared FFT', () => {
  const analyzer = new Analyzer(48000);
  const reference = new Analyzer(48000);
  const ids: MeterId[] = ['pitch', 'spectrum', 'waterfall', 'spread'];
  let last: Readings;
  for (const n of [60, 62, 64, 65, 67, 69, 71, 72, 72]) {
    last = play(analyzer, chord(n), undefined, ids);
    play(reference, chord(n), undefined, ids);
  }
  assert.equal(last.pitch.previous.length, 6);
  assert.deepEqual(last.pitch.previous.map(group => voicing(group, defaults.pitch).notes[0].midi),
    [62, 64, 65, 67, 69, 71]);
  analyzer.resetMeter('pitch');
  const block = [new Float32Array(1920)];
  const after = analyzer.process(block, ids);
  const baseline = reference.process(block, ids);
  assert.equal(after.pitch, undefined);
  for (const key of ['spectrum', 'waterfall', 'spread'] as const) assert.deepEqual(after[key], baseline[key]);
  const fresh = play(analyzer, chord(69), undefined, ids);
  assert.deepEqual(pitches(fresh), [69]);
  assert.deepEqual(fresh.pitch.previous, []);
  const off = play(analyzer, chord(60), undefined, ['spectrum']);
  assert.equal(off.pitch, undefined);
  const muted = play(analyzer, () => 0);
  assert.deepEqual(muted.pitch, { frequencies: [], previous: [], peakDb: -Infinity });
});

test('retuning a held note and changing the spectrum display do not add a spurious staff entry', () => {
  const analyzer = new Analyzer(48000);
  const meters: MeterId[] = ['pitch', 'spectrum'];
  const original = play(analyzer, sine(440), undefined, meters);
  const pitch = { ...defaults.pitch, tuning: 415 };
  const spectrum = { ...defaults.spectrum, low: 1000, smoothing: 1, response: 1000 } as const;
  analyzer.configure({ ...defaults, pitch, spectrum });
  const retuned = play(analyzer, sine(440), undefined, meters);
  assert.equal(voicing(retuned.pitch.frequencies, pitch).notes[0].name, 'A♯4');
  close(retuned.pitch.frequencies[0], original.pitch.frequencies[0], 0.001);
  assert.deepEqual(retuned.pitch.previous, []);
  const next = play(analyzer, sine(660), undefined, meters);
  assert.equal(next.pitch.previous.length, 1);
  close(next.pitch.previous[0][0], 440);
});

test('fast response follows a new note immediately, steady response waits for repeated evidence', () => {
  const steady = new Analyzer(48000, { ...defaults, pitch: { ...defaults.pitch, response: 140 } });
  const fast = new Analyzer(48000, { ...defaults, pitch: { ...defaults.pitch, response: 0 } });
  const tone = sine(440);
  const first = Float32Array.from({ length: 4800 }, (_, i) => tone(i / 48000));
  assert.deepEqual(pitches(fast.process([first], ['pitch'])), [69]);
  assert.deepEqual(pitches(steady.process([first], ['pitch'])), []);
  assert.deepEqual(pitches(steady.process([first], ['pitch'])), [69]);
});

test('note names, cents, spelling and ledger positions follow the selected reference and clef-independent scale', () => {
  const s = defaults.pitch;
  const notes = (keys: number[], spelling = s.spelling) =>
    voicing(keys.map(hz), { ...s, spelling }).notes.map(n => [n.name, n.step, n.accidental]);
  assert.deepEqual(notes([60, 63, 67]), [['C4', 28, ''], ['E♭4', 30, '♭'], ['G4', 32, '']]);
  assert.deepEqual(notes([62, 66, 69]), [['D4', 29, ''], ['F♯4', 31, '♯'], ['A4', 33, '']]);
  assert.deepEqual(notes([61], 'flat'), [['D♭4', 29, '♭']]);
  assert.deepEqual(notes([61], 'sharp'), [['C♯4', 28, '♯']]);
  assert.equal(describePitch([432], { ...s, tuning: 432 }), 'A4 432.0 Hz, 0 cents');
  assert.equal(describePitch([432], s), 'A4 432.0 Hz, -32 cents');
  assert.equal(describePitch([442], s), 'A4 442.0 Hz, +8 cents');
  assert.equal(describePitch([], s), 'No stable pitch');
});

test('static pitch readings skip redraws without losing cent, note, frequency or history changes', () => {
  const s = defaults.pitch;
  const data = { frequencies: [440], previous: [[110]], peakDb: -12 };
  assert.ok(samePitchDisplay(data, structuredClone(data), s));
  assert.ok(samePitchDisplay(data, { ...data, frequencies: [440.001] }, s));
  assert.ok(!samePitchDisplay(data, { ...data, frequencies: [440.1] }, s)); // same cents
  const bass = { ...data, frequencies: [27.5] };
  assert.ok(!samePitchDisplay(bass, { ...data, frequencies: [27.51] }, s)); // same Hz to one decimal
  const edge = hz(21.5);
  assert.ok(!samePitchDisplay({ ...data, frequencies: [edge - 0.00001] },
    { ...data, frequencies: [edge + 0.00001] }, s));
  assert.ok(!samePitchDisplay(data, { ...data, previous: [[220]] }, s));
  assert.ok(samePitchDisplay(data, { ...data, previous: [] }, { ...s, trail: 0 }));
  assert.ok(!samePitchDisplay(data, { ...data, frequencies: [] }, s));
  assert.ok(samePitchDisplay(data, { ...data, frequencies: [440, 554] }, { ...s, mode: 'solo' }));
});

test('chord names require complete pitch classes, allow inversions and respect solo mode and voice limits', () => {
  const options = defaults.pitch;
  const group = (...keys: number[]) => voicing(keys.map(hz), options);
  assert.equal(group(64, 67, 72).chord.name, 'C major over E');
  assert.equal(group(64, 67, 72).chord.symbol, 'C/E');
  assert.equal(group(60, 63, 67).chord.symbol, 'Cm');
  assert.equal(group(58, 62, 65).chord.symbol, 'B♭');
  assert.equal(group(60, 64, 67, 71).chord.symbol, 'Cmaj7');
  assert.equal(group(60, 63, 66).chord.symbol, 'Cdim');
  assert.equal(group(50, 57, 60, 64, 66, 71).chord.symbol, 'D13');
  assert.equal(group(60, 63, 67, 70, 74, 77).chord.symbol, 'Cm11');
  assert.equal(group(59, 60, 61).chord, undefined);
  assert.equal(group(60, 67).chord, undefined);
  assert.equal(group(60, 64, 67, 72).chord.symbol, 'C');
  const input = [67, 64, 60].map(hz);
  assert.equal(voicing(input, { ...options, mode: 'solo' }).notes[0].name, 'G4');
  assert.equal(voicing(input, { ...options, voices: 2 }).notes.length, 2);
});
