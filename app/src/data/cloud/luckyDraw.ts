import { loadCloudSession } from '../../features/account/session';
import { requestJson } from './liveHttp';
import { myEnergyURL, signInURL } from '../../platform/officialPage';

export { myEnergyURL, signInURL };

const gateway = 'https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-sign/';
const signHomepageURL = gateway + 'sign-homepage-info';
const checkLotteryURL = gateway + 'check-lottery';
const userTagsURL = gateway + 'yz-user-tags';
const allowedHosts = new Set(['apptec.leapmotor.cn', 'apptec.leapmotor.com',
  'user-growth.leapmotor.com', 'user-growth.leapmotor.cn']);

export type LuckyDrawCheck = {
  hasChance: boolean;
  days: number;
  drawCount: number;
  signed: boolean;
  url: string;
  label: string;
  reason: string;
};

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

function officialURL(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.startsWith('https://')) return undefined;
  try {
    const parsed = new URL(value);
    if (!allowedHosts.has(parsed.host) && !parsed.host.endsWith('.leapmotor.cn') && !parsed.host.endsWith('.leapmotor.com')) return undefined;
    return value;
  } catch { return undefined; }
}

function officialHeaders(token: string) {
  return { 'XFX-CDN-CROSS-NODE': token, 'C-VERSIONS': 'H5',
    'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' };
}

/** Reads the official daily sign-in reward state and the real 7-day lucky-draw qualification. */
export async function checkLuckyDraw(rejectedToken?: string): Promise<LuckyDrawCheck> {
  const session = await loadCloudSession(false, rejectedToken ? { rejectedToken } : undefined);
  if (!session) throw new Error('login');
  const token = session.account.token;
  try {
    return await query(token);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'login') || rejectedToken) throw error;
    const refreshed = await loadCloudSession(false, { rejectedToken: token });
    if (!refreshed || refreshed.account.token === token) throw error;
    return await query(refreshed.account.token);
  }
}

async function query(token: string): Promise<LuckyDrawCheck> {
  const headers = officialHeaders(token);
  const [homepage, eligibility] = await Promise.allSettled([
    requestJson('POST', signHomepageURL, { headers }),
    requestJson('POST', checkLotteryURL, { headers }),
  ]);
  if (homepage.status === 'rejected' && eligibility.status === 'rejected') {
    const status = (homepage.reason as { _status?: number } | undefined)?._status
      ?? (eligibility.reason as { _status?: number } | undefined)?._status;
    if (status === 401) throw new Error('login');
    throw new Error('unavailable');
  }
  const home = asRecord(homepage.status === 'fulfilled' ? homepage.value : {});
  const check = asRecord(eligibility.status === 'fulfilled' ? eligibility.value : {});
  const signInfo = asRecord(home.signInfo);
  const days = Math.max(num(home.continuousSignInDays), num(signInfo.signContinuousCount), num(home.signContinuousCount));
  const signed = num(home.signInState) === 1 || signInfo.isSignIn === true || num(signInfo.isSignIn) === 1;
  const drawCount = Math.max(num(signInfo.luckyDrawCount), num(home.luckyDrawCount));

  // The official daily sign-in page reads lotteryUrl from rewardList[].luckyDraw and
  // signInfo.luckyDrawDtoList[]; check-lottery is the authoritative qualification gate.
  const rewardList = Array.isArray(home.rewardList) ? home.rewardList : [];
  let lotteryUrl: string | undefined;
  let label = '';
  let hasTags = false;
  const consider = (source: Record<string, unknown>) => {
    for (const key of ['lotteryUrl', 'luckyDrawLink', 'lotteryLink', 'url', 'link']) {
      const url = officialURL(source[key]);
      if (!url) continue;
      lotteryUrl = url;
      label = typeof source.label === 'string' ? source.label : '';
      hasTags = source.hasTags === true;
      return true;
    }
    return false;
  };
  for (const item of rewardList) {
    const reward = asRecord(item);
    const draw = { ...reward, ...asRecord(reward.luckyDraw) };
    if (consider(draw)) break;
  }
  if (!lotteryUrl && Array.isArray(signInfo.luckyDrawDtoList)) {
    for (const item of signInfo.luckyDrawDtoList) {
      if (consider(asRecord(item))) break;
    }
  }
  if (!lotteryUrl) {
    winner: for (const source of [
      asRecord(home.signReward), asRecord(signInfo.signReward),
      asRecord(home.luckyDraw), asRecord(signInfo.luckyDraw),
    ]) {
      if (consider(source)) break winner;
    }
  }

  // check-lottery is the authoritative qualification gate. The official H5 resolves the real
  // lotteryUrl from account-specific fields; when those are missing we still open the official
  // daily sign-in page with the logged-in identity bridge and let it route the genuine chance.
  const eligible = num(check.code) === 200 && check.data === true;
  const hasChance = eligible;
  // Mirror official tag2draw: tag the account with the reward label before opening lotteryUrl.
  if (hasChance && lotteryUrl && !hasTags && label) {
    await requestJson('POST', userTagsURL, { headers, body: 'label=' + encodeURIComponent(label) }).catch(() => {});
  }
  const reason = hasChance
    ? (lotteryUrl ? '已具备连续签到抽奖资格，正在打开带登录信息的官方幸运大抽奖页'
      : '已具备抽奖资格，正在打开带登录信息的官方每日签到页')
    : '连续签到奖励今日抽奖机会已用完或未满足资格';
  return { hasChance, days, drawCount, signed, url: lotteryUrl ?? signInURL, label, reason };
}
