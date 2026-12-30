import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as navigation from '../../src/lib/pilgrimage-navigation.ts';

const source = readFileSync(new URL('../../src/services/walking-location.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function harness() {
  const timers = new Map();
  const events = [];
  const watch = { remove: () => h.removed++ };
  const h = {
    now: 100_000,
    events,
    removed: 0,
    permission: { status: 'granted' },
    enabled: true,
    handle: watch,
    advance(ms) {
      h.now += ms;
      for (const [id, { expires, fn }] of timers) {
        if (expires > h.now) continue;
        timers.delete(id);
        fn();
      }
    },
    fix(coords = {}, timestamp = h.now) {
      h.receive({ timestamp, coords: { latitude: 35, longitude: 139, accuracy: 6, ...coords } });
    },
    start() {
      h.stop = exports.watchWalkingLocation({
        onFix: (fix) => events.push(structuredClone(fix)),
        onWeak: () => events.push('weak'),
        onError: (error) => events.push(error),
      });
      return flush();
    },
    clean(removals = 1) {
      h.stop();
      assert.equal(h.removed, removals);
      assert.equal(timers.size, 0);
    },
  };
  const expo = {
    Accuracy: { BestForNavigation: 6 },
    getForegroundPermissionsAsync: async () => h.permission,
    hasServicesEnabledAsync: async () => h.enabled,
    watchPositionAsync: async (options, receive, error) => {
      Object.assign(h, { options, receive, error });
      return h.handle;
    },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: (name) => ({ 'expo-location': expo, '@/lib/pilgrimage-navigation': navigation })[name],
    Date: { now: () => h.now },
    setTimeout: (fn, ms) => {
      const id = Symbol();
      timers.set(id, { expires: h.now + ms, fn });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
  });
  return h;
}

test('a navigation watch requires existing precise foreground access and enabled services', async () => {
  for (const [settings, error] of [
    [{ permission: { status: 'denied' } }, 'permission'],
    [{ enabled: false }, 'services'],
    [{ permission: { status: 'granted', android: { accuracy: 'coarse' } } }, 'weakAccuracy'],
    [{ permission: { status: 'granted', ios: { accuracy: 'reduced' } } }, 'weakAccuracy'],
  ]) {
    const h = Object.assign(harness(), settings);
    await h.start();
    assert.deepEqual(h.events, [error]);
    assert.equal(h.receive, undefined);
    h.clean(0);
  }
});

test('stationary fixes are delivered in GeoJSON order without inventing a direction', async () => {
  const h = harness();
  await h.start();
  assert.equal(h.options.distanceInterval, 0);
  assert.equal(h.options.timeInterval, 1000);
  assert.equal(h.options.accuracy, 6);
  assert.equal(h.options.mayShowUserSettingsDialog, false);
  h.fix({ speed: 0, heading: 0 });
  h.advance(1000);
  h.fix({ speed: 1.2, heading: 0 });
  h.advance(1000);
  h.fix({ speed: 1, heading: -1 });
  assert.deepEqual(
    h.events.map((fix) => fix.heading),
    [undefined, 0, undefined],
  );
  assert.deepEqual(h.events.map((fix) => fix.stationary), [true, false, false]);
  assert.deepEqual(h.events[1], { coordinate: [139, 35], timestamp: 101000, accuracy: 6, heading: 0, stationary: false });
  h.clean();
});

test('pre-resume, duplicate, future, stale and out-of-order fixes cannot move the route or refresh the timer', async () => {
  const h = harness();
  await h.start();
  h.fix({}, h.now - 1);
  h.fix({}, NaN);
  h.fix({}, h.now + 6000);
  h.advance(2000);
  h.fix();
  h.fix();
  h.fix({}, h.now - 500);
  h.advance(7500);
  h.fix({}, h.now - 5500);
  h.advance(4500);
  h.fix({}, h.now - 10_000);
  assert.equal(h.events.length, 3);
  assert.equal(h.events.at(-1), 'weak');
  h.clean();
});

test('bad coordinates or low accuracy pause guidance once, later precise updates recover it', async () => {
  const h = harness();
  await h.start();
  for (const coords of [
    { latitude: 91 },
    { latitude: 0, longitude: 0 },
    { longitude: NaN },
    ...[0, -1, NaN, 31, null].map((accuracy) => ({ accuracy })),
  ]) {
    h.fix(coords);
    h.advance(500);
  }
  assert.deepEqual(h.events, ['weak']);
  h.fix({ accuracy: 30 });
  assert.equal(h.events.at(-1).accuracy, 30);
  h.clean();
});

test('a silent provider becomes weak and is checked again until it recovers or access is lost', async () => {
  const h = harness();
  await h.start();
  h.advance(10_000);
  await flush();
  assert.deepEqual(h.events, ['weak']);
  h.fix();
  assert.equal(h.events.at(-1).accuracy, 6);
  h.advance(10_000);
  await flush();
  h.enabled = false;
  h.advance(10_000);
  await flush();
  assert.deepEqual(h.events.slice(2), ['weak', 'services']);
  assert.equal(h.removed, 1);
  h.fix();
  assert.equal(h.events.length, 4);
  h.clean();
});

test('a stale access check cannot override a newer fix or create another watchdog', async () => {
  const h = harness();
  await h.start();
  const pending = Promise.withResolvers();
  h.permission = pending.promise;
  h.advance(10_000);
  h.fix();
  h.advance(200);
  h.fix({ accuracy: null });
  pending.resolve({ status: 'denied' });
  await flush();
  assert.equal(h.events.at(-1), 'weak');
  h.clean();
});

test('native subscription errors distinguish revoked permission from provider failure and clean up once', async () => {
  const h = harness();
  await h.start();
  h.permission = { status: 'denied' };
  h.error();
  h.error();
  h.fix();
  await flush();
  assert.deepEqual(h.events, ['permission']);
  h.clean();

  const rejected = harness();
  const pending = Promise.withResolvers();
  rejected.handle = pending.promise;
  await rejected.start();
  pending.reject(new Error('provider error'));
  await flush();
  assert.deepEqual(rejected.events, ['unavailable']);
  rejected.clean(0);
});

test('a failed watch is detached before diagnosing the error and a delayed answer cannot revive it', async () => {
  for (const timeout of [true, false]) {
    const h = harness();
    await h.start();
    const pending = Promise.withResolvers();
    h.permission = pending.promise;
    h.error();
    assert.equal(h.removed, 1);
    if (timeout) h.advance(10_000);
    else h.stop();
    pending.resolve({ status: 'denied' });
    await flush();
    assert.deepEqual(h.events, timeout ? ['unavailable'] : []);
    h.clean();
  }
});

test('cleanup during setup drops late callbacks and removes a late native handle exactly once', async () => {
  const beforeAccess = harness();
  const start = beforeAccess.start();
  beforeAccess.stop();
  await start;
  assert.equal(beforeAccess.receive, undefined);
  beforeAccess.clean(0);

  for (const timeout of [false, true]) {
    const h = harness();
    const pending = Promise.withResolvers();
    const handle = h.handle;
    h.handle = pending.promise;
    await h.start();
    if (timeout) h.advance(10_000);
    else h.stop();
    h.fix();
    h.error();
    pending.resolve(handle);
    await flush();
    assert.deepEqual(h.events, timeout ? ['unavailable'] : []);
    h.clean();
  }
});
