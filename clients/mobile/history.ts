import type { Entry } from '../../shared/sync';

export const historyKinds = [
  { value: 'all', label: 'Все' },
  { value: 'text', label: 'Текст' },
  { value: 'file', label: 'Файлы' },
] as const;

export const historyPeriods = [
  { value: 'all', label: 'За всё время', hours: 0 },
  { value: 'day', label: 'За 24 часа', hours: 24 },
  { value: 'week', label: 'За 7 дней', hours: 24 * 7 },
] as const;

export type HistoryFilter = {
  kind: (typeof historyKinds)[number]['value'];
  period: (typeof historyPeriods)[number]['value'];
};

export const allHistory: HistoryFilter = { kind: 'all', period: 'all' };

function normalize(value: string) {
  return value.normalize('NFC').toLowerCase().replace(/ё/g, 'е');
}

export function filterHistory(entries: Entry[], query: string, filter: HistoryFilter, now = Date.now()) {
  const words = normalize(query).trim().split(/\s+/).filter(Boolean);
  if (!words.length && filter.kind === 'all' && filter.period === 'all') return entries;

  const hours = historyPeriods.find(({ value }) => value === filter.period)?.hours ?? 0;
  const cutoff = now - hours * 3_600_000;

  return entries.filter((entry) => {
    if (filter.kind !== 'all' && filter.kind !== entry.kind) return false;
    if (hours > 0) {
      const timestamp = Date.parse(entry.created_at);
      if (!Number.isFinite(timestamp) || timestamp < cutoff) return false;
    }
    if (!words.length) return true;
    const label = normalize(entry.kind === 'text' ? entry.text : entry.file_name);
    return words.every((word) => label.includes(word));
  });
}
