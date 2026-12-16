import { processAudioToSpectrogram } from '@src/lib/audioEngine';
import { applyGainEdit } from '@src/lib/gainEditCommand';
import { useAppStore } from '@src/store';
import { processAudioToSpectrogram as analyzeReference } from '@reference/lib/audioEngine';
import { applyGainEdit as editReference } from '@reference/lib/gainEditCommand';
import { useAppStore as referenceStore } from '@reference/store';

const status = document.querySelector('#status');
const query = new URLSearchParams(location.search);
const seconds = Math.max(10, Number(query.get('seconds')) || 60);
const repeats = Math.max(1, Math.floor(Number(query.get('repeats')) || 7));
const sampleRate = 48000;
const now = () => performance.now();

function signal(duration) {
  const source = new AudioBuffer({ numberOfChannels: 2, length: duration * sampleRate, sampleRate });
  let seed = 123;
  for (let c = 0; c < 2; c++) {
    const signal = source.getChannelData(c);
    for (let i = 0; i < signal.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      signal[i] = 0.1 * Math.sin(i * (c + 1) * 0.054) + 0.12 * Math.sin(i * 0.37) + (seed / 2 ** 32 - 0.5) * 0.06;
    }
  }
  return source;
}

// Count distinct retained numeric backing stores, excluding transient buffers,
// the old PNG string, JS objects, the playback copy and graphics memory.
function retainedBytes(states) {
  const buffers = new Set();
  const record = view => buffers.add(view.buffer);
  for (const state of states) {
    const pcm = state.audioBuffer;
    if (pcm.planes) {
      for (const plane of pcm.planes) plane.forEach(record);
      for (const tile of state.spectrogram.tiles) {
        record(tile.levels);
        record(tile.peaks);
      }
    } else {
      for (let c = 0; c < pcm.numberOfChannels; c++) {
        record(pcm.getChannelData(c));
        state.stftReal[c].forEach(record);
        state.stftImag[c].forEach(record);
      }
      record(state.spectrogramPixels);
    }
  }
  let bytes = 0;
  for (const buffer of buffers) bytes += buffer.byteLength;
  return bytes;
}

async function run({ analyze, edit, getState }, source, memory) {
  const times = {};
  const start = now();
  const analysis = await analyze(source);
  times.analysis = now() - start;
  const store = getState();
  store.loadAudioDocument({
    // The previous engine returned pixels and a URL separately from the PCM.
    audioBuffer: source, spectrogramPixels: analysis.pixels, spectrogramUrl: analysis.imageUrl,
    ...analysis, sourceFileName: 'benchmark.wav',
  });

  for (const [name, length] of [['box250ms', 0.25], ['box5s', 5], ['fullBand', source.duration]]) {
    const full = length === source.duration;
    const startX = full ? 0 : 0.32;
    const selections = [{
      id: 'benchmark', type: full ? 'frequency' : 'rectangle',
      startX, endX: startX + length / source.duration, startY: 0.18, endY: 0.65,
    }];
    const before = now();
    const success = await edit({ selections, gainDb: -6, channelStrategy: 'all' });
    times[name] = now() - before;
    const state = getState();
    if (!success || state.currentHistoryIndex !== 1) throw new Error(state.processingWarning || 'No edit');

    if (memory) {
      memory.loaded ??= retainedBytes([state.audioHistory[0]]);
      memory[name] = retainedBytes(state.audioHistory) - memory.loaded;
    }
    // Validate the edit outside the timed region, for both PCM representations.
    const pcm = state.audioHistory[1].audioBuffer;
    const i = Math.floor((startX + 0.1 / source.duration) * source.length);
    const original = source.getChannelData(0);
    const edited = pcm.read ? pcm.read(0, i, 256) : pcm.getChannelData(0).subarray(i, i + 256);
    if (!edited.every(Number.isFinite) || !edited.some((v, j) => Math.abs(v - original[i + j]) > 1e-4)) {
      throw new Error('Invalid edited samples');
    }
    store.undo();
  }
  times.total = Object.values(times).reduce((a, b) => a + b);
  times.analysisAndBoxes = times.analysis + times.box250ms + times.box5s;
  return times;
}

function medians(samples) {
  const result = {};
  for (const key of Object.keys(samples[0])) {
    const values = samples.map(row => row[key]).sort((a, b) => a - b);
    const mid = values.length >> 1;
    result[key] = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }
  return result;
}

async function main() {
  const engines = [
    { name: 'current', analyze: processAudioToSpectrogram, edit: applyGainEdit, getState: useAppStore.getState },
  ];
  if (analyzeReference !== processAudioToSpectrogram) {
    engines.push({ name: 'reference', analyze: analyzeReference, edit: editReference, getState: referenceStore.getState });
  }
  status.textContent = 'Warming up…';
  const results = {};
  const warmup = signal(10);
  for (const engine of engines) {
    results[engine.name] = { warmup: await run(engine, warmup), retainedBytesByOperation: {}, samples: [] };
  }
  const source = signal(seconds);
  for (let i = 0; i < repeats; i++) {
    // Alternate order to reduce sensitivity to changes in machine load.
    for (const engine of engines) {
      status.textContent = `Running ${engine.name} trial ${i + 1} of ${repeats}…`;
      const result = results[engine.name];
      result.samples.push(await run(engine, source, i === repeats - 1 ? result.retainedBytesByOperation : null));
    }
    engines.reverse();
  }
  for (const result of Object.values(results)) result.median = medians(result.samples);
  const speedup = {};
  if (results.reference) {
    for (const key of Object.keys(results.current.median)) {
      speedup[key] = results.reference.median[key] / results.current.median[key];
    }
  }
  status.textContent = JSON.stringify({
    seconds, sampleRate, units: 'ms', cores: navigator.hardwareConcurrency, speedup, ...results,
  }, null, 2);
  status.dataset.done = 'true';
}

main().catch(error => {
  status.textContent = String(error);
  status.dataset.done = 'error';
  console.error(error);
});
