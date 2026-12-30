import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Point, Trip } from '../src/data/ha/measurements.ts';
import { trackCsv, trackImage, trackPointCount, withTrackSamples } from '../src/features/records/trackExport.ts';
import { project } from '../src/features/vehicle/amapProjection.ts';
import { mapPoint } from '../src/features/vehicle/mapPoint.ts';
import { projectTrack } from '../src/features/records/trackPoster.ts';

const start = Date.UTC(2026, 11, 12, 8, 30, 0, 123);
const point = (sec: number, lat = 31.2, lon = 121.45): Point => ({ at: start + sec * 1000, lat, lon, coordinate: 'wgs84' });
const trip: Trip = {
  id: 'private-trip-id', source: 'ha', startedAt: start, endedAt: start + 600_000, distanceKm: 6.2,
  durationMin: 10, avgSpeedKmh: 37.2, energyKwh: 1.2, efficiency: 19.4, pointCount: 900,
  complete: true, gap: false, route: [], speeds: [], socStart: 82, socEnd: 80,
};
const rows = (record: Trip) => trackCsv(record).trimEnd().split('\r\n').slice(1).map(line => line.split(','));

test('导出原始轨迹，按时间排序，保留零读数、负温度及毫秒时间，不对缺测值插值', () => {
  const raw = { ...trip, route: [point(600), point(0, 31.2000001), point(30, 31.201), point(30, 31.202)],
    speeds: [{ at: start, value: 0 }, { at: start + 10_000, value: 24 }],
    batteryTemperatures: [{ at: start, value: -3.5 }], socSamples: [{ at: start + 30_000, value: 81.5 }] };
  const csv = trackCsv(raw);
  assert.equal(trackPointCount(raw), 4);
  assert.equal(raw.route[0].at, trip.endedAt);
  assert.ok(csv.endsWith('\r\n'));
  assert.doesNotMatch(csv, /private-trip-id|NaN|null|undefined/);
  const data = rows(raw);
  assert.deepEqual(data[0], ['2026-12-12T08:30:00.123Z', String(start), '31.2000001', '121.45', 'wgs84', '0', '82', '-3.5', '0.0000', '0']);
  assert.deepEqual(data[1].slice(5, 9), ['', '81.5', '', '0.1112']);
  assert.equal(data[2][2], '31.202');
  assert.equal(data[3][6], '80');
  assert.equal(data[3][9], '1');
  assert.equal(data[2][8], data[3][8], '不累计断点间的直线距离');
});

test('只导出本段的有效坐标，未授权或无点时不使用摘要点数、预览或旧轨迹', async () => {
  const corrupted = { ...trip, route: [point(-1), point(601), point(0, 0, 0), point(4, NaN), point(6, -91),
    point(7, 10, 181), point(Infinity), { ...point(8), coordinate: '=HYPERLINK("secret")' as Point['coordinate'] }] };
  assert.equal(trackPointCount(corrupted), 0);
  assert.deepEqual(rows(corrupted), []);
  await assert.rejects(trackImage(corrupted), /暂无可导出/);
  const attack = { ...trip, route: [point(0), point(60, -31, 0)], speeds: [{ at: start, value: '=cmd' as unknown as number }],
    socSamples: [{ at: start + 60_000, value: 101 }], batteryTemperatures: [{ at: start, value: Infinity }],
    vin: 'secret', nickname: 'name,\r\n=cmd' };
  assert.doesNotMatch(trackCsv(attack), /cmd|secret|Infinity|101,/);
  assert.equal(trackPointCount(attack), 2);
});

test('HA 轨迹使用原始坐标，保留缺失位置造成的断点，合并额外温度，不修改原始采样', () => {
  const last = point(30, 31.201);
  const ha = withTrackSamples(trip, [
    { position: point(0), at: start, value: 12, soc: 81 },
    { at: start + 10_000, value: 20, soc: 80.5 },
    { position: last, at: last.at, value: null, soc: 80 },
  ], [{ at: last.at, value: 0 }]);
  assert.equal(trackPointCount(ha), 2);
  assert.equal(ha.speeds.length, 2);
  assert.deepEqual(rows(ha).map(row => row.slice(4)), [
    ['wgs84', '12', '81', '', '0.0000', '0'], ['wgs84', '', '80', '0', '0.0000', '1'],
  ]);
  assert.equal(last.gapBefore, undefined);
  assert.equal(trip.route.length, 0);
  assert.equal(withTrackSamples(ha, undefined).route, ha.route);
});

test('无效位置、坐标系切换、超长跳跃及显式断点均不连线', () => {
  const data = rows({ ...trip, route: [point(0), point(5, NaN), point(10),
    { ...point(20), coordinate: 'gcj02' }, { ...point(30), coordinate: 'unknown' },
    point(40), point(50, 31.9), { ...point(60, 31.901), gapBefore: true }] });
  assert.deepEqual(data.map(row => row[9]), ['0', '1', '1', '1', '1', '1', '1']);
  assert.ok(data.every(row => row[8] === '0.0000'));
});

test('长轨迹的 CSV 不降采样，图片按像素过滤抖动并保留分段端点，跨日期变更线仍朝东', () => {
  const route = Array.from({ length: 20_000 }, (_, i) => ({
    ...point(i / 100, 20, i < 10_000 ? 179.999 + i / 1e7 : -180 + (i - 10_000) / 1e7),
    gapBefore: i === 10_000,
  }));
  const record = { ...trip, route };
  assert.equal(trackPointCount(record), 20_000);
  assert.equal(trackCsv(record).split('\r\n').length, 20_002);
  const { points, scale } = projectTrack(route.map(point => ({ point, gap: point.gapBefore, distanceKm: 0, speed: null })));
  assert.ok(points.length < 1000);
  assert.ok(scale > 3 && points.at(-1)!.x > points[0].x + 780);
  assert.ok(points.every(p => p.y === 1021));
  const split = points.findIndex(p => p.gap);
  assert.ok(split > 0 && points[split].x - points[split - 1].x < .1);
});

test('导出底图和轨迹共享墨卡托视口，WGS84 只转换一次，原始坐标不变', () => {
  const raw = [point(0), point(10, 31.205, 121.455), mapPoint(point(20, 31.207, 121.461))];
  const original = structuredClone(raw);
  const { points, view } = projectTrack(raw.map(point => ({ point, gap: false, distanceKm: 0, speed: null })));
  assert.equal(points.length, raw.length);
  for (const [i, p] of raw.entries()) {
    const { lat, lon } = mapPoint(p);
    const tile = project(lat, lon, view.zoom);
    assert.ok(Math.abs(points[i].x - 52 - (tile.x - view.x)) < .01);
    assert.ok(Math.abs(points[i].y - 340 - (tile.y - view.y)) < .01);
  }
  assert.deepEqual(raw, original);
});
