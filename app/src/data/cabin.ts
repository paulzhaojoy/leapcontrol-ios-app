import type { CarState, Vehicle } from './types';
import { hasWindowCapability, windowCommandId } from './cloud/windowControl.ts';

export const seats = [
  { position: 'driver', side: 'left', remote: 'driver', preset: 'left_front', label: '主驾', row: 1, heat: ['21','2100'], vent: ['42','2101'] },
  { position: 'copilot', side: 'right', remote: 'copilot', preset: 'right_front', label: '副驾', row: 1, heat: ['21','2118'], vent: ['43','2119'] },
  { position: 'rearLeft', side: 'left', remote: 'left_rear', preset: 'left_rear', label: '二排左侧', row: 2, heat: ['22','1879'], vent: ['67','3727'] },
  { position: 'rearRight', side: 'right', remote: 'right_rear', preset: 'right_rear', label: '二排右侧', row: 2, heat: ['22','1880'], vent: ['67','3728'] },
  { position: 'thirdLeft', side: 'left', remote: 'left_third', preset: 'left_third', label: '三排左侧', row: 3, heat: ['85','12276'], vent: null },
  { position: 'thirdRight', side: 'right', remote: 'right_third', preset: 'right_third', label: '三排右侧', row: 3, heat: ['93','12277'], vent: null },
] as const;
export type SeatPosition = typeof seats[number]['position'];
export const seatInfo = (position: SeatPosition) => seats.find(s => s.position === position)!;
export type SeatFeature = 'heat' | 'vent';
export type SeatLevels = Partial<Record<SeatPosition, Partial<Record<SeatFeature, number>>>>;
const fridgeSignals = { front: ['10709','10708','10707'], rear: ['11184','11183','11182'] } as const;
export type FridgePosition = keyof typeof fridgeSignals;
export type Fridge = { power: number | null; mode: number | null; target: number | null };
export type CabinReadings = Pick<CarState, 'seatHeat' | 'seatVent' | 'seatLevels' | 'fridges' | 'foldedSeats' | 'steeringHeat' | 'mirrorHeat'>;
export type CabinRange = { min: number; max: number };
export type CabinLimits = { temperature?: CabinRange; fan?: CabinRange };

// Official CarPerManager maps hardware ability 6 to UI permission 12.
// LpCarTempActivity hides the manual fan control when that permission is present.
export function climateFanControl(vehicle?: Vehicle): 'manual' | 'auto' | undefined {
  const type = (vehicle?.carType || vehicle?.model || '').toUpperCase();
  if (type === 'S01') return 'auto';
  const bits = vehicle?.abilities;
  const legacy = vehicle?.abilitySource === 'legacy' || !vehicle?.abilitySource && bits?.some(id => Number(id) >= 100);
  if (legacy && bits?.includes('12')) return 'auto';
  // T03 has a separate hardware-to-permission table which does not map ability 6.
  if (type === 'T03') return 'manual';
  if (!bits?.length) return undefined;
  return !legacy && bits.includes('6') ? 'auto' : 'manual';
}

function numeric(input: unknown, min: number, max: number) {
  if (typeof input !== 'number' && (typeof input !== 'string' || !input.trim())) return null;
  const n = Number(input);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}
const object = (v: unknown): Record<string, unknown> => v && typeof v === 'object' ? v as Record<string, unknown> : {};
export function cabinLimits(config: unknown): CabinLimits {
  const hvac = object(object(config).HVAC ?? object(config).hvac);
  function range(input: unknown, min: number, max: number) {
    const field = object(input);
    let lo = numeric(field.min, min, max), hi = numeric(field.max, min, max);
    if (field.unit === 'gear' && input === hvac.temperature) {
      const map = object(field.gearMapCelsius);
      const first = map[String(field.min)], last = map[String(field.max)];
      lo = Array.isArray(first) ? numeric(first[0], min, max) : null;
      hi = Array.isArray(last) ? numeric(last.at(-1), min, max) : null;
    }
    return lo != null && hi != null && lo <= hi ? { min: lo, max: hi } : undefined;
  }
  return { temperature: range(hvac.temperature, 16, 32), fan: range(hvac.fan, 1, 9) };
}
export function validClimate(vehicle: Vehicle | undefined, temp: number, fan: number) {
  const t = vehicle?.hvac?.temperature ?? { min: 16, max: 32 };
  const f = vehicle?.hvac?.fan ?? { min: 1, max: 7 };
  return Number.isInteger(temp * 2) && temp >= t.min && temp <= t.max && Number.isInteger(fan) && fan >= f.min && fan <= f.max;
}
export function climateFanLevel(vehicle: Vehicle | undefined, reading?: number | null) {
  const { min, max } = vehicle?.hvac?.fan ?? { min: 1, max: 7 };
  const value = reading != null && Number.isInteger(reading) && reading > 0 && reading <= 9 ? reading : 3;
  return Math.min(max, Math.max(min, value));
}
export function readCabin(raw: Record<string, unknown>, envelope: Record<string, unknown> = {}) {
  // The official app blocks only the affected side when this flag is explicitly true.
  const foldedSeats: Partial<Record<'rearLeft' | 'rearRight', boolean>> = {};
  for (const [position, name] of [['rearLeft', 'isLeftRearSeatFold'], ['rearRight', 'isRightRearSeatFold']] as const) {
    const value = raw[name] ?? envelope[name];
    if (value === true || value === 'true' || value === 1 || value === '1') foldedSeats[position] = true;
    if (value === false || value === 'false' || value === 0 || value === '0') foldedSeats[position] = false;
  }
  const seatLevels: SeatLevels = {};
  for (const s of seats) for (const feature of ['heat','vent'] as const) {
    const pair = s[feature];
    const level = pair && numeric(raw[pair[1]], 0, 3);
    if (level != null) (seatLevels[s.position] ??= {})[feature] = level;
  }
  const fridges: Partial<Record<FridgePosition, Fridge>> = {};
  for (const position of ['front','rear'] as const) {
    const [power, mode, target] = fridgeSignals[position];
    const values = { power: numeric(raw[power], 0, 1), mode: numeric(raw[mode], 0, 1), target: numeric(raw[target], -6, 50) };
    if (Object.values(values).some(v => v != null)) fridges[position] = values;
  }
  return { seatLevels, fridges, foldedSeats };
}

export function seatReading(state: CabinReadings | undefined, position: SeatPosition, feature: SeatFeature) {
  const value = position === 'driver' ? state?.[feature === 'heat' ? 'seatHeat' : 'seatVent'] : null;
  return numeric(value ?? state?.seatLevels?.[position]?.[feature], 0, 3);
}
export function seatFolded(state: CabinReadings | undefined, position: SeatPosition) {
  return (position === 'rearLeft' || position === 'rearRight') && state?.foldedSeats?.[position] === true;
}
export function cabinEvidence(state?: CabinReadings) {
  const evidence: string[] = [];
  for (const s of seats) for (const feature of ['heat','vent'] as const) {
    const level = seatReading(state, s.position, feature);
    if (level != null && (level > 0 || s.row === 1)) evidence.push(s.position + '.' + feature);
  }
  if (state?.steeringHeat != null) evidence.push('steeringHeat');
  if (state?.mirrorHeat != null) evidence.push('mirrorHeat');
  for (const position of ['front','rear'] as const) {
    const values = Object.values(state?.fridges?.[position] ?? {}).filter(v => v != null);
    if (values.length >= 2 && values.some(v => v !== 0)) evidence.push('fridge.' + position);
  }
  return evidence;
}

const shortcutRights: Readonly<Partial<Record<string, number>>> = { lock: 110, find: 120, trunk: 130, window: windowCommandId, shade: 240, climate: 170 };
export const shortcutRight = (kind?: string) => kind ? shortcutRights[kind] : undefined;

export function permitsCommand(vehicle: Vehicle, id: number) {
  const rights = vehicle.commandRights;
  return rights?.includes(String(id)) === true || (!vehicle.shared && (rights === undefined || !vehicle.abilitySource && !rights.length));
}
export function cabinCapabilities(vehicle?: Vehicle) {
  const bits = vehicle?.abilities ?? [];
  const legacy = vehicle?.abilitySource !== 'abilities' && bits.some(code => Number(code) >= 100);
  const hardwareList = vehicle?.abilitySource === 'abilities' || !legacy && bits.length > 0;
  const seen = (key: string) => vehicle?.cabinEvidence?.includes(key) === true;
  const command = (id: number) => !!vehicle && vehicle.source !== 'ha' && permitsCommand(vehicle, id) &&
    (!vehicle.shared || id === 110 || vehicle.grants?.control === true);
  const type = (vehicle?.carType || vehicle?.model || '').toUpperCase();
  const layout = vehicle?.seatLayout;
  const rows = type === 'S01' || layout === 2 ? 1 : type === 'T03' || layout === 0 || layout === 5 ? 2 :
    layout === 1 || layout === 3 || layout === 4 || ['C16','D19'].includes(type) ? 3 : undefined;
  function seat(position: SeatPosition, feature: SeatFeature) {
    const s = seatInfo(position);
    if (!s) return { present: false, writable: false };
    const pair = s[feature];
    const id = feature === 'heat' ? 301 : 370;
    const present = !!vehicle && !!pair && (!rows || s.row <= rows) && (hardwareList ? bits.includes(pair[0]) :
      seen(position + '.' + feature) || (legacy && position === 'driver' && bits.includes('301')));
    // Rear heat's UI flag 19 is derived from ability 22. The shared command grant is still 301.
    const canTarget = s.row === 1 || vehicle?.abilitySource === 'abilities' && !!pair && bits.includes(pair[0]);
    return { present, writable: present && canTarget && command(id) };
  }
  function heater(feature: 'steeringHeat' | 'mirrorHeat') {
    const steering = feature === 'steeringHeat';
    const id = steering ? 320 : 440;
    const present = !!vehicle && (steering && hardwareList ? bits.includes('32') :
      seen(feature) || legacy && bits.includes(String(id)) || !steering && !vehicle.shared && vehicle.commandRights?.includes('440') === true);
    return { present, writable: present && command(id) };
  }
  function action(id: number) {
    if (id === 301 || id === 370) return seat('driver', id === 301 ? 'heat' : 'vent').writable;
    if (id === 320 || id === 440) return heater(id === 320 ? 'steeringHeat' : 'mirrorHeat').writable;
    if (!command(id)) return false;
    if (id === windowCommandId) return !!vehicle && hasWindowCapability(vehicle);
    if (id === 180) return (!vehicle?.shared || vehicle.grants?.location === true) &&
      (bits.includes('30') || (legacy && bits.includes('180')) || !hardwareList && !legacy);
    if (legacy && !vehicle?.commandRights && (id === 170 || id === 171)) return bits.includes(String(id));
    return true;
  }
  return { rows, seat, heater, action, fanControl: climateFanControl(vehicle), fridge: (position: FridgePosition) => seen('fridge.' + position) };
}
