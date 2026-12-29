import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeRecordPeriod, periodStart, periodTitles, recordPeriods } from '../src/data/recordPeriod.ts';
import { drivingCalendar, previousEnergyMonth } from '../src/data/energyComposition.ts';
import { catalogOrder, energyCards, restoreCards } from '../src/features/records/energyCards.ts';

test('时间范围仅保留自然周，旧版近七天和无效偏好迁移到本周', () => {
  assert.deepEqual(recordPeriods.map(period => periodTitles[period]), ['最近一次', '本周', '本月', '全部']);
  for (const period of recordPeriods) assert.equal(normalizeRecordPeriod(period), period);
  for (const legacy of ['days', 'year', null, 'toString', undefined]) assert.equal(normalizeRecordPeriod(legacy), 'week');
  assert.equal(periodStart('recent'), 0);
});

test('周一只纳入当天，周二至周日仍从同一个本地周一零点统计', () => {
  const monday = +new Date(2026, 11, 28);
  for (let offset = 0; offset < 7; offset++) {
    const now = +new Date(2026, 11, 28 + offset, 23, 59);
    assert.equal(periodStart(normalizeRecordPeriod('days'), now), monday);
  }
  assert.equal(periodStart('week', +new Date(2027, 0, 4)), +new Date(2027, 0, 4));
});

test('统计上月与近三月行驶图按自然月计算，保留闰日和月末占位', () => {
  assert.deepEqual(previousEnergyMonth('2027-01-01'), { from: '2026-12-01', through: '2026-12-31' });
  assert.deepEqual(previousEnergyMonth('2024-03-31'), { from: '2024-02-01', through: '2024-02-29' });
  const { days, elapsed, offset, weeks } = drivingCalendar('2024-03-02');
  assert.equal(days.length, 91);
  assert.equal(days[0], '2024-01-01');
  assert.equal(days[59], '2024-02-29');
  assert.equal(days[elapsed - 1], '2024-03-02');
  assert.equal(days.at(-1), '2024-03-31');
  assert.equal(offset, 0);
  assert.equal(weeks, 13);
  const january = drivingCalendar('2027-01-01');
  assert.equal(january.days[0], '2026-11-01');
  assert.equal(january.offset, 6);
  assert.equal(january.weeks, 14);
  assert.equal(january.elapsed, 62);
});

test('统计卡片库覆盖三种尺寸，图表单独安装', () => {
  assert.equal(new Set(catalogOrder).size, 27);
  assert.deepEqual(catalogOrder.filter(key => energyCards[key].size === 'chart'),
    ['trend', 'composition', 'breakdown', 'breakdownRing', 'monthDriveMap', 'cost', 'officialCharges']);
  for (const size of ['small', 'wide']) assert.ok(catalogOrder.some(key => energyCards[key].size === size));
  assert.ok(catalogOrder.includes('nextServiceDays') && catalogOrder.includes('nextServiceKm'));
});

test('统计卡片删除后不会再被版本迁移插回', () => {
  const custom = ['weekKm', 'efficiency', 'rank', 'trend', 'breakdown', 'cost', 'officialCharges', 'nextServiceDays', 'nextServiceKm'];
  assert.deepEqual(restoreCards({ version: 4, cards: custom }), custom);
  assert.deepEqual(restoreCards({ version: 4, cards: [] }), []);
  // 从旧版本升级时补一次保养剩余天数/里程卡片。
  const upgraded = restoreCards({ version: 3, cards: ['weekKm', 'efficiency', 'rank', 'trend', 'breakdown', 'cost', 'officialCharges'] });
  assert.ok(upgraded.includes('nextServiceDays') && upgraded.includes('nextServiceKm'));
  // 旧数组布局仍只迁移一次。
  const legacy = restoreCards(['weekKm', 'efficiency', 'rank', 'trend', 'breakdown', 'cost']);
  assert.ok(['totalDays', 'totalKm', 'totalKwh', 'monthKm', 'officialCharges', 'nextServiceDays', 'nextServiceKm'].every(key => legacy.includes(key)));
});

test('自然周从周一开始，跨年周与本年分别取各自的起点', () => {
  const sunday = +new Date(2023, 0, 1, 18, 30);
  assert.equal(periodStart('week', sunday), +new Date(2022, 11, 26));
  assert.equal(periodStart('month', sunday), +new Date(2023, 0, 1));
  assert.equal(periodStart('year', sunday), +new Date(2023, 0, 1));
  assert.equal(periodStart('week', +new Date(2023, 0, 2)), +new Date(2023, 0, 2));
  assert.equal(periodStart('month', +new Date(2024, 1, 29, 23)), +new Date(2024, 1, 1));
  assert.equal(periodStart('all', sunday), 0);
});
