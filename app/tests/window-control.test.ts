import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveWindowOpen } from '../src/data/cloud/windowSignals.ts';

test('四路车窗信号齐全时按实际开闭判定', () => {
  assert.equal(deriveWindowOpen([false, false, false, false]), false);
  assert.equal(deriveWindowOpen([false, true, false, false]), true);
});

test('部分车窗信号缺报时不因一路为空而永久状态未知', () => {
  assert.equal(deriveWindowOpen([false, false, null, null]), false);
  assert.equal(deriveWindowOpen([false, true, null, null]), true);
  assert.equal(deriveWindowOpen([null, null, null, null]), null);
});
