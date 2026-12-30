import { estimateSocEnergy, socPercent } from './vehicleEnergy.ts';

export type ChargeEstimateReading = {
  remainingChargeMinutes?: number | null;
  soc: number | null;
  power: number | null;
};

export type ChargeEstimate = {
  minutes: number;
  source: 'vehicle' | 'power' | 'reached';
  target: number | null;
};

// 预计剩余充电时间：优先使用车辆上报值（车端能计入涓流与均衡阶段），
// 无有效上报时按当前充电功率和当前 SOC→目标电量估算。
export function chargeEstimate(reading: ChargeEstimateReading, limit: number | null, capacityKwh: number | null): ChargeEstimate | null {
  const soc = socPercent(reading.soc);
  const target = socPercent(limit);
  const { remainingChargeMinutes: reported, power } = reading;
  if (reported != null && reported > 0 && reported < 0xffff) {
    return { minutes: Math.ceil(reported), source: 'vehicle' as const,
      target: target && (soc === null || soc < target) ? target : null };
  }
  if (target && soc !== null && soc >= target) return { minutes: 0, source: 'reached' as const, target };
  // 1177 × 1178 给出的是电池侧功率，不含电网充电损耗，不再叠加电价里的充电效率。
  const kwh = estimateSocEnergy(soc, target, capacityKwh);
  if (!kwh || kwh < 0 || !Number.isFinite(kwh) || !power || power < 0 || !Number.isFinite(power)) return null;
  const minutes = Math.ceil(kwh * 60 / power);
  return Number.isSafeInteger(minutes) ? { minutes, source: 'power' as const, target } : null;
}

export function chargeEstimateDuration(minutes: number) {
  const total = Math.max(0, Math.round(minutes));
  return { hours: Math.floor(total / 60), minutes: total % 60 };
}
