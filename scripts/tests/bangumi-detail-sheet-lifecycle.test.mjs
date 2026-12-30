import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

// Exercise the production hook with controlled commits and native callbacks.
// This verifies lifecycle ordering, not React Native rendering or animation.
const source = readFileSync(new URL('../../src/components/map/bangumi-detail-sheet.tsx', import.meta.url), 'utf8');
const parsed = ts.createSourceFile('sheet.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const hook = parsed.statements.find(
  (node) => ts.isFunctionDeclaration(node) && node.name?.text === 'useBangumiDetailSheet',
);
assert.ok(hook, 'detail sheet lifecycle hook exists');
const compiled = ts.transpileModule(hook.getText(parsed), {
  compilerOptions: { target: ts.ScriptTarget.ES2022 },
}).outputText;

function createHarness(platform = 'android') {
  const slots = [];
  let cursor = 0;
  let dirty = false;
  let effects = [];
  let requested;
  let focused = true;
  let suspended = false;
  let committedFocus = true;
  let isRendering = false;
  let openedId = null;
  let dismissCalls = 0;
  let clearCalls = 0;
  const mapActivations = [];
  const restoredOffsets = [];
  const nativeSheet = {
    dismiss: async () => {
      dismissCalls++;
    },
  };
  const list = { scrollToOffset: ({ offset }) => restoredOffsets.push(offset) };
  const sameDeps = (a, b) => a?.length === b?.length && a.every((value, index) => Object.is(value, b[index]));
  const effect = (run, deps, layout) => {
    const index = cursor++;
    if (!sameDeps(slots[index]?.deps, deps)) effects.push({ index, run, deps, layout });
  };
  const context = vm.createContext({
    console,
    Platform: { OS: platform },
    DEFAULT_BANGUMI_DETAIL_DETENT_INDEX: 1,
    BANGUMI_DETAIL_SHEET_DETENTS: [0.25, 0.8],
    useMapBrowse: {
      getState: () => ({
        openedBangumiDetailsId: openedId,
        activateBangumiDetailsMap: (bangumiId) => mapActivations.push(bangumiId),
      }),
    },
    useIsFocused: () => focused,
    useNavigation: () => ({
      isFocused: () => {
        assert.equal(isRendering, false, 'render must read focus from useIsFocused');
        return committedFocus;
      },
    }),
    useState: (initial) => {
      const index = cursor++;
      if (!slots[index]) slots[index] = { value: typeof initial === 'function' ? initial() : initial };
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
    useRef: (value) => {
      const index = cursor++;
      if (!slots[index]) slots[index] = { current: value };
      return slots[index];
    },
    useCallback: (callback, deps) => {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { value: callback, deps };
      return slots[index].value;
    },
    useLayoutEffect: (run, deps) => effect(run, deps, true),
    useEffect: (run, deps) => effect(run, deps, false),
  });
  vm.runInContext(compiled, context);

  function render() {
    let result;
    let passes = 0;
    do {
      assert.ok(++passes < 20, 'render reaches a stable session');
      dirty = false;
      cursor = 0;
      effects = [];
      isRendering = true;
      try {
        result = context.useBangumiDetailSheet(requested, () => {
          clearCalls++;
          openedId = null;
          requested = undefined;
          dirty = true;
        }, suspended);
      } finally {
        isRendering = false;
      }
      if (dirty) continue;
      // The imperative navigation snapshot updates after render, unlike the hook.
      committedFocus = focused;
      result.sheetRef.current = result.shouldRenderSheet ? nativeSheet : null;
      result.flashListRef.current = result.shouldRenderSheet ? list : null;
      for (const pending of effects.sort((a, b) => Number(b.layout) - Number(a.layout))) {
        slots[pending.index]?.cleanup?.();
        slots[pending.index] = { deps: pending.deps, cleanup: pending.run() };
      }
    } while (dirty);
    return result;
  }

  return {
    render,
    select(work) {
      requested = work;
      openedId = work?.id ?? null;
      return render();
    },
    focus(value) {
      focused = value;
      return render();
    },
    suspend(value) {
      suspended = value;
      return render();
    },
    setNavigationFocus(value) {
      committedFocus = value;
    },
    get openedId() {
      return openedId;
    },
    get dismissCalls() {
      return dismissCalls;
    },
    get clearCalls() {
      return clearCalls;
    },
    restoredOffsets,
    mapActivations,
  };
}

const workA = { id: 10, title: 'A', points: [] };
const workB = { id: 20, title: 'B', points: [] };

test('opening and the expanded detent leave map activation pending until a valid lower detent', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetWillPresent();
  opened.handleSheetPresent();
  assert.deepEqual(app.mapActivations, []);

  for (const index of [1, -1, 2, 0.5, NaN]) opened.handleDetentChange({ nativeEvent: { index } });
  assert.deepEqual(app.mapActivations, []);
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(app.mapActivations, [workA.id]);
  assert.equal(app.render().initialDetentIndex, 0);
  opened.handleDetentChange({ nativeEvent: { index: 1 } });
  assert.deepEqual(app.mapActivations, [workA.id]);
});

test('late lower-detent events after route blur cannot activate the map', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  app.setNavigationFocus(false);
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(app.mapActivations, []);
  app.focus(false);
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(app.mapActivations, []);
});

test('interactive dismissal and explicit close reject lower-detent events', () => {
  const interactive = createHarness();
  const dragging = interactive.select(workA);
  dragging.handleSheetPresent();
  dragging.handleSheetWillDismiss();
  dragging.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(interactive.mapActivations, []);
  dragging.handleSheetDismiss();
  assert.equal(interactive.clearCalls, 1);

  const explicit = createHarness();
  const closing = explicit.select(workA);
  closing.handleSheetPresent();
  explicit.select(undefined);
  closing.handleDetentChange({ nativeEvent: { index: 0 } });
  closing.handleSheetDismiss();
  assert.deepEqual(explicit.mapActivations, []);
});

test('old work and unmounted-session lower-detent callbacks cannot activate their replacement', () => {
  const app = createHarness();
  const old = app.select(workA);
  old.handleSheetPresent();
  const closing = app.select(workB);
  old.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(app.mapActivations, []);
  closing.handleSheetDismiss();
  const replacement = app.render();
  replacement.handleSheetPresent();
  old.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(app.mapActivations, []);
  replacement.handleDetentChange({ nativeEvent: { index: 0 } });
  assert.deepEqual(app.mapActivations, [workB.id]);
});

test('restoring a lower-detent session does not activate again merely on presentation', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  const closing = app.focus(false);
  closing.handleSheetDismiss();
  app.render();
  const restored = app.focus(true);
  assert.equal(restored.initialDetentIndex, 0);
  restored.handleSheetWillPresent();
  restored.handleSheetPresent();
  assert.deepEqual(app.mapActivations, [workA.id]);
});

test('returning to a selected work opens using render focus before navigation commits', () => {
  const app = createHarness();
  app.focus(false);
  assert.equal(app.select(workA).shouldRenderSheet, false);
  const opened = app.focus(true);
  assert.equal(opened.shouldRenderSheet, true);
  assert.equal(opened.selectedBangumi, workA);
});

test('native opening checks live navigation focus before the next hook render', () => {
  const app = createHarness();
  const opened = app.select(workA);
  app.setNavigationFocus(false);
  opened.handleSheetWillPresent();
  assert.equal(app.dismissCalls, 1);
  assert.equal(app.clearCalls, 0);
  assert.equal(app.openedId, workA.id);
});

test('X keeps the work mounted until native dismissal finishes', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  const closing = app.select(undefined);
  assert.equal(closing.shouldRenderSheet, true);
  assert.equal(closing.selectedBangumi, workA);
  assert.equal(app.dismissCalls, 1);
  app.render();
  assert.equal(app.dismissCalls, 1);
  closing.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
});

test('Android close interrupts opening before did-present and retains the content until closed', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetWillPresent();
  const closing = app.select(undefined);
  assert.equal(app.dismissCalls, 1);
  assert.equal(closing.selectedBangumi, workA);
  assert.equal(closing.shouldRenderSheet, true);
  // A late opening-completion event must not restore content or dismiss twice.
  opened.handleSheetPresent();
  assert.equal(app.dismissCalls, 1);
  opened.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
});

test('Android close before native opening starts executes at will-present instead of did-present', () => {
  const app = createHarness();
  const opened = app.select(workA);
  app.select(undefined);
  assert.equal(app.dismissCalls, 0);
  opened.handleSheetWillPresent();
  assert.equal(app.dismissCalls, 1);
  opened.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
});

test('returning from search restores selection, detent and scroll as soon as home regains focus', () => {
  const app = createHarness();
  let opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  opened.handleListScroll({ nativeEvent: { contentOffset: { y: 275 } } });
  opened = app.render();
  const closing = app.focus(false);
  assert.equal(closing.selectedBangumi, workA);
  assert.equal(closing.shouldRenderSheet, true);
  assert.equal(app.dismissCalls, 1);
  closing.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
  assert.equal(app.openedId, workA.id);
  const reopened = app.focus(true);
  assert.equal(reopened.shouldRenderSheet, true);
  assert.equal(reopened.selectedBangumi, workA);
  assert.notEqual(reopened.sheetKey, opened.sheetKey);
  assert.equal(reopened.initialDetentIndex, 0);
  reopened.handleListLoad();
  reopened.handleSheetPresent();
  assert.deepEqual(app.restoredOffsets, [275]);
});

test('returning during dismissal reopens without clearing the preserved work', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  const closing = app.focus(false);
  app.focus(true);
  closing.handleSheetDismiss();
  const reopened = app.render();
  assert.equal(app.clearCalls, 0);
  assert.equal(app.openedId, workA.id);
  assert.notEqual(reopened.sheetKey, opened.sheetKey);
  opened.handleSheetDismiss();
  assert.equal(app.render().sheetKey, reopened.sheetKey);
  assert.equal(app.openedId, workA.id);
});

test('walking hides details while home remains focused, then restores the filter, detent and list', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  opened.handleListScroll({ nativeEvent: { contentOffset: { y: 275 } } });
  const closing = app.suspend(true);
  assert.equal(app.dismissCalls, 1);
  assert.equal(closing.selectedBangumi, workA);
  opened.handleDetentChange({ nativeEvent: { index: 1 } });
  opened.handleListScroll({ nativeEvent: { contentOffset: { y: 0 } } });
  closing.handleSheetDismiss();
  const hidden = app.render();
  assert.equal(hidden.shouldRenderSheet, false);
  assert.equal(hidden.selectedBangumi, workA);
  assert.equal(app.openedId, workA.id);
  assert.equal(app.clearCalls, 0);
  const restored = app.suspend(false);
  assert.equal(restored.shouldRenderSheet, true);
  assert.equal(restored.initialDetentIndex, 0);
  restored.handleSheetPresent();
  restored.handleListLoad();
  assert.deepEqual(app.restoredOffsets, [275]);
  assert.deepEqual(app.mapActivations, [workA.id]);
});

test('closing walking before an in-flight sheet dismissal finishes only restores after dismissal', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleSheetWillDismiss();
  app.suspend(true);
  assert.equal(app.suspend(false).sheetKey, opened.sheetKey);
  opened.handleSheetDismiss();
  const restored = app.render();
  assert.equal(restored.selectedBangumi, workA);
  assert.notEqual(restored.sheetKey, opened.sheetKey);
  assert.equal(app.clearCalls, 0);
});

test('iOS opening callbacks from before walking see the current suspension and respect a new selection', () => {
  const app = createHarness('ios');
  const opened = app.select(workA);
  opened.handleSheetWillPresent();
  app.suspend(true);
  assert.equal(app.dismissCalls, 0);
  opened.handleSheetPresent();
  assert.equal(app.dismissCalls, 1);
  opened.handleSheetDismiss();
  assert.equal(app.select(workB).shouldRenderSheet, false);
  app.focus(false);
  assert.equal(app.suspend(false).shouldRenderSheet, false);
  assert.equal(app.focus(true).selectedBangumi, workB);
  assert.equal(app.clearCalls, 0);
});

test('a different search result waits only for the old sheet dismissal and starts with fresh state', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  opened.handleListScroll({ nativeEvent: { contentOffset: { y: 275 } } });
  const closing = app.focus(false);
  app.select(workB);
  assert.equal(app.focus(true).selectedBangumi, workA);
  assert.equal(app.openedId, workB.id);

  closing.handleSheetDismiss();
  const reopened = app.render();
  assert.equal(reopened.shouldRenderSheet, true);
  assert.equal(reopened.selectedBangumi, workB);
  assert.notEqual(reopened.sheetKey, opened.sheetKey);
  assert.equal(reopened.initialDetentIndex, 1);
  reopened.handleListLoad();
  reopened.handleSheetPresent();
  assert.deepEqual(app.restoredOffsets, []);
  opened.handleSheetDismiss();
  assert.equal(app.render().sheetKey, reopened.sheetKey);
  assert.equal(app.openedId, workB.id);
  assert.equal(app.dismissCalls, 1);
  assert.equal(app.clearCalls, 0);
});

test('opening a different work waits for the old animation and rejects its stale events', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  const closing = app.select(workB);
  assert.equal(closing.selectedBangumi, workA);
  assert.equal(app.dismissCalls, 1);
  closing.handleSheetDismiss();
  const next = app.render();
  assert.equal(next.selectedBangumi, workB);
  assert.notEqual(next.sheetKey, opened.sheetKey);
  opened.handleSheetDismiss();
  assert.equal(app.openedId, workB.id);
  assert.equal(app.clearCalls, 0);
});

test('native back or drag clears the selection only after dismissal and resets the next visit', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleDetentChange({ nativeEvent: { index: 0 } });
  opened.handleListScroll({ nativeEvent: { contentOffset: { y: 100 } } });
  opened.handleSheetWillDismiss();
  assert.equal(app.openedId, workA.id);
  opened.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
  assert.equal(app.clearCalls, 1);
  const reopened = app.select(workA);
  assert.equal(reopened.initialDetentIndex, 1);
  reopened.handleListLoad();
  reopened.handleSheetPresent();
  assert.deepEqual(app.restoredOffsets, []);
});

test('Android route blur immediately closes during opening and retains the work', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetWillPresent();
  app.focus(false);
  assert.equal(app.dismissCalls, 1);
  opened.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
  assert.equal(app.openedId, workA.id);
});

test('iOS defers an in-flight dismissal until did-present', () => {
  const app = createHarness('ios');
  const opened = app.select(workA);
  opened.handleSheetWillPresent();
  app.select(undefined);
  assert.equal(app.dismissCalls, 0);
  opened.handleSheetPresent();
  assert.equal(app.dismissCalls, 1);
  opened.handleSheetDismiss();
  assert.equal(app.render().shouldRenderSheet, false);
});

test('refreshing data for the same work updates content without replacing the sheet', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  const updatedWork = { ...workA, title: 'Updated' };
  const updated = app.select(updatedWork);
  assert.equal(updated.selectedBangumi, updatedWork);
  assert.equal(updated.sheetKey, opened.sheetKey);
  assert.equal(app.dismissCalls, 0);
});

test('iOS navigation completion via blur releases the old mount without a dismiss event', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  const closing = app.focus(false);
  closing.handleSheetBlur();
  assert.equal(app.render().shouldRenderSheet, false);
  assert.equal(app.openedId, workA.id);
  assert.equal(app.clearCalls, 0);
  const reopened = app.focus(true);
  assert.notEqual(reopened.sheetKey, opened.sheetKey);
});

test('a child sheet blurring the detail sheet while home is focused retains its content', () => {
  const app = createHarness();
  const opened = app.select(workA);
  opened.handleSheetPresent();
  opened.handleSheetBlur();
  const current = app.render();
  assert.equal(current.shouldRenderSheet, true);
  assert.equal(current.sheetKey, opened.sheetKey);
  assert.equal(app.openedId, workA.id);
});
