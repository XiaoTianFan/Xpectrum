import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AutomationQueue } from './automationQueue';
import { AutomationTake } from './automationTake';
import { newProject, newTrack } from './model';
import { AudioEditBuffers, sessionPlan, mergeChanges, planChanges } from './graph';
import { Mixer } from './render';

function fixture() {
  const p = newProject();
  const t = newTrack('audio', 1);
  const send = newTrack('aux', 1);
  t.mix.gain = -6;
  t.sends.push({ to: send.id, gain: -9, pre: false });
  t.mix.curves.pan = Array.from({ length: 50000 }, (_, i) => ({ time: i / 1000, value: i % 91 }));
  p.tracks.unshift(t, send);
  const library = new Map();
  const make = () => sessionPlan(take.view, library, 48000);
  const take = new AutomationTake(p, library);
  const plan = make();
  const mixer = new Mixer(structuredClone(plan), new Map(), 128);
  const sendTo = new AutomationQueue(),
    receive = new AutomationQueue(structuredClone(sendTo.buffer));
  const buffers = new AudioEditBuffers();
  const read = () => receive.drain(mixer, buffers);
  const at = (time: number) => ({ time, lap: 0, start: 0, end: 50 });
  return { p, t, send, take, at, make, plan, mixer, sendTo, receive, buffers, read };
}

test('shared controls and the fallback port produce identical plans for trims, inserts, sends and dense releases', () => {
  const { t, send, take, at, make, plan, mixer, sendTo, buffers, read } = fixture();
  const previous = structuredClone(plan);
  let fallback = previous;
  let current = plan;
  const keys = ['gain', 'pan', 'fx.threshold', 'send.' + send.id + '.gain'];
  const tokens = keys.map(() => Symbol());
  function post() {
    const next = make();
    const revision = planChanges(next, current);
    assert.ok(sendTo.send(current, revision));
    fallback = mergeChanges(fallback, structuredClone(revision), buffers);
    current = next;
  }
  for (let i = 0; i < keys.length; i++) {
    take.input(t.id, 'touch', at(0.1 + i * 0.02), { [keys[i]]: -14 }, tokens[i]);
    post();
  }
  read();
  assert.deepEqual(mixer.plan, fallback);
  assert.equal(mixer.plan.channels[0].strip.gain, 0);
  for (let i = 0; i < keys.length; i++) {
    take.release(at(1 + i * 0.02), tokens[i]);
    post();
  }
  read();
  assert.deepEqual(mixer.plan, fallback);
  assert.deepEqual(mixer.plan, current);
});

test('one slot publishes every axis together, including held dense curves and their release', () => {
  const { t, take, at, make, plan, mixer, sendTo, read } = fixture();
  const token = Symbol();
  const updates = { pan: -44, gain: -8, 'fx.midHz': 1500, 'fx.mid': 2 };
  take.input(t.id, 'touch', at(0.5), updates, token);
  const first = make();
  assert.ok(sendTo.send(plan, planChanges(first, plan)));
  assert.deepEqual(mixer.plan, plan);
  read();
  assert.deepEqual(mixer.plan, first);
  for (const [key, value] of Object.entries(updates))
    assert.equal(mixer.plan.channels[0].strip.curves[key][0].value, value);
  take.input(t.id, 'touch', at(0.55), { pan: 15, 'fx.midHz': 1750, 'fx.mid': -4 }, token);
  const next = make();
  assert.ok(sendTo.send(first, planChanges(next, first)));
  read();
  assert.deepEqual(mixer.plan, next);
  take.release(at(2.5), token);
  const end = make();
  assert.ok(sendTo.send(next, planChanges(end, next)));
  read();
  assert.deepEqual(mixer.plan, end);
});

test('a compound update too large for a slot leaves no partial axes or stale values', () => {
  const { t, take, at, make, plan, mixer, sendTo, read } = fixture();
  take.input(t.id, 'latch', at(0.3), { gain: -2, pan: 80 });
  const next = make();
  const revision = planChanges(next, plan);
  const points = Array.from({ length: 24 }, (_, i) => ({ time: i * 0.1, value: i }));
  revision.channels[0].strip.curves['fx.mid'] = points;
  revision.channels[0].strip.curves['fx.treble'] = points;
  assert.equal(sendTo.send(plan, revision), false);
  read();
  assert.deepEqual(mixer.plan, plan);
  assert.ok(sendTo.send(plan, planChanges(next, plan)));
  read();
  assert.deepEqual(mixer.plan, next);
});

test('port revisions are barriers even when another gesture was published before port delivery', () => {
  const { p, t, take, at, make, plan, mixer, sendTo, receive, buffers, read } = fixture();
  take.input(t.id, 'latch', at(1), { gain: 2 });
  const first = make();
  assert.ok(sendTo.send(plan, planChanges(first, plan)));
  take.input(t.id, 'latch', at(2), { gain: -12, pan: -7 });
  // A base insert edit goes through the port between the two gestures.
  take.rebase({
    ...p,
    tracks: p.tracks.map((track) =>
      track.id === t.id ? { ...t, mix: { ...t.mix, fx: { ...t.mix.fx, threshold: -26 } } } : track,
    ),
  });
  const second = make();
  const fallback = planChanges(second, first);
  assert.ok(!sendTo.send(first, fallback));
  sendTo.barrier();
  take.input(t.id, 'latch', at(3), { pan: 3 });
  const last = make();
  assert.ok(sendTo.send(second, planChanges(last, second)));
  read();
  read();
  assert.deepEqual(mixer.plan, first);
  receive.barrier();
  mixer.update(mergeChanges(mixer.plan, structuredClone(fallback), buffers));
  read();
  assert.deepEqual(mixer.plan, last);
});

test('a full queue never overwrites an unread control, and wraps without losing sync', () => {
  const { t, take, at, make, plan, mixer, sendTo, receive, buffers, read } = fixture();
  let prior = plan,
    pauses = 0;
  for (let i = 0; i < 185; i++) {
    take.input(t.id, 'latch', at(i / 70), { pan: i % 70 });
    const next = make();
    const delta = planChanges(next, prior);
    if (!sendTo.send(prior, delta)) {
      pauses++;
      sendTo.barrier();
      read();
      assert.deepEqual(mixer.plan, prior);
      receive.barrier();
      mixer.update(mergeChanges(mixer.plan, structuredClone(delta), buffers));
    }
    prior = next;
  }
  read();
  assert.ok(pauses > 1 && pauses < 10);
  assert.deepEqual(mixer.plan, prior);
  assert.ok(!sendTo.send(prior, { ...planChanges(plan, prior), click: true }));
});

test('linked channels publish in a single shared update or fall back together when the last channel cannot fit', () => {
  const { t, send, take, at, make, plan, mixer, sendTo, read } = fixture();
  const touch = Symbol();
  for (const channel of [t, send]) take.input(channel.id, 'touch', at(0.3), { gain: -9, pan: 20 }, touch);
  const next = make();
  const delta = planChanges(next, plan);
  assert.equal(delta.channels.length, 2);
  const updates = [];
  const update = mixer.update.bind(mixer);
  mixer.update = (value) => {
    updates.push(value);
    update(value);
  };
  const oversize = structuredClone(delta);
  oversize.channels[1].strip.curves.gain = Array.from({ length: 50 }, (_, i) => ({ time: i / 10, value: -6 }));
  assert.equal(sendTo.send(plan, oversize), false);
  read();
  assert.equal(updates.length, 0);
  assert.ok(sendTo.send(plan, delta));
  read();
  assert.equal(updates.length, 1);
  assert.deepEqual(mixer.plan, next);
  take.release(at(0.6), touch);
  const end = make();
  assert.ok(sendTo.send(next, planChanges(end, next)));
  read();
  assert.equal(updates.length, 2);
  assert.deepEqual(mixer.plan, end);
});
