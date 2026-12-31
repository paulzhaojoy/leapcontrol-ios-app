import { strict as assert } from 'node:assert';
import test from 'node:test';
import { speedColor, SPEED_BANDS, SPEED_COLORS } from '../src/features/vehicle/speedScale.ts';

test('行程车速色阶与魔搭 speedColor 一致：慢=红，快=深绿，按绝对 km/h 分 5 档', () => {
  assert.deepEqual([...SPEED_COLORS], ['#ef4444', '#f59e0b', '#22c55e', '#16a34a', '#15803d']);
  assert.deepEqual(SPEED_BANDS.map(band => band.label), ['0 ~ 15', '15 ~ 30', '30 ~ 55', '55 ~ 95', '> 95']);
  assert.equal(speedColor(0), '#ef4444');
  assert.equal(speedColor(14.9), '#ef4444');
  assert.equal(speedColor(-5), '#ef4444');
  assert.equal(speedColor(15), '#f59e0b');
  assert.equal(speedColor(30), '#22c55e');
  assert.equal(speedColor(55), '#16a34a');
  assert.equal(speedColor(95), '#16a34a');
  assert.equal(speedColor(95.1), '#15803d');
  assert.equal(speedColor(120), '#15803d');
  assert.equal(speedColor(null), null);
  assert.equal(speedColor(undefined), null);
  assert.equal(speedColor(Number.NaN), null);
});
