import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_BASE_URL, DEFAULT_TOKEN, defaultSelfhostStatus, deserializeCharge, deserializeTrip,
  serializeCharge, serializeTrip,
} from '../src/data/selfhost.ts';

test('默认服务器指向自建腾讯云 CloudBase 网关', () => {
  assert.match(DEFAULT_BASE_URL, /^https:\/\/.+\.ap-shanghai\.app\.tcloudbase\.com$/);
  assert.equal(DEFAULT_TOKEN.length, 32);
});

test('同步状态默认开启且尚未同步', () => {
  const status = defaultSelfhostStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.lastSyncAt, null);
  assert.equal(status.tripCount, 0);
  assert.equal(status.chargeCount, 0);
  assert.equal(status.lastError, null);
});

test('行程序列化包含零控协议字段与 vin', () => {
  const trip = {
    id: 'trip-1', source: 'live', startedAt: 1000, endedAt: 2000,
    distanceKm: 12.5, durationMin: 10, energyKwh: 2.4, efficiency: 12,
    avgSpeedKmh: 75, pointCount: 2, complete: true, gap: false,
    socStart: 80, socEnd: 70,
    route: [
      { at: 1000, lat: 32.1, lon: 118.8, coordinate: 'gcj02' as const },
      { at: 2000, lat: 32.2, lon: 118.9, coordinate: 'gcj02' as const },
    ],
    speeds: [{ at: 1000, value: 60 }],
    socSamples: [{ at: 1000, value: 80 }],
    batteryTemperatures: [{ at: 1000, value: 25 }],
  } as any;
  const out = serializeTrip(trip, 'VIN123');
  assert.equal(out.vin, 'VIN123');
  assert.equal(out.id, 'trip-1');
  assert.equal(out.startedAt, 1000);
  assert.equal(out.distanceKm, 12.5);
  assert.equal(out.energyKwh, 2.4);
  assert.equal(out.route.length, 2);
  assert.deepEqual(out.position, { lat: 32.1, lon: 118.8, coordinate: 'gcj02' });
  assert.equal(out.pointCount, 2);
});

test('充电序列化 type 归一化为 ac/dc/unknown', () => {
  const charge = {
    id: 'charge-1', source: 'live', startedAt: 3000, endedAt: 4000,
    type: 'ac', kwh: 30, socStart: 30, socEnd: 80, cost: 18.5, partial: false,
    powers: [{ at: 3000, value: 7 }], powerTimeline: [{ at: 3000, value: 7 }],
    position: { at: 3000, lat: 32, lon: 118, coordinate: 'gcj02' as const },
  } as any;
  const out = serializeCharge(charge, 'VIN123');
  assert.equal(out.type, 'ac');
  assert.equal(out.kwh, 30);
  assert.equal(out.cost, 18.5);
  assert.equal(out.vin, 'VIN123');
  assert.equal(out.powers.length, 1);
});

test('云端记录反序列化容忍 snake_case 与 camelCase', () => {
  const trip = deserializeTrip({
    id: 't2', started_at: 5000, ended_at: 6000, distance_km: 9,
    energy_kwh: 1.8, route: [{ at: 5000, lat: 1, lon: 2, coordinate: 'wgs84' }],
  });
  assert.ok(trip);
  assert.equal(trip!.startedAt, 5000);
  assert.equal(trip!.distanceKm, 9);
  assert.equal(trip!.route[0].coordinate, 'wgs84');

  const charge = deserializeCharge({
    id: 'c2', startedAt: 7000, endedAt: 8000, type: 'QUICK',
    kwh: 40, soc_start: 20, soc_end: 90, power_timeline: [{ at: 7000, value: 60 }],
  });
  assert.ok(charge);
  assert.equal(charge!.type, 'unknown');
  assert.equal(charge!.socStart, 20);
  assert.equal(charge!.powerTimeline!.length, 1);
});

test('反序列化拒绝无 id 或无开始时间的脏数据', () => {
  assert.equal(deserializeTrip({ startedAt: 1 }), null);
  assert.equal(deserializeCharge({ id: 'x' }), null);
});
