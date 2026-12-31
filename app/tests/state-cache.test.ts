import test from 'node:test';
import assert from 'node:assert/strict';
import { CAR_STATE_AUTO_REFRESH_MS, clearAllCachedCarStates, clearCachedCarState, isCarStateRefreshDue, readCachedCarState, saveCachedCarState } from '../src/data/cloud/stateCache.ts';
import type { CarState } from '../src/data/types.ts';

class MemoryStorage {
  private data = new Map<string, string>();
  get length() { return this.data.size; }
  key(index: number) { return [...this.data.keys()][index] ?? null; }
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, String(value)); }
  removeItem(key: string) { this.data.delete(key); }
  clear() { this.data.clear(); }
}

const state = (vehicleId: string, soc: number): CarState => ({
  vehicleId, updatedAt: 1000, reportedAt: 900, freshness: 'fresh', soc, rangeKm: 300,
  fuelPercent: null, fuelRangeKm: null, locked: true, trunkOpen: false, windowOpen: false,
  sunshadeOpen: false, insideTempC: 24, outsideTempC: 20, tirePressureKpa: [],
  charging: 'unplugged', climateOn: false, isDriving: false,
});

test('上次车况按车辆隔离保存，并可直接读回', () => {
  (globalThis as any).localStorage = new MemoryStorage();
  saveCachedCarState('user:A', state('A', 77), 12345);
  saveCachedCarState('user:B', state('B', 42), 23456);
  assert.deepEqual(readCachedCarState('user:A'), { state: state('A', 77), fetchedAt: 12345 });
  assert.deepEqual(readCachedCarState('user:B'), { state: state('B', 42), fetchedAt: 23456 });
  assert.equal(readCachedCarState('user:C'), undefined);
  assert.equal(readCachedCarState(''), undefined);
});

test('损坏或旧格式缓存被忽略，清除只影响指定车辆', () => {
  (globalThis as any).localStorage = new MemoryStorage();
  saveCachedCarState('user:A', state('A', 77), 12345);
  (globalThis as any).localStorage.setItem('leapmore.last-car-state:user:B', '{broken');
  assert.equal(readCachedCarState('user:B'), undefined);
  clearCachedCarState('user:A');
  assert.equal(readCachedCarState('user:A'), undefined);
  saveCachedCarState('user:A', state('A', 10), 1);
  saveCachedCarState('user:B', state('B', 20), 2);
  clearAllCachedCarStates();
  assert.equal(readCachedCarState('user:A'), undefined);
  assert.equal(readCachedCarState('user:B'), undefined);
});

test('打开 App 时距上次刷新超过 1 小时才自动刷新车况，1 小时内保持缓存', () => {
  const now = 10_000_000;
  assert.equal(isCarStateRefreshDue(undefined, now), true);
  assert.equal(isCarStateRefreshDue(null, now), true);
  assert.equal(isCarStateRefreshDue(0, now), true);
  assert.equal(isCarStateRefreshDue(now - 30 * 60_000, now), false);
  assert.equal(isCarStateRefreshDue(now - CAR_STATE_AUTO_REFRESH_MS, now), false);
  assert.equal(isCarStateRefreshDue(now - CAR_STATE_AUTO_REFRESH_MS - 1, now), true);
  assert.equal(isCarStateRefreshDue(now + 60_000, now), false);
});
