import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/services/walking-heading.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function harness() {
  const timers = new Map();
  const watches = [];
  let now = 100_000;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: (name) => {
      assert.equal(name, 'expo-location');
      return {
        watchHeadingAsync(receive, error) {
          const { promise, resolve, reject } = Promise.withResolvers();
          const watch = { receive, error, reject, removed: 0 };
          watch.ready = () => resolve({ remove: () => watch.removed++ });
          watches.push(watch);
          return promise;
        },
      };
    },
    Date: { now: () => now },
    setTimeout: (fn, delay) => {
      timers.set(fn, now + delay);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
  });
  return {
    start() {
      const events = [];
      const stop = exports.watchWalkingHeading((value) => events.push(structuredClone(value)));
      const watch = watches.at(-1);
      const send = (trueHeading, accuracy = 3, magHeading = -1) => watch.receive({ trueHeading, magHeading, accuracy });
      return Object.assign(watch, { send, events, stop });
    },
    advance(ms) {
      now += ms;
      for (const [fn, expires] of timers) {
        if (expires > now) continue;
        timers.delete(fn);
        fn();
      }
    },
    timers,
  };
}

test('the compass prefers true north, wraps Android declination and falls back to magnetic north', async () => {
  const h = harness();
  const watch = h.start();
  watch.ready();
  await flush();
  watch.send(0, 3, 7);
  h.advance(200);
  watch.send(-6, 2, 2);
  h.advance(200);
  watch.send(-1, 1, 128);
  assert.deepEqual(watch.events, [
    { degrees: 0, accuracy: 3 },
    { degrees: 354, accuracy: 2 },
    { degrees: 128, accuracy: 1 },
  ]);
  watch.stop();
  watch.stop();
  assert.equal(watch.removed, 1);
});

test('turns across north suppress jitter, keep the latest sample and reflect calibration changes', () => {
  const h = harness();
  const watch = h.start();
  watch.send(359);
  watch.send(0);
  h.advance(100);
  assert.equal(watch.events.length, 1);
  watch.send(2);
  watch.send(90);
  watch.send(170);
  h.advance(99);
  assert.equal(watch.events.length, 2);
  h.advance(1);
  watch.send(170, 1);
  h.advance(60_000);
  assert.deepEqual(watch.events, [
    { degrees: 359, accuracy: 3 },
    { degrees: 2, accuracy: 3 },
    { degrees: 170, accuracy: 3 },
    { degrees: 170, accuracy: 1 },
  ]);
  watch.stop();
});

test('unreliable data hides the beam and discards pending turns until a usable measurement returns', () => {
  const h = harness();
  const watch = h.start();
  watch.send(12);
  watch.send(36);
  watch.send(90, 0, 85);
  assert.equal(h.timers.size, 0);
  watch.send(-1, 3, NaN);
  watch.send(NaN, 3, 360);
  watch.send(0, 4);
  watch.send(32, 1);
  assert.deepEqual(watch.events, [{ degrees: 12, accuracy: 3 }, undefined, { degrees: 32, accuracy: 1 }]);
  watch.stop();
});

test('a late handle, sensor callback or timer cannot affect a restarted walk', async () => {
  const h = harness();
  const old = h.start();
  old.send(90);
  old.send(120);
  old.stop();
  assert.equal(h.timers.size, 0);
  const current = h.start();
  current.ready();
  old.ready();
  await flush();
  old.send(180);
  old.error('late');
  h.advance(200);
  current.send(270);
  assert.deepEqual(old.events, [{ degrees: 90, accuracy: 3 }]);
  assert.deepEqual(current.events, [{ degrees: 270, accuracy: 3 }]);
  assert.equal(old.removed, 1);
  assert.equal(current.removed, 0);
  current.stop();
  assert.equal(current.removed, 1);
});

test('a failed or unsupported compass clears only the beam and cleans up the subscription', async () => {
  const h = harness();
  const unavailable = h.start();
  unavailable.reject(new Error('unavailable'));
  await flush();
  assert.deepEqual(unavailable.events, [undefined]);
  const watch = h.start();
  watch.send(25);
  watch.error('compass unavailable');
  watch.ready();
  await flush();
  watch.stop();
  assert.deepEqual(watch.events, [{ degrees: 25, accuracy: 3 }, undefined]);
  assert.equal(watch.removed, 1);
});
