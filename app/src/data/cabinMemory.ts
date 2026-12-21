import { readSetting, saveSetting } from './localDatabase';
import { cabinEvidence, type CabinReadings } from './cabin';

export function cabinMemoryKey(account: string, vin: string) {
  return 'cabin-hardware:' + JSON.stringify([account, vin.trim().toUpperCase()]);
}
export function rememberedCabin(key: string, report?: CabinReadings) {
  const known = readSetting<string[]>(key, []);
  return [...new Set([...known, ...cabinEvidence(report)])];
}
export function rememberCabin(key: string, report: CabinReadings) {
  const merged = rememberedCabin(key, report);
  if (merged.length !== readSetting<string[]>(key, []).length) saveSetting(key, merged);
}
