import { loadCloudSession } from '../../features/account/session';
import { CloudSessionExpired, CloudSignatureRejected, CloudVehicleAuthRejected, requireCloudResponse, signedHeaders } from './LiveClient';
import type { LiveVehicles } from './LiveClient';
import { CAR_BASE } from './liveCrypto';
import { requestJson } from './liveHttp';
import { parseCarNotificationPage, type NotificationPage } from './notificationsModel';
import { CloudRateLimited } from './polling';

// 官方车辆通知：LMVCarNotificationInteractor
// +requestNotificationDataForPage:pageSize:completeBlock: -> GET v3/api/push/record/query?pageNum=&pageSize=
// 由 appgateway.leapmotor.com/carownerservice 提供，使用与车控网关相同的 HMAC-SHA256 签名请求头。
const CAR_NOTIFICATION_PATH = 'v3/api/push/record/query';

type CarTarget = { vin?: string; carType?: string };

function vehicleTarget(session: LiveVehicles): CarTarget {
  const vehicle = session.vehicles[0];
  const vin = vehicle?.vin?.trim() || undefined;
  const carType = vehicle?.carType?.trim() || (vehicle?.model?.trim().toUpperCase() === 'T03' ? 'T03' : undefined);
  return { vin, carType };
}

function isEmptyCarReply(reply: Record<string, unknown>) {
  const status = Number(reply._status);
  const code = Number(reply.code ?? reply.result);
  return status >= 200 && status < 300 && reply._raw !== true &&
    (code === 100 || /未找到数据|no data/i.test(String(reply.message ?? '')));
}

function previewReply(reply: Record<string, unknown>, max = 140) {
  try { return JSON.stringify(reply).replace(/\s+/g, ' ').slice(0, max); } catch { return ''; }
}

async function fetchCarPageOnce(session: LiveVehicles, page: number, size: number, target: CarTarget): Promise<NotificationPage> {
  const params: Record<string, string> = { pageNum: String(page), pageSize: String(size) };
  const userId = session.car.userId || session.account.userId;
  const headers = await signedHeaders(session.car, userId, session.deviceId, params, target.vin, target.carType);
  const url = `${CAR_BASE}/carownerservice/${CAR_NOTIFICATION_PATH}?${new URLSearchParams(params).toString()}`;
  const reply = await requestJson('GET', url, { headers, timeoutMs: 15000 });
  if (isEmptyCarReply(reply)) return { items: [], total: 0, page, size };
  requireCloudResponse(reply, true);
  try {
    return parseCarNotificationPage(reply, page, size);
  } catch (error) {
    const detail = error instanceof Error ? error.message.slice(0, 40) : 'invalid';
    throw new Error(`unavailable:car:parse-${detail}:${previewReply(reply)}`);
  }
}

async function fetchCarPage(session: LiveVehicles, page: number, size: number): Promise<NotificationPage> {
  const target = vehicleTarget(session);
  // 官方中间件会带上当前车辆凭证；先带 VIN/车型，失败后再退回不带 VIN 的账号级签名。
  const attempts: CarTarget[] = target.vin ? [target, { vin: undefined, carType: target.carType }] : [target];
  let firstFailure: unknown;
  for (const attempt of attempts) {
    try {
      return await fetchCarPageOnce(session, page, size, attempt);
    } catch (error) {
      if (error instanceof CloudSessionExpired || error instanceof CloudVehicleAuthRejected || error instanceof CloudRateLimited) throw error;
      // 签名校验失败也可能因多带/少带 VIN 导致，换另一组签名再试；两组都失败后再由外层续期或上报。
      if (!firstFailure) firstFailure = error;
    }
  }
  throw firstFailure;
}

function credentialsRejected(error: unknown) {
  return error instanceof CloudVehicleAuthRejected || error instanceof CloudSignatureRejected || error instanceof CloudSessionExpired;
}

function describeCarError(error: unknown): string {
  if (error instanceof Error && error.message.startsWith('unavailable:')) return error.message;
  const parts: string[] = ['car'];
  const detail = error as { kind?: string; message?: string; httpStatus?: number; businessCode?: number } | null;
  if (error instanceof Error && error.message) parts.push(`err:${error.message.slice(0, 90)}`);
  if (detail?.kind) parts.push(detail.kind);
  if (detail?.httpStatus) parts.push(`http-${detail.httpStatus}`);
  if (detail?.businessCode !== undefined) parts.push(`code-${detail.businessCode}`);
  return parts.join(':');
}

function carError(error: unknown): Error {
  return error instanceof Error && error.message.startsWith('unavailable:') ? error : new Error('unavailable:' + describeCarError(error));
}

/** 读取当前登录账号的官方车辆通知列表（v3/api/push/record/query）。401/凭证失效时自动续期并重试一次。 */
export async function fetchOfficialCarNotifications(page = 1, size = 20, rejectedToken?: string): Promise<NotificationPage> {
  const session = await loadCloudSession(false, rejectedToken ? { rejectedToken } : undefined);
  if (!session) throw new Error('login');
  try {
    return await fetchCarPage(session, page, size);
  } catch (error) {
    if (!credentialsRejected(error) || rejectedToken) throw carError(error);
    const refreshed = error instanceof CloudSessionExpired
      ? await loadCloudSession(false, { rejectedToken: session.account.token })
      : await loadCloudSession(false, undefined, session.car.accessToken);
    if (!refreshed || (refreshed.account.token === session.account.token && refreshed.car.accessToken === session.car.accessToken)) throw carError(error);
    try {
      return await fetchCarPage(refreshed, page, size);
    } catch (retryError) {
      throw carError(retryError);
    }
  }
}
