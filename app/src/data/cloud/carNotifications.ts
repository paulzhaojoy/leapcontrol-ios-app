import { loadCloudSession } from '../../features/account/session';
import { CloudSessionExpired, CloudSignatureRejected, CloudVehicleAuthRejected, requireCloudResponse, signedHeaders } from './LiveClient';
import type { LiveVehicles } from './LiveClient';
import { CAR_BASE } from './liveCrypto';
import { requestJson } from './liveHttp';
import { parseCarNotificationPage, type NotificationPage } from './notificationsModel';

// 官方车辆通知：LMVCarNotificationInteractor
// +requestNotificationDataForPage:pageSize:completeBlock: -> GET v3/api/push/record/query?pageNum=&pageSize=
// 由 appgateway.leapmotor.com/carownerservice 提供，使用与车控网关相同的 HMAC-SHA256 签名请求头。
const CAR_NOTIFICATION_PATH = 'v3/api/push/record/query';

function vehicleVin(session: LiveVehicles): string | undefined {
  const vin = session.vehicles[0]?.vin;
  return vin && vin.trim() ? vin.trim() : undefined;
}

async function fetchCarPageOnce(session: LiveVehicles, page: number, size: number, withVin: boolean): Promise<NotificationPage> {
  const params: Record<string, string> = { pageNum: String(page), pageSize: String(size) };
  const userId = session.car.userId || session.account.userId;
  const vin = withVin ? vehicleVin(session) : undefined;
  const headers = await signedHeaders(session.car, userId, session.deviceId, params, vin);
  const url = `${CAR_BASE}/carownerservice/${CAR_NOTIFICATION_PATH}?${new URLSearchParams(params).toString()}`;
  const reply = await requestJson('GET', url, { headers, timeoutMs: 15000 });
  requireCloudResponse(reply, true);
  return parseCarNotificationPage(reply, page, size);
}

async function fetchCarPage(session: LiveVehicles, page: number, size: number): Promise<NotificationPage> {
  try {
    return await fetchCarPageOnce(session, page, size, false);
  } catch (error) {
    // 部分账号要求把当前车辆 VIN 一并放入签名请求头；首次签名校验失败时带上 VIN 重试一次。
    if (error instanceof CloudSignatureRejected && vehicleVin(session)) {
      return await fetchCarPageOnce(session, page, size, true);
    }
    throw error;
  }
}

function credentialsRejected(error: unknown) {
  return error instanceof CloudVehicleAuthRejected || error instanceof CloudSignatureRejected || error instanceof CloudSessionExpired;
}

/** 读取当前登录账号的官方车辆通知列表（v3/api/push/record/query）。401/凭证失效时自动续期并重试一次。 */
export async function fetchOfficialCarNotifications(page = 1, size = 20, rejectedToken?: string): Promise<NotificationPage> {
  const session = await loadCloudSession(false, rejectedToken ? { rejectedToken } : undefined);
  if (!session) throw new Error('login');
  try {
    return await fetchCarPage(session, page, size);
  } catch (error) {
    if (!credentialsRejected(error) || rejectedToken) throw error;
    const refreshed = error instanceof CloudSessionExpired
      ? await loadCloudSession(false, { rejectedToken: session.account.token })
      : await loadCloudSession(false, undefined, session.car.accessToken);
    if (!refreshed || (refreshed.account.token === session.account.token && refreshed.car.accessToken === session.car.accessToken)) throw error;
    return await fetchCarPage(refreshed, page, size);
  }
}
