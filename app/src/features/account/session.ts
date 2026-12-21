import { observeRead } from '../../data/cloud/stateReadTrace';
import { failureFacts } from '../../data/serviceFailure';
import type { LoginStage } from '../../data/serviceFailure';
import { BluetoothKeyAuthRejected, CloudSessionExpired, connectLive, LiveVehicleClient, nativeVehicleFailure, renewVehicleCredentials, vehicleRenewalDue } from '../../data/cloud/LiveClient';
import type { LiveVehicles } from '../../data/cloud/LiveClient';
import type { Vehicle } from '../../data/types';
import { loadStateIdentity } from '../../platform/stateIdentity';
import { androidSessionVault, secureGet, secureRemove, secureSet } from '../../platform/secure';

const key = 'leapmotor-session';
let generation = 0;
let writes = Promise.resolve();
let renewal: Promise<LiveVehicles | null> | undefined;

export const hasCloudSession = async () => !!await secureGet<LiveVehicles>(key);

function writeSession(change: () => Promise<void>) {
  const result = writes.then(change);
  writes = result.catch(() => {});
  return result;
}

function sameBinding(session: LiveVehicles, binding: LiveVehicles) {
  return session.deviceId === binding.deviceId && session.account.userId === binding.account.userId;
}

export async function loadCloudSession(force = false, checkIn?: { rejectedToken?: string }, rejectedCar?: string, binding?: LiveVehicles) {
  const expected = generation;
  const stored = await secureGet<LiveVehicles>(key);
  if (!stored || generation !== expected || binding && !sameBinding(stored, binding)) return null;
  const rejected = force ? rejectedCar ?? stored.car.accessToken : undefined;
  const refreshAccount = (session: LiveVehicles) => session.account.token === checkIn?.rejectedToken;
  const needsRenewal = (session: LiveVehicles) => session.car.accessToken === rejected ||
    vehicleRenewalDue(session.car, 60_000) || refreshAccount(session) ||
    !!checkIn && session.account.expiresAt <= Date.now() + 60_000;
  if (!needsRenewal(stored)) return stored;
  const vault = androidSessionVault();
  if (vault) {
    try {
      const result = await vault.credentials({ account: stored.account.userId, device: stored.deviceId,
        checkAccount: !!checkIn, rejectedAccount: checkIn?.rejectedToken,
        rejectedCar: rejected });
      observeRead(stored.account.userId, undefined, () => ({ operation: 'credential-renewal', source: 'android-vault', result: 'ok',
        identityMatchesLogin: (result.car.userId || result.account.userId) === result.account.userId,
        identityChanged: (stored.car.userId || stored.account.userId) !== (result.car.userId || result.account.userId),
      }));
      return generation === expected ? result : null;
    } catch (error) {
      observeRead(stored.account.userId, undefined, () => ({ operation: 'credential-renewal', source: 'android-vault',
        ...failureFacts(nativeVehicleFailure(error)) }));
      const code = (error as { code?: string })?.code;
      if (generation !== expected || code === 'binding') return null;
      if (code === 'auth' || force || checkIn) throw nativeVehicleFailure(error);
      return stored;
    }
  }
  if (!renewal) {
    // A concurrent reader may have completed renewal while this reader was loading the vault.
    const pending = secureGet<LiveVehicles>(key).then(latest => {
      if (!latest || generation !== expected || !sameBinding(latest, stored)) return null;
      return needsRenewal(latest) ? renew(latest, expected, refreshAccount(latest)) : latest;
    }).finally(() => { if (renewal === pending) renewal = undefined; });
    renewal = pending;
  }
  try {
    const result = await renewal;
    return generation === expected ? result : null;
  }
  catch (error) {
    if (generation !== expected) return null;
    if (force || refreshAccount(stored) || error instanceof CloudSessionExpired) throw error;
    // Keep the vehicle selection available during a transient network failure.
    return stored;
  }
}

async function renew(stored: LiveVehicles, expected: number, refreshAccount: boolean) {
  async function save(part: Partial<LiveVehicles>) {
    let session: LiveVehicles | null = null;
    await writeSession(async () => {
      if (generation !== expected) return;
      const latest = await secureGet<LiveVehicles>(key);
      if (generation !== expected || latest?.deviceId !== stored.deviceId || latest.account.userId !== stored.account.userId) return;
      session = { ...latest, ...part };
      await secureSet(key, session);
    });
    return session as LiveVehicles | null;
  }
  const car = await renewVehicleCredentials(stored, async account => !!await save({ account }), refreshAccount);
  return car ? save({ car }) : null;
}

const clients = new WeakMap<LiveVehicles, LiveVehicleClient>();
export function cloudClient(session: LiveVehicles) {
  let client = clients.get(session);
  if (!client) {
    client = new LiveVehicleClient(session.car, session.account, session.deviceId, session.vehicles,
      vin => loadStateIdentity(session.account.userId, vin));
    clients.set(session, client);
  }
  return client;
}

export async function requestBluetoothKey(session: LiveVehicles, vehicleId: string, vin: string, signal: AbortSignal,
  platform: 'android' | 'ios', remember: (vehicles: Vehicle[]) => Promise<void>) {
  const sync = (current: LiveVehicles) => cloudClient(current).getBluetoothKey(vehicleId, vin, signal, platform, remember);
  try { return await sync(session); }
  catch (error) {
    if (!(error instanceof BluetoothKeyAuthRejected)) throw error;
    signal.throwIfAborted();
    const refreshed = await loadCloudSession(true, { rejectedToken: session.account.token }, session.car.accessToken, session);
    signal.throwIfAborted();
    if (!refreshed || !sameBinding(refreshed, session) ||
      refreshed.account.token === session.account.token && refreshed.car.accessToken === session.car.accessToken) throw error;
    // Re-read the grant with the new credentials before requesting another certificate.
    return sync(refreshed);
  }
}

export function rememberCloudVehicles(session: LiveVehicles, vehicles: Vehicle[]) {
  const vault = androidSessionVault();
  if (vault) return vault.rememberVehicles({ account: session.account.userId, device: session.deviceId, vehicles });
  const expected = generation;
  return writeSession(async () => {
    const saved = await secureGet<LiveVehicles>(key);
    if (generation === expected && saved?.deviceId === session.deviceId && saved.account.userId === session.account.userId) {
      await secureSet(key, { ...saved, vehicles });
    }
  });
}
export async function authorizeCloud(phone: string, code: string, deviceId: string, onStage?: (stage: LoginStage) => void) {
  const session = await connectLive(phone, code, deviceId, onStage);
  onStage?.('session-store');
  generation++;
  renewal = undefined;
  await writeSession(() => secureSet(key, session));
  return session;
}
export function clearCloud() {
  generation++;
  renewal = undefined;
  return writeSession(() => secureRemove(key));
}
