import { vehicleTimestamp } from './records';

import schema from './t03-signals.json' with { type: 'json' };

const signals = schema.aliases;
const booleanSignals = new Set(schema.boolean);

export function normalizeT03(source: Record<string, unknown>) {
  // A named frame can include placeholder numeric fields. Prefer the named schema as a whole.
  const named = Object.values(signals).some(names => names.some(name => name in source));
  const raw: Record<string, unknown> = { sts: source.sts };
  const fields = named ? Object.entries(signals) : Object.keys(source).filter(key => /^\d+$/.test(key)).map(key => [key, [key]] as const);
  for (const [id, names] of fields) {
    for (const name of names) {
      let value = source[name];
      if (booleanSignals.has(id) && (typeof value === 'boolean' || typeof value === 'string')) {
        if (String(value).trim().toLowerCase() === 'true') value = 1;
        if (String(value).trim().toLowerCase() === 'false') value = 0;
      }
      if ((typeof value === 'number' || typeof value === 'string' && value.trim()) && Number.isFinite(Number(value))) {
        raw[id] = Number(value);
        break;
      }
    }
  }
  return raw;
}

export function t03Timestamp(value: unknown) {
  const n = vehicleTimestamp(value);
  if (n !== null || typeof value !== 'string') return n;
  const iso = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d(?:\.\d+)?)(Z|[+-]\d\d:\d\d)?$/i.exec(value.trim());
  return iso ? vehicleTimestamp(Date.parse(iso[1] + 'T' + iso[2] + (iso[3] || '+08:00'))) : null;
}

export function hasT03Telemetry(raw: Record<string, unknown>) {
  return [...Object.keys(signals), ...schema.additional]
    .some(id => (typeof raw[id] === 'number' || typeof raw[id] === 'string' && String(raw[id]).trim()) && Number.isFinite(Number(raw[id])));
}
