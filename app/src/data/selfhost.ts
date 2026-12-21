/**
 * 自有云同步（selfhost）：把行程 / 充电记录双向同步到用户自己的腾讯云 CloudBase。
 *
 * 协议与「零控 0.1.34」保持一致：
 *   GET  /api/records?vin=xxx  -> { trips: SelfhostTrip[], charges: SelfhostCharge[] }
 *   POST /api/trips            -> body = { ...trip, vin }
 *   POST /api/charges          -> body = { ...charge, vin }
 *   GET  /api/health
 * 所有请求带 Authorization: Bearer <token>。
 *
 * 默认服务器地址即用户已部署的腾讯云 CloudBase 网关（HTTPS）；
 * 可在 localStorage 里用 selfhost-config-v2 覆盖 { baseUrl, token }。
 */
import type { Charge, Trip } from './ha/measurements';
import { readSetting, saveSetting } from './localDatabase.ts';

export const SELFHOST_CONFIG_KEY = 'selfhost-config-v2';
export const SELFHOST_DEVICE_KEY = 'selfhost-device-id';

/** 用户自建腾讯云 CloudBase HTTP 网关（体验版 fantastic-roadrunner-d6a79991458） */
export const DEFAULT_BASE_URL = 'https://fantastic-roadrunner-d6a79991458-1257782065.ap-shanghai.app.tcloudbase.com';
/**
 * 访问令牌。与云端 ADMIN_TOKEN 对应，只用于本 App 与自有云之间的记录同步。
 * 如需更换，可在 localStorage 的 selfhost-config-v2 里覆盖 token，无需改代码重新打包。
 */
export const DEFAULT_TOKEN = '7cf86a9bf2baf34e8be4b7d3b0bf438c';

export type SelfhostConfig = { baseUrl: string; token: string };

/** 同步开关与状态：设置页「腾讯云同步」入口读写这些字段 */
export const SELFHOST_ENABLED_KEY = 'selfhost-enabled-v2';
export const SELFHOST_STATUS_KEY = 'selfhost-status-v2';

export type SelfhostStatus = {
  enabled: boolean;
  lastSyncAt: number | null;
  tripCount: number;
  chargeCount: number;
  lastError: string | null;
};

export function defaultSelfhostStatus(): SelfhostStatus {
  return { enabled: true, lastSyncAt: null, tripCount: 0, chargeCount: 0, lastError: null };
}

export function readSelfhostStatus(): SelfhostStatus {
  const fallback = defaultSelfhostStatus();
  try {
    const saved = readSetting<Partial<SelfhostStatus> | null>(SELFHOST_STATUS_KEY, null);
    return saved ? { ...fallback, ...saved } : fallback;
  } catch { return fallback; }
}

export function writeSelfhostStatus(next: SelfhostStatus): SelfhostStatus {
  saveSetting(SELFHOST_STATUS_KEY, next);
  return next;
}

export function selfhostConfig(): SelfhostConfig {
  try {
    const saved = readSetting<SelfhostConfig | null>(SELFHOST_CONFIG_KEY, null);
    if (saved && saved.baseUrl && saved.token) {
      return { baseUrl: saved.baseUrl.replace(/\/+$/, ''), token: saved.token };
    }
  } catch { /* 忽略损坏的本地配置 */ }
  return { baseUrl: DEFAULT_BASE_URL, token: DEFAULT_TOKEN };
}

export function setSelfhostConfig(config: SelfhostConfig) {
  saveSetting(SELFHOST_CONFIG_KEY, {
    baseUrl: config.baseUrl.replace(/\/+$/, ''),
    token: config.token,
  });
}

export function resetSelfhostConfig() {
  try { localStorage.removeItem(SELFHOST_CONFIG_KEY); } catch { /* noop */ }
}

export function selfhostDeviceId(): string {
  try {
    const existing = localStorage.getItem(SELFHOST_DEVICE_KEY);
    if (existing) return existing;
    const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(SELFHOST_DEVICE_KEY, id);
    return id;
  } catch {
    return 'web-' + (typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 48) : 'unknown');
  }
}

function authHeaders(config: SelfhostConfig): Record<string, string> {
  return { Authorization: `Bearer ${config.token}`, 'Content-Type': 'application/json' };
}

async function request(method: string, url: string, config: SelfhostConfig, body?: unknown, timeoutMs = 10000) {
  const res = await fetch(url, {
    method,
    headers: authHeaders(config),
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

/* ---------------- 序列化：与零控字段结构对齐 ---------------- */

const num = (v: unknown): number | null => {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return v;
};
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const positionOf = (t: Trip) => {
  const first = t.route?.[0];
  return first && typeof first.lat === 'number' && typeof first.lon === 'number'
    ? { lat: first.lat, lon: first.lon, coordinate: first.coordinate === 'wgs84' ? 'wgs84' : 'gcj02' }
    : null;
};

/** 行程 -> 上传 JSON（零控 /api/trips 结构） */
export function serializeTrip(trip: Trip, vin: string) {
  return {
    id: trip.id,
    source: 'live',
    startedAt: trip.startedAt,
    endedAt: trip.endedAt,
    distanceKm: num(trip.distanceKm),
    durationMin: num(trip.durationMin),
    avgSpeedKmh: num(trip.avgSpeedKmh),
    pointCount: trip.pointCount ?? (trip.route?.length ?? null),
    energyKwh: num(trip.energyKwh),
    efficiency: num(trip.efficiency),
    socStart: num(trip.socStart),
    socEnd: num(trip.socEnd),
    kwh: num(trip.energyKwh),
    cost: null,
    type: 'unknown',
    partial: trip.gap === true,
    route: arr(trip.route),
    speeds: arr(trip.speeds),
    socSamples: arr(trip.socSamples),
    batteryTemperatures: arr(trip.batteryTemperatures),
    position: positionOf(trip),
    powers: [],
    powerTimeline: [],
    vin,
  };
}

/** 充电 -> 上传 JSON（零控 /api/charges 结构） */
export function serializeCharge(charge: Charge, vin: string) {
  return {
    id: charge.id,
    source: 'live',
    startedAt: charge.startedAt,
    endedAt: charge.endedAt,
    type: charge.type === 'ac' || charge.type === 'dc' ? charge.type : 'unknown',
    partial: charge.partial === true,
    kwh: num(charge.kwh),
    socStart: num(charge.socStart),
    socEnd: num(charge.socEnd),
    cost: num(charge.cost),
    route: [],
    speeds: [],
    socSamples: arr(charge.socSamples),
    batteryTemperatures: arr(charge.batteryTemperatures),
    position: charge.position ?? null,
    powers: arr(charge.powers),
    powerTimeline: arr(charge.powerTimeline),
    energyBasis: charge.energyBasis ?? null,
    vin,
  };
}

/* ---------------- 反序列化：云端记录 -> 本地结构 ---------------- */

function n(v: unknown): number | null { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function point(v: unknown) {
  if (!v || typeof v !== 'object') return null;
  const p = v as Record<string, unknown>;
  const lat = n(p.lat), lon = n(p.lon);
  if (lat == null || lon == null) return null;
  return { at: n(p.at) ?? 0, lat, lon, coordinate: p.coordinate === 'wgs84' ? 'wgs84' as const : 'gcj02' as const };
}

export function deserializeTrip(raw: Record<string, unknown>): Trip | null {
  const id = String(raw.id ?? '');
  const startedAt = n(raw.startedAt ?? raw.started_at);
  if (!id || startedAt == null) return null;
  const route = arr(raw.route).map(point).filter(Boolean) as NonNullable<ReturnType<typeof point>>[];
  return {
    id,
    source: 'live',
    startedAt,
    endedAt: n(raw.endedAt ?? raw.ended_at),
    distanceKm: n(raw.distanceKm ?? raw.distance_km),
    durationMin: n(raw.durationMin ?? raw.duration_min),
    energyKwh: n(raw.energyKwh ?? raw.energy_kwh ?? raw.kwh),
    efficiency: n(raw.efficiency),
    avgSpeedKmh: n(raw.avgSpeedKmh ?? raw.avg_speed_kmh),
    pointCount: n(raw.pointCount ?? raw.point_count) ?? route.length,
    complete: true,
    gap: false,
    route,
    speeds: arr(raw.speeds) as Trip['speeds'],
    socStart: n(raw.socStart ?? raw.soc_start),
    socEnd: n(raw.socEnd ?? raw.soc_end),
    socSamples: arr(raw.socSamples ?? raw.soc_samples) as Trip['socSamples'],
    batteryTemperatures: arr(raw.batteryTemperatures ?? raw.battery_temps) as Trip['batteryTemperatures'],
  } as Trip;
}

export function deserializeCharge(raw: Record<string, unknown>): Charge | null {
  const id = String(raw.id ?? '');
  const startedAt = n(raw.startedAt ?? raw.started_at);
  if (!id || startedAt == null) return null;
  const kind = String(raw.type ?? '').toLowerCase();
  return {
    id,
    source: 'live',
    startedAt,
    endedAt: n(raw.endedAt ?? raw.ended_at),
    type: kind === 'ac' || kind === 'dc' ? kind : 'unknown',
    kwh: n(raw.kwh),
    gridKwh: n(raw.gridKwh ?? raw.grid_kwh),
    socStart: n(raw.socStart ?? raw.soc_start),
    socEnd: n(raw.socEnd ?? raw.soc_end),
    cost: n(raw.cost),
    partial: raw.partial === true,
    position: point(raw.position) ?? undefined,
    powers: arr(raw.powers) as Charge['powers'],
    powerTimeline: arr(raw.powerTimeline ?? raw.power_timeline) as Charge['powerTimeline'],
    socSamples: arr(raw.socSamples ?? raw.soc_samples) as Charge['socSamples'],
    batteryTemperatures: arr(raw.batteryTemperatures ?? raw.battery_temps) as Charge['batteryTemperatures'],
    energyBasis: raw.energyBasis === 'official' ? 'official' : raw.energyBasis === 'soc' ? 'soc' : undefined,
  } as Charge;
}

/* ---------------- 网络操作 ---------------- */

export type SelfhostRecords = { trips: Trip[]; charges: Charge[] };

export async function fetchSelfhostRecords(vin: string): Promise<SelfhostRecords> {
  const config = selfhostConfig();
  if (!config.token) return { trips: [], charges: [] };
  const url = `${config.baseUrl}/api/records${vin ? `?vin=${encodeURIComponent(vin)}` : ''}`;
  const { status, data } = await request('GET', url, config);
  if (status < 200 || status >= 300) throw new Error(`服务器返回 ${status}`);
  const payload = (data ?? {}) as Record<string, unknown>;
  return {
    trips: arr(payload.trips).map(r => deserializeTrip(r as Record<string, unknown>)).filter(Boolean) as Trip[],
    charges: arr(payload.charges).map(r => deserializeCharge(r as Record<string, unknown>)).filter(Boolean) as Charge[],
  };
}

export type SelfhostPushResult = { sent: number; failed: number };

export async function pushTrips(trips: Trip[], vin: string): Promise<SelfhostPushResult> {
  if (!trips.length) return { sent: 0, failed: 0 };
  const config = selfhostConfig();
  if (!config.token) return { sent: 0, failed: 0 };
  const url = `${config.baseUrl}/api/trips`;
  const results = await Promise.allSettled(trips.map(t => request('POST', url, config, serializeTrip(t, vin))));
  const failed = results.filter(r => r.status === 'rejected' || !(r.value.status >= 200 && r.value.status < 300)).length;
  return { sent: results.length - failed, failed };
}

export async function pushCharges(charges: Charge[], vin: string): Promise<SelfhostPushResult> {
  if (!charges.length) return { sent: 0, failed: 0 };
  const config = selfhostConfig();
  if (!config.token) return { sent: 0, failed: 0 };
  const url = `${config.baseUrl}/api/charges`;
  const results = await Promise.allSettled(charges.map(c => request('POST', url, config, serializeCharge(c, vin))));
  const failed = results.filter(r => r.status === 'rejected' || !(r.value.status >= 200 && r.value.status < 300)).length;
  return { sent: results.length - failed, failed };
}

export async function selfhostHealth(): Promise<{ ok: boolean; reason: string }> {
  const config = selfhostConfig();
  if (!config.token) return { ok: false, reason: 'unconfigured' };
  try {
    const ping = await request('GET', `${config.baseUrl}/api/health`, config);
    if (ping.status < 200 || ping.status >= 300) return { ok: false, reason: 'unreachable' };
    const records = await request('GET', `${config.baseUrl}/api/records`, config);
    if (records.status >= 200 && records.status < 300) return { ok: true, reason: 'online' };
    if (records.status === 401) return { ok: false, reason: 'unauthorized' };
    if (records.status === 403) return { ok: false, reason: 'forbidden' };
    return { ok: false, reason: 'error' };
  } catch { return { ok: false, reason: 'unreachable' }; }
}

export async function heartbeat(appVersion: string | null): Promise<void> {
  const config = selfhostConfig();
  if (!config.token) return;
  try {
    await request('POST', `${config.baseUrl}/api/devices/heartbeat`, config, {
      deviceId: selfhostDeviceId(),
      platform: 'ios',
      appVersion,
    });
  } catch { /* 心跳失败不影响主流程 */ }
}
