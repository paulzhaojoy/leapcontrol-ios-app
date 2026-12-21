import assert from 'node:assert/strict';
import test from 'node:test';
import { mapModelscopeTrip, mapModelscopeCharge, defaultModelScopeStatus, buildModelScopeRawAuth } from '../src/data/modelsource.ts';

test('魔搭行程映射：时间/里程/SOC/能耗/轨迹点正确转成零控结构', () => {
  const raw = {
    id: 42, vin: 'LSV123', status: 'completed',
    start_time_ms: 1_700_000_000_000, end_time_ms: 1_700_000_600_000,
    start_lat: 31.2, start_lon: 121.4, end_lat: 31.3, end_lon: 121.5,
    start_mileage: 1000, end_mileage: 1012, distance_km: 12,
    start_soc: 80, end_soc: 70, point_count: 3,
    driver_ec_kwh: 1.6, ac_ec_kwh: 0.4, other_ec_kwh: 0,
  };
  const points = [
    { ts_ms: 1_700_000_000_000, lat: 31.2, lon: 121.4, speed_kmh: 0, soc: 80, coord_system: 'GCJ02' },
    { ts_ms: 1_700_000_300_000, lat: 31.25, lon: 121.45, speed_kmh: 60, soc: 75, coord_system: 'GCJ02' },
    { ts_ms: 1_700_000_600_000, lat: 31.3, lon: 121.5, speed_kmh: 0, soc: 70, coord_system: 'GCJ02' },
  ];
  const trip = mapModelscopeTrip(raw, points)!;
  assert.ok(trip);
  assert.equal(trip.id, 'ms-42');
  assert.equal(trip.startedAt, 1_700_000_000_000);
  assert.equal(trip.endedAt, 1_700_000_600_000);
  assert.equal(trip.distanceKm, 12);
  assert.equal(trip.durationMin, 10);
  assert.equal(trip.socStart, 80);
  assert.equal(trip.socEnd, 70);
  assert.equal(trip.energyKwh, 2);
  assert.equal(trip.route.length, 3);
  assert.equal(trip.route[0].coordinate, 'gcj02');
  assert.equal(trip.speeds.length, 3);
  assert.equal(trip.socSamples.length, 3);
  assert.equal(trip.complete, true);
});

test('魔搭 active 行程没有真正结束时间，App 应显示为进行中', () => {
  const trip = mapModelscopeTrip({
    id: 8, status: 'active', start_time_ms: 1_700_000_000_000,
    end_time_ms: 1_700_000_044_000, start_lat: 31, start_lon: 121,
    distance_km: 0, point_count: 1,
  })!;
  assert.equal(trip.endedAt, null);
  assert.equal(trip.complete, false);
  assert.equal(trip.durationMin, null);
});

test('魔搭行程无轨迹点时降级为起终点两点，缺字段不崩', () => {
  const trip = mapModelscopeTrip({
    id: 7, status: 'completed', start_time_ms: 1000, end_time_ms: 2000,
    start_lat: 31, start_lon: 121, end_lat: 31.1, end_lon: 121.1,
  })!;
  assert.equal(trip.route.length, 2);
  assert.equal(trip.energyKwh, null);
  assert.equal(trip.distanceKm, null);
});

test('魔搭充电映射：快慢充类型/进行中状态/电量正确', () => {
  const done = mapModelscopeCharge({
    id: 11, start_time_ms: 1000, end_time_ms: 5000, is_fast_charge: 1,
    energy_kwh: 38.5, start_soc: 20, end_soc: 80, is_in_progress: 0,
  })!;
  assert.equal(done.id, 'msc-11');
  assert.equal(done.type, 'dc');
  assert.equal(done.kwh, 38.5);
  assert.equal(done.endedAt, 5000);
  assert.equal(done.partial, false);

  const ongoing = mapModelscopeCharge({
    id: 12, start_time_ms: 1000, end_time_ms: 2000, is_fast_charge: 0,
    energy_kwh: 3.2, start_soc: 50, end_soc: 55, is_in_progress: 1,
  })!;
  assert.equal(ongoing.type, 'ac');
  assert.equal(ongoing.endedAt, null);
  assert.equal(ongoing.partial, true);
});

test('魔搭状态默认未配置', () => {
  const s = defaultModelScopeStatus();
  assert.equal(s.configured, false);
  assert.equal(s.tripCount, 0);
  assert.equal(s.lastError, null);
});

test('魔搭凭据同步载荷：旧账号令牌与新网关会话都带上，签名密钥转 base64', () => {
  const session = {
    account: { userId: 'acc-1', token: 'old-token', refreshToken: 'old-refresh', accountNumber: 'enc', maskedPhone: '138****0000', expiresAt: 1 },
    car: { accessToken: 'new-token', refreshToken: 'new-refresh', hkdfKeyHex: '001122aabb', expiresAt: 2 },
    deviceId: 'dev-1',
    vehicles: [{ vin: 'LSV12345678901234' }],
  };
  const raw = JSON.parse(buildModelScopeRawAuth(session as never, '13800138000'));
  assert.equal(raw.accountId, 'acc-1');
  assert.equal(raw.token, 'old-token');
  assert.equal(raw.refreshToken, 'old-refresh');
  assert.equal(raw.deviceID, 'dev-1');
  assert.equal(raw.phone, '13800138000');
  assert.equal(raw.newAuth.accessToken, 'new-token');
  assert.equal(raw.newAuth.refreshToken, 'new-refresh');
  assert.equal(raw.newAuth.signKeyBase64, Buffer.from('001122aabb', 'hex').toString('base64'));
});
