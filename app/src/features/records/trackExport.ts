import { kmBetween, type MetricSample, type Point, type TrackSample, type Trip } from '../../data/ha/measurements.ts';
import { tripSampleGap } from '../../data/tripSampleMetrics.ts';

// The caller supplies one authorized trip and its full-resolution HA samples.
// Keep the source coordinates: the interactive map has already converted WGS84.
export function withTrackSamples(trip: Trip, track?: TrackSample[], temperatures?: MetricSample[]): Trip {
  // 电池温度可能来自实时采样、魔搭行程记录或逐点遥测；合并去重，避免某一来源为空时整条温度曲线消失。
  const temperatureByTime = new Map<number, number | null>();
  const collectTemperature = (at: number, value: number | null | undefined) => {
    if (value != null && Number.isFinite(value)) temperatureByTime.set(at, value);
    else if (!temperatureByTime.has(at)) temperatureByTime.set(at, null);
  };
  for (const sample of trip.batteryTemperatures ?? []) collectTemperature(sample.at, sample.value);
  for (const sample of temperatures ?? []) collectTemperature(sample.at, sample.value);
  for (const sample of trip.telemetry ?? []) collectTemperature(sample.at, sample.batteryTemp);
  for (const sample of track ?? []) collectTemperature(sample.at, sample.batteryTemp);
  const batteryTemperatures: MetricSample[] = [...temperatureByTime].sort(([a], [b]) => a - b)
    .map(([at, value]) => ({ at, value }));
  const telemetryPowers = (trip.telemetry ?? []).flatMap(sample =>
    sample.power != null && Number.isFinite(sample.power) ? [{ at: sample.at, value: sample.power }] : []);
  if (!track?.length) return { ...trip, batteryTemperatures, powerSamples: trip.powerSamples?.length ? trip.powerSamples : telemetryPowers };
  const route: Point[] = [], speeds: Trip['speeds'] = [], socSamples: MetricSample[] = [], powerSamples: MetricSample[] = [];
  let missingPosition = false;
  for (const { at, position, value, soc, power } of track) {
    if (position) {
      route.push(missingPosition ? { ...position, gapBefore: true } : position);
      missingPosition = false;
    } else missingPosition = true;
    if (value != null) speeds.push({ at, value });
    if (soc != null) socSamples.push({ at, value: soc });
    if (power != null && Number.isFinite(power)) powerSamples.push({ at, value: power });
  }
  return { ...trip, route, speeds, socSamples: [...(trip.socSamples ?? []), ...socSamples],
    powerSamples: powerSamples.length ? powerSamples : (trip.powerSamples?.length ? trip.powerSamples : telemetryPowers), batteryTemperatures };
}

function sampleTime(trip: Trip, at: number) {
  return Number.isSafeInteger(at) && at >= 0 && at < 253402300800000 &&
    at >= trip.startedAt && (trip.endedAt === null || at <= trip.endedAt);
}

function usable(trip: Trip, point: Point) {
  return point && sampleTime(trip, point.at) && Number.isFinite(point.lat) && Number.isFinite(point.lon) &&
    Math.abs(point.lat) <= 90 && Math.abs(point.lon) <= 180 && (point.lat !== 0 || point.lon !== 0) &&
    (point.coordinate === 'gcj02' || point.coordinate === 'wgs84' || point.coordinate === 'unknown');
}

export function trackPointCount(trip: Trip): number {
  let count = 0;
  for (const point of trip.route) if (usable(trip, point)) count++;
  return count;
}

function readings(trip: Trip, samples: MetricSample[] | undefined, min = -Infinity, max = Infinity) {
  const byTime = new Map<number, number | null>();
  for (const { at, value } of samples ?? []) {
    if (!sampleTime(trip, at)) continue;
    if (value != null && Number.isFinite(value) && value >= min && value <= max) byTime.set(at, value);
    else if (!byTime.has(at)) byTime.set(at, null);
  }
  return byTime;
}

function prepare(trip: Trip) {
  const speed = readings(trip, trip.speeds, 0);
  const soc = readings(trip, trip.socSamples, 0, 100);
  for (const [at, value] of [[trip.startedAt, trip.socStart], [trip.endedAt, trip.socEnd]] as const) {
    if (at !== null && sampleTime(trip, at) && soc.get(at) == null && value != null && Number.isFinite(value) && value >= 0 && value <= 100) {
      soc.set(at, value);
    }
  }
  const temperature = readings(trip, trip.batteryTemperatures);
  const power = readings(trip, trip.powerSamples);
  const points: Point[] = [];
  let broken = false;
  for (const point of trip.route) {
    if (!usable(trip, point)) { broken = true; continue; }
    points.push(broken ? { ...point, gapBefore: true } : point);
    broken = false;
  }
  points.sort((a, b) => a.at - b.at);
  let distanceKm = 0;
  const route = points.map((point, i) => {
    const previous = points[i - 1];
    const step = previous ? kmBetween(previous, point) : 0;
    const gap = i > 0 && (!!point.gapBefore || point.coordinate !== previous.coordinate ||
      point.at - previous.at > tripSampleGap || step > 2);
    if (!gap) distanceKm += step;
    return { point, gap, distanceKm, speed: speed.get(point.at) ?? null };
  });
  return { route, speed, soc, temperature, power };
}

export type TrackData = ReturnType<typeof prepare>;

export function trackCsv(trip: Trip): string {
  const { route, soc, temperature } = prepare(trip);
  // Only emit finite numbers, fixed-format ISO timestamps and whitelisted enums.
  // Do not serialize arbitrary object fields, addresses, user labels or account IDs.
  const lines = ['timestamp_utc,timestamp_ms,latitude,longitude,coordinate_system,speed_kmh,soc_percent,battery_temperature_c,gps_distance_km,gap_before'];
  for (const { point, gap, distanceKm, speed } of route) {
    const { at, lat, lon, coordinate } = point;
    lines.push([new Date(at).toISOString(), at, lat, lon, coordinate, speed,
      soc.get(at), temperature.get(at), distanceKm.toFixed(4), gap ? 1 : 0].join(','));
  }
  return lines.join('\r\n') + '\r\n';
}

export type TrackMapOptions = {
  appleMaps: boolean; key?: string; satellite: boolean; illustrated: boolean;
};
export class TrackMapError extends Error {}

export async function trackImage(trip: Trip, map: TrackMapOptions | null = { appleMaps: false, satellite: false, illustrated: false }): Promise<Blob> {
  const data = prepare(trip);
  if (!data.route.length) throw new Error('暂无可导出的轨迹点。');
  const { drawTrackPoster } = await import('./trackPoster.ts');
  return drawTrackPoster(trip, data, map ?? undefined);
}
