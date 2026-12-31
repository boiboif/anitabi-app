import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import vm from 'node:vm';
import ts from 'typescript';
import * as navigation from '../../src/lib/pilgrimage-navigation.ts';

const source = readFileSync(new URL('../../src/services/android-framework-location.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

const now = 1_800_000_000_000;
const position = (timestamp = now, horizontalAccuracy = 8) => ({
  timestamp,
  coordinates: { latitude: 35, longitude: 139 },
  horizontalAccuracy,
  altitude: 140,
  verticalAccuracy: 10,
  heading: 0,
  speed: 1.3,
  mocked: false,
});

function harness({ platform = 'android', missing = false, fail = [], cache = () => null } = {}) {
  const calls = [];
  const fixes = [];
  const watches = {};
  const timers = new Map();
  const next = {
    LocationProvider: { Android: () => 'android' },
    LocationProfile: { OTHER_NAVIGATION: 'high', LOW_POWER: 'network' },
    Location: {
      setLocationProvider: (provider) => calls.push(provider),
      getPosition: ({ timeout }) => {
        calls.push(['cache', timeout]);
        return cache();
      },
    },
    PositionWatchHandle: class {
      constructor(profile) {
        if (fail.includes(profile)) throw new Error('Provider unavailable');
        this.profile = profile;
        watches[profile] = this;
      }
      withInterval(seconds) {
        this.seconds = seconds;
        return this;
      }
      restart() {
        this.starts = (this.starts ?? 0) + 1;
        this.interval = this.seconds;
        return true;
      }
      addListener(receive, error) {
        calls.push([this.profile, this.interval]);
        Object.assign(this, { receive, error });
      }
      dispose() {
        calls.push(['dispose', this.profile]);
      }
    },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    Date: { now: () => now },
    setTimeout(fn, ms) {
      timers.set(fn, ms);
      return fn;
    },
    clearTimeout(fn) {
      timers.delete(fn);
    },
    queueMicrotask,
    require(name) {
      if (name === 'react-native') return { Platform: { OS: platform } };
      if (name === '@/lib/pilgrimage-navigation') return navigation;
      assert.equal(name, 'expo-location/next');
      calls.push('load');
      if (missing) throw new Error('Missing native module');
      return next;
    },
  });
  const stop = exports.startAndroidFrameworkLocation(
    (fix) => fixes.push(structuredClone(fix)),
    () => calls.push('error'),
  );
  return { calls, fixes, watches, timers, stop };
}

test('a silent fused provider does not prevent direct framework network fixes with millisecond timestamps', async () => {
  const h = harness();
  await flush();
  assert.deepEqual(h.calls, ['load', 'android', ['high', undefined], ['network', 1], ['cache', 0]]);
  h.watches.network.receive(position());
  assert.deepEqual(h.fixes, [
    {
      timestamp: now,
      mocked: false,
      coords: {
        latitude: 35,
        longitude: 139,
        accuracy: 8,
        altitude: 140,
        altitudeAccuracy: 10,
        speed: 1.3,
        heading: 0,
      },
    },
  ]);
  h.stop();
  h.stop();
  h.watches.network.receive(position(now, 1));
  h.watches.high.error();
  await flush();
  assert.deepEqual(h.calls.slice(5), [
    ['dispose', 'high'],
    ['dispose', 'network'],
  ]);
  assert.equal(h.fixes.length, 1);
});

test('a silent network watch is renewed without interrupting GPS or replaying an old fix', async () => {
  const h = harness();
  await flush();
  const { high, network } = h.watches;
  const [initial] = h.timers.keys();
  high.receive(position(now - 8000));
  assert.equal(h.timers.has(initial), false);
  const [[refresh, delay]] = h.timers;
  assert.equal(delay, 6000);
  refresh();
  assert.equal(network.starts, 2);
  assert.equal(high.starts, undefined);
  network.receive(position(now - 8000));
  assert.equal(h.fixes.length, 1);
  network.receive(position(now));
  assert.equal(h.fixes.length, 2);
  assert.equal(h.timers.size, 1);
  h.stop();
  assert.equal(h.timers.size, 0);
  refresh();
  assert.equal(network.starts, 2);
});

test('a rejected network renewal is retired and cannot retry forever after loss of the high provider', async () => {
  for (const rejected of [
    () => false,
    () => {
      throw new Error('Denied');
    },
  ]) {
    const h = harness({ fail: ['high'] });
    await flush();
    h.watches.network.restart = rejected;
    const [refresh] = h.timers.keys();
    refresh();
    assert.equal(h.timers.size, 0);
    assert.deepEqual(h.calls.slice(-2), [['dispose', 'network'], 'error']);
    h.stop();
  }
});

test('a poor high-accuracy provider neither displaces a recent network fix nor delays its renewal', async () => {
  const h = harness();
  await flush();
  h.watches.network.receive(position(now - 8000, 30));
  const [renew] = h.timers.keys();
  h.watches.high.receive(position(now - 6000, 100));
  h.watches.high.receive(position(now - 4000, 80));
  assert.deepEqual(
    h.fixes.map((fix) => fix.coords.accuracy),
    [30],
  );
  h.watches.high.receive(position(now - 2000, 90));
  assert.equal(h.timers.has(renew), true);
  h.watches.high.receive(position(now, 8));
  assert.equal(h.timers.has(renew), false);
  h.stop();
});

test('precise fixes supersede coarse ones, reject replay, and yield to network after a quiet period', async () => {
  const h = harness({ cache: () => position(now - 8000, 3) });
  await flush();
  const { high, network } = h.watches;
  high.receive(position(now + 100, 1));
  high.receive({ ...position(now), coordinates: { latitude: 0, longitude: 0 } });
  network.receive(position(now - 7000, 65));
  high.receive(position(now - 7000, 5));
  high.receive(position(now - 7000, 5));
  network.receive(position(now - 7500, 4));
  network.receive(position(now - 4000, 30));
  network.receive(position(now - 2000, 30));
  assert.deepEqual(
    h.fixes.map((fix) => fix.coords.accuracy),
    [3, 65, 5, 30],
  );
  h.stop();
});

test('cancellation covers native module load and the late framework cache', async () => {
  const early = harness();
  early.stop();
  await flush();
  assert.deepEqual(early.calls, ['load']);
  const { promise, resolve } = Promise.withResolvers();
  const late = harness({ cache: () => promise });
  await flush();
  late.stop();
  resolve(position());
  await flush();
  assert.deepEqual(late.fixes, []);
});

test('watch failure is isolated until both framework sources are unavailable', async () => {
  const h = harness({ fail: ['high'], cache: () => Promise.reject(new Error('No cache')) });
  await flush();
  h.watches.network.receive(position());
  assert.equal(h.fixes.length, 1);
  h.watches.network.error();
  await flush();
  assert.deepEqual(h.calls.slice(-2), [['dispose', 'network'], 'error']);
  h.stop();
  assert.equal(h.calls.filter((call) => call === 'error').length, 1);
});

test('a missing Android module or revoked permission reports failure once, while iOS never loads it', async () => {
  const missing = harness({ missing: true });
  const denied = harness({ fail: ['high', 'network'] });
  const ios = harness({ platform: 'ios' });
  await flush();
  assert.deepEqual(missing.calls, ['load', 'error']);
  assert.deepEqual(denied.calls, ['load', 'android', 'error']);
  assert.deepEqual(ios.calls, []);
  for (const h of [missing, denied, ios]) h.stop();
});
