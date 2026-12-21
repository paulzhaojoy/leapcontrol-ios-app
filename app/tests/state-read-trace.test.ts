import test from 'node:test';
import assert from 'node:assert/strict';
import { modelField, observeRead, responseShape, startReadTrace } from '../src/data/cloud/stateReadTrace.ts';

test('isolates the selected account and vehicle and exports only known model and response facts', () => {
  const finish = startReadTrace('account-A', 'vin-A');
  const record = () => ({ operation: 'vehicle-state' as const, model: modelField('car owner nickname'), ...responseShape({
    _status: 200, code: 302010205, result: 'secret', message: 'sensitive', data: { vin: 'vin-A', collectTime: 123, signalMap: { position: 'private' } },
  }, 'VIN-A') });
  observeRead('account-B', undefined, record);
  observeRead('account-A', 'vin-B', record);
  observeRead('account-A', 'vin-A', record);
  observeRead('account-A', undefined, () => ({ operation: 'credential-renewal', stage: 'exchange' }));
  const snapshot = finish();
  observeRead('account-A', 'vin-A', record);
  assert.equal(snapshot.events.length, 2);
  assert.deepEqual(snapshot.events[0], { operation: 'vehicle-state', model: 'present-other', httpStatus: 200, code: 302010205,
    result: undefined, hasData: true, signalCount: 1, hasCollectTime: true, vinMatch: true });
  assert.equal(modelField('零跑 B10 2025'), 'B10');
  assert.equal(modelField(null), 'absent');
  assert.equal(responseShape({ code: 302010205 }, 'A').signalCount, undefined);
  assert.equal(responseShape({ data: { vin: 'B', signalMap: {} } }, 'A').vinMatch, false);
});
