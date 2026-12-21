export type EnergyPeriod = 'day' | 'week' | 'month';
export interface EnergyComposition { drive: number; climate: number; other: number }
export type EnergyBreakdown = { [K in keyof EnergyComposition]: number | null };
export interface EnergyWeek {
  from: string;
  through: string;
  parts: EnergyBreakdown;
}

const dayMs = 86_400_000;
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

export function energyWindow(period: EnergyPeriod, today: string) {
  const date = new Date(today);
  if (period === 'week') date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
  if (period === 'month') date.setUTCDate(1);
  return { from: isoDay(date.getTime()), through: today, days: 1 + (Date.parse(today) - date.getTime()) / dayMs };
}

export function previousEnergyWeek(today: string) {
  const monday = Date.parse(energyWindow('week', today).from);
  return { from: isoDay(monday - 7 * dayMs), through: isoDay(monday - dayMs) };
}

export function previousEnergyMonth(today: string) {
  const first = new Date(energyWindow('month', today).from);
  const through = isoDay(first.getTime() - dayMs);
  first.setUTCMonth(first.getUTCMonth() - 1);
  return { from: isoDay(first.getTime()), through };
}

/** Three calendar months. Rows start on Monday and the last week may include future days. */
export function drivingCalendar(today: string) {
  const first = new Date(today.slice(0, 7) + '-01');
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
  first.setUTCMonth(first.getUTCMonth() - 2);
  const offset = (first.getUTCDay() + 6) % 7;
  const length = 1 + (+last - +first) / dayMs;
  const days = Array.from({ length }, (_, i) => isoDay(+first + i * dayMs));
  return { days, offset, weeks: Math.ceil((length + offset) / 7), elapsed: days.indexOf(today) + 1 };
}

export function sumEnergyComposition(rows: { day: string; composition?: EnergyComposition }[], from: string, through: string) {
  const values = new Map<string, EnergyComposition>();
  for (const row of rows) {
    if (row.day >= from && row.day <= through && row.composition) values.set(row.day, row.composition);
  }
  const sum = { drive: 0, climate: 0, other: 0 };
  for (const row of values.values()) {
    sum.drive += row.drive;
    sum.climate += row.climate;
    sum.other += row.other;
  }
  return { parts: values.size ? sum : null, count: values.size };
}
