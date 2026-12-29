import md5 from 'blueimp-md5';
import { loadCloudSession } from '../../features/account/session';
import { sortAndConcat } from './liveCrypto';
import { requestJson } from './liveHttp';
import { parseNotificationPage, type NotificationPage } from './notificationsModel';

// 官方 AppConfigFiles.bundle/DomainNameConfigFile_PublishEnv.plist 中 messageCenterServerHost 的正式域名。
const HOST = 'https://msgcenter.leapmotor.cn/';
// 官方列表接口：优先 v3，条件不满足时回退 v1（与 IPA 中 cmp+csel 选路一致）。
const LIST_PATHS = ['msgcenter/v3/noticemsg/selectnoticemsg', 'msgcenter/v1/noticemsg/selectnoticemsg'] as const;
// 官方 /app-community/app-common-config/get-config 下发 messageLimitDay=360；按 360 天窗口取数。
const WINDOW_MS = 360 * 86_400_000;
const AUTH_CODES = new Set([401, 45, 302002004, 302010202, 302010219]);

function nonce() {
  return String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
}

function officialHeaders(token: string, deviceId: string): Record<string, string> {
  // 对齐官方 iOS 请求头构造（APPPlatform=iOS、C-VERSIONS=APP、XFX-CDN-VRS=v4）。
  return {
    'XFX-CDN-CROSS-NODE': token,
    'XFX-CDN-VRS': 'v4',
    'C-VERSIONS': 'APP',
    APPPlatform: 'iOS',
    APPVersion: '1.22.77',
    APPImei: deviceId,
    'Content-Type': 'application/json;charset=UTF-8',
  };
}

function businessCode(reply: Record<string, unknown>) {
  for (const key of ['code', 'result']) {
    const value = Number(reply[key]);
    if (Number.isInteger(value) && value !== 200 && value !== 0) return value;
  }
  return null;
}

function isLoginFailure(reply: Record<string, unknown>) {
  const status = Number(reply._status);
  const code = businessCode(reply);
  return status === 401 || (code !== null && AUTH_CODES.has(code));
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
  const details: string[] = [];
  for (const path of LIST_PATHS) {
    const tag = path.includes('/v3/') ? 'v3' : 'v1';
    try {
      const reply = await requestJson('GET', HOST + path + '?' + query, { headers: officialHeaders(token, deviceId), timeoutMs: 15000 });
      if (isLoginFailure(reply)) throw new Error('login');
      const status = Number(reply._status);
      if (status !== 200) throw new Error(`http-${Number.isFinite(status) ? status : '?'}`);
      const code = businessCode(reply);
      if (code !== null) throw new Error(`code-${code}`);
      return parseNotificationPage(reply, page, size);
    } catch (error) {
      if (error instanceof Error && error.message === 'login') throw error;
      details.push(`${tag}:${error instanceof Error && error.message ? error.message : 'unavailable'}`);
    }
  }
  throw new Error(`unavailable:${details.join(' / ')}`);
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
