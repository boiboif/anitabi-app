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
  const cameraMoves = [];
  const cameraEvents = [];
  const onCameraAnimationStart = trackCamera ? (duration) => cameraEvents.push(['start', duration]) : undefined;
  const alerts = [];
  const displacements = [];
  const systemReads = [];
  const puckStates = [];
  const config = { permission: granted, requestedPermission: granted, cachedLocation: null };
  let cursor = 0;
  let dirty = true;
  let result;
  let requests = 0;
  let timerId = 0;
  const timeouts = new Map();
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
    removeListener: (listener) => locationListeners.delete(listener),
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
    'expo-location': {
      getLastKnownPositionAsync: async (options) => {
        systemReads.push({ ...options });
        return config.getSystemLocation?.() ?? null;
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
    Date,
    setTimeout: (fn) => {
      timeouts.set(++timerId, fn);
      return timerId;
    },
    clearTimeout: (id) => timeouts.delete(id),
    setInterval: () => ++timerId,
    clearInterval: () => {},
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
    timeouts,
    appListeners,
    locationListeners,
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
  await h.suspend(true);
  assert.equal(h.locationListeners.size, 0);
  assert.equal(h.appListeners.size, 0);
  assert.equal(h.result.isLocationPuckActive, false);
  await h.suspend(false);
  assert.equal(h.locationListeners.size, 1);
  assert.equal(h.result.isLocationPuckActive, true);
  assert.equal(h.requests, 0);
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

test('canceling a stale-location refinement preserves live updates for a later locate', async () => {
  const h = createHarness();
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now() - 60_000));
  await h.result.handleLocate();
  assert.equal(h.cameraMoves.length, 1);
  h.result.cancelPendingCameraMovement();
  h.emitLocation(fix(36, 140));
  assert.equal(h.cameraMoves.length, 1, 'the live update must not resume the old flight');
  await h.result.handleLocate();
  assert.equal(h.cameraMoves.length, 2);
  assert.equal(h.cameraMoves[1].centerCoordinate[0], 140);
  h.unmount();
});

test('leaving the screen invalidates an in-flight location request', async () => {
  const h = createHarness();
  await h.flush();
  const pending = deferred();
  h.config.getCachedLocation = () => pending.promise;
  const locate = h.result.handleLocate();
  await h.flush();
  h.unmount();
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
    await h.result.handleLocate();
    await h.flush();
    assert.equal(h.cameraMoves.length, 1);
    assert.equal(h.cameraMoves[0].centerCoordinate[0], 139);
    assert.equal(h.result.locationPuckRevision, revision);
    assert.equal(h.displacements.length, recoveries + 1);
    h.emitLocation(fix(36, 140));
    assert.equal(h.cameraMoves.length, 2);
    assert.equal(h.cameraMoves[1].centerCoordinate[0], 140);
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
  assert.equal(h.systemReads.length, 1);
  assert.deepEqual(Array.from((await h.result.getWalkingOrigin(new AbortController().signal)).origin), [36, 140]);
  assert.equal(h.systemReads.length, 1, 'a fresh precise snapshot needs no system lookup');
  h.unmount();
});

test('a walk with only a weak live fix reports weakAccuracy after the normal timeout', async () => {
  const h = createHarness({ platform: 'ios' });
  await h.flush();
  const walk = h.result.getWalkingOrigin(new AbortController().signal);
  await h.flush();
  h.emitLocation(fix(35, 139, Date.now(), 51));
  await h.flush();
  assert.equal(h.timeouts.size, 1);
  h.timeouts.forEach((fire) => fire());
  assert.equal((await walk).error, 'weakAccuracy');
  assert.equal(h.systemReads.length, 0);
  assert.equal(h.timeouts.size, 0);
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
    if (reason === 'timeout') h.timeouts.forEach((fire) => fire());
    assert.equal((await walk).error, reason === 'timeout' ? 'unavailable' : 'cancelled');
    assert.equal(h.timeouts.size, 0);
    assert.equal(h.appListeners.size, reason === 'unmount' ? 0 : 1);
    h.emitLocation(fix());
    assert.equal(h.cameraMoves.length, 0);
    assert.equal(h.alerts.length, 0);
    if (reason !== 'unmount') h.unmount();
  });
}
