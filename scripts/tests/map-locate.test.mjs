import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/hooks/use-map-locate.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const granted = { status: 'granted' };
const denied = { status: 'denied' };
const translate = (_key, options) => options.defaultValue;

// Exercise the shared hook's state and native calls; rendering remains a device check.
function createHarness({ trackCamera = false, requestOnFocus, platform = 'android' } = {}) {
  const slots = [];
  const effects = [];
  const appListeners = new Set();
  const locationListeners = new Set();
  const removedLocationListeners = [];
  const cameraMoves = [];
  const cameraEvents = [];
  const onCameraAnimationStart = trackCamera ? (duration) => cameraEvents.push(['start', duration]) : undefined;
  const alerts = [];
  const displacements = [];
  const systemReads = [];
  const systemWatches = [];
  const frameworkWatches = [];
  const puckStates = [];
  const config = { permission: granted, requestedPermission: granted, cachedLocation: null };
  let cursor = 0;
  let dirty = true;
  let result;
  let requests = 0;
  let timerId = 0;
  const timeouts = new Map();
  const intervals = new Map();
  const sameDeps = (a, b) => a?.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const react = {
    useRef(current) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { current };
      return slots[index];
    },
    useState(initial) {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: initial };
      return [
        slots[index].value,
        (update) => {
          const next = typeof update === 'function' ? update(slots[index].value) : update;
          if (!Object.is(next, slots[index].value)) {
            slots[index].value = next;
            dirty = true;
          }
        },
      ];
    },
    useCallback(callback, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: callback, deps };
      return slots[index].value;
    },
    useEffect(run, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps))
        effects.push(() => {
          slots[index]?.cleanup?.();
          slots[index] = { deps, cleanup: run() };
        });
    },
  };
  const AppState = {
    currentState: 'active',
    addEventListener: (_event, listener) => {
      appListeners.add(listener);
      return { remove: () => appListeners.delete(listener) };
    },
  };
  const appState = (state) => {
    AppState.currentState = state;
    appListeners.forEach((listener) => listener(state));
  };
  const locationManager = {
    addListener: (listener) => locationListeners.add(listener),
    removeListener: (listener) => {
      removedLocationListeners.push(listener);
      locationListeners.delete(listener);
    },
    start: () => {},
    setMinDisplacement: (value) => displacements.push(value),
    getLastKnownLocation: async () => config.getCachedLocation ? config.getCachedLocation() : config.cachedLocation,
  };
  const modules = {
    react,
    'expo-router': { useFocusEffect: (run) => react.useEffect(run, [run]) },
    'react-native': { AppState, Platform: { OS: platform }, Alert: { alert: (...args) => alerts.push(args) } },
    'react-i18next': { useTranslation: () => ({ t: translate }) },
    '@boiboif/react-native-toast': { Toast: { show: (message) => alerts.push([message]) } },
    '@rnmapbox/maps': { locationManager },
    '@/store/use-map-data': { useMapData: { getState: () => ({ status: 'ready' }) } },
    '@/services/android-framework-location': {
      startAndroidFrameworkLocation(emit, fail) {
        // Keep queued callbacks callable after removal to exercise stale sessions.
        const watch = { emit, fail, removals: 0 };
        frameworkWatches.push(watch);
        return () => { watch.removals++; };
      },
    },
    'expo-location': {
      Accuracy: { Balanced: 3, High: 4, Highest: 5 },
      getLastKnownPositionAsync: async (options) => {
        systemReads.push({ ...options });
        return config.getSystemLocation?.() ?? null;
      },
      watchPositionAsync: async (_options, emit) => {
        // Native events can arrive before the promise returns its subscription.
        const watch = { emit, removals: 0 };
        systemWatches.push(watch);
        await config.watchReady;
        return { remove: () => { watch.removals++; } };
      },
      getForegroundPermissionsAsync: async () => config.getPermission ? config.getPermission() : config.permission,
      requestForegroundPermissionsAsync: async () => {
        requests++;
        // Android's permission Activity can pause/resume even when already granted.
        appState('background');
        if (config.requestPermission) return config.requestPermission();
        await flush();
        appState('active');
        await flush();
        config.permission = config.requestedPermission;
        return config.permission;
      },
      hasServicesEnabledAsync: async () => config.getServicesEnabled ? config.getServicesEnabled() : true,
    },
  };
  const context = vm.createContext({
    exports: {},
    require: (name) => {
      assert.ok(name in modules, `unexpected module: ${name}`);
      return modules[name];
    },
    Date: { now: () => config.now ?? Date.now() },
    setTimeout: (fire, delay) => {
      timeouts.set(++timerId, { fire, delay });
      return timerId;
    },
    clearTimeout: (id) => timeouts.delete(id),
    setInterval: (fire, delay) => {
      intervals.set(++timerId, { fire, delay });
      return timerId;
    },
    clearInterval: (id) => intervals.delete(id),
  });
  vm.runInContext(compiled, context);
  const cameraRef = { current: { setCamera: (move) => { cameraMoves.push(move); cameraEvents.push(['move', move.animationDuration]); } } };
  async function flush() {
    for (let i = 0; i < 20; i++) {
      if (dirty) {
        dirty = false;
        cursor = 0;
        result = context.exports.useMapLocate(cameraRef, onCameraAnimationStart, requestOnFocus, config.suspended);
        puckStates.push([result.isLocationPuckActive, result.locationPuckRevision]);
        while (effects.length) effects.shift()();
      }
      await Promise.resolve();
    }
  }
  return {
    config,
    cameraMoves,
    cameraEvents,
    cameraRef,
    alerts,
    displacements,
    systemReads,
    systemWatches,
    frameworkWatches,
    timeouts,
    intervals,
    appListeners,
    locationListeners,
    removedLocationListeners,
    puckStates,
    appState,
    flush,
    async suspend(suspended) {
      config.suspended = suspended;
      dirty = true;
      await flush();
    },
    get result() {
      return result;
    },
    get requests() {
      return requests;
    },
    emitLocation(location) {
      locationListeners.forEach((listener) => listener(location));
    },
    unmount() {
      slots.forEach((slot) => slot?.cleanup?.());
    },
  };
}

function fix(latitude = 35, longitude = 139, timestamp = Date.now(), accuracy = 10) {
  return { timestamp, coords: { latitude, longitude, accuracy } };
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test('walking guidance suspends the map location manager and restores it on exit', async () => {
  const h = createHarness({ requestOnFocus: false });
  await h.flush();
  assert.equal(h.locationListeners.size, 1);
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  const [framework] = h.frameworkWatches;
  framework.emit(fix());
  assert.deepEqual(Array.from((await walk).origin), [35, 139]);
  await h.suspend(true);
  assert.equal(framework.removals, 1);
  assert.equal(h.result.androidPuckCoordinate, undefined);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.locationListeners.size, 0);
  assert.equal(h.appListeners.size, 0);
  assert.equal(h.result.isLocationPuckActive, false);
  await h.suspend(false);
  framework.emit(fix(36, 140));
  await h.flush();
  assert.equal(h.result.hasFreshLocation(), false);
  assert.equal(h.result.androidPuckCoordinate, undefined);
  assert.equal(h.locationListeners.size, 1);
  assert.equal(h.result.isLocationPuckActive, true);
  assert.equal(h.requests, 0);
  h.unmount();
});

test('locate reports each camera animation immediately before issuing it', async () => {
  const h = createHarness({ trackCamera: true });
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  await h.result.handleLocate();
  h.emitLocation(fix(36, 140));
  assert.deepEqual(h.cameraEvents, [['start', 1000], ['move', 1000], ['start', 1000], ['move', 1000]]);
  assert.ok(h.cameraMoves.every((move) => !('heading' in move) && !('pitch' in move)));

  h.cameraRef.current = null;
  await h.result.handleLocate();
  assert.equal(h.cameraEvents.length, 4, 'no animation is reported without a camera');
  h.unmount();
});

test('recenter restores the default orientation even if a live fix replaces the first flight', async () => {
  const h = createHarness();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  assert.equal(await h.result.handleLocate({ resetOrientation: true }), true);
  h.emitLocation(fix(36, 140));

  assert.deepEqual(h.cameraMoves.map(({ centerCoordinate, zoomLevel, pitch, heading }) => ({
    center: Array.from(centerCoordinate), zoomLevel, pitch, heading,
  })), [
    { center: [139, 35], zoomLevel: 15, pitch: 0, heading: 0 },
    { center: [140, 36], zoomLevel: 15, pitch: 0, heading: 0 },
  ]);
  h.unmount();
});

for (const stage of ['permission', 'services', 'cache']) {
  test(`canceling during ${stage} prevents the old request from moving the camera`, async () => {
    const h = createHarness();
    await h.flush();
    const pending = deferred();
    if (stage === 'permission') h.config.getPermission = () => pending.promise;
    if (stage === 'services') h.config.getServicesEnabled = () => pending.promise;
    if (stage === 'cache') h.config.getCachedLocation = () => pending.promise;
    const locate = h.result.handleLocate();
    await h.flush();
    h.result.cancelPendingCameraMovement();
    pending.resolve(stage === 'permission' ? granted : stage === 'services' ? true : fix());
    await locate;
    await h.flush();
    assert.equal(h.cameraMoves.length, 0);
    assert.equal(h.alerts.length, 0);
    delete h.config.getPermission;
    delete h.config.getServicesEnabled;
    delete h.config.getCachedLocation;
    h.emitLocation(fix());
    await h.result.handleLocate();
    assert.equal(h.cameraMoves.length, 1, 'a later locate can still use live location updates');
    h.unmount();
  });
}

test('canceling a pending fresh location releases the spinner and does not affect the next request', async () => {
  const h = createHarness();
  await h.flush();
  const first = h.result.handleLocate();
  await h.flush();
  assert.equal(h.result.isLocating, true);
  h.result.cancelPendingCameraMovement();
  await h.flush();
  assert.equal(h.result.isLocating, false);
  const second = h.result.handleLocate();
  await h.flush();
  assert.equal(h.result.isLocating, true);
  await first;
  await h.flush();
  assert.equal(h.result.isLocating, true, 'the older request cannot clear the newer spinner');
  h.emitLocation(fix());
  await second;
  await h.flush();
  assert.equal(h.cameraMoves.length, 1);
  assert.equal(h.result.isLocating, false);
  h.unmount();
});

for (const source of ['Mapbox live', 'Android cache', 'Android live']) {
  test(`a blocked Mapbox cache cannot delay a fresh ${source} fix`, async () => {
    const h = createHarness();
    await h.flush();
    const mapbox = deferred();
    const system = deferred();
    let mapboxReads = 0;
    h.config.getCachedLocation = () => {
      mapboxReads++;
      return mapbox.promise;
    };
    h.config.getSystemLocation = () => system.promise;
    const locate = h.result.handleLocate();
    await h.flush();
    assert.equal(h.result.isLocating, true);
    assert.equal(mapboxReads, 1);
    assert.equal(h.systemReads.length, 1);
    assert.equal(h.systemWatches.length, 1);
    const [watch] = h.systemWatches;
    const fresh = fix(36, 140);
    if (source === 'Mapbox live') h.emitLocation(fresh);
    if (source === 'Android cache') system.resolve(fresh);
    if (source === 'Android live') watch.emit(fresh);
    await h.flush();
    assert.equal(h.cameraMoves[0]?.centerCoordinate[0], 140);
    assert.equal(await locate, true);
    assert.equal(h.result.hasFreshLocation(), source === 'Mapbox live', 'a one-shot Expo fix cannot drive followPuck');
    assert.equal(h.result.isLocating, false);
    assert.equal(h.timeouts.size, 0);
    assert.equal(watch.removals, 1);
    mapbox.resolve(fix(35, 139, Date.now() - 60_000));
    system.resolve(fix(37, 141));
    watch.emit(fix(38, 142));
    await h.flush();
    assert.equal(h.cameraMoves.length, 1, 'late results must not override the winning fix');
    assert.equal(h.alerts.length, 0);
    h.unmount();
  });
}

for (const map of ['home', 'plan']) {
  test(`the ${map} map locates and keeps updating the puck when both Google-backed providers stall`, async () => {
    const h = createHarness({ requestOnFocus: map === 'home' });
    const stalled = deferred();
    h.config.getCachedLocation = () => stalled.promise;
    h.config.getSystemLocation = () => stalled.promise;
    const now = Date.now();
    h.config.now = now;
    await h.flush();
    const locate = h.result.handleLocate();
    await h.flush();
    assert.equal(h.result.isLocating, true);
    assert.equal(h.frameworkWatches.length, 1);
    const [framework] = h.frameworkWatches;
    framework.emit(fix(35, 139, now - 16_000));
    framework.emit(fix(0, 0, now));
    await h.flush();
    assert.equal(h.result.androidPuckCoordinate, undefined);
    assert.equal(h.cameraMoves.length, 0);

    framework.emit(fix(36, 140, now));
    await h.flush();
    assert.equal(await locate, true);
    assert.equal(h.result.isLocating, false);
    assert.equal(h.systemWatches[0].removals, 1);
    assert.equal(h.timeouts.size, 0);
    assert.deepEqual(Array.from(h.cameraMoves[0].centerCoordinate), [140, 36]);
    assert.deepEqual(Array.from(h.result.androidPuckCoordinate), [140, 36]);
    assert.equal(h.result.hasFreshLocation(), true);

    h.config.now += 2_000;
    framework.emit(fix(37, 141, h.config.now));
    stalled.resolve(fix(35, 139, now - 1000));
    await h.flush();
    assert.deepEqual(Array.from(h.result.androidPuckCoordinate), [141, 37]);
    assert.equal(framework.removals, 0, 'an older native fix must not reclaim the puck');
    const walk = await h.result.getWalkingOrigin(new AbortController().signal);
    assert.deepEqual(Array.from(walk.origin), [37, 141]);
    assert.equal(h.frameworkWatches.length, 1);
    assert.equal(h.systemReads.length, 1, 'the fresh puck already supplies the walking origin');
    assert.equal(h.cameraMoves.length, 1, 'updates after centering only move the puck');
    assert.equal(h.alerts.length, 0);
    h.unmount();
    assert.equal(framework.removals, 1);
  });
}

test('a silent map gets a framework puck until Mapbox resumes with a fresh fix', async () => {
  const h = createHarness();
  h.config.now = Date.now();
  await h.flush();
  const [watchdog] = h.intervals.values();
  h.emitLocation(fix(35, 139, h.config.now));
  watchdog.fire();
  assert.equal(h.frameworkWatches.length, 0);
  h.config.now += 30_000;
  watchdog.fire();
  const [framework] = h.frameworkWatches;
  framework.emit(fix(36, 140, h.config.now));
  watchdog.fire();
  await h.flush();
  assert.equal(h.frameworkWatches.length, 1);
  assert.deepEqual(Array.from(h.result.androidPuckCoordinate), [140, 36]);
  assert.equal(h.cameraMoves.length, 0);

  h.config.now += 1000;
  h.emitLocation(fix(37, 141, h.config.now));
  assert.equal(framework.removals, 1);
  framework.emit(fix(38, 142, h.config.now));
  await h.flush();
  assert.equal(h.result.androidPuckCoordinate, undefined);
  assert.equal(h.result.isLocationPuckActive, true);
  assert.equal(await h.result.handleLocate(), true);
  assert.deepEqual(Array.from(h.cameraMoves[0].centerCoordinate), [141, 37]);
  assert.equal(h.frameworkWatches.length, 1);
  h.unmount();
});

test('framework failure leaves the Expo locate intact and the next watch can restore the puck', async () => {
  const h = createHarness();
  h.config.now = Date.now();
  await h.flush();
  const locate = h.result.handleLocate();
  await h.flush();
  const [failed] = h.frameworkWatches;
  failed.fail();
  h.systemWatches[0].emit(fix(36, 140, h.config.now));
  assert.equal(await locate, true);
  assert.equal(failed.removals, 1);
  assert.equal(h.result.hasFreshLocation(), false);

  h.config.now += 30_000;
  h.intervals.forEach(({ fire }) => fire());
  assert.equal(h.frameworkWatches.length, 2);
  h.frameworkWatches[1].emit(fix(37, 141, h.config.now));
  failed.emit(fix(38, 142, h.config.now));
  await h.flush();
  assert.deepEqual(Array.from(h.result.androidPuckCoordinate), [141, 37]);
  assert.equal(h.cameraMoves.length, 1);
  assert.equal(h.alerts.length, 0);
  h.unmount();
});

test('a locate times out after 10 seconds even if both cache reads stall, then accepts a retry', async () => {
  const h = createHarness();
  await h.flush();
  const mapbox = deferred();
  const system = deferred();
  h.config.getCachedLocation = () => mapbox.promise;
  h.config.getSystemLocation = () => system.promise;
  const first = h.result.handleLocate();
  await h.flush();
  assert.deepEqual(Array.from(h.timeouts.values(), ({ delay }) => delay), [10_000]);
  h.timeouts.forEach(({ fire }) => fire());
  await h.flush();
  assert.equal(await first, false);
  assert.equal(h.result.isLocating, false);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.systemWatches[0].removals, 1);
  assert.equal(h.alerts.length, 1);

  delete h.config.getCachedLocation;
  delete h.config.getSystemLocation;
  const retry = h.result.handleLocate();
  await h.flush();
  mapbox.resolve(fix());
  system.resolve(fix());
  h.systemWatches[0].emit(fix());
  await h.flush();
  assert.equal(h.cameraMoves.length, 0, 'the old request cannot resolve the retry');
  h.emitLocation(fix(36, 140));
  assert.equal(await retry, true);
  assert.equal(h.cameraMoves[0].centerCoordinate[0], 140);
  assert.equal(h.systemWatches[1].removals, 1);
  h.unmount();
});

test('a canceled locate removes a late Android subscription and ignores its early and late events', async () => {
  const h = createHarness();
  await h.flush();
  const ready = deferred();
  h.config.watchReady = ready.promise;
  const locate = h.result.handleLocate();
  await h.flush();
  assert.equal(h.systemWatches.length, 1);
  const [watch] = h.systemWatches;
  h.result.cancelPendingCameraMovement();
  watch.emit(fix());
  await h.flush();
  assert.equal(await locate, false);
  assert.equal(h.timeouts.size, 0);
  assert.equal(watch.removals, 0);
  ready.resolve();
  await h.flush();
  assert.equal(watch.removals, 1);
  watch.emit(fix());
  h.frameworkWatches[0].emit(fix(36, 140));
  await h.flush();
  assert.equal(h.cameraMoves.length, 0);
  assert.deepEqual(Array.from(h.result.androidPuckCoordinate), [140, 36], 'canceling a flight keeps the puck live');
  assert.equal(h.alerts.length, 0);
  h.unmount();
});

test('canceling a stale-location refinement preserves live updates for a later locate', async () => {
  const h = createHarness();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  await h.result.handleLocate();
  await h.flush();
  assert.equal(h.result.isLocating, true);
  assert.equal(h.cameraMoves.length, 1);
  h.result.cancelPendingCameraMovement();
  await h.flush();
  assert.equal(h.result.isLocating, false);
  assert.equal(h.systemWatches[0].removals, 1);
  h.systemWatches[0].emit(fix(37, 141));
  h.emitLocation(fix(36, 140));
  await h.flush();
  assert.equal(h.cameraMoves.length, 1, 'the live update must not resume the old flight');
  await h.result.handleLocate();
  assert.equal(h.cameraMoves.length, 2);
  assert.equal(h.cameraMoves[1].centerCoordinate[0], 140);
  h.unmount();
});

test('a provisional center stays busy until the correction times out, then allows a retry', async () => {
  const h = createHarness();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  assert.equal(await h.result.handleLocate(), true);
  await h.flush();
  assert.equal(h.result.isLocating, true);
  h.timeouts.forEach(({ fire }) => fire());
  await h.flush();
  assert.equal(h.result.isLocating, false);
  assert.equal(h.timeouts.size, 0);
  assert.equal(await h.result.handleLocate(), true);
  await h.flush();
  h.systemWatches[0].emit(fix());
  await h.flush();
  assert.equal(h.result.isLocating, true, 'a late first fix cannot clear the retry spinner');
  h.emitLocation(fix());
  await h.flush();
  assert.equal(h.result.isLocating, false);
  h.unmount();
});

test('Android can refine a stale Mapbox center before its own subscription handle arrives', async () => {
  const h = createHarness();
  await h.flush();
  const ready = deferred();
  h.config.watchReady = ready.promise;
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  assert.equal(await h.result.handleLocate({ resetOrientation: true }), true);
  await h.flush();
  assert.equal(h.result.isLocating, true);
  assert.equal(h.cameraMoves[0].centerCoordinate[0], 139);
  const [watch] = h.systemWatches;
  watch.emit(fix(36, 140, Date.now() - 30_000));
  watch.emit(fix(37, 141));
  await h.flush();
  assert.equal(h.result.isLocating, false);
  assert.equal(h.cameraMoves.length, 2);
  assert.equal(h.cameraMoves[1].centerCoordinate[0], 141);
  assert.equal(h.cameraMoves[1].pitch, 0);
  assert.equal(h.cameraMoves[1].heading, 0);
  ready.resolve();
  h.emitLocation(fix(38, 142));
  await h.flush();
  assert.equal(watch.removals, 1);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.cameraMoves.length, 2);
  h.unmount();
});

for (const stale of [false, true]) {
  test(`backgrounding cancels ${stale ? 'stale-position refinement' : 'the first location wait'} and late updates`, async () => {
    const h = createHarness();
    await h.flush();
    const system = deferred();
    h.config.getSystemLocation = () => system.promise;
    if (stale) h.emitLocation(fix(35, 139, Date.now() - 60_000));
    const locate = h.result.handleLocate();
    await h.flush();
    assert.equal(h.cameraMoves.length, stale ? 1 : 0);
    h.appState('background');
    await h.flush();
    assert.equal(await locate, stale, 'only the provisional flight could have succeeded');
    assert.equal(h.result.isLocating, false);
    assert.equal(h.systemWatches[0].removals, 1);
    assert.equal(h.frameworkWatches[0].removals, 1);
    assert.equal(h.timeouts.size, 0);
    system.resolve(fix(36, 140));
    h.systemWatches[0].emit(fix(37, 141));
    await h.flush();
    h.appState('active');
    h.frameworkWatches[0].emit(fix(37, 141));
    await h.flush();
    assert.equal(h.result.androidPuckCoordinate, undefined);
    h.emitLocation(fix(38, 142));
    await h.flush();
    assert.equal(h.cameraMoves.length, stale ? 1 : 0);
    assert.equal(h.alerts.length, 0);
    h.unmount();
  });
}

test('leaving the screen invalidates an in-flight location request', async () => {
  const h = createHarness();
  await h.flush();
  const pending = deferred();
  h.config.getCachedLocation = () => pending.promise;
  const locate = h.result.handleLocate();
  await h.flush();
  h.unmount();
  assert.equal(h.frameworkWatches[0].removals, 1);
  h.frameworkWatches[0].emit(fix(36, 140));
  pending.resolve(fix());
  await locate;
  assert.equal(h.cameraMoves.length, 0);
  assert.equal(h.alerts.length, 0);
});

test('starting a new locate cancels the previous stale-location refinement', async () => {
  const h = createHarness();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  await h.result.handleLocate();
  const permission = deferred();
  h.config.getPermission = () => permission.promise;
  const second = h.result.handleLocate();
  h.emitLocation(fix(36, 140));
  assert.equal(h.cameraMoves.length, 1, 'the previous refinement cannot move the camera');
  permission.resolve(granted);
  await second;
  assert.equal(h.cameraMoves.length, 2);
  assert.equal(h.cameraMoves[1].centerCoordinate[0], 140);
  h.unmount();
});

test('repeated locate taps with granted permission never reopen the permission Activity or remount the puck', async () => {
  const h = createHarness();
  await h.flush();
  h.emitLocation(fix());
  h.puckStates.length = 0;
  const revision = h.result.locationPuckRevision;
  for (let i = 0; i < 3; i++) {
    await h.result.handleLocate();
    await h.flush();
    assert.equal(h.result.isLocationPuckActive, true);
    assert.equal(h.result.locationPuckRevision, revision);
  }
  assert.equal(h.requests, 0);
  assert.equal(h.cameraMoves.length, 3);
  assert.equal(h.systemReads.length, 0);
  assert.equal(h.systemWatches.length, 0);
  assert.equal(h.frameworkWatches.length, 0);
  assert.ok(h.puckStates.every(([active, value]) => active && value === revision));
  h.unmount();
});

for (const locationSource of ['memory', 'cache']) {
  test(`stale ${locationSource} position centers immediately and refines without remounting the puck`, async () => {
    const h = createHarness();
    await h.flush();
    const location = fix(35, 139, Date.now() - 60_000);
    if (locationSource === 'memory') h.emitLocation(location);
    else h.config.cachedLocation = location;
    const revision = h.result.locationPuckRevision;
    const recoveries = h.displacements.length;
    assert.equal(await h.result.handleLocate(), true);
    await h.flush();
    assert.equal(h.cameraMoves.length, 1);
    assert.equal(h.cameraMoves[0].centerCoordinate[0], 139);
    assert.equal(h.result.locationPuckRevision, revision);
    assert.equal(h.displacements.length, recoveries + 1);
    h.emitLocation({ ...location, coords: { ...location.coords, heading: 45 } });
    h.emitLocation(fix(35.5, 139.5, Date.now() - 30_000));
    await h.flush();
    assert.equal(h.result.isLocating, true);
    assert.equal(h.cameraMoves.length, 1, 'a heading replay or another stale fix cannot consume refinement');
    h.emitLocation(fix(36, 140));
    await h.flush();
    assert.equal(h.result.isLocating, false);
    assert.equal(h.cameraMoves.length, 2);
    assert.equal(h.cameraMoves[1].centerCoordinate[0], 140);
    assert.equal(h.systemWatches[0].removals, 1);
    assert.equal(h.timeouts.size, 0);
    assert.equal(h.requests, 0);
    h.unmount();
  });
}

test('a missing permission is still requested and a grant allows locating', async () => {
  const h = createHarness();
  await h.flush();
  h.config.permission = denied;
  h.config.cachedLocation = fix();
  await h.result.handleLocate();
  await h.flush();
  assert.equal(h.requests, 1);
  assert.equal(h.cameraMoves.length, 1);
  assert.equal(h.result.isLocationPuckActive, true);
  assert.equal(h.alerts.length, 0);
  h.unmount();
});

test('a plan locate waits for the permission Activity to resume before moving the camera', async () => {
  const h = createHarness({ requestOnFocus: false });
  h.config.permission = denied;
  h.config.requestPermission = async () => granted;
  h.config.cachedLocation = fix();
  await h.flush();
  const pending = h.result.handleLocate();
  await h.flush();
  assert.equal(h.cameraMoves.length, 0);
  h.appState('active');
  await h.flush();
  assert.equal(await pending, true);
  assert.equal(h.cameraMoves.length, 1);
  assert.equal(h.appListeners.size, 1);
  assert.equal(h.timeouts.size, 0);
  h.unmount();
});

for (const stage of ['permission', 'services']) {
  test(`a stalled ${stage} check releases the locate button for a retry`, async () => {
    const h = createHarness();
    await h.flush();
    const stalled = deferred();
    const key = stage === 'permission' ? 'getPermission' : 'getServicesEnabled';
    h.config[key] = () => stalled.promise;
    const pending = h.result.handleLocate();
    await h.flush();
    assert.equal(h.result.isLocating, true);
    h.timeouts.forEach(({ fire }) => fire());
    await h.flush();
    assert.equal(await pending, false);
    assert.equal(h.result.isLocating, false);
    assert.equal(h.timeouts.size, 0);
    delete h.config[key];
    h.emitLocation(fix());
    assert.equal(await h.result.handleLocate(), true);
    stalled.resolve(stage === 'permission' ? granted : true);
    await h.flush();
    assert.equal(h.cameraMoves.length, 1);
    h.unmount();
  });
}

test('a denied permission keeps its existing error and does not move the camera', async () => {
  const h = createHarness();
  await h.flush();
  h.config.permission = denied;
  h.config.requestedPermission = denied;
  h.config.cachedLocation = fix();
  await h.result.handleLocate();
  await h.flush();
  assert.equal(h.requests, 1);
  assert.equal(h.cameraMoves.length, 0);
  assert.equal(h.alerts.length, 1);
  assert.equal(h.alerts[0][0], '位置权限被拒绝');
  h.unmount();
});

test('a genuine background/resume still hides the puck and performs its original remount recovery', async () => {
  const h = createHarness();
  await h.flush();
  const revision = h.result.locationPuckRevision;
  const recoveries = h.displacements.length;
  h.appState('background');
  await h.flush();
  assert.equal(h.result.isLocationPuckActive, false);
  h.appState('active');
  await h.flush();
  assert.equal(h.result.isLocationPuckActive, true);
  assert.equal(h.result.locationPuckRevision, revision + 1);
  assert.equal(h.displacements.length, recoveries + 1);
  assert.equal(h.requests, 0);
  h.unmount();
});

test('heading replays cannot postpone a 60-second watchdog rebind of only this map listener', async () => {
  const h = createHarness();
  const initial = fix();
  h.config.now = initial.timestamp;
  await h.flush();
  h.emitLocation(initial);
  const [listener] = h.locationListeners;
  const otherListener = () => {};
  h.locationListeners.add(otherListener);
  const [watchdog] = h.intervals.values();
  assert.equal(watchdog.delay, 15_000);
  for (let tick = 1; tick <= 5; tick++) {
    h.config.now += watchdog.delay;
    h.emitLocation({ ...initial, coords: { ...initial.coords, heading: tick * 10 } });
    if (tick === 3) await h.result.handleLocate();
    watchdog.fire();
    assert.equal(h.removedLocationListeners.length, tick < 4 ? 0 : 1);
  }
  assert.equal(h.removedLocationListeners[0], listener);
  assert.ok(h.locationListeners.has(listener));
  assert.ok(h.locationListeners.has(otherListener));
  h.emitLocation(fix(36, 140, h.config.now));
  h.config.now += 45_000;
  watchdog.fire();
  assert.equal(h.removedLocationListeners.length, 1, 'a genuinely new fix resets the watchdog');
  h.unmount();
  assert.equal(h.intervals.size, 0);
  assert.deepEqual([...h.locationListeners], [otherListener]);
});

test('the plan map defers the permission prompt until a walk while other maps keep their opening behavior', async () => {
  const main = createHarness();
  main.config.permission = denied;
  await main.flush();
  assert.equal(main.requests, 1);
  main.unmount();

  const h = createHarness({ requestOnFocus: false });
  h.config.permission = denied;
  h.config.cachedLocation = fix();
  await h.flush();
  assert.equal(h.requests, 0);
  assert.equal(h.locationListeners.size, 0);
  const result = await h.result.getWalkingOrigin(new AbortController().signal);
  assert.deepEqual(Array.from(result.origin), [35, 139]);
  assert.equal(h.requests, 1);
  assert.equal(h.cameraMoves.length, 0);
  assert.equal(h.locationListeners.size, 1);
  assert.equal(h.appListeners.size, 1);
  h.unmount();
});

test('walks share the map provider but never use a stale fix or a delayed recenter', async () => {
  const h = createHarness({ requestOnFocus: false });
  h.config.cachedLocation = fix(35, 139, Date.now() - 60_000);
  await h.flush();
  assert.equal(h.locationListeners.size, 1);
  await h.result.handleLocate();
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  assert.equal(h.systemWatches.length, 1, 'the walk does not create a second locate watch');
  assert.equal(h.systemWatches[0].removals, 1);
  h.systemWatches[0].emit(fix(37, 141));
  assert.equal(h.timeouts.size, 1);
  h.emitLocation(fix(36, 140));
  assert.deepEqual(Array.from((await walk).origin), [36, 140]);
  assert.equal(h.cameraMoves.length, 1, 'the previous locate must not refine during a preview');
  assert.equal(h.requests, 0);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.locationListeners.size, 1);
  h.unmount();
});

test('a walk skips coarse, missing and invalid accuracy until a 50 m fix arrives without changing recenter', async () => {
  const h = createHarness();
  await h.flush();
  const locate = h.result.handleLocate();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now(), 800));
  assert.equal(await locate, true, 'ordinary locate can still use a coarse fix');
  const previousReads = h.systemReads.length;
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  h.emitLocation({ timestamp: Date.now(), coords: { latitude: 35, longitude: 139 } });
  for (const accuracy of [null, NaN, -1, 0, 50.1, Infinity]) {
    h.emitLocation(fix(35, 139, Date.now(), accuracy));
  }
  h.emitLocation(fix(0, 0));
  await h.flush();
  assert.equal(h.timeouts.size, 1);
  h.emitLocation(fix(36, 140, Date.now(), 50));
  assert.deepEqual(Array.from((await walk).origin), [36, 140]);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.cameraMoves.length, 1);
  assert.equal(h.systemReads.length, previousReads + 1);
  assert.deepEqual(Array.from((await h.result.getWalkingOrigin(new AbortController().signal)).origin), [36, 140]);
  assert.equal(h.systemReads.length, previousReads + 1, 'a fresh precise snapshot needs no system lookup');
  h.unmount();
});

test('a walk waits for an accurate framework fix even if Mapbox resumes with a weak fix', async () => {
  const h = createHarness();
  h.config.now = Date.now();
  await h.flush();
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  const [framework] = h.frameworkWatches;
  framework.emit(fix(35, 139, h.config.now - 16_000, 10));
  framework.emit(fix(35, 139, h.config.now - 1000, 51));
  h.emitLocation(fix(36, 140, h.config.now, 100));
  await h.flush();
  assert.equal(h.timeouts.size, 1);
  assert.equal(framework.removals, 0);
  h.config.now += 1000;
  framework.emit(fix(37, 141, h.config.now, 50));
  assert.deepEqual(Array.from((await walk).origin), [37, 141]);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.cameraMoves.length, 0);
  h.unmount();
});

test('a newer weak puck does not hide a precise Mapbox fix from a pending or subsequent walk', async () => {
  const h = createHarness();
  const now = Date.now();
  h.config.now = now;
  await h.flush();
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  const [framework] = h.frameworkWatches;
  framework.emit(fix(35, 139, now, 100));
  h.emitLocation(fix(36, 140, now - 1000, 10));
  await h.flush();
  assert.deepEqual(Array.from((await walk).origin), [36, 140]);
  const again = await h.result.getWalkingOrigin(new AbortController().signal);
  assert.deepEqual(Array.from(again.origin), [36, 140]);
  assert.deepEqual(Array.from(h.result.androidPuckCoordinate), [139, 35]);
  assert.equal(framework.removals, 0);
  assert.equal(h.cameraMoves.length, 0);
  h.unmount();
});

test('a weak framework fix can center the map but cannot supply a walking origin', async () => {
  const h = createHarness();
  await h.flush();
  const locate = h.result.handleLocate();
  await h.flush();
  h.frameworkWatches[0].emit(fix(35, 139, Date.now(), 100));
  assert.equal(await locate, true);
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  assert.equal(h.frameworkWatches.length, 1);
  h.timeouts.forEach(({ fire }) => fire());
  assert.equal((await walk).error, 'weakAccuracy');
  assert.equal(h.cameraMoves.length, 1);
  h.unmount();
});

test('iOS uses only Mapbox when locating and when waiting for an accurate walking origin', async () => {
  const h = createHarness({ platform: 'ios' });
  await h.flush();
  h.intervals.forEach(({ fire }) => fire());
  const locate = h.result.handleLocate();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now(), 51));
  assert.equal(await locate, true);
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now(), 51));
  await h.flush();
  assert.equal(h.timeouts.size, 1);
  h.timeouts.forEach(({ fire }) => fire());
  assert.equal((await walk).error, 'weakAccuracy');
  assert.equal(h.systemReads.length, 0);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.systemWatches.length, 0);
  assert.equal(h.frameworkWatches.length, 0);
  h.unmount();
});

for (const [platform, accuracy] of [['android', 'coarse'], ['ios', 'reduced']]) {
  test(`a walk with ${platform} approximate permission rejects even an earlier precise fix`, async () => {
    const h = createHarness({ platform });
    await h.flush();
    h.emitLocation(fix());
    h.config.permission = { ...granted, [platform]: { accuracy } };
    assert.equal((await h.result.getWalkingOrigin(new AbortController().signal)).error, 'weakAccuracy');
    assert.equal(h.timeouts.size, 0);
    assert.equal(h.requests, 0);
    assert.equal(h.systemReads.length, 0);
    assert.equal(await h.result.handleLocate(), true);
    h.unmount();
  });
}

test('a stationary Android walk can use a recent system fix when RNMapbox replays stale coordinates', async () => {
  const h = createHarness();
  h.config.cachedLocation = fix(35, 139, Date.now() - 20_000);
  h.config.getSystemLocation = () => fix(35, 139);
  await h.flush();
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  assert.deepEqual(h.systemReads, [{ maxAge: 15_000, requiredAccuracy: 50 }]);
  assert.deepEqual(Array.from((await walk).origin), [35, 139]);
  assert.equal(h.timeouts.size, 0);
  assert.equal(h.cameraMoves.length, 0);
  h.unmount();
});

test('unusable Android system results leave the live location wait intact', async () => {
  for (const read of [
    () => fix(35, 139, Date.now() - 20_000),
    () => fix(35, 139, Date.now() + 60_000),
    () => fix(35, 139, Date.now(), 100),
    () => fix(35, 139, Date.now(), null),
    () => fix(92, 139),
    () => Promise.reject(new Error('system cache unavailable')),
  ]) {
    const h = createHarness();
    h.config.getSystemLocation = read;
    await h.flush();
    const walk = h.result.getWalkingOrigin(new AbortController().signal);
    await h.flush();
    assert.equal(h.timeouts.size, 1);
    h.emitLocation(fix(36, 140));
    assert.deepEqual(Array.from((await walk).origin), [36, 140]);
    h.unmount();
  }
});

test('late Android cache results cannot satisfy a replacement walk or delay a live fix', async () => {
  const h = createHarness();
  const oldRead = deferred();
  const newRead = deferred();
  h.config.getSystemLocation = () => oldRead.promise;
  await h.flush();
  const first = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  h.config.getSystemLocation = () => newRead.promise;
  const second = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  assert.equal((await first).error, 'cancelled');
  oldRead.resolve(fix(35, 139));
  await h.flush();
  assert.equal(h.timeouts.size, 1);
  h.emitLocation(fix(36, 140));
  assert.deepEqual(Array.from((await second).origin), [36, 140]);
  newRead.resolve(fix(37, 141));
  await h.flush();
  const third = await h.result.getWalkingOrigin(new AbortController().signal);
  assert.deepEqual(Array.from(third.origin), [36, 140]);
  assert.equal(h.systemReads.length, 2);
  assert.equal(h.timeouts.size, 0);
  h.unmount();
});

test('permission denial and disabled services are distinct walk errors without locate alerts', async () => {
  const h = createHarness({ requestOnFocus: false });
  h.config.permission = { ...denied, canAskAgain: false };
  await h.flush();
  const signal = new AbortController().signal;
  assert.equal((await h.result.getWalkingOrigin(signal)).error, 'permission');
  assert.equal(h.requests, 0);
  h.config.permission = granted;
  h.config.getServicesEnabled = () => false;
  assert.equal((await h.result.getWalkingOrigin(signal)).error, 'services');
  assert.equal(h.alerts.length, 0);
  assert.equal(h.locationListeners.size, 0);
  assert.equal(h.frameworkWatches.length, 0);
  h.unmount();
});

test('a late permission result waits for the foreground and a second walk shares the existing prompt', async () => {
  const h = createHarness({ requestOnFocus: false });
  const permission = deferred();
  h.config.permission = denied;
  h.config.requestPermission = () => permission.promise;
  await h.flush();
  const controller = new AbortController();
  const first = h.result.getWalkingOrigin(controller.signal);
  await h.flush();
  controller.abort();
  assert.equal((await first).error, 'cancelled');
  h.appState('active');
  const second = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  assert.equal(h.requests, 1);
  h.appState('inactive');
  permission.resolve(granted);
  await h.flush();
  assert.equal(h.locationListeners.size, 0);
  h.appState('active');
  await h.flush();
  h.emitLocation(fix());
  assert.deepEqual(Array.from((await second).origin), [35, 139]);
  h.unmount();
});

for (const stage of ['permission', 'services']) {
  test(`aborting a walk during the ${stage} check ignores a late native response`, async () => {
    const h = createHarness({ requestOnFocus: false });
    h.config.permission = denied;
    await h.flush();
    const pending = deferred();
    if (stage === 'permission') h.config.getPermission = () => pending.promise;
    else {
      h.config.permission = granted;
      h.config.getServicesEnabled = () => pending.promise;
    }
    const controller = new AbortController();
    const walk = h.result.getWalkingOrigin(controller.signal);
    await h.flush();
    controller.abort();
    assert.equal((await walk).error, 'cancelled');
    pending.resolve(stage === 'permission' ? denied : true);
    await h.flush();
    assert.equal(h.requests, 0);
    assert.equal(h.appListeners.size, 1);
    assert.equal(h.locationListeners.size, 0);
    assert.equal(h.timeouts.size, 0);
    h.unmount();
  });
}

for (const reason of ['abort', 'background', 'unmount', 'timeout']) {
  test(`a walk waiting for its first fix releases its location wait on ${reason}`, async () => {
    const h = createHarness({ requestOnFocus: false });
    await h.flush();
    const controller = new AbortController();
    const walk = h.result.getWalkingOrigin(controller.signal);
    await h.flush();
    assert.equal(h.timeouts.size, 1);
    if (reason === 'abort') controller.abort();
    if (reason === 'unmount') h.unmount();
    if (reason === 'background') h.appState('background');
    if (reason === 'timeout') h.timeouts.forEach(({ fire }) => fire());
    assert.equal((await walk).error, reason === 'timeout' ? 'unavailable' : 'cancelled');
    assert.equal(h.timeouts.size, 0);
    assert.equal(h.appListeners.size, reason === 'unmount' ? 0 : 1);
    h.emitLocation(fix());
    assert.equal(h.cameraMoves.length, 0);
    assert.equal(h.alerts.length, 0);
    if (reason !== 'unmount') h.unmount();
  });
}
