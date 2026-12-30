import test from 'node:test';
import assert from 'node:assert/strict';
import { chargeEstimate, chargeEstimateDuration } from '../src/data/chargeEstimate.ts';

test('优先使用车辆上报的剩余分钟（含小数向上取整）', () => {
  const result = chargeEstimate({ remainingChargeMinutes: 47.2, soc: 60, power: 7 }, 90, 69.9);
  assert.deepEqual(result, { minutes: 48, source: 'vehicle', target: 90 });
});

test('车辆上报值无效（0、65535、null）时按当前功率估算', () => {
  for (const reported of [0, 0xffff, null, undefined]) {
    const result = chargeEstimate({ remainingChargeMinutes: reported, soc: 40, power: 7 }, 90, 70);
    // (90 - 40) * 70 / 100 = 35 kWh；35 * 60 / 7 = 300 分钟
    assert.deepEqual(result, { minutes: 300, source: 'power', target: 90 });
  }
});

test('已达充电上限返回 0 分钟，不依赖上报与功率', () => {
  assert.deepEqual(chargeEstimate({ remainingChargeMinutes: null, soc: 90, power: 7 }, 90, 70), { minutes: 0, source: 'reached', target: 90 });
  assert.deepEqual(chargeEstimate({ remainingChargeMinutes: null, soc: 95, power: 0 }, 90, 70), { minutes: 0, source: 'reached', target: 90 });
});

test('缺少功率或容量时无法估算', () => {
  assert.equal(chargeEstimate({ remainingChargeMinutes: null, soc: 40, power: null }, 90, 70), null);
  assert.equal(chargeEstimate({ remainingChargeMinutes: null, soc: 40, power: 0 }, 90, 70), null);
  assert.equal(chargeEstimate({ remainingChargeMinutes: null, soc: 40, power: 7 }, 90, null), null);
  assert.equal(chargeEstimate({ remainingChargeMinutes: null, soc: 40, power: 7 }, null, 70), null);
});

test('上报值存在但已超上限时不给充至标签', () => {
  const result = chargeEstimate({ remainingChargeMinutes: 5, soc: 95, power: 3 }, 90, 70);
  assert.deepEqual(result, { minutes: 5, source: 'vehicle', target: null });
});

test('时长拆分小时与分钟', () => {
  assert.deepEqual(chargeEstimateDuration(0), { hours: 0, minutes: 0 });
  assert.deepEqual(chargeEstimateDuration(59), { hours: 0, minutes: 59 });
  assert.deepEqual(chargeEstimateDuration(60), { hours: 1, minutes: 0 });
  assert.deepEqual(chargeEstimateDuration(135), { hours: 2, minutes: 15 });
});
