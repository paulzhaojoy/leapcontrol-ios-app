import md5 from 'blueimp-md5';
import { loadCloudSession } from '../../features/account/session';
import { sortAndConcat } from './liveCrypto';
import { requestJson } from './liveHttp';
import { parseNotificationPage, type NotificationPage } from './notificationsModel';

const HOST = 'https://msgcenter.leapmotor.cn/';
// 官方列表接口：优先 v3，条件不满足时回退 v1（与 IPA 中 cmp+csel 选路一致）。
const LIST_PATHS = ['msgcenter/v3/noticemsg/selectnoticemsg', 'msgcenter/v1/noticemsg/selectnoticemsg'] as const;
const WINDOW_MS = 2 * 365 * 86_400_000;

function nonce() {
  return String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
}

function officialHeaders(token: string, deviceId: string): Record<string, string> {
  return {
    'XFX-CDN-CROSS-NODE': token,
    'C-VERSIONS': 'APP',
    APPPlatform: 'ios',
    APPVersion: '1.22.77',
    APPImei: deviceId,
    'Content-Type': 'application/json;charset=UTF-8',
  };
}

function isLoginFailure(reply: Record<string, unknown>) {
  return Number(reply._status) === 401 || Number(reply.code) === 401 || Number(reply.code) === 45 || Number(reply.result) === 401;
}

async function fetchPage(token: string, accountId: string, deviceId: string, page: number, size: number): Promise<NotificationPage> {
  const now = Date.now();
  const params: Record<string, string> = {
    accountid: accountId,
    page: String(page),
    size: String(size),
    // 官方取本机首次安装时间作为 begintime；这里取近两年窗口，避免服务端按时间窗过滤历史通知。
    begintime: String(now - WINDOW_MS),
    endtime: String(now),
    timespan: String(now),
    nonce: nonce(),
    deviceID: deviceId,
  };
  const signStr = md5(sortAndConcat({ ...params, token })).slice(8, 24);
  const query = new URLSearchParams({ ...params, signStr }).toString();
  let lastError: unknown = new Error('unavailable');
  for (const path of LIST_PATHS) {
    try {
      const reply = await requestJson('GET', HOST + path + '?' + query, { headers: officialHeaders(token, deviceId), timeoutMs: 15000 });
      if (isLoginFailure(reply)) throw new Error('login');
      if (Number(reply._status) !== 200) throw new Error('unavailable');
      return parseNotificationPage(reply, page, size);
    } catch (error) {
      if (error instanceof Error && error.message === 'login') throw error;
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('unavailable');
}

/** 读取当前登录账号的官方消息中心通知列表。401 时自动续期账号态并重试一次。 */
export async function fetchOfficialNotifications(page = 1, size = 20, rejectedToken?: string): Promise<NotificationPage> {
  const session = await loadCloudSession(false, rejectedToken ? { rejectedToken } : undefined);
  if (!session) throw new Error('login');
  const token = session.account.token;
  try {
    return await fetchPage(token, session.account.userId, session.deviceId, page, size);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'login') || rejectedToken) throw error;
    const refreshed = await loadCloudSession(false, { rejectedToken: token });
    if (!refreshed || refreshed.account.token === token) throw error;
    return await fetchPage(refreshed.account.token, refreshed.account.userId || session.account.userId, refreshed.deviceId, page, size);
  }
}
