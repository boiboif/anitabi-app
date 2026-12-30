import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, modules) {
  const source = readFileSync(new URL('../../src/' + path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const exports = {};
  vm.runInNewContext(outputText, { exports, require: (name) => modules[name] });
  return exports;
}

// The home layout and the active map each own one effect. Simulate their
// lifetime and BackHandler registration without mounting a native navigator.
function effectSlot() {
  let deps;
  let cleanup;
  return (effect, next) => {
    if (deps && next.every((value, i) => Object.is(value, deps[i]))) return;
    cleanup?.();
    cleanup = effect();
    deps = next;
  };
}

function createHarness(style, platform = 'android') {
  const events = [];
  const handlers = new Set();
  const refs = [];
  let cursor;
  let focused = true;
  let walking = false;
  let onBack;
  let details = null;
  const setWalking = (value) => {
    walking = value;
  };
  const jsx = (type, props) => ({ type, props });
  const t = (key) => key;
  const modules = {
    react: {
      useState: (initial) => (initial === false ? [walking, setWalking] : [52, () => {}]),
      useRef: (value) => (refs[cursor++] ??= { current: value }),
      createContext: () => ({}),
      use: (context) => context.value,
      useEffect: effectSlot(),
      useLayoutEffect: effectSlot(),
      useEffectEvent: (action) => {
        onBack = action;
        return () => onBack();
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': {
      Platform: { OS: platform },
      BackHandler: {
        addEventListener: (_, handler) => {
          handlers.add(handler);
          return { remove: () => handlers.delete(handler) };
        },
        exitApp: () => events.push('exit'),
      },
    },
    'expo-router': {
      usePathname: () => (focused ? '/' : '/search'),
      useRouter: () => ({}),
      useIsFocused: () => focused,
    },
    'expo-router/native-tabs': { NativeTabs: { Trigger: {} } },
    'react-i18next': { useTranslation: () => ({ t }) },
    '@boiboif/react-native-toast': { Toast: { show: () => events.push('toast') } },
    '@/store/use-map-browse': {
      useMapBrowse: {
        subscribe: () => () => {},
        getState: () => ({ openedBangumiDetailsId: details, closeBangumiDetails: () => events.push('details') }),
      },
    },
    '@/store/use-tab-bar-style': { useTabBarStyle: (selector) => selector({ style }) },
    '@/components/icons': {},
    '@/lib/color': { hexToRgba: () => '' },
    'expo-blur': {},
    './app-tab-bar-inset': {},
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 10 }) },
    tamagui: { useTheme: () => new Proxy({}, { get: () => ({ val: '' }) }), useThemeName: () => 'light' },
  };
  modules['@/hooks/use-double-back-exit'] = load('hooks/use-double-back-exit.ts', modules);
  const mode = load('hooks/use-home-walking-mode.ts', modules);
  modules['@/hooks/use-home-walking-mode'] = mode;
  const AppTabs = load('components/app-tabs.tsx', modules).default;
  function render() {
    cursor = 0;
    const provider = AppTabs();
    assert.equal(provider.type, mode.HomeWalkingModeContext);
    provider.type.value = provider.props.value;
    const layout = provider.props.children;
    const inset = layout.type(layout.props);
    const [native, custom] = inset.props.children.props.children;
    return { native: !native.props.hidden, custom: !!custom, inset: inset.props.value };
  }
  render();
  return {
    events,
    setDetails: (id) => {
      details = id;
    },
    update(active, stage = 'preview', focus = true) {
      focused = focus;
      mode.useHomeWalkingMode(active, () => events.push(stage));
      return render();
    },
    back() {
      assert.equal(handlers.size, 1, 'only one handler owns Android back');
      assert.equal([...handlers][0](), true);
    },
    handlers,
  };
}

for (const style of ['native', 'custom']) {
  test(style + ' tab bar is hidden through walking and restored on blur', () => {
    const app = createHarness(style);
    const normal = app.update(false);
    assert.equal(normal.native, style === 'native');
    assert.equal(normal.custom, style === 'custom');
    app.setDetails(10);
    assert.deepEqual(app.update(true), { native: false, custom: false, inset: undefined });
    app.back();
    app.update(true, 'guidance');
    app.back();
    assert.deepEqual(app.events, ['preview', 'guidance']);
    assert.deepEqual(app.update(true, 'guidance', false), normal);
    assert.equal(app.handlers.size, 0);
    app.update(false);
    app.back();
    assert.deepEqual(app.events, ['preview', 'guidance', 'details']);
  });
}

test('walking resets double-back exit timing even when closed via a button', () => {
  const app = createHarness('custom');
  app.back();
  app.update(true);
  app.update(false);
  app.back();
  app.back();
  assert.deepEqual(app.events, ['toast', 'toast', 'exit']);
});

test('iOS restores its floating bar without installing Android back listeners', () => {
  const app = createHarness('custom', 'ios');
  const normal = app.update(false);
  assert.equal(app.update(true).custom, false);
  assert.deepEqual(app.update(false), normal);
  assert.equal(app.handlers.size, 0);
});
