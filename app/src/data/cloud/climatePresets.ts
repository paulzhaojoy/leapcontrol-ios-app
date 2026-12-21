import { climateFanControl, validClimate } from '../cabin.ts';
import type { Vehicle } from '../types';

export const manualClimateModes = [['cool', '制冷', 'snow'], ['heat', '制热', 'sun'], ['vent', '通风', 'wind']] as const;
export type ManualClimateMode = typeof manualClimateModes[number][0];

export const climatePresets = [
  ['极速降温', 'snow', { mode: 'cool', temp: 18, fan: 7 }],
  ['极速升温', 'flame', { mode: 'heat', temp: 32, fan: 7 }],
  ['快速除味', 'whirl', { mode: 'vent', temp: 24, fan: 4 }],
  ['风挡除霜', 'wind', { mode: 'def', temp: 24, fan: 7 }],
] as const;

export function climatePresetIcon(preset: typeof climatePresets[number]) {
  if (preset[2].mode === 'def') return 'windshieldHeat';
  if (preset[2].mode === 'heat') return 'sun';
  return preset[1];
}

export function availableClimatePresets(vehicle?: Vehicle) {
  const controls = climateFanControl(vehicle);
  const bits = vehicle?.abilities ?? [];
  const legacy = vehicle?.abilitySource === 'legacy' || !vehicle?.abilitySource && bits.some(id => Number(id) >= 100);
  const type = (vehicle?.carType || vehicle?.model || '').toUpperCase();
  const defrost = legacy ? bits.includes('28') : type !== 'T03' && type !== 'S01' && bits.includes('60');
  return climatePresets.filter(([, , preset]) => validClimate(vehicle, preset.temp, preset.fan) &&
    (preset.mode === 'def' ? defrost : controls === 'auto'));
}

export type PreparationClimate = typeof climatePresets[number][2]['mode'];
export const findClimatePreset = (mode?: PreparationClimate) => climatePresets.find(p => p[2].mode === mode);

export function quickClimatePreset(action: string) {
  return climatePresets.find(([, , settings]) => action === 'climate-' + settings.mode);
}
