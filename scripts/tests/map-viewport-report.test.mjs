import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

const source = readFileSync(new URL('../../src/components/map/map-container.tsx', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;

// Exercise the real reporting callbacks; native layout and map projection are supplied by the fixture.
function createHarness(platform = 'android', mode = 'plan', watchWalkingHeading) {
  const reports = [];
  const reads = [];
  let pending;
  let report;
  let cleanup;
  let focused = true;
  const states = [];
  let cursor = 0;
  let project = ([x, y]) => [139 + x / 1000, 35 - y / 1000];
  const jsx = (type, props) => ({ type, props });
  const react = {
    forwardRef: (render) => render,
    useCallback: (callback) => callback,
    useEffect: () => {},
    useLayoutEffect: () => {},
    useMemo: (calculate) => calculate(),
    useRef: (current) => ({ current }),
    useState(value) {
      const index = cursor++;
      if (!(index in states)) states[index] = value;
      return [states[index], (next) => { states[index] = next; }];
    },
  };
  const modules = {
    react,
    'react-native': { Platform: { OS: platform } },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'expo-router': {
      useNavigation: () => ({ isFocused: () => focused }),
      useFocusEffect: (callback) => {
        if (focused) cleanup = callback();
      },
    },
    ahooks: {
      useDebounceFn: (callback) => {
        report = callback;
        return {
          run: (next) => {
            pending = next;
          },
          cancel: () => {
            pending = undefined;
          },
        };
      },
    },
    'react-i18next': { useTranslation: () => ({ i18n: { resolvedLanguage: 'zh-CN' } }) },
    '@/i18n': { resolveLanguageTag: () => 'zh-CN' },
    '@/lib/map-styles': { MAP_STYLES: [{ url: 'fixture', key: 'streets' }] },
    '@/services/walking-heading': { watchWalkingHeading },
    '@/store/use-map-browse': { useMapBrowse: (selector) => selector({ filteredBangumiId: null }) },
    '@/store/use-map-bangumi-filter': { useMapBangumiFilter: (selector) => selector({ selectedBangumiIds: [] }) },
    tamagui: { YStack: 'YStack', useTheme: () => ({ primary: { val: '#000' } }) },
    '@/components/map/map-marker-selection': { MapMarkerSelectionContext: { Provider: 'Provider' } },
    '@rnmapbox/maps': {
      MapView: 'MapView',
      Camera: 'Camera',
      LocationPuck: 'LocationPuck',
      CustomLocationProvider: 'CustomLocationProvider',
      Viewport: 'Viewport',
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(compiled, { module, exports: module.exports, require: (name) => modules[name] ?? {} });
  function render(props = {}) {
    cursor = 0;
    return module.exports.default({
      insets: { top: 0, bottom: 0, left: 0, right: 0 },
      bangumis: [],
      styleIndex: 0,
      mode,
      locationViewportRef: mode === 'plan' ? undefined : { current: null },
      onCameraChange: (next) => reports.push(next),
      ...props,
    }).props.children;
  }
  const map = render();
  assert.equal(map.type, 'MapView');
  map.props.ref.current = {
    getCoordinateFromView: (corner) => {
      reads.push([...corner]);
      return Promise.resolve(project(corner));
    },
  };
  map.props.onDidFinishLoadingMap();
  map.props.onLayout({ nativeEvent: { layout: { width: 400, height: 800 } } });
  return {
    reports,
    reads,
    render,
    mountProvider(element) {
      const start = cursor;
      let unmount;
      const ignoreEffect = react.useEffect;
      react.useEffect = (effect) => { unmount = effect(); };
      const initial = element.type(element.props);
      react.useEffect = ignoreEffect;
      return {
        initial,
        unmount,
        update() {
          cursor = start;
          return element.type(element.props);
        },
      };
    },
    focus: () => { focused = true; },
    setProject: (next) => {
      project = next;
    },
    move: (heading = 45, pitch = 0, center = [139, 35]) =>
      map.props.onCameraChanged({
        properties: { zoom: 16, bounds: { sw: [138, 34], ne: [140, 36] }, center, heading, pitch },
        gestures: { isGestureActive: true },
      }),
    flush: () => {
      const next = pending;
      pending = undefined;
      return report(next);
    },
    blur: () => {
      focused = false;
      cleanup();
    },
    layout: (width, height) => map.props.onLayout({ nativeEvent: { layout: { width, height } } }),
  };
}

for (const mode of ['browse', 'plan']) {
  test(`Android ${mode} attaches the framework provider only alongside its visible native puck`, () => {
    let onHeading;
    let stopped = false;
    const h = createHarness('android', mode, (receive) => {
      onHeading = receive;
      return () => { stopped = true; };
    });
    const coordinate = [139, 35];
    const props = { androidPuckCoordinate: coordinate };
    const children = h.render(props).props.children;
    const puck = children.findIndex((child) => child?.type === 'LocationPuck');
    const provider = children.find((child) => child?.props?.coordinate === coordinate);
    assert.ok(puck >= 0);
    assert.ok(provider);
    assert.ok(children.indexOf(provider) > puck);
    const mounted = h.mountProvider(provider);
    assert.equal(mounted.initial.type, 'CustomLocationProvider');
    assert.equal(mounted.initial.props.coordinate, coordinate);
    assert.equal(mounted.initial.props.heading, undefined);
    onHeading({ degrees: 72, accuracy: 2 });
    assert.equal(mounted.update().props.heading, 72);
    mounted.unmount();
    assert.ok(stopped);
    const hasProvider = (options) => h.render(options).props.children.some((child) => child?.type === provider.type);
    assert.equal(hasProvider({ ...props, locationPuckActive: false }), false, 'guidance owns the position');
    assert.equal(hasProvider({}), false, 'recovery releases the custom provider');
    h.blur();
    h.focus();
    assert.equal(hasProvider(props), false, 'wait for native reattachment');
    h.render(props).props.onDidFinishRenderingFrameFully();
    assert.equal(hasProvider(props), true);
    const ios = createHarness('ios', mode).render(props);
    assert.equal(ios.props.children.some((child) => child?.props?.coordinate === coordinate), false);
  });

  test(`Android ${mode} waits for the first focused render before restoring puck and follow`, () => {
    const h = createHarness('android', mode);
    const layers = () => h.render().props.children.map((child) => child?.type);
    assert.ok(layers().includes('LocationPuck'));
    assert.equal(h.render().props.onDidFinishRenderingFrameFully, undefined);
    h.blur();
    h.render().props.onDidFinishRenderingFrameFully();
    h.focus();
    assert.ok(!layers().includes('LocationPuck'));
    assert.ok(!layers().includes('Viewport'));
    h.render().props.onDidFinishRenderingFrameFully();
    assert.ok(layers().includes('LocationPuck'));
    assert.equal(layers().includes('Viewport'), mode === 'browse');
    assert.equal(h.render().props.onDidFinishRenderingFrameFully, undefined);
  });
}

test('iOS still restores the puck without a render event', () => {
  const h = createHarness('ios');
  h.blur();
  h.focus();
  const map = h.render();
  assert.equal(map.props.onDidFinishRenderingFrameFully, undefined);
  assert.ok(map.props.children.some((child) => child?.type === 'LocationPuck'));
});

test('a settled rotated camera reads exactly the four map corners', async () => {
  const app = createHarness();
  app.move();
  assert.equal(app.reads.length, 0, 'camera events themselves do not cross the bridge');
  await app.flush();
  assert.deepEqual(app.reads, [
    [0, 0],
    [400, 0],
    [400, 800],
    [0, 800],
  ]);
  assert.equal(app.reports.length, 1);
  assert.equal(app.reports[0].footprint.length, 4);
});

test('rotation changes are reported even when zoom and enclosing bounds stay the same', async () => {
  const app = createHarness();
  app.move(45);
  await app.flush();
  app.move(-45);
  await app.flush();
  assert.equal(app.reports.length, 2);
  app.move(-45);
  await app.flush();
  assert.equal(app.reports.length, 2, 'identical settled viewports still deduplicate');
});

test('new camera movement discards an older native corner read', async () => {
  const app = createHarness();
  const resolvers = [];
  app.setProject(() => new Promise((resolve) => resolvers.push(resolve)));
  app.move(45);
  const oldRead = app.flush();
  app.move(90);
  resolvers.forEach((resolve) => resolve([139, 35]));
  await oldRead;
  assert.equal(app.reports.length, 0);
  app.setProject(([x, y]) => [139 + x / 1000, 35 - y / 1000]);
  await app.flush();
  assert.equal(app.reports.length, 1);
});

test('moving the camera center still reports a viewport when enclosing bounds remain unchanged', async () => {
  const app = createHarness();
  app.move(45, 0, [139, 35]);
  await app.flush();
  app.move(45, 0, [139.1, 35]);
  await app.flush();
  assert.equal(app.reports.length, 2);
  assert.deepEqual([...app.reports[1].center], [139.1, 35], 'reports the native center for viewport photo ordering');
});

test('leaving the map discards native reads still in flight', async () => {
  const app = createHarness();
  const resolvers = [];
  app.setProject(() => new Promise((resolve) => resolvers.push(resolve)));
  app.move();
  const read = app.flush();
  app.blur();
  resolvers.forEach((resolve) => resolve([139, 35]));
  await read;
  assert.equal(app.reports.length, 0);
});

test('returning to a flat north-up camera removes the old footprint without native reads', async () => {
  const app = createHarness();
  app.move();
  await app.flush();
  app.move(0);
  await app.flush();
  assert.equal(app.reads.length, 4);
  assert.equal(app.reports.length, 2);
  assert.equal(app.reports[1].footprint, undefined);
});

test('resizing the map samples the new screen dimensions', async () => {
  const app = createHarness();
  app.move();
  await app.flush();
  app.layout(800, 400);
  await app.flush();
  assert.deepEqual(app.reads.slice(4), [
    [0, 0],
    [800, 0],
    [800, 400],
    [0, 400],
  ]);
});
