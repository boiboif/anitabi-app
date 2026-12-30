import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { isValidGeo } from '../../src/lib/pilgrimage-navigation.ts';
import { distanceMeters } from '../../src/utils/plan-point-distances.ts';
import * as walkingCamera from '../../src/utils/walking-camera.ts';
import * as walkingProgress from '../../src/utils/walking-progress.ts';

const nodeRequire = createRequire(import.meta.url);
const compiledSources = new Map();
function loadSource(path, require = nodeRequire, globals = {}) {
  if (!compiledSources.has(path)) {
    const source = readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8');
    compiledSources.set(path, ts.transpileModule(source, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
    }).outputText);
  }
  const module = { exports: {} };
  vm.runInNewContext(compiledSources.get(path), { module, exports: module.exports, require, ...globals });
  return module.exports;
}

function find(node, type, matches = () => true) {
  if (!node || typeof node !== 'object') return;
  if (node.type === type && matches(node.props)) return node;
  for (const child of [node.props?.children].flat(Infinity)) {
    const result = find(child, type, matches);
    if (result) return result;
  }
}

function findComponent(node, name) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'function' && node.type.name === name) return node;
  for (const child of [node.props?.children].flat(Infinity)) {
    const result = findComponent(child, name);
    if (result) return result;
  }
}

// Evaluate HomeScreen with real Zustand actions. Tests can explicitly rerender
// and run collected effects; child/native rendering is outside this harness.
function createInteraction({ bangumis = null, onLocate = async () => true, hasFreshLocation = () => true, walking = {} } = {}) {
  const browse = loadSource('store/use-map-browse.ts').useMapBrowse;
  const filter = loadSource('store/use-map-bangumi-filter.ts').useMapBangumiFilter;
  const asSelector = (store) => Object.assign((selector) => selector(store.getState()), store);
  const localUpdates = [];
  const events = [];
  let now = 1000;
  let cursor = 0;
  let effects = [];
  const slots = [];
  const sameDeps = (a, b) => !!a && a.length === b?.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    createContext: () => (active) => { walking.active = active; },
    use: (context) => context,
    useEffectEvent(fn) {
      const ref = react.useRef(fn);
      ref.current = fn;
      return (...args) => ref.current(...args);
    },
    useRef(current) { return slots[cursor++] ??= { current }; },
    useState(initial) {
      const slot = slots[cursor++] ??= { value: typeof initial === 'function' ? initial() : initial };
      slot.set ??= (next) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next;
        localUpdates.push(slot.value);
      };
      return [slot.value, slot.set];
    },
    useMemo(calculate, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { deps, value: calculate() };
      return slots[index].value;
    },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useLayoutEffect(fn, deps) { react.useEffect(fn, deps); },
    useEffect(fn, deps) {
      const index = cursor++;
      if (sameDeps(slots[index]?.deps, deps)) return;
      effects.push(() => {
        slots[index]?.cleanup?.();
        slots[index] = { deps, cleanup: fn() };
      });
    },
  };
  const jsx = (type, props) => ({ type, props });
  const navigation = { isFocused: () => walking.focused !== false };
  const data = bangumis ? { data: { bangumis } } : null;
  const cancelPendingCameraMovement = () => events.push('cancel-locate');
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': {
      Pressable: 'Pressable', StyleSheet: { create: (value) => value },
      Platform: { OS: 'android' },
      Alert: { alert: (...args) => walking.alerts.push(args) },
      BackHandler: { addEventListener: (_, fn) => {
        walking.back = fn;
        return { remove() { walking.back = undefined; } };
      } },
      AppState: { currentState: 'active', addEventListener: (_, fn) => {
        walking.appState = fn;
        return { remove() { walking.appState = undefined; } };
      } },
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) },
    'react-i18next': { useTranslation: () => ({ t: (key) => key, i18n: { resolvedLanguage: 'ja' } }) },
    'expo-router': {
      useIsFocused: navigation.isFocused, useNavigation: () => navigation,
      useRouter: () => ({ navigate: (to) => walking.navigations.push(structuredClone(to)) }),
      usePreventRemove: (active, fn) => {
        walking.preventRemove = active ? fn : undefined;
        return () => { walking.preventRemove = undefined; };
      },
    },
    '@/components/icons': { Dices: 'Dices', ArrowLeft: 'ArrowLeft' },
    '@/components/ui/strict-button': { StrictButton: 'StrictButton' },
    tamagui: { View: 'View', YStack: 'YStack', useTheme: () => ({}) },
    '@/hooks/use-map-locate': { useMapLocate: (_camera, _animation, requestOnFocus, guiding) => {
      assert.equal(requestOnFocus, true);
      walking.guiding = guiding;
      return { handleLocate: onLocate, hasFreshLocation, cancelPendingCameraMovement, isLocationPuckActive: true, getWalkingOrigin: walking.origin };
    } },
    '@/services/walking-directions': { WalkingRouteError: class extends Error {}, getWalkingRoute: walking.route },
    '@/services/walking-location': { watchWalkingLocation: walking.watch },
    '@/utils/walking-progress': walkingProgress,
    '@/utils/walking-camera': walkingCamera,
    '@/utils/plan-point-distances': { distanceMeters },
    '@/lib/pilgrimage-navigation': { isValidGeo },
    '@/lib/localized-data': { getPointTitle: (point) => point.id },
    '@/hooks/use-themed-map-style': { useThemedMapStyle: () => react.useState(0) },
    '@/lib/constants': loadSource('lib/constants.ts'),
    '@/lib/ui-sizes': loadSource('lib/ui-sizes.ts'),
    '@/components/app-tab-bar-inset': { useAppTabBarInset: () => 76 },
    '@/lib/map-camera': loadSource('lib/map-camera.ts'),
    '@/store/use-map-browse': { useMapBrowse: asSelector(browse) },
    '@/store/use-map-bangumi-filter': { useMapBangumiFilter: asSelector(filter) },
    '@/store/use-map-data': { useMapData: (selector) => selector({ data, progress: null, isPartial: false }) },
  };
  const require = (name) => {
    if (name in modules) return modules[name];
    if (name.startsWith('@/components/')) return { __esModule: true, default: name };
    throw new Error(`Unexpected dependency: ${name}`);
  };
  modules['@/hooks/use-home-map-locate'] = loadSource('hooks/use-home-map-locate.ts', require);
  const globals = { AbortController, Date: class extends Date { static now() { return now; } } };
  for (const path of ['use-home-walking-mode.ts', 'use-walking-preview.ts', 'use-walking-guidance.ts', 'use-walking-map.tsx']) {
    modules[`@/hooks/${path.split('.')[0]}`] = loadSource(`hooks/${path}`, require, globals);
  }
  const HomeScreen = loadSource('app/(tabs)/index.tsx', require, {
    ...globals,
    requestIdleCallback: () => 1,
    cancelIdleCallback: () => {},
  }).default;
  const rerender = () => {
    cursor = 0;
    effects = [];
    return HomeScreen();
  };
  const tree = rerender();
  const map = find(tree, '@/components/map/map-container');
  const gallery = find(tree, '@/components/map/map-viewport-photos');
  const buildingSwitch = find(tree, '@/components/map/building-3d-switch');
  assert.ok(map && gallery && buildingSwitch, 'the homepage wires its map, gallery and 3D control');
  return { browse, filter, map, buildingSwitch, select: gallery.props.onSelect, localUpdates, events, rerender,
    runEffects: () => { effects.splice(0).forEach((effect) => effect()); }, setNow: (value) => { now = value; } };
}

const item = { bangumi: { id: 10 }, point: { id: 'photo', geo: [35.7, 139.8], density: 1 } };

const homePoint = { bangumiId: 10, pointId: 'photo' };
const otherPoint = { bangumiId: 20, pointId: 'second' };
const homeView = { center: [139.7998, 35.7001], zoom: 16.8, heading: 32, pitch: 45, bounds: null };
const noPadding = { paddingTop: 0, paddingLeft: 0, paddingRight: 0, paddingBottom: 0 };
const start = [139.7996, 35.7];
const finish = [139.8, 35.7];
const walk = {
  coordinates: [start, finish], distance: 36, duration: 27,
  steps: [
    { type: 'depart', coordinates: [start, finish], distance: 36, duration: 27 },
    { type: 'arrive', coordinates: [finish, finish], distance: 0, duration: 0 },
  ],
};

function createHomeWalk({ idle = async () => {}, route = async () => walk, origin = start } = {}) {
  const commands = [];
  const watches = [];
  const requests = [];
  const origins = [];
  const walking = {
    alerts: [], navigations: [],
    origin: async (signal) => {
      origins.push(signal);
      return { origin: [origin[1], origin[0]] };
    },
    watch(callbacks) {
      const watch = { ...callbacks, stopped: false };
      watches.push(watch);
      return () => { watch.stopped = true; };
    },
    route(request) {
      requests.push(request);
      return route(request);
    },
  };
  const h = createInteraction({ walking, bangumis: [
    { id: 10, points: [item.point] },
    { id: 20, points: [{ id: 'second', geo: [36, 140], density: 2 }] },
  ] });
  let tree;
  function render() {
    tree = h.rerender();
    h.runEffects();
  }
  function component(path) { return find(tree, `@/components/${path}`)?.props; }
  const map = () => component('map/map-container');
  const preview = () => component('walking/walking-preview');
  const guide = () => component('walking/walking-guidance');
  render();
  map().ref({ setCamera: (command) => commands.push(structuredClone(command)) });
  map().locationViewportRef.current = { transitionTo: async () => true, idle };
  tree.props.onLayout({ nativeEvent: { layout: { width: 390, height: 800 } } });
  map().onViewportChange(homeView);
  render();
  return {
    ...h, walking, commands, watches, requests, origins, render, component, map, preview, guide,
    backButton: () => find(tree, 'StrictButton')?.props,
    async follow() {
      for (const mode of ['centered', 'following']) {
        component('map/locate-button').onPress();
        await setImmediate();
        render();
        assert.equal(component('map/locate-button').mode, mode);
      }
    },
    async open() {
      h.browse.getState().selectMapPoint(homePoint);
      render();
      map().onPreviewWalk();
      render();
      assert.equal(preview().preview.phase, 'loading');
      await setImmediate();
      render();
      assert.equal(preview().preview.phase, 'ready');
      preview().onHeightChange(140);
      render();
    },
    start() {
      preview().onStart();
      preview().onStart();
      render();
      guide().onTopHeightChange(85);
      guide().onHeightChange(120);
      render();
    },
    fix(coordinate, timestamp, motion = {}) {
      h.setNow(timestamp);
      watches.at(-1).onFix({ coordinate, timestamp, accuracy: 5, ...motion });
      render();
    },
  };
}

function assertHomeCamera(command) {
  assert.deepEqual(command.centerCoordinate, homeView.center);
  assert.equal(command.zoomLevel, homeView.zoom);
  assert.equal(command.heading, homeView.heading);
  assert.equal(command.pitch, homeView.pitch);
  assert.deepEqual(command.padding, noPadding);
}

test('only a selected home point starts walking and closing restores the work sheet, filters and camera', async () => {
  const h = createHomeWalk();
  const state = h.browse.getState();
  assert.equal(h.map().onPreviewWalk, undefined);
  state.openNearbyMapLocation([35, 139]);
  h.render();
  assert.equal(h.map().onPreviewWalk, undefined);
  state.selectMapPoint(homePoint);
  h.render();
  const staleTap = h.map().onPreviewWalk;
  state.openBangumiDetails(10);
  staleTap();
  assert.equal(h.origins.length, 0);
  state.activateBangumiDetailsMap(10);
  h.filter.getState().toggleBangumi(10);
  const filters = h.filter.getState();
  await h.open();

  assert.equal(h.walking.active, true);
  assert.equal(h.map().onPreviewWalk, undefined);
  assert.equal(h.map().onCameraChange, undefined);
  assert.equal(h.map().walkingRouteLayer.props.preview, h.preview().preview);
  assert.equal(h.preview().resolved.planIndex, undefined);
  assert.equal(h.preview().resolved.point, item.point);
  assert.equal(h.preview().title, 'photo');
  assert.equal(h.component('map/bangumi-detail-sheet').suspended, true);
  for (const path of ['ui/search-box', 'map/map-top-bangumi-icons', 'map/map-viewport-photos', 'map/building-3d-switch']) {
    assert.equal(h.component(path), undefined);
  }
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].destination, item.point.geo);
  assert.deepEqual(h.requests[0].origin, [35.7, 139.7996]);
  assert.equal(h.watches.length, 0);
  assert.ok(h.commands.at(-1).padding.paddingBottom > 140);
  h.map().onViewportChange({ ...homeView, center: start, zoom: 18, pitch: 0, heading: 0 });
  assert.equal(h.backButton()['aria-label'], 'walking.homeBack');
  h.backButton().onPress();
  h.render();
  assert.equal(h.walking.active, false);
  assert.equal(h.map().walkingRouteLayer, undefined);
  assert.equal(h.component('map/bangumi-detail-sheet').suspended, false);
  assert.ok(h.component('map/map-viewport-photos'));
  assert.ok(h.component('map/building-3d-switch'));
  assert.equal(h.browse.getState().selectedMapPoint, homePoint);
  assert.equal(h.browse.getState().filteredBangumiId, 10);
  assert.equal(h.browse.getState().openedBangumiDetailsId, 10);
  assert.equal(h.filter.getState(), filters);
  assertHomeCamera(h.commands.at(-1));
});

test('an origin cancelled before the first preview commit cannot lock the home walking button', async () => {
  const h = createHomeWalk();
  const getOrigin = h.walking.origin;
  h.walking.origin = async () => ({ error: 'cancelled' });
  h.browse.getState().selectMapPoint(homePoint);
  h.render();
  h.map().onPreviewWalk();
  // React can batch the loading state and an immediately cancelled fix.
  await setImmediate();
  h.walking.origin = getOrigin;
  h.render();
  assert.equal(h.preview(), undefined);
  assert.equal(h.requests.length, 0);
  const center = [139.7995, 35.7003];
  h.map().onViewportChange({ ...homeView, center });
  h.map().onPreviewWalk();
  await setImmediate();
  h.render();
  assert.equal(h.requests.length, 1);
  assert.equal(h.preview().preview.phase, 'ready');
  h.preview().onClose();
  h.render();
  assert.deepEqual(h.commands.at(-1).centerCoordinate, center);
});

test('home walking waits for native following to release and cancelling the wait never requests GPS or directions', async () => {
  for (const cancel of [true, false]) {
    let release;
    const h = createHomeWalk({ idle: () => new Promise((resolve) => { release = resolve; }) });
    h.browse.getState().selectMapPoint(homePoint);
    h.render();
    await h.follow();
    h.map().onPreviewWalk();
    h.render();
    assert.equal(h.preview().preview.phase, 'loading');
    assert.equal(h.map().show3DBuildings, false);
    assert.equal(h.origins.length, 0);
    assert.equal(h.commands.length, 0);
    if (cancel) {
      assert.equal(h.walking.back(), true);
      h.render();
    }
    release();
    await setImmediate();
    h.render();
    assert.equal(h.origins.length, cancel ? 0 : 1);
    assert.equal(h.requests.length, cancel ? 0 : 1);
    if (!cancel) {
      assert.equal(h.preview().preview.phase, 'ready');
      h.preview().onClose();
      h.render();
    }
    assert.equal(h.preview(), undefined);
    assert.equal(h.map().show3DBuildings, true);
    assert.equal(h.component('map/locate-button').mode, 'browse');
    assertHomeCamera(h.commands.at(-1));
  }
});

test('pending home photos, 3D and map style changes cannot reclaim the camera after a walk starts', async () => {
  for (const action of ['photo', 'buildings', 'style']) {
    let release;
    const h = createHomeWalk({ idle: () => new Promise((resolve) => { release = resolve; }) });
    h.browse.getState().selectMapPoint(homePoint);
    h.render();
    await h.follow();
    if (action === 'photo') {
      void h.component('map/map-viewport-photos').onSelect({ bangumi: { id: 20 }, point: { id: 'second', geo: [36, 140] } });
    } else if (action === 'buildings') {
      void h.component('map/building-3d-switch').onChange(false);
    } else {
      void h.component('map/layer-switch').onChange(1);
    }
    h.map().onPreviewWalk();
    h.render();
    release();
    await setImmediate();
    h.render();
    assert.equal(h.preview().preview.phase, 'ready');
    assert.equal(h.browse.getState().selectedMapPoint, homePoint);
    assert.equal(h.map().visibilityRequest, null);
    assert.equal(h.map().styleIndex, 0);
    assert.deepEqual(h.commands, [], 'only the measured preview may fit a route');
  }
});

test('changing selection cancels the old route and a new list camera request takes precedence over restoring the old view', async () => {
  for (const fromList of [false, true]) {
    let finishRoute;
    const h = createHomeWalk({ route: () => new Promise((resolve) => { finishRoute = resolve; }) });
    const state = h.browse.getState();
    state.selectMapPoint(homePoint);
    h.render();
    h.map().onPreviewWalk();
    await setImmediate();
    h.render();
    assert.equal(h.preview().preview.phase, 'loading');
    if (fromList) state.focusPointFromList(otherPoint);
    else state.selectMapPoint(otherPoint);
    h.render();
    assert.equal(h.requests[0].signal.aborted, true);
    finishRoute(walk);
    await setImmediate();
    h.render();
    assert.equal(h.map().walkingRouteLayer, undefined);
    assert.equal(h.browse.getState().selectedMapPoint, otherPoint);
    assert.equal(h.browse.getState().mapCameraRequest, null);
    assert.equal(h.commands.length, 1);
    assert.deepEqual(h.commands[0].padding, noPadding);
    assert.deepEqual(h.commands[0].centerCoordinate, fromList ? [140, 36] : undefined);
  }
});

test('opening walking during a point flight restores the target instead of a transitional camera frame', async () => {
  const h = createHomeWalk();
  h.browse.getState().focusPointFromList(homePoint);
  h.render();
  h.map().onViewportChange({ ...homeView, center: [135, 34], zoom: 6 });
  h.map().onPreviewWalk();
  await setImmediate();
  h.render();
  h.preview().onClose();
  h.render();
  const restored = h.commands.at(-1);
  assert.deepEqual(restored.centerCoordinate, finish);
  assert.equal(restored.zoomLevel, 22);
  assert.deepEqual(restored.padding, noPadding);
});

test('walking during a popup adjustment or 3D transition preserves the intended camera and ignores a late second tap', async () => {
  for (const tilt of [true, false]) {
    const h = createHomeWalk();
    h.browse.getState().selectMapPoint(homePoint);
    h.render();
    const adjusted = [139.8, 35.7004];
    if (tilt) {
      await h.component('map/building-3d-switch').onChange(true);
      h.map().onViewportChange({ ...homeView, pitch: 20 });
    } else {
      h.map().onCameraAnimationStart(350, { centerCoordinate: adjusted });
    }
    const tap = h.map().onPreviewWalk;
    tap();
    await setImmediate();
    h.render();
    tap();
    await setImmediate();
    h.render();
    assert.equal(h.requests.length, 1);
    h.preview().onClose();
    h.render();
    const restored = h.commands.at(-1);
    assert.equal(restored.zoomLevel, homeView.zoom);
    assert.deepEqual(restored.centerCoordinate, tilt ? homeView.center : adjusted);
    assert.equal(restored.pitch, homeView.pitch);
    assert.equal(restored.heading, homeView.heading);
  }
});

test('reopening during the animated return from level 18 keeps the original home zoom', async () => {
  const h = createHomeWalk();
  const overview = { ...homeView, zoom: 4.6, center: [137, 35.2] };
  h.map().onViewportChange(overview);
  await h.open();
  h.start();
  h.fix(start, 1000);
  assert.equal(h.commands.at(-1).zoomLevel, 18);
  h.walking.back();
  h.walking.alerts[0][2][1].onPress();
  h.render();
  const reset = h.commands.at(-1);
  assert.equal(reset.animationMode, 'easeTo');
  assert.ok(reset.animationDuration > 0, 'Android needs a settling camera event after guidance');
  assert.equal(reset.zoomLevel, overview.zoom);
  h.map().onViewportChange({ ...homeView, center: start, zoom: 18 });
  await h.open();
  h.preview().onClose();
  h.render();
  assert.deepEqual(h.commands.at(-1).centerCoordinate, overview.center);
  assert.equal(h.commands.at(-1).zoomLevel, overview.zoom);
});

test('home guidance keeps the real position before reaching a snapped start, then follows the road', async () => {
  const origin = [139.79927, 35.7]; // About 30 m west of the first mapped footpath.
  const h = createHomeWalk({ origin });
  await h.open();
  assert.deepEqual(h.requests[0].origin, [origin[1], origin[0]]);
  h.start();
  for (let time = 1_000; time <= 61_000; time += 3_000) {
    h.fix(origin, time);
    const state = h.guide().guidance;
    assert.equal(state.status, 'approachingStart');
    assert.equal(state.progress, undefined);
    assert.equal(state.error, undefined);
    assert.deepEqual(state.position, origin);
    assert.ok(Math.abs(state.distanceToStart - 30) < 1);
    assert.equal(h.map().walkingRouteLayer.props.guidance, state);
  }
  assert.equal(h.requests.length, 1, 'standing still before the road never buys another route');
  assert.equal(h.watches[0].stopped, false);
  const approach = h.commands.at(-1);
  assert.equal(approach.heading, 0);
  assert.ok(Math.abs(approach.centerCoordinate[0] - (origin[0] + start[0]) / 2) < 1e-6);
  assert.ok(approach.padding.paddingTop > 85 && approach.padding.paddingBottom > 120);
  h.guide().onOverview();
  h.render();
  const overview = h.commands.at(-1);
  assert.ok(Math.abs(overview.centerCoordinate[0] - (origin[0] + finish[0]) / 2) < 1e-6);
  h.map().onCameraGestureStart();
  h.render();
  const manual = h.commands.at(-1);
  const closer = [139.79939, 35.7];
  h.fix(closer, 68_000);
  assert.equal(h.commands.at(-1), manual);
  assert.equal(h.guide().guidance.status, 'approachingStart', 'the 25 m deviation corridor cannot snap us onto the road');
  assert.ok(Math.abs(h.guide().guidance.distanceToStart - 19) < 1);
  h.guide().onResume();
  h.render();
  assert.ok(Math.abs(h.commands.at(-1).centerCoordinate[0] - (closer[0] + start[0]) / 2) < 1e-6);
  h.fix(start, 78_000);
  const active = h.guide().guidance;
  assert.equal(active.status, 'active');
  assert.equal(active.distanceToStart, undefined);
  assert.equal(active.progress.nextStepIndex, 1);
  assert.equal(h.commands.at(-1).heading, 90);
  assert.equal(h.requests.length, 1);
});

test('a walker can reach the actual destination before joining a road outside the park', async () => {
  const road = [start, finish].map(([lng, lat]) => [lng, lat + 0.00036]);
  const h = createHomeWalk({ route: async () => ({
    ...walk, coordinates: road,
    steps: [{ ...walk.steps[0], coordinates: road }, { ...walk.steps[1], coordinates: [road[1], road[1]] }],
  }) });
  await h.open();
  h.start();
  h.fix(start, 1000);
  assert.equal(h.guide().guidance.status, 'approachingStart');
  h.fix(finish, 32_000, { accuracy: 25 });
  assert.equal(h.guide().guidance.status, 'weak');
  h.fix(finish, 34_000);
  assert.notEqual(h.guide().guidance.status, 'arrived');
  h.fix(finish, 36_000);
  assert.equal(h.guide().guidance.status, 'arrived');
  assert.equal(h.watches[0].stopped, true);
  assert.equal(h.requests.length, 1);
});

test('a distant start uses the last walker position to suppress stationary camera updates', async () => {
  const origin = [139.7986, 35.7]; // 90 m west of the snapped start.
  const h = createHomeWalk({ origin });
  await h.open();
  h.start();
  h.fix(origin, 1000, { stationary: true });
  assert.equal(h.guide().guidance.status, 'approachingStart');
  const count = h.commands.length;
  h.fix(origin, 2000, { stationary: true });
  h.fix([139.7987, 35.7], 12_000, { stationary: true });
  assert.equal(h.commands.length, count);
  h.fix([139.79885, 35.7], 32_000, { stationary: true });
  assert.equal(h.commands.length, count + 1, 'slow movement still recenters after 20 m');
});

test('an overview requested before the first fix includes the snapped approach without chasing GPS drift', async () => {
  const origin = [139.79927, 35.7];
  const h = createHomeWalk({ origin });
  await h.open();
  h.start();
  h.guide().onOverview();
  h.render();
  h.fix(origin, 1000, { stationary: true });
  const overview = h.commands.at(-1);
  assert.ok(Math.abs(overview.centerCoordinate[0] - (origin[0] + finish[0]) / 2) < 1e-6);
  h.fix([139.79929, 35.7], 2000, { stationary: true });
  assert.equal(h.commands.at(-1), overview);
});

test('reacquiring GPS midway along the road never sends a home walker back to the snapped start', async () => {
  const origin = [139.79927, 35.7];
  const h = createHomeWalk({ origin });
  await h.open();
  h.start();
  h.fix(origin, 1000);
  assert.equal(h.guide().guidance.status, 'approachingStart');
  h.watches[0].onWeak();
  h.render();
  assert.equal(h.guide().guidance.status, 'weak');
  assert.equal(h.guide().guidance.distanceToStart, undefined);
  h.fix([139.7998, 35.7], 31_000); // On the footpath, about 18 m beyond its start.
  const active = h.guide().guidance;
  assert.equal(active.status, 'active');
  assert.ok(Math.abs(active.progress.fraction - 0.5) < 0.01);
  assert.equal(h.requests.length, 1);
});

test('a stationary walker gets a first fit, holds course through GPS drift and can still recenter', async () => {
  const h = createHomeWalk();
  await h.open();
  h.start();
  h.fix(start, 1000, { stationary: true });
  const initial = h.commands.at(-1);
  assert.equal(initial.heading, 0);
  assert.equal(initial.zoomLevel, 18);
  h.fix([139.79962, 35.7], 2000, { stationary: true });
  assert.equal(h.commands.at(-1), initial);
  h.guide().onTopHeightChange(115);
  h.render();
  const resized = h.commands.at(-1);
  assert.ok(resized.padding.paddingTop > initial.padding.paddingTop);
  h.watches[0].onWeak();
  h.render();
  assert.equal(h.commands.at(-1), resized);
  h.fix([139.79964, 35.7], 3000, { stationary: true });
  assert.notEqual(h.commands.at(-1), resized, 'recenter on the first fix after signal loss');
  h.fix([139.79965, 35.7], 4000, { heading: 61 });
  const moving = h.commands.at(-1);
  assert.equal(moving.heading, 61);
  h.fix([139.79967, 35.7], 5000, { stationary: true });
  assert.equal(h.commands.at(-1), moving);
  h.guide().onOverview();
  h.render();
  assert.equal(h.commands.at(-1).heading, 0);
  h.guide().onResume();
  h.render();
  assert.equal(h.commands.at(-1).heading, 61);
  assert.deepEqual(h.commands.at(-1).centerCoordinate, h.guide().guidance.position);
  h.fix([139.7997, 35.7], 7000, { heading: 73 });
  assert.equal(h.commands.at(-1).heading, 73);
});

test('slow progress eventually recenters from the last camera anchor without switching to road bearing', async () => {
  const h = createHomeWalk();
  await h.open();
  h.start();
  h.fix(start, 1000, { heading: 61 });
  const moving = h.commands.at(-1);
  for (let i = 1; i <= 4; i++) {
    h.fix([start[0] + i * 0.00005, 35.7], 1000 + i * 10_000, { stationary: true });
    assert.equal(h.commands.at(-1), moving);
  }
  h.fix([139.79983, 35.7], 51_000, { stationary: true });
  const refit = h.commands.at(-1);
  assert.notEqual(refit, moving);
  assert.equal(refit.heading, 61);
  assert.deepEqual(refit.centerCoordinate, h.guide().guidance.position);
  h.fix([139.79984, 35.7], 54_000, { stationary: true });
  assert.equal(h.commands.at(-1), refit);
});

test('home guidance follows real progress, keeps watching during pans and confirms ending on Android back', async () => {
  const h = createHomeWalk();
  await h.open();
  h.start();
  assert.equal(h.preview(), undefined);
  assert.equal(h.backButton(), undefined);
  assert.equal(h.walking.guiding, true);
  assert.equal(h.guide().guidance.status, 'locating');
  assert.equal(h.guide().resolved.planIndex, undefined);
  assert.equal(h.watches.length, 1);
  assert.equal(h.map().locationPuckActive, false);
  assert.equal(h.component('map/locate-button'), undefined);
  h.fix(start, 1000);
  assert.equal(h.guide().guidance.status, 'active');
  assert.equal(h.map().walkingRouteLayer.props.guidance, h.guide().guidance);
  const followed = h.commands.at(-1);
  assert.equal(followed.heading, 90);
  h.map().onCameraGestureStart();
  h.render();
  h.fix([139.79975, 35.7], 8000);
  assert.equal(h.guide().following, false);
  assert.ok(h.guide().guidance.progress.fraction > 0);
  assert.equal(h.commands.at(-1), followed);
  h.guide().onResume();
  h.render();
  assert.notEqual(h.commands.at(-1), followed);
  assert.equal(h.walking.back(), true);
  assert.equal(h.walking.alerts[0][1], 'walking.homeEndMessage');
  assert.equal(h.watches[0].stopped, false);
  h.walking.alerts[0][2][1].onPress();
  h.render();
  assert.equal(h.watches[0].stopped, true);
  assert.equal(h.walking.appState, undefined);
  assert.equal(h.walking.back, undefined);
  assert.equal(h.walking.preventRemove, undefined);
  assert.equal(h.map().locationPuckActive, true);
  assert.ok(h.component('map/locate-button'));
  assert.equal(h.browse.getState().selectedMapPoint, homePoint);
  assert.equal(h.requests.length, 1);
  assertHomeCamera(h.commands.at(-1));
});

test('leaving home releases guidance and a fresh list request for the same point wins on return', async () => {
  const h = createHomeWalk();
  await h.open();
  h.start();
  h.fix(start, 1000);
  const beforeBlur = h.commands.length;
  h.walking.focused = false;
  h.render();
  assert.equal(h.watches[0].stopped, true);
  assert.equal(h.walking.active, false);
  assert.equal(h.walking.appState, undefined);
  assert.equal(h.walking.back, undefined);
  h.browse.getState().focusPointFromList({ ...homePoint });
  h.fix(finish, 2000);
  assert.equal(h.commands.length, beforeBlur);
  h.walking.focused = true;
  h.render();
  h.render();
  assert.equal(h.guide(), undefined);
  assert.equal(h.map().walkingRouteLayer, undefined);
  assert.equal(h.commands.length, beforeBlur + 1);
  assert.deepEqual(h.commands.at(-1).centerCoordinate, finish);
  assert.equal(h.commands.at(-1).zoomLevel, 22);
  assert.deepEqual(h.commands.at(-1).padding, noPadding);
  assert.equal(h.browse.getState().mapCameraRequest, null);
});

test('home arrival stops location and opens comparison once for the original point without a plan', async () => {
  const h = createHomeWalk();
  await h.open();
  h.start();
  h.fix(start, 1000);
  h.fix([139.79986, 35.7], 11000);
  h.fix(finish, 17000);
  assert.equal(h.guide().guidance.status, 'arrived');
  assert.equal(h.watches[0].stopped, true);
  h.guide().onCamera();
  h.guide().onCamera();
  h.render();
  assert.deepEqual(h.walking.navigations, [
    { pathname: '/comparison-camera', params: { bangumiId: '10', pointId: 'photo' } },
  ]);
  assert.equal(h.map().walkingRouteLayer, undefined);
  assert.equal(h.walking.active, false);
});

function createLocateInteraction(idle = async () => {}, locate = async () => true, hasFreshLocation) {
  const calls = [];
  const interaction = createInteraction({
    hasFreshLocation,
    onLocate: async (options) => {
      calls.push(['recenter', options?.resetOrientation]);
      return locate(options);
    },
  });
  interaction.map.props.ref({ setCamera: (command) => calls.push(['camera', structuredClone(command)]) });
  interaction.map.props.locationViewportRef.current = {
    transitionTo: async (state, transition) => {
      calls.push(['follow', structuredClone(state), structuredClone(transition)]);
      return true;
    },
    idle: () => {
      calls.push(['idle']);
      return idle();
    },
  };

  function render() {
    const tree = interaction.rerender();
    interaction.runEffects();
    return {
      map: find(tree, '@/components/map/map-container').props,
      locate: find(tree, '@/components/map/locate-button').props,
      buildings: find(tree, '@/components/map/building-3d-switch').props,
    };
  }

  return {
    calls,
    render,
    async pressLocate() {
      render().locate.onPress();
      await setImmediate();
      return render();
    },
  };
}

test('home retries a provisional center and only enters follow with a fresh fix', async () => {
  let fresh = false;
  const h = createLocateInteraction(undefined, undefined, () => fresh);
  await h.pressLocate();
  await h.pressLocate();
  assert.deepEqual(h.calls.map(([kind]) => kind), ['recenter', 'recenter']);
  fresh = true;
  assert.equal((await h.pressLocate()).locate.mode, 'following');
});

test('home locate first recenters, then follows, and releases the viewport before resetting', async () => {
  let finishIdle;
  let finishLocate;
  const nativeIdle = new Promise((resolve) => { finishIdle = resolve; });
  const recenter = new Promise((resolve) => { finishLocate = resolve; });
  const interaction = createLocateInteraction(() => nativeIdle, ({ resetOrientation }) => resetOrientation ? recenter : true);

  assert.equal(interaction.render().locate.mode, 'browse');
  const centered = await interaction.pressLocate();
  assert.equal(centered.locate.mode, 'centered');
  assert.equal(centered.buildings.enabled, false);
  assert.deepEqual(interaction.calls, [['recenter', false]]);

  const following = await interaction.pressLocate();
  assert.equal(following.locate.mode, 'following');
  assert.equal(following.buildings.enabled, true);
  assert.equal(following.map.show3DBuildings, true);
  assert.deepEqual(interaction.calls[1], [
    'follow', { kind: 'followPuck', options: { bearing: 'heading', pitch: 45, zoom: 16 } }, { kind: 'default', maxDurationMs: 500 },
  ]);

  const releasing = await interaction.pressLocate();
  assert.equal(releasing.locate.mode, 'following');
  assert.deepEqual(interaction.calls.slice(2), [['idle']]);
  finishIdle();
  await setImmediate();
  assert.deepEqual(interaction.calls.slice(2), [['idle'], ['recenter', true]]);
  assert.equal(interaction.render().locate.mode, 'following');
  finishLocate(true);
  await setImmediate();
  const reset = interaction.render();
  assert.equal(reset.locate.mode, 'centered');
  assert.equal(reset.buildings.enabled, false);
  assert.equal(reset.map.show3DBuildings, false);
  assert.equal((await interaction.pressLocate()).locate.mode, 'following');
});

test('an unavailable location after turning off follow leaves the button ready to retry the reset', async () => {
  let resetAttempts = 0;
  const interaction = createLocateInteraction(undefined, ({ resetOrientation }) => !resetOrientation || ++resetAttempts > 1);
  await interaction.pressLocate();
  await interaction.pressLocate();

  const failed = await interaction.pressLocate();
  assert.equal(failed.locate.mode, 'browse');
  assert.equal(failed.buildings.enabled, true);

  const retry = await interaction.pressLocate();
  assert.deepEqual(interaction.calls.slice(2), [['idle'], ['recenter', true], ['recenter', true]]);
  assert.equal(retry.locate.mode, 'centered');
  assert.equal(retry.buildings.enabled, false);
});

test('dragging during an explicit reset cancels it and restores the ordinary locate button', async () => {
  let finishLocate;
  const recenter = new Promise((resolve) => { finishLocate = resolve; });
  const interaction = createLocateInteraction(undefined, ({ resetOrientation }) => resetOrientation ? recenter : true);
  await interaction.pressLocate();
  await interaction.pressLocate();
  const resetting = await interaction.pressLocate();

  resetting.map.onCameraGestureStart();
  assert.equal(interaction.render().locate.mode, 'browse');
  finishLocate(true);
  await setImmediate();

  const browsing = interaction.render();
  assert.equal(browsing.locate.mode, 'browse');
  assert.equal(browsing.buildings.enabled, true);
});

test('a home map gesture leaves the 3D view in place until the next locate', async () => {
  const interaction = createLocateInteraction();
  await interaction.pressLocate();
  const following = await interaction.pressLocate();
  following.map.onCameraGestureStart();
  await setImmediate();

  const browsing = interaction.render();
  assert.deepEqual(interaction.calls.slice(2), [['idle']]);
  assert.equal(browsing.locate.mode, 'browse');
  assert.equal(browsing.buildings.enabled, true);
  assert.equal(browsing.map.show3DBuildings, true);

  const centered = await interaction.pressLocate();
  assert.deepEqual(interaction.calls.slice(2), [['idle'], ['recenter', true]]);
  assert.equal(centered.locate.mode, 'centered');
  assert.equal(centered.buildings.enabled, false);
  assert.equal(centered.map.show3DBuildings, false);
});

test('a direct marker tap checks the popup against home controls without a second selection or a zoom change', async () => {
  const h = createInteraction({ bangumis: [{ id: 10, points: [item.point] }] });
  const commands = [];
  h.map.props.ref({ setCamera: command => commands.push(command) });
  const tree = h.rerender();
  const layout = (node, x, y, width, height) =>
    node.props.onLayout({ nativeEvent: { layout: { x, y, width, height } } });
  layout(tree, 0, 0, 390, 840);
  layout(find(tree, 'View', props => props.position === 'absolute'), 0, 7, 390, 93);
  layout(find(tree, 'YStack', props => props.t !== undefined), 339, 156, 44, 91);
  layout(find(tree, 'YStack', props => props.b !== undefined), 339, 535, 44, 91);
  find(tree, '@/components/map/map-viewport-photos').props.onLayoutChange(null);
  h.browse.getState().selectMapPoint(homePoint);
  const map = () => find(h.rerender(), '@/components/map/map-container').props;
  const before = map();
  assert.equal(before.visibilityObstaclesReady, true);
  assert.deepEqual(structuredClone(before.visibilityObstacles), [
    { x: 0, y: 0, width: 390, height: 100 },
    { x: 339, y: 100, width: 44, height: 147 },
    { x: 339, y: 535, width: 44, height: 91 },
    { x: 0, y: 764, width: 390, height: 76 },
  ]);
  await before.onBrowsePointPress(homePoint);
  const first = map().visibilityRequest;
  assert.equal(first.pointId, homePoint.pointId);
  assert.equal(first.bangumiId, homePoint.bangumiId);
  assert.equal(first.interruptCamera, false);
  before.onCameraAnimationStart(500);
  await before.onBrowsePointPress(homePoint);
  const second = map().visibilityRequest;
  assert.ok(second.id > first.id);
  assert.equal(second.interruptCamera, true);
  assert.equal(h.browse.getState().selectedMapPoint, homePoint);
  assert.deepEqual(commands, []);
});

test('a photo click while the camera is stationary selects without moving the camera', () => {
  const { browse, filter, map, select, localUpdates, events } = createInteraction();
  browse.getState().openBangumiDetails(10);
  browse.getState().activateBangumiDetailsMap(10);
  browse.getState().openNearbyMapLocation([35, 139]);
  filter.getState().toggleBangumi(10);
  filter.getState().toggleBangumi(20);
  const originalFilter = filter.getState();
  const cameraCommands = [];
  map.props.ref({
    flyTo: (...args) => cameraCommands.push(['flyTo', ...args]),
    setCamera: (...args) => cameraCommands.push(['setCamera', ...args]),
  });
  localUpdates.length = 0;
  const changes = [];
  browse.subscribe((state) => { events.push('select'); changes.push(state); });

  select(item);

  const state = browse.getState();
  assert.deepEqual({ ...state.selectedMapPoint }, { bangumiId: 10, pointId: 'photo' });
  assert.equal(state.nearbyMapLocation, null);
  assert.equal(state.openedBangumiDetailsId, 10);
  assert.equal(state.filteredBangumiId, 10);
  assert.equal(state.mapCameraRequest, null, 'no parent request/acknowledgement round trip');
  assert.equal(filter.getState(), originalFilter);
  assert.equal(changes.length, 1);
  assert.equal(localUpdates.length, 1);
  assert.deepEqual(events, ['cancel-locate', 'select']);
  assert.deepEqual(
    { id: localUpdates[0].id, bangumiId: localUpdates[0].bangumiId, pointId: localUpdates[0].pointId },
    { id: 1, bangumiId: 10, pointId: 'photo' },
  );
  assert.notEqual(localUpdates[0].interruptCamera, true);
  assert.deepEqual(cameraCommands, []);

  browse.getState().focusPointFromNearby({ bangumiId: 10, pointId: 'previous' });
  assert.ok(browse.getState().mapCameraRequest);
  select(item);
  assert.equal(browse.getState().mapCameraRequest, null, 'selection supersedes any pending point fly-to');
  assert.equal(cameraCommands.length, 0, 'a pending, undispatched request is cancelled without a camera move');
  assert.deepEqual(
    { id: localUpdates[1].id, bangumiId: localUpdates[1].bangumiId, pointId: localUpdates[1].pointId },
    { id: 2, bangumiId: 10, pointId: 'photo' },
    'reselecting creates a fresh visibility request',
  );
});

test('a detached camera still cancels pending locate, selects the photo and requests visibility', () => {
  const { browse, map, select, localUpdates, events } = createInteraction();
  map.props.onCameraAnimationStart(1500);
  assert.doesNotThrow(() => select(item));
  assert.deepEqual(events, ['cancel-locate']);
  assert.deepEqual({ ...browse.getState().selectedMapPoint }, { bangumiId: 10, pointId: 'photo' });
  assert.equal(browse.getState().mapCameraRequest, null);
  assert.deepEqual(
    { id: localUpdates[0].id, bangumiId: localUpdates[0].bangumiId, pointId: localUpdates[0].pointId },
    { id: 1, bangumiId: 10, pointId: 'photo' },
  );
});

// This checks command ordering, not actual cancellation in the native SDK.
test('a photo click during camera movement redirects the flight to that photo', () => {
  const { browse, map, select, events, localUpdates } = createInteraction();
  const commands = [];
  map.props.ref({
    setCamera: (command) => {
      events.push('fly');
      commands.push({ ...command, centerCoordinate: Array.from(command.centerCoordinate) });
    },
  });
  map.props.onCameraAnimationStart(1500);
  browse.subscribe(() => events.push('select'));
  select(item);
  assert.deepEqual(events, ['cancel-locate', 'fly', 'select']);
  assert.deepEqual(commands, [{ centerCoordinate: [139.8, 35.7], zoomLevel: 22, animationMode: 'flyTo', animationDuration: 1000 }]);
  const request = localUpdates.at(-1);
  assert.equal(request.interruptCamera, true);
  assert.equal(request.cameraAnimationEndTime, 2000);
  assert.deepEqual({ ...browse.getState().selectedMapPoint }, { bangumiId: 10, pointId: 'photo' });
  assert.equal(browse.getState().mapCameraRequest, null);
});

test('selecting a photo during a 3D building transition redirects its camera movement', () => {
  const { browse, map, buildingSwitch, select } = createInteraction();
  const commands = [];
  map.props.ref({
    setCamera: (command) => commands.push({ ...command,
      ...(command.centerCoordinate && { centerCoordinate: Array.from(command.centerCoordinate) }) }),
  });
  buildingSwitch.props.onChange(true);
  select(item);
  assert.deepEqual(commands, [
    { pitch: 45, animationDuration: 500, animationMode: 'easeTo' },
    { centerCoordinate: [139.8, 35.7], zoomLevel: 22, pitch: 45, animationMode: 'flyTo', animationDuration: 1000 },
  ]);
  assert.deepEqual({ ...browse.getState().selectedMapPoint }, { bangumiId: 10, pointId: 'photo' });
});

test('selecting a photo redirects the actual random-point camera request', () => {
  const randomPoint = { id: 'random', geo: [35, 139], density: 1 };
  const interaction = createInteraction({ bangumis: [{ id: 10, points: [randomPoint] }] });
  const commands = [];
  interaction.map.props.ref({
    setCamera: (command) => commands.push({ ...command, centerCoordinate: Array.from(command.centerCoordinate) }),
  });
  let tree = interaction.rerender();
  interaction.runEffects();
  const randomButton = findComponent(tree, 'RandomPointButton');
  assert.ok(randomButton);
  randomButton.props.onPress();
  tree = interaction.rerender();
  interaction.runEffects();
  const gallery = find(tree, '@/components/map/map-viewport-photos');
  gallery.props.onSelect(item);

  assert.equal(commands.length, 2);
  assert.equal(commands[0].animationMode, 'flyTo');
  assert.equal(commands[0].animationDuration, 1500);
  assert.deepEqual(commands[0].centerCoordinate, [139, 35]);
  assert.deepEqual(commands[1], { centerCoordinate: [139.8, 35.7], zoomLevel: 22, animationMode: 'flyTo', animationDuration: 1000 });
  assert.deepEqual({ ...interaction.browse.getState().selectedMapPoint }, { bangumiId: 10, pointId: 'photo' });
  assert.equal(interaction.browse.getState().mapCameraRequest, null);
});

test('a completed camera animation does not trigger a new flight on photo selection', () => {
  const { map, select, setNow } = createInteraction();
  const commands = [];
  map.props.ref({ flyTo: (...args) => commands.push(args), setCamera: (...args) => commands.push(args) });
  map.props.onCameraAnimationStart(1500);
  setNow(2501);
  select(item);
  assert.deepEqual(commands, []);
});

test('a user gesture clears the running animation marker', () => {
  const { map, select } = createInteraction();
  const commands = [];
  map.props.ref({ flyTo: (...args) => commands.push(args), setCamera: (...args) => commands.push(args) });
  map.props.onCameraAnimationStart(1500);
  map.props.onCameraGestureStart();
  select(item);
  assert.deepEqual(commands, []);
});

test('rapidly selecting different photos redirects to the latest selection', () => {
  const { browse, map, select, localUpdates } = createInteraction();
  const commands = [];
  map.props.ref({ setCamera: (command) => commands.push({ ...command, centerCoordinate: Array.from(command.centerCoordinate) }) });
  map.props.onCameraAnimationStart(1500);
  localUpdates.length = 0;
  select(item);
  const other = { bangumi: { id: 20 }, point: { id: 'next', geo: [36, 140], density: 1 } };
  select(other);
  assert.deepEqual(commands, [
    { centerCoordinate: [139.8, 35.7], zoomLevel: 22, animationMode: 'flyTo', animationDuration: 1000 },
    { centerCoordinate: [140, 36], zoomLevel: 22, animationMode: 'flyTo', animationDuration: 1000 },
  ]);
  assert.deepEqual({ ...browse.getState().selectedMapPoint }, { bangumiId: 20, pointId: 'next' });
  assert.deepEqual(localUpdates.map(({ id, bangumiId, pointId }) => ({ id, bangumiId, pointId })), [
    { id: 1, bangumiId: 10, pointId: 'photo' },
    { id: 2, bangumiId: 20, pointId: 'next' },
  ]);
});

test('redirected photo flights use the existing density-based zoom rule', () => {
  const cases = [
    [undefined, 15], [65, 15], [64, 16], [32, 17], [16, 18],
    [8, 19], [4, 20], [2, 21], [1, 22],
  ];
  for (const [density, expectedZoom] of cases) {
    const { map, select } = createInteraction();
    const commands = [];
    map.props.ref({ setCamera: (command) => commands.push(command) });
    map.props.onCameraAnimationStart(1500);
    select({ ...item, point: { ...item.point, density } });
    assert.equal(commands.length, 1);
    assert.equal(commands[0].zoomLevel, expectedZoom, `density ${density}`);
    assert.equal(commands[0].animationMode, 'flyTo');
  }
});
