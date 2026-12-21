import { numberOf } from './measurements.ts';
import type { Frame, MetricSample, Point, Trip } from './measurements.ts';

// The HA ledger finalizes its metrics and serves the full track only after parking.
export function projectActiveTrip(trip: Trip, frames: Frame[], location: boolean) {
  const route: Point[] = location ? [...trip.route] : [];
  const speeds: Trip['speeds'] = [];
  const socSamples: MetricSample[] = [];
  let lastAt = trip.startedAt, odometer: number | null = null, speedKmh: number | null = null;
  for (const frame of frames) {
    if (frame.at < trip.startedAt) continue;
    const point = frame.data.position;
    if (location && point && point.at === frame.at && point.coordinate !== 'unknown') {
      if (route.at(-1)?.at === point.at) route.pop();
      route.push(point);
    }
    if (frame.changed.includes('speed')) {
      speedKmh = numberOf(frame.data.speed);
      if (speedKmh !== null) speeds.push({ at: frame.at, value: speedKmh });
    }
    if (frame.changed.includes('soc')) socSamples.push({ at: frame.at, value: numberOf(frame.data.soc) });
    if (frame.changed.includes('odometer')) odometer = numberOf(frame.data.odometer);
    lastAt = frame.at;
  }
  const start = trip.startOdometerKm;
  const distanceKm = start != null && odometer !== null && odometer >= start ? odometer - start : trip.distanceKm;
  const record: Trip = { ...trip, distanceKm, route, speeds, socSamples, socEnd: socSamples.at(-1)?.value ?? trip.socEnd,
    durationMin: (lastAt - trip.startedAt) / 60_000, lastSampleAt: lastAt, pointCount: route.length || null };
  return { record, speedKmh, distanceKm };
}
