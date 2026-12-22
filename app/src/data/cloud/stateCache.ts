import type { CarState } from '../types';

/**
 * 最近一次手动刷新得到的车况。仅用于展示，App 打开时不再主动向车辆发起查询，
 * 避免每次启动都唤醒车机、增加电耗。
 */
const PREFIX = 'leapmore.last-car-state:';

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
