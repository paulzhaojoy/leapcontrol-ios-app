import assert from 'node:assert/strict';
import test from 'node:test';
import { allowsPreparationContent, applyPreparationEdit, confirmsPreparation, editablePreparation, preparationContent, presetSeats, readPreparationPlans } from '../src/data/cloud/preparation.ts';
import type { PreparationPlan, PreparationPreset } from '../src/data/cloud/preparation.ts';
import type { Vehicle } from '../src/data/types.ts';
import { climatePresets } from '../src/data/cloud/climatePresets.ts';
import type { CarState } from '../src/data/types.ts';
import { encodeRemote, matchesRemoteState, needsParkingSentry } from '../src/data/cloud/remote.ts';
import { sentryAccessIssue } from '../src/data/cloud/sentryControl.ts';

const vehicle: Vehicle = { id: 'a', vin: 'test', model: 'C10', nickname: '', year: 0, source: 'fixture', abilities: ['12','170','301','320','440','180'] };
const preset: PreparationPreset = { id: 'work', name: '通勤', destination: { name: '公司', address: '科技路', lat: 30, lon: 120 },
  climate: true, temperature: 24, fan: 2, seat: 'vent', steering: true, mirrors: true };
const content = preparationContent(preset, vehicle);
const plan: PreparationPlan = { set_id: 'existing', enable: true, start_time: '2020-02-03 08:30:00', days: null,
  datacontent: { childSeatAfterCtr: { enable: true }, futureModule: [1] }, futureField: 42 };

test('sentry needs a binding owner and a vehicle with permission 400', () => {
  const owner: Vehicle = { ...vehicle, source: 'live', boundOwner: true, abilitySource: 'abilities', abilities: ['50'] };
  assert.equal(sentryAccessIssue(owner), undefined);
  assert.match(sentryAccessIssue({ ...owner, abilities: ['400'], commandRights: ['400'] })!, /支持/);
  assert.match(sentryAccessIssue({ ...owner, commandRights: [] })!, /授权/);
  assert.equal(sentryAccessIssue({ ...owner, abilitySource: 'legacy', abilities: ['400'] }), undefined);
  assert.equal(sentryAccessIssue({ ...owner, abilitySource: 'legacy', abilities: undefined, commandRights: ['400'] }), undefined);
  assert.match(sentryAccessIssue({ ...owner, abilitySource: 'legacy', abilities: undefined })!, /支持/);
  assert.match(sentryAccessIssue({ ...owner, carType: 'T03' })!, /支持/);
  assert.match(sentryAccessIssue({ ...owner, carType: 'S01' })!, /支持/);
  assert.match(sentryAccessIssue({ ...owner, boundOwner: undefined, commandRights: ['400'] })!, /绑定车主/);
  const shared = { ...owner, boundOwner: false, shared: true, grants: { control: true, location: true, mileage: true } };
  assert.match(sentryAccessIssue({ ...shared, commandRights: ['400'] })!, /绑定车主/);
});

test('preparation sends one command containing only the chosen modules', () => {
  assert.deepEqual(encodeRemote({ kind: 'prepare', content }).id, 360);
  assert.deepEqual(content.air_condition, { enable: true, temperature: '24', windlevel: '2', mode: 'nohotcold', operate: 'auto', circle: 'out' });
  assert.deepEqual(Object.keys(content), ['syn_path', 'air_condition', 'seat_setting', 'steeringWheelHeatCtrl', 'rearMirrorHeating']);
  assert.deepEqual(content.syn_path, {enable:true, addresskey:'', addressname:'公司', address:'科技路', latitude:'30', longitude:'120', linenum:'0'});
  for (const ability of ['30', '180']) assert.ok(allowsPreparationContent({...vehicle, abilities:[ability]}, {syn_path: content.syn_path}, true, true));
  assert.ok(!allowsPreparationContent({...vehicle, abilities:['170']}, {syn_path: content.syn_path}, true, true));
  assert.ok(allowsPreparationContent(vehicle, content, false, true));
  assert.ok(!allowsPreparationContent(vehicle, content, true, true));
  assert.ok(!allowsPreparationContent(vehicle, content, false, false));
  assert.deepEqual(Object.keys(preparationContent({ ...preset, climate: false, mirrors: false, steering: false, destination: null }, vehicle)), ['seat_setting']);
  assert.deepEqual(encodeRemote({ kind: 'sentry', on: false }), { id: 400, state: { value: 'off' } });
  assert.equal(matchesRemoteState({ kind: 'sentry', on: false }, { sentry: null } as never), false);
});

test('shared presets check granted commands separately from model features', () => {
  const shared = { ...vehicle, source: 'live' as const, shared: true, abilitySource: 'abilities' as const, abilities: ['12', '30', '42', '32'],
    grants: { control: true, location: true, mileage: false }, cabinEvidence: ['mirrorHeat'],
    commandRights: ['170', '171', '180', '301', '320', '360', '361', '370', '440'] };
  const can = (rights: string[], part: typeof content, scheduled = false, location = true) =>
    allowsPreparationContent({ ...shared, commandRights: rights }, part, scheduled, location);
  const climate = { air_condition: content.air_condition };
  const nav = { syn_path: content.syn_path };
  assert.ok(!allowsPreparationContent({ ...shared, abilities: ['12','30'] }, content, false, true));
  assert.ok(!allowsPreparationContent({ ...shared, grants: { ...shared.grants, control: false } }, climate, false, true));
  assert.ok(can(shared.commandRights, content));
  assert.ok(can(shared.commandRights, content, true));
  assert.ok(can(['170', '360'], climate));
  assert.ok(!can(['170', '360'], climate, true));
  assert.ok(!can(['171', '360'], climate));
  assert.ok(!can(['360', '361'], climate));
  assert.ok(!can([], climate));
  assert.ok(!can(['180'], nav, false, false));
  assert.ok(!can(['360'], nav));
  assert.ok(!can(['170', '360'], { ...climate, rearMirrorHeating: content.rearMirrorHeating }));
  assert.ok(!can(['301'], { seat_setting: { isHeat: false } }));
  assert.ok(!can(['370'], { seat_setting: { isHeat: true } }));
});

test('schedule writes preserve other plans and opaque fields and reject stale edits', () => {
  const plans = readPreparationPlans(JSON.stringify({ controls: [plan] }));
  const saved = applyPreparationEdit(plans, { action: 'save', preset: { name: '出发', content }, days: [1], time: '07:00' }, 'vin');
  assert.deepEqual(saved.controls[0], plan);
  assert.ok(confirmsPreparation(saved.controls, saved));
  const toggle = applyPreparationEdit(saved.controls, { action: 'toggle', previous: plan }, 'vin');
  assert.deepEqual(toggle.target?.datacontent, plan.datacontent);
  assert.equal(toggle.target?.futureField, 42);
  assert.equal(toggle.target?.enable, true);
  assert.equal(toggle.controls[1], saved.controls[1]);
  assert.throws(() => applyPreparationEdit(toggle.controls, { action: 'delete', previous: plan }, 'vin'), /已变更/);
  const remove = applyPreparationEdit(toggle.controls, { action: 'delete', previous: toggle.controls[0] }, 'vin');
  assert.deepEqual(remove.controls, [saved.target]);
  assert.ok(confirmsPreparation(remove.controls, remove));
  assert.ok(!confirmsPreparation(toggle.controls, remove));
  assert.throws(() => readPreparationPlans('{}'), /无法识别/);
  assert.throws(() => readPreparationPlans({ controls: [plan, plan] }), /无法识别/);
  assert.throws(() => applyPreparationEdit(Array.from({ length: 5 }, (_,i) => ({ ...plan, set_id: String(i) })),
    { action: 'save', days: [], time: '06:00', preset: { name: '出发', content } }, 'vin'), /最多/);
});

test('all four preparation climate presets carry their mode, circulation and defrost settings in both plans and immediate commands', () => {
  for (const [, , settings] of climatePresets) {
    const modules = preparationContent({ ...preset, climatePreset: settings.mode }, vehicle);
    const encoded = encodeRemote({ kind: 'climate', on: true, preset: true, ...settings });
    assert.deepEqual(modules.air_condition, { ...encoded.state as object, enable: true, windlevel: String(settings.fan) });
    const saved = applyPreparationEdit([], { action: 'save', time: '08:00', days: [1], preset: { name: preset.name, content: modules } }, 'vin');
    assert.deepEqual(saved.target?.datacontent, encodeRemote({ kind: 'prepare', content: modules }).state);
  }
});

test('scheduled controls retain known manual modes, seats and heaters when reopened and preserve unrecognized plans', () => {
  const manual: Vehicle = { ...vehicle, abilities: ['21','32'], abilitySource: 'abilities' };
  for (const [manualMode, wire] of [['heat','hot'],['cool','cold'],['vent','nohotcold']] as const) {
    const draft: PreparationPreset = { ...preset, seat: 'heat', seatPositions: ['driver','rearLeft'], manualMode };
    const data = preparationContent(draft, manual);
    assert.deepEqual(data.air_condition, { enable: true, operate: 'manual', mode: wire, temperature: '24', windlevel: '2', circle: 'out' });
    const restored = editablePreparation({ ...plan, datacontent: data }, manual)!;
    assert.equal(restored.manualMode, manualMode);
    assert.deepEqual(restored.seatSettings, presetSeats(draft));
    assert.deepEqual(preparationContent(restored, manual), data);
  }
  assert.equal(editablePreparation(plan, vehicle), undefined);
  assert.equal(editablePreparation({ ...plan, datacontent: { ...content, extra: {} } }, vehicle), undefined);
  assert.equal(editablePreparation({ ...plan, datacontent: preparationContent({ ...preset, climatePreset: 'cool' }, vehicle) }, vehicle)?.climatePreset, 'cool');
});

test('preparation air conditioning keeps explicit inside or outside circulation for custom modes and presets', () => {
  const manual: Vehicle = { ...vehicle, abilities: ['21','32'], abilitySource: 'abilities' };
  for (const circle of ['in', 'out'] as const) {
    for (const manualMode of ['heat', 'cool', 'vent'] as const) {
      const draft: PreparationPreset = { ...preset, manualMode, circle };
      const data = preparationContent(draft, manual);
      assert.equal((data.air_condition as Record<string, unknown>).circle, circle);
      const restored = editablePreparation({ ...plan, datacontent: data }, manual)!;
      assert.equal(restored.circle, circle);
      assert.equal(restored.manualMode, manualMode);
      assert.deepEqual(preparationContent(restored, manual), data);
    }
    for (const [, , settings] of climatePresets.filter(([, , s]) => s.mode !== 'def')) {
      const draft: PreparationPreset = { ...preset, climatePreset: settings.mode, circle };
      const data = preparationContent(draft, vehicle);
      assert.equal((data.air_condition as Record<string, unknown>).circle, circle);
      const restored = editablePreparation({ ...plan, datacontent: data }, vehicle)!;
      assert.equal(restored.circle, circle);
      assert.equal(restored.climatePreset, settings.mode);
      assert.deepEqual(preparationContent(restored, vehicle), data);
    }
  }
  assert.equal((preparationContent({ ...preset, climatePreset: 'cool' }, vehicle).air_condition as Record<string, unknown>).circle, 'in');
  assert.equal((preparationContent({ ...preset, climatePreset: 'vent' }, vehicle).air_condition as Record<string, unknown>).circle, 'out');
  assert.throws(() => preparationContent({ ...preset, circle: 'middle' as never }, vehicle), /空气循环/);
});

test('each scheduled seat round-trips its own mode and level, including mixed rows and skipped seats', () => {
  for (const level of [1, 2, 3]) {
    const seatSettings = [
      { position: 'driver', feature: 'vent', level }, { position: 'rearRight', feature: 'heat', level: 1 },
      { position: 'thirdLeft', feature: 'heat', level: 2 },
    ] as const;
    const data = preparationContent({ ...preset, seatSettings: [...seatSettings] }, vehicle);
    assert.deepEqual(data.seat_setting, { enable: true, isHeat: false, left_front: String(10 + level), right_front: '0',
      left_rear: '0', right_rear: '1', left_third: '2', right_third: '0' });
    assert.deepEqual(editablePreparation({ ...plan, datacontent: data }, vehicle)?.seatSettings, seatSettings);
  }
  const rear = preparationContent({ ...preset, seatSettings: [{ position: 'rearLeft', feature: 'vent', level: 1 },
    { position: 'rearRight', feature: 'heat', level: 2 }] }, vehicle);
  assert.equal((rear.seat_setting as Record<string, unknown>).isHeat, true);
  assert.equal(preparationContent({ ...preset, seatSettings: [] }, vehicle).seat_setting, undefined);
  assert.throws(() => preparationContent({ ...preset, seatSettings: [{ position: 'copilot', feature: 'heat', level: 4 }] }, vehicle));
  assert.ok(!allowsPreparationContent({ ...vehicle, shared: true, commandRights: ['301'], grants: { control: true, mileage: false, location: false } },
    { seat_setting: { left_front: '1', right_front: '12', isHeat: true, enable: true } }, true, false));
});

test('foreground sentry requires a fresh, explicitly off report while parked in P', () => {
  const now = Date.now();
  const stopped = { sentry: false, gear: 0, isDriving: false, freshness: 'fresh', reportedAt: now } as CarState;
  assert.equal(needsParkingSentry(stopped, now), true);
  for (const change of [{ sentry: true }, { sentry: null }, { gear: 2 }, { gear: null }, { isDriving: true },
    { reportedAt: null }, { reportedAt: now - 31 * 60_000 }, { freshness: 'stale' as const }]) {
    assert.equal(needsParkingSentry({ ...stopped, ...change }, now), false);
  }
});
