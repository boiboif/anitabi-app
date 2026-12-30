import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import sharp from 'sharp';
import ts from 'typescript';
import * as geometry from '../../src/lib/comparison-camera-geometry.ts';
import * as style from '../../src/utils/map-point-style.ts';

const mask = JSON.parse(readFileSync(new URL('../../src/lib/map-thumbnail-mask.json', import.meta.url), 'utf8'));
const compile = (name) => ts.transpileModule(
  readFileSync(new URL(`../../src/lib/${name}.ts`, import.meta.url), 'utf8'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } },
).outputText;
const compiled = compile('map-thumbnail-file');
const cache = compile('map-thumbnail-cache');
const folder = 'file:///cache/map-thumbnails';
const key = (value) => Buffer.from(value).toString('base64url');
const fileName = (url) => `v2-290x160-r15-${key(url)}.webp`;
const pathFor = (url) => `${folder}/${fileName(url)}`;
const MiB = 1024 * 1024;
const uri = 'https://images.test/point.jpg?plan=h160';
const photo = await sharp({ create: { width: 290, height: 160, channels: 3, background: '#71a0c3' } })
  .webp({ quality: 90 }).toBuffer();

function harness(files = new Map(), access = new Map()) {
  const timers = [];
  const h = {
    files, access, loads: [], crops: [], refs: new Set(), width: 284, height: 160, yields: 0,
    async maintain() {
      while (timers.length) await timers.shift()();
    },
  };
  const children = (dir) => [...files.keys()].filter((path) => path.startsWith(dir + '/'));
  const legacy = {
    async readDirectoryAsync(dir) {
      assert.equal(dir, folder);
      return children(dir).map((path) => path.slice(dir.length + 1));
    },
    async getInfoAsync(path) {
      if (h.beforeStat) await h.beforeStat(path);
      const isDirectory = path === folder;
      const size = isDirectory ? children(path).reduce((sum, key) => sum + files.get(key), 0) : files.get(path);
      return { isDirectory, exists: size !== undefined, size };
    },
    async deleteAsync(path, { idempotent }) {
      assert.equal(idempotent, true);
      if (h.beforeDelete) await h.beforeDelete(path);
      for (const key of children(path)) files.delete(key);
      files.delete(path);
    },
  };
  function native(properties) {
    const ref = { ...properties, release: () => assert.ok(h.refs.delete(ref)) };
    h.refs.add(ref);
    return ref;
  }
  class Directory {
    constructor(root, name) {
      this.uri = root + '/' + name;
    }
    create() {}
  }
  class File {
    constructor(root, name) {
      this.uri = name ? root.uri + '/' + name : root;
    }
    get size() {
      if (h.failStat) throw new Error('stat failed');
      return files.get(this.uri) ?? 0;
    }
    get exists() {
      return files.has(this.uri);
    }
    delete() {
      files.delete(this.uri);
    }
    async bytes() {
      return h.encoded ?? photo;
    }
    async write(output) {
      assert.equal(this.uri, 'file:///cache/temporary.webp');
      if (h.failWrite) throw new Error('write failed');
      h.rounded = Buffer.from(output);
      files.set(this.uri, output.length);
      h.onWrite?.();
    }
    moveSync(destination, { overwrite }) {
      if (h.failMove || (!overwrite && destination.exists)) throw new Error('move failed');
      files.set(destination.uri, this.size);
      this.delete();
      this.uri = destination.uri;
    }
  }
  const Image = {
    async loadAsync(url, options) {
      h.loads.push(url);
      assert.ok(options.maxWidth > 0 && options.maxHeight > 0);
      return native({ width: h.width / 2, height: h.height / 2, scale: 2 });
    },
  };
  const ImageManipulator = {
    manipulate(source) {
      assert.ok(h.refs.has(source));
      let output;
      return native({
        crop(rect) {
          h.crops.push(rect);
          return this;
        },
        resize(size) {
          output = size;
          return this;
        },
        async renderAsync() {
          if (!output) return native({ width: h.width, height: h.height });
          return native({
            async saveAsync(options) {
              assert.equal(options.format, 'webp');
              assert.equal(options.compress, 0.9);
              assert.deepEqual({ ...output }, { width: 290, height: 160 });
              if (h.failSave) throw new Error('save failed');
              const path = 'file:///cache/temporary.webp';
              files.set(path, photo.length);
              return { uri: path, ...output };
            },
          });
        },
      });
    },
  };
  const modules = {
    '@/lib/comparison-camera-geometry': geometry,
    '@/utils/map-point-style': style,
    expo: { uuid: { v5: key, namespace: { url: 'url' } } },
    'expo-file-system': { Directory, File, Paths: { cache: 'file:///cache' } },
    'expo-file-system/legacy': legacy,
    'react-native-mmkv': {
      createMMKV() {
        if (h.failInit) throw new Error('no MMKV');
        return {
          getNumber: (key) => access.get(key),
          set(key, value) {
            if (h.failAccessWrite) throw new Error('metadata write failed');
            access.set(key, value);
          },
          getAllKeys: () => [...access.keys()],
          remove: (key) => access.delete(key),
          clearAll: () => access.clear(),
        };
      },
    },
    'expo-image': { Image },
    'expo-image-manipulator': { ImageManipulator, SaveFormat: { WEBP: 'webp' } },
    './map-thumbnail-mask.json': { __esModule: true, default: mask },
  };
  function run(code) {
    const exports = {};
    const setTimeout = (cb, delay) => {
      if (delay) return timers.push(cb);
      h.yields++;
      return setImmediate(cb);
    };
    vm.runInNewContext(code, { exports, atob, require: (name) => modules[name], setTimeout });
    return exports;
  }
  modules['./map-thumbnail-cache'] = run(cache);
  return { h, ...run(compiled) };
}

test('center crops oriented pixels before producing a 290 by 160 map-only WebP', async () => {
  for (const [width, height, expected] of [
    [284, 160, { originX: 0, originY: 1, width: 284, height: 157 }],
    [113, 160, { originX: 0, originY: 49, width: 113, height: 62 }],
    [443, 160, { originX: 76, originY: 0, width: 290, height: 160 }],
  ]) {
    const { h, getMapThumbnailFile } = harness();
    Object.assign(h, { width, height });
    const path = await getMapThumbnailFile(uri);
    assert.match(path, /^file:\/\/\/cache\/map-thumbnails\/v2-290x160-r15-[\w-]+\.webp$/);
    assert.deepEqual(h.crops, [expected]);
    assert.deepEqual(h.loads, [uri]);
    assert.deepEqual([...h.files], [[path, h.rounded.length]]);
    assert.equal(h.refs.size, 0);
  }
});

test('the mask rounds all four corners with antialiasing and keeps the encoded photo intact', async () => {
  assert.equal(mask.width, style.POINT_IMAGE_WIDTH);
  assert.equal(mask.height, style.POINT_IMAGE_HEIGHT);
  assert.equal(mask.radius * style.POINT_IMAGE_SCALE, style.POINT_IMAGE_RADIUS);
  const { h, getMapThumbnailFile } = harness();
  await getMapThumbnailFile(uri);
  const { data, info } = await sharp(h.rounded).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height, info.channels], [290, 160, 4]);
  const alpha = (x, y) => data[(y * info.width + x) * 4 + 3];
  for (const x of [0, 289]) {
    for (const y of [0, 159]) assert.equal(alpha(x, y), 0);
  }
  assert.ok(alpha(4, 4) > 0 && alpha(4, 4) < 255);
  assert.equal(alpha(15, 0), 255);
  assert.equal(alpha(145, 80), 255);
  assert.deepEqual(h.rounded.subarray(h.rounded.indexOf('VP8 ')), photo.subarray(photo.indexOf('VP8 ')));
});

test('a native WebP with extended chunks can also receive the shared mask', async () => {
  const { h, getMapThumbnailFile } = harness();
  h.encoded = await sharp(photo).withMetadata().webp().toBuffer();
  assert.equal(h.encoded.toString('ascii', 12, 16), 'VP8X');
  await getMapThumbnailFile(uri);
  assert.equal((await sharp(h.rounded).metadata()).hasAlpha, true);
});

test('cache survives restart, distinguishes full URLs and repairs empty files', async () => {
  const first = harness();
  const path = await first.getMapThumbnailFile(uri);
  const { h, getMapThumbnailFile, clearMapThumbnailFiles } = harness(first.h.files);
  assert.equal(await getMapThumbnailFile(uri), path);
  assert.deepEqual(h.loads, []);
  const updated = await getMapThumbnailFile(uri + '&revision=2');
  assert.notEqual(updated, path);
  h.files.set(path, 0);
  assert.equal(await getMapThumbnailFile(uri), path);
  assert.equal(h.files.get(path), h.rounded.length);
  h.files.set('file:///cache/other.jpg', 12);
  await clearMapThumbnailFiles();
  assert.deepEqual([...h.files], [['file:///cache/other.jpg', 12]]);
});

test('eviction keeps active and recently accessed files across restarts and drops obsolete formats', async () => {
  const files = new Map([['active', 30], ['recent', 30], ['old', 10], ['older', 15], ['new', 20]]
    .map(([url, size]) => [pathFor(url), size * MiB]));
  const access = new Map(['active', 'recent', 'old', 'older', 'new'].map((url, i) => [fileName(url), i + 1]));
  files.set(folder + '/v1-290x160-old.jpg', 1);
  files.set(folder + '/v2-290x160-r10-old.webp', 2);
  const first = harness(files, access);
  assert.equal(first.peekMapThumbnailFile('recent'), pathFor('recent'));
  assert.equal(first.peekMapThumbnailFile('miss'), undefined);
  const next = harness(files, access);
  next.setActiveMapThumbnails(new Set(['active']));
  await next.getMapThumbnailFile('new');
  await next.h.maintain();
  assert.deepEqual([...files.keys()], ['active', 'recent', 'new'].map(pathFor));
  assert.deepEqual([...access.keys()], ['active', 'recent', 'new'].map(fileName));
  assert.deepEqual(next.h.loads, []);
});

test('a write crossing 100 MiB triggers a trim, deferred until protected files leave the viewport', async () => {
  const files = new Map([[pathFor('a'), 25 * MiB], [pathFor('b'), 75 * MiB]]);
  const app = harness(files);
  app.setActiveMapThumbnails(new Set(['b', 'c']));
  await app.getMapThumbnailFile('b');
  await app.h.maintain();
  assert.equal(files.size, 2);
  await app.getMapThumbnailFile('c');
  app.h.beforeStat = (path) => {
    if (path !== pathFor('a')) return;
    app.h.beforeStat = undefined;
    app.setActiveMapThumbnails(new Set(['a', 'b', 'c']));
  };
  await app.h.maintain();
  assert.equal(files.size, 3);
  app.setActiveMapThumbnails(new Set(['b', 'c']));
  await app.h.maintain();
  assert.deepEqual([...files.keys()], ['b', 'c'].map(pathFor));
});

test('an unavailable access log or failed selection probe cannot block a working disk hit', async () => {
  for (const fault of ['failInit', 'failAccessWrite']) {
    const app = harness(new Map([[pathFor('a'), 40 * MiB], [pathFor('b'), 70 * MiB]]));
    app.h[fault] = true;
    app.h.failStat = true;
    assert.equal(app.peekMapThumbnailFile('a'), undefined);
    assert.equal(await app.getMapThumbnailFile('a'), pathFor('a'));
    await app.h.maintain();
    assert.deepEqual([...app.h.files.keys()], [pathFor('a')]);
    assert.deepEqual(app.h.loads, []);
  }
});

test('startup yields while reconciling a large directory and obsolete access metadata', async () => {
  const files = new Map(Array.from({ length: 300 }, (_, i) => [pathFor(i.toString()), 200]));
  const access = new Map(Array.from({ length: 300 }, (_, i) => ['obsolete-' + i, i]));
  const app = harness(files, access);
  await app.getMapThumbnailFile('1');
  await app.h.maintain();
  assert.ok(app.h.yields >= 4);
  assert.deepEqual([...access.keys()], [fileName('1')]);
  assert.equal(files.size, 300);
});

test('a write included in an in-flight directory measurement cannot trigger premature eviction', async () => {
  const app = harness(new Map([[pathFor('a'), 100 * MiB - 1]]));
  app.peekMapThumbnailFile('a');
  app.h.beforeStat = async (path) => {
    if (path !== folder) return;
    app.h.beforeStat = undefined;
    await app.getMapThumbnailFile('b');
    app.h.files.set(pathFor('a'), 100 * MiB - app.h.rounded.length);
  };
  await app.h.maintain();
  assert.equal(app.h.files.size, 2);
});

test('clearAppCache waits for the thumbnail directory, icons and Expo image caches', async () => {
  const clearing = Promise.withResolvers();
  const cleared = [];
  const modules = {
    '@/lib/map-storage': { clearMapCache: () => cleared.push('map') },
    '@/lib/map-thumbnails': { clearMapThumbnails: () => clearing.promise },
    'expo-file-system': {
      Directory: class { constructor(root, name) { this.uri = root + '/' + name; } },
      Paths: { document: 'file:///docs' },
    },
    'expo-file-system/legacy': { deleteAsync: async (uri) => cleared.push(uri) },
    'expo-image': {
      Image: {
        clearMemoryCache: async () => cleared.push('memory'),
        clearDiskCache: async () => cleared.push('disk'),
      },
    },
  };
  const exports = {};
  vm.runInNewContext(compile('app-cache'), { exports, require: (id) => modules[id] });
  const result = exports.clearAppCache();
  clearing.reject(new Error('delete failed'));
  await assert.rejects(result, /delete failed/);
  assert.deepEqual(cleared, ['map', 'file:///docs/bangumi-icons', 'memory', 'disk']);
});

test('new reads wait for async clearing and stale maintenance cannot delete the new generation', async () => {
  const files = new Map([[pathFor('a'), 105 * MiB]]);
  const app = harness(files);
  app.peekMapThumbnailFile('a');
  const paused = Promise.withResolvers();
  const resume = Promise.withResolvers();
  app.h.beforeStat = (path) => {
    if (path === pathFor('a')) {
      paused.resolve();
      return resume.promise;
    }
  };
  const stale = app.h.maintain();
  await paused.promise;
  app.h.beforeStat = undefined;
  const deletion = Promise.withResolvers();
  app.h.beforeDelete = () => deletion.promise;
  const clearing = app.clearMapThumbnailFiles();
  assert.equal(app.peekMapThumbnailFile('a'), undefined);
  const fresh = app.getMapThumbnailFile('a');
  deletion.resolve();
  await clearing;
  assert.equal(await fresh, pathFor('a'));
  resume.resolve();
  await stale;
  assert.equal(files.get(pathFor('a')), app.h.rounded.length);
  assert.deepEqual(app.h.loads, ['a']);
});

test('clear during mask writing invalidates the result and removes the temporary WebP', async () => {
  const { h, getMapThumbnailFile, clearMapThumbnailFiles } = harness();
  h.onWrite = clearMapThumbnailFiles;
  await assert.rejects(getMapThumbnailFile(uri), /cleared/);
  assert.equal(h.files.size, 0);
  assert.equal(h.refs.size, 0);
});

test('failed saves and moves release native handles and leave retryable cache misses', async () => {
  const { h, getMapThumbnailFile } = harness();
  h.encoded = photo.subarray(0, photo.length - 5);
  await assert.rejects(getMapThumbnailFile(uri), /Missing WebP/);
  assert.equal(h.files.size, 0);
  h.encoded = undefined;
  for (const flag of ['failSave', 'failWrite', 'failMove']) {
    h[flag] = true;
    await assert.rejects(getMapThumbnailFile(uri), /failed/);
    assert.equal(h.files.size, 0);
    assert.equal(h.refs.size, 0);
    h[flag] = false;
  }
  assert.ok(h.files.has(await getMapThumbnailFile(uri)));
});
