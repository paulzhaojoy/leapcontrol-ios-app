import { strict as assert } from 'node:assert';
import test from 'node:test';
import { maintenanceRemaining, remainingDays, remainingKm } from '../src/features/records/maintenance.ts';

test('first maintenance is 3000km or 3 months (90 days)', () => {
  assert.deepEqual(maintenanceRemaining(0, 0), { days: 90, km: 3000, nextDay: 90, nextKm: 3000 });
  assert.deepEqual(maintenanceRemaining(1234, 30), { days: 60, km: 1766, nextDay: 90, nextKm: 3000 });
  assert.deepEqual(maintenanceRemaining(3000, 90), { days: 0, km: 0, nextDay: 90, nextKm: 3000 });
});

test('subsequent maintenance repeats every 10000km or 1 year from purchase', () => {
  assert.deepEqual(remainingKm(3001), { km: 9999, next: 13000 });
  assert.deepEqual(remainingKm(13000), { km: 0, next: 13000 });
  assert.deepEqual(remainingKm(13001), { km: 9999, next: 23000 });
  assert.deepEqual(remainingKm(12999.2), { km: 1, next: 13000 });
  assert.deepEqual(remainingDays(91), { days: 274, next: 365 });
  assert.deepEqual(remainingDays(365), { days: 0, next: 365 });
  assert.deepEqual(remainingDays(366), { days: 364, next: 730 });
  assert.deepEqual(remainingDays(436), { days: 294, next: 730 });
});

test('missing readings yield null remaining values', () => {
  assert.deepEqual(maintenanceRemaining(null, 100), { days: 265, km: null, nextDay: 365, nextKm: null });
  assert.deepEqual(maintenanceRemaining(1000, undefined), { days: null, km: 2000, nextDay: null, nextKm: 3000 });
  assert.deepEqual(maintenanceRemaining(null, null), { days: null, km: null, nextDay: null, nextKm: null });
});
