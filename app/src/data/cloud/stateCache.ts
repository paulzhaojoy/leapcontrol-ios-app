import type { CarState } from '../types';

/**
 * 最近一次刷新得到的车况。App 打开时先展示本机缓存；
 * 仅当距上次成功刷新超过 1 小时才自动向云端重新查询，避免频繁唤醒车机、增加电耗。
 */
const PREFIX = 'leapmore.last-car-state:';
export const CAR_STATE_AUTO_REFRESH_MS = 60 * 60_000;

/** 打开 App 时是否应自动刷新车况：从未刷新过或距上次成功刷新已超过 1 小时。 */
export function isCarStateRefreshDue(fetchedAt: number | null | undefined, now = Date.now()) {
  return !fetchedAt || !Number.isFinite(fetchedAt) || now - fetchedAt > CAR_STATE_AUTO_REFRESH_MS;
}

export interface CachedCarState {
  state: CarState;
  /** 本机最后一次成功刷新的时间（不是车端上报时间）。 */
  fetchedAt: number;
}

export function readCachedCarState(scope: string): CachedCarState | undefined {
  if (!scope) return undefined;
  try {
    const raw = localStorage.getItem(PREFIX + scope);
    if (!raw) return undefined;
    const value = JSON.parse(raw) as CachedCarState;
    if (!value?.state?.vehicleId || !Number.isFinite(value.fetchedAt)) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function saveCachedCarState(scope: string, state: CarState, fetchedAt = Date.now()) {
  if (!scope) return;
  try {
    localStorage.setItem(PREFIX + scope, JSON.stringify({ state, fetchedAt } satisfies CachedCarState));
  } catch {
    // 隐私模式下 localStorage 可能不可用；内存中的查询缓存仍然有效。
  }
}

export function clearCachedCarState(scope: string) {
  if (!scope) return;
  try { localStorage.removeItem(PREFIX + scope); } catch { /* ignore */ }
}

export function clearAllCachedCarStates() {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    keys.forEach(key => localStorage.removeItem(key));
  } catch { /* ignore */ }
}
