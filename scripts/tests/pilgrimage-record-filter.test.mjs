import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { getPilgrimageLocalDateKey, getPilgrimagePresetRange } from '../../src/lib/pilgrimage-record-filter.ts';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/pilgrimage-records')
      return { url: new URL('../../src/lib/pilgrimage-records.ts', import.meta.url).href, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const { filterPilgrimageDays } = await import('../../src/lib/pilgrimage-record-query.ts');
hooks.deregister();

const range = (startDate = '', endDate = '') => ({ startDate, endDate });
const localDate = (year, month, day, hour = 12) => {
  const value = new Date(0);
  value.setHours(hour, 0, 0, 0);
  value.setFullYear(year, month - 1, day);
  return value;
};

test('presets include today and calculate natural calendar boundaries across years and leap days', () => {
  const reference = localDate(2026, 1, 3);
  assert.deepEqual(getPilgrimagePresetRange('all', reference), range());
  assert.deepEqual(getPilgrimagePresetRange('custom', reference), range());
  assert.deepEqual(getPilgrimagePresetRange('last7', reference), range('2025-12-28', '2026-01-03'));
  assert.deepEqual(getPilgrimagePresetRange('last30', reference), range('2025-12-05', '2026-01-03'));
  assert.deepEqual(getPilgrimagePresetRange('month', reference), range('2026-01-01', '2026-01-03'));
  assert.deepEqual(getPilgrimagePresetRange('year', reference), range('2026-01-01', '2026-01-03'));
  assert.deepEqual(getPilgrimagePresetRange('last7', localDate(2024, 3, 1)), range('2024-02-24', '2024-03-01'));
  assert.deepEqual(getPilgrimagePresetRange('last30', localDate(2024, 3, 1)), range('2024-02-01', '2024-03-01'));
  assert.deepEqual(getPilgrimagePresetRange('year', localDate(2026, 10, 23)), range('2026-01-01', '2026-10-23'));
  assert.deepEqual(getPilgrimagePresetRange('month', localDate(2026, 10, 23)), range('2026-10-01', '2026-10-23'));
  assert.equal(getPilgrimageLocalDateKey(reference), '2026-01-03', 'preset calculation leaves reference unchanged');
});

test('presets respect the supported year boundaries', () => {
  assert.equal(getPilgrimageLocalDateKey(localDate(1, 1, 1)), '0001-01-01');
  assert.equal(getPilgrimageLocalDateKey(localDate(99, 12, 31)), '0099-12-31');
  assert.equal(getPilgrimageLocalDateKey(localDate(9999, 12, 31)), '9999-12-31');
  assert.deepEqual(getPilgrimagePresetRange('last7', localDate(1, 1, 3)), range('0001-01-01', '0001-01-03'));
  assert.deepEqual(getPilgrimagePresetRange('last30', localDate(1, 1, 1)), range('0001-01-01', '0001-01-01'));
});

test('selected ranges retain both endpoint visits when applied to existing date filtering', () => {
  const selected = range('2026-10-01', '2026-10-03');
  const history = ['2026-09-30', '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04'].map((dateKey) => ({
    dateKey,
    firstRecordedAt: 1,
    photos: [],
  }));
  assert.deepEqual(
    filterPilgrimageDays(history, selected).map((day) => day.dateKey),
    ['2026-10-03', '2026-10-02', '2026-10-01'],
  );
});

test('presets reject invalid reference dates', () => {
  assert.throws(() => getPilgrimageLocalDateKey(new Date(NaN)));
  assert.throws(() => getPilgrimagePresetRange('last7', new Date(NaN)));
});

test('local dates and day ranges remain stable across UTC offsets, DST and a historically skipped local day', () => {
  const moduleUrl = new URL('../../src/lib/pilgrimage-record-filter.ts', import.meta.url).href;
  const childSource = `
    import assert from 'node:assert/strict';
    import { getPilgrimageLocalDateKey, getPilgrimagePresetRange } from ${JSON.stringify(moduleUrl)};
    for (const hour of [0, 12, 23]) {
      assert.equal(getPilgrimageLocalDateKey(new Date(2026, 9, 23, hour, 30)), '2026-10-23');
    }
    for (const [year, month, day, hour, start, end] of [
      [2026, 2, 9, 0, '2026-03-03', '2026-03-09'],
      [2026, 10, 2, 23, '2026-10-27', '2026-11-02'],
      [2011, 11, 31, 12, '2011-12-25', '2011-12-31'],
    ]) {
      assert.deepEqual(getPilgrimagePresetRange('last7', new Date(year, month, day, hour, 30)), { startDate: start, endDate: end });
    }
  `;
  for (const timezone of ['UTC', 'Asia/Shanghai', 'America/New_York', 'Pacific/Kiritimati', 'Pacific/Apia']) {
    execFileSync(process.execPath, ['--input-type=module', '-e', childSource], {
      env: { ...process.env, TZ: timezone },
      stdio: 'pipe',
    });
  }
});
