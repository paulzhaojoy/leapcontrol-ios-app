import { permitsCommand } from '../cabin.ts';
import type { CarState, Vehicle } from '../types';

export const chargeControlId = { stopCharge: 193, unlockChargeConnector: 192 } as const;
export type ChargeControl = keyof typeof chargeControlId;

export function permitsChargeControl(vehicle: Vehicle, action: ChargeControl) {
  return permitsCommand(vehicle, chargeControlId[action]) &&
    (action !== 'stopCharge' || vehicle.abilitySource !== 'abilities' || vehicle.abilities?.includes('88') === true);
}

export function chargeControlReady(action: ChargeControl, state: Pick<CarState, 'charging' | 'chargeType' | 'chargeConnectorLocked' | 'chargeStatusCode'>) {
  if (action === 'stopCharge') return state.charging === 'charging' && state.chargeStatusCode === 1;
  return (state.charging === 'plugged' || state.charging === 'done') && state.chargeType !== 'dc' &&
    state.chargeStatusCode !== 3 && (state.chargeConnectorLocked ?? (state.chargeType === 'ac'));
}
