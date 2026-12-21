import test from 'node:test';
import assert from 'node:assert/strict';
import { cabinCapabilities, cabinEvidence, cabinLimits, readCabin, seatFolded, validClimate } from '../src/data/cabin.ts';
import { allowsPreparationContent, preparationContent, type PreparationPreset } from '../src/data/cloud/preparation.ts';
import { applyConfirmedControls, canAdjustTemperature, confirmedStatePatch, encodeRemote, matchesReportedCommand, matchesRemoteState, requiresSeatReadback, seatCommandFeedback } from '../src/data/cloud/remote.ts';
import { availableClimatePresets } from '../src/data/cloud/climatePresets.ts';
import { chargeControlReady, permitsChargeControl } from '../src/data/cloud/chargeControl.ts';
import { marketFamily, modelYear, pictureUrls, vehiclePicture } from '../src/data/vehiclePicture.ts';
import type { Vehicle, CarState } from '../src/data/types.ts';

test('健康充电只采信同车的新报告或带有开关变化的新采集结果', () => {
  const command = { kind: 'charge', health: true } as const;
  const before = { vehicleId: 'A', healthCharging: false, reportedAt: 5000, updatedAt: 6000 } as CarState;
  const frame = { ...before, healthCharging: true, updatedAt: 12000 };
  const matches = (update: Partial<CarState>) => matchesReportedCommand(command, before, { ...frame, ...update }, 10000);
  assert.equal(matches({}), true);
  assert.equal(matches({ reportedAt: 11000 }), true);
  assert.equal(matches({ reportedAt: 4000 }), false);
  assert.equal(matches({ updatedAt: 9000 }), false);
  assert.equal(matches({ vehicleId: 'B' }), false);
  assert.equal(matches({ healthCharging: null }), false);
  assert.equal(matches({ healthCharging: false }), false);
  assert.equal(matchesReportedCommand(command, { ...before, healthCharging: true }, frame, 10000), false);
  assert.equal(matchesReportedCommand(command, { ...before, reportedAt: null }, { ...frame, reportedAt: null }, 10000), true);
});

const owner: Vehicle = { id: 'demo', vin: 'demo', model: '零跑', carType: 'C16', nickname: '', year: 2025, source: 'fixture',
  abilitySource: 'abilities', abilities: ['21','22','43','67','85'], seatLayout: 1 };
const report = readCabin({ '1879': '0', '3727': '0', '2119': '1', '10707': '5', '10708': '0', '10709': '1' });

test('charging controls require capability and permission and unlock only a stopped AC connection', () => {
  const vehicle = { ...owner, abilities: ['88'], commandRights: ['193'] };
  assert.equal(permitsChargeControl(vehicle, 'stopCharge'), true);
  assert.equal(permitsChargeControl({ ...vehicle, abilities: [] }, 'stopCharge'), false);
  assert.equal(permitsChargeControl(vehicle, 'unlockChargeConnector'), false);
  const charging = { charging: 'charging', chargeType: 'ac', chargeStatusCode: 1, chargeConnectorLocked: true } as const;
  const finished = { ...charging, charging: 'done', chargeStatusCode: 2 } as const;
  assert.equal(chargeControlReady('stopCharge', charging), true);
  assert.equal(chargeControlReady('unlockChargeConnector', charging), false);
  assert.equal(chargeControlReady('unlockChargeConnector', finished), true);
  assert.equal(chargeControlReady('unlockChargeConnector', { ...finished, chargeType: 'dc' }), false);
  assert.equal(chargeControlReady('unlockChargeConnector', { ...finished, chargeConnectorLocked: false }), false);
  assert.equal(chargeControlReady('unlockChargeConnector', { ...finished, chargeConnectorLocked: null }), true);
  assert.deepEqual(encodeRemote({ kind: 'stopCharge' }), { id: 193, state: { value: 'finish' } });
  assert.deepEqual(encodeRemote({ kind: 'unlockChargeConnector' }), { id: 192, state: { operation: 'unlock' } });

  const sent = 1_000_000;
  const before = { ...charging, reportedAt: sent - 1000 } as CarState;
  const frame = { ...before, ...finished, reportedAt: sent + 1000 };
  assert.equal(matchesReportedCommand({ kind: 'stopCharge' }, before, frame, sent), true);
  for (const chargeStatusCode of [3, 5, null]) {
    assert.equal(matchesReportedCommand({ kind: 'stopCharge' }, before, { ...frame, chargeStatusCode }, sent), false);
  }
  assert.equal(matchesReportedCommand({ kind: 'stopCharge' }, before, { ...frame, reportedAt: before.reportedAt }, sent), false);
});
test('each seat uses its own feature and layout, independently of the last frame', () => {
  const cab = cabinCapabilities(owner);
  assert.deepEqual(cab.seat('copilot','vent'), { present: true, writable: true });
  assert.equal(cab.seat('driver','vent').present, false);
  assert.deepEqual(cab.seat('rearRight','heat'), { present: true, writable: true });
  assert.equal(cab.seat('thirdRight','heat').present, false);
  assert.equal(cab.seat('thirdLeft','heat').present, true);
  assert.equal(cabinCapabilities({ ...owner, seatLayout: 2 }).seat('rearRight','heat').present, false);
  assert.equal(cabinCapabilities({ ...owner, seatLayout: 5 }).seat('thirdLeft','heat').present, false);
  for (const abilities of [[], undefined]) {
    const c = cabinCapabilities({ ...owner, abilitySource: abilities ? 'abilities' : 'legacy', abilities, cabinEvidence: cabinEvidence(report) });
    assert.equal(c.seat('rearLeft','heat').present, false);
  }
});
test('sharing grants never add equipment or authorize an unverified seat position', () => {
  const shared = { ...owner, shared: true, commandRights: ['170','301','370'], grants: { control: true, location: false, mileage: false } };
  assert.equal(cabinCapabilities(shared).seat('driver','vent').writable, false);
  const permissionOnly = { ...shared, abilities: undefined, abilitySource: undefined, commandRights: ['320','440'] };
  assert.equal(cabinCapabilities(permissionOnly).heater('steeringHeat').present, false);
  assert.equal(cabinCapabilities(permissionOnly).heater('mirrorHeat').present, false);
  assert.equal(cabinCapabilities({ ...shared, commandRights: [] }).seat('copilot','vent').writable, false);
  assert.equal(cabinCapabilities({ ...shared, grants: undefined }).action(170), false);
  assert.equal(allowsPreparationContent(shared, { seat_setting: { isHeat: false, right_front: '13' } }, false, false), true);
  assert.equal(allowsPreparationContent(shared, { seat_setting: { isHeat: false, left_rear: '13' } }, false, false), true);
  assert.equal(allowsPreparationContent(shared, { futureModule: { enable: true } }, false, false), false);
});
test('rear heat and ventilation intersect hardware, row layout, module grant and the actual command right', () => {
  const grants = { control: true, location: false, mileage: false };
  const can = (rights: string[], control = true) => cabinCapabilities({ ...owner, shared: true, grants: { ...grants, control }, commandRights: rights });
  assert.equal(can(['19']).seat('rearLeft','heat').writable, false);
  assert.equal(can(['301']).seat('rearLeft','heat').writable, true);
  assert.equal(can(['301']).seat('rearLeft','vent').writable, false);
  assert.equal(can(['370']).seat('rearRight','vent').writable, true);
  assert.equal(can(['370']).seat('rearRight','heat').writable, false);
  assert.equal(can(['301'], false).seat('thirdLeft','heat').writable, false);
  assert.equal(can(['301']).seat('thirdLeft','heat').writable, true);
  assert.equal(can(['301']).seat('thirdRight','heat').writable, false);
  assert.equal(cabinCapabilities({ ...owner, abilities: ['93'] }).seat('thirdRight','heat').writable, true);
  const unknown = cabinCapabilities({ ...owner, abilitySource: 'legacy', abilities: ['301'], cabinEvidence: ['rearLeft.heat'] });
  assert.deepEqual(unknown.seat('rearLeft','heat'), { present: true, writable: false });
  assert.equal(cabinCapabilities({ ...owner, source: 'ha' }).seat('rearLeft','heat').writable, false);
});

test('direct rear controls use the matching wire position and post-send report, including zero', () => {
  for (const [position, name, feature, signal] of [
    ['rearLeft','left_rear','seat','1879'], ['rearRight','right_rear','seat','1880'],
    ['rearLeft','left_rear','vent','3727'], ['rearRight','right_rear','vent','3728'],
    ['thirdLeft','left_third','seat','12276'], ['thirdRight','right_third','seat','12277'],
  ] as const) {
    for (const level of [0, 1, 2, 3]) {
      const cmd = { kind: 'seat', position, feature, level } as const;
      assert.deepEqual(encodeRemote(cmd), { id: feature === 'seat' ? 301 : 370, state: { position: name, level: String(level) } });
      const frame = { ...readCabin({ [signal]: level }), reportedAt: 3_000 } as CarState;
      const before = { ...frame, reportedAt: 1_000 };
      assert.ok(requiresSeatReadback(cmd));
      assert.equal(confirmedStatePatch(cmd), null);
      assert.equal(matchesReportedCommand(cmd, before, { ...frame, reportedAt: 1_999 }, 2_000), false);
      assert.equal(matchesReportedCommand(cmd, before, { ...frame, seatLevels: { driver: { heat: level, vent: level } } }, 2_000), false);
      assert.equal(matchesReportedCommand(cmd, before, frame, 2_000), true);
      assert.equal(seatCommandFeedback(cmd, 'confirmed', false), 'pending');
      assert.equal(seatCommandFeedback(cmd, 'failed', true), 'failed');
      assert.equal(seatCommandFeedback(cmd, 'pending', true), 'observed');
    }
  }
  const seat = { kind: 'seat', position: 'thirdRight', feature: 'seat', level: 1 } as const;
  assert.throws(() => encodeRemote({ ...seat, feature: 'vent' }));
  for (const level of [-1, 4, 1.5]) assert.throws(() => encodeRemote({ ...seat, level }));
});

test('multi-seat presets encode only selected seats and reject missing grants, folded sides and inconsistent modes', () => {
  const preset: PreparationPreset = { id: 'a', name: '备车', destination: null, climate: false, temperature: 24, fan: 2, seat: 'heat', steering: false, mirrors: false };
  const content = preparationContent({ ...preset, seatPositions: ['rearLeft', 'thirdLeft'] }, owner);
  assert.deepEqual(content.seat_setting, { enable: true, isHeat: true, left_front: '0', right_front: '0', left_rear: '3', right_rear: '0', left_third: '3', right_third: '0' });
  assert.equal((preparationContent(preset, owner).seat_setting as Record<string, unknown>).left_front, '3');
  const cmd = { kind: 'prepare', content } as const;
  assert.ok(requiresSeatReadback(cmd));
  const fold = readCabin({ '1879': 3, '12276': 3 }, { isLeftRearSeatFold: true });
  assert.ok(seatFolded(fold,'rearLeft'));
  assert.equal(seatFolded(fold,'rearRight'), false);
  assert.equal(allowsPreparationContent(owner, content, false, true, fold), false);
  assert.equal(allowsPreparationContent(owner, content, true, true, fold), true);
  assert.equal(allowsPreparationContent(owner, content, false, true, readCabin({ '1879': 0 })), false);
  assert.ok(matchesRemoteState(cmd, fold as CarState));
  assert.equal(matchesRemoteState(cmd, readCabin({ '1879': 3 }) as CarState), false);
  assert.equal(seatCommandFeedback(cmd, 'pending', true), 'pending');
  assert.equal(seatCommandFeedback(cmd, 'confirmed', false), 'pending');
  assert.equal(seatCommandFeedback(cmd, 'confirmed', true), 'observed');
  for (const seat_setting of [{ isHeat: true, left_third: '13' }, { isHeat: false, left_third: '13' }, { left_rear: '9' }]) {
    assert.equal(allowsPreparationContent(owner, { seat_setting }, false, true), false);
  }
});

test('read-only fridges require correlated signals and retain their position across partial reads', () => {
  assert.deepEqual(report.fridges.front, { power: 1, mode: 0, target: 5 });
  assert.ok(cabinEvidence(report).includes('fridge.front'));
  assert.equal(cabinCapabilities({ ...owner, cabinEvidence: cabinEvidence(report) }).fridge('rear'), false);
  assert.ok(!cabinEvidence(readCabin({ '10707': '0', '10708': '0', '10709': '0' })).includes('fridge.front'));
  assert.deepEqual(readCabin({ '11184': '', '11183': 99, '11182': '5' }).fridges.rear, { power: null, mode: null, target: 5 });
});
test('passenger control confirms only the passenger and preserves telemetry from other seats', () => {
  const command = { kind: 'seat', position: 'copilot', feature: 'vent', level: 3 } as const;
  assert.equal(encodeRemote(command).state.position, 'copilot');
  const state = { ...report, seatVent: 3, reportedAt: 1000 } as CarState;
  assert.equal(matchesRemoteState(command, state), false);
  const patched = applyConfirmedControls(state, [{ command, sentAt: 2000, confirmedAt: 2500 }], 3000)!;
  assert.equal(matchesRemoteState(command, patched), true);
  assert.equal(patched.seatLevels?.rearLeft?.heat, 0);
});
test('HVAC bounds use Celsius even for a gear-based display', () => {
  const hvac = cabinLimits({ HVAC: { temperature: { unit: 'gear', min: '1', max: '3', gearMapCelsius: { 1: [18,20], 3: [24,26] } }, fan: { min: '1', max: '9' } } });
  assert.deepEqual(hvac.temperature, { min: 18, max: 26 });
  assert.ok(validClimate({ ...owner, hvac }, 26, 9));
  assert.ok(validClimate({ ...owner, hvac }, 24.5, 3));
  assert.ok(!validClimate({ ...owner, hvac }, 24.2, 3));
  assert.ok(!validClimate({ ...owner, hvac }, 16, 7));
});

test('只有最新车况确认空调开启时，单独调温才可以免二次确认', () => {
  const state = { climateOn: true, freshness: 'fresh' } as const;
  const normal = { kind: 'climate', on: true, mode: 'auto', temp: 23.5, fan: 3 } as const;
  const adjustment = { ...normal, temperatureOnly: true } as const;
  assert.ok(canAdjustTemperature(adjustment, state, 'auto'));
  assert.deepEqual(encodeRemote(adjustment), encodeRemote(normal), '调温标志仅用于本地确认流程');
  assert.equal(canAdjustTemperature(normal, state, 'auto'), false);
  for (const change of [{ on: false }, { preset: true }, { checkMode: true }, { mode: 'def' }] as const) {
    assert.equal(canAdjustTemperature({ ...adjustment, ...change }, state, 'auto'), false);
  }
  for (const climateOn of [false, null]) {
    assert.equal(canAdjustTemperature(adjustment, { ...state, climateOn }, 'auto'), false);
  }
  for (const freshness of ['stale', 'offline', 'unknown'] as const) {
    assert.equal(canAdjustTemperature(adjustment, { ...state, freshness }, 'auto'), false);
  }
  assert.equal(canAdjustTemperature(adjustment, state, undefined), false);
});

test('手动风量车型调温需与最新上报的模式和风量一致', () => {
  const state = { climateOn: true, freshness: 'fresh', climateMode: 'heat', climateFan: 4 } as const;
  const adjustment = { kind: 'climate', on: true, mode: 'heat', temp: 24, fan: 4, temperatureOnly: true } as const;
  assert.ok(canAdjustTemperature(adjustment, state, 'manual'));
  assert.equal(canAdjustTemperature(adjustment, state, 'auto'), false);
  for (const change of [{ climateMode: 'cool' }, { climateFan: 3 }, { climateMode: null }, { climateFan: null }] as const) {
    assert.equal(canAdjustTemperature(adjustment, { ...state, ...change }, 'manual'), false);
  }
});

test('manual fan follows vehicle hardware, legacy UI permissions and model-specific mappings', () => {
  const control = (patch: Partial<Vehicle>) => cabinCapabilities({ ...owner, ...patch }).fanControl;
  assert.equal(control({ abilities: ['6', '12'] }), 'auto');
  assert.equal(control({ abilities: ['5', '12'] }), 'manual');
  assert.equal(control({ abilitySource: 'legacy', abilities: ['12', '170'] }), 'auto');
  assert.equal(control({ carType: 'T03', abilities: ['5', '6'] }), 'manual');
  assert.equal(control({ carType: 'S01', abilities: [] }), 'auto');
  assert.equal(control({ abilities: undefined }), undefined);
  const auto = { kind: 'climate', mode: 'auto', on: true, temp: 24, fan: 3 } as const;
  assert.equal(encodeRemote(auto).state.operate, 'auto');
  const frame = { climateOn: true, climateTempC: 24, climateFan: 5 } as CarState;
  assert.ok(matchesRemoteState(auto, frame));
  assert.ok(!matchesRemoteState({ ...auto, mode: 'cool' }, frame));
  assert.deepEqual(confirmedStatePatch(auto), { climateOn: true, climateTempC: 24 });
  const heat = { ...auto, mode: 'heat', fan: 5, checkMode: true } as const;
  const before = { ...frame, climateMode: 'cool', reportedAt: 1_000 } as const;
  assert.equal(matchesReportedCommand(heat, before, { ...before, reportedAt: 2_000 }, 2_000), false);
  assert.equal(matchesReportedCommand(heat, before, { ...before, climateMode: 'heat', reportedAt: 2_000 }, 2_000), true);
  assert.equal(matchesRemoteState(heat, frame), false);
  assert.equal(confirmedStatePatch(heat)?.climateMode, 'heat');
});
test('manual modes, rapid presets and windshield defrost use separate official UI permissions', () => {
  const modes = (patch: Partial<Vehicle>) => availableClimatePresets({ ...owner, ...patch }).map(p => p[2].mode);
  assert.deepEqual(modes({ carType: 'C10', abilities: ['6'] }), ['cool','heat','vent']);
  assert.deepEqual(modes({ abilities: ['60'] }), ['def']);
  assert.deepEqual(modes({ abilities: ['6','60'] }), ['cool','heat','vent','def']);
  assert.deepEqual(modes({ abilitySource: 'legacy', abilities: ['12','28'] }), ['cool','heat','vent','def']);
  assert.deepEqual(modes({ carType: 'T03', abilities: ['6','60'] }), []);
  assert.deepEqual(modes({ abilities: undefined }), []);
});

test('2D filters recognize model years without treating project dates as model years', () => {
  assert.equal(marketFamily('B05', '其他'), 'Lafa5');
  assert.equal(marketFamily('C16', '零跑 C10'), 'C16');
  assert.equal(marketFamily('2024C16', '零跑'), 'C16');
  assert.equal(marketFamily(undefined, '零跑 C11'), 'C11');
  assert.equal(modelYear('2024款'), 2024);
  assert.equal(modelYear(24), 2024);
  assert.equal(modelYear('C16-250611'), undefined);
  assert.equal(modelYear('', '2024改款'), 2024);
});

test('automatic and manual pictures keep independent sources when a URL fails', () => {
  const urls = pictureUrls({ shareBindUrl: ' ', url: 'http://img.test/first.png', picUrl: 'https://img.test/second.png' },
    { carPic: 'https://img.test/first.png', imageUrl: 'file:///private/file' });
  assert.deepEqual(urls, ['https://img.test/first.png', 'https://img.test/second.png']);
  assert.deepEqual(vehiclePicture('auto', urls, 'mall', undefined, [urls[0]!]), ['vin', urls[1]]);
  assert.equal(vehiclePicture('auto', urls, 'mall', undefined, urls), undefined);
  assert.deepEqual(vehiclePicture('market', urls, 'mall', 'local', []), ['market','mall']);
  assert.equal(vehiclePicture('market', urls, 'mall', 'local', ['mall']), undefined);
  assert.equal(vehiclePicture('market', urls, undefined, 'local', []), undefined);
});
