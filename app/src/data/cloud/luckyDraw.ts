import { loadCloudSession } from '../../features/account/session';
import { requestJson } from './liveHttp';
import { myEnergyURL, signInURL } from '../../platform/officialPage';

export { myEnergyURL, signInURL };

const gateway = 'https://app-front-gateway.leapmotor.cn';
const h5InfoURL = gateway + '/app-usergrow/app/user-growth/h5-info';
const signHomepageURL = gateway + '/app-usergrow/app/user-sign/sign-homepage-info';
const allowedHosts = new Set(['apptec.leapmotor.cn', 'apptec.leapmotor.com']);

export type LuckyDrawCheck = {
  hasChance: boolean;
  days: number;
  drawCount: number;
  signed: boolean;
  url: string;
  reason: string;
};

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {};
  if (typeof (value as { data?: unknown }).data === 'object' && (value as { data?: unknown }).data) {
    return (value as { data: Record<string, unknown> }).data;
  }
  return value as Record<string, unknown>;
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function findLink(value: unknown): string | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const candidates = [record.luckyDrawLink, record.drawLink, record.link, record.url];
  for (const candidate of candidates) {
    if (typeof candidate !== 'string' || !candidate.startsWith('https://')) continue;
    try {
      const parsed = new URL(candidate);
      if (allowedHosts.has(parsed.host) && parsed.pathname.startsWith('/lpv/')) return candidate;
    } catch { /* ignore malformed link */ }
  }
  if (Array.isArray(record.luckyDrawDtoList)) {
    for (const item of record.luckyDrawDtoList) {
      const link = findLink(item);
      if (link) return link;
    }
  }
  return undefined;
}

function officialHeaders(token: string) {
  return { 'XFX-CDN-CROSS-NODE': token, 'C-VERSIONS': 'H5' };
}

/** Read-only check of the official sign-in / 7-day continuous lucky-draw qualification. */
export async function checkLuckyDraw(rejectedToken?: string): Promise<LuckyDrawCheck> {
  const session = await loadCloudSession(false, rejectedToken ? { rejectedToken } : undefined);
  if (!session) throw new Error('login');
  const headers = officialHeaders(session.account.token);
  try {
    return await query(headers);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'login') || rejectedToken) throw error;
    const refreshed = await loadCloudSession(false, { rejectedToken: session.account.token });
    if (!refreshed || refreshed.account.token === session.account.token) throw error;
    return await query(officialHeaders(refreshed.account.token));
  }
}

async function query(headers: ReturnType<typeof officialHeaders>): Promise<LuckyDrawCheck> {
  const [growth, homepage] = await Promise.allSettled([
    requestJson('GET', h5InfoURL, { headers }),
    requestJson('POST', signHomepageURL, { headers, body: '{}' }),
  ]);
  if (growth.status === 'rejected' && homepage.status === 'rejected') {
    const status = (growth.reason as { _status?: number } | undefined)?._status
      ?? (homepage.reason as { _status?: number } | undefined)?._status;
    if (status === 401) throw new Error('login');
    throw new Error('unavailable');
  }
  const growthData = growth.status === 'fulfilled' ? asRecord(growth.value) : {};
  const signInfo = homepage.status === 'fulfilled' ? asRecord(homepage.value) : {};
  const sign = asRecord(signInfo.signInfo);
  const days = Math.max(num(growthData.continuousSignInDays), num(sign.signContinuousCount), num(signInfo.signContinuousCount));
  const signed = num(growthData.signInState) === 1 || sign.isSignIn === true || num(sign.isSignIn) === 1;
  const drawCount = Math.max(num(sign.luckyDrawCount), num(signInfo.luckyDrawCount));
  const dailyPrizes = Array.isArray(growthData.dailyPrizeDtoList) ? growthData.dailyPrizeDtoList : [];
  const todayDraw = dailyPrizes.some(item => {
    const prize = item as Record<string, unknown>;
    return num(prize.prizeType) === 2 && num(prize.prizeCount) > 0;
  });
  const link = findLink(sign) ?? findLink(signInfo) ?? findLink(growthData);
  const sevenDayChance = days >= 7 && signed;
  const hasChance = drawCount > 0 || todayDraw || !!link || sevenDayChance;
  const reason = link ? '检测到官方抽奖入口' : drawCount > 0 ? `有 ${drawCount} 次抽签机会`
    : todayDraw ? '今日签到含抽奖奖励' : sevenDayChance ? `已连续签到 ${days} 天` : '暂无抽签机会';
  return { hasChance, days, drawCount, signed, url: link ?? signInURL, reason };
}
