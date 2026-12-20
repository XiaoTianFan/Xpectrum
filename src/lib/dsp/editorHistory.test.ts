import { test } from 'node:test';
import assert from 'node:assert/strict';
import { useAppStore, type SelectionArea } from '../../store';
import { canUndo, canRedo } from '../editorHistory';
import { applyGainEdit } from '../gainEditCommand';
import { processAudioToSpectrogram } from '../audioEngine';
import { PcmAudio } from './pcm';

const s = useAppStore.getState;
const audio = () => s().audioHistory[s().currentHistoryIndex];
const range: SelectionArea = { id: 'region', type: 'time', startX: 0.1, endX: 0.7, startY: 0, endY: 1 };
const recording = async () => {
  const pcm = PcmAudio.fromChannels([Float32Array.from({ length: 16000 }, (_, i) => 0.4 * Math.sin(i * 0.025))], 16000);
  return { ...(await processAudioToSpectrogram(pcm)), sourceFileName: 'take.wav' };
};

test('gain, one slider drag and a drawn region undo separately and replay in order', async () => {
  const original = await recording();
  s().loadAudioDocument(original);
  s().replaceSelections(range);
  const selection = s().selections;
  s().toggleAudition('solo');
  s().beginEdit();
  for (let i = 1; i <= 80; i++) s().setGain(-i / 10);
  s().endEdit();
  assert.equal(s().audioHistory.length, 1);
  assert.ok(await applyGainEdit({ selections: selection, gainDb: s().gain, preserveSelections: true }));
  const rendered = audio();
  assert.notEqual(rendered.audioBuffer, original.audioBuffer);
  s().undo();
  assert.equal(audio(), original);
  assert.equal(s().audition, 'solo');
  assert.equal(s().selections, selection);
  assert.equal(s().gain, -8);
  s().undo();
  assert.equal(s().gain, 0);
  assert.equal(s().selections, selection);
  s().undo();
  assert.deepEqual(s().selections, []);
  assert.equal(s().audition, null);
  assert.ok(!canUndo(s()));
  s().redo();
  s().redo();
  s().redo();
  assert.equal(audio(), rendered);
  assert.equal(s().selections, selection);
  assert.equal(s().gain, -8);
  assert.ok(!canRedo(s()));
});

test('add, invert, clear and instant edits restore masks with channel and brush details', async () => {
  s().loadAudioDocument(await recording());
  s().replaceSelections(range);
  s().toggleAddSelection();
  s().addSelection({
    ...range,
    id: 'stroke',
    type: 'brush',
    points: [{ x: 0.3, y: 0.4 }],
    channels: [0],
    brushSize: 16,
  });
  const shapes = s().selections;
  s().invertSelection();
  s().setPreviewGainEdges(true);
  s().clearSelections();
  s().undo();
  assert.equal(s().selections, shapes);
  assert.ok(s().addingSelection && s().selectionInverted && s().previewGainEdges);
  s().undo();
  s().undo();
  s().undo();
  assert.deepEqual(s().selections, [range]);
  assert.ok(!s().selectionInverted && !s().previewGainEdges);
  s().setEditMode('instant');
  assert.ok(await applyGainEdit({ selections: s().selections, gainDb: -2 }));
  assert.equal(s().selections.length, 0);
  s().undo();
  assert.deepEqual(s().selections, [range]);
  s().redo();
  assert.equal(s().selections.length, 0);
});

test('a cancelled drag preserves redo and a new parameter discards the complete audio branch', async () => {
  const original = await recording();
  s().loadAudioDocument(original);
  s().pushAudioHistory({ ...original });
  s().undo();
  const initial = s().trackTools.declip;
  s().beginEdit();
  s().setEffect({ ...initial, threshold: -4 });
  assert.ok(canUndo(s()) && !canRedo(s()));
  s().setEffect({ ...initial });
  s().endEdit();
  s().clearSelections();
  s().setGain(0);
  assert.ok(canRedo(s()) && !canUndo(s()));
  assert.equal(s().audioHistory.length, 2);
  s().setEffect({ ...initial, threshold: -3 });
  assert.ok(!canRedo(s()));
  assert.equal(s().audioHistory.length, 1);
  s().undo();
  assert.deepEqual(s().trackTools.declip, initial);
  s().redo();
  assert.equal(s().trackTools.declip.threshold, -3);
  assert.equal(audio(), original);
});

test('each take parks pending controls, automation, region history and redo independently', async () => {
  const take = await recording();
  s().closeAll();
  s().openFiles([{ audio: take }, { audio: { ...take } }]);
  const clips = s().audioHistory;
  const pitch = s().trackTools.pitch;
  const line = [
    { x: 0, y: 0 },
    { x: 0.3, y: -5 },
    { x: 1, y: 0 },
  ];
  s().setEffect({ ...pitch, line });
  s().setBrushSize(23);
  s().setHardness(50);
  s().beginEdit();
  s().setGain(-6);
  s().switchRecording(1);
  assert.ok(!canUndo(s()));
  assert.equal(s().gain, 0);
  s().replaceSelections(range);
  s().undo();
  s().switchRecording(0);
  assert.equal(s().audioHistory, clips);
  assert.equal(s().gain, -6);
  assert.equal(s().brushSize, 23);
  assert.equal(s().hardness, 50);
  s().undo();
  s().undo();
  s().undo();
  assert.equal(s().trackTools.pitch.line, line);
  s().undo();
  assert.equal(s().trackTools.pitch, pitch);
  s().switchRecording(1);
  s().redo();
  assert.deepEqual(s().selections, [range]);
  s().closeAll();
  assert.ok(!canUndo(s()) && !canRedo(s()));
});

test('mixed history evicts unreachable revisions and never stores fingerprint keys', async () => {
  const take = await recording();
  s().loadAudioDocument(take);
  s().setFingerprintPrivateEmbedKey('unrelated-secret');
  s().setFingerprintStrength(94);
  assert.ok(!JSON.stringify(s().editorHistory).includes('unrelated-secret'));
  s().setFingerprintPrivateEmbedKey('');
  for (let i = 1; i <= 70; i++) {
    s().setHardness(i);
    s().pushAudioHistory({ ...take });
  }
  assert.equal(s().audioHistory.length, 50);
  for (let i = 0; i < 220; i++) s().setGain(i / 10);
  assert.equal(s().editorHistory.past.length, 256);
  assert.ok(s().audioHistory.length < 50);
  const total = s().audioHistory.length;
  while (canUndo(s())) s().undo();
  assert.equal(s().currentHistoryIndex, 0);
  while (canRedo(s())) s().redo();
  assert.equal(s().currentHistoryIndex, total - 1);
  assert.equal(s().gain, 21.9);
});
