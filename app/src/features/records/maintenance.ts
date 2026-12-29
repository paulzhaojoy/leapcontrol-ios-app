// 保养周期口径（从购车起按累计里程、累计天数计算）：
// - 首保：3000km 或 3 个月（按 90 天折算）
// - 后续：每 10000km 或 1 年（按 365 天累计）
export const maintenancePlan = {
  firstKm: 3000,
  firstDays: 90,
  intervalKm: 10000,
  intervalDays: 365,
} as const;

export type MaintenanceRemaining = {
  days: number | null;
  km: number | null;
  nextDay: number | null;
  nextKm: number | null;
};

const valid = (n: number | null | undefined): n is number => n != null && Number.isFinite(n) && n >= 0;

/** 距下一个时间保养节点的剩余天数，到点当天返回 0。 */
export function remainingDays(days: number | null | undefined): { days: number | null; next: number | null } {
  if (!valid(days)) return { days: null, next: null };
  const { firstDays, intervalDays } = maintenancePlan;
  const next = days <= firstDays ? firstDays : Math.ceil(days / intervalDays) * intervalDays;
  return { days: Math.max(0, next - days), next };
}

/** 距下一个里程保养节点的剩余公里数，到点当天/当公里返回 0。 */
export function remainingKm(km: number | null | undefined): { km: number | null; next: number | null } {
  if (!valid(km)) return { km: null, next: null };
  const { firstKm, intervalKm } = maintenancePlan;
  const next = km <= firstKm ? firstKm : firstKm + Math.ceil((km - firstKm) / intervalKm) * intervalKm;
  return { km: Math.max(0, Math.ceil(next - km)), next };
}

export function maintenanceRemaining(km?: number | null, days?: number | null): MaintenanceRemaining {
  const d = remainingDays(days);
  const k = remainingKm(km);
  return { days: d.days, nextDay: d.next, km: k.km, nextKm: k.next };
}
