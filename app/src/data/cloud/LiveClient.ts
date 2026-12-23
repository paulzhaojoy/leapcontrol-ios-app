import { cabinMemoryKey, rememberedCabin } from '../cabinMemory';
import { cabinCapabilities, cabinLimits, readCabin, seats, seatFolded, seatReading, shortcutRight, validClimate } from '../cabin.ts';
import { defaultStateIdentity, type StateIdentity } from './stateIdentity';
import { modelField, observeRead, responseShape, startReadTrace, transportFacts } from './stateReadTrace';
import { rememberFailure } from '../readDiagnostics';
import type { LoginStage } from '../serviceFailure';
import { failureFacts, failureLabels, nativeSteps, nativeReasons, ServiceFailure, type FailureKind, type RenewalStage } from '../serviceFailure';
import md5 from 'blueimp-md5';
import { diagnosticFamily, diagnosticYear } from '../modelDiagnostics';
import { modelYear, pictureUrls } from '../vehiclePicture';
import type { ModelTrace } from '../modelDiagnostics';
import type { Capability, CarState, EnergyDay, Vehicle, VehicleClient } from '../types';
import { numberOf } from '../ha/measurements';
import { displayedRange, namedPowertrain, powertrainRanges } from '../powertrain';
import { energyRankOf } from '../energyRank';
import { maskPhone } from '../phoneMask';
import { socPercent } from '../vehicleEnergy';
import type { Charge } from '../ha/measurements';
import { readDataset, updateDataset } from '../localDatabase';
import { cloudDay, dayStart, energyParts, officialCharge, vehicleTimestamp } from './records';
import { CloudRateLimited, vehicleRateLimited } from './polling';
import { ACCOUNT_BASE, APP_SUBVERSION, APP_VERSION, GLOBAL_HOST, GLOBAL_BASE, CAR_BASE, b64urlToBytes, deriveHkdfKeyHex, hmacSha256Hex, randomDeviceId, rsaEncryptPhone, sha256Hex, sortAndConcat } from './liveCrypto';
import { deriveWindowOpen } from './windowSignals';
import { requestBinary, requestJson, vehicleServiceOrigin } from './liveHttp';
import { canAdjustTemperature, chargePlanState, chargeRepeatDays, encodeRemote, encryptOperationPin, needsParkingSentry, OperationPinRejected, RemoteCommandError } from './remote';
import type { ChargePlanPatch, RemoteCommand } from './remote';
import { chargeControlId, chargeControlReady, permitsChargeControl } from './chargeControl';
import { bluetoothKeyIssue, shareExpiry } from './bluetoothAccess';
import { sentryAccessIssue } from './sentryControl';
import { supportsWindowModes, windowCommandId } from './windowControl';
import { controlReceipt, controlResult, doorLockCommandId } from './controlReceipts';
import type { ControlResult } from './controlReceipts';
import { availableClimatePresets } from './climatePresets';
import { hasT03Telemetry, normalizeT03, t03Timestamp } from './t03';
import { allowsPreparationContent, applyPreparationEdit, permitsCommand, readPreparationPlans } from './preparation';
import { allowsPreheat, preheatCommandId, preparePreheatEdit, readPreheatEntries } from './preheat';

const REGION = 'CN';
const LANGUAGE = 'zh-CN';

export class BluetoothKeyDenied extends RemoteCommandError {}
export class BluetoothKeyAuthRejected extends RemoteCommandError {}
class BluetoothAddressMismatch extends RemoteCommandError {}

export interface AccountLogin {
  token: string;
  userId: string;
  refreshToken?: string;
  accountNumber?: string;
  maskedPhone?: string;
  expiresAt: number;
}

export interface CarLogin {
  accessToken: string;
  userId?: string;
  refreshToken?: string;
  hkdfKeyHex: string;
  expiresAt: number; // Epoch milliseconds, or zero when the service provided no expiry.
}

function expiryTimestamp(seconds: unknown, baseMs = 0) {
  if (typeof seconds !== 'number' && typeof seconds !== 'string') return 0;
  const ms = Math.floor(Number(seconds) * 1000);
  const timestamp = baseMs + ms;
  return ms > 0 && Number.isSafeInteger(timestamp) ? timestamp : 0;
}

function vehicleJwtExpiry(token: string) {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return 0;
  try {
    const payload = JSON.parse(String.fromCharCode(...b64urlToBytes(parts[1])));
    return expiryTimestamp(payload?.exp);
  } catch {
    return 0;
  }
}

export function vehicleRenewalDue(car: Pick<CarLogin, 'accessToken' | 'expiresAt'>, windowMs: number) {
  // Older versions could store an expiry derived from a zero or missing TTL even when the JWT has its own expiry.
  const expiresAt = vehicleJwtExpiry(car.accessToken) || car.expiresAt;
  return expiresAt > 0 && expiresAt <= Date.now() + windowMs;
}

const cloudAuthErrors = new Set([401, 302002004, 302010202, 302010219]);
const cloudSignatureErrors = new Set([302002002, 302010205, 39]);
export class CloudSessionExpired extends ServiceFailure {
  constructor(status?: number, code?: number) { super('auth', status, code); }
}
export class CloudSignatureRejected extends ServiceFailure {
  constructor(status?: number, code?: number) { super('signature', status, code); }
}
export class CloudVehicleAuthRejected extends ServiceFailure {
  constructor(status?: number, code?: number) { super('vehicleAuth', status, code); }
}
export function vehicleCredentialsRejected(error: unknown) {
  return error instanceof CloudVehicleAuthRejected || error instanceof CloudSignatureRejected;
}
function vehicleSignatureRejected(error: unknown): error is ServiceFailure {
  return error instanceof ServiceFailure && error.kind !== 'rate' && error.httpStatus !== 429 && (error.httpStatus ?? 0) < 500 &&
    cloudSignatureErrors.has(error.businessCode ?? 0);
}
export function nativeVehicleFailure(error: unknown) {
  const native = error as { code?: FailureKind; data?: { httpStatus?: number; businessCode?: number; renewalStage?: RenewalStage; nativeStep?: keyof typeof nativeSteps; nativeReason?: keyof typeof nativeReasons } } | null;
  const kind = native?.code;
  if (!kind || !Object.hasOwn(failureLabels, kind)) return error;
  const { httpStatus, businessCode, renewalStage, nativeStep, nativeReason } = native.data ?? {};
  const failure = kind === 'auth' ? new CloudSessionExpired(httpStatus, businessCode)
    : kind === 'vehicleAuth' ? new CloudVehicleAuthRejected(httpStatus, businessCode)
    : kind === 'signature' ? new CloudSignatureRejected(httpStatus, businessCode)
    : kind === 'rate' ? new CloudRateLimited(httpStatus, businessCode) : new ServiceFailure(kind, httpStatus, businessCode);
  if (nativeStep && Object.hasOwn(nativeSteps, nativeStep)) failure.nativeStep = nativeStep;
  if (nativeReason && Object.hasOwn(nativeReasons, nativeReason)) failure.nativeReason = nativeReason;
  if (renewalStage === 'account' || renewalStage === 'exchange') failure.renewalStage = renewalStage;
  return failure;
}
export class CarPictureOnly extends Error {
  readonly picture: PictureManifest;
  constructor(picture: PictureManifest) { super('零跑云本次仅提供 2D 外观。'); this.picture = picture; }
}
export class CarModelNotProvided extends Error {
  constructor() { super('零跑云暂未提供车模素材。'); }
}
type PictureManifest = { urls: string[]; carType?: string; year?: number };

function checkPictureVin(expected: string, ...payloads: Record<string, unknown>[]) {
  for (const { vin } of payloads) {
    if (typeof vin === 'string' && vin.trim() && vin.trim().toUpperCase() !== expected.toUpperCase()) throw new ServiceFailure('mismatch');
  }
}
export class RemoteDeliveryUnknown extends Error {}
const remoteTimeout = 6_000;
function requireCloudResponse(response: Record<string, unknown>, signedVehicleRead = false) {
  const code = Number(response.code ?? response.result ?? response._status);
  const status = Number(response._status) || undefined;
  const business = Number(response.code ?? response.result);
  const safeCode = Number.isSafeInteger(business) && Math.abs(business) <= 999999999 ? business : undefined;
  if (status === 401 || cloudAuthErrors.has(code)) {
    throw signedVehicleRead ? new CloudVehicleAuthRejected(status, safeCode) : new CloudSessionExpired(status, safeCode);
  }
  if (vehicleRateLimited(response)) throw new CloudRateLimited(status, safeCode);
  if (status === 403 || code === 403) throw new ServiceFailure('forbidden', status, safeCode);
  if (status && (status < 200 || status >= 300)) throw new ServiceFailure('service', status, safeCode);
  if (response._raw) throw new ServiceFailure('response', status);
  if (signedVehicleRead && cloudSignatureErrors.has(code)) throw new CloudSignatureRejected(status, safeCode);
  if (Number.isFinite(code) && code !== 0 && code !== 200) throw new ServiceFailure('service', status, safeCode);
}
function permissionCodes(value: unknown): string[] {
  const codes = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  return codes.flatMap(code => ['number', 'string'].includes(typeof code) && String(code).trim() ? [String(code).trim()] : []);
}

function sharedGrants(raw: Record<string, unknown>) {
  // The current sharing UI uses module codes. Command IDs in rightList are a separate catalog.
  if (typeof raw.moduleRights === 'string' || Array.isArray(raw.moduleRights)) {
    const modules = new Set(permissionCodes(raw.moduleRights));
    return { control: modules.has('200'), location: modules.has('300'), mileage: modules.has('400') };
  }
  const commands = new Set(permissionCodes(raw.rightList));
  const views = new Set(permissionCodes(raw.viewPermissionList ?? raw.carPermissionList ?? raw.permissionList));
  return {
    control: ['120', '130', String(preheatCommandId), '170', '190', String(chargeControlId.unlockChargeConnector), String(chargeControlId.stopCharge),
      String(windowCommandId), '240', '301', '320', '360', '361', '370', '440', '480'].some(code => commands.has(code)),
    location: views.has('310'),
    mileage: views.has('305'),
  };
}

export interface LiveVehicles {
  vehicles: Vehicle[];
  account: AccountLogin;
  car: CarLogin;
  deviceId: string;
}

function accountHeaders(deviceId: string): Record<string, string> {
  return {
    APPPlatform: 'Android',
    APPVersion: APP_VERSION,
    'C-VERSIONS': 'APP',
    'Content-Type': 'application/json;charset=UTF-8',
    APPImei: deviceId,
  };
}

export async function sendSmsCode(phone: string, deviceId = randomDeviceId()): Promise<void> {
  phone = phone.replace(/\D/g, '');
  const url = ACCOUNT_BASE + '/applogin/compliance/sendmessagecode?phoneNo=' + encodeURIComponent(rsaEncryptPhone(phone));
  const res = await requestJson('GET', url, { headers: accountHeaders(deviceId), timeoutMs: 20000 });
  requireCloudResponse(res);
  const code = Number(res.code);
  if (!Number.isFinite(code) || (code !== 0 && code !== 200)) throw new Error('验证码发送失败。');
}

export async function loginWithSms(phone: string, smsCode: string, deviceId = randomDeviceId()): Promise<AccountLogin> {
  phone = phone.replace(/\D/g, '');
  smsCode = smsCode.trim();
  const accountNumber = rsaEncryptPhone(phone);
  const query = new URLSearchParams({
    phoneNoCiphertext: accountNumber,
    smsCode,
    os: 'android',
    pageUrl: '精选',
    deviceID: deviceId,
  });
  const res = await requestJson('POST', ACCOUNT_BASE + '/applogin/check_login_with_phone?' + query.toString(), {
    headers: accountHeaders(deviceId), timeoutMs: 20000,
  });
  requireCloudResponse(res);
  const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
  const vo = ['appLoginVO', 'appOneLoginVO', 'appOtherLoginVO']
    .map((k) => data[k]).find((x) => x && typeof x === 'object') as Record<string, unknown> | undefined
    ?? (data.token ? data : undefined);
  const token = String(vo?.token || vo?.accessToken || '');
  const userId = String(vo?.accountId || vo?.userId || vo?.id || '');
  if (!token || !userId) throw new ServiceFailure('response', Number(res._status) || undefined);
  const ttl = Number(vo?.tokenExpired || vo?.expiresIn || 21600);
  return {
    token, userId, refreshToken: vo?.refreshToken ? String(vo.refreshToken) : undefined, accountNumber, maskedPhone: maskPhone(phone),
    expiresAt: Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 21600) * 1000,
  };
}

export async function refreshAccountToken(account: AccountLogin, deviceId: string): Promise<AccountLogin> {
  if (!account.refreshToken || !account.accountNumber) throw new CloudSessionExpired();
  const timespan = String(Date.now());
  const nonce = String(Math.floor(1000000 + Math.random() * 8999999));
  const values: Record<string, string> = {
    accountId: account.userId,
    accountNumber: account.accountNumber,
    deviceID: deviceId,
    nonce,
    refreshtoken: account.refreshToken,
    timespan,
  };
  const signStr = md5(Object.keys(values).sort().map((k) => values[k]!).join('')).slice(8, 24);
  const query = new URLSearchParams({
    timespan, nonce, deviceID: deviceId, accountId: account.userId,
    accountNumber: account.accountNumber, signStr,
  });
  const res = await requestJson('GET', ACCOUNT_BASE + '/appuseroperate/getnewtoken?' + query.toString(), {
    headers: { ...accountHeaders(deviceId), 'XFX-CDN-CROSS-REFRESH-NODE': account.refreshToken },
    timeoutMs: 20000,
  });
  if (Number(res._status) === 200 && Number(res.code ?? res.result) === 45) throw new CloudSessionExpired(200, 45);
  requireCloudResponse(res);
  const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
  const token = String(data.token || '');
  if (!token) throw new Error('续期响应缺少 token');
  const ttl = Number(data.tokenExpired || 21600);
  return { ...account, token, refreshToken: data.refreshToken ? String(data.refreshToken) : account.refreshToken, expiresAt: Date.now() + (Number.isFinite(ttl) && ttl > 0 ? ttl : 21600) * 1000 };
}

export async function exchangeCarToken(account: AccountLogin, deviceId: string, previousServiceUserId?: string): Promise<CarLogin> {
  if (!account.userId) throw new Error('账号登录响应缺少 accountId');
  const timestamp = String(Date.now());
  const core: Record<string, string> = {
    acceptLanguage: LANGUAGE,
    channel: '1',
    deviceType: 'android',
    source: 'leapmotor',
    timestamp,
    version: APP_VERSION,
    nonce: String(Math.floor(1000000 + Math.random() * 8999999)),
  };
  const body = { identifier: account.userId, security: account.token, identifierType: '1' };
  const merged = { ...core, ...body };
  const variants: Array<{ sign: string | null }> = [
    { sign: (await sha256Hex(sortAndConcat(merged))).toUpperCase() },
    { sign: await sha256Hex(sortAndConcat(merged)) },
    { sign: null },
  ];
  let last: Record<string, unknown> = {};
  for (const variant of variants) {
    const headers: Record<string, string> = {
      ...core,
      'x-region': REGION,
      'x-subversion': APP_SUBVERSION,
      'x-api-signature-version': '2.0',
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (variant.sign) { headers.sign = variant.sign; headers.digest = variant.sign; }
    const res = await requestJson('POST', GLOBAL_HOST + '/base/base-user/account/v1/login', {
      headers, body: JSON.stringify(body), timeoutMs: 20000,
    });
    last = res;
    if (cloudSignatureErrors.has(Number(res.code ?? res.result)) && Number(res._status) === 200 && !vehicleRateLimited(res)) continue;
    requireCloudResponse(res);
    const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const accessToken = String(data.accessToken || '');
    if (accessToken) {
      const signParam = (data.signParam && typeof data.signParam === 'object' ? data.signParam : {}) as { r2?: string; r3?: string };
      const hkdfKeyHex = deriveHkdfKeyHex(accessToken, signParam);
      if (!hkdfKeyHex) throw new ServiceFailure('response', Number(res._status));
      const reportedUserId = String(data.accountId ?? '').trim();
      const userId = reportedUserId || previousServiceUserId?.trim() || undefined;
      observeRead(account.userId, undefined, () => ({ operation: 'vehicle-identity',
        source: reportedUserId ? 'response' : userId ? 'retained' : 'login-default',
        matchesLogin: (userId || account.userId) === account.userId,
        ...(previousServiceUserId !== undefined && { changed: (userId || account.userId) !== (previousServiceUserId || account.userId) }),
      }));
      return {
        accessToken,
        userId,
        refreshToken: data.refreshToken ? String(data.refreshToken) : undefined,
        hkdfKeyHex,
        expiresAt: vehicleJwtExpiry(accessToken) || expiryTimestamp(data.tokenExpireTime, Date.now()),
      };
    }
    throw new ServiceFailure('response', Number(res._status));
  }
  requireCloudResponse(last, true);
  throw new Error('车端登录暂不可用。');
}

// Preserve a renewed account immediately, even if the subsequent vehicle exchange fails.
export async function renewVehicleCredentials(session: Pick<LiveVehicles, 'account' | 'car' | 'deviceId'>,
  saveAccount: (next: AccountLogin) => Promise<boolean>, forceAccount = false) {
  let { account } = session;
  const { deviceId, car } = session;
  const atStage = async <T>(stage: RenewalStage, request: Promise<T>) => {
    try {
      const value = await request;
      observeRead(account.userId, undefined, () => ({ operation: 'credential-renewal', source: 'web', stage, result: 'ok' }));
      return value;
    }
    catch (error) {
      let failure = error instanceof ServiceFailure ? error : new ServiceFailure(failureFacts(error).kind);
      if (stage === 'exchange' && error instanceof CloudSessionExpired) {
        failure = new CloudVehicleAuthRejected(error.httpStatus, error.businessCode);
      }
      failure.renewalStage = stage;
      observeRead(account.userId, undefined, () => ({ operation: 'credential-renewal', source: 'web', ...failureFacts(failure) }));
      throw failure;
    }
  };
  const refresh = () => atStage('account', refreshAccountToken(account, deviceId));
  const exchange = () => atStage('exchange', exchangeCarToken(account, deviceId, car.userId));
  const refreshDue = forceAccount || account.expiresAt <= Date.now() + 60_000;
  let refreshError: unknown;
  if (refreshDue) {
    let next: AccountLogin | undefined;
    try { next = await refresh(); }
    catch (error) {
      if (error instanceof CloudRateLimited) throw error;
      refreshError = error;
    }
    if (next) {
      if (!await saveAccount(next)) return null;
      account = next;
    }
  }
  try { return await exchange(); }
  catch (error) {
    if (!(error instanceof CloudVehicleAuthRejected)) throw error;
    if (refreshDue) throw refreshError ?? error;
    account = await refresh();
    if (!await saveAccount(account)) return null;
    return exchange();
  }
}

async function signedHeaders(car: CarLogin, userId: string, deviceId: string, payload: Record<string, unknown>, vin?: string, carType?: string): Promise<Record<string, string>> {
  const signed: Record<string, string> = {
    acceptLanguage: LANGUAGE,
    channel: '1',
    deviceType: 'android',
    source: 'leapmotor',
    timestamp: String(Date.now()),
    version: APP_VERSION,
    deviceId,
  };
  const sign = await hmacSha256Hex(car.hkdfKeyHex, sortAndConcat({ ...payload, ...signed }));
  return {
    ...signed,
    'x-region': REGION,
    'x-subversion': APP_SUBVERSION,
    'x-api-signature-version': '2.0',
    token: car.accessToken,
    userId,
    ...(vin ? { carvin: vin } : {}),
    ...(carType ? { cartype: carType } : {}),
    sign,
    digest: sign,
    'Content-Type': 'application/x-www-form-urlencoded',
  };
}

function dailyMileage(data: Record<string, unknown>) {
  return Array.isArray(data.detail) ? data.detail.flatMap(item => {
    const row = record(item);
    const day = String(row.day ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return [];
    const km = num(row.accumulatedMileage);
    return [{ day, km: km !== null && km >= 0 ? km : null }];
  }) : [];
}

function num(v: unknown): number | null {
  return numberOf(v);
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function rawNum(raw: Record<string, unknown>, id: string): number | null {
  return num(raw[id]);
}

function binarySignal(reading: unknown) {
  if (typeof reading === 'boolean') return reading;
  const value = num(reading);
  return value === 0 ? false : value === 1 ? true : null;
}

function heatingSwitch(raw: Record<string, unknown>, id: string): boolean | null {
  const reading = raw[id];
  if (typeof reading === 'boolean') return reading;
  const value = rawNum(raw, id);
  return value === 0 ? false : value === 1 || value === 2 ? true : null;
}

function climateSetpoint(raw: Record<string, unknown>) {
  for (const id of ['2183', '2184']) {
    const degrees = rawNum(raw, id);
    if (degrees !== null && degrees >= 16 && degrees <= 32) return degrees;
  }
  return null;
}

function mapVehicle(raw: Record<string, unknown>): Vehicle {
  const type = String(raw.carType || raw.carTypeCode || raw.series || '');
  const abilities = raw.abilities ?? raw.ability ?? raw.carPer;
  const layout = num(raw.seatLayout);
  return {
    id: String(raw.carId || raw.id || raw.vin || ''),
    vin: String(raw.vin || raw.carVin || raw.carvin || ''),
    nickname: String(raw.nickName || raw.vinNickname || raw.name || '我的零跑'),
    model: String(raw.seriesName || type || '零跑'),
    carType: String(raw.carType || raw.carTypeCode || '').trim().toUpperCase() || undefined,
    abilities: abilities == null ? undefined : permissionCodes(abilities),
    abilitySource: raw.abilities != null || raw.ability != null ? 'abilities' : 'legacy',
    seatLayout: layout != null && Number.isInteger(layout) ? layout : undefined, hvac: cabinLimits(raw.funcConfig),
    commandRights: raw.rightList == null ? undefined : permissionCodes(raw.rightList),
    year: modelYear(raw.year, raw.vehicleYear, raw.carYear, type) ?? 0,
    declaredPowertrain: namedPowertrain(type + ' ' + String(raw.seriesName ?? '')),
    source: 'live',
  };
}

function vehicleRequestType(vehicle?: Vehicle) {
  return vehicle?.carType ?? (vehicle?.model?.trim().toUpperCase() === 'T03' ? 'T03' : undefined);
}

export function mapState(vehicleId: string, vin: string, payload: Record<string, unknown>, t03: boolean): CarState {
  const data = record(payload.data);
  const signalMap = record(data.signalMap);
  const signal = record(data.signal);
  const source = Object.keys(signalMap).length ? signalMap : t03 ? (Object.keys(signal).length ? signal : data) : signalMap;
  if ([data.vin, source.vin].some(value => value && String(value).trim().toUpperCase() !== vin.toUpperCase())) {
    throw new ServiceFailure('mismatch');
  }
  const raw = t03 ? normalizeT03(source) : source;
  const mirrorLeft = heatingSwitch(raw, '49'), mirrorRight = heatingSwitch(raw, '50');
  const soc = socPercent(rawNum(raw, '100003')) ?? socPercent(rawNum(raw, '1204'));
  const ranges = powertrainRanges(raw);
  const range = displayedRange(ranges.evidence ? 'reev' : 'bev', ranges);
  const fuel = rawNum(raw, '3235');
  const speed = rawNum(raw, '1319');
  const acMode = rawNum(raw, '3713');
  const gear = rawNum(raw, '1010');
  const windowFlags = ['1693', '1694', '1695', '1696'].map(id => {
    if (typeof raw[id] === 'boolean') return raw[id];
    const value = rawNum(raw, id);
    return value !== null && value >= 0 ? value > 0 : null;
  });
  const windowPercent = ['644', '865', '645', '866'].map((id, index) => {
    const value = rawNum(raw, id);
    const flag = windowFlags[index];
    return value !== null && value >= 0 && value <= 100 && (flag === null || flag === (value > 0)) ? value : null;
  });
  const windows = windowFlags.map((flag, index) => flag ?? (windowPercent[index] === null ? null : windowPercent[index] > 0));
  if (!(t03 ? hasT03Telemetry(raw) : Object.keys(raw).some(key => /^\d+$/.test(key)))) throw new ServiceFailure('empty');
  const tirePressureKpa = ['2646', '2653', '2660', '2667'].map(id => rawNum(raw, id));
  const plug = binarySignal(raw['47']);
  const connection = rawNum(raw, '1149');
  const voltage = rawNum(raw, '1177');
  const current = rawNum(raw, '1178');
  const dc = binarySignal(raw['1197']);
  const chargeConnectorLocked = binarySignal(raw['94']);
  const chargePower = voltage !== null && current !== null && voltage > 0 ? Math.abs(voltage * current) / 1000 : null;
  const isDriving = gear === 1 || gear === 3 || (speed !== null && speed > 0);
  const stationaryGear = gear === 0 || gear === 2;
  const parked = !isDriving && (stationaryGear || speed === 0);
  const connected = plug === true || dc === true || chargeConnectorLocked === true || connection === 6 ||
    (connection !== null && connection >= 1 && connection <= 4);
  const charging = !isDriving && (connection === 1 || parked && connection === null && connected && chargePower !== null && chargePower > 0 && chargePower <= 400)
    ? 'charging' as const
    : (!isDriving && connected ? connection === 2 ? 'done' as const : 'plugged' as const : 'unplugged' as const);
  const trunk = rawNum(raw, '1281');
  const sunshade = rawNum(raw, '1724');
  const latitude = rawNum(raw, '3') ?? rawNum(raw, '3725') ?? rawNum(raw, '2190');
  const longitude = rawNum(raw, '2') ?? rawNum(raw, '3724') ?? rawNum(raw, '2191');
  const timestamp = t03 ? t03Timestamp : vehicleTimestamp;
  const reportedAt = timestamp(raw.sts) ?? timestamp(data.sts);
  const updated = timestamp(data.collectTimeMs) ?? timestamp(data.collectTime)
    ?? (t03 ? timestamp(source.collectTimeMs) ?? timestamp(source.collectTime) : null) ?? reportedAt ?? 0;
  return {
    vehicleId,
    updatedAt: updated, reportedAt,
    ...(t03 && raw.sts == null && data.sts == null && updated > 0 ? { recordingFallbackAt: updated } : {}),
    freshness: !updated ? 'unknown' : Date.now() - updated > 30 * 60_000 ? 'stale' : 'fresh',
    soc, rangeKm: range.km, rangeReadings: ranges,
    fuelPercent: fuel,
    fuelRangeKm: ranges.fuel,
    sentry: binarySignal(raw['3636']),
    locked: binarySignal(raw['1298']),
    trunkOpen: trunk == null ? null : trunk === 1,
    // 不再要求 4 个信号齐全，避免单车缺报某一路车窗信号时首页车窗按钮永久置灰。
    windowOpen: deriveWindowOpen(windows),
    windowPercent,
    sunshadeOpen: sunshade === null || sunshade < 0 || sunshade > 100 ? null : sunshade > 0,
    sunshadePercent: sunshade,
    insideTempC: rawNum(raw, '1349'),
    batteryMinTempC: rawNum(raw, '1182'),
    batteryHeating: raw['1186'] === true || rawNum(raw, '1186') === 1,
    outsideTempC: null,
    tirePressureKpa,
    charging: [plug, connection, dc, chargeConnectorLocked].every(x => x === null) ? 'unknown' : charging,
    chargingPowerKw: charging === 'charging' && chargePower !== null && chargePower > 0 && chargePower <= 400 ? chargePower : null,
    chargeType: dc === true ? 'dc' : plug === true ? 'ac' : undefined,
    chargeStatusCode: connection, chargeConnectorLocked,
    remainingChargeMinutes: rawNum(raw, '1200'),
    healthCharging: rawNum(raw, '48') === null ? null : rawNum(raw, '48') === 1,
    climateOn: rawNum(raw, '1938') === null ? null : rawNum(raw, '1938') === 1,
    climateMode: acMode === 1 ? 'cool' : acMode === 3 ? 'heat' : acMode === 4 ? 'vent' : null,
    climateTempC: climateSetpoint(raw), climateFan: rawNum(raw, '1941'),
    ...readCabin(raw, data),
    seatHeat: rawNum(raw, '2100'), seatVent: rawNum(raw, '2101'),
    steeringHeat: heatingSwitch(raw, '1816'),
    mirrorHeat: mirrorLeft === true || mirrorRight === true ? true : mirrorLeft === false && mirrorRight === false ? false : null,
    isDriving: isDriving || parked ? isDriving : null, parked, stationaryGear, gear, ready: rawNum(raw, '1258') === 1,
    odometer: rawNum(raw, '1318'),
    speedKmh: speed,
    latitude: latitude !== null && Math.abs(latitude) <= 90 ? latitude : null,
    longitude: longitude !== null && Math.abs(longitude) <= 180 ? longitude : null,
  };
}

export class LiveVehicleClient implements VehicleClient {
  private readonly vehiclesById = new Map<string, Vehicle>();
  private readonly standardT03 = new Set<string>();
  private readonly stateRoutes = new Map<string, { base: string; form: boolean; expires: number }>();
  private readonly stateProbeAfter = new Map<string, number>();
  private readonly appointmentRoutes = new Map<string, { base: string; expires: number }>();
  private readonly commandResultRoutes = new Map<string, { kind: 'owner' | 'regional'; base: string; expires: number }>();
  private readonly pinIdentities = new Map<string, string>();
  private readonly pictureIdentities = new Map<string, string>();
  constructor(private readonly car: CarLogin, private readonly account: AccountLogin, private readonly deviceId: string, vehicles: Vehicle[] = [],
    private readonly readIdentity?: (vin: string) => Promise<StateIdentity>) {
    for (const vehicle of vehicles) this.vehiclesById.set(vehicle.id, vehicle);
  }

  beginReadDiagnostics(vin: string) {
    return startReadTrace(this.account.userId, vin);
  }

  async diagnosticRegion(vin: string, carType?: string) {
    const origin = await this.assignedVehicleOrigin(vin, carType, 8000);
    return { result: origin === CAR_BASE ? '分配到默认车况服务' : '分配到其他车况服务' };
  }

  private get vehicleUserId() { return this.car.userId || this.account.userId; }
  get vehicleIdentityMatchesLogin() { return this.vehicleUserId === this.account.userId; }

  private async tryRequestIdentity<T>(request: (userId: string) => Promise<T>, preferred = this.account.userId,
    onSignatureFallback?: (error: ServiceFailure, userId: string) => void): Promise<T> {
    try { return await request(preferred); }
    catch (error) {
      const alternate = preferred === this.account.userId ? this.vehicleUserId : this.account.userId;
      if (alternate === preferred || !vehicleSignatureRejected(error)) throw error;
      onSignatureFallback?.(error, alternate);
      return request(alternate);
    }
  }

  async getVehicles(timeoutMs = 20_000): Promise<Vehicle[]> {
    const headers = await signedHeaders(this.car, this.account.userId, this.deviceId, {});
    const res = await requestJson('GET', GLOBAL_BASE + 'v1/vehicle/list', { headers, timeoutMs });
    const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const items: Vehicle[] = [];
    requireCloudResponse(res, true);
    for (const key of ['sharedcars', 'bindcars', 'cars', 'list', 'vehicleList']) {
      const list = data[key];
      if (Array.isArray(list)) for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const vehicle = mapVehicle(raw);
        if (!vehicle.id || !vehicle.vin) continue;
        observeRead(this.account.userId, vehicle.vin, () => ({
          operation: 'vehicle-list-row', group: key, carType: modelField(raw.carType),
          carTypeCode: modelField(raw.carTypeCode), series: modelField(raw.series), seriesName: modelField(raw.seriesName),
        }));
        const existing = items.findIndex(item => item.id === vehicle.id || item.vin.toUpperCase() === vehicle.vin.toUpperCase());
        if (existing !== -1) {
          if (key === 'bindcars' && items[existing].shared) items[existing] = { ...vehicle, id: items[existing].id, shared: false, boundOwner: true };
          continue;
        }
        items.push({ ...vehicle, boundOwner: key === 'bindcars', shared: key === 'sharedcars',
          ...(key === 'sharedcars' ? { grants: sharedGrants(raw), shareExpiresAt: shareExpiry(raw) } : {}) });
      }
    }
    const vehicles = items;
    this.vehiclesById.clear();
    for (const vehicle of vehicles) this.vehiclesById.set(vehicle.id, vehicle);
    return vehicles;
  }

  private async resolveVin(vehicleId: string): Promise<string> {
    if (!this.vehiclesById.has(vehicleId)) {
      try { await this.getVehicles(); }
      catch (error) { if (vehicleCredentialsRejected(error) || error instanceof CloudRateLimited) throw error; }
    }
    return this.vehiclesById.get(vehicleId)?.vin ?? vehicleId;
  }

  private async carGet(path: string, params: Record<string, string>, vin: string, allowEmpty = false, timeoutMs = 20_000, carType?: string, base = CAR_BASE,
    userId?: string): Promise<Record<string, unknown>> {
    const query = new URLSearchParams(params).toString();
    const read = async (identity: string) => {
      const headers = await signedHeaders(this.car, identity, this.deviceId, params, vin, carType);
      const response = await requestJson('GET', base + '/carownerservice/' + path + '?' + query, { headers, timeoutMs });
      const status = Number(response._status);
      const empty = status >= 200 && status < 300 && !response._raw &&
        (Number(response.code ?? response.result) === 100 || /未找到数据|no data/i.test(String(response.message ?? '')));
      if (!allowEmpty || !empty) requireCloudResponse(response);
      return response;
    };
    return userId === undefined ? this.tryRequestIdentity(read) : read(userId);
  }

  async getState(vehicleId: string, timeoutMs = 20_000, afterCredentialRenewal = false): Promise<CarState> {
    const vin = await this.resolveVin(vehicleId);
    const vehicle = this.vehiclesById.get(vehicleId);
    const carType = vehicleRequestType(vehicle);
    const t03 = carType === 'T03';
    const payload = { vin };
    const identity = this.readIdentity ? await this.readIdentity(vin) : defaultStateIdentity;
    const userId = identity === 'vehicle' ? this.vehicleUserId : this.account.userId;
    const routeKey = JSON.stringify([vin, identity]);
    const read = async (base: string, form: boolean, path: 'default' | 'cached' | 'assigned') => {
      const headers = await signedHeaders(this.car, userId, this.deviceId, payload, vin, t03 ? 'T03' : carType);
      const request = { path, gateway: base === CAR_BASE ? 'default' : 'regional',
        encoding: form ? 'form' : 'json', headerModel: modelField(headers.cartype),
        identity, identityMatchesLogin: userId === this.account.userId, afterCredentialRenewal };
      const started = Date.now();
      try {
        const reply = await requestJson('POST', base + '/app/app-signal-service/signal/info/query', {
          headers: { ...headers, 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
          body: form ? new URLSearchParams(payload).toString() : JSON.stringify(payload), timeoutMs,
        });
        observeRead(this.account.userId, vin, () => ({ operation: 'vehicle-state', ...request,
          durationMs: Date.now() - started, ...responseShape(reply, vin) }));
        return reply;
      } catch (error) {
        observeRead(this.account.userId, vin, () => ({ operation: 'vehicle-state', ...request,
          durationMs: Date.now() - started, ...transportFacts(error) }));
        throw error;
      }
    };
    const parse = (response: Record<string, unknown>) => {
      requireCloudResponse(response, true);
      return mapState(vehicleId, vin, response, t03);
    };
    const canTryRoute = (error: unknown): error is ServiceFailure => error instanceof ServiceFailure &&
      (error.kind === 'empty' || error.kind === 'service' && (error.businessCode === 100 || error.httpStatus === 404));
    const cached = this.stateRoutes.get(routeKey);
    if (cached && cached.expires > Date.now()) {
      try { return parse(await read(cached.base, cached.form, 'cached')); }
      catch (error) {
        if (!canTryRoute(error) && !(t03 && afterCredentialRenewal && error instanceof CloudSignatureRejected)) throw error;
        this.stateRoutes.delete(routeKey);
        this.stateProbeAfter.delete(routeKey);
      }
    }
    try {
      const state = parse(await read(CAR_BASE, true, 'default'));
      if (t03) this.standardT03.add(routeKey);
      return state;
    } catch (error) {
      const retrySignature = t03 && afterCredentialRenewal && error instanceof CloudSignatureRejected;
      if (!retrySignature && (!canTryRoute(error) || this.standardT03.has(routeKey) && error.httpStatus !== 404)) throw error;
      if (Date.now() < (this.stateProbeAfter.get(routeKey) ?? 0)) throw error;
      const expires = Date.now() + 3_600_000;
      const headers = await signedHeaders(this.car, this.account.userId, this.deviceId, payload, vin, t03 ? 'T03' : carType);
      const route = await requestJson('GET', GLOBAL_BASE + 'v1/vehicle/getCarRoute?' + new URLSearchParams(payload), { headers, timeoutMs });
      observeRead(this.account.userId, vin, () => ({ operation: 'region-discovery', ...responseShape(route, vin) }));
      requireCloudResponse(route, true);
      const data = record(route.data);
      const base = vehicleServiceOrigin(data.appRegion);
      if (!base || (data.vin && String(data.vin).trim().toUpperCase() !== vin.toUpperCase())) throw error;
      for (const form of t03 && base !== CAR_BASE ? [false, true] : [false]) {
        const reply = await read(base, form, 'assigned');
        try {
          const state = parse(reply);
          this.stateRoutes.set(routeKey, { base, form, expires });
          return state;
        } catch (probeError) {
          if (!canTryRoute(probeError)) throw probeError;
        }
      }
      this.stateProbeAfter.set(routeKey, expires);
      throw error;
    }
  }

  private pictureCarType(vehicleId: string) {
    const vehicle = this.vehiclesById.get(vehicleId);
    return vehicle?.carType || diagnosticFamily(vehicle?.model);
  }

  async getCarPictures(vehicleId: string): Promise<string[]> {
    const vin = await this.resolveVin(vehicleId);
    const res = await this.carGet('v3/api/carpicture/key', { vin }, vin, true, undefined, this.pictureCarType(vehicleId));
    const data = record(res.data);
    checkPictureVin(vin, data, res);
    return pictureUrls(data, res);
  }

  private async getChargePlan(vehicleId: string, timeoutMs = 20_000) {
    const vin = await this.resolveVin(vehicleId);
    const res = await this.carGet('v3/api/vehicleinfo/commonConfig', { vin }, vin, false, timeoutMs, this.vehiclesById.get(vehicleId)?.carType);
    return record(record(record(res.data).config)['3']);
  }

  async getChargingConfig(vehicleId: string) {
    const c = await this.getChargePlan(vehicleId);
    const time = (value: unknown) => typeof value === 'string' && /^\d\d:\d\d/.test(value) ? value.slice(0, 5) : '';
    const enabled = num(c.isEnable), limit = num(c.percent);
    return { percent: limit !== null && limit >= 50 && limit <= 100 ? limit : null,
      beginTime: time(c.beginTime), endTime: time(c.endTime), enabled: enabled === null ? null : enabled === 1,
      days: chargeRepeatDays(num(c.circulation), c.cycles) };
  }

  private async readPreheatControls(vehicle: Vehicle, timeoutMs: number) {
    if (!allowsPreheat(vehicle) || vehicle.shared && !vehicle.grants?.control) {
      throw new RemoteCommandError('当前车辆没有授予电池预热预约权限。');
    }
    return readPreheatEntries(await this.readAppointment(vehicle, preheatCommandId, timeoutMs));
  }

  private async appointmentOrigin(vehicle: Vehicle, timeoutMs: number) {
    const { vin, carType } = vehicle;
    let route = this.appointmentRoutes.get(vin);
    if (!route || route.expires <= Date.now()) {
      const params = { vin };
      const headers = await signedHeaders(this.car, this.account.userId, this.deviceId, params, vin, carType);
      const response = await requestJson('GET', GLOBAL_BASE + 'v1/vehicle/getCarRoute?' + new URLSearchParams(params), { headers, timeoutMs });
      requireCloudResponse(response);
      const data = record(response.data);
      const base = vehicleServiceOrigin(data.appCenter);
      if (!base || data.vin && String(data.vin).trim().toUpperCase() !== vin.toUpperCase()) {
        throw new RemoteCommandError('车辆的预约服务暂不可用。');
      }
      route = { base, expires: Date.now() + 300_000 };
      this.appointmentRoutes.set(vin, route);
    }
    return route.base;
  }

  private async readAppointment(vehicle: Vehicle, id: number, timeoutMs: number) {
    const { vin, carType } = vehicle;
    const base = await this.appointmentOrigin(vehicle, timeoutMs);
    const params = { carvin: vin, cmdid: String(id), timespan: String(Date.now()),
      nonce: String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000), deviceID: this.deviceId };
    const signStr = md5(sortAndConcat({ ...params, token: this.account.token })).slice(8, 24);
    const query = { ...params, signStr };
    const res = await this.tryRequestIdentity(async userId => {
      const headers = await signedHeaders(this.car, userId, this.deviceId, query, vin, carType);
      const response = await requestJson('GET', base + '/carownerservice/v3/api/appremotectl/getappointment?' + new URLSearchParams(query), { headers, timeoutMs });
      const code = num(response.code ?? response.result);
      if (code !== null && cloudSignatureErrors.has(code)) throw new CloudSignatureRejected(num(response._status) ?? undefined, code);
      return response;
    });
    const code = num(res.code ?? res.result);
    if (cloudAuthErrors.has(code ?? num(res._status) ?? 0)) throw new CloudSessionExpired();
    if (code !== 0 || Number(res._status) >= 400 || res._raw) throw new RemoteCommandError(id === 361 ? '暂时无法读取预约备车。' : '暂时无法读取电池预热预约。');
    return res.data;
  }

  async getPreparationSchedules(vehicleId: string, timeoutMs = 20_000) {
    const vehicle = this.vehiclesById.get(vehicleId) ?? (await this.getVehicles()).find(item => item.id === vehicleId);
    if (!vehicle || !permitsCommand(vehicle, 361) || vehicle.shared && !vehicle.grants?.control) {
      throw new RemoteCommandError('预约备车未授权。');
    }
    return readPreparationPlans(await this.readAppointment(vehicle, 361, timeoutMs));
  }

  async getPreheatSchedules(vehicleId: string, timeoutMs = 20_000) {
    const vehicle = this.vehiclesById.get(vehicleId) ?? (await this.getVehicles()).find(item => item.id === vehicleId);
    if (!vehicle) throw new RemoteCommandError('没有找到当前车辆的预热预约。');
    return (await this.readPreheatControls(vehicle, timeoutMs)).map(entry => entry.plan);
  }

  async get3DInfo(vehicleId: string): Promise<{ modelType: number; previewUrl: string | null }> {
    const { data, picture } = await this.get3DManifest(vehicleId);
    return { modelType: Number(data.modelType || 0), previewUrl: picture.urls[0] ?? null };
  }

  async getPictureManifest(vehicleId: string) {
    return (await this.get3DManifest(vehicleId, undefined, 'picture')).picture;
  }

  async get3DManifest(vehicleId: string, trace?: ModelTrace, purpose: 'model' | 'picture' = 'model') {
    trace?.('key');
    const vin = await this.resolveVin(vehicleId);
    const carType = this.pictureCarType(vehicleId);
    const endpoint = 'v3/api/carpicture/3d/key';
    const manifest = async (params: Record<string, string>, userId: string) => {
      const response = await this.carGet(endpoint, params, vin, true, undefined, carType, CAR_BASE, userId).catch(error => {
        if (vehicleSignatureRejected(error)) {
          throw new CloudSignatureRejected(error.httpStatus, error.businessCode);
        }
        throw error;
      });
      const nested = record(response.data);
      const data = Object.keys(nested).length ? nested : response;
      checkPictureVin(vin, nested, response);
      const model = record(data.modelParam);
      const picture: PictureManifest = { urls: pictureUrls(nested, response),
        carType: typeof model.carType === 'string' ? model.carType : undefined, year: modelYear(model.year) };
      const modelType = Number(data.modelType), version = String(data.modelVersion ?? '');
      trace?.('manifest', { httpStatus: num(response._status) ?? undefined, modelType: [1, 2, 3].includes(modelType) ? modelType : undefined,
        modelVersion: /^\d{1,4}(?:\.\d{1,4}){0,3}$/.test(version) ? version : undefined,
        hasH5Key: !!data.h5Key, hasSrcKey: !!data.srcKey, hasCarType: !!model.carType, hasYear: model.year != null && model.year !== '',
        family: diagnosticFamily(model.carType), year: diagnosticYear(model.year),
        identity: userId === this.account.userId ? 'login' : 'vehicle' });
      return { data, picture };
    };
    const read = async (userId: string) => {
      let result = await manifest({ vin, deviceID: this.deviceId, osVersion: '120.0.6099.230' }, userId);
      const { data, picture } = result;
      if (!(purpose === 'picture' && picture.urls.length) &&
          ![data.h5Key, data.srcKey, Object.keys(record(data.modelParam)).length, data.modelType, data.modelVersion].some(Boolean)) {
        trace?.('fallback');
        result = await manifest({ vin }, userId);
        result.picture.urls = [...new Set([...picture.urls, ...result.picture.urls])];
      }
      this.pictureIdentities.set(vin, userId);
      return { ...result, vin, carType, userId };
    };
    return this.tryRequestIdentity(read, this.pictureIdentities.get(vin), (error, userId) => {
      trace?.('alternateIdentity', { ...failureFacts(error), identity: userId === this.account.userId ? 'login' : 'vehicle' });
    });
  }

  async get3DPackages(vehicleId: string, trace?: ModelTrace): Promise<{ h5: ArrayBuffer; src: ArrayBuffer; modelParam: Record<string, unknown> }> {
    const { data, picture, vin, carType, userId } = await this.get3DManifest(vehicleId, trace);
    const h5Key = String(data.h5Key || '');
    const srcKey = String(data.srcKey || '');
    const modelParam = record(data.modelParam);
    const modelType = Number(data.modelType);
    const typeUnspecified = data.modelType == null || data.modelType === '' || modelType === 0;
    const hasPackageKeys = !!(h5Key || srcKey);
    // Some older manifests offer a static image without an explicit model type.
    if (modelType === 2 || typeUnspecified && !hasPackageKeys && picture.urls.length > 0) {
      trace?.('pictureOnly');
      throw new CarPictureOnly(picture);
    }
    if (modelType === 1 || typeUnspecified && !hasPackageKeys && !Object.keys(modelParam).length && !data.modelVersion) {
      trace?.('noModel');
      throw new CarModelNotProvided();
    }
    if (!h5Key || !srcKey || !modelParam.carType || modelParam.year == null || modelParam.year === '') {
      trace?.('unavailable');
      throw new ServiceFailure('response');
    }
    const getZip = async (key: string, kind: 'h5' | 'src'): Promise<ArrayBuffer> => {
      trace?.(kind);
      const params = { vin, key };
      const headers = await signedHeaders(this.car, userId, this.deviceId, params, vin, carType);
      let httpStatus: number | undefined;
      const bytes = await requestBinary(CAR_BASE + '/carownerservice/v3/api/carpicture/key/package?' + new URLSearchParams(params).toString(),
        { headers, timeoutMs: 180000, onStatus: status => { httpStatus = status; } }).catch(error => {
          if (httpStatus) trace?.('received', { httpStatus });
          throw error;
        });
      const head = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength));
      trace?.('received', { httpStatus, bytes: bytes.byteLength,
        format: head[0] === 80 && head[1] === 75 ? 'zip' : head[0] === 31 && head[1] === 139 ? 'gzip' : 'other' });
      return bytes;
    };
    return { h5: await getZip(h5Key, 'h5'), src: await getZip(srcKey, 'src'), modelParam };
  }

  async getParkingPhoto(vehicleId: string): Promise<{ url: string | null; uploadTime: number | null }> {
    const vin = await this.resolveVin(vehicleId);
    const res = await this.carGet('v3/api/chassis/query', { vin }, vin);
    const data = (res.data && typeof res.data === 'object' ? res.data : {}) as Record<string, unknown>;
    const raw = typeof data.fileUrl === 'string' ? data.fileUrl : '';
    return { url: raw ? raw.replace(/^http:/, 'https:') : null, uploadTime: num(data.uploadTime) };
  }

  async getCapabilities(vehicleId: string): Promise<Capability[]> {
    const vehicle = this.vehiclesById.get(vehicleId);
    const cabin = cabinCapabilities(vehicle && { ...vehicle, cabinEvidence: rememberedCabin(cabinMemoryKey(this.account.userId, vehicle.vin)) });
    return [
      { key: 'lock', label: '车门锁', status: cabin.action(110) ? 'available' : 'unavailable' },
      { key: 'windows', label: '车窗', status: cabin.action(windowCommandId) ? 'available' : 'unavailable' },
      { key: 'trunk', label: '后备箱', status: cabin.action(130) ? 'available' : 'unavailable' },
      { key: 'climate', label: '空调', status: cabin.action(170) ? 'available' : 'unavailable' },
      { key: 'seat_heat', label: '座椅加热', status: seats.some(s => cabin.seat(s.position, 'heat').writable) ? 'available' : 'unavailable' },
      { key: 'sentry', label: '哨兵模式', status: sentryAccessIssue(vehicle) ? 'unavailable' : 'available' },
      { key: 'tpms', label: '胎压', status: 'signal_missing' },
    ];
  }

  async verifyOperationPin(vehicleId: string, expectedVin: string, pin: string, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const vehicle = (await this.getVehicles(remoteTimeout)).find(item => item.id === vehicleId && item.vin === expectedVin);
    if (!vehicle) throw new RemoteCommandError('当前账号未授权此车辆。');
    await this.verifyVehiclePin(vehicle, pin, signal, CAR_BASE);
  }

  private async verifyVehiclePin(vehicle: Vehicle, pin: string, signal: AbortSignal, base: string) {
    signal.throwIfAborted();
    const password = await encryptOperationPin(pin, this.car.accessToken);
    const payload = { vin: vehicle.vin, oprpwd: password };
    const key = JSON.stringify([base, vehicle.vin]);
    let response: Record<string, unknown> | undefined;
    const verify = async (userId: string) => {
      response = undefined;
      const headers = await signedHeaders(this.car, userId, this.deviceId, payload, vehicle.vin, vehicleRequestType(vehicle));
      signal.throwIfAborted();
      response = await requestJson('POST', base + '/carownerservice/v3/api/appoperate/verifyoperatepwdnew', {
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload).toString(), timeoutMs: remoteTimeout,
      });
      signal.throwIfAborted();
      this.requireRemoteApproval(response, true);
      this.pinIdentities.set(key, userId);
      return { password, userId };
    };
    try {
      // A signature rejection can switch identities here, before the command is dispatched.
      return await this.tryRequestIdentity(verify, this.pinIdentities.get(key));
    } catch (error) {
      if (!signal.aborted) {
        const status = Number(response?._status);
        const code = Number(response?.code ?? response?.result);
        const facts = response && !(error instanceof ServiceFailure)
          ? new ServiceFailure('service', Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined,
            Number.isSafeInteger(code) && code >= 0 && code <= 999_999_999 ? code : undefined)
          : error;
        rememberFailure(this.account.userId + ':' + vehicle.id, 'control-pin', facts);
      }
      throw error;
    }
  }

  private async bluetoothAddress(vehicle: Vehicle) {
    const { vin } = vehicle;
    const metadata = await this.carGet('v3/api/vehicleinfo/commonConfig', { appVersion: APP_VERSION, osType: 'Android', vin },
      vin, false, 12000, vehicle.carType);
    const data = record(metadata.data);
    if (data.vin != null && data.vin !== vin) throw new BluetoothAddressMismatch('蓝牙设备与当前车辆不匹配。');
    const mac = record(record(data.config)['4']).mac;
    if (typeof mac !== 'string' || !/^(?:[\da-f]{12}|(?:[\da-f]{2}:){5}[\da-f]{2})$/i.test(mac.trim())) {
      throw new RemoteCommandError('零跑云暂未提供本车的蓝牙地址。');
    }
    const address = mac.trim().replaceAll(':', '').toUpperCase();
    if (/^(?:0{12}|F{12})$/.test(address)) throw new RemoteCommandError('零跑云暂未提供本车的蓝牙地址。');
    return address.match(/../g)!.join(':');
  }

  private async syncBluetoothCertificate(vehicle: Vehicle, signal: AbortSignal) {
    const { vin, carType } = vehicle;
    const center = await this.appointmentOrigin(vehicle, 12000);
    const failures: string[] = [];
    let rejected = false;
    // The assigned app center uses account authentication. The public gateway
    // also requires a vehicle signature over the complete signed form.
    for (const gateway of [false, true]) {
      signal.throwIfAborted();
      const issue = bluetoothKeyIssue(vehicle);
      if (issue) throw new RemoteCommandError(issue);
      const nonce = () => String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
      const fields = { vin, timespan: String(Date.now()), deviceID: this.deviceId, nonce: nonce() };
      const signStr = md5(sortAndConcat({ ...fields, token: this.account.token })).slice(8, 24);
      const form = { ...fields, signStr };
      const headers = { ...accountHeaders(this.deviceId), 'Content-Type': 'application/x-www-form-urlencoded',
        'XFX-CDN-VRS': 'v4', 'XFX-CDN-CROSS-NODE': this.account.token };
      if (gateway) {
        // The form nonce takes precedence in the signature. The header nonce is independent.
        Object.assign(headers, await signedHeaders(this.car, this.vehicleUserId, this.deviceId, form, vin, carType),
          { nonce: nonce(), digest: '' });
      }
      signal.throwIfAborted();
      const origin = gateway ? CAR_BASE : center;
      const reply = await requestJson('POST', origin + '/carownerservice/v3/api/bluetoothkey/combine/syncBluetoothKeys', {
        headers, body: new URLSearchParams(form).toString(), timeoutMs: 12000, probe: true,
      });
      signal.throwIfAborted();
      const status = Number(reply._status);
      const codes = [reply.code ?? reply.status, reply.result].filter(code => code != null).map(String)
        .filter(code => code !== '0' && code !== '200');
      if (vehicleRateLimited(reply) || codes.some(code => code === '429' || code === '1023')) {
        throw new RemoteCommandError('零跑云限制操作频率，请稍后再试。');
      }
      if (codes.includes('403') || codes.includes('40')) {
        throw new BluetoothKeyDenied('零跑云拒绝了本次蓝牙钥匙申请，请核对车辆授权。');
      }
      const httpError = status < 200 || status >= 300;
      if (!httpError && !reply._raw && reply.success !== false && !codes.length) return reply;

      // Report only numeric status codes. A login/signature failure must never revoke a shared key.
      const code = codes.find(value => /^\d{1,9}$/.test(value));
      const reason = httpError ? 'HTTP ' + status : code ? '业务码 ' + code : '响应异常';
      failures.push((gateway ? '公共网关' : '车辆服务') + ' ' + reason);
      const auth = status === 401 || codes.some(value => value === '3' || cloudAuthErrors.has(Number(value)) ||
        cloudSignatureErrors.has(Number(value)));
      rejected ||= auth;
      if (!auth && ![403, 404, 405].includes(status) && status < 500 && !codes.includes('404')) break;
    }
    const detail = '（' + failures.join('，') + '）';
    if (rejected) throw new BluetoothKeyAuthRejected('蓝牙钥匙登录校验失败' + detail + '，请重新登录零跑账号。');
    throw new RemoteCommandError('蓝牙钥匙证书同步失败' + detail + '。');
  }

  // 官方 1.22.66 口径：从 commoninfo/sync 读取车辆蓝牙协议版本，避免盲发 minor=9 导致参数错误/拒绝。
  // 老链路签名（account.token 参与短 MD5，不发送 token），动态车辆中心 host。
  private async fetchBLEProtocolMinor(vehicle: Vehicle, signal: AbortSignal): Promise<number | undefined> {
    const { vin } = vehicle;
    const center = await this.appointmentOrigin(vehicle, 12000);
    signal.throwIfAborted();
    const nonce = () => String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
    const fields = { vin, type: 'bluetoothMac', timespan: String(Date.now()), deviceID: this.deviceId, nonce: nonce() };
    const signStr = md5(sortAndConcat({ ...fields, token: this.account.token })).slice(8, 24);
    const form = { ...fields, signStr };
    const headers = { ...accountHeaders(this.deviceId), 'Content-Type': 'application/x-www-form-urlencoded',
      'XFX-CDN-VRS': 'v4', 'XFX-CDN-CROSS-NODE': this.account.token };
    const reply = await requestJson('POST', center + '/carownerservice/v3/api/commoninfo/sync', {
      headers, body: new URLSearchParams(form).toString(), timeoutMs: 12000, probe: true,
    });
    signal.throwIfAborted();
    requireCloudResponse(reply);
    const data = record(reply.data);
    const list = Array.isArray(data.list) ? data.list : [];
    const info = list.length === 1 ? record(list[0]).bluetoothInfo : undefined;
    if (typeof info !== 'string' || !info.trim()) return undefined;
    // 取最后一个逗号分隔段作为版本号（官方口径）。
    const token = info.split(',').pop()!.trim();
    if (!token || token.length > 128 || !/^\d+(\.\d+)*$/.test(token)) return undefined;
    const parts = token.split('.').map(Number);
    const major = parts[0]!;
    if (!Number.isSafeInteger(major) || major < 1 || major > 255) return undefined;
    const minor = parts.length > 1 ? parts[1]! : 0;
    // 官方 compareVersion2_lmv：2.x 等更高版本仍用 1.9 字段口径。
    return major > 1 || minor >= 9 ? 9 : minor;
  }

  // 官方按 VIN 下发每车真实距离标定串（如 56;2.00;08;16），替换 App 内写死的标定值。
  // 新网关签名（accessToken + hkdfKey 的 HMAC），固定 global host + POST form。
  private async fetchBLECalibration(vehicle: Vehicle, signal: AbortSignal, platform: 'android' | 'ios'): Promise<string | undefined> {
    const { vin, carType } = vehicle;
    const manufacture = platform === 'ios' ? 'iphone' : 'android';
    const params = { manufacture, model: manufacture, vin };
    const headers = await signedHeaders(this.car, this.account.userId, this.deviceId, params, vin, carType);
    signal.throwIfAborted();
    const reply = await requestJson('POST', GLOBAL_BASE + 'v3/api/bluetoothkey/getAnchorPoint/calibrateParams', {
      headers, body: new URLSearchParams(params).toString(), timeoutMs: 12000, probe: true,
    });
    signal.throwIfAborted();
    requireCloudResponse(reply);
    const node = record(reply.data);
    const text = node.anchorPointParams ?? reply.anchorPointParams;
    if (typeof text !== 'string') return undefined;
    const parts = text.split(';');
    if (parts.length < 4 || !/^\d+$/.test(parts[0]!) || !/^\d+(\.\d+)?$/.test(parts[1]!) ||
        !/^\d+$/.test(parts[2]!) || !/^\d+$/.test(parts[3]!)) return undefined;
    return text;
  }

  async getBluetoothKey(vehicleId: string, vin: string, signal: AbortSignal, platform: 'android' | 'ios' = 'android',
    remember?: (vehicles: Vehicle[]) => Promise<void>) {
    signal.throwIfAborted();
    const vehicles = await this.getVehicles();
    signal.throwIfAborted();
    // Propagate removal and revocation to the native session before attempting enrollment.
    await remember?.(vehicles);
    signal.throwIfAborted();
    const vehicle = vehicles.find(item => item.id === vehicleId && item.vin === vin);
    if (!vehicle) throw new RemoteCommandError('当前账号未授权此车辆。');
    const issue = bluetoothKeyIssue(vehicle);
    if (issue) throw new RemoteCommandError(issue);
    const reply = await this.syncBluetoothCertificate(vehicle, signal);
    const key = record(record(reply.data).bluetoothKey ?? reply.bluetoothKey ?? reply);
    if ((vehicle.shared || key.vin != null && key.vin !== '') && key.vin !== vin) throw new RemoteCommandError('蓝牙钥匙与当前车辆不匹配。');
    const { ecdhPublicKey, passwordCard, plainText, signResult } = key;
    if (typeof ecdhPublicKey !== 'string' || !ecdhPublicKey || typeof passwordCard !== 'string' || !passwordCard ||
      typeof plainText !== 'string' || !plainText || typeof signResult !== 'string' || !signResult) {
      throw new RemoteCommandError('零跑云未返回可用的蓝牙钥匙证书。');
    }
    const receivedType = key.keyType ?? 0;
    if (receivedType !== 0 && receivedType !== '0' && receivedType !== 1 && receivedType !== '1') {
      throw new RemoteCommandError('零跑云返回了未知的蓝牙钥匙类型。');
    }
    const keyType = Number(receivedType);
    // CoreBluetooth doesn't expose the peripheral's MAC. On iOS this is
    // an optional hint only when the vehicle advertises its full address.
    let address: string | undefined;
    try { address = await this.bluetoothAddress(vehicle); }
    catch (error) {
      if (platform !== 'ios' || error instanceof BluetoothAddressMismatch || error instanceof CloudSessionExpired ||
        vehicleCredentialsRejected(error) || error instanceof ServiceFailure && error.kind === 'forbidden') throw error;
    }
    signal.throwIfAborted();
    const expired = bluetoothKeyIssue(vehicle);
    if (expired) throw new RemoteCommandError(expired);
    // 真实协议版本与距离标定：best-effort 增强。云端偶发失败时降级，原生层用写死值兜底，
    // 不阻断证书获取；两者只在拿到合法值时才下传。
    let protocolMinor: number | undefined;
    let calibrationText: string | undefined;
    try { protocolMinor = await this.fetchBLEProtocolMinor(vehicle, signal); }
    catch { /* 版本未知，原生按广播/兜底处理 */ }
    try { calibrationText = await this.fetchBLECalibration(vehicle, signal, platform); }
    catch { /* 标定不可用，原生用写死值 */ }
    return { deviceId: this.deviceId, sharedKey: vehicle.shared === true, address, keyType, ecdhPublicKey, passwordCard, plainText, signResult,
      protocolMinor, calibrationText };
  }

  private requireRemoteApproval(response: Record<string, unknown>, verifying: boolean) {
    const status = Number(response._status) || undefined;
    const business = Number(response.code ?? response.result);
    const businessCode = Number.isSafeInteger(business) && business > 0 && business <= 999_999_999 ? business : undefined;
    const code = Number.isFinite(business) ? business : status ?? NaN;
    // Explicit PIN failures must not trigger a credential renewal or another PIN attempt.
    if (code === 70) throw new RemoteCommandError('操作密码已锁定，请 5 分钟后再试。');
    if (code === 4) throw new OperationPinRejected('零跑操作密码错误，请核对后再试。');
    if (code === 49) throw new RemoteCommandError('零跑显示未设置操作密码，请在官方 App 设置后重试。');
    if (status === 401 || cloudAuthErrors.has(code) || verifying && code === 3) {
      throw new CloudVehicleAuthRejected(status, businessCode);
    }
    if (status === 403 || code === 40 || code === 403) throw new RemoteCommandError('零跑拒绝了本次操作，请核对共享车辆授权。');
    if (vehicleRateLimited(response)) throw new RemoteCommandError('零跑云限制操作频率，请稍后再试。');
    if (response._raw || (status ?? 0) >= 500 || !Number.isFinite(code)) {
      if (!verifying) throw new RemoteDeliveryUnknown();
      throw new RemoteCommandError('暂时无法验证操作密码，请稍后再试。');
    }
    if (cloudSignatureErrors.has(code)) throw new CloudSignatureRejected(status, code);
    if (code !== 0 || (status ?? 0) >= 400 || response.result === false || response.data === false) {
      const detail = businessCode ? '（业务码 ' + businessCode + '）' : status && status >= 400 ? '（HTTP ' + status + '）' : '';
      throw new RemoteCommandError(verifying ? '零跑拒绝了操作密码校验请求' + detail + '。' : '零跑拒绝了本次操作，请检查车辆状态和授权。');
    }
  }

  async sendCommand(vehicleId: string, command: RemoteCommand, pin: string, signal: AbortSignal, preparing: () => void,
    pinVerified?: () => Promise<void>, expectedVin?: string, afterCredentialRenewal = false) {
    signal.throwIfAborted();
    const cached = this.vehiclesById.get(vehicleId);
    const readState = () => this.getState(vehicleId, remoteTimeout, afterCredentialRenewal);
    // Recheck authorization and read the current vehicle independently when its identity is already known.
    const pendingState = cached && (!expectedVin || cached.vin === expectedVin)
      ? readState().then(state => ({ state }), error => ({ error })) : undefined;
    const vehicle = (await this.getVehicles(remoteTimeout)).find(item => item.id === vehicleId);
    signal.throwIfAborted();
    if (!vehicle || expectedVin && vehicle.vin !== expectedVin || vehicle.shared && command.kind !== 'lock' && !vehicle.grants?.control
      || vehicle.shared && command.kind === 'navigation' && !vehicle.grants?.location) {
      throw new RemoteCommandError('当前车辆没有授予此项操作权限。');
    }
    if (command.kind === 'preheat' && !allowsPreheat(vehicle)) throw new RemoteCommandError('当前车辆没有授予电池预热预约权限。');
    if (command.kind === 'sentry') {
      const issue = sentryAccessIssue(vehicle);
      if (issue) throw new RemoteCommandError(issue);
    }
    const chargeAction = command.kind === 'stopCharge' || command.kind === 'unlockChargeConnector' ? command.kind : null;
    if (chargeAction && !permitsChargeControl(vehicle, chargeAction)) throw new RemoteCommandError('当前车辆或账号未授权此项充电操作。');
    const { vin } = vehicle;
    const carType = vehicleRequestType(vehicle);
    const candidate = cached?.vin === vin && vehicleRequestType(cached) === carType ? await pendingState : undefined;
    if (candidate && 'error' in candidate) throw candidate.error;
    const before = candidate?.state ?? await readState();
    signal.throwIfAborted();
    if (command.kind !== 'lock' && (before.isDriving || !before.stationaryGear)) {
      throw new RemoteCommandError('未确认车辆已驻车。请停车挂 P 挡并刷新车况。');
    }
    if (command.kind === 'charge' && 'plan' in command && command.plan.limit !== undefined && before.healthCharging === true) {
      throw new RemoteCommandError('请先关闭健康充电，再调整充电上限。');
    }
    if (chargeAction && (before.freshness !== 'fresh' || !chargeControlReady(chargeAction, before))) {
      throw new RemoteCommandError(chargeAction === 'stopCharge' ? '未确认车辆正在充电，请刷新车况。' : '请先结束充电，并确认交流充电枪仍处于锁止状态。');
    }
    const cabinVehicle = { ...vehicle, cabinEvidence: rememberedCabin(cabinMemoryKey(this.account.userId, vin), before) };
    const cabin = cabinCapabilities(cabinVehicle);
    if (command.kind === 'climate' && command.temperatureOnly && !canAdjustTemperature(command, before, cabin.fanControl)) {
      throw new RemoteCommandError('空调状态已变化或暂未确认，请刷新车况后重新调温。');
    }
    if (command.kind === 'seat' && seatFolded(before, command.position ?? 'driver')) throw new RemoteCommandError('该侧二排座椅已折叠，无法调节。');
    const right = shortcutRight(command.kind);
    if (command.kind === 'window' && (command.position === 'full' || command.position === 'half' && !supportsWindowModes(vehicle))) {
      throw new RemoteCommandError('当前车型不支持这个车窗档位。');
    }
    if (right && !cabin.action(right) ||
        command.kind === 'climate' && command.on && (!validClimate(vehicle, command.temp, command.fan) ||
          command.preset && !availableClimatePresets(vehicle).some(([, , settings]) => settings.mode === command.mode)) ||
        command.kind === 'seat' && (!cabin.seat(command.position ?? 'driver', command.feature === 'seat' ? 'heat' : 'vent').writable ||
          seatReading(before, command.position ?? 'driver', command.feature === 'seat' ? 'heat' : 'vent') == null) ||
        command.kind === 'cabinHeat' && !cabin.heater(command.feature).writable) {
      throw new RemoteCommandError('当前配置或账号授权不支持此操作。');
    }
    if (command.kind === 'cabinHeat' && before[command.feature] == null) throw new RemoteCommandError('车辆暂未返回此项加热功能的状态。');
    if (command.kind === 'sentry' && (before.sentry == null || before.freshness !== 'fresh')) {
      throw new RemoteCommandError('哨兵状态待确认，请刷新车况。');
    }
    if (command.kind === 'sentry' && command.onlyWhenParkedOff && !needsParkingSentry(before)) {
      throw new RemoteCommandError(before.sentry ? '车辆哨兵已开启。' : '未确认本次驻车的哨兵状态。');
    }
    const preparation = command.kind === 'prepare' || command.kind === 'prepareSchedule';
    if (preparation && !permitsCommand(vehicle, command.kind === 'prepare' ? 360 : 361)) throw new RemoteCommandError('本账号没有此项备车权限。');
    if (command.kind === 'prepare' && !allowsPreparationContent(cabinVehicle, command.content, false, !vehicle.shared || !!vehicle.grants?.location, before)) {
      throw new RemoteCommandError('当前车辆或账号不支持预设中的操作。');
    }
    // 标准远控对齐源项目：走车辆所属区域网关的 app-control-service，老链路短 MD5 表单签名。
    // 路由失败时回退 CAR_BASE 的 v2.0 签名端点，兼容旧车/旧区域。预约类仍走 appCenter。
    const regionalControlOrigin = preparation ? null
      : await this.assignedVehicleOrigin(vehicle.vin, carType, remoteTimeout).catch(() => null);
    const base = preparation ? await this.appointmentOrigin(vehicle, remoteTimeout) : CAR_BASE;
    const planPatch = command.kind === 'charge' && 'plan' in command ? command.plan : null;
    const plan = planPatch ? await this.getChargePlan(vehicleId, remoteTimeout) : {};
    const standard = command.kind === 'preheat' || command.kind === 'prepareSchedule' ? null : encodeRemote(command, plan, vehicle);
    const { password, userId } = await this.verifyVehiclePin(vehicle, pin, signal, base);
    const post = async (path: string, payload: Record<string, string>) => {
      const headers = await signedHeaders(this.car, userId, this.deviceId, payload, vin, carType);
      signal.throwIfAborted();
      preparing();
      return requestJson('POST', base + '/carownerservice/' + path, {
        headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(payload).toString(), timeoutMs: remoteTimeout,
      });
    };
    const postRegionalControl = async (origin: string, payload: Record<string, string>) => {
      const fields = {
        ...payload,
        timespan: String(Date.now()),
        nonce: String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000),
        deviceID: this.deviceId,
      };
      const signStr = md5(sortAndConcat({ ...fields, token: this.account.token })).slice(8, 24);
      const form = { ...fields, signStr };
      const headers = {
        ...accountHeaders(this.deviceId),
        'Content-Type': 'application/x-www-form-urlencoded',
        'XFX-CDN-VRS': 'v4',
        'XFX-CDN-CROSS-NODE': this.account.token,
      };
      signal.throwIfAborted();
      preparing();
      return requestJson('POST', origin + '/app/app-control-service/v3/api/appremotectl', {
        headers, body: new URLSearchParams(form).toString(), timeoutMs: remoteTimeout,
      });
    };
    await pinVerified?.();
    signal.throwIfAborted();
    const preheat = command.kind === 'preheat'
      ? preparePreheatEdit(await this.readPreheatControls(vehicle, remoteTimeout), command.edit, vin) : null;
    const schedule = command.kind === 'prepareSchedule'
      ? applyPreparationEdit(await this.getPreparationSchedules(vehicleId, remoteTimeout), command.edit, vin) : null;
    if (schedule?.target?.enable && !allowsPreparationContent(cabinVehicle, schedule.target.datacontent, true, !vehicle.shared || !!vehicle.grants?.location)) {
      throw new RemoteCommandError('当前车辆或账号不支持预约中的操作。');
    }
    const encoded = standard ?? (schedule ? { id: 361, state: { controls: schedule.controls } } : { id: preheatCommandId, state: { controls: preheat!.controls } });
    const nonce = String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000);
    const sentAt = Date.now();
    const payload: Record<string, string> = { cmdid: String(encoded.id), state: JSON.stringify(encoded.state), carvin: vin, nonce, oppwd: password };
    if (preparation) {
      Object.assign(payload, { timespan: String(sentAt), deviceID: this.deviceId });
      payload.signStr = md5(sortAndConcat({ ...payload, token: this.account.token })).slice(8, 24);
    }
    const response = await (encoded.id === null
      ? post('v3/api/healthyCharging/control', { carvin: vin, state: String(encoded.state), oppwd: password })
      : regionalControlOrigin
        ? await postRegionalControl(regionalControlOrigin, payload).catch(() => post('v3/api/appremotectl', payload))
        : post('v3/api/appremotectl', payload));
    this.requireRemoteApproval(response, false);
    return { vehicleId, vin, carType, before, sentAt, base, userId, planPatch, plan, commandId: encoded.id,
      preparationTarget: schedule, preheatTarget: preheat?.plan, ...controlReceipt(response) };
  }

  async queryCommand(receipt: Awaited<ReturnType<LiveVehicleClient['sendCommand']>>, signal?: AbortSignal): Promise<ControlResult> {
    const { msgId } = receipt;
    if (!msgId) return 'pending';
    if (receipt.commandId === doorLockCommandId || receipt.commandId === windowCommandId || receipt.regionalResult || receipt.sendType !== undefined) {
      return this.queryRoutedCommand(receipt, msgId, signal);
    }
    const res = await this.tryRequestIdentity(userId =>
      this.carGet('v3/api/appremotectl/query', { msgID: msgId }, receipt.vin, false, remoteTimeout, receipt.carType, receipt.base, userId), receipt.userId);
    return controlResult(res, true) ?? 'pending';
  }

  private async queryRoutedCommand(receipt: Awaited<ReturnType<LiveVehicleClient['sendCommand']>>, msgID: string, signal?: AbortSignal) {
    const { vin, carType, base } = receipt;
    const timeoutMs = 2_500;
    const key = JSON.stringify([vin, receipt.userId, receipt.commandId, receipt.regionalResult]);
    const known = this.commandResultRoutes.get(key);
    const cached = known && known.expires > Date.now() ? known : undefined;
    const preferred = cached?.kind ?? 'regional';

    for (const kind of [preferred, preferred === 'owner' ? 'regional' : 'owner'] as const) {
      signal?.throwIfAborted();
      try {
        let origin = base;
        let response: Record<string, unknown>;
        if (kind === 'regional') {
          origin = cached?.kind === 'regional' ? cached.base : await this.assignedVehicleOrigin(vin, carType, timeoutMs);
          signal?.throwIfAborted();
          const params = { msgID, timespan: String(Date.now()),
            nonce: String(1_000_000 + crypto.getRandomValues(new Uint32Array(1))[0]! % 9_000_000), deviceID: this.deviceId };
          const query = { ...params, signStr: md5(sortAndConcat({ ...params, token: this.account.token })).slice(8, 24) };
          response = await this.tryRequestIdentity(async userId => {
            const headers = await signedHeaders(this.car, userId, this.deviceId, query, vin, carType);
            signal?.throwIfAborted();
            const result = await requestJson('GET', origin + '/app/app-control-service/v3/api/appremotectl/query?' + new URLSearchParams(query),
              { headers: { ...accountHeaders(this.deviceId), ...headers, 'XFX-CDN-CROSS-NODE': this.account.token }, timeoutMs });
            requireCloudResponse(result, true);
            return result;
          }, receipt.userId);
        } else {
          response = await this.tryRequestIdentity(userId => this.carGet('v3/api/appremotectl/query', { msgID }, vin, false, timeoutMs, carType, base, userId),
            receipt.userId);
        }
        signal?.throwIfAborted();
        const result = controlResult(response, true);
        if (result === undefined) continue;
        this.commandResultRoutes.set(key, { kind, base: origin, expires: Date.now() + 300_000 });
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (kind === 'regional' && receipt.userId === this.account.userId && error instanceof CloudVehicleAuthRejected) continue;
        if (vehicleSignatureRejected(error)) continue;
        if (!(error instanceof ServiceFailure) || error.kind !== 'response' &&
            ![404, 405, 501].includes(error.httpStatus ?? 0) && error.businessCode !== 100) throw error;
      }
    }
    return 'pending';
  }

  private async assignedVehicleOrigin(vin: string, carType: string | undefined, timeoutMs: number) {
    const params = { vin };
    const headers = await signedHeaders(this.car, this.account.userId, this.deviceId, params, vin, carType);
    const response = await requestJson('GET', GLOBAL_BASE + 'v1/vehicle/getCarRoute?' + new URLSearchParams(params), { headers, timeoutMs });
    requireCloudResponse(response);
    const data = record(response.data);
    if (data.vin && String(data.vin).trim().toUpperCase() !== vin.toUpperCase()) throw new ServiceFailure('mismatch');
    const origin = vehicleServiceOrigin(data.appRegion);
    if (!origin) throw new ServiceFailure('response');
    return origin;
  }

  async confirmChargePlan(vehicleId: string, patch: ChargePlanPatch, before: Record<string, unknown>) {
    const current = await this.getChargePlan(vehicleId, remoteTimeout);
    const compare = (state: ReturnType<typeof chargePlanState>) => ({ ...state,
      cycles: chargeRepeatDays(state.circulation, state.cycles)?.join(',') ?? state.cycles });
    const intended = compare(chargePlanState(patch, before));
    const previous = compare(chargePlanState({}, before));
    const updated = compare(chargePlanState({}, current));
    return (Object.keys(intended) as Array<keyof typeof intended>).some(key => previous[key] !== intended[key])
      && (Object.keys(intended) as Array<keyof typeof intended>).every(key => intended[key] === updated[key]);
  }
  async getEnergy(vehicleId: string, days = 7, signal?: AbortSignal, through?: number): Promise<EnergyDay[]> {
    const vin = await this.resolveVin(vehicleId);
    const now = Date.now();
    const end = Math.min(now, through ?? now);
    const today = dayStart(now), lastDay = dayStart(end);
    const begin = lastDay - (Math.min(31, Math.max(1, days)) - 1) * 86400_000;
    const statusKey = `cloud-energy:${this.account.userId}:${vehicleId}`;
    type DayCache = Record<string, { kwh: number; fetched: number }>;
    const cache = await readDataset<DayCache>(statusKey).catch(() => undefined) ?? {};
    const updates: DayCache = {};
    const failureLimit = 2;
    let failures = 0;
    let lastFailure: unknown;
    const res = await this.energyGet('mileage/energy/detail', {
      vin, begintime: String(begin), endtime: String(end),
    }, vin, true).catch(error => {
      if (vehicleCredentialsRejected(error)) throw error;
      lastFailure = error;
      if (error instanceof CloudRateLimited) failures = failureLimit;
      return null;
    });
    const mileage = new Map(dailyMileage(record(res?.data)).map(row => [row.day, row.km]));
    const rows: EnergyDay[] = [];
    for (let at = lastDay; at >= begin; at -= 86400_000) {
      signal?.throwIfAborted();
      const day = cloudDay(at);
      const cached = cache[day];
      const km = mileage.get(day) ?? null;
      // A value fetched before the next midnight covers only part of that day.
      const usable = cached && (at === today || cached.fetched >= at + 86_400_000);
      let kwh = usable ? cached.kwh : null;
      if (failures < failureLimit && (!usable || at === today && end - cached.fetched >= 30 * 60_000)) {
        try {
          const { total } = await this.readEnergyParts(vin, at, Math.min(end, at + 86_400_000 - 1));
          failures = 0;
          if (total !== null) {
            kwh = total;
            updates[day] = { kwh, fetched: now };
          }
        } catch (error) {
          if (vehicleCredentialsRejected(error)) throw error;
          lastFailure = error;
          failures = error instanceof CloudRateLimited ? failureLimit : failures + 1;
        }
      }
      rows.push({ day, km, kwh, efficiency: km !== null && km > 0 && kwh !== null ? kwh / km * 100 : null });
    }
    const keepDays = cloudDay(today - 400 * 86_400_000);
    signal?.throwIfAborted();
    if (Object.keys(updates).length) await updateDataset<DayCache>(statusKey, previous => {
      const merged = Object.fromEntries(Object.entries(previous ?? {}).filter(([day]) => day >= keepDays));
      for (const [day, entry] of Object.entries(updates)) {
        if (!merged[day] || merged[day].fetched <= entry.fetched) merged[day] = entry;
      }
      return merged;
    }).catch(() => {});
    if (rows.every(row => row.kwh === null && row.km === null)) {
      if (lastFailure) throw lastFailure;
      if (!res) throw new Error('暂时无法读取零跑云能耗。');
    }
    return rows.reverse();
  }
  // The heatmap only needs mileage. Avoid a per-day energy request for two extra months.
  async getMileageDays(vehicleId: string, from: string, through: string, signal: AbortSignal) {
    const vin = await this.resolveVin(vehicleId);
    signal.throwIfAborted();
    const response = await this.energyGet('mileage/energy/detail', {
      vin, begintime: String(Date.parse(from + 'T00:00:00+08:00')),
      endtime: String(Date.parse(through + 'T23:59:59.999+08:00')),
    }, vin, true);
    return dailyMileage(record(response.data)).filter(row => row.day >= from && row.day <= through);
  }
  private async mileageTotals(vehicleId: string, from: number, end: number, signal: AbortSignal) {
    const vin = await this.resolveVin(vehicleId);
    signal.throwIfAborted();
    const response = await this.energyGet('mileage/energy/detail', {
      vin, begintime: String(from), endtime: String(end),
    }, vin);
    return record(response.data);
  }
  async getLifetimeEnergy(vehicleId: string, from: number, signal: AbortSignal) {
    const total = num((await this.mileageTotals(vehicleId, from, Date.now(), signal)).totalEnergy);
    return total !== null && total >= 0 ? total : null;
  }
  async getMileageSummary(vehicleId: string, signal: AbortSignal) {
    const end = Date.now(), monthStart = Date.parse(cloudDay(end).slice(0, 7) + '-01T00:00:00+08:00');
    const month = await this.mileageTotals(vehicleId, monthStart, end, signal);
    const nonnegative = (v: unknown) => { const n = num(v); return n !== null && n >= 0 ? n : null; };
    const deliveryDays = nonnegative(month.deliveryDays);
    const delivered = deliveryDays === null ? null : dayStart(end) - Math.ceil(deliveryDays) * 86_400_000;
    // Publish mileage immediately. Only older vehicles need a separate lifetime energy query.
    const lifetimeFrom = delivered !== null && delivered < monthStart ? delivered : null;
    const totalEnergy = delivered !== null && delivered >= monthStart ? nonnegative(month.totalEnergy) : null;
    return { deliveryDays, totalKm: nonnegative(month.totalmileage), totalEnergy, lifetimeFrom, monthKm: nonnegative(month.totalAccumulatedMileage),
      daily: dailyMileage(month) };
  }
  async getEnergyRank(vehicleId: string) {
    const vin = await this.resolveVin(vehicleId);
    const response = await this.energyGet('getLastNweeks100kmECAndRank', { carvin: vin }, vin);
    const result = record(record(response.data).rankResult);
    return { rank: energyRankOf(result.rank), efficiency: num(result.hundredKmEC) };
  }
  private async energyGet(path: string, params: Record<string, string>, vin: string, allowEmpty = false) {
    try {
      return await this.carGet('v3/api/drivingrecord/' + path, params, vin, allowEmpty);
    } catch (error) {
      if (error instanceof CloudSessionExpired) throw new CloudVehicleAuthRejected(error.httpStatus, error.businessCode);
      if (vehicleSignatureRejected(error)) {
        throw new CloudSignatureRejected(error.httpStatus, error.businessCode);
      }
      throw error;
    }
  }
  private async readEnergyParts(vin: string, start: number, end: number) {
    const reply = await this.energyGet('getLastweekEC', {
      carvin: vin, begintime: String(Math.floor(start / 1000)), endtime: String(Math.floor(end / 1000)),
    }, vin, true);
    if (Number(reply.code ?? reply.result) === 100 || /未找到数据|no data/i.test(String(reply.message ?? ''))) return energyParts({});
    const parts = energyParts(record(reply.data));
    if (parts.drive === null && parts.climate === null && parts.other === null) throw new ServiceFailure('response');
    return parts;
  }
  async getEnergyComposition(vehicleId: string, from: string, through: string) {
    const vin = await this.resolveVin(vehicleId);
    const start = Date.parse(from + 'T00:00:00+08:00');
    const end = Math.min(Date.now(), Date.parse(through + 'T23:59:59+08:00'));
    const { drive, climate, other } = await this.readEnergyParts(vin, start, end);
    return drive === null || climate === null || other === null ? null : { drive, climate, other };
  }
  async getWeeklyEnergy(vehicleId: string, from: string, through: string) {
    const vin = await this.resolveVin(vehicleId);
    const { drive, climate, other } = await this.readEnergyParts(vin, Date.parse(from + 'T00:00:00+08:00'), Date.parse(through + 'T23:59:59+08:00'));
    return drive === null && climate === null && other === null ? null : { from, through, parts: { drive, climate, other } };
  }
  async getFuelAverage(vehicleId: string) {
    const vin = await this.resolveVin(vehicleId);
    const data = record((await this.energyGet('getPlugInLastNweeks100kmEC', { carvin: vin }, vin, true)).data);
    return num(record(data.hundredKmEC).oc100km ?? data.oc100km);
  }
  async getCharges(vehicleId: string, signal?: AbortSignal, includeLocation = false): Promise<Charge[]> {
    const vin = await this.resolveVin(vehicleId);
    const end = Date.now();
    const request = { vin, timeZone: 'UTC+8', startTime: cloudDay(end - 89 * 86_400_000), endTime: cloudDay(end), pageSize: 100 };
    const charges = new Map<string, Charge>();
    let received = 0;
    for (let pageNum = 1; pageNum <= 10; pageNum++) {
      signal?.throwIfAborted();
      const body = { ...request, pageNum };
      const response = await this.tryRequestIdentity(async userId => {
        const headers = await signedHeaders(this.car, userId, this.deviceId, body, vin);
        signal?.throwIfAborted();
        const reply = await requestJson('POST', CAR_BASE + '/carownerservice/charge/daily/detail/page', {
          headers: { ...headers, 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body),
        });
        requireCloudResponse(reply);
        return reply;
      });
      const data = record(response.data);
      if (!Array.isArray(data.list)) throw new Error('充电记录暂不可用。');
      for (const raw of data.list) {
        const charge = officialCharge(record(raw), includeLocation);
        if (charge) charges.set(charge.id, charge);
      }
      const total = num(data.total);
      received += data.list.length;
      if (data.list.length === 0 || (total !== null ? received >= total : data.list.length < (num(data.pageSize) ?? request.pageSize))) break;
    }
    return [...charges.values()].sort((a, b) => b.startedAt - a.startedAt);
  }
}

export async function connectLive(phone: string, code: string, deviceId = randomDeviceId(), onStage?: (stage: LoginStage) => void): Promise<LiveVehicles> {
  onStage?.('sms-verify');
  const account = await loginWithSms(phone, code, deviceId);
  onStage?.('vehicle-auth');
  let car = await exchangeCarToken(account, deviceId);
  onStage?.('vehicle-list');
  const getVehicles = () => new LiveVehicleClient(car, account, deviceId).getVehicles();
  let vehicles;
  try { vehicles = await getVehicles(); }
  catch (error) {
    if (!vehicleCredentialsRejected(error)) throw error;
    onStage?.('vehicle-auth');
    car = await exchangeCarToken(account, deviceId, car.userId);
    onStage?.('vehicle-list');
    vehicles = await getVehicles();
  }

  return { vehicles, account, car, deviceId };
}
