import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateCharge, priceAt, splitPeriod, validPeriods } from '../src/data/tariff.ts';
import type { Tariff } from '../src/data/types.ts';

const periods = [
  { start: '06:00', end: '12:00', price: 1 },
  { start: '12:00', end: '21:00', price: 2 },
  { start: '21:00', end: '06:00', price: .5 },
];
const tariff: Tariff = {
  ac: { peak: 1, valley: .25, valleyStart: '23:00', valleyEnd: '07:00', efficiency: 100 },
  dc: { periods, efficiency: 95 },
};
const custom: Tariff = { ...tariff, ac: { ...tariff.ac, mode: 'periods', periods } };

test('legacy and custom AC tariffs use the start boundary and exclude the end', () => {
  for (const [minute, legacy, multi] of [[0,.25,.5],[360,.25,1],[420,1,1],[720,1,2],[1260,1,.5],[1380,.25,.5]]) {
    assert.equal(priceAt('ac', minute, tariff), legacy);
    assert.equal(priceAt('ac', minute, custom), multi);
    assert.equal(priceAt('dc', minute, tariff), multi);
    assert.equal(priceAt('ac', minute, { ...custom, ac: { ...custom.ac, mode: 'peak' } }), legacy);
  }
});

test('custom AC pricing weights partial periods and whole days across midnight', () => {
  const cost = (hours: number) => estimateCharge({ type: 'ac', startHHMM: '20:30', durationMin: 60 * hours, batteryKwh: hours }, custom).cost;
  assert.equal(cost(10), .5 * 2 + 9 * .5 + .5);
  assert.equal(cost(58), 2 * (6 + 9 * 2 + 9 * .5) + cost(10));
});

test('splitting an overnight period preserves every per-minute price', () => {
  const rows = splitPeriod([periods[2], periods[0], periods[1]]);
  assert.equal(rows[0].end, '01:30');
  assert.equal(rows[1].start, '01:30');
  assert.ok(validPeriods(rows));
  for (let minute = 0; minute < 1440; minute++) {
    assert.equal(priceAt('ac', minute, { ...custom, ac: { ...custom.ac, periods: rows } }), priceAt('ac', minute, custom));
  }
});

test('periods must cover one day without gaps, duplicate intervals or overlaps', () => {
  assert.ok(validPeriods(periods));
  assert.equal(validPeriods([]), false);
  assert.equal(validPeriods([...periods, ...periods]), false);
  for (const end of ['06:00','11:59','12:01','24:00','12:60','']) {
    assert.equal(validPeriods([{ ...periods[0], end }, ...periods.slice(1)]), false);
  }
});
