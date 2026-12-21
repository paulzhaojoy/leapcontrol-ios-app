import { seatInfo, seatReading, seats, type SeatFeature, type SeatPosition } from '../cabin.ts';
import md5 from 'blueimp-md5';
import type { CarState, Vehicle } from '../types';
import type { PreparationContent, PreparationEdit } from './preparation';
import type { PreheatEdit } from './preheat';
import { chargeControlId } from './chargeControl.ts';
import { doorLockCommandId } from './controlReceipts.ts';
import { sentryCommandId } from './sentryControl.ts';
import { windowCommandId, windowCommandValue, type WindowTarget } from './windowControl.ts';

export type ClimateMode = 'auto' | 'cool' | 'heat' | 'vent' | 'def';
export type CabinHeater = 'steeringHeat' | 'mirrorHeat';
export type ChargePlanPatch = { limit?: number; enabled?: boolean; start?: string; end?: string; days?: number[] };
export type Destination = { name: string; address: string; lat: number; lon: number; poiId?: string };
export type RemoteCommand =
  | { kind: 'lock'; locked: boolean }
  | { kind: 'trunk' | 'shade'; open: boolean }
  | { kind: 'window'; position: WindowTarget }
  | { kind: 'find' }
  | { kind: 'climate'; on: boolean; mode: ClimateMode; temp: number; fan: number; preset?: boolean; checkMode?: boolean; temperatureOnly?: true }
  | { kind: 'seat'; position?: SeatPosition; feature: 'seat' | 'vent'; level: number }
  | { kind: 'cabinHeat'; feature: CabinHeater; on: boolean }
  | { kind: 'charge'; plan: ChargePlanPatch }
  | { kind: 'charge'; health: boolean }
  | { kind: 'stopCharge' }
  | { kind: 'unlockChargeConnector' }
  | { kind: 'sentry'; on: boolean; onlyWhenParkedOff?: true }
  | { kind: 'prepare'; content: PreparationContent }
  | { kind: 'prepareSchedule'; edit: PreparationEdit }
  | { kind: 'preheat'; edit: PreheatEdit }
  | { kind: 'navigation'; destination: Destination };

// Command 170 includes mode and fan speed even when the user only changes the setpoint.
export function canAdjustTemperature(command: Extract<RemoteCommand, { kind: 'climate' }>,
  state: Pick<CarState, 'climateOn' | 'climateMode' | 'climateFan' | 'freshness'>, fanControl: 'auto' | 'manual' | undefined) {
  if (!command.temperatureOnly || !command.on || command.preset || command.checkMode ||
      state.freshness !== 'fresh' || state.climateOn !== true) return false;
  return fanControl === 'auto' ? command.mode === 'auto' :
    fanControl === 'manual' && command.mode === state.climateMode && command.fan === state.climateFan;
}

export function needsParkingSentry(state: CarState, now = Date.now()) {
  const age = now - (state.reportedAt ?? 0);
  return state.sentry === false && state.gear === 0 && state.isDriving === false && state.freshness === 'fresh'
    && age >= -5_000 && age <= 30 * 60_000;
}

export class RemoteCommandError extends Error {}
export class OperationPinRejected extends RemoteCommandError {}

export const climateModes = { auto: 'nohotcold', cool: 'cold', heat: 'hot', vent: 'nohotcold', def: 'nohotcold' };
export const weekdays = [0, 1, 2, 3, 4, 5, 6];

export function chargeRepeatDays(circulation: number | null, cycles: unknown): number[] | null {
  if (circulation === 0) return [];
  if (circulation !== 1 || typeof cycles !== 'string') return null;
  const parts = cycles.split(',').map(value => value.trim());
  if (parts.length === 7 && parts.every(value => value === '0' || value === '1')) return weekdays.filter(day => parts[day] === '1');
  // Older plans can use weekday numbers 1–7, with Sunday at 7.
  if (parts.every(value => /^[1-7]$/.test(value)) && new Set(parts).size === parts.length) return weekdays.filter(day => parts.includes(String(day || 7)));
  return null;
}

export async function encryptOperationPin(pin: string, carToken: string) {
  if (!/^\d{4,6}$/.test(pin) || carToken.length < 64) throw new RemoteCommandError('操作密码或车辆会话不可用。');
  const utf8 = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', utf8.encode(md5(carToken.slice(0, 32)).slice(8, 24)), 'AES-CBC', false, ['encrypt']);
  const iv = utf8.encode(md5(carToken.slice(32, 64)).slice(8, 24));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, key, utf8.encode(pin));
  return btoa(String.fromCharCode(...new Uint8Array(encrypted)));
}

export function chargePlanState(patch: ChargePlanPatch, current: Record<string, unknown>) {
  const configured = (value: unknown) => value !== null && value !== undefined && value !== '';
  const days = patch.days;
  if (days && (days.some(day => !weekdays.includes(day)) || new Set(days).size !== days.length)) {
    throw new RemoteCommandError('请选择有效的重复日期。');
  }
  const state = {
    chargeEnable: patch.enabled === undefined ? Number(current.isEnable) : Number(patch.enabled),
    chargesoc: patch.limit ?? Number(current.percent),
    circulation: days ? Number(days.length > 0) : Number(current.circulation),
    cycles: days ? weekdays.map(day => days.includes(day) ? '1' : '0').join(',') : String(current.cycles ?? ''),
    endtime: patch.end ?? String(current.endTime ?? '').slice(0, 5),
    recharge: Number(current.recharge),
    starttime: patch.start ?? String(current.beginTime ?? '').slice(0, 5),
  };
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (['isEnable', 'percent', 'circulation', 'recharge'].some(key => !configured(current[key]))
    || ![state.chargeEnable, state.circulation, state.recharge].every(value => value === 0 || value === 1)
    || !Number.isInteger(state.chargesoc) || state.chargesoc < 50 || state.chargesoc > 100
    || !state.cycles || !time.test(state.starttime) || !time.test(state.endtime)) {
    throw new RemoteCommandError('充电计划数据不完整，请刷新后重试。');
  }
  return state;
}

export function encodeRemote(command: Exclude<RemoteCommand, { kind: 'preheat' | 'prepareSchedule' }>, plan: Record<string, unknown> = {}, vehicle?: Vehicle) {
  switch (command.kind) {
    case 'lock': return { id: doorLockCommandId, state: { value: command.locked ? 'lock' : 'unlock' } };
    case 'sentry': return { id: sentryCommandId, state: { value: command.on ? 'on' : 'off' } };
    case 'prepare': return { id: 360, state: command.content };
    case 'find': return { id: 120, state: { value: 'true' } };
    case 'trunk': return { id: 130, state: { value: String(command.open) } };
    case 'window': return { id: windowCommandId, state: { value: windowCommandValue(command.position, vehicle) } };
    case 'shade': return { id: 240, state: { value: command.open ? '10' : '0' } };
    case 'climate': {
      const { on, mode, fan, temp, preset } = command;
      return { id: 170, state: {
        operate: !on ? 'off' : mode === 'def' || mode === 'auto' ? 'auto' : 'manual',
        mode: on ? climateModes[mode] : 'nohotcold',
        circle: on && (mode === 'def' || preset && (mode === 'cool' || mode === 'heat')) ? 'in' : 'out',
        position: 'all', temperature: String(temp), windlevel: fan,
        wshld: on && mode === 'def' ? '2' : !on || preset ? '1' : '0',
      } };
    }
    case 'seat': {
      const seat = seatInfo(command.position ?? 'driver');
      if (!seat || !seat[command.feature === 'seat' ? 'heat' : 'vent'] || !Number.isInteger(command.level) || command.level < 0 || command.level > 3)
        throw new RemoteCommandError('座位或档位无效。');
      return { id: command.feature === 'seat' ? 301 : 370, state: { position: seat.remote, level: String(command.level) } };
    }
    case 'cabinHeat': {
      const setting = command.on ? '2' : '1';
      return command.feature === 'steeringHeat' ? { id: 320, state: { level: setting } } : { id: 440, state: { value: setting } };
    }
    case 'charge': return 'health' in command
      ? { id: null, state: command.health ? '1' : '0' }
      : { id: 190, state: chargePlanState(command.plan, plan) };
    case 'stopCharge': return { id: chargeControlId.stopCharge, state: { value: 'finish' } };
    case 'unlockChargeConnector': return { id: chargeControlId.unlockChargeConnector, state: { operation: 'unlock' } };
    case 'navigation': {
      const { name, address, lat, lon, poiId } = command.destination;
      return { id: 180, state: { addresskey: poiId ?? '', address, addressname: name, latitude: String(lat), longitude: String(lon), linenum: '0' } };
    }
  }
}

export function reportedWindowPosition(percent: CarState['windowPercent']): WindowTarget | null {
  if (!percent || percent.length !== 4 || percent.some(value => value === null)) return null;
  if (percent.every(value => value === 0)) return 'closed';
  if (percent.every(value => value !== null && value >= 95)) return 'full';
  if (percent.every(value => value !== null && value >= 45 && value <= 55)) return 'half';
  if (percent.every(value => value !== null && value >= 15 && value <= 25)) return 'vent';
  return null;
}

export function matchesRemoteState(command: RemoteCommand, state: CarState): boolean {
  switch (command.kind) {
    case 'sentry': return state.sentry === command.on;
    case 'lock': return state.locked === command.locked;
    case 'trunk': return state.trunkOpen === command.open;
    case 'shade': return state.sunshadePercent === (command.open ? 100 : 0);
    case 'window': return command.position === 'closed'
      ? state.windowOpen === false
      : state.windowOpen === true && reportedWindowPosition(state.windowPercent) === command.position;
    case 'climate': return state.climateOn === command.on && (!command.on || state.climateTempC === command.temp &&
      (command.mode === 'auto' || state.climateFan === command.fan) && (!command.checkMode || state.climateMode === command.mode));
    case 'prepare': {
      const targets = preparationSeatTargets(command.content.seat_setting);
      return !!targets?.some(t => seatInfo(t.position).row > 1) && targets.every(t => seatReading(state, t.position, t.feature) === t.level);
    }
    case 'seat': return seatReading(state, command.position ?? 'driver', command.feature === 'seat' ? 'heat' : 'vent') === command.level;
    case 'cabinHeat': return state[command.feature] === command.on;
    case 'charge': return 'health' in command && state.healthCharging === command.health;
    case 'stopCharge': return state.charging !== 'charging' && (state.chargeStatusCode === 0 || state.chargeStatusCode === 2 ||
      state.chargeStatusCode === 4 || state.chargeStatusCode === 6);
    case 'unlockChargeConnector': return state.chargeConnectorLocked === false;
    default: return false;
  }
}

export type ConfirmedControl = { command: RemoteCommand; sentAt: number; confirmedAt: number };
export const controlEchoWindow = 25_000;

export function awaitingControlEcho(state: CarState | undefined, confirmation: ConfirmedControl, now: number) {
  if (confirmation.command.kind === 'lock') {
    const at = state?.reportedAt ?? state?.recordingFallbackAt ?? 0;
    if (!state || state.locked === null || at < confirmation.sentAt) return true;
    return !matchesRemoteState(confirmation.command, state) && at <= confirmation.confirmedAt;
  }
  const reportedAt = state?.reportedAt ?? state?.updatedAt ?? 0;
  return now < confirmation.confirmedAt + controlEchoWindow && reportedAt < confirmation.confirmedAt + 5_000 &&
    (!state || reportedAt < confirmation.sentAt || !matchesRemoteState(confirmation.command, state));
}

export type PreparationSeat = { position: SeatPosition; feature: SeatFeature; level: number };

// The CN editor derives isHeat from the front seats first, then prefers heat in row two.
export function preparationHeatSummary(targets: PreparationSeat[]) {
  for (const pos of ['driver', 'copilot'] as const) {
    const front = targets.find(t => t.position === pos);
    if (front) return front.feature === 'heat';
  }
  const secondRow = targets.filter(t => seatInfo(t.position).row === 2);
  return (secondRow.length ? secondRow : targets).some(t => t.feature === 'heat');
}

export function preparationSeatTargets(setting: unknown) {
  if (!setting || typeof setting !== 'object' || Array.isArray(setting)) return null;
  const fields = setting as Record<string, unknown>;
  const targets: PreparationSeat[] = [];
  if (fields.enable === false) return targets;
  for (const seat of seats) {
    const value = fields[seat.preset];
    if (value == null || String(value) === '0') continue;
    const code = String(value);
    if (!/^1?[1-3]$/.test(code)) return null;
    const feature = code.length === 2 ? 'vent' : 'heat';
    if (!seat[feature]) return null;
    targets.push({ position: seat.position, feature, level: Number(code) % 10 });
  }
  if (targets.length && fields.isHeat != null && fields.isHeat !== preparationHeatSummary(targets)) return null;
  return targets;
}

export function matchesReportedCommand(command: RemoteCommand, before: CarState, frame: CarState, sentAt: number) {
  if (command.kind === 'charge' && 'health' in command) {
    if (frame.vehicleId !== before.vehicleId || !matchesRemoteState(command, frame)) return false;
    const previous = before.reportedAt ?? 0;
    const reported = frame.reportedAt ?? 0;
    if (reported && reported < previous) return false;
    if (reported > previous && reported >= sentAt) return true;
    // Some vehicles update signal 48 and the collection time without advancing sts.
    // A collection timestamp alone cannot prove that a setting changed.
    return before.healthCharging === !command.health &&
      (reported > previous && reported >= sentAt - 5_000 ||
        frame.updatedAt > before.updatedAt && frame.updatedAt >= sentAt);
  }
  if (command.kind === 'lock') {
    const at = frame.reportedAt ?? frame.recordingFallbackAt ?? 0;
    return at >= sentAt && at > (before.reportedAt ?? before.recordingFallbackAt ?? 0) && matchesRemoteState(command, frame);
  }
  if (command.kind === 'stopCharge' || command.kind === 'unlockChargeConnector') {
    const reported = frame.reportedAt ?? frame.recordingFallbackAt ?? 0;
    const beforeAt = before.reportedAt ?? before.recordingFallbackAt ?? 0;
    return reported > beforeAt && reported >= sentAt - 5_000 && matchesRemoteState(command, frame) && !matchesRemoteState(command, before);
  }
  const reported = frame.reportedAt ?? 0;
  if (reported <= (before.reportedAt ?? 0) || !matchesRemoteState(command, frame)) return false;
  if (requiresSeatReadback(command)) return reported >= sentAt;
  return reported >= sentAt - 5_000 && !matchesRemoteState(command, before);
}

export function requiresSeatReadback(command: RemoteCommand) {
  if (command.kind === 'prepare') return preparationSeatTargets(command.content.seat_setting)?.some(t => seatInfo(t.position).row > 1) === true;
  return command.kind === 'seat' && seatInfo(command.position ?? 'driver').row > 1;
}

export function seatCommandFeedback(command: RemoteCommand, ack: 'pending' | 'confirmed' | 'failed', matched: boolean) {
  if (ack === 'failed') return 'failed';
  return matched && (command.kind === 'seat' || ack === 'confirmed') ? 'observed' : 'pending';
}

export function confirmedStatePatch(command: RemoteCommand): Partial<CarState> | null {
  switch (command.kind) {
    case 'sentry': return { sentry: command.on };
    case 'lock': return { locked: command.locked };
    case 'trunk': return { trunkOpen: command.open };
    case 'shade': return { sunshadeOpen: command.open, sunshadePercent: command.open ? 100 : 0 };
    case 'window': return { windowOpen: command.position !== 'closed', windowPercent: undefined };
    case 'climate': return command.on ? { climateOn: true, climateTempC: command.temp,
      ...(command.checkMode && command.mode !== 'auto' && command.mode !== 'def' && { climateMode: command.mode }),
      ...(command.mode !== 'auto' && { climateFan: command.fan }) } : { climateOn: false };
    case 'seat': return requiresSeatReadback(command) ? null : command.position === 'copilot' ? { seatLevels: { copilot: { [command.feature === 'seat' ? 'heat' : 'vent']: command.level } } } : command.feature === 'seat' ? { seatHeat: command.level } : { seatVent: command.level };
    case 'cabinHeat': return { [command.feature]: command.on };
    case 'charge': return 'health' in command ? { healthCharging: command.health } : null;
    default: return null;
  }
}

export function applyConfirmedControls(state: CarState | undefined, confirmations: ConfirmedControl[], now: number) {
  if (!state) return state;
  return confirmations.reduce((current, confirmation) => {
    if (!awaitingControlEcho(state, confirmation, now)) return current;
    const patch = confirmedStatePatch(confirmation.command);
    if (patch?.seatLevels?.copilot) return { ...current, seatLevels: { ...current.seatLevels,
      copilot: { ...current.seatLevels?.copilot, ...patch.seatLevels.copilot } } };
    return { ...current, ...patch };
  }, state);
}
