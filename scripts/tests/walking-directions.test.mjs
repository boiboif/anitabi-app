import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

import * as navigation from '../../src/lib/pilgrimage-navigation.ts';
import * as distances from '../../src/utils/plan-point-distances.ts';

const source = readFileSync(new URL('../../src/services/walking-directions.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;

function harness() {
  const calls = [];
  const timers = new Set();
  const controller = new AbortController();
  const options = {
    origin: [35.685, 139.7305],
    destination: [35.6845, 139.728],
    language: 'zh-CN',
    signal: controller.signal,
  };
  const extra = { mapboxAccessToken: 'test+token' };
  const dependencies = {
    '@/lib/pilgrimage-navigation': navigation,
    '@/utils/plan-point-distances': distances,
    'expo-constants': { __esModule: true, default: { expoConfig: { extra } } },
    'expo/fetch': {
      fetch: (url, init) => {
        calls.push({ url: new URL(url), ...init });
        return h.fetch();
      },
    },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports,
    require: (name) => dependencies[name],
    AbortController,
    SyntaxError,
    setTimeout: (fn, ms) => {
      assert.ok(ms > 0 && ms < 60_000);
      timers.add(fn);
      return fn;
    },
    clearTimeout: (fn) => timers.delete(fn),
  });
  const h = {
    options,
    extra,
    calls,
    controller,
    timers,
    fetch: async () => Response.json(routeData()),
    request: () => exports.getWalkingRoute(options),
    assertClean() {
      assert.equal(timers.size, 0);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    },
  };
  return h;
}

function routeData() {
  const points = [
    [139.7305, 35.685],
    [139.728, 35.685],
    [139.728, 35.6846],
  ];
  const geometry = (...coordinates) => ({ type: 'LineString', coordinates });
  const steps = [
    {
      mode: 'walking',
      geometry: geometry(points[0], points[1]),
      distance: 210,
      duration: 140,
      maneuver: { type: 'depart', instruction: '向西步行' },
    },
    {
      mode: 'walking',
      geometry: geometry(points[1], points[2]),
      distance: 40,
      duration: 29,
      maneuver: { type: 'turn', modifier: 'left', instruction: '左转' },
    },
    {
      mode: 'walking',
      geometry: geometry(points[2], points[2]),
      distance: 0,
      duration: 0,
      maneuver: { type: 'arrive', instruction: '到达附近' },
    },
  ];
  return { code: 'Ok', routes: [{ geometry: geometry(...points), distance: 250, duration: 169, legs: [{ steps }] }] };
}

test('posts one full walking route with localized turns, keeping coordinates out of the URL', async () => {
  for (const [language, expected] of [
    ['zh-CN', 'zh-CN'],
    ['en-US', 'en'],
    ['ja', 'ja'],
  ]) {
    const h = harness();
    h.options.language = language;
    const route = await h.request();
    assert.equal(h.calls.length, 1);
    const { url, method, body, headers } = h.calls[0];
    assert.equal(url.origin + url.pathname, 'https://api.mapbox.com/directions/v5/mapbox/walking');
    assert.deepEqual([...url.searchParams], [['access_token', h.extra.mapboxAccessToken]]);
    assert.equal(method, 'POST');
    assert.equal(headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(body)), {
      coordinates: '139.7305,35.685;139.728,35.6845',
      exclude: 'ferry',
      steps: 'true',
      overview: 'full',
      geometries: 'geojson',
      language: expected,
    });
    const raw = routeData().routes[0];
    assert.deepEqual(route.coordinates, raw.geometry.coordinates);
    assert.equal(route.distance, raw.distance);
    assert.equal(route.duration, raw.duration);
    assert.equal(route.steps.length, 3);
    assert.deepEqual(
      { ...route.steps[1] },
      {
        coordinates: raw.legs[0].steps[1].geometry.coordinates,
        mode: 'walking',
        type: 'turn',
        modifier: 'left',
        instruction: '左转',
        distance: 40,
        duration: 29,
      },
    );
    assert.equal(route.steps[2].distance, 0);
    assert.deepEqual(h.options.destination, [35.6845, 139.728]);
    h.assertClean();
  }
});

test('Chinese walking steps keep street names and fork directions without driving or mixed-language prompts', async () => {
  for (const [type, modifier, instruction, expected] of [
    ['depart', undefined, '继续在音羽池袋線/435上行驶。', '沿音羽池袋線/435继续步行。'],
    ['new name', 'straight', '继续在グリーン大通り上行驶。', '沿グリーン大通り继续步行。'],
    ['fork', 'slight right', 'Keep 右 at Higashi-Ikebukuro.', '在 Higashi-Ikebukuro 的岔路口靠右走。'],
    ['fork', 'slight left', '岔路口保持左侧行驶。', '在岔路口靠左走。'],
    ['fork', 'slight left', 'Keep 左 at St. Mary’s', '在 St. Mary’s 的岔路口靠左走。'],
    ['fork', 'slight right', 'Keep right at the fork.', 'Keep right at the fork.'],
    ['turn', 'right', '右折して横断歩道に入る', '右折して横断歩道に入る'],
  ]) {
    const h = harness();
    const data = routeData();
    data.routes[0].legs[0].steps[1].maneuver = { type, modifier, instruction };
    h.fetch = async () => Response.json(data);
    const { steps } = await h.request();
    assert.equal(steps[1].instruction, expected);
    assert.equal(steps[1].type, type);
    assert.equal(steps[1].modifier, modifier);
  }
});

test('rejects invalid positions, missing tokens and cancelled calls locally', async () => {
  for (const key of ['origin', 'destination']) {
    for (const invalid of [undefined, [0, 0], [91, 0], [0, 181], [NaN, 120]]) {
      const h = harness();
      h.options[key] = invalid;
      await assert.rejects(h.request(), { code: 'invalidCoordinates' });
      assert.equal(h.calls.length, 0);
    }
  }
  const h = harness();
  delete h.extra.mapboxAccessToken;
  await assert.rejects(h.request(), { code: 'configuration' });
  h.controller.abort();
  await assert.rejects(h.request(), { code: 'cancelled' });
  assert.equal(h.calls.length, 0);
  h.assertClean();
});

test('blocks distant walks before contacting Mapbox, including Shanghai to Fukuoka below the old 1,000 km limit', async () => {
  for (const [origin, destination] of [
    [
      [31.23, 121.47],
      [33.59, 130.4],
    ],
    [
      [35.685, 139.7305],
      [35.77495, 139.7305],
    ],
  ]) {
    const h = harness();
    Object.assign(h.options, { origin, destination });
    const meters = distances.distanceMeters(...origin, ...destination);
    assert.ok(meters > 10_000 && meters < 1_000_000);
    await assert.rejects(h.request(), { code: 'tooFar' });
    assert.equal(h.calls.length, 0);
    h.assertClean();
  }
});

test('allows a 10 km walk but rejects a longer detour after a single request', async () => {
  for (const distance of [10_000, 10_001]) {
    const h = harness();
    h.options.destination = [35.77492, 139.7305];
    const meters = distances.distanceMeters(...h.options.origin, ...h.options.destination);
    assert.ok(meters > 9998 && meters < 10_000);
    const data = routeData();
    data.routes[0].distance = distance;
    h.fetch = async () => Response.json(data);
    if (distance === 10_000) assert.equal((await h.request()).distance, distance);
    else await assert.rejects(h.request(), { code: 'tooFar' });
    assert.equal(h.calls.length, 1);
    h.assertClean();
  }
});

test('does not present routes with a ferry or an unwalkable section as walking directions', async () => {
  for (const mode of ['ferry', 'unaccessible', 'driving']) {
    const h = harness();
    const data = routeData();
    data.routes[0].legs[0].steps[1].mode = mode;
    h.fetch = async () => Response.json(data);
    await assert.rejects(h.request(), { code: 'noRoute' });
    assert.equal(h.calls.length, 1);
    h.assertClean();
  }
});

test('distinguishes empty routes from auth, throttling and service errors without retrying or leaking provider details', async () => {
  for (const [status, payload, code] of [
    [200, { code: 'NoRoute' }, 'noRoute'],
    [200, { code: 'NoSegment' }, 'noRoute'],
    [200, { code: 'Ok', routes: [] }, 'noRoute'],
    [200, { code: 'InvalidInput' }, 'service'],
    [401, {}, 'configuration'],
    [403, {}, 'configuration'],
    [429, {}, 'rateLimited'],
    [503, {}, 'service'],
  ]) {
    const h = harness();
    h.fetch = async () => Response.json({ ...payload, message: 'private details' }, { status });
    await assert.rejects(h.request(), { name: 'WalkingRouteError', code, message: code });
    assert.equal(h.calls.length, 1);
    h.assertClean();
  }
  const h = harness();
  h.fetch = async () => {
    throw new Error('private request URL');
  };
  await assert.rejects(h.request(), { code: 'network', message: 'network' });
  assert.equal(h.calls.length, 1);
  h.assertClean();
});

test('a malformed response cannot reach the map or supply broken route steps', async () => {
  for (const mutate of [
    (route) => {
      route.duration = -1;
    },
    (route) => {
      route.geometry.coordinates[0] = [35, 139];
    },
    (route) => {
      route.legs[0].steps = [];
    },
    (route) => {
      delete route.legs[0].steps[1].mode;
    },
    (route) => {
      route.legs[0].steps[0].geometry.coordinates = [];
    },
    (route) => {
      route.legs[0].steps[1].maneuver.instruction = '';
    },
  ]) {
    const h = harness();
    const data = routeData();
    mutate(data.routes[0]);
    h.fetch = async () => Response.json(data);
    await assert.rejects(h.request(), { code: 'service' });
    h.assertClean();
  }
  const h = harness();
  h.fetch = async () => new Response('<html>');
  await assert.rejects(h.request(), { code: 'service' });
});

test('cancellation and timeout interrupt native requests even if the response arrives late', async () => {
  for (const code of ['cancelled', 'timeout']) {
    const h = harness();
    const pending = Promise.withResolvers();
    h.fetch = () => pending.promise;
    const result = h.request();
    if (code === 'cancelled') h.controller.abort();
    else Array.from(h.timers)[0]();
    await assert.rejects(result, { code });
    assert.equal(h.calls[0].signal.aborted, true);
    assert.equal(h.calls.length, 1);
    h.assertClean();
    pending.resolve(Response.json(routeData()));
  }
});
