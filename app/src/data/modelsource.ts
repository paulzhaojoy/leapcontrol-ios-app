/**
 * 魔搭创空间采集源（ModelScope lp-tracker-ms）：云端 24 小时轮询零跑只读接口，
 * 自动切分行程 / 充电并存入魔搭持久盘。本模块是行程/充电记录的唯一来源，
 * 只负责从该服务**拉取**记录并映射成零控的 Trip / Charge 结构。
 *
 * 协议（服务鉴权头为 X-Tracker-Secret，不是 Bearer）：
 *   GET /health                         -> { status, service, version }
 *   GET /api/trips?vin=&limit=          -> { trips: MS trip[], count, live_vehicle }
 *   GET /api/tracks?trip_id=&vin=       -> { points: MS point[], count, coord_system }
 *   GET /api/charge-ledger?vin=&limit=  -> { vin, anchor, cycles: MS cycle[], pricing }
 *   GET /api/parked-drains?vin=&limit=   -> { vin, items: MS parked drain[], count }
 *   GET /api/parked-drains/live?vin=     -> { vin, active, watch, live_vehicle, error? }
 *   GET /api/health-snapshots?vin=&limit= -> { vin, items: MS daily health snapshot[], count }
 *   POST /api/trips/stop                -> { ok, stopped, trip_id, end_time_ms, message }
 *
 * 配置存 localStorage：modelscope-config-v1 = { baseUrl, secret }
 * baseUrl 即魔搭 .ms.show 域名，secret 即创空间密文变量 API_SECRET。
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Charge, ChargeExt, CurvePoint, Trip, MetricSample, TrackSample } from './ha/measurements';
import type { Point } from './ha/measurements';
import type { LiveVehicles } from './cloud/LiveClient';
import { deleteDatasetsWithPrefix, readDataset, readSetting, saveDataset, saveSetting } from './localDatabase.ts';
import { secureGet } from '../platform/secure.ts';

export const MODELSCOPE_CONFIG_KEY = 'modelscope-config-v1';
export const MODELSCOPE_STATUS_KEY = 'modelscope-status-v1';

export type ModelScopeConfig = { baseUrl: string; secret: string };

export type ModelScopeStatus = {
  configured: boolean;
  lastSyncAt: number | null;
  cachedAt: number | null;
  offline: boolean;
  tripCount: number;
  chargeCount: number;
  lastError: string | null;
};

export function defaultModelScopeStatus(): ModelScopeStatus {
  return { configured: false, lastSyncAt: null, cachedAt: null, offline: false, tripCount: 0, chargeCount: 0, lastError: null };
}

export function readModelScopeStatus(): ModelScopeStatus {
  try {
    const saved = readSetting<Partial<ModelScopeStatus> | null>(MODELSCOPE_STATUS_KEY, null);
    return saved ? { ...defaultModelScopeStatus(), ...saved } : defaultModelScopeStatus();
  } catch { return defaultModelScopeStatus(); }
}

export function writeModelScopeStatus(next: ModelScopeStatus): ModelScopeStatus {
  saveSetting(MODELSCOPE_STATUS_KEY, next);
  return next;
}

export function modelScopeConfig(): ModelScopeConfig {
  try {
    const saved = readSetting<ModelScopeConfig | null>(MODELSCOPE_CONFIG_KEY, null);
    if (saved && saved.baseUrl && saved.secret) {
      return { baseUrl: saved.baseUrl.replace(/\/+$/, ''), secret: saved.secret };
    }
  } catch { /* 忽略损坏的本地配置 */ }
  return { baseUrl: '', secret: '' };
}

export function setModelScopeConfig(config: ModelScopeConfig) {
  saveSetting(MODELSCOPE_CONFIG_KEY, {
    baseUrl: config.baseUrl.replace(/\/+$/, ''),
    secret: config.secret,
  });
}

function headers(config: ModelScopeConfig): Record<string, string> {
  return { 'X-Tracker-Secret': config.secret, 'Content-Type': 'application/json' };
}

async function request(method: string, url: string, config: ModelScopeConfig, timeoutMs = 12000, body?: unknown) {
  // 魔搭网关的 CORS 白名单不含 X-Tracker-Secret，WebView fetch 带该头会被预检拦截
  // （TypeError: Failed to fetch）。原生平台走 CapacitorHttp 原生网络层，不受 CORS 限制。
  const payload = body === undefined ? undefined : JSON.stringify(body);
  if (Capacitor.isNativePlatform()) {
    const res = await CapacitorHttp.request({
      url, method, headers: headers(config),
      connectTimeout: timeoutMs, readTimeout: timeoutMs,
      responseType: 'text', data: payload,
    });
    let data: unknown = null;
    const text = typeof res.data === 'string' ? res.data : JSON.stringify(res.data ?? null);
    try { data = text && text !== 'null' ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data };
  }
  const res = await fetch(url, {
    method,
    headers: headers(config),
    cache: 'no-store',
    signal: AbortSignal.timeout(timeoutMs),
    body: payload,
  });
  const text = await res.text();
  let data: unknown = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

/* ---------------- 字段映射：魔搭记录 -> 零控 Trip / Charge ---------------- */

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const arr = (v: unknown): Record<string, unknown>[] =>
  Array.isArray(v) ? v.filter(x => x && typeof x === 'object') as Record<string, unknown>[] : [];

const MS_TRIP_PREFIX = 'ms-';
const MS_CHARGE_PREFIX = 'msc-';

function msPoint(raw: Record<string, unknown>): Point | null {
  const lat = num(raw.lat), lon = num(raw.lon);
  if (lat == null || lon == null || (!lat && !lon)) return null;
  const coord = String(raw.coord_system ?? raw.coordinate ?? 'GCJ02').toUpperCase();
  return {
    at: num(raw.ts_ms ?? raw.at) ?? 0,
    lat, lon,
    coordinate: coord === 'WGS84' ? 'wgs84' : coord === 'GCJ02' ? 'gcj02' : 'unknown',
  };
}

/** 魔搭下发的地名：仅接受非坐标文本，未配高德 Key 时的「经度,纬度」透传不算已翻译。 */
export function cloudPlaceText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const text = v.trim();
  return text && !/^-?\d+(?:\.\d+)?,-?\d+(?:\.\d+)?$/.test(text) ? text : null;
}

/** 魔搭 trip -> 零控 Trip（route 由 /api/tracks 填充，缺省时用起终点两点） */
export function mapModelscopeTrip(raw: Record<string, unknown>, points: Record<string, unknown>[] = []): Trip | null {
  const id = num(raw.id);
  const startedAt = num(raw.start_time_ms ?? raw.startedAt);
  if (id == null || startedAt == null) return null;
  const status = String(raw.status ?? 'completed').toLowerCase();
  // 云端 active 行程的 end_time_ms 只是最后已知采样时刻，不是真正结束时间；
  // App 必须把它显示为「进行中」，否则无法识别当前行程，也不能正确提示手动结束。
  const endedAt = status === 'active' ? null : num(raw.end_time_ms ?? raw.endedAt);
  const distanceKm = num(raw.distance_km ?? raw.distanceKm);
  let route = points.map(msPoint).filter(Boolean) as Point[];
  if (!route.length) {
    const start = msPoint({ lat: raw.start_lat, lon: raw.start_lon, ts_ms: startedAt, coord_system: 'GCJ02' });
    const end = endedAt != null ? msPoint({ lat: raw.end_lat, lon: raw.end_lon, ts_ms: endedAt, coord_system: 'GCJ02' }) : null;
    route = [start, end].filter(Boolean) as Point[];
  }
  const ec = [raw.driver_ec_kwh, raw.ac_ec_kwh, raw.other_ec_kwh].map(num).filter((v): v is number => v != null);
  const energyKwh = ec.length ? ec.reduce((a, b) => a + b, 0) : num(raw.energy_kwh);
  // 表显续航优先取行程起止字段，缺失时从轨迹点的 remaining_range_km 首尾兜底。
  const pointRanges = points.map(p => num(p.remaining_range_km)).filter((v): v is number => v != null && v >= 0);
  const rangeStartKm = num(raw.start_range_km) ?? (pointRanges.length ? pointRanges[0] : null);
  const rangeEndKm = num(raw.end_range_km) ?? (pointRanges.length ? pointRanges[pointRanges.length - 1] : null);
  // CLTC 起止续航只取真实保存的 3257 值（trips 字段，缺时从轨迹点 cltc_range_km 首尾兜底），
  // 与魔搭 6.0.53/54 同口径，历史未采到时保持 null，不借用表显续航推算。
  const cltcKm = (v: unknown): number | null => {
    const n = num(v);
    return n != null && n > 0 ? n : null;
  };
  const cltcPointRanges = points.map(p => cltcKm(p.cltc_range_km)).filter((v): v is number => v != null);
  const cltcRangeStartKm = cltcKm(raw.start_cltc_range_km) ?? (cltcPointRanges.length ? cltcPointRanges[0] : null);
  const cltcRangeEndKm = cltcKm(raw.end_cltc_range_km) ?? (cltcPointRanges.length ? cltcPointRanges[cltcPointRanges.length - 1] : null);
  const durationMin = endedAt != null ? Math.max(0, Math.round((endedAt - startedAt) / 60000)) : null;
  const avgSpeedKmh = distanceKm != null && durationMin != null && durationMin > 0
    ? Math.round(distanceKm / (durationMin / 60) * 10) / 10 : num(raw.max_speed_kmh);
  const speeds = points.map(p => ({ at: num(p.ts_ms ?? p.at) ?? 0, value: num(p.speed_kmh ?? p.speed) }))
    .filter(s => s.value != null) as { at: number; value: number }[];
  const socSamples = points.map(p => ({ at: num(p.ts_ms ?? p.at) ?? 0, value: num(p.soc) }))
    .filter(s => s.value != null) as { at: number; value: number | null }[];
  const interiorTempSamples = points.map(p => ({ at: num(p.ts_ms ?? p.at) ?? 0, value: num(p.interior_temp_c) }))
    .filter(s => s.value != null) as MetricSample[];
  const telemetry = points.map(p => {
    const at = num(p.ts_ms ?? p.at) ?? 0;
    const voltage = num(p.voltage_v);
    const current = num(p.current_a);
    return {
      at,
      value: num(p.speed_kmh ?? p.speed),
      soc: num(p.soc),
      position: msPoint(p),
      voltage,
      current,
      power: voltage != null && current != null ? voltage * current / 1000 : null,
      batteryTemp: num(p.battery_temp_c),
      interiorTemp: num(p.interior_temp_c),
    } as TrackSample;
  }).filter(s => s.position || s.value != null || s.power != null || s.batteryTemp != null);
  return {
    id: MS_TRIP_PREFIX + id,
    source: 'live',
    startedAt,
    endedAt,
    distanceKm,
    durationMin,
    energyKwh,
    efficiency: distanceKm != null && energyKwh != null && distanceKm > 0
      ? Math.round(energyKwh / distanceKm * 1000) / 10 : null,
    avgSpeedKmh,
    pointCount: num(raw.point_count) ?? route.length,
    complete: String(raw.status ?? 'completed').toLowerCase() === 'completed',
    gap: String(raw.status ?? '').toLowerCase() === 'interrupted',
    route,
    speeds,
    socStart: num(raw.start_soc),
    socEnd: num(raw.end_soc),
    socSamples,
    startOdometerKm: num(raw.start_mileage),
    endOdometerKm: num(raw.end_mileage),
    rangeStartKm,
    rangeEndKm,
    cltcRangeStartKm,
    cltcRangeEndKm,
    startLocation: cloudPlaceText(raw.start_location),
    endLocation: cloudPlaceText(raw.end_location),
    // ⚠️ 服务端已存但此前 App 未映射的字段
    maxSpeedKmh: num(raw.max_speed_kmh),
    interiorTempSamples,
    telemetry,
    sampleRatioPct: num(raw.sample_ratio_pct),
    sampleCount: num(raw.sample_count),
    expectedSampleCount: num(raw.expected_sample_count),
    estimatedCostCny: num(raw.est_cost_cny),
    idleWaitSec: num(raw.idle_wait_sec),
  } as Trip;
}

/** 魔搭 charge_cycle -> 零控 Charge */
export function mapModelscopeCharge(raw: Record<string, unknown>): Charge | null {
  const startedAt = num(raw.start_time_ms ?? raw.startedAt);
  // 旧版服务端 cycles[] 未返回主键 id，用开始时间戳兜底，避免整条充电被过滤
  const id = num(raw.id) ?? startedAt;
  if (id == null || startedAt == null) return null;
  const endedAt = num(raw.end_time_ms ?? raw.endedAt);
  const inProgress = raw.is_in_progress === 1 || raw.is_in_progress === true;
  const fast = raw.is_fast_charge === 1 || raw.is_fast_charge === true;
  const energySlices = arr(raw.energy_slices).map(s => ({
    s: num(s.s) ?? num(s.start_time_ms) ?? 0,
    e: num(s.e) ?? num(s.end_time_ms) ?? 0,
    kwh: num(s.kwh) ?? num(s.energy_kwh) ?? 0,
  })).filter(s => s.s > 0 && s.e > s.s && s.kwh > 0);
  const extRaw = raw.ext && typeof raw.ext === 'object' ? raw.ext as Record<string, unknown> : null;
  const str = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : null;
  const curve = (v: unknown): CurvePoint[] | undefined => {
    const pts = arr(v).map(p => ({ t: num(p.t), v: num(p.v) }))
      .filter((p): p is CurvePoint => p.t != null && p.v != null)
      .sort((a, b) => a.t - b.t);
    return pts.length ? pts : undefined;
  };
  const ext: ChargeExt | undefined = extRaw ? {
    cltcStartKm: num(extRaw.cltc_start_km),
    cltcEndKm: num(extRaw.cltc_end_km),
    cltcGainKm: num(extRaw.cltc_gain_km),
    dynamicRangeStartKm: num(extRaw.dynamic_range_start_km),
    dynamicRangeEndKm: num(extRaw.dynamic_range_end_km),
    dynamicRangeGainKm: num(extRaw.dynamic_range_gain_km),
    tempSamples: curve(extRaw.temp_samples),
    rangeSamples: curve(extRaw.range_samples),
    cltcSamples: curve(extRaw.cltc_samples),
    sohPct: num(extRaw.soh_pct),
    sohSinglePct: num(extRaw.soh_single_pct),
    sohSamples: num(extRaw.soh_samples),
    sohNominalKwh: num(extRaw.soh_nominal_kwh),
    sampleRatioPct: num(extRaw.sample_ratio_pct),
    sampleCount: num(extRaw.sample_count),
    expectedSampleCount: num(extRaw.expected_sample_count),
    durationMin: num(extRaw.duration_min),
    maxPowerKw: num(extRaw.max_power_kw),
    minPowerKw: num(extRaw.min_power_kw),
    avgPowerKw: num(extRaw.avg_power_kw),
    longestPowerMin: num(extRaw.longest_power_min),
    highPowerRatioPct: num(extRaw.high_power_ratio_pct),
    derateNote: str(extRaw.derate_note),
    anomalyNote: str(extRaw.anomaly_note),
    replenishSpeedKmh: num(extRaw.replenish_speed_kmh),
    costCny: num(extRaw.cost_cny),
    pricePerKwh: num(extRaw.price_per_kwh),
    costPerKmCny: num(extRaw.cost_per_km_cny),
    manualPriceCny: num(extRaw.manual_price_cny),
    locationText: str(extRaw.location_text),
    startLat: num(extRaw.start_lat),
    startLon: num(extRaw.start_lon),
    startMileageKm: num(extRaw.start_mileage_km),
    endMileageKm: num(extRaw.end_mileage_km),
    prevOdometerKm: num(extRaw.prev_odometer_km),
    currentOdometerKm: num(extRaw.current_odometer_km),
    drivenAfterKm: num(extRaw.driven_after_km),
    drivenAfterNote: str(extRaw.driven_after_note),
    sourceNote: str(extRaw.source_note),
  } : undefined;
  // 魔搭未配置 AMAP_WEB_KEY 时透传「经度,纬度」，由手机端用本机高德 Key 反查地址
  const coord = (() => {
    const lat = num(extRaw?.start_lat), lon = num(extRaw?.start_lon);
    if (lat != null && lon != null && Math.abs(lat) <= 90 && Math.abs(lon) <= 180) return { lat, lon };
    const text = str(extRaw?.location_text);
    if (text) {
      const parts = text.split(',').map(v => Number(v.trim()));
      if (parts.length === 2 && parts.every(Number.isFinite) &&
          Math.abs(parts[0]) <= 180 && Math.abs(parts[1]) <= 90) {
        return { lon: parts[0], lat: parts[1] };
      }
    }
    return null;
  })();
  return {
    id: MS_CHARGE_PREFIX + id,
    source: 'live',
    startedAt,
    endedAt: inProgress ? null : endedAt,
    type: fast ? 'dc' : 'ac',
    kwh: num(raw.energy_kwh ?? raw.kwh),
    gridKwh: null,
    socStart: num(raw.start_soc),
    socEnd: num(raw.end_soc),
    cost: null,
    partial: inProgress || raw.soc_estimated === 1,
    position: coord ? { at: startedAt, lat: coord.lat, lon: coord.lon, coordinate: 'gcj02' } : undefined,
    // ⚠️ 服务端已存但此前 App 未映射的字段
    anchorOdometerKm: num(raw.anchor_odometer_km),
    settledDrivenKm: num(extRaw?.driven_after_km) ?? num(raw.settled_driven_km),
    energySlices,
    ext,
  } as Charge;
}

/* ---------------- 网络操作 ---------------- */

export type ModelScopeRecords = { trips: Trip[]; charges: Charge[] };

/** 魔搭记录离线快照：按 VIN 存入 IndexedDB，魔搭休眠或断网时仍可查看已同步的行程/充电/驻车/电池温度。 */
export type ModelScopeCache = {
  vin: string;
  savedAt: number;
  records: ModelScopeRecords;
  parkedDrains: ParkedDrain[];
  liveParked: LiveParkedDrain;
  healthSnapshots: HealthSnapshot[];
};
const MS_CACHE_PREFIX = 'modelscope-cache-v1:';
const msCacheKey = (vin: string) => MS_CACHE_PREFIX + (vin || '_default');
export const readModelScopeCache = (vin: string) => readDataset<ModelScopeCache>(msCacheKey(vin));
export const writeModelScopeCache = (vin: string, payload: Omit<ModelScopeCache, 'vin' | 'savedAt'>) =>
  saveDataset(msCacheKey(vin), { vin, savedAt: Date.now(), ...payload } satisfies ModelScopeCache);
export const clearModelScopeCache = () => deleteDatasetsWithPrefix(MS_CACHE_PREFIX);

const officialStatsCacheKey = (vin: string) => MS_CACHE_PREFIX + 'official-stats:' + (vin || '_default');
const officialChargesCacheKey = (vin: string) => MS_CACHE_PREFIX + 'official-charges:' + (vin || '_default');

/** 官方统计/充电请求失败或离线时，回退到最近一次成功同步的 IndexedDB 快照。 */
export async function offlineCacheFallback<T>(
  key: string,
  error: unknown,
  read: (key: string) => Promise<T | undefined> = readDataset<T>,
): Promise<T> {
  const cached = await read(key).catch(() => undefined);
  if (cached) return cached;
  throw error;
}

async function fetchTracks(config: ModelScopeConfig, tripId: number, vin: string): Promise<Record<string, unknown>[]> {
  const url = `${config.baseUrl}/api/tracks?trip_id=${tripId}${vin ? `&vin=${encodeURIComponent(vin)}` : ''}`;
  try {
    const { status, data } = await request('GET', url, config);
    if (status < 200 || status >= 300) return [];
    return arr((data as Record<string, unknown>)?.points);
  } catch { return []; }
}

export async function fetchModelScopeRecords(vin: string): Promise<ModelScopeRecords> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) return { trips: [], charges: [] };
  const vinQuery = vin ? `?vin=${encodeURIComponent(vin)}&limit=500` : '?limit=500';
  const [tripRes, chargeRes] = await Promise.all([
    request('GET', `${config.baseUrl}/api/trips${vinQuery}`, config),
    request('GET', `${config.baseUrl}/api/charge-ledger${vin ? `?vin=${encodeURIComponent(vin)}&limit=2000` : '?limit=2000'}`, config),
  ]);
  if (tripRes.status >= 400 && chargeRes.status >= 400) {
    throw new Error(`魔搭服务返回 ${tripRes.status}/${chargeRes.status}`);
  }
  const tripRows = arr((tripRes.data as Record<string, unknown>)?.trips);
  // 逐段拉取轨迹点用于地图回放；并发上限 8，失败时降级为起终点两点
  const pointsByTrip = new Map<number, Record<string, unknown>[]>();
  for (let i = 0; i < tripRows.length; i += 8) {
    const batch = tripRows.slice(i, i + 8);
    const results = await Promise.all(batch.map(row => fetchTracks(config, Number(row.id), vin)));
    batch.forEach((row, idx) => pointsByTrip.set(Number(row.id), results[idx]));
  }
  const trips = tripRows.map(row => mapModelscopeTrip(row, pointsByTrip.get(Number(row.id)) ?? []))
    .filter(Boolean) as Trip[];
  const cycles = arr((chargeRes.data as Record<string, unknown>)?.cycles);
  const charges = cycles.map(mapModelscopeCharge).filter(Boolean) as Charge[];
  return { trips, charges };
}

/* ---------------- 官方充电记录（魔搭官方统计库） ---------------- */

export type OfficialChargeItem = {
  charge_id: string | number;
  start_time_ms: number;
  end_time_ms: number | null;
  charge_type: string;
  energy_kwh: number | null;
  matched_ledger_energy_kwh: number | null;
  delta_kwh: number | null;
  matched: boolean;
  soc_start: number | null;
  soc_end: number | null;
  source: 'official' | 'local_ledger';
};

export type OfficialChargesResult = {
  vin: string;
  items: OfficialChargeItem[];
  count: number;
  source: string;
  note: string;
};

/** 只读魔搭官方充电记录接口；官方接口暂空时由魔搭返回本地账本兜底并标注 source。 */
export async function fetchOfficialCharges(vin: string): Promise<OfficialChargesResult> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) {
    return { vin, items: [], count: 0, source: 'unconfigured', note: '' };
  }
  const query = new URLSearchParams({ limit: '200' });
  if (vin) query.set('vin', vin);
  const cacheKey = officialChargesCacheKey(vin);
  try {
    const { status, data } = await request('GET', `${config.baseUrl}/api/official-charges?${query}`, config, 15000);
    if (status < 200 || status >= 300) throw new Error(`魔搭服务返回 ${status}`);
    const body = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const items = arr(body.items).map((row): OfficialChargeItem => ({
      charge_id: (row.charge_id ?? row.start_time_ms ?? '') as string | number,
      start_time_ms: num(row.start_time_ms) ?? 0,
      end_time_ms: num(row.end_time_ms),
      charge_type: String(row.charge_type ?? ''),
      energy_kwh: num(row.energy_kwh),
      matched_ledger_energy_kwh: num(row.matched_ledger_energy_kwh),
      delta_kwh: num(row.delta_kwh),
      matched: row.matched === true,
      soc_start: num(row.soc_start),
      soc_end: num(row.soc_end),
      source: row.source === 'local_ledger' ? 'local_ledger' : 'official',
    })).filter(row => row.start_time_ms > 0);
    const result: OfficialChargesResult = {
      vin: String(body.vin ?? vin),
      items,
      count: items.length,
      source: String(body.source ?? (items.length ? 'official' : 'ledger_fallback')),
      note: String(body.note ?? ''),
    };
    await saveDataset(cacheKey, result).catch(() => {});
    return result;
  } catch (error) {
    return offlineCacheFallback<OfficialChargesResult>(cacheKey, error);
  }
}

/* ---------------- 官方统计库（魔搭 /api/official-stats） ---------------- */

export type OfficialDailyRow = {
  day: string;
  mileage_km: number | null;
  energy_kwh: number | null;
  drive_ec: number | null;
  ac_ec: number | null;
  other_ec: number | null;
  status: string;
};

export type OfficialLifetimeSummary = {
  total_km: number | null;
  total_kwh: number | null;
  delivery_days: number | null;
  rank_percentile: string | null;
  rank_efficiency: number | null;
  fuel_average: number | null;
  day_key: string | null;
  updated_at_ms: number | null;
};

export type OfficialStatsResult = {
  vin: string;
  today: string;
  daily: OfficialDailyRow[];
  summary: OfficialLifetimeSummary | null;
};

/** 只读魔搭官方统计库：完整日明细（只含昨天及以前）+ 每日累计快照（总里程/总能耗/交付天数/排名/增程油耗）。 */
export async function fetchOfficialStats(vin: string): Promise<OfficialStatsResult> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) {
    return { vin, today: '', daily: [], summary: null };
  }
  const query = new URLSearchParams();
  if (vin) query.set('vin', vin);
  const url = `${config.baseUrl}/api/official-stats${query.toString() ? '?' + query : ''}`;
  const cacheKey = officialStatsCacheKey(vin);
  try {
    const { status, data } = await request('GET', url, config, 15000);
    if (status < 200 || status >= 300) throw new Error(`魔搭服务返回 ${status}`);
    const body = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const daily = arr(body.daily).map((row): OfficialDailyRow => ({
      day: String(row.day ?? ''),
      mileage_km: num(row.mileage_km),
      energy_kwh: num(row.energy_kwh),
      drive_ec: num(row.drive_ec),
      ac_ec: num(row.ac_ec),
      other_ec: num(row.other_ec),
      status: String(row.status ?? ''),
    })).filter(row => /^\d{4}-\d{2}-\d{2}$/.test(row.day));
    const raw = body.summary && typeof body.summary === 'object' ? body.summary as Record<string, unknown> : null;
    const summary: OfficialLifetimeSummary | null = raw ? {
      total_km: num(raw.total_km),
      total_kwh: num(raw.total_kwh),
      delivery_days: num(raw.delivery_days),
      rank_percentile: raw.rank_percentile ? String(raw.rank_percentile) : null,
      rank_efficiency: num(raw.rank_efficiency),
      fuel_average: num(raw.fuel_average),
      day_key: raw.day_key ? String(raw.day_key) : null,
      updated_at_ms: num(raw.updated_at_ms),
    } : null;
    const result: OfficialStatsResult = { vin: String(body.vin ?? vin), today: String(body.today ?? ''), daily, summary };
    await saveDataset(cacheKey, result).catch(() => {});
    return result;
  } catch (error) {
    return offlineCacheFallback<OfficialStatsResult>(cacheKey, error);
  }
}

/* ---------------- 驻车掉电记录 ---------------- */

/** 魔搭 parked_drain_logs -> App 驻车掉电记录（零经纬度，仅能量/时长/SOC/续航/温度）。 */
export type ParkedDrain = {
  id: string;
  startedAt: number;
  endedAt: number;
  durationHours: number;
  socStart: number | null;
  socEnd: number | null;
  socDropPct: number;
  energyKwh: number;
  sentryRatio: number;
  minBatteryTempC: number | null;
  startRangeKm: number | null;
  endRangeKm: number | null;
  odometerKm: number | null;
};

export function mapParkedDrain(raw: Record<string, unknown>): ParkedDrain | null {
  const id = num(raw.id);
  const startedAt = num(raw.start_time_ms);
  const endedAt = num(raw.end_time_ms);
  if (id == null || startedAt == null || endedAt == null) return null;
  const durationHours = num(raw.duration_hours) ?? Math.max(0, (endedAt - startedAt) / 3_600_000);
  return {
    id: `pd-${id}`,
    startedAt,
    endedAt,
    durationHours,
    socStart: num(raw.start_soc),
    socEnd: num(raw.end_soc),
    socDropPct: num(raw.soc_drop_pct) ?? Math.max(0, (num(raw.start_soc) ?? 0) - (num(raw.end_soc) ?? 0)),
    energyKwh: num(raw.energy_kwh) ?? 0,
    sentryRatio: num(raw.sentry_active_ratio) ?? 0,
    minBatteryTempC: num(raw.min_battery_temp_c),
    startRangeKm: num(raw.start_range_km),
    endRangeKm: num(raw.end_range_km),
    odometerKm: num(raw.odometer_km),
  };
}

/** 失败时抛错，由调用方按离线缓存逐项兜底，避免空响应覆盖已同步数据。 */
export async function fetchModelScopeParkedDrains(vin: string): Promise<ParkedDrain[]> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) return [];
  const query = vin ? `?vin=${encodeURIComponent(vin)}&limit=200` : '?limit=200';
  const { status, data } = await request('GET', `${config.baseUrl}/api/parked-drains${query}`, config);
  if (status < 200 || status >= 300) throw new Error(`魔搭驻车记录返回 ${status}`);
  return arr((data as Record<string, unknown>)?.items).map(mapParkedDrain).filter(Boolean) as ParkedDrain[];
}

/* ---------------- 驻车实时掉电观察 & 每日胎压/最低电池温 ---------------- */

/** 魔搭 /api/parked-drains/live 的 watch 字段，仅展示不写库、不计入归档。 */
export type LiveParkedWatch = {
  startTsMs: number | null;
  lastTsMs: number | null;
  startSoc: number | null;
  currentSoc: number | null;
  socDropPct: number | null;
  startRangeKm: number | null;
  currentRangeKm: number | null;
  rangeDropKm: number | null;
  rangeBaselineIncomplete: boolean;
  durationHours: number | null;
  sentryActiveRatio: number;
  minBatteryTempC: number | null;
  odometerKm: number | null;
};

export type LiveParkedDrain = {
  active: boolean;
  watch: LiveParkedWatch | null;
  error: string | null;
};

export const emptyLiveParkedDrain: LiveParkedDrain = { active: false, watch: null, error: null };

function mapLiveParkedWatch(raw: unknown): LiveParkedWatch | null {
  if (!raw || typeof raw !== 'object') return null;
  const w = raw as Record<string, unknown>;
  return {
    startTsMs: num(w.start_ts_ms),
    lastTsMs: num(w.last_ts_ms),
    startSoc: num(w.start_soc),
    currentSoc: num(w.current_soc),
    socDropPct: num(w.soc_drop_pct),
    startRangeKm: num(w.start_range_km),
    currentRangeKm: num(w.current_range_km),
    rangeDropKm: num(w.range_drop_km),
    rangeBaselineIncomplete: w.range_baseline_incomplete === true,
    durationHours: num(w.duration_hours),
    sentryActiveRatio: num(w.sentry_active_ratio) ?? 0,
    minBatteryTempC: num(w.min_battery_temp_c),
    odometerKm: num(w.odometer_km),
  };
}

export async function fetchModelScopeLiveParkedDrain(vin: string): Promise<LiveParkedDrain> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) return emptyLiveParkedDrain;
  const query = vin ? `?vin=${encodeURIComponent(vin)}` : '';
  const { status, data } = await request('GET', `${config.baseUrl}/api/parked-drains/live${query}`, config);
  if (status < 200 || status >= 300) throw new Error(`魔搭实时驻车返回 ${status}`);
  const payload = (data as Record<string, unknown>) ?? {};
  return {
    active: payload.active === true,
    watch: mapLiveParkedWatch(payload.watch),
    error: typeof payload.error === 'string' && payload.error.trim() ? payload.error : null,
  };
}

/** 魔搭 vehicle_health_snapshots：按自然日汇总四轮胎压(kPa)与动力电池最低温(°C)。 */
export type HealthSnapshot = {
  dayKey: string;
  tsMs: number | null;
  lfKpa: number | null;
  rfKpa: number | null;
  lrKpa: number | null;
  rrKpa: number | null;
  minBatteryTempC: number | null;
  odometerKm: number | null;
};

export function mapHealthSnapshot(raw: Record<string, unknown>): HealthSnapshot | null {
  const dayKey = typeof raw.day_key === 'string' ? raw.day_key : '';
  if (!dayKey) return null;
  return {
    dayKey,
    tsMs: num(raw.ts_ms),
    lfKpa: num(raw.lf_kpa),
    rfKpa: num(raw.rf_kpa),
    lrKpa: num(raw.lr_kpa),
    rrKpa: num(raw.rr_kpa),
    minBatteryTempC: num(raw.min_battery_temp_c),
    odometerKm: num(raw.odometer_km),
  };
}

export async function fetchModelScopeHealthSnapshots(vin: string): Promise<HealthSnapshot[]> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) return [];
  const query = vin ? `?vin=${encodeURIComponent(vin)}&limit=90` : '?limit=90';
  const { status, data } = await request('GET', `${config.baseUrl}/api/health-snapshots${query}`, config);
  if (status < 200 || status >= 300) throw new Error(`魔搭健康快照返回 ${status}`);
  return arr((data as Record<string, unknown>)?.items).map(mapHealthSnapshot).filter(Boolean) as HealthSnapshot[];
}

export async function modelScopeHealth(): Promise<{ ok: boolean; reason: string }> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) return { ok: false, reason: 'unconfigured' };
  try {
    const ping = await request('GET', `${config.baseUrl}/health`, config, 8000);
    if (ping.status < 200 || ping.status >= 300) return { ok: false, reason: 'unreachable' };
    const trips = await request('GET', `${config.baseUrl}/api/trips?limit=1`, config, 8000);
    if (trips.status >= 200 && trips.status < 300) return { ok: true, reason: 'online' };
    if (trips.status === 401 || trips.status === 403) return { ok: false, reason: 'unauthorized' };
    return { ok: false, reason: 'error' };
  } catch { return { ok: false, reason: 'unreachable' }; }
}

/* ---------------- 同步本机零跑会话到魔搭采集节点 ---------------- */

function hexToBase64(hex: string): string {
  const clean = hex.replace(/^0x/i, '').replace(/[^0-9a-fA-F]/g, '');
  if (!clean || clean.length % 2) return '';
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  let binary = '';
  bytes.forEach(b => { binary += String.fromCharCode(b); });
  return btoa(binary);
}

const maskVin = (vin: string) => vin.length > 8 ? `${vin.slice(0, 4)}****${vin.slice(-4)}` : vin;

/** 把 App 本机安全会话转成服务端 /api/session/import 接受的 raw_auth 文本。 */
export function buildModelScopeRawAuth(session: LiveVehicles, phone = ''): string {
  const account = session.account;
  const car = session.car;
  return JSON.stringify({
    accountId: account.userId,
    token: account.token,
    refreshToken: account.refreshToken || '',
    deviceID: session.deviceId,
    phone: phone.trim(),
    newAuth: {
      accountId: car.userId || account.userId,
      accessToken: car.accessToken,
      refreshToken: car.refreshToken || '',
      signKeyBase64: hexToBase64(car.hkdfKeyHex),
      accessTokenExpiresAt: car.expiresAt || 0,
    },
  });
}

export type ModelScopeSyncResult = { ok: boolean; message: string };

/** 把本机已登录的零跑只读会话推送到魔搭创空间，云端随即开始 24 小时采集。 */
export async function syncModelScopeCredentials(phone = ''): Promise<ModelScopeSyncResult> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) return { ok: false, message: '请先填写服务地址和管理密码' };
  const session = await secureGet<LiveVehicles>('leapmotor-session');
  if (!session?.account?.userId || !session?.account?.token) {
    return { ok: false, message: '请先在 App 里用真实手机号登录零跑账号' };
  }
  const rawAuth = buildModelScopeRawAuth(session, phone);
  const vin = session.vehicles?.find(v => v.vin)?.vin || '';
  try {
    const { status, data } = await request('POST', `${config.baseUrl}/api/session/import`, config, 20000,
      { raw_auth: rawAuth, phone: phone.trim(), vin });
    if (status >= 200 && status < 300) {
      const summary = (data as Record<string, unknown> | null)?.session as Record<string, unknown> | undefined;
      const vehicleCount = Number(summary?.vehicle_count ?? 0);
      const bound = String(summary?.vin_masked ?? '').trim();
      return { ok: true, message: bound && bound !== '未绑定'
        ? `凭据同步成功，已绑定车辆 ${bound}${vehicleCount > 1 ? `（共 ${vehicleCount} 辆）` : ''}`
        : '凭据同步成功，云端已开始自动采集' };
    }
    if (status === 401 || status === 403) return { ok: false, message: '管理密码不正确' };
    const detail = (data as Record<string, unknown> | null)?.detail;
    const text = typeof detail === 'string' && detail.trim() ? detail : `云端返回 ${status}`;
    return { ok: false, message: text };
  } catch {
    return { ok: false, message: '无法连接云端，请检查创空间是否休眠' };
  }
}

export type ModelScopeStopResult = { ok: boolean; stopped: boolean; message: string };

/** 手动结束魔搭云端当前行程（车机无信号、状态冻结在行驶中时使用）。 */
export async function stopModelScopeCurrentTrip(): Promise<ModelScopeStopResult> {
  const config = modelScopeConfig();
  if (!config.baseUrl || !config.secret) {
    return { ok: false, stopped: false, message: '请先填写服务地址和管理密码' };
  }
  try {
    const { status, data } = await request('POST', `${config.baseUrl}/api/trips/stop`, config, 15000, {});
    const payload = data as Record<string, unknown> | null;
    const message = typeof payload?.message === 'string' ? payload.message : '';
    if (status >= 200 && status < 300) {
      const stopped = !!payload?.stopped;
      return {
        ok: true,
        stopped,
        message: message || (stopped ? '云端行程已手动结束' : '云端当前没有进行中的行程'),
      };
    }
    if (status === 401 || status === 403) return { ok: false, stopped: false, message: '管理密码不正确' };
    const detail = payload?.detail;
    return {
      ok: false,
      stopped: false,
      message: typeof detail === 'string' && detail.trim() ? detail : `云端返回 ${status}`,
    };
  } catch {
    return { ok: false, stopped: false, message: '无法连接云端，请检查创空间是否休眠' };
  }
}
