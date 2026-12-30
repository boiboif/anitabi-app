import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { isValidGeo } from '../../src/lib/pilgrimage-navigation.ts';
import * as constants from '../../src/lib/constants.ts';
import * as uiSizes from '../../src/lib/ui-sizes.ts';
import { getWalkingCamera } from '../../src/utils/walking-camera.ts';

const source = readFileSync(new URL('../../src/app/plans/[planId]/map.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const previewSource = readFileSync(new URL('../../src/hooks/use-walking-preview.ts', import.meta.url), 'utf8');
const previewCompiled = ts.transpileModule(previewSource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const overlaySource = readFileSync(new URL('../../src/components/plan/plan-walking-preview.tsx', import.meta.url), 'utf8');
const overlayCompiled = ts.transpileModule(overlaySource, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const point = (id, geo) => ({ id, geo, density: 1 });
const works = [
  { id: 1, points: [point('a', [35, 139]), point('outside-plan', [35, 139])] },
  { id: 2, points: [point('b', [36, 140])] },
];
const plan = { id: 'plan', items: [
  { key: '1:a', bangumiId: 1, pointId: 'a', completed: false },
  { key: '2:b', bangumiId: 2, pointId: 'b', completed: false },
] };
const location = (id = 1) => ({ id, geo: [35.5, 139.5], place: { name: `Place ${id}` } });
const plain = (value) => JSON.parse(JSON.stringify(value));

class WalkingRouteError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function find(root, type) {
  if (!root || typeof root !== 'object') return null;
  if (root.type === type || (typeof root.type === 'function' && root.type.name === type)) return root;
  for (const child of [root.props?.children].flat(Infinity)) {
    const result = find(child, type);
    if (result) return result;
  }
  return null;
}

function createHarness(params = {}, options = {}) {
  const slots = [];
  const cameraCalls = [];
  const requests = [];
  const effects = [];
  let back;
  let focused = true;
  const data = { data: { bangumis: works } };
  let cursor = 0;
  let tree;
  const sameDeps = (a, b) => a?.length === b?.length && a.every((value, index) => Object.is(value, b[index]));
  const react = {
    useState(initial) {
      const index = cursor++;
      const slot = slots[index] ??= { value: typeof initial === 'function' ? initial() : initial };
      slot.set ??= (next) => { slot.value = typeof next === 'function' ? next(slot.value) : next; };
      return [slot.value, slot.set];
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useMemo(calculate, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: calculate(), deps };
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
  const component = (name) => ({ __esModule: true, default: name });
  const modules = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-i18next': { useTranslation: () => ({
      t: (key, params) => key === 'walking.tooFar' ? `${key} ${params.limit}` : key,
      i18n: { resolvedLanguage: 'ja' },
    }) },
    'react-native': { Pressable: 'Pressable', FlatList: 'FlatList', useWindowDimensions: () => ({ width: 390, height: 780 }) },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 20, bottom: 10, left: 0, right: 0 }) },
    tamagui: { View: 'View', XStack: 'XStack', YStack: 'YStack', Text: 'Text', useTheme: () => ({ primary: { val: 'pink' } }) },
    'expo-router': {
      Stack: { Screen: 'Screen' }, useRouter: () => ({ back() {} }), useLocalSearchParams: () => ({ planId: 'plan', ...params }),
      useIsFocused: () => focused,
      usePreventRemove: (active, close) => { back = active ? close : undefined; },
    },
    '@/components/icons': { ArrowLeft: 'ArrowLeft', List: 'List', ScanLine: 'ScanLine', ChevronDown: 'Down', ChevronUp: 'Up' },
    '@/hooks/use-map-locate': { useMapLocate: (_camera, _animation, requestOnFocus) => {
      assert.equal(requestOnFocus, false);
      return {
        handleLocate() {}, isLocating: false, isLocationPuckActive: true,
        getWalkingOrigin: options.locate ?? (async () => ({ origin: [35.01, 139.01] })),
      };
    } },
    '@/lib/localized-data': { getPointTitle: (point) => point.id, getBangumiTitle: (work) => work.id },
    '@/lib/pilgrimage-navigation': { isValidGeo },
    '@/services/walking-directions': {
      WalkingRouteError,
      WALKING_LIMIT_KM: 10,
      getWalkingRoute: (request) => {
        requests.push(request);
        return options.route?.(request) ?? route;
      },
    },
    '@/utils/walking-camera': { getWalkingCamera },
    '@/components/plan/plan-walking-preview': component('PlanWalkingPreview'),
    '@/components/plan/plan-walking-layer': component('PlanWalkingLayer'),
    '@/components/point/point-image': component('PointImage'),
    '@/components/point/point-navigation-button': component('PointNavigationButton'),
    '@/hooks/use-themed-map-style': { useThemedMapStyle: () => react.useState(0) },
    '@/lib/constants': constants,
    '@/lib/map-camera': { getPointFlyToZoom: () => 18 },
    '@/lib/ui-sizes': uiSizes,
    '@/store/use-plans': { usePlans: (selector) => selector({ plans: [plan], togglePoint() {} }) },
    '@/store/use-map-data': { useMapData: (selector) => selector({ data, progress: null }) },
    '@/utils/bangumi-point-lookup': { createBangumiPointLookup: (bangumis) => (id) => {
      const bangumi = bangumis.find((item) => item.id === id);
      return bangumi ? { bangumi, pointsById: new Map(bangumi.points.map((item) => [item.id, item])) } : undefined;
    } },
    '@/utils/plan-point-membership': { getPlanPointMembership: (items) => JSON.stringify(items.map((item) => [item.bangumiId, item.pointId])) },
    '@/components/ui/strict-button': { StrictButton: 'Button' },
    '@/components/plan/plan-map-point-card': { ...component('PlanMapPointCard'), PLAN_MAP_POINT_CARD_BOTTOM_OFFSET: 24, PLAN_MAP_POINT_CARD_FALLBACK_HEIGHT: 100 },
    '@/components/plan/plan-map-point-list-sheet': component('PlanMapPointListSheet'),
  };
  for (const [path, name] of [
    ['building-3d-switch', 'Building3DSwitch'], ['layer-switch', 'LayerSwitch'], ['loading-badge', 'LoadingBadge'],
    ['locate-button', 'LocateButton'], ['map-container', 'MapContainer'], ['map-control-surface', 'MapControlSurface'],
    ['map-top-bangumi-icons', 'MapTopBangumiIcons'],
    ['point-image-marker-switch', 'PointImageMarkerSwitch'],
  ]) modules[`@/components/map/${path}`] = component(name);
  const hook = {};
  vm.runInNewContext(previewCompiled, { exports: hook, AbortController, require: (name) => modules[name] });
  modules['@/hooks/use-walking-preview'] = hook;
  const overlay = {};
  vm.runInNewContext(overlayCompiled, { exports: overlay, require: (name) => modules[name] ?? {} });
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, require(name) {
    assert.ok(name in modules, `Unexpected import ${name}; the plan route must not import the browse store`);
    return modules[name];
  } });
  const api = {
    cameraCalls,
    requests,
    back: () => back?.(),
    blur: () => { focused = false; api.render(); },
    layout: () => tree.props.onLayout({ nativeEvent: { layout: { width: 390, height: 780 } } }),
    preview: () => find(tree, 'PlanWalkingPreview')?.props,
    backButton: () => find(tree, 'Button').props,
    overlay: () => find(overlay.default(api.preview()), 'YStack'),
    details() {
      const details = find(api.overlay(), 'RouteDetails');
      return details.type(details.props);
    },
    render() {
      cursor = 0;
      tree = module.exports.default();
      api.map().ref({ setCamera: (value) => cameraCalls.push(value), fitBounds() {} });
      for (const run of effects.splice(0)) run();
    },
    map: () => find(tree, 'MapContainer').props,
    planControls: () => find(tree, 'Fragment').props.children.find((child) =>
      child?.type === 'View' && find(child, 'PlanMapPointCard')),
    card: () => find(tree, 'PlanMapPointCard')?.props,
    list: () => find(tree, 'PlanMapPointListSheet').props,
    filter: () => find(tree, 'MapTopBangumiIcons').props.filter,
  };
  api.render();
  return api;
}

test('nearby cards coexist with the selected point until selecting another plan point', () => {
  const h = createHarness({ bangumiId: '1', pointId: 'a' });
  assert.equal(h.card().resolved.point.id, 'a');
  assert.equal(h.map().nearbyLocation, null);
  const selected = h.map().selectedPoint;
  const overlayBottom = h.map().scaleBarPosition.bottom;
  const nearby = location();
  h.map().onNearbyLocationOpen(nearby);
  h.render();
  assert.equal(h.map().selectedPoint, selected);
  assert.equal(h.map().nearbyLocation, nearby);
  assert.equal(h.card().resolved.point.id, 'a');
  assert.equal(h.map().scaleBarPosition.bottom, overlayBottom, 'nearby popup must not change bottom overlay spacing');
  assert.equal(h.cameraCalls.length, 0, 'opening a nearby card does not move the camera');
  h.map().onPointSelect({ bangumiId: 2, pointId: 'b' });
  h.render();
  assert.equal(h.map().nearbyLocation, null, 'selecting a different plan point closes the nearby card');
  assert.equal(h.card().resolved.point.id, 'b');
  h.map().onMapPress();
  h.render();
  assert.equal(h.card().resolved.point.id, 'b');
  assert.equal(h.map().nearbyLocation, null);
  h.map().onNearbyLocationOpen(location(2));
  h.render();
  h.map().onMapPress();
  h.render();
  assert.equal(h.map().nearbyLocation, null);
  assert.equal(h.card().resolved.point.id, 'b');
});

test('plan points and work filters are passed independently; hiding a selected point clears only its selection', () => {
  const h = createHarness({ bangumiId: '1', pointId: 'a' });
  assert.deepEqual(plain(h.map().bangumis.map((work) => [work.id, work.points.map((p) => p.id)])), [[1, ['a']], [2, ['b']]]);
  const nearby = location();
  h.map().onNearbyLocationOpen(nearby);
  h.render();
  h.filter().onToggleBangumi(2);
  h.render();
  assert.deepEqual(plain(h.map().selectedBangumiIds), [2]);
  assert.equal(h.map().selectedPoint, null);
  assert.equal(h.map().nearbyLocation, nearby, 'the work filter retains the independent nearby card');
  h.filter().onToggleBangumi(1);
  h.render();
  assert.equal(h.map().nearbyLocation, nearby);
  assert.deepEqual(plain(h.map().selectedBangumiIds), [2, 1]);
});

test('map point selection preserves the map-tap camera policy and same-point identity', () => {
  const h = createHarness();
  h.map().onViewportChange({ zoom: 19, bounds: { sw: [138, 34], ne: [141, 37] } });
  h.map().onNearbyLocationOpen(location());
  h.render();
  h.map().onPointSelect({ bangumiId: 1, pointId: 'a' });
  h.render();
  const reference = h.map().selectedPoint;
  assert.equal(h.map().nearbyLocation, null, 'selecting an initial plan point closes the nearby card');
  assert.deepEqual(plain(h.cameraCalls[0].centerCoordinate), [139, 35]);
  assert.equal(h.cameraCalls[0].zoomLevel, undefined);
  assert.equal(h.cameraCalls[0].animationDuration, 200);
  assert.equal(h.cameraCalls[0].animationMode, 'easeTo');
  const nearbySamePoint = location(3);
  h.map().onNearbyLocationOpen(nearbySamePoint);
  h.render();
  h.map().onPointSelect({ bangumiId: 1, pointId: 'a' });
  h.render();
  assert.equal(h.map().selectedPoint, reference);
  assert.equal(h.map().nearbyLocation, nearbySamePoint, 'ordinary selection of the current point is not a switch');
  assert.equal(h.cameraCalls.length, 2, 'same-point presses still retain existing camera refocus behavior');
  h.card().onRefocus();
  h.render();
  assert.equal(h.map().nearbyLocation, nearbySamePoint, 'refocusing the current point keeps nearby open');
  h.map().onViewportChange({ zoom: 16, bounds: null });
  h.map().onNearbyLocationOpen(location(2));
  h.render();
  h.map().onPointSelect({ bangumiId: 2, pointId: 'b' });
  assert.equal(h.cameraCalls.at(-1).zoomLevel, 18);
  assert.equal(h.cameraCalls.at(-1).animationDuration, 1000);
});

test('selecting another point from the list closes nearby and preserves camera and filter behavior', () => {
  const h = createHarness({ bangumiId: '2', pointId: 'b' });
  h.filter().onToggleBangumi(2);
  h.render();
  h.map().onViewportChange({ zoom: 19, bounds: { sw: [138, 34], ne: [141, 37] } });
  const nearby = location();
  h.map().onNearbyLocationOpen(nearby);
  h.render();
  h.list().onSelect(h.list().points[0]);
  h.render();
  assert.equal(h.map().nearbyLocation, null);
  assert.equal(h.card().resolved.point.id, 'a');
  assert.deepEqual(plain(h.map().selectedBangumiIds), []);
  assert.equal(h.cameraCalls.at(-1).zoomLevel, undefined);
  assert.equal(h.cameraCalls.at(-1).animationDuration, 200);
});

test('the bottom card previous and next callbacks close nearby when they switch the current point', () => {
  const h = createHarness({ bangumiId: '1', pointId: 'a' });
  h.map().onNearbyLocationOpen(location());
  h.render();
  h.card().onPrevious();
  h.render();
  assert.equal(h.card().resolved.point.id, 'b');
  assert.equal(h.map().nearbyLocation, null);
  h.map().onNearbyLocationOpen(location(2));
  h.render();
  h.card().onNext();
  h.render();
  assert.equal(h.card().resolved.point.id, 'a');
  assert.equal(h.map().nearbyLocation, null);
});

test('selecting the current point from the list does not close nearby', () => {
  const h = createHarness({ bangumiId: '1', pointId: 'a' });
  const nearby = location();
  h.map().onNearbyLocationOpen(nearby);
  h.render();
  h.list().onSelect(h.list().points[0]);
  h.render();
  assert.equal(h.map().nearbyLocation, nearby);
  assert.equal(h.card().resolved.point.id, 'a');
});

test('separate plan screen instances own independent nearby selections', () => {
  const first = createHarness();
  const second = createHarness();
  const open = first.map().onNearbyLocationOpen;
  first.map().onNearbyLocationOpen(location());
  first.render();
  second.render();
  assert.equal(second.map().nearbyLocation, null);
  assert.equal(first.map().onNearbyLocationOpen, open);
  first.map().onMapPress();
  first.render();
  assert.equal(first.map().nearbyLocation, null);
});

const route = {
  duration: 900, distance: 1500,
  coordinates: [[139.01, 35.01], [139.009, 35.01], [139, 35.0002]],
  steps: [
    { type: 'depart', coordinates: [[139.01, 35.01], [139.009, 35.01]] },
    { type: 'arrive', coordinates: [[139, 35.0002], [139, 35.0002]] },
  ],
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const selected = { bangumiId: '1', pointId: 'a' };

test('walking preview fits steps on the plan map and restores the original selection and camera', async () => {
  const h = createHarness(selected);
  h.map().onMapReady();
  h.layout();
  h.map().onNearbyLocationOpen(location());
  h.render();
  const original = { zoom: 17, heading: 75, pitch: 45, center: [139, 35], bounds: null };
  h.map().onViewportChange(original);
  h.map().onMapIdle();
  const card = h.card().resolved;
  const scale = h.map().scaleBarPosition.bottom;
  const before = h.cameraCalls.length;
  assert.equal(h.requests.length, 0);
  h.card().onPreviewWalk();
  h.card().onPreviewWalk();
  h.render();
  assert.equal(h.preview().preview.phase, 'loading');
  assert.equal(h.map().nearbyLocation, null);
  assert.equal(h.map().onNearbyLocationOpen, undefined);
  assert.equal(h.map().onPointSelect, undefined);
  const hidden = h.planControls();
  assert.ok(find(hidden, 'MapTopBangumiIcons'));
  assert.equal(h.card().resolved, card);
  assert.equal(hidden.props.opacity, 0);
  assert.equal(hidden.props.pointerEvents, 'none');
  assert.equal(hidden.props.accessibilityElementsHidden, true);
  assert.equal(hidden.props.importantForAccessibility, 'no-hide-descendants');
  assert.equal(h.map().scaleBarPosition.bottom, scale, 'keep the previous offset until the loading card is measured');
  assert.equal(find(h.overlay(), 'PointImage').props.previewEnabled, false);
  h.preview().onHeightChange(56);
  h.render();
  await tick();
  h.render();
  assert.equal(find(h.overlay(), 'PointImage').props.previewEnabled, true);
  assert.equal(h.cameraCalls.length, before, 'never fit a route to the loading card');
  h.preview().onHeightChange(134);
  h.render();
  assert.equal(h.cameraCalls.length, before + 1);
  assert.equal(h.preview().preview.phase, 'ready');
  assert.equal(h.map().planRouteLayer.props.preview, h.preview().preview);
  assert.deepEqual(plain(h.preview().preview.origin), [139.01, 35.01]);
  assert.deepEqual(plain(h.preview().preview.destination), [139, 35], 'keep the spot distinct from the road end');
  assert.equal(h.requests[0].language, 'ja');
  assert.deepEqual(h.requests[0].destination, [35, 139]);
  const overview = h.cameraCalls.at(-1);
  assert.equal(overview.pitch, 0);
  assert.ok(overview.padding.paddingBottom > 134);
  h.preview().onStep(0);
  h.render();
  assert.ok(h.cameraCalls.at(-1).zoomLevel > overview.zoomLevel);
  const count = h.cameraCalls.length;
  h.map().onViewportChange({ ...original, center: [140, 36] });
  assert.equal(h.map().onCameraChange, undefined, 'route changes do not replace the hidden plan avatars');
  h.render();
  assert.equal(h.cameraCalls.length, count, 'manual pan stays put');
  find(h.overlay(), 'Pressable').props.onPress();
  h.render();
  assert.deepEqual(h.cameraCalls.at(-1), overview);
  h.preview().onHeightChange(345);
  h.render();
  assert.ok(h.cameraCalls.at(-1).padding.paddingBottom > 345);
  assert.equal(h.requests.length, 1);
  h.back();
  h.render();
  assert.equal(h.preview(), undefined);
  assert.equal(h.card().resolved, card);
  assert.equal(h.planControls().props.opacity, 1);
  assert.equal(h.planControls().props.pointerEvents, 'box-none');
  assert.equal(h.planControls().props.accessibilityElementsHidden, false);
  assert.equal(h.planControls().props.importantForAccessibility, 'auto');
  assert.equal(h.map().scaleBarPosition.bottom, scale);
  assert.equal(typeof h.map().onCameraChange, 'function');
  assert.equal(h.card().resolved.point.id, 'a');
  assert.equal(h.card().resolved.item.completed, false);
  assert.equal(h.map().planRouteLayer, undefined);
  assert.deepEqual(h.cameraCalls.at(-1).centerCoordinate, original.center);
  assert.equal(h.cameraCalls.at(-1).heading, 75);
  assert.equal(h.cameraCalls.at(-1).pitch, 45);
});

test('cancelling a location wait prevents a late position from reaching Mapbox', async () => {
  const fix = Promise.withResolvers();
  const h = createHarness(selected, { locate: () => fix.promise });
  h.card().onPreviewWalk();
  h.render();
  const cancel = find(h.overlay(), 'Button');
  assert.equal(cancel.props.children, 'cancel');
  assert.equal(cancel.props.variant, 'quiet');
  cancel.props.onPress();
  h.render();
  fix.resolve({ origin: [35, 139] });
  await tick();
  h.render();
  assert.equal(h.requests.length, 0);
  assert.equal(h.preview(), undefined);
});

test('the map back arrow exits only the preview and the steps action expands and collapses', async () => {
  const h = createHarness(selected);
  h.map().onMapReady();
  h.layout();
  h.render();
  const original = h.backButton();
  h.card().onPreviewWalk();
  await tick();
  h.render();
  assert.equal(h.backButton().icon.type, original.icon.type);
  assert.equal(h.backButton()['aria-label'], 'walking.back');
  const expand = find(h.details(), 'Button');
  assert.equal(expand.props.children, 'walking.steps');
  assert.equal(expand.props.size, 'md');
  expand.props.onPress();
  h.preview().onHeightChange(345);
  h.render();
  const details = h.details();
  const collapse = find(details, 'Button');
  assert.equal(collapse.props.children, 'walking.collapse');
  assert.equal(collapse.props.accessibilityState.expanded, true);
  const list = find(details, 'FlatList');
  list.props.renderItem({ item: route.steps[0], index: 0 }).props.onPress();
  h.render();
  assert.equal(h.preview().preview.stepIndex, 0);
  const focused = h.cameraCalls.length;
  find(h.details(), 'Button').props.onPress();
  h.render();
  assert.equal(h.preview().preview.stepIndex, null);
  assert.equal(find(h.details(), 'FlatList'), null);
  assert.equal(h.cameraCalls.length, focused, 'collapsing waits for the new height before refitting');
  h.preview().onHeightChange(134);
  h.render();
  assert.equal(h.cameraCalls.length, focused + 1);
  assert.ok(h.cameraCalls.at(-1).padding.paddingBottom < 345);
  h.backButton().onPress();
  h.render();
  assert.equal(h.preview(), undefined);
  assert.equal(h.backButton()['aria-label'], original['aria-label']);
  assert.equal(h.card().resolved.point.id, 'a');
  assert.equal(h.requests.length, 1);
});

test('closing a preview opened before the first camera event refocuses the deep-linked point', async () => {
  const h = createHarness(selected);
  h.map().onMapReady();
  h.layout();
  h.card().onPreviewWalk();
  await tick();
  h.render();
  h.preview().onHeightChange(130);
  h.render();
  assert.notDeepEqual(plain(h.cameraCalls.at(-1).centerCoordinate), [139, 35]);
  h.preview().onClose();
  h.render();
  assert.deepEqual(plain(h.cameraCalls.at(-1).centerCoordinate), [139, 35]);
});

async function openAndClosePreview(h) {
  h.card().onPreviewWalk();
  await tick();
  h.render();
  h.preview().onHeightChange(188);
  h.render();
  assert.equal(h.preview().preview.phase, 'ready');
  h.preview().onClose();
  h.render();
  return h.cameraCalls.at(-1);
}

test('a preview during initial focus, point switch or return ignores in-flight camera frames', async () => {
  const h = createHarness(selected);
  h.map().onViewportChange({ zoom: 4.6, center: [135, 34], bounds: null });
  h.map().onMapReady();
  h.layout();
  const beforeFocus = await openAndClosePreview(h);
  assert.deepEqual(plain(beforeFocus.centerCoordinate), [139, 35]);
  const moving = { zoom: 12, center: [139.5, 35.5], bounds: null };
  h.map().onViewportChange(moving);
  const initial = await openAndClosePreview(h);
  assert.deepEqual(plain(initial.centerCoordinate), [139, 35]);
  assert.equal(initial.zoomLevel, 18);

  const second = createHarness(selected, { locate: async () => ({ origin: [36.001, 140.001] }) });
  second.map().onMapReady();
  second.layout();
  second.render();
  second.map().onViewportChange({ ...moving, zoom: 18, center: [139, 35], heading: 75, pitch: 45 });
  second.map().onMapIdle();
  second.card().onNext();
  second.render();
  second.map().onMapIdle(); // A late idle from the previous point must not end the new flight.
  second.map().onViewportChange(moving);
  const switched = await openAndClosePreview(second);
  assert.equal(second.card().resolved.point.id, 'b');
  assert.deepEqual(plain(switched.centerCoordinate), [140, 36]);
  assert.equal(switched.zoomLevel, 18);
  assert.equal(switched.heading, 75);
  assert.equal(switched.pitch, 45);

  second.map().onViewportChange({ ...moving, center: [140.001, 36.001], heading: 0, pitch: 0 });
  assert.deepEqual(await openAndClosePreview(second), switched);
});

test('a manual gesture interrupting point focus preserves the user’s chosen view', async () => {
  const h = createHarness(selected);
  h.map().onMapReady();
  h.layout();
  h.render();
  h.map().onCameraGestureStart();
  const manual = { zoom: 16, center: [139.01, 35.01], heading: 12, pitch: 32, bounds: null };
  h.map().onViewportChange(manual);
  const restored = await openAndClosePreview(h);
  assert.deepEqual(restored.centerCoordinate, manual.center);
  assert.equal(restored.zoomLevel, manual.zoom);
  assert.equal(restored.heading, manual.heading);
  assert.equal(restored.pitch, manual.pitch);
});

test('route fitting clears the measured overview button and the full origin label', async () => {
  const h = createHarness(selected);
  h.map().onMapReady();
  h.layout();
  h.card().onPreviewWalk();
  await tick();
  h.render();
  const overlay = h.overlay();
  assert.equal(overlay.props.b, h.preview().insets.bottom + 24, 'leave the same attribution space as the point card');
  const overview = find(overlay, 'Pressable');
  assert.equal(overview.props.accessibilityLabel, 'walking.overview');
  assert.equal(find(overview, 'MapControlSurface').props.children[0].type, 'ScanLine');
  assert.equal(find(overview, 'Text').props.children, 'walking.overview');
  const touchHeight = constants.MAP_CONTROL_SIZE + 2 * overview.props.hitSlop;
  assert.equal(touchHeight, constants.MAP_CONTROL_TOUCH_SIZE);
  for (const cardHeight of [134, 540]) {
    const height = cardHeight + 10 + touchHeight;
    overlay.props.onLayout({ nativeEvent: { layout: { height } } });
    h.render();
    const { padding } = h.cameraCalls.at(-1);
    assert.ok(padding.paddingBottom >= overlay.props.b + height + 35);
    assert.ok(padding.paddingTop + padding.paddingBottom < 780);
  }
});

test('route fitting accounts for marker labels, tiny arrival steps and longitude wrapping', () => {
  const size = { width: 350, height: 740, top: 32, bottom: 190, left: 0, right: 0 };
  const p = { route, origin: [139.01, 35.01], destination: [139, 35.0002], stepIndex: 1 };
  const arrival = getWalkingCamera(p, size);
  assert.equal(arrival.zoomLevel, 18);
  assert.ok(arrival.padding.paddingLeft >= 72);
  assert.ok(arrival.padding.paddingRight >= 72);
  const wrapped = getWalkingCamera({
    route: { coordinates: [[179.99, 35], [-179.99, 35]] }, origin: [179.99, 35],
    destination: [-179.99, 35], stepIndex: null,
  }, size);
  assert.ok(Math.abs(wrapped.centerCoordinate[0]) > 179);
  assert.ok(wrapped.zoomLevel > 12);
});

test('cancel, target change, and blur drop late directions even if the transport ignores abort', async () => {
  for (const exit of ['cancel', 'switch', 'blur']) {
    const response = Promise.withResolvers();
    const h = createHarness(selected, { route: () => response.promise });
    h.card().onPreviewWalk();
    h.render();
    await tick();
    if (exit === 'cancel') h.preview().onClose();
    if (exit === 'switch') h.list().onSelect(h.list().points[1]);
    if (exit === 'blur') h.blur();
    h.render();
    assert.equal(h.requests[0].signal.aborted, true);
    response.resolve(route);
    await tick();
    h.render();
    assert.equal(h.preview(), undefined);
    assert.equal(h.card().resolved.point.id, exit === 'switch' ? 'b' : 'a');
  }
});

test('permission failure sends no directions request and retry uses the selected destination', async () => {
  let attempts = 0;
  const h = createHarness({ bangumiId: '2', pointId: 'b' }, {
    locate: async () => ++attempts === 1 ? { error: 'permission' } : { origin: [36.01, 140.01] },
  });
  h.card().onPreviewWalk();
  await tick();
  h.render();
  assert.equal(h.preview().preview.error, 'permission');
  assert.equal(h.requests.length, 0);
  await h.preview().onRetry();
  h.render();
  assert.equal(h.preview().preview.phase, 'ready');
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].destination, [36, 140]);
});

test('a placeholder GPS fix can be retried without sending it to Directions', async () => {
  const h = createHarness(selected, { locate: async () => ({ origin: [0, 0] }) });
  h.card().onPreviewWalk();
  await tick();
  h.render();
  assert.equal(h.preview().preview.error, 'unavailable');
  assert.equal(h.requests.length, 0);
});

test('weak positioning offers settings and retry, while an overlong route only offers the external map', async () => {
  let precise = false;
  const h = createHarness(selected, {
    locate: async () => precise ? { origin: [35.01, 139.01] } : { error: 'weakAccuracy' },
    route: async () => { throw new WalkingRouteError('tooFar'); },
  });
  h.card().onPreviewWalk();
  await tick();
  h.render();
  assert.equal(h.requests.length, 0);
  const weak = h.overlay();
  assert.ok(JSON.stringify(weak).includes('walking.weakAccuracy'));
  const buttons = find(weak, 'XStack').props.children.filter((child) => child.type === 'Button');
  assert.deepEqual(Array.from(buttons, (button) => button.props.children), ['planDistanceOpenSettings', 'retry']);
  assert.ok(buttons.every((button) => button.props.size === 'md'));
  assert.equal(find(weak, 'PointNavigationButton').props.point.id, 'a');

  precise = true;
  await buttons[1].props.onPress();
  h.render();
  assert.equal(h.requests.length, 1);
  const far = h.overlay();
  assert.ok(JSON.stringify(far).includes('walking.tooFar 10'));
  assert.equal(find(far, 'Button'), null);
  const external = find(far, 'PointNavigationButton');
  assert.equal(external.props.point.id, 'a');
  external.props.onOpened();
  h.render();
  assert.equal(h.preview(), undefined);
  assert.equal(h.card().resolved.point.id, 'a');
});
