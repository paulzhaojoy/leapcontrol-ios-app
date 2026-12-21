import { failureFacts } from '../serviceFailure.ts';

type Summary = Record<string, string | boolean | number | undefined>;
type Event = Summary & { operation: 'vehicle-list-row' | 'vehicle-state' | 'region-discovery' | 'credential-renewal' | 'vehicle-identity' | 'native-recorder' };
type Listener = { account: string; vin: string; events: Event[]; omitted: number };
const listeners = new Set<Listener>();

export function startReadTrace(account: string, vin: string) {
  const listener: Listener = { account, vin: vin.toUpperCase(), events: [], omitted: 0 };
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    return { events: listener.events, omitted: listener.omitted };
  };
}

export function observeRead(account: string, vin: string | undefined, describe: () => Event) {
  for (const listener of listeners) {
    if (listener.account !== account || (vin !== undefined && listener.vin !== vin.toUpperCase())) continue;
    if (listener.events.length < 24) listener.events.push(describe());
    else listener.omitted++;
  }
}

export function modelField(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) return 'absent';
  const family = /(?:^|[^A-Z0-9])([ABCDT]\d{2}|S01|LAFA5(?:ULTRA)?)(?=$|[^A-Z0-9])/i.exec(value);
  return family ? family[1].toUpperCase() : 'present-other';
}

const safeCode = (v: unknown) => (typeof v === 'number' || typeof v === 'string' && /^-?\d{1,9}$/.test(v))
  && Number.isSafeInteger(Number(v)) && Math.abs(Number(v)) <= 999999999 ? Number(v) : undefined;
const asObject = (v: unknown): Record<string, unknown> | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

export function responseShape(response: Record<string, unknown>, vin: string) {
  const data = asObject(response.data), signals = asObject(data?.signalMap);
  return {
    httpStatus: safeCode(response._status), code: safeCode(response.code), result: safeCode(response.result),
    hasData: !!data, signalCount: signals ? Object.keys(signals).length : undefined,
    hasCollectTime: data?.collectTime != null,
    vinMatch: typeof data?.vin === 'string' && data.vin ? data.vin.trim().toUpperCase() === vin.toUpperCase() : 'absent',
  };
}

export function transportFacts(error: unknown) {
  const { kind, httpStatus, businessCode } = failureFacts(error);
  return { kind, httpStatus, businessCode };
}
