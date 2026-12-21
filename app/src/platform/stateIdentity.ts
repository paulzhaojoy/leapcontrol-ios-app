import { defaultStateIdentity, stateIdentityKey, type StateIdentity } from '../data/cloud/stateIdentity';
import { readSetting, saveSetting } from '../data/localDatabase';
import { isNative, secureGet, secureSet } from './secure';

export async function loadStateIdentity(account: string, vin: string): Promise<StateIdentity> {
  const key = await stateIdentityKey(account, vin);
  const useLogin = isNative() ? await secureGet<boolean>(key) : readSetting<boolean | null>(key, null);
  return useLogin === false ? 'vehicle' : defaultStateIdentity;
}

export async function saveStateIdentity(account: string, vin: string, identity: StateIdentity) {
  const key = await stateIdentityKey(account, vin);
  if (isNative()) await secureSet(key, identity === 'login');
  else saveSetting(key, identity === 'login');
}
