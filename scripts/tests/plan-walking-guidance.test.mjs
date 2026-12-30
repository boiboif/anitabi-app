import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import zh from '../../src/i18n/translations/zh.ts';
import en from '../../src/i18n/translations/en.ts';
import ja from '../../src/i18n/translations/ja.ts';
import * as walkingCamera from '../../src/utils/walking-camera.ts';

const compile = (name) =>
  ts.transpileModule(
    readFileSync(new URL(`../../src/components/walking/walking-${name}.tsx`, import.meta.url), 'utf8'),
    { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } },
  ).outputText;
const preview = compile('preview');
const live = compile('guidance');
const layer = compile('layer');
const route = {
  steps: [
    { type: 'depart', distance: 175, instruction: '向西步行' },
    { type: 'turn', modifier: 'left', distance: 34, instruction: '左转进入小路' },
    { type: 'turn', modifier: 'right', distance: 125, instruction: '右转上桥' },
    { type: 'arrive', distance: 0, instruction: '已抵达目的地' },
  ],
  distance: 334,
  duration: 315,
};
const progress = {
  timestamp: new Date(2026, 11, 30, 23, 58).getTime(),
  nextStepIndex: 1,
  distanceToStep: 60,
  remainingDuration: 240,
  remainingDistance: 219,
  fraction: 0.35,
};
const point = { image: 'original.jpg' };
const jsx = (type, props) => ({ type, props });
const component = (name) => ({ __esModule: true, default: name });

function render(state, options = {}, locale = zh) {
  const t = (key, params) => locale[key].replace(/\{\{(\w+)\}\}/g, (_, name) => params[name]);
  const cleanups = [];
  const modules = {
    react: {
      useState: (initial) => [initial ?? options.heading],
      useEffect: (effect) => cleanups.push(effect()),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-i18next': { useTranslation: () => ({ t, i18n: {} }) },
    'react-native': { ActivityIndicator: 'Spinner', useWindowDimensions: () => ({ height: 780 }) },
    'react-native-svg': { Svg: 'Svg', Path: 'Path' },
    tamagui: {
      XStack: 'XStack',
      YStack: 'YStack',
      View: 'View',
      Text: 'Text',
      useTheme: () => ({ primary: { val: 'pink' } }),
    },
    '@/components/icons': { Flag: 'Flag', AlertCircle: 'AlertCircle' },
    '@/components/ui/strict-button': { StrictButton: 'Button' },
    '@/components/point/point-image': component('PointImage'),
    '@/components/point/walk-icon': component('WalkIcon'),
    '@/components/point/point-navigation-button': component('External'),
    '@/lib/localized-data': { getBangumiTitle: (work) => work.title },
    '@/services/walking-directions': { WALKING_LIMIT_KM: 10 },
    '@/services/walking-heading': { watchWalkingHeading: options.watchHeading ?? (() => () => {}) },
    '@/utils/walking-camera': walkingCamera,
    '@rnmapbox/maps': {
      Images: 'Images',
      Image: 'MapImage',
      ShapeSource: 'Source',
      CircleLayer: 'Circle',
      LineLayer: 'Line',
      SymbolLayer: 'Symbol',
      MarkerView: 'Marker',
    },
  };
  const load = (source) => {
    const exports = {};
    vm.runInNewContext(source, { exports, require: (name) => modules[name] ?? {} });
    return exports;
  };
  modules['@/components/walking/walking-preview'] = load(preview);
  const overlay = options.layer
    ? load(layer)
    : options.preview
      ? modules['@/components/walking/walking-preview']
      : load(live);
  const view = overlay.default({
    guidance: { status: 'active', route, progress, ...state },
    resolved: { point, planIndex: 2, bangumi: { title: '你的名字。' } },
    title: '须贺神社',
    insets: { top: 20, left: 0, right: 0 },
    bottom: 24,
    following: true,
    ...options,
  });
  const nodes = [];
  function visit(element) {
    if (Array.isArray(element)) return element.forEach(visit);
    if (typeof element?.type === 'function') return visit(element.type(element.props));
    if (!element?.props) return;
    nodes.push(element);
    visit(element.props.children);
  }
  visit(view);
  return {
    unmount: () => cleanups.forEach((cleanup) => cleanup()),
    text: nodes
      .filter((n) => n.type === 'Text')
      .map((n) => [n.props.children].flat().join(''))
      .join('|'),
    button: (name) =>
      nodes.find((n) => n.type === 'Button' && [n.props.children, n.props['aria-label']].includes(name))?.props,
    buttonRow: (name) =>
      nodes.find(
        (n) =>
          n.type === 'XStack' &&
          [n.props.children].flat().some((child) => child?.type === 'Button' && child.props.children === name),
      ),
    find: (name) => nodes.find((n) => n.type === name)?.props,
    markers: nodes.filter((n) => n.type === 'Marker').map((n) => n.props.coordinate),
    byId: (id) => nodes.find((n) => n.props.id === id)?.props,
  };
}

test('the route splits at the projected fix, with no stale preview step or arrows during an interruption', () => {
  const coordinates = [
    [139.001, 35],
    [139.002, 35],
    [139.002, 35.002],
  ];
  const road = { coordinates, steps: route.steps.map((step, i) => ({ ...step, coordinates: [coordinates[i]] })) };
  const original = [139.002, 35.0025];
  const position = [139.0015, 35];
  const state = {
    route: road,
    position,
    progress: { ...progress, coordinate: position, bearing: 90, segmentIndex: 0, offset: 45 },
  };
  const options = {
    layer: true,
    heading: { degrees: 311, accuracy: 3 },
    preview: { phase: 'ready', route: road, origin: coordinates[0], destination: original, stepIndex: 1 },
  };
  const map = render(state, options);
  assert.deepEqual([...map.byId('walk-completed').shape.coordinates], [coordinates[0], position]);
  assert.deepEqual([...map.byId('walk-route').shape.coordinates], [position, ...coordinates.slice(1)]);
  assert.equal(map.byId('walk-line').style.lineColor, 'pink');
  assert.equal(map.byId('walk-step'), undefined);
  const beam = map.byId('walk-direction').style;
  assert.equal(beam.iconRotate, 311, 'the phone faces northwest while the walker travels east');
  assert.equal(beam.iconRotationAlignment, 'map');
  assert.equal(beam.iconKeepUpright, false);
  assert.equal(beam.iconImage, 'walk-beam-3');
  assert.equal(map.find('Images').children.length, 3);
  assert.equal(map.byId('walk-turn').shape.coordinates, coordinates[1]);
  assert.equal(map.byId('walk-turn-dot').aboveLayerID, 'walk-arrows');
  assert.equal(map.find('Marker').coordinate, original);
  for (const status of ['weak', 'error', 'rerouting', 'arrived']) {
    const idle = render({ ...state, status }, options);
    assert.equal(idle.byId('walk-arrows').style.visibility, 'none');
    assert.equal(idle.byId('walk-turn'), undefined);
    assert.equal(idle.byId('walk-completed'), undefined);
    assert.equal(idle.find('Marker').coordinate, original);
  }
});

test('only the approach to the walkable start joins the live fix and the route with a dashed guide', () => {
  const origin = [139, 35];
  const position = [139.0001, 35];
  const start = [139.0004, 35];
  const destination = [139.002, 35];
  const road = { coordinates: [start, destination], steps: [route.steps[0], route.steps.at(-1)] };
  const preview = { phase: 'ready', route: road, origin, destination, stepIndex: null };
  const options = { layer: true, preview, heading: { degrees: 0, accuracy: 1 } };
  const before = render({}, { ...options, guidance: undefined });
  assert.deepEqual(before.markers, [origin, destination]);
  assert.equal(before.byId('walk-approach'), undefined);
  const state = { route: road, status: 'approachingStart', position, distanceToStart: 30, progress: undefined };
  const loading = render(state, { layer: true, preview: { phase: 'loading' } });
  assert.equal(loading.byId('walk-route'), undefined);
  assert.deepEqual(loading.markers, []);
  const approach = render(state, options);
  assert.deepEqual(approach.markers, [start, destination]);
  assert.equal(approach.byId('walk-position').shape.coordinates, position);
  assert.equal(approach.byId('walk-position-dot').style.circleColor, '#1677ff');
  assert.equal(approach.byId('walk-position-dot').style.circleRadius, 10);
  assert.equal(approach.byId('walk-position-dot').style.circleStrokeWidth, 2);
  assert.equal(approach.byId('walk-accuracy-ring').style.circleRadius, 18);
  assert.equal(approach.byId('walk-direction').style.visibility, 'visible');
  assert.equal(approach.byId('walk-direction').style.iconRotate, 0);
  assert.equal(approach.byId('walk-direction').style.iconImage, 'walk-beam-1');
  assert.deepEqual([...approach.byId('walk-approach').shape.coordinates], [position, start]);
  assert.ok(approach.byId('walk-approach-line').style.lineDasharray.length);
  assert.equal(approach.byId('walk-route').shape.coordinates, road.coordinates);
  assert.equal(approach.byId('walk-line').style.lineColor, 'pink');
  assert.equal(approach.byId('walk-arrows').style.visibility, 'visible');
  assert.equal(approach.byId('walk-turn'), undefined);
  assert.equal(approach.byId('walk-completed'), undefined);
  for (const status of ['locating', 'weak', 'arrived']) {
    const paused = render({ ...state, status, position: undefined }, options);
    assert.equal(paused.byId('walk-approach'), undefined);
    assert.equal(paused.byId('walk-position'), undefined);
    assert.deepEqual(paused.markers, [destination]);
  }
  const active = render(
    { route: road, position: start, progress: { ...progress, coordinate: start, bearing: 90, segmentIndex: 0 } },
    options,
  );
  assert.equal(active.byId('walk-approach'), undefined);
  assert.deepEqual(active.markers, [destination]);
  assert.equal(active.byId('walk-direction').style.visibility, 'visible');
});

test('the heading beam follows the live dot through rerouting and never invents a compass direction', () => {
  const position = [139, 35];
  const destination = [139, 35.001];
  const road = { coordinates: [position, destination], steps: [route.steps[0], route.steps.at(-1)] };
  const preview = { phase: 'ready', route: road, origin: position, destination, stepIndex: null };
  let watching = 0;
  const options = {
    layer: true,
    preview,
    watchHeading: () => {
      watching++;
      return () => watching--;
    },
  };
  const state = { route: road, position, progress: undefined, status: 'rerouting' };
  const noCompass = render(state, options);
  assert.ok(noCompass.byId('walk-position-dot'));
  assert.equal(noCompass.byId('walk-direction').style.visibility, 'none');
  assert.equal(watching, 1);
  noCompass.unmount();
  const heading = { degrees: 225, accuracy: 2 };
  for (const sample of [state, { ...state, status: 'active', progress: { approachingDestination: true } }]) {
    const map = render(sample, { ...options, heading });
    assert.equal(watching, 1);
    assert.equal(map.byId('walk-direction').style.iconRotate, 225);
    assert.equal(map.byId('walk-direction').style.visibility, 'visible');
    map.unmount();
  }
  for (const guidance of [undefined, { ...state, status: 'arrived' }, { ...state, position: undefined }]) {
    assert.equal(render({}, { ...options, guidance }).byId('walk-direction'), undefined);
    assert.equal(watching, 0);
  }
});

test('the starting cue gives a straight-line distance without promising a path, turns or ETA', () => {
  const state = { status: 'approachingStart', distanceToStart: 29.7, progress: undefined };
  const options = { resolved: { point, bangumi: { title: '你的名字。' } } };
  const home = render(state, options);
  assert.match(home.text, /请前往路线起点\|直线距离约 30 米，虚线仅指示方向/);
  assert.doesNotMatch(home.text, /第 .* 站|·|随后|分钟|00:02|左转/);
  assert.ok(home.find('WalkIcon'));
  assert.equal(home.find('Spinner'), undefined);
  assert.ok(home.button('全览'));
  assert.ok(home.button('结束'));
  assert.match(render(state).text, /· 第 3 站/);
  assert.match(render(state, options, en).text, /About 30 m in a straight line/);
  assert.match(render(state, options, ja).text, /直線距離は約30 m/);
  assert.doesNotMatch(render({ ...state, distanceToStart: undefined }).text, /NaN|undefined/);
  for (const status of ['locating', 'weak', 'active']) {
    assert.doesNotMatch(render({ status, distanceToStart: 30 }).text, /路线起点|虚线/);
  }
});

test('only a ready preview exposes the start button, including when inspecting a turn', () => {
  let starts = 0;
  const onStart = () => starts++;
  for (const preview of [{ phase: 'loading' }, { phase: 'error', error: 'network' }]) {
    assert.equal(render({}, { preview, onStart }).button(zh['walking.start']), undefined);
  }
  const ready = render({}, { preview: { phase: 'ready', route, stepIndex: 1 }, onStart });
  ready.button(zh['walking.start']).onPress();
  assert.equal(starts, 1);
});

test('preview and live guidance show the work but reserve station numbers for plan maps', () => {
  const destination = { point, bangumi: { title: '你的名字。' } };
  for (const preview of [undefined, { phase: 'ready', route, stepIndex: null }]) {
    const home = render({}, { preview, resolved: destination });
    assert.match(home.text, /须贺神社\|你的名字。/);
    assert.doesNotMatch(home.text, /·|第 .* 站|NaN/);
    const first = render({}, { preview, resolved: { ...destination, planIndex: 0 } });
    assert.match(first.text, /你的名字。\|· 第 1 站/);
  }
  const arrived = render({ status: 'arrived' }, { resolved: destination });
  assert.ok(arrived.button(zh['walking.homeBack']));
  assert.equal(arrived.button(zh['walking.back']), undefined);
});

test('overview and recenter inherit the map surface instead of the default Button subtheme', () => {
  for (const following of [true, false]) {
    const control = render({}, { following }).button(zh[following ? 'walking.overview' : 'walking.resume']);
    assert.equal(control.theme, null);
    assert.equal(control.bg, 'background');
  }
});

test('the next maneuver counts down from the walker, the following one from the first turn', () => {
  const screen = render();
  assert.match(screen.text, /60 米后左转\|左转进入小路\|随后\|34 米后右转/);
  assert.match(screen.text, /须贺神社\|你的名字。\|· 第 3 站/);
  assert.match(screen.text, /4 分钟\|219 米\|00:02 到达/);
  assert.match(render({}, {}, en).text, /Turn left in 60 m/);
  assert.match(render({}, {}, ja).text, /60 m先で左折/);
  const actions = [];
  const panned = render(
    { progress: { ...progress, distanceToStep: 3 } },
    {
      following: false,
      onResume: () => actions.push('resume'),
      onEnd: () => actions.push('end'),
    },
  );
  assert.match(panned.text, /现在左转/);
  panned.button('恢复跟随').onPress();
  panned.button('结束').onPress();
  assert.deepEqual(actions, ['resume', 'end']);
});

test('a stale match cannot expose turn instructions, trip progress or ETA during interruptions', () => {
  for (const status of ['locating', 'weak', 'rerouting', 'error']) {
    const screen = render({ status, error: 'network' });
    assert.doesNotMatch(screen.text, /左转|右转|分钟|219 米|00:02/);
    assert.ok(screen.button('结束'));
    assert.equal(screen.find('External'), undefined);
  }
  const failure = render({ status: 'error', error: 'permission' });
  assert.ok(failure.button(zh.planDistanceOpenSettings));
  assert.ok(failure.button(zh.retry));
  assert.equal(failure.find('External'), undefined);
});

test('external navigation remains available on preview errors only, not after starting guidance', () => {
  const preview = render({}, { preview: { phase: 'error', error: 'network' } });
  assert.equal(preview.find('External').point, point);
  for (const error of ['network', 'offRoute', 'tooFar']) {
    const paused = render({ status: 'error', error });
    assert.equal(paused.find('External'), undefined);
    assert.ok(paused.button(zh.retry));
    assert.ok(paused.button(zh['walking.end']));
  }
});

test('paused guidance groups end and retry at the same height and keeps each action independent', () => {
  const actions = [];
  const paused = render(
    { status: 'error', error: 'offRoute' },
    { onEnd: () => actions.push('end'), onRetry: () => actions.push('retry') },
  );
  const end = paused.button(zh['walking.end']);
  const retry = paused.button(zh.retry);
  const row = paused.buttonRow(zh.retry);
  assert.ok(row);
  assert.equal(paused.buttonRow(zh['walking.end']), row);
  assert.equal(end.size, retry.size);
  retry.onPress();
  end.onPress();
  assert.deepEqual(actions, ['retry', 'end']);
});

test('the road endpoint cannot declare arrival and the final card uses the original photo', () => {
  const finalStep = render({ progress: { ...progress, nextStepIndex: 3 } });
  assert.match(finalStep.text, /到达路线终点/);
  assert.doesNotMatch(finalStep.text, /已抵达目的地|随后/);
  const roadEnd = render({ progress: { ...progress, approachingDestination: true } });
  assert.match(roadEnd.text, /直线约 219 米/);
  assert.doesNotMatch(roadEnd.text, /已到达附近|00:02/);
  assert.equal(roadEnd.button(zh.compareShot), undefined);
  const actions = [];
  const arrived = render(
    { status: 'arrived' },
    {
      onCamera: () => actions.push('camera'),
      onClose: () => actions.push('close'),
    },
  );
  assert.match(arrived.text, /须贺神社\|已到达附近/);
  assert.equal(arrived.find('PointImage').image, point.image);
  assert.equal(arrived.button('结束'), undefined);
  arrived.button(zh.compareShot).onPress();
  arrived.button(zh['walking.back']).onPress();
  assert.deepEqual(actions, ['camera', 'close']);
});
