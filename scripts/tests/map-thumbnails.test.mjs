import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { setImmediate as settle } from 'node:timers/promises';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/lib/map-thumbnails.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function harness() {
  const calls = [];
  const disk = new Map();
  const peeks = [];
  const timers = new Map();
  const updates = [];
  const exports = {};
  let active = new Set();
  let now = 1_000_000;
  let clears = 0;
  vm.runInNewContext(compiled, {
    exports,
    Map,
    Date: { now: () => now },
    require(name) {
      assert.equal(name, './map-thumbnail-file');
      return {
        async getMapThumbnailFile(url) {
          const request = Promise.withResolvers();
          calls.push({ url, ...request });
          return disk.get(url) ?? request.promise;
        },
        peekMapThumbnailFile(url) {
          peeks.push(url);
          return disk.get(url);
        },
        setActiveMapThumbnails(urls) {
          active = new Set(urls);
        },
        async clearMapThumbnailFiles() {
          clears++;
          disk.clear();
        },
      };
    },
    queueMicrotask,
    setTimeout: (callback, delay = 0) => {
      const timer = { callback };
      timers.set(timer, now + delay);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer),
  });
  // One turn only. A zero-delay pump scheduled by this turn runs on the next one.
  function advance(ms) {
    now += ms;
    for (const [timer, deadline] of [...timers]) {
      if (deadline <= now && timers.delete(timer)) timer.callback();
    }
  }
  exports.subscribeMapThumbnails(() => updates.push([...exports.getMapThumbnailSnapshot()]));
  return {
    calls,
    disk,
    peeks,
    updates,
    active: () => active,
    urls: () => calls.map(({ url }) => url),
    request: (urls, selected, paused) => exports.requestMapThumbnails(new Set(urls), selected, paused),
    clear: () => exports.clearMapThumbnails(),
    clears: () => clears,
    snapshot: () => exports.getMapThumbnailSnapshot(),
    advance,
    flush: () => advance(64),
  };
}

test('viewports share requests, reserve the first slot for the selection and run at most three jobs', async () => {
  const h = harness();
  h.request(['a', 'b', 'c', 'd']);
  h.request(['a', 'c'], 'd');
  await settle();
  assert.deepEqual(h.urls(), ['d', 'a', 'b']);
  h.calls[0].resolve('d.jpg');
  await settle();
  assert.deepEqual(h.urls(), ['d', 'a', 'b', 'c']);
  assert.deepEqual(h.updates, [[['d', 'd.jpg']]]);
  for (const call of h.calls.slice(1)) call.resolve(call.url);
  await settle();
  assert.equal(h.updates.length, 1);
  h.advance(63);
  assert.equal(h.updates.length, 1);
  h.advance(1);
  assert.equal(h.updates.length, 2);
  assert.equal(h.snapshot().size, 4);
});

test('a cached selection bypasses three occupied slots and survives obsolete completions', async () => {
  const h = harness();
  const leave = h.request(['a', 'b', 'c']);
  await settle();
  assert.deepEqual(h.urls(), ['a', 'b', 'c']);
  assert.deepEqual(h.peeks, []);
  leave();
  h.disk.set('selected', 'file:///selected.webp');
  h.request([], 'selected');
  await settle();
  assert.equal(h.snapshot().get('selected'), 'file:///selected.webp');
  assert.deepEqual(h.peeks, ['selected']);
  assert.deepEqual(h.active(), new Set(['selected']));
  for (const call of h.calls) call.resolve('old-' + call.url);
  await settle();
  h.flush();
  assert.deepEqual(h.urls(), ['a', 'b', 'c']);
  assert.deepEqual([...h.snapshot()], [['selected', 'file:///selected.webp']]);
});

test('fifty warm ordinary files yield between groups of at most eight cache reads', async () => {
  const h = harness();
  const urls = Array.from({ length: 50 }, (_, i) => String(i));
  for (const url of urls) h.disk.set(url, 'file:///' + url + '.webp');
  h.request(urls);
  await settle();
  let previous = 0;
  while (previous < urls.length) {
    const count = h.calls.length - previous;
    assert.ok(count > 0 && count <= 8, `started ${count} files in one turn`);
    previous = h.calls.length;
    h.advance(0);
    await settle();
  }
  assert.deepEqual(h.urls(), urls);
  assert.deepEqual(h.peeks, []);
  h.flush();
  assert.equal(h.snapshot().size, urls.length);
});

test('viewport changes discard queued, in-flight and unpublished work that is no longer wanted', async () => {
  const h = harness();
  const leave = h.request(['a', 'b', 'c', 'd', 'e']);
  await settle();
  h.calls[0].resolve('a');
  await settle();
  leave();
  h.request(['b']);
  await settle();
  for (const call of h.calls.slice(1)) call.resolve(call.url);
  await settle();
  h.flush();
  assert.deepEqual(h.urls(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(h.updates, [[['b', 'b']]]);
});

test('selecting a waiting thumbnail publishes it immediately and same-commit remounts keep the file', async () => {
  const h = harness();
  const leave = h.request(['a']);
  await settle();
  h.calls[0].resolve('a');
  await settle();
  leave();
  const leaveSelection = h.request([], 'a');
  await settle();
  assert.equal(h.snapshot().get('a'), 'a');
  const snapshot = h.snapshot();
  leaveSelection();
  h.request(['a']);
  await settle();
  assert.equal(h.snapshot(), snapshot);
  assert.deepEqual(h.urls(), ['a']);
});

test('preview or blur retains ready files and starts no new work until focus returns', async () => {
  const h = harness();
  const leave = h.request(['ready'], 'selected');
  await settle();
  for (const call of h.calls) call.resolve(call.url + '.webp');
  await settle();
  h.flush();
  const snapshot = h.snapshot();
  assert.equal(snapshot.size, 2);
  const selectedPeeks = h.peeks.length;

  leave();
  const unpause = h.request(['ready', 'next'], 'selected', true);
  await settle();
  h.flush();
  assert.equal(h.snapshot(), snapshot);
  assert.deepEqual(h.urls(), ['selected', 'ready']);
  unpause();
  h.request(['ready', 'next'], 'selected');
  await settle();
  assert.equal(h.snapshot(), snapshot);
  assert.deepEqual(h.urls(), ['selected', 'ready', 'next']);
  assert.equal(h.peeks.length, selectedPeeks, 'a retained selection needs no new disk lookup');
});

test('pausing a busy viewport stops queued work even when a slot becomes free', async () => {
  const h = harness();
  const urls = ['a', 'b', 'c', 'queued'];
  const leave = h.request(urls);
  await settle();
  leave();
  const unpause = h.request(urls, undefined, true);
  await settle();
  for (const call of h.calls) call.resolve(call.url + '.webp');
  await settle();
  h.flush();
  assert.deepEqual(h.urls(), ['a', 'b', 'c']);
  unpause();
  h.request(['queued']);
  await settle();
  assert.ok(h.urls().includes('queued'));
});

test('clearing during a preview removes retained results and prevents old jobs from restoring them', async () => {
  const h = harness();
  h.disk.set('selected', 'file:///selected.webp');
  const leave = h.request(['pending'], 'selected');
  await settle();
  assert.equal(h.snapshot().size, 1);
  leave();
  h.request(['pending'], 'selected', true);
  await settle();
  await h.clear();
  h.calls[0].resolve('old-pending.webp');
  await settle();
  h.flush();
  assert.equal(h.snapshot().size, 0);
  assert.deepEqual(h.urls(), ['pending']);
});

test('repeated demand during a 30 second failure cooldown does not trigger another attempt', async () => {
  const h = harness();
  let leave = h.request([], 'a');
  await settle();
  h.calls[0].reject(new Error('offline'));
  await settle();
  assert.deepEqual(h.urls(), ['a']);
  assert.equal(h.snapshot().size, 0);
  for (const ms of [0, 1_000, 28_999]) {
    h.advance(ms);
    leave();
    leave = h.request([], 'a');
    await settle();
    assert.deepEqual(h.urls(), ['a']);
  }
  leave();
  await settle();
  h.advance(1);
  h.request([], 'a');
  await settle();
  assert.deepEqual(h.urls(), ['a', 'a']);
  h.calls[1].resolve('retry');
  await settle();
  assert.equal(h.snapshot().get('a'), 'retry');
});

test('clearing rejects stale completions but reloads a requested URL once its old job settles', async () => {
  const h = harness();
  const leave = h.request(['a', 'b', 'c']);
  await settle();
  h.calls[0].resolve('old-a');
  await settle();
  leave();
  await h.clear();
  h.request([], 'b');
  await settle();
  assert.equal(h.clears(), 1);
  h.calls[1].resolve('old-b');
  h.calls[2].resolve('old-c');
  await settle();
  assert.deepEqual(h.urls(), ['a', 'b', 'c', 'b']);
  assert.deepEqual(h.updates, [[]]);
  h.calls[3].resolve('fresh');
  await settle();
  assert.deepEqual([...h.snapshot()], [['b', 'fresh']]);
});

test('clearing before the scheduled reconciliation prevents old work from starting', async () => {
  const h = harness();
  h.request(['a'], 'b');
  await h.clear();
  await settle();
  assert.deepEqual(h.urls(), []);
  assert.equal(h.snapshot().size, 0);
});
