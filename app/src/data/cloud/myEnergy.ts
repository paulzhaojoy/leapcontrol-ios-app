import { loadCloudSession } from '../../features/account/session';
import { requestJson } from './liveHttp';

const gateway = 'https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-growth/';
const bonusPointURL = gateway + 'bonus-point';
const detailURL = gateway + 'crm-user-energy-detail';

function officialHeaders(token: string): Record<string, string> {
  return {
    'XFX-CDN-CROSS-NODE': token,
    'C-VERSIONS': 'H5',
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {};
  const record = value as Record<string, unknown>;
  if (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
    return { ...record, ...(record.data as Record<string, unknown>) };
  }
  return record;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Sums the official energy detail ledger, used when the aggregate endpoint reports 0. */
async function sumDetails(token: string, uid: string): Promise<number | null> {
  let sum = 0;
  let seen = 0;
  for (let page = 1; page <= 10; page++) {
    const query = `UserId=${encodeURIComponent(uid)}&IntegralType=&PageIndex=${page}&PageSize=100`;
    const reply = await requestJson('GET', detailURL + '?' + query, { headers: officialHeaders(token) });
    if (Number(reply._status) === 401) throw new Error('login');
    if (Number(reply.code) !== 200) return null;
    let raw = asRecord(reply).detail;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch { return null; }
    }
    const payload = asRecord(raw);
    const rows = Array.isArray(payload.Data) ? payload.Data : [];
    if (!rows.length) break;
    for (const row of rows) {
      const item = asRecord(row);
      const amount = num(item.Num);
      sum += Number(item.IntegralType) === 0 ? amount : -amount;
    }
    seen += rows.length;
    const total = num(payload.TotalCount);
    if (total > 0 && seen >= total) break;
  }
  return seen > 0 ? sum : null;
}

async function query(token: string, uid: string): Promise<number | null> {
  const reply = await requestJson('POST', bonusPointURL, {
    headers: officialHeaders(token),
    body: 'uid=' + encodeURIComponent(uid),
  });
  if (Number(reply._status) === 401) throw new Error('login');
  const result = asRecord(reply);
  const aggregate = result.aggregate;
  if (Number(reply.code) === 200 && aggregate !== undefined && aggregate !== null) {
    const total = num(aggregate);
    if (total > 0) return total;
  }
  return sumDetails(token, uid);
}

let cached: { uid: string; at: number; value: number | null } | null = null;

/** Reads the current official energy value for the signed-in account. */
export async function fetchMyEnergy(force = false): Promise<number | null> {
  const session = await loadCloudSession(false);
  if (!session) throw new Error('login');
  const uid = session.account.userId;
  if (!force && cached && cached.uid === uid && Date.now() - cached.at < 5 * 60_000) return cached.value;
  let token = session.account.token;
  let value: number | null;
  try {
    value = await query(token, uid);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'login')) throw error;
    const refreshed = await loadCloudSession(false, { rejectedToken: token });
    if (!refreshed || refreshed.account.token === token) throw error;
    token = refreshed.account.token;
    value = await query(token, refreshed.account.userId || uid);
  }
  cached = { uid, at: Date.now(), value };
  return value;
}
