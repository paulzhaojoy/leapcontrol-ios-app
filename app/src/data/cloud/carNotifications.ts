import { loadCloudSession } from '../../features/account/session';
import { CloudSessionExpired, CloudSignatureRejected, CloudVehicleAuthRejected, requireCloudResponse, signedHeaders } from './LiveClient';
import { ServiceFailure } from '../serviceFailure';
import type { LiveVehicles } from './LiveClient';
import { CAR_BASE, GLOBAL_HOST } from './liveCrypto';
import { requestJson } from './liveHttp';
import { parseCarNotificationPage, type NotificationPage } from './notificationsModel';
import { CloudRateLimited } from './polling';

// 官方车辆通知：LMVCarNotificationInteractor
// +requestNotificationDataForPage:pageSize:completeBlock: -> GET v3/api/push/record/query?pageNum=&pageSize=
// 官方走 LMVNetworkingTool + LMVServerEnvironmentManager 路由到车控网关（新网关 app-gw-global-master
// 与旧网关 appgateway 二选一），并带账号登录态（LMVLocalLoginServiceProtocol.outServerAccountID）。
// 因此依次尝试新旧网关、账号/车端用户 ID、带/不带当前车辆 VIN，以及补 nonce 的签名变体，
// 直到不再返回签名校验错误。
const CAR_NOTIFICATION_PATH = 'v3/api/push/record/query';

type CarTarget = { vin?: string; carType?: string };
type CarAttempt = { base: string; identity: string; target: CarTarget; nonce?: string };

function vehicleTarget(session: LiveVehicles): CarTarget {
  const vehicle = session.vehicles[0];
  const vin = vehicle?.vin?.trim() || undefined;
  const carType = vehicle?.carType?.trim() || (vehicle?.model?.trim().toUpperCase() === 'T03' ? 'T03' : undefined);
  return { vin, carType };
}

function nonce() {
  return String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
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

function attemptPlan(session: LiveVehicles): CarAttempt[] {
  const target = vehicleTarget(session);
  const identities = [session.account.userId, session.car.userId]
    .map(value => value?.trim()).filter((value, index, all): value is string => !!value && all.indexOf(value) === index);
  if (!identities.length) identities.push('');
  const targets: CarTarget[] = target.vin ? [target, { vin: undefined, carType: target.carType }] : [target];
  const bases = [GLOBAL_HOST, CAR_BASE];
  const plan: CarAttempt[] = [];
  for (const base of bases) {
    for (const target of targets) plan.push({ base, identity: identities[0]!, target });
  }
  for (const identity of identities.slice(1)) {
    plan.push({ base: GLOBAL_HOST, identity, target: targets[0]! });
    plan.push({ base: CAR_BASE, identity, target: targets[0]! });
  }
  // 官方 HttpHeadString 还带 nonce；若普通签名全被拒绝，再补 nonce 试两套网关。
  for (const base of bases) plan.push({ base, identity: identities[0]!, target: targets[0]!, nonce: nonce() });
  return plan;
}

async function fetchCarPageOnce(session: LiveVehicles, page: number, size: number, attempt: CarAttempt): Promise<NotificationPage> {
  const params: Record<string, string> = { pageNum: String(page), pageSize: String(size) };
  const headers = await signedHeaders(session.car, attempt.identity, session.deviceId, params,
    attempt.target.vin, attempt.target.carType, attempt.nonce ? { nonce: attempt.nonce } : undefined);
  const url = `${attempt.base}/carownerservice/${CAR_NOTIFICATION_PATH}?${new URLSearchParams(params).toString()}`;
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

function retryableAttemptFailure(error: unknown) {
  if (error instanceof CloudSignatureRejected) return true;
  // 新网关或某条路由可能没有该接口，换基础地址/签名再试。
  return error instanceof ServiceFailure && (error.httpStatus === 404 || error.httpStatus === 405);
}

async function fetchCarPage(session: LiveVehicles, page: number, size: number): Promise<NotificationPage> {
  let lastFailure: unknown;
  for (const attempt of attemptPlan(session)) {
    try {
      return await fetchCarPageOnce(session, page, size, attempt);
    } catch (error) {
      if (error instanceof CloudSessionExpired || error instanceof CloudVehicleAuthRejected || error instanceof CloudRateLimited) throw error;
      if (!retryableAttemptFailure(error)) throw error;
      lastFailure = error;
    }
  }
  throw lastFailure;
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
