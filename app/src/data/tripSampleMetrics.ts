import type { MetricSample, Trip } from './ha/measurements.ts';
import { energyWindow } from './energyComposition.ts';

export const tripSampleGap = 180_000;

function tripRange(trip: Trip) {
  const valid = (km: number | null | undefined) => km != null && Number.isFinite(km) && km >= 0;
  const rangeStart = valid(trip.rangeStartKm) ? trip.rangeStartKm! : null;
  const rangeEnd = valid(trip.rangeEndKm) ? trip.rangeEndKm! : null;
  const consumed = rangeStart !== null && rangeEnd !== null ? rangeStart - rangeEnd : 0;
  const usable = trip.rangeComparable !== false && consumed > 0 && valid(trip.distanceKm);
  return { rangeStart, rangeEnd, consumed: usable ? consumed : null };
}

export function weeklyRangeAchievement(trips: Trip[], today: string, timeZone?: string) {
  const { from } = energyWindow('week', today);
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  let km = 0, consumedKm = 0, count = 0;
  for (const trip of trips) {
    if (trip.endedAt == null || trip.mileageRemainder || trip.reconstructed) continue;
    const day = date.format(trip.startedAt);
    if (day < from || day > today) continue;
    const { consumed } = tripRange(trip);
    if (consumed === null) continue;
    consumedKm += consumed;
    km += trip.distanceKm!;
    count++;
  }
  return { percent: consumedKm ? 100 * km / consumedKm : null, count };
}

export function tripSampleMetrics(trip: Trip, samples: MetricSample[]) {
  let highestSpeed: number | null = null, stoppedMs: number | null = null;
  let previous: MetricSample | undefined;
  for (const sample of samples) {
    if (sample.value == null || !Number.isFinite(sample.value) || sample.value < 0) {
      previous = undefined;
      continue;
    }
    highestSpeed = Math.max(highestSpeed ?? 0, sample.value);
    if (previous) {
      const interval = sample.at - previous.at;
      if (interval > 0 && interval <= tripSampleGap) {
        stoppedMs = (stoppedMs ?? 0) + (previous.value === 0 && sample.value === 0 ? interval : 0);
      }
    }
    previous = sample;
  }
  const { rangeStart, rangeEnd, consumed } = tripRange(trip);
  const achievement = consumed === null ? null : trip.distanceKm! / consumed * 100;
  return { highestSpeed, stoppedMs, rangeStart, rangeEnd, achievement };
}

/** CLTC 起止续航与达成率：只取真实 3257 落库值，历史缺失或 CLTC 未下降时不推算。 */
export function cltcTripRangeMetrics(trip: Trip) {
  const valid = (km: number | null | undefined) => km != null && Number.isFinite(km) && km > 0;
  const start = valid(trip.cltcRangeStartKm) ? trip.cltcRangeStartKm! : null;
  const end = valid(trip.cltcRangeEndKm) ? trip.cltcRangeEndKm! : null;
  const consumed = start !== null && end !== null ? start - end : 0;
  const achievement = consumed > 0 && valid(trip.distanceKm) ? trip.distanceKm! / consumed * 100 : null;
  return { start, end, achievement };
}
