import type { Vehicle } from '../types.ts';
import { doorLockCommandId } from './controlReceipts.ts';

// The vehicle list can return epoch seconds, milliseconds or local China time.
// Never interpret a damaged or missing *temporary* grant as a permanent grant.
export function shareExpiry(raw: Record<string, unknown>): number {
  const expires = String(raw.expireTime ?? '').trim();
  const duration = String(raw.durationType ?? '').trim();
  if (!expires || expires === '0') return duration && duration !== '0' ? -1 : 0;
  if (/^\d{10}$/.test(expires)) return Number(expires) * 1000 || -1;
  if (/^\d{13}$/.test(expires)) return Number(expires) || -1;
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:?\d\d)?$/.exec(expires);
  if (!match) return -1;
  const [, day, time, zone] = match;
  const date = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(date) || new Date(date).toISOString().slice(0, 10) !== day) return -1;
  const value = Date.parse(day + 'T' + time + (zone || '+08:00'));
  return Number.isFinite(value) && value > 0 ? value : -1;
}

// Door access permits requesting a key. Only the cloud and the vehicle can confirm it.
export function bluetoothKeyIssue(vehicle?: Vehicle, now = Date.now()): string | undefined {
  if (vehicle?.boundOwner === true && !vehicle.shared) return;
  if (!vehicle?.shared || vehicle.boundOwner !== false) return '当前账号未授权此车辆。';
  if (!vehicle.commandRights?.includes(String(doorLockCommandId))) return '当前共享账号没有车门解闭锁权限。';
  const until = vehicle.shareExpiresAt;
  if (until == null || !Number.isSafeInteger(until) || until < 0) return '无法确认共享有效期，请刷新车辆列表。';
  if (until > 0 && until <= now) return '车辆共享已到期，请联系车主重新共享。';
}
