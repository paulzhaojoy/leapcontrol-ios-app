import { numberOf } from './ha/measurements.ts';
import type { Charge, Frame, Trip } from './ha/measurements.ts';

type Metric = { value: number | null; note?: string };
type Meter = 'odometer' | 'used';
type Stream = { history: readonly Frame[]; current?: readonly Frame[] };

// Compare observations of the same counter from the same source. A counter reset
// or an observation older than the latest drive cannot establish the cycle total.
function meterDelta(stream: Stream, field: Meter, start: number, end: number, through: number) {
  let baseline: number | null = null, latest: number | null = null, at = -Infinity;
  for (const frames of [stream.history, stream.current ?? []]) {
    for (const frame of frames) {
      if (frame.at < start || frame.at < at) continue;
      // HA omits unchanged odometer fields from a charging event's change list.
      const chargingSnapshot = field === 'odometer' && frame.at <= end &&
        frame.changed.includes('charge') && frame.data.charge === 'charging';
      if (!frame.changed.includes(field) && !chargingSnapshot) continue;
      const reading = numberOf(frame.data[field]);
      if (reading === null || reading < 0) continue;
      if (frame.at <= end) baseline = reading;
      else if (latest !== null && reading < latest) baseline = null;
      latest = reading;
      at = frame.at;
    }
  }
  return baseline !== null && latest !== null && at > end && at >= through ? { value: latest - baseline, at } : null;
}

export function chargeCycleMetrics(charges: readonly Charge[], trips: readonly Trip[], live: Trip | undefined, streams: Stream[]) {
  let last: Charge | undefined;
  for (const charge of charges) {
    if (!charge.active && charge.endedAt != null && Number.isFinite(charge.endedAt) && charge.endedAt >= charge.startedAt &&
        charge.endedAt > (last?.endedAt ?? -Infinity)) last = charge;
  }
  if (!last || last.endedAt == null) {
    const empty: Metric = { value: null, note: '暂无已完成充电' };
    return { chargeEndedAt: null, km: empty, kwh: empty };
  }
  const { startedAt: start, endedAt: end } = last;
  const after = trips.filter(trip => trip.startedAt >= end);
  if (live && live.startedAt >= end && !after.some(trip => trip.id === live.id ||
    trip.startedAt < (live.lastSampleAt ?? Infinity) && (trip.endedAt ?? Infinity) > live.startedAt)) after.push(live);
  const through = trips.reduce((at, trip) => Math.max(at, trip.endedAt ?? trip.lastSampleAt ?? trip.startedAt),
    Math.max(end, live?.lastSampleAt ?? live?.startedAt ?? 0));
  const crossesBoundary = trips.some(trip => trip.startedAt < end && (trip.endedAt ?? Infinity) > end) ||
    !!live && live.startedAt < end && (live.lastSampleAt ?? live.startedAt) > end;
  function metric(field: Meter, key: 'distanceKm' | 'energyKwh'): Metric {
    const meters = streams.map(stream => meterDelta(stream, field, start, end, through));
    const latest = meters.filter(m => m !== null).sort((a, b) => b.at - a.at)[0];
    if (latest) return { value: latest.value, note: field === 'odometer' ? '里程表差值' : '累计耗电差值' };
    const known = after.map(trip => trip[key]).filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
    if (!known.length) return { value: null, note: field === 'odometer' ? '缺少里程数据' : '缺少能耗数据' };
    return { value: known.reduce((sum, v) => sum + v, 0),
      note: crossesBoundary || known.length < after.length ? '部分行程小计' : '已记录行程' };
  }
  return { chargeEndedAt: end, km: metric('odometer', 'distanceKm'), kwh: metric('used', 'energyKwh') };
}
