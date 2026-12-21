import type { Vehicle } from '../types';

export const windowCommandId = 230;
export type WindowTarget = 'closed' | 'vent' | 'half' | 'full';

const modelCode = (vehicle?: Vehicle) => (vehicle?.carType || vehicle?.model || '').trim().toUpperCase();

export function hasWindowCapability(vehicle: Vehicle) {
  const model = modelCode(vehicle);
  if (model === 'S01') return true;
  const ability = model === 'T03' ? '36' : '12';
  if (vehicle.abilitySource === 'abilities') return vehicle.abilities?.includes(ability) === true;
  return vehicle.abilities?.includes(String(windowCommandId)) === true || vehicle.commandRights?.includes(String(windowCommandId)) === true;
}

export function supportsWindowModes(vehicle?: Vehicle) {
  const model = modelCode(vehicle);
  return model !== 'T03' && model !== 'S01' && vehicle?.abilities?.includes('89') === true;
}

export function windowCommandValue(position: WindowTarget, vehicle?: Vehicle) {
  const model = modelCode(vehicle);
  if (model === 'T03') return position === 'closed' ? '0' : '20';
  if (model === 'S01') return position === 'closed' ? '10' : '8';
  return { closed: '0', vent: '2', half: '5', full: '10' }[position];
}
