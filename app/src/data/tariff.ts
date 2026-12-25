import type { ChargeSession, ChargeType, Tariff, TariffPeriod } from './types';
import type { Charge } from './ha/measurements';

/** 魔搭云端已按分时电价或手填单价算出的实际充电费用（元）。 */
export function cloudChargeCost(charge: ChargeSession): number | null {
  const ext = 'ext' in charge ? (charge as Charge).ext : undefined;
  return ext?.costCny != null && Number.isFinite(ext.costCny) ? ext.costCny : null;
}

/** 魔搭云端折合电价（元/kWh），由云端按「费用 ÷ 充入电量」计算。 */
export function cloudChargePrice(charge: ChargeSession): number | null {
  const ext = 'ext' in charge ? (charge as Charge).ext : undefined;
  return ext?.pricePerKwh != null && Number.isFinite(ext.pricePerKwh) ? ext.pricePerKwh : null;
}

export interface ChargeEstimateInput {
  type: ChargeType;
  batteryKwh: number;
  durationMin: number;
  startHHMM: string;
}
export interface ChargeEstimate {
  type: 'ac' | 'dc';
  gridKwh: number;
  averagePrice: number;
  cost: number;
}

function toMinutes(hhmm: string): number {
  const parts = hhmm.split(':');
  const h = Number(parts[0] ?? 0);
  const m = Number(parts[1] ?? 0);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}
function inRange(minute: number, start: string, end: string): boolean {
  const s = toMinutes(start); const e = toMinutes(end);
  if (s === e) return false;
  return s < e ? minute >= s && minute < e : minute >= s || minute < e;
}
const day = 1440;
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const lengthOf = (p: TariffPeriod) => (toMinutes(p.end) - toMinutes(p.start) + day) % day;

export function validPeriods(periods: TariffPeriod[]) {
  if (!periods.length) return false;
  const sorted = [...periods].sort((a, b) => toMinutes(a.start) - toMinutes(b.start));
  return sorted.every((p, i) => clockPattern.test(p.start) && clockPattern.test(p.end) && p.start !== p.end &&
    p.end === sorted[(i + 1) % sorted.length].start) && sorted.reduce((n, p) => n + lengthOf(p), 0) === day;
}

// Adding a row should preserve the total cost until the user changes a price.
export function splitPeriod(periods: TariffPeriod[]) {
  const index = periods.reduce((best, row, i) => lengthOf(row) > lengthOf(periods[best]) ? i : best, 0);
  const row = periods[index];
  if (!row || lengthOf(row) < 2) return periods;
  const middle = (toMinutes(row.start) + Math.floor(lengthOf(row) / 2)) % day;
  const time = [Math.floor(middle / 60), middle % 60].map(n => String(n).padStart(2, '0')).join(':');
  return [...periods.slice(0, index), { ...row, end: time }, { ...row, start: time }, ...periods.slice(index + 1)];
}

export function priceAt(type: 'ac' | 'dc', minute: number, tariff: Tariff): number {
  if (type === 'ac' && (tariff.ac.mode !== 'periods' || !tariff.ac.periods?.length)) return inRange(minute, tariff.ac.valleyStart, tariff.ac.valleyEnd) ? tariff.ac.valley : tariff.ac.peak;
  const period = tariff[type].periods!.find((p) => inRange(minute, p.start, p.end));
  return period ? period.price : 0;
}

export function estimateCharge(input: ChargeEstimateInput, tariff: Tariff): ChargeEstimate {
  const type = input.type === 'dc' ? 'dc' : 'ac';
  const efficiency = type === 'ac' ? tariff.ac.efficiency : tariff.dc.efficiency;
  const gridKwh = input.batteryKwh / Math.max(0.01, efficiency / 100);
  const minutes = Math.max(1, input.durationMin);
  const dayMinutes = 24 * 60;
  const days = Math.floor(minutes / dayMinutes), remainder = minutes % dayMinutes;
  const start = toMinutes(input.startHHMM);
  let total = 0;
  for (let i = 0; i < (days ? dayMinutes : Math.ceil(remainder)); i += 1) {
    const weight = days + Math.max(0, Math.min(1, remainder - i));
    total += weight * priceAt(type, (start + i) % dayMinutes, tariff);
  }
  const averagePrice = total / minutes;
  return { type, gridKwh, averagePrice, cost: gridKwh * averagePrice };
}

export function estimateChargeRecord(charge: ChargeSession, tariff: Tariff, rate?: number) {
  if (charge.kwh === null || charge.endedAt === null || charge.endedAt <= charge.startedAt ||
      (charge.type !== 'ac' && charge.type !== 'dc') || charge.partial) return null;
  const start = new Date(charge.startedAt);
  const estimate = estimateCharge({ type: charge.type, batteryKwh: charge.kwh,
    durationMin: (charge.endedAt - charge.startedAt) / 60_000, startHHMM: `${start.getHours()}:${start.getMinutes()}` }, tariff);
  if (rate == null || !Number.isFinite(rate) || rate < 0) return estimate;
  return { ...estimate, averagePrice: rate, cost: rate * estimate.gridKwh };
}

export function displayedChargeFee(charge: ChargeSession, tariff: Tariff, manual?: number, rate?: number) {
  // 魔搭记录的费用由云端按分时电价或手填单价算出，不再用本机电价重复估算
  const cloud = cloudChargeCost(charge);
  if (cloud !== null) {
    return { estimate: null, gridKwh: charge.gridKwh, unitPrice: cloudChargePrice(charge), amount: manual ?? cloud, cloud: true };
  }
  const estimate = estimateChargeRecord(charge, tariff, rate);
  const gridKwh = estimate?.gridKwh ?? charge.gridKwh;
  const unitPrice = manual === undefined ? estimate?.averagePrice : gridKwh != null && gridKwh > 0 ? manual / gridKwh : null;
  return { estimate, gridKwh, unitPrice, amount: manual ?? estimate?.cost ?? null, cloud: false };
}

export function chargeCostTotals(charges: ChargeSession[], tariff: Tariff, getManualFee: (charge: ChargeSession) => number | undefined,
  getRate?: (charge: ChargeSession) => number | undefined) {
  const result = { total: null as number | null, ac: null as number | null, dc: null as number | null, count: 0, manualCount: 0 };
  for (const charge of charges) {
    const manual = getManualFee(charge);
    const amount = manual ?? cloudChargeCost(charge) ?? estimateChargeRecord(charge, tariff, getRate?.(charge))?.cost;
    if (amount === undefined) continue;
    if (manual !== undefined) result.manualCount++;
    if (charge.type === 'ac' || charge.type === 'dc') result[charge.type] = (result[charge.type] ?? 0) + amount;
    result.total = (result.total ?? 0) + amount;
    result.count++;
  }
  return result;
}

export function chargeWindowStart(days: number, now = Date.now()) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  return start.getTime();
}
