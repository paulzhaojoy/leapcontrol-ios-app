import md5 from 'blueimp-md5';
import { loadCloudSession } from '../../features/account/session';
import { sortAndConcat } from './liveCrypto';
import { requestJson } from './liveHttp';
import { parseNotificationPage, type NotificationPage } from './notificationsModel';

// 官方 AppConfigFiles.bundle/DomainNameConfigFile_PublishEnv.plist 中 messageCenterServerHost 的正式域名。
const HOST = 'https://msgcenter.leapmotor.cn/';
// 官方列表接口：优先 v3，条件不满足时回退 v1（与 IPA 中 cmp+csel 选路一致）。
const LIST_PATHS = ['msgcenter/v3/noticemsg/selectnoticemsg', 'msgcenter/v1/noticemsg/selectnoticemsg'] as const;
// 官方 /app-community/app-common-config/get-config 下发 messageLimitDay=360；先按 360 天，500 时收窄窗口重试。
const WINDOW_DAYS = [360, 30] as const;
const AUTH_CODES = new Set([401, 45, 302002004, 302010202, 302010219]);
let preferredHeader = '';

function nonce() {
  return String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
}

function headerVariants(token: string, deviceId: string): Array<{ tag: string; headers: Record<string, string> }> {
  // 官方 iOS 请求头构造（0x1034fe75c）同时写入 accessToken 与 XFX-CDN-CROSS-NODE；
  // msgcenter 根据 accessToken 头识别登录态，缺失会直接返回 result:-2「请求失败」。
  // GET 请求若携带 application/json 的 Content-Type，服务端会按 JSON 请求体解析并返回 result:-2；
  // 实测改用表单 Content-Type（或不带该头）即可通过签名校验，因此这里不再发送 JSON Content-Type。
  const formType = 'application/x-www-form-urlencoded; charset=UTF-8';
  const ios: Record<string, string> = {
    'XFX-CDN-CROSS-NODE': token,
    accessToken: token,
    'XFX-CDN-VRS': 'v4',
    'C-VERSIONS': 'APP',
    APPPlatform: 'iOS',
    APPVersion: '1.22.77',
    APPImei: deviceId,
    'Content-Type': formType,
  };
  const iosNoVrs = { ...ios };
  delete iosNoVrs['XFX-CDN-VRS'];
  const iosNoType = { ...ios };
  delete iosNoType['Content-Type'];
  const all = [
    { tag: 'ios', headers: ios },
    { tag: 'ios-novrs', headers: iosNoVrs },
    { tag: 'ios-notype', headers: iosNoType },
    { tag: 'h5', headers: {
      'XFX-CDN-CROSS-NODE': token,
      accessToken: token,
      'C-VERSIONS': 'H5',
      'Content-Type': formType,
    } },
    { tag: 'android', headers: {
      'XFX-CDN-CROSS-NODE': token,
      accessToken: token,
      'C-VERSIONS': 'APP',
      APPPlatform: 'Android',
      APPVersion: '1.22.77',
      APPImei: deviceId,
      'Content-Type': formType,
    } },
  ];
  return preferredHeader ? [...all.filter(v => v.tag === preferredHeader), ...all.filter(v => v.tag !== preferredHeader)] : all;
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

function describeFailure(reply: Record<string, unknown>, error: unknown): string {
  if (error instanceof Error && error.message === 'login') throw error;
  const status = Number(reply._status);
  const code = businessCode(reply);
  const message = typeof reply.message === 'string' ? reply.message.slice(0, 40) : '';
  const body = typeof reply._rawBody === 'string' ? reply._rawBody.replace(/\s+/g, ' ').slice(0, 60) : '';
  const parts = [status === 200 ? '' : `http-${Number.isFinite(status) ? status : '?'}`];
  if (code !== null) parts[0] = `code-${code}`;
  if (message) parts.push(message);
  if (body && !code) parts.push(body);
  return parts.filter(Boolean).join(':') || (error instanceof Error && error.message ? error.message : 'unavailable');
}

async function fetchPage(token: string, accountId: string, deviceId: string, page: number, size: number): Promise<NotificationPage> {
  const now = Date.now();
  const details: string[] = [];
  const variants = headerVariants(token, deviceId);
  let sawServerError = false;
  for (const days of WINDOW_DAYS) {
    if (days !== WINDOW_DAYS[0] && !sawServerError) break;
    const params: Record<string, string> = {
      accountid: accountId,
      page: String(page),
      size: String(size),
      // 官方取本机首次安装时间作为 begintime；timespan 为毫秒时间戳（MillisecondTimeStamp_Str）。
      begintime: String(now - days * 86_400_000),
      endtime: String(now),
      timespan: String(now),
      nonce: nonce(),
      deviceID: deviceId,
    };
    const signStr = md5(sortAndConcat({ ...params, token })).slice(8, 24);
    const query = new URLSearchParams({ ...params, signStr }).toString();
    for (const variant of variants) {
      try {
        const reply = await requestJson('GET', HOST + LIST_PATHS[0] + '?' + query, {
          headers: variant.headers, timeoutMs: 15000,
        });
        if (isLoginFailure(reply)) throw new Error('login');
        if (Number(reply._status) === 200 && businessCode(reply) === null) {
          preferredHeader = variant.tag;
          return parseNotificationPage(reply, page, size);
        }
        const reason = describeFailure(reply, null);
        if (reason.includes('http-5')) sawServerError = true;
        details.push(`${days}d/${variant.tag}:${reason}`);
      } catch (error) {
        if (error instanceof Error && error.message === 'login') throw error;
        const reason = describeFailure({}, error);
        if (reason.includes('http-5')) sawServerError = true;
        details.push(`${days}d/${variant.tag}:${reason}`);
      }
    }
  }
  // v1 仅作为最后兜底尝试一次，避免每次分页都产生无效请求。
  try {
    const params: Record<string, string> = {
      accountid: accountId, page: String(page), size: String(size),
      begintime: String(now - 30 * 86_400_000), endtime: String(now),
      timespan: String(now), nonce: nonce(), deviceID: deviceId,
    };
    const signStr = md5(sortAndConcat({ ...params, token })).slice(8, 24);
    const query = new URLSearchParams({ ...params, signStr }).toString();
    const reply = await requestJson('GET', HOST + LIST_PATHS[1] + '?' + query, { headers: variants[0]!.headers, timeoutMs: 15000 });
    if (isLoginFailure(reply)) throw new Error('login');
    if (Number(reply._status) === 200 && businessCode(reply) === null) return parseNotificationPage(reply, page, size);
    details.push(`v1:${describeFailure(reply, null)}`);
  } catch (error) {
    if (error instanceof Error && error.message === 'login') throw error;
    details.push(`v1:${describeFailure({}, error)}`);
  }
  const summary = details.length > 6 ? [...details.slice(0, 4), ...details.slice(-2)] : details;
  throw new Error(`unavailable:${summary.join(' / ')}`);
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
