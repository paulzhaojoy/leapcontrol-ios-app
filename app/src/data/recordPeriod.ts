export const periodTitles = { recent: '最近一次', week: '本周', month: '本月', all: '全部' } as const;
export type RecordPeriod = keyof typeof periodTitles;
export const recordPeriods = Object.keys(periodTitles) as RecordPeriod[];

// The former rolling “days” setting now uses the same Monday-based week as the picker.
export function normalizeRecordPeriod(value: unknown): RecordPeriod {
  return recordPeriods.find(period => period === value) ?? 'week';
}

export function periodStart(period: RecordPeriod | 'year', now = Date.now()) {
  if (period === 'all' || period === 'recent') return 0;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (period === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  else if (period === 'month') start.setDate(1);
  else start.setMonth(0, 1);
  return start.getTime();
}
