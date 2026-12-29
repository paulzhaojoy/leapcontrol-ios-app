import assert from 'node:assert/strict';
import test from 'node:test';
import { mapModelscopeTrip, mapModelscopeCharge, mapParkedDrain, defaultModelScopeStatus, buildModelScopeRawAuth, offlineCacheFallback } from '../src/data/modelsource.ts';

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
    { ts_ms: 1_700_000_000_000, lat: 31.2, lon: 121.4, speed_kmh: 0, soc: 80, coord_system: 'GCJ02', voltage_v: 400, current_a: 0, battery_temp_c: 12, interior_temp_c: 20 },
    { ts_ms: 1_700_000_300_000, lat: 31.25, lon: 121.45, speed_kmh: 60, soc: 75, coord_system: 'GCJ02', voltage_v: 380, current_a: 50, battery_temp_c: 14, interior_temp_c: 22 },
    { ts_ms: 1_700_000_600_000, lat: 31.3, lon: 121.5, speed_kmh: 0, soc: 70, coord_system: 'GCJ02', voltage_v: 370, current_a: -20, battery_temp_c: 15, interior_temp_c: 23 },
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
  assert.equal(trip.telemetry?.length, 3);
  assert.equal(trip.telemetry?.[1].voltage, 380);
  assert.equal(trip.telemetry?.[1].current, 50);
  assert.equal(trip.telemetry?.[1].power, 19);
  assert.equal(trip.telemetry?.[1].batteryTemp, 14);
  assert.equal(trip.telemetry?.[2].power, -7.4);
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

test('魔搭行程映射：估算耗电与起止表显续航（含轨迹点兜底）正确带出', () => {
  const direct = mapModelscopeTrip({
    id: 61, status: 'completed', start_time_ms: 1000, end_time_ms: 1_381_000,
    distance_km: 20, start_soc: 65.7, end_soc: 61.2,
    energy_kwh: 2.53, start_range_km: 268, end_range_km: 266,
  })!;
  assert.equal(direct.energyKwh, 2.53);
  assert.equal(direct.efficiency, 12.7);
  assert.equal(direct.rangeStartKm, 268);
  assert.equal(direct.rangeEndKm, 266);

  const fallback = mapModelscopeTrip({
    id: 62, status: 'completed', start_time_ms: 1000, end_time_ms: 1_381_000,
    distance_km: 14, energy_kwh: 2.3,
  }, [
    { ts_ms: 1000, lat: 31, lon: 121, remaining_range_km: 1739 },
    { ts_ms: 1_381_000, lat: 31.1, lon: 121.1, remaining_range_km: 1730 },
  ])!;
  assert.equal(fallback.energyKwh, 2.3);
  assert.equal(fallback.efficiency, 16.4);
  assert.equal(fallback.rangeStartKm, 1739);
  assert.equal(fallback.rangeEndKm, 1730);
});

test('魔搭行程映射：CLTC 起止续航只取真实 3257 值，缺时保持 null 不推算', () => {
  const direct = mapModelscopeTrip({
    id: 63, status: 'completed', start_time_ms: 1000, end_time_ms: 1_381_000,
    distance_km: 30, start_range_km: 268, end_range_km: 240,
    start_cltc_range_km: 501, end_cltc_range_km: 470,
  })!;
  assert.equal(direct.cltcRangeStartKm, 501);
  assert.equal(direct.cltcRangeEndKm, 470);

  const fallback = mapModelscopeTrip({
    id: 64, status: 'completed', start_time_ms: 1000, end_time_ms: 1_381_000,
    distance_km: 14, start_range_km: 268, end_range_km: 254,
  }, [
    { ts_ms: 1000, lat: 31, lon: 121, remaining_range_km: 268, cltc_range_km: 489 },
    { ts_ms: 1_381_000, lat: 31.1, lon: 121.1, remaining_range_km: 254, cltc_range_km: 475 },
  ])!;
  assert.equal(fallback.cltcRangeStartKm, 489);
  assert.equal(fallback.cltcRangeEndKm, 475);

  const legacy = mapModelscopeTrip({
    id: 65, status: 'completed', start_time_ms: 1000, end_time_ms: 1_381_000,
    distance_km: 14, start_range_km: 268, end_range_km: 254,
  }, [
    { ts_ms: 1000, lat: 31, lon: 121, remaining_range_km: 268 },
  ])!;
  assert.equal(legacy.cltcRangeStartKm, null);
  assert.equal(legacy.cltcRangeEndKm, null);
});

test('魔搭行程映射：最高速度与车内温度采样（⚠️ 字段）正确带出', () => {
  const trip = mapModelscopeTrip({
    id: 51, status: 'completed', start_time_ms: 1000, end_time_ms: 3_600_000,
    max_speed_kmh: 88, distance_km: 20,
  }, [
    { ts_ms: 1000, lat: 31, lon: 121, interior_temp_c: 24.5, speed_kmh: 0 },
    { ts_ms: 2000, lat: 31.1, lon: 121.1, interior_temp_c: 26.0, speed_kmh: 50 },
  ])!;
  assert.equal(trip.maxSpeedKmh, 88);
  assert.equal(trip.interiorTempSamples?.length, 2);
  assert.equal(trip.interiorTempSamples?.[0].value, 24.5);
});

test('魔搭充电映射：里程锚点与 5 分钟电量桶（⚠️ 字段）正确带出', () => {
  const charge = mapModelscopeCharge({
    id: 22, start_time_ms: 1000, end_time_ms: 3_601_000, is_fast_charge: 1,
    energy_kwh: 30, anchor_odometer_km: 1069, settled_driven_km: 367,
    energy_slices: [
      { s: 1000, e: 301_000, kwh: 8 },
      { s: 301_000, e: 601_000, kwh: 0 }, // 无效桶应被过滤
    ],
  })!;
  assert.equal(charge.anchorOdometerKm, 1069);
  assert.equal(charge.settledDrivenKm, 367);
  assert.equal(charge.energySlices?.length, 1);
  assert.equal(charge.energySlices?.[0].kwh, 8);
});

test('驻车掉电映射：时长/SOC/电量/温度正确转换，缺字段不崩', () => {
  const row = mapParkedDrain({
    id: 3, start_time_ms: 1_700_000_000_000, end_time_ms: 1_700_000_000_000 + 18.8 * 3_600_000,
    duration_hours: 18.8, start_soc: 72, end_soc: 71, soc_drop_pct: 1.0,
    energy_kwh: 0.79, sentry_active_ratio: 0, min_battery_temp_c: 22,
    start_range_km: 268, end_range_km: 266, odometer_km: 12345,
  })!;
  assert.ok(row);
  assert.equal(row.id, 'pd-3');
  assert.equal(row.durationHours, 18.8);
  assert.equal(row.socDropPct, 1.0);
  assert.equal(row.energyKwh, 0.79);
  assert.equal(row.minBatteryTempC, 22);
  assert.equal(row.startRangeKm, 268);
  assert.equal(row.endRangeKm, 266);
  assert.equal(row.sentryRatio, 0);
  // 折算日掉电率 = 1.0 / 18.8 * 24 ≈ 1.28 %/天
  assert.ok(Math.abs((row.socDropPct / row.durationHours * 24) - 1.2766) < 0.01);

  const fallback = mapParkedDrain({
    id: 4, start_time_ms: 1000, end_time_ms: 3_601_000, start_soc: 50, end_soc: 49,
  })!;
  assert.equal(fallback.socDropPct, 1); // 缺 soc_drop_pct 时按起止差算
  assert.equal(fallback.startRangeKm, null);
  assert.equal(fallback.endRangeKm, null);
  assert.ok(fallback.durationHours > 0);
  assert.equal(mapParkedDrain({ id: 5 }), null); // 缺时间直接丢弃
});

test('魔搭行程映射：同步已翻译起终点短地名，透传坐标文本不算已翻译', () => {
  const trip = mapModelscopeTrip({
    id: 91, status: 'completed', start_time_ms: 1000, end_time_ms: 2000,
    start_location: '世纪公园地下车库', end_location: '张江高科园区',
  })!;
  assert.equal(trip.startLocation, '世纪公园地下车库');
  assert.equal(trip.endLocation, '张江高科园区');

  const coord = mapModelscopeTrip({
    id: 92, status: 'completed', start_time_ms: 1000, end_time_ms: 2000,
    start_location: '121.54321,31.23456', end_location: '   ',
  })!;
  assert.equal(coord.startLocation, null);
  assert.equal(coord.endLocation, null);
});

test('官方统计离线兜底：请求失败读本地快照，无快照时抛出原错误', async () => {
  const snapshot = { vin: 'LSV123', today: '2026-12-27', daily: [{ day: '2026-12-26', mileage_km: 97, energy_kwh: 14.2, drive_ec: 12, ac_ec: 2.2, other_ec: 0, status: 'ok' }], summary: null };
  const cached = await offlineCacheFallback('modelscope-cache-v1:official-stats:LSV123', new Error('offline'),
    async () => snapshot);
  assert.equal(cached, snapshot);
  assert.equal(cached.daily[0].mileage_km, 97);

  const empty = offlineCacheFallback('missing', new Error('offline'), async () => undefined);
  await assert.rejects(empty, /offline/);

  const broken = offlineCacheFallback('broken', new Error('offline'), async () => { throw new Error('IDB error'); });
  await assert.rejects(broken, /offline/);
});
