import md5 from 'blueimp-md5';
import { loadCloudSession } from '../../features/account/session';
import { sortAndConcat } from './liveCrypto';
import type { LiveVehicles } from './LiveClient';
import { requestJson } from './liveHttp';
import {
  formatReadTime, normalNotificationReadFields, parseNotificationPage, serviceNotificationReadFields,
  type NotificationPage,
} from './notificationsModel';

// 官方 AppConfigFiles.bundle/DomainNameConfigFile_PublishEnv.plist 中 messageCenterServerHost 的正式域名。
const HOST = 'https://msgcenter.leapmotor.cn/';
// 官方列表接口：优先 v3，条件不满足时回退 v1（与 IPA 中 cmp+csel 选路一致）。
const LIST_PATHS = ['msgcenter/v3/noticemsg/selectnoticemsg', 'msgcenter/v1/noticemsg/selectnoticemsg'] as const;
// 官方服务通知列表（LPMServiceMessageCenterData +requestPagingMessageCurrentPage:pageSize:completeBlock:）。
const SERVICE_LIST_PATH = 'msgcenter/v3/noticemsg/select-service-notice-msg';
// 官方已读接口：普通通知 msgcenter/v3/shared/setmessagestatus；服务通知 msgcenter/v3/noticemsg/set-service-message-status。
// 普通通知已读接口：IPA 中字面量为 v3/shared/setmessagestatus，同时兼容带 msgcenter/ 前缀的网关路径。
const NOTICE_READ_PATHS = ['msgcenter/v3/shared/setmessagestatus', 'v3/shared/setmessagestatus'] as const;
const SERVICE_READ_PATH = 'msgcenter/v3/noticemsg/set-service-message-status';
const SERVICE_READ_ALL_PATH = 'msgcenter/v3/noticemsg/mark-read-service-msg';
// 官方 /app-community/app-common-config/get-config 下发 messageLimitDay=360；先按 360 天，500 时收窄窗口重试。
const WINDOW_DAYS = [360, 30] as const;
const AUTH_CODES = new Set([401, 45, 302002004, 302010202, 302010219]);
let preferredHeader = '';

type MsgcenterKind = 'notice' | 'service';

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

function preview(reply: Record<string, unknown>, max = 120): string {
  if (!Object.keys(reply).length) return '';
  if (typeof reply._rawBody === 'string') return reply._rawBody.replace(/\s+/g, ' ').slice(0, max);
  try {
    return JSON.stringify(reply).replace(/\s+/g, ' ').slice(0, max);
  } catch { return ''; }
}

function isParseableSuccess(reply: Record<string, unknown>) {
  return Number(reply._status) === 200 && reply._raw !== true && businessCode(reply) === null;
}

function describeFailure(reply: Record<string, unknown>, error: unknown): string {
  if (error instanceof Error && error.message === 'login') throw error;
  const status = Number(reply._status);
  const code = businessCode(reply);
  const message = typeof reply.message === 'string' ? reply.message.slice(0, 40) : '';
  const body = preview(reply, 90);
  const parts: string[] = [];
  if (code !== null) parts.push(`code-${code}`);
  else if (Number.isFinite(status) && status !== 200) parts.push(`http-${status}`);
  else if (reply._raw === true && status === 200) parts.push('raw');
  if (message) parts.push(message);
  if (body && !message) parts.push(body);
  if (!parts.length && error instanceof Error && error.message) parts.push(`err:${error.message.slice(0, 90)}`);
  return parts.filter(Boolean).join(':') || 'unavailable';
}

function signedQuery(params: Record<string, string>, token: string) {
  const signStr = md5(sortAndConcat({ ...params, token })).slice(8, 24);
  return new URLSearchParams({ ...params, signStr }).toString();
}

function listParams(accountId: string, deviceId: string, page: number, size: number, days: number, now: number): Record<string, string> {
  return {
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
}

async function fetchPage(token: string, accountId: string, deviceId: string, page: number, size: number,
  kind: MsgcenterKind = 'notice'): Promise<NotificationPage> {
  const now = Date.now();
  const details: string[] = [];
  const variants = headerVariants(token, deviceId);
  let sawServerError = false;
  const primaryPath = kind === 'service' ? SERVICE_LIST_PATH : LIST_PATHS[0];
  for (const days of WINDOW_DAYS) {
    if (days !== WINDOW_DAYS[0] && !sawServerError) break;
    const params = listParams(accountId, deviceId, page, size, days, now);
    const query = signedQuery(params, token);
    for (const variant of variants) {
      let reply: Record<string, unknown>;
      try {
        reply = await requestJson('GET', HOST + primaryPath + '?' + query, {
          headers: variant.headers, timeoutMs: 15000,
        });
      } catch (error) {
        const reason = describeFailure({}, error);
        if (reason.includes('http-5')) sawServerError = true;
        details.push(`${days}d/${variant.tag}:${reason}`);
        continue;
      }
      if (isLoginFailure(reply)) throw new Error('login');
      if (isParseableSuccess(reply)) {
        try {
          const parsed = parseNotificationPage(reply, page, size);
          preferredHeader = variant.tag;
          return parsed;
        } catch (parseError) {
          // 服务端已接受请求（HTTP 200 且业务码成功），仅响应结构无法识别：
          // 不再重复尝试其他请求头，直接带响应原文反馈，避免再次出现无信息量的失败提示。
          const detail = parseError instanceof Error ? parseError.message.slice(0, 40) : 'invalid';
          throw new Error(`unavailable:${days}d/${variant.tag}:parse-${detail}:${preview(reply, 140)}`);
        }
      }
      const reason = describeFailure(reply, null);
      if (reason.includes('http-5')) sawServerError = true;
      details.push(`${days}d/${variant.tag}:${reason}`);
    }
  }
  // v1 仅作为普通通知最后兜底尝试一次，避免每次分页都产生无效请求。
  if (kind === 'notice') {
    try {
      const params = listParams(accountId, deviceId, page, size, 30, now);
      const query = signedQuery(params, token);
      const reply = await requestJson('GET', HOST + LIST_PATHS[1] + '?' + query, { headers: variants[0]!.headers, timeoutMs: 15000 });
      if (isLoginFailure(reply)) throw new Error('login');
      if (isParseableSuccess(reply)) {
        try {
          return parseNotificationPage(reply, page, size);
        } catch (parseError) {
          const detail = parseError instanceof Error ? parseError.message.slice(0, 40) : 'invalid';
          details.push(`v1:parse-${detail}:${preview(reply, 140)}`);
        }
      } else {
        details.push(`v1:${describeFailure(reply, null)}`);
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'login') throw error;
      details.push(`v1:${describeFailure({}, error)}`);
    }
  }
  const summary = details.length > 6 ? [...details.slice(0, 4), ...details.slice(-2)] : details;
  throw new Error(`unavailable:${summary.join(' / ')}`);
}

async function withAccountSession<T>(rejectedToken: string | undefined, action: (session: LiveVehicles) => Promise<T>): Promise<T> {
  const session = await loadCloudSession(false, rejectedToken ? { rejectedToken } : undefined);
  if (!session) throw new Error('login');
  const token = session.account.token;
  try {
    return await action(session);
  } catch (error) {
    if (!(error instanceof Error && error.message === 'login') || rejectedToken) throw error;
    const refreshed = await loadCloudSession(false, { rejectedToken: token });
    if (!refreshed || refreshed.account.token === token) throw error;
    return await action(refreshed);
  }
}

/** 读取当前登录账号的官方消息中心通知列表。401 时自动续期账号态并重试一次。 */
export async function fetchOfficialNotifications(page = 1, size = 20, rejectedToken?: string): Promise<NotificationPage> {
  return withAccountSession(rejectedToken, session =>
    fetchPage(session.account.token, session.account.userId, session.deviceId, page, size, 'notice'));
}

/** 读取当前登录账号的官方服务通知列表（select-service-notice-msg）。 */
export async function fetchOfficialServiceNotifications(page = 1, size = 20, rejectedToken?: string): Promise<NotificationPage> {
  return withAccountSession(rejectedToken, session =>
    fetchPage(session.account.token, session.account.userId, session.deviceId, page, size, 'service'));
}

async function postMsgcenter(paths: string | readonly string[], fields: Record<string, string>, token: string, accountId: string, deviceId: string): Promise<void> {
  const now = Date.now();
  const queryParams: Record<string, string> = {
    accountid: accountId, timespan: String(now), nonce: nonce(), deviceID: deviceId, ...fields,
  };
  const query = signedQuery(queryParams, token);
  const body = new URLSearchParams({ accountid: accountId, ...fields }).toString();
  const variants = headerVariants(token, deviceId);
  const details: string[] = [];
  for (const path of Array.isArray(paths) ? paths : [paths]) {
    const cleanPath = path.replace(/^\/+/, '');
    for (const variant of variants) {
      let reply: Record<string, unknown>;
      try {
        reply = await requestJson('POST', HOST + cleanPath + '?' + query, { headers: variant.headers, body, timeoutMs: 15000 });
      } catch (error) {
        details.push(describeFailure({}, error));
        continue;
      }
      if (isLoginFailure(reply) || Number(reply.result) === 3 || Number(reply.code) === 3) throw new Error('login');
      // 必须 HTTP 200 且业务码为成功（0/200 或缺省）；仅 HTTP 200 但业务码失败时继续尝试其他路径/请求头。
      if (isParseableSuccess(reply)) {
        preferredHeader = variant.tag;
        return;
      }
      details.push(describeFailure(reply, null));
      if (Number(reply._status) === 404 || Number(reply._status) === 405) break;
    }
  }
  throw new Error(`unavailable:${details.slice(-2).join(' / ')}`);
}

/** 将普通通知（notice）标记为已读：POST msgcenter/v3/shared/setmessagestatus。 */
export async function markOfficialNotificationRead(messageID: string, rejectedToken?: string): Promise<void> {
  if (!messageID) return;
  return withAccountSession(rejectedToken, session =>
    postMsgcenter(NOTICE_READ_PATHS, normalNotificationReadFields(messageID, session.account.userId),
      session.account.token, session.account.userId, session.deviceId));
}

/** 将服务通知（serviceNotice）标记为已读：POST msgcenter/v3/noticemsg/set-service-message-status。 */
export async function markOfficialServiceNotificationRead(msgid: string, messageType?: string, rejectedToken?: string): Promise<void> {
  if (!msgid) return;
  return withAccountSession(rejectedToken, session =>
    postMsgcenter(SERVICE_READ_PATH, serviceNotificationReadFields(msgid, session.account.userId, messageType || 'serviceNotice'),
      session.account.token, session.account.userId, session.deviceId));
}

/** 一键已读服务通知：POST msgcenter/v3/noticemsg/mark-read-service-msg。 */
export async function markAllOfficialServiceNotificationsRead(messageType = 'serviceNotice', rejectedToken?: string): Promise<void> {
  return withAccountSession(rejectedToken, session =>
    postMsgcenter(SERVICE_READ_ALL_PATH, {
      msg_type: messageType || 'serviceNotice',
      readTime: formatReadTime(),
    }, session.account.token, session.account.userId, session.deviceId));
}
