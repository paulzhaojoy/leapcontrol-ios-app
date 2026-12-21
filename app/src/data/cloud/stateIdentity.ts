import { sha256Hex } from './liveCrypto';

export type StateIdentity = 'login' | 'vehicle';
export const defaultStateIdentity: StateIdentity = 'login';
export const stateIdentityLabels = { login: '登录账号身份', vehicle: '车辆服务身份' };

export async function stateIdentityKey(account: string, vin: string): Promise<string> {
  return 'state-identity:' + await sha256Hex(account + '\n' + vin.trim().toUpperCase());
}
