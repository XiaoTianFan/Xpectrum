import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as tick } from 'node:timers/promises';
import type { PointerEvent } from 'react';
import { parameterReset, finishParameterTap } from './parameterReset';

function gesture() {
  const control = { isConnected: true, closest: () => null };
  let calls = 0;
  const reset = () => calls++;
  const event = (timeStamp: number, clientX = 20) => ({
    pointerId: 1, isPrimary: true, button: 0, currentTarget: control,
    pointerType: 'touch', timeStamp, clientX, clientY: 0,
  }) as unknown as PointerEvent;
  return {
    calls: () => calls, control,
    tap(time: number, x = 20, duration = 40) {
      // React can rerender the control between any two events.
      parameterReset(reset).onPointerDownCapture(event(time, x));
      parameterReset(reset).onPointerUpCapture(event(time + duration, x));
    },
    handlers: parameterReset(reset), event,
  };
}

test('two close taps reset only the tapped control after its native change', async () => {
  const a = gesture(), b = gesture();
  a.tap(0);
  b.tap(100);
  b.tap(260, 25);
  assert.equal(b.calls(), 0);
  await tick(5);
  assert.equal(a.calls(), 0);
  assert.equal(b.calls(), 1);
});

test('drag, cancellation, delayed taps and disconnected controls cannot reset an edit', async () => {
  const g = gesture();
  for (const cancel of [false, true]) {
    const { handlers, event } = g;
    g.tap(0);
    handlers.onPointerDownCapture(event(100));
    if (cancel) handlers.onPointerCancelCapture(event(110));
    else handlers.onPointerMoveCapture(event(110, 50));
    handlers.onPointerUpCapture(event(125));
  }
  g.tap(600);
  g.tap(1100);
  g.tap(1250, 80);
  g.tap(1400, 80, 500);
  await tick(5);
  assert.equal(g.calls(), 0);
  g.tap(2000);
  g.tap(2130);
  g.control.isConnected = false;
  await tick(5);
  assert.equal(g.calls(), 0);
});

test('choosing one option and reopening the choice is not a double tap', async () => {
  const menu = gesture();
  menu.tap(100);
  finishParameterTap(menu.event(200).currentTarget);
  menu.tap(320);
  await tick(5);
  assert.equal(menu.calls(), 0);
});

test('a synthesized touch dblclick after a popup closes cannot reset the control underneath', async () => {
  const menu = gesture(), below = gesture();
  const double = { currentTarget: below.control, preventDefault() {} } as unknown as Parameters<typeof below.handlers.onDoubleClick>[0];
  menu.tap(0);
  below.tap(100);
  below.handlers.onDoubleClick(double);
  await tick(5);
  assert.equal(below.calls(), 0);
  below.tap(240);
  below.handlers.onDoubleClick(double);
  await tick(5);
  assert.equal(below.calls(), 1);
  const mouse = below.event(450);
  Object.assign(mouse, { pointerType: 'mouse' });
  below.handlers.onPointerDownCapture(mouse);
  below.handlers.onDoubleClick(double);
  assert.equal(below.calls(), 2);
});
