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

function harness(os = 'ios') {
  const timers = new Map();
  const events = [];
  const framework = [];
  const watch = { remove: () => h.removed++ };
  const h = {
    now: 100_000,
    events,
    framework,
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
      for (const watch of framework) assert.equal(watch.removed, 1);
      if (os !== 'android') assert.equal(framework.length, 0);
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
    require: (name) =>
      ({
        'expo-location': expo,
        'react-native': { Platform: { OS: os } },
        '@/lib/pilgrimage-navigation': navigation,
        '@/services/android-framework-location': {
          startAndroidFrameworkLocation(receive, error) {
            const source = {
              removed: 0,
              error,
              fix(coords = {}, timestamp = h.now) {
                receive({ timestamp, coords: { latitude: 35, longitude: 139, accuracy: 30, ...coords } });
              },
            };
            framework.push(source);
            h.onFrameworkStart?.(source);
            return () => source.removed++;
          },
        },
      })[name],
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

test('Android falls back only after a gap, retires the backup on recovery and can fail over again', async () => {
  const h = harness('android');
  await h.start();
  for (let i = 0; i < 5; i++) {
    h.advance(1000);
    h.fix();
  }
  h.advance(2999);
  assert.equal(h.framework.length, 0);
  h.advance(1);
  const [backup] = h.framework;
  backup.fix({}, h.now - 3000);
  backup.fix({}, h.now + 1);
  assert.equal(h.events.length, 5);
  backup.fix({ heading: 40, speed: 1 });
  assert.equal(h.events.at(-1).heading, 40);
  h.advance(1000);
  h.fix({ accuracy: 100 });
  assert.equal(h.events.length, 6);
  backup.fix();
  assert.equal(h.events.at(-1).accuracy, 30);
  h.advance(1000);
  h.fix();
  assert.equal(backup.removed, 1);
  h.advance(3000);
  assert.equal(h.framework.length, 2);
  backup.fix();
  backup.error();
  assert.equal(h.events.length, 8);
  h.framework[1].fix();
  assert.equal(h.events.at(-1).accuracy, 30);
  h.clean();
});

test('Android handles a hung primary subscription without relaxing precision or restarting on background', async () => {
  const h = harness('android');
  const pending = Promise.withResolvers();
  const handle = h.handle;
  h.handle = pending.promise;
  await h.start();
  h.advance(3000);
  const [backup] = h.framework;
  backup.fix({}, 99_999);
  backup.fix({ accuracy: 31 });
  backup.fix();
  backup.fix({ accuracy: 4 });
  h.advance(8000);
  assert.deepEqual(
    h.events.map((event) => event.accuracy ?? event),
    ['weak', 30],
  );
  h.stop();
  backup.fix();
  h.fix();
  pending.resolve(handle);
  await flush();
  assert.equal(h.events.length, 2);
  h.clean();
});

test('a live Android backup can recover after the pending Google setup timeout', async () => {
  const h = harness('android');
  h.handle = new Promise(() => {});
  await h.start();
  h.advance(3000);
  const [backup] = h.framework;
  h.advance(7000);
  await flush();
  assert.deepEqual(h.events, ['weak']);
  backup.fix();
  assert.equal(h.events.at(-1).accuracy, 30);
  h.clean(0);
});

test('Android primary failure checks access before switching, and ignores late primary callbacks', async () => {
  const h = harness('android');
  const pending = Promise.withResolvers();
  h.handle = pending.promise;
  await h.start();
  pending.reject(new Error('provider failed'));
  await flush();
  const [backup] = h.framework;
  backup.fix();
  h.advance(1000);
  h.fix();
  h.error();
  h.advance(9000);
  await flush();
  assert.deepEqual(
    h.events.map((event) => event.accuracy ?? event),
    [30, 'weak'],
  );
  backup.fix();
  h.enabled = false;
  h.advance(10_000);
  await flush();
  assert.equal(h.events.at(-1), 'services');
  h.clean(0);

  const revoked = harness('android');
  await revoked.start();
  revoked.permission = { status: 'denied' };
  revoked.error();
  await flush();
  assert.equal(revoked.framework.length, 0);
  assert.deepEqual(revoked.events, ['permission']);
  revoked.clean();
});

test('Android framework failures cannot cancel a working primary or leak a late subscription', async () => {
  const h = harness('android');
  h.onFrameworkStart = (watch) => watch.error();
  await h.start();
  h.advance(3000);
  assert.equal(h.framework.length, 1);
  h.fix();
  assert.equal(h.events.at(-1).accuracy, 6);
  h.clean();

  const both = harness('android');
  both.onFrameworkStart = (watch) => watch.error();
  await both.start();
  both.error();
  await flush();
  assert.equal(both.framework.length, 1);
  assert.deepEqual(both.events, ['unavailable']);
  both.clean();
});

test('a silent Google watch retries a failed Android backup on the stale interval after checking access', async () => {
  const h = harness('android');
  h.onFrameworkStart = (watch) => {
    if (h.framework.length === 1) watch.error();
    else watch.fix();
  };
  await h.start();
  h.advance(3000);
  assert.equal(h.framework[0].removed, 1);
  h.advance(6999);
  assert.equal(h.framework.length, 1);
  h.advance(1);
  await flush();
  assert.equal(h.framework.length, 2);
  assert.deepEqual(
    h.events.map((event) => event.accuracy ?? event),
    ['weak', 30],
  );
  h.advance(10_000);
  await flush();
  assert.equal(h.framework.length, 2);
  h.framework[1].error();
  h.enabled = false;
  h.advance(10_000);
  await flush();
  assert.equal(h.events.at(-1), 'services');
  assert.equal(h.framework.length, 2);
  h.clean();
});

test('Android accepts a precise upgrade of a rejected Google sample exactly once', async () => {
  const h = harness('android');
  await h.start();
  h.advance(2500);
  const sampleTime = h.now;
  h.fix({ accuracy: 150 });
  h.advance(500);
  const [backup] = h.framework;
  backup.fix({ accuracy: 5 }, sampleTime - 1);
  backup.fix({ accuracy: 15 }, sampleTime);
  backup.fix({ accuracy: 3 }, sampleTime);
  h.fix({}, sampleTime);
  assert.deepEqual(
    h.events.map((event) => event.accuracy ?? event),
    ['weak', 15],
  );
  h.advance(9500);
  await flush();
  backup.fix({ accuracy: 3 }, sampleTime);
  assert.equal(h.events.at(-1), 'weak');
  h.clean();
});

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
  assert.deepEqual(
    h.events.map((fix) => fix.stationary),
    [true, false, false],
  );
  assert.deepEqual(h.events[1], {
    coordinate: [139, 35],
    timestamp: 101000,
    accuracy: 6,
    heading: 0,
    stationary: false,
  });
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
