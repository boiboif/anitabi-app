import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { renderToStaticMarkup } from 'react-dom/server';
import { jsx } from 'react/jsx-runtime';
import ts from 'typescript';

const require = createRequire(import.meta.url);
const buttons = [];
const container = ({ children }) => children;

// Render the published picker with lightweight host views so presses run its actual range callback.
const native = require.resolve('react-native');
require.cache[native] = {
  loaded: true,
  exports: {
    Platform: { OS: 'android' },
    StyleSheet: { create: (styles) => styles },
    Image: () => null,
    View: container,
    Text: container,
    Pressable(props) {
      buttons.push(props);
      return props.children;
    },
  },
};
const picker = require('react-native-dates-picker');
delete require.cache[native];

const source = readFileSync(
  new URL('../../src/components/pilgrimage-records/record-date-calendar.tsx', import.meta.url),
  'utf8',
);
const compiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX,
  },
}).outputText;

function calendar(startDate, endDate = '', language = 'en') {
  const controls = {
    'react-native-dates-picker': picker,
    'react-i18next': { useTranslation: () => ({ i18n: { resolvedLanguage: language } }) },
    tamagui: { YStack: container, useTheme: () => new Proxy({}, { get: () => ({ val: '#fb7299' }) }) },
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: (name) => controls[name] ?? require(name) });
  buttons.length = 0;
  let next;
  const text = renderToStaticMarkup(
    jsx(exports.RecordDateCalendar, {
      range: { startDate, endDate },
      onChange: (range) => {
        next = { ...range };
      },
    }),
  );
  return {
    text,
    press(day, occurrence = 0) {
      const matches = buttons.filter((button) => button.accessibilityLabel === String(day));
      assert.ok(matches[occurrence], 'visible day ' + day);
      matches[occurrence].onPress();
      return next;
    },
  };
}

test('picker starts an empty range and accepts today or the same day as the end', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 16, 12) });
  assert.deepEqual(calendar('').press(15), { startDate: '2026-10-15', endDate: '' });
  assert.deepEqual(calendar('2026-10-15').press(16), { startDate: '2026-10-15', endDate: '2026-10-16' });
  assert.deepEqual(calendar('2026-10-15').press(15), { startDate: '2026-10-15', endDate: '2026-10-15' });
});

test('range mode orders reversed endpoints and includes a leap day in the neighboring month', () => {
  assert.deepEqual(calendar('2026-10-23').press(20), { startDate: '2026-10-20', endDate: '2026-10-23' });
  assert.deepEqual(calendar('2026-10-23').press(25), { startDate: '2026-10-23', endDate: '2026-10-25' });
  assert.deepEqual(calendar('2024-03-01').press(29, 0), { startDate: '2024-02-29', endDate: '2024-03-01' });
});

test('a tap inside, outside or on either endpoint of a completed filter starts a new range', () => {
  for (const day of [10, 12, 15, 18, 22]) {
    assert.deepEqual(calendar('2026-10-12', '2026-10-18').press(day), { startDate: '2026-10-' + day, endDate: '' });
  }
});

test('the picker uses the app language and starts the week on Monday', () => {
  for (const [language, month, weekdays] of [
    ['zh-CN', '十月', '一二三四五六日'],
    ['ja', '10月', '月火水木金土日'],
    ['en', 'October', 'MoTuWeThFrSaSu'],
  ]) {
    const { text } = calendar('2026-10-23', '', language);
    assert.ok(text.includes(month), text);
    assert.ok(text.includes(weekdays), text);
  }
});
