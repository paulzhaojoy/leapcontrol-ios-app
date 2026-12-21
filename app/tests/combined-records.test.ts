import assert from 'node:assert/strict';
import { test } from 'node:test';
import { combineCharges, combineTrips } from '../src/data/combinedRecords.ts';
import { haTripRange } from '../src/data/ha/measurements.ts';
import type { Charge, Frame, Trip } from '../src/data/ha/measurements.ts';
import { tripSampleMetrics, weeklyRangeAchievement } from '../src/data/tripSampleMetrics.ts';
import { chargeCycleMetrics } from '../src/data/chargeCycleMetrics.ts';

const minute = 60_000;
const base = 1_800_000_000_000;
const trip = (id: string, source: Trip['source'], from: number, to: number | null): Trip => ({
  id, source, startedAt: base + from * minute, endedAt: to === null ? null : base + to * minute,
  distanceKm: 4, durationMin: null, energyKwh: 1, efficiency: null, avgSpeedKmh: null,
  pointCount: null, complete: to !== null, gap: false, route: [], speeds: [],
});
const charge = (id: string, source: Charge['source'], from: number, to: number, type: Charge['type']): Charge => ({
  id, source, type, startedAt: base + from * minute, endedAt: base + to * minute,
  kwh: source === 'ha' ? 20 : 18, gridKwh: null, socStart: 27, socEnd: 68, cost: null, partial: false, powers: [],
});

test('charge cycle uses the latest completed charge and counts a live drive only once', () => {
  const charges = [{ ...charge('active', 'ha', 90, 99, 'ac'), active: true },
    charge('last', 'live', 10, 20, 'dc'), charge('older', 'live', 0, 7, 'ac')];
  const before = trip('before', 'live', 2, 8), crossing = trip('crossing', 'ha', 19, 21);
  const after = trip('after', 'ha', 20, 30), missing = { ...trip('second', 'ha', 40, 45), energyKwh: null };
  const live = { ...trip('now', 'live', 50, null), lastSampleAt: base + 55 * minute };
  const metrics = chargeCycleMetrics(charges, [before, crossing, after, missing], live, []);
  assert.deepEqual(metrics.km, { value: 12, note: '部分行程小计' });
  assert.deepEqual(metrics.kwh, { value: 2, note: '部分行程小计' });
  assert.equal(chargeCycleMetrics(charges, [after], { ...after, id: 'other-source', endedAt: null }, []).km.value, 4);
  assert.equal(chargeCycleMetrics([], [after], live, []).km.value, null);
  assert.equal(chargeCycleMetrics([], [after], live, []).km.note, '暂无已完成充电');
  assert.equal(chargeCycleMetrics(charges, [], undefined, []).kwh.value, null);
  assert.equal(chargeCycleMetrics(charges, [], undefined, []).km.note, '缺少里程数据');
});

test('charge cycle prefers observed meter differences and handles a missing or reset counter independently', () => {
  const charges = [charge('last', 'live', 10, 20, 'dc')], trips = [trip('after', 'ha', 30, 45)];
  const frame = (min: number, odometer: number, used: number) => ({
    at: base + min * minute, changed: ['odometer', 'used'] as ('odometer' | 'used')[], data: { odometer, used },
  });
  const during = frame(18, 100, 40);
  function compute(...frames: ReturnType<typeof frame>[]) {
    return chargeCycleMetrics(charges, trips, undefined, [{ history: [during], current: frames }]);
  }
  assert.deepEqual(compute(frame(46, 115, 43)), { chargeEndedAt: charges[0].endedAt,
    km: { value: 15, note: '里程表差值' }, kwh: { value: 3, note: '累计耗电差值' } });
  assert.equal(compute(frame(46, 115, 2)).kwh.value, 1);
  assert.equal(compute(frame(25, 100, 40)).km.value, 4);
  assert.equal(chargeCycleMetrics(charges, [], undefined, [{ history: [during, frame(25, 100, 40)] }]).km.value, 0);
});

test('HA charging snapshots can anchor an unchanged odometer for the charge cycle', () => {
  const last = charge('last', 'ha', 10, 20, 'ac');
  const current: Frame[] = [{ at: base + 30 * minute, changed: ['odometer'], data: { odometer: 115 } }];
  const parked: Frame = { at: base + 9 * minute, changed: ['odometer'], data: { odometer: 100 } };
  const charging: Frame = { at: base + 12 * minute, changed: ['charge'], data: { charge: 'charging', odometer: 100 } };
  const metrics = chargeCycleMetrics([last], [], undefined, [{ history: [parked, charging], current }]);
  assert.deepEqual(metrics.km, { value: 15, note: '里程表差值' });
  assert.deepEqual(chargeCycleMetrics([last], [], undefined, [{ history: [parked], current }]).km,
    { value: null, note: '缺少里程数据' });
  assert.equal(metrics.kwh.value, null);
});

test('weekly range achievement weights comparable ended trips by range consumed in the reporting time zone', () => {
  const monday = Date.parse('2026-11-29T16:00:00Z');
  const first = { ...trip('first', 'live', 0, 1), startedAt: monday, endedAt: monday + minute,
    rangeStartKm: 100, rangeEndKm: 90, distanceKm: 20 };
  const second = { ...first, rangeStartKm: 90, rangeEndKm: 0, distanceKm: 60 };
  const skipped = [{ ...first, endedAt: null }, { ...first, startedAt: monday - 1 }, { ...first, startedAt: monday + 86400000 },
    { ...first, rangeComparable: false }, { ...first, rangeEndKm: undefined }, { ...first, rangeEndKm: 105 },
    { ...first, rangeStartKm: Infinity }, { ...first, reconstructed: true }];
  assert.deepEqual(weeklyRangeAchievement([first, second, ...skipped], '2026-11-30', 'Asia/Shanghai'), { percent: 80, count: 2 });
  assert.deepEqual(weeklyRangeAchievement(skipped, '2026-11-30', 'Asia/Shanghai'), { percent: null, count: 0 });
});

test('HA trip replaces overlapping phone fragments while keeping separately recorded drives', () => {
  const phoneOnly = trip('live-older', 'live', 0, 12);
  const after = trip('live-next', 'live', 36, 41);
  const fragments = [trip('live-part-1', 'live', 14, 21), trip('live-part-2', 'live', 22, 35)];
  const master = trip('ha-trip-master', 'ha', 13, 36);
  const rows = combineTrips([phoneOnly, after, ...fragments], [master]);
  assert.deepEqual(rows.trips.map(row => row.id), [after.id, master.id, phoneOnly.id]);
  assert.deepEqual(rows.aliases.get(master.id), fragments.map(row => row.id));
  assert.deepEqual(combineTrips([phoneOnly, after, ...fragments], []).trips.length, 4);
});

test('HA endpoints survive missing fields, zero, unknown bases and open trips', () => {
  const master = trip('ha', 'ha', 3, 19);
  const pair = { start_range_km: 286.5, end_range_km: 266.5, start_range_basis: 'WLTC:total', end_range_basis: 'WLTC:total' };
  const metrics = (raw: Record<string, unknown>, ended = true) => {
    const { rangeStart, rangeEnd, achievement } = tripSampleMetrics({ ...master, distanceKm: 18, ...haTripRange(raw, ended) }, []);
    return [rangeStart, rangeEnd, achievement];
  };
  assert.deepEqual(metrics(pair), [286.5, 266.5, 90]);
  assert.deepEqual(metrics({}), [null, null, null]);
  assert.deepEqual(metrics(pair, false), [286.5, null, null]);
  assert.deepEqual(metrics({ ...pair, start_range_km: 18, end_range_km: 0 }), [18, 0, 100]);
  for (const invalid of ['12', true, -1, Infinity, NaN, null]) {
    assert.deepEqual(metrics({ ...pair, start_range_km: invalid }), [null, 266.5, null]);
  }
  for (const basis of ['WLTC:ev', 'CLTC:total', 'future', null]) {
    assert.deepEqual(metrics({ ...pair, end_range_basis: basis }), [286.5, 266.5, null]);
  }
  assert.deepEqual(metrics({ ...pair, start_range_basis: 'future', end_range_basis: 'future' }), [286.5, 266.5, null]);
  assert.deepEqual(metrics({ ...pair, end_range_km: 286.5 }), [286.5, 286.5, null]);
});

test('hybrid range endpoints are taken from one record with matching bounds', () => {
  const phone = { ...trip('phone', 'live', 3, 19), rangeStartKm: 20, rangeEndKm: 10, rangeComparable: true };
  const ha = { ...trip('ha', 'ha', 3, 19), ...haTripRange({}, true) };
  function ranges(master: Trip, local = phone) {
    const row = combineTrips([local], [master]).trips.find(t => t.id === master.id)!;
    return [row.rangeStartKm, row.rangeEndKm, row.rangeComparable];
  }
  assert.deepEqual(ranges(ha), [20, 10, true]);
  assert.deepEqual(ranges({ ...ha, rangeEndKm: 0 }), [null, 0, false]);
  assert.deepEqual(ranges({ ...ha, rangeStartKm: 35 }), [35, null, false]);
  assert.deepEqual(ranges({ ...ha, startedAt: ha.startedAt - 21_000 }), [null, null, false]);
  assert.deepEqual(ranges({ ...ha, reconstructed: true }), [null, null, false]);
  assert.deepEqual(ranges(ha, { ...phone, rangeComparable: false }), [20, 10, false]);
});

test('one phone meter window spanning multiple HA drives counts their union once across syncs', () => {
  const phone = { ...trip('live-gap', 'live', 0, 35), reconstructed: true, distanceKm: 14,
    startOdometerKm: 5000, endOdometerKm: 5014 };
  const first = { ...trip('ha-a', 'ha', 5, 14), startOdometerKm: 5000, endOdometerKm: 5006, distanceKm: 6 };
  const second = { ...trip('ha-b', 'ha', 18, 32), startOdometerKm: 5006, endOdometerKm: 5014, distanceKm: 8 };
  const partial = combineTrips([phone], [first]);
  assert.equal(partial.trips.reduce((total,row) => total + row.distanceKm!, 0), 14);
  const leftover = partial.trips.find(row => row.source === 'live')!;
  assert.deepEqual([leftover.distanceKm, leftover.energyKwh, leftover.durationMin, leftover.route.length], [8,null,null,0]);
  for (const remote of [[first, second], [second, first, first]]) {
    const merged = combineTrips([phone, phone], remote);
    assert.deepEqual(merged.trips.map(row => [row.id, row.distanceKm]), [['ha-b', 8], ['ha-a', 6]]);
  }
  assert.deepEqual(combineTrips([phone], []).trips, [phone]);
  const cached = combineTrips([phone], [{ ...first, startOdometerKm: undefined, endOdometerKm: undefined }]);
  assert.deepEqual(cached.trips.map(row => row.distanceKm), [6,8]);
});

test('partially overlapping meter intervals preserve uncovered kilometres and distinguish adjacent drives', () => {
  const local = { ...trip('live-trip', 'live', 0, 12), startOdometerKm: 100, endOdometerKm: 110, distanceKm: 10 };
  const ha = { ...trip('ha-trip', 'ha', 6, 18), startOdometerKm: 105, endOdometerKm: 115, distanceKm: 10 };
  assert.deepEqual(combineTrips([local], [ha]).trips.map(row => [row.id,row.distanceKm]), [['ha-trip',10],['live-trip-remainder',5]]);
  const next = { ...ha, startOdometerKm: 110, endOdometerKm: 120 };
  assert.deepEqual(combineTrips([local], [next]).trips, [next,local]);
  const point = trip('instant', 'live', 18, 18);
  assert.deepEqual(combineTrips([point], [ha]).trips, [point, ha]);
  const partial = { ...ha, startedAt: local.startedAt, endedAt: local.endedAt, endOdometerKm: 110, distanceKm: 5 };
  assert.equal(combineTrips([local], [partial]).trips.reduce((n, row) => n + row.distanceKm!, 0), 10);
  const earlier = trip('earlier', 'live', 0, 12), adjacent = trip('adjacent', 'ha', 11.9, 22);
  assert.deepEqual(combineTrips([earlier], [adjacent]).trips, [adjacent, earlier]);
});

test('Charging sessions use one amount and keep adjacent unplug-and-replug sessions', () => {
  const old = charge('official-1', 'live', 30, 60, 'ac');
  const similar = charge('sampled-1', 'live', 62, 96, 'ac');
  const remote = charge('ha-charge-1', 'ha', 61, 97, 'dc');
  const next = charge('sampled-2', 'live', 97, 115, 'dc');
  similar.position = { at: similar.startedAt, lat: 30, lon: 120, coordinate: 'gcj02' };
  similar.batteryTemperatures = [{ at: similar.startedAt, value: -2 }, { at: similar.startedAt + minute, value: 0 }];
  remote.batteryTemperatures = [{ at: similar.startedAt + minute, value: null }, { at: remote.endedAt!, value: 3 }];
  const combined = combineCharges([old, similar, next], [remote]);
  assert.deepEqual(combined.charges.find(c => c.id === remote.id)?.batteryTemperatures,
    [...similar.batteryTemperatures, { at: remote.endedAt!, value: 3 }]);
  assert.deepEqual(combined.charges.map(row => [row.id, row.kwh]), [[next.id, 18], [remote.id, 20], [old.id, 18]]);
  assert.deepEqual(combined.aliases.get(remote.id), [similar.id]);
  assert.deepEqual(combined.charges.find(c => c.id === remote.id)?.position, similar.position);
  assert.equal(combined.charges.find(c => c.id === next.id)?.position, undefined);
});
