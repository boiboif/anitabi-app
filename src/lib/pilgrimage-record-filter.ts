import type { PilgrimageDateRange } from '@/lib/pilgrimage-record-query';

export type PilgrimageTimePreset = 'all' | 'last7' | 'last30' | 'month' | 'year' | 'custom';

export function getPilgrimageLocalDateKey(date: Date): string {
  const year = date.getFullYear();
  if (!Number.isFinite(year) || year < 1 || year > 9999) throw new Error('Invalid pilgrimage reference date');
  return [
    String(year).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

export function getPilgrimagePresetRange(
  preset: PilgrimageTimePreset,
  referenceDate = new Date(),
): PilgrimageDateRange {
  if (preset === 'all' || preset === 'custom') return { startDate: '', endDate: '' };
  const endDate = getPilgrimageLocalDateKey(referenceDate);
  if (preset === 'month') return { startDate: endDate.slice(0, 8) + '01', endDate };
  if (preset === 'year') return { startDate: endDate.slice(0, 5) + '01-01', endDate };

  // Only use UTC for arithmetic on the captured local day, independent of DST and skipped dates.
  const start = new Date(endDate + 'T00:00:00Z');
  start.setUTCDate(start.getUTCDate() - (preset === 'last7' ? 6 : 29));
  return { startDate: start.getUTCFullYear() < 1 ? '0001-01-01' : start.toISOString().slice(0, 10), endDate };
}
