import assert from 'node:assert/strict';
import type { SelectionArea } from '../store';
import {
  displayXToWorldX,
  frequencyToNormalized,
  displayPointToPaneLocalPoint,
  displayPointToSelectionPoint,
  normalizedToFrequency,
  panTimeView,
  selectionToBinRange,
  selectionToDisplaySelections,
  selectionToVisibleDisplaySelection,
  worldXToDisplayX,
  zoomTimeView,
} from './spectrogramView';

function assertPointClose(actual: { x: number; y: number }, expected: { x: number; y: number }) {
  assert.equal(actual.x, expected.x);
  assert.ok(Math.abs(actual.y - expected.y) < 1e-12, `expected y ${expected.y}, received ${actual.y}`);
}

const topPanePoint = displayPointToSelectionPoint({ x: 0.25, y: 0.25 }, 2);
assert.equal(topPanePoint.channelIndex, 0);
assert.equal(topPanePoint.coordinateSpace, 'channel-local');
assert.equal(topPanePoint.x, 0.25);
assert.equal(topPanePoint.y, 0.5);

const bottomPanePoint = displayPointToSelectionPoint({ x: 0.25, y: 0.75 }, 2);
assert.equal(bottomPanePoint.channelIndex, 1);
assert.equal(bottomPanePoint.coordinateSpace, 'channel-local');
assert.equal(bottomPanePoint.x, 0.25);
assert.equal(bottomPanePoint.y, 0.5);

const monoPoint = displayPointToSelectionPoint({ x: 0.25, y: 0.75 }, 1);
assert.equal(monoPoint.channelIndex, 0);
assert.equal(monoPoint.coordinateSpace, 'full-canvas');
assert.equal(monoPoint.y, 0.75);

assertPointClose(displayPointToPaneLocalPoint({ x: 0.4, y: 0.1 }, 0, 2), { x: 0.4, y: 0.2 });
assertPointClose(displayPointToPaneLocalPoint({ x: 0.4, y: 0.6 }, 1, 2), { x: 0.4, y: 0.2 });
assertPointClose(displayPointToPaneLocalPoint({ x: 0.4, y: 0.4 }, 1, 2), { x: 0.4, y: 0 });
assertPointClose(displayPointToPaneLocalPoint({ x: 0.4, y: 1 }, 0, 2), { x: 0.4, y: 1 });

const stereoSelection: SelectionArea = {
  id: 'selection-1',
  type: 'rectangle',
  startX: 0.1,
  startY: 0.2,
  endX: 0.4,
  endY: 0.6,
  coordinateSpace: 'channel-local',
  channels: 'all',
  sourcePane: 0,
};

const [leftDisplaySelection, rightDisplaySelection] = selectionToDisplaySelections(stereoSelection, 2);
assert.deepEqual(
  {
    startY: leftDisplaySelection.startY,
    endY: leftDisplaySelection.endY,
    sourcePane: leftDisplaySelection.sourcePane,
  },
  {
    startY: 0.1,
    endY: 0.3,
    sourcePane: 0,
  },
);
assert.deepEqual(
  {
    startY: rightDisplaySelection.startY,
    endY: rightDisplaySelection.endY,
    sourcePane: rightDisplaySelection.sourcePane,
  },
  {
    startY: 0.6,
    endY: 0.8,
    sourcePane: 1,
  },
);

assert.deepEqual(selectionToBinRange(stereoSelection, 1024), {
  start: 409,
  end: 819,
});

const sampleRate = 48000;
assert.equal(normalizedToFrequency(0, sampleRate), sampleRate / 2);
assert.ok(Math.abs(normalizedToFrequency(1, sampleRate)) < 1e-9);
assert.ok(Math.abs(frequencyToNormalized(0, sampleRate) - 1) < 1e-12);
assert.ok(Math.abs(frequencyToNormalized(sampleRate / 2, sampleRate)) < 1e-12);

assert.deepEqual(selectionToBinRange({ startY: 0, endY: 1 }, 1024, sampleRate), {
  start: 0,
  end: 1023,
});

const melMidFrequency = normalizedToFrequency(0.5, sampleRate);
assert.ok(melMidFrequency > 3400 && melMidFrequency < 3500);
assert.ok(Math.abs(frequencyToNormalized(melMidFrequency, sampleRate) - 0.5) < 1e-12);

const zoomedView = { startX: 0.2, endX: 0.6 };
assert.equal(displayXToWorldX(0, zoomedView), 0.2);
assert.equal(displayXToWorldX(0.25, zoomedView), 0.3);
assert.equal(displayXToWorldX(0.75, zoomedView), 0.5);
assert.equal(displayXToWorldX(1, zoomedView), 0.6);
assert.ok(Math.abs(worldXToDisplayX(0.3, zoomedView) - 0.25) < 1e-12);
assert.ok(Math.abs(worldXToDisplayX(0.5, zoomedView) - 0.75) < 1e-12);

const anchorBeforeZoom = displayXToWorldX(0.5, zoomedView);
const zoomedInView = zoomTimeView(zoomedView, 0.5, -120, { minSpan: 0.01 });
assert.ok(zoomedInView.endX - zoomedInView.startX < zoomedView.endX - zoomedView.startX);
assert.ok(Math.abs(displayXToWorldX(0.5, zoomedInView) - anchorBeforeZoom) < 1e-12);

assert.deepEqual(panTimeView({ startX: 0.2, endX: 0.4 }, -1), { startX: 0, endX: 0.2 });
assert.deepEqual(panTimeView({ startX: 0.2, endX: 0.4 }, 1), { startX: 0.8, endX: 1 });

const zoomedSelection = selectionToVisibleDisplaySelection({
  id: 'zoomed-selection',
  type: 'rectangle',
  startX: displayXToWorldX(0.25, zoomedView),
  startY: 0.1,
  endX: displayXToWorldX(0.75, zoomedView),
  endY: 0.9,
}, zoomedView);

assert.ok(zoomedSelection);
assert.ok(Math.abs(zoomedSelection.startX - 0.25) < 1e-12);
assert.ok(Math.abs(zoomedSelection.endX - 0.75) < 1e-12);
