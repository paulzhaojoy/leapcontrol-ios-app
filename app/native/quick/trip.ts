import { quickStateIdentity } from './worker';
import { CloudSessionExpired, LiveVehicleClient, renewVehicleCredentials, vehicleCredentialsRejected, vehicleRenewalDue } from '../../src/data/cloud/LiveClient';
import type { LiveVehicles } from '../../src/data/cloud/LiveClient';
import { CloudRateLimited, VehiclePolling } from '../../src/data/cloud/polling';
import { cloudFrame, RepeatedReportParking } from '../../src/data/cloud/records';

// The sampler can replace only its bound session and never receives an operation password.
export function tripSampler(credentials: string, account: string, id: string, vin: string) {
  let original = credentials;
  let session = JSON.parse(credentials) as LiveVehicles;
  const device = session.deviceId;
  let pendingSave = false;
  const readIdentity = quickStateIdentity(account);
  let client = new LiveVehicleClient(session.car, session.account, device, [], readIdentity);
  let checkedAt = 0, mayLocate = false;
  function save(part: Partial<LiveVehicles>) {
    const next = { ...session, ...part };
    const encoded = JSON.stringify(next);
    const stored = QuickHost.tripSession?.(original, encoded);
    pendingSave = stored === ''; // The keychain may be locked during a background sample.
    if (stored) original = stored;
    session = stored && stored !== encoded ? JSON.parse(stored) as LiveVehicles : next;
    if (session.account.userId !== account || session.deviceId !== device) throw new CloudSessionExpired();
    if (session !== next || part.car) {
      client = new LiveVehicleClient(session.car, session.account, device, [], readIdentity);
      checkedAt = 0;
    }
    return session === next;
  }
  async function renew() {
    const car = await renewVehicleCredentials(session, async next => save({ account: next }));
    if (car) save({ car });
  }
  async function read(afterCredentialRenewal = false) {
    if (Date.now() - checkedAt >= 60_000) {
      const vehicle = (await client.getVehicles()).find(v => v.id === id && v.vin.toUpperCase() === vin.toUpperCase());
      if (!vehicle || vehicle.shared && !vehicle.grants?.mileage) return null;
      mayLocate = !vehicle.shared || !!vehicle.grants?.location;
      checkedAt = Date.now();
    }
    return client.getState(id, 6000, afterCredentialRenewal);
  }
  const polling = new VehiclePolling();
  const startedAt = Date.now();
  const parking = new RepeatedReportParking();
  return async (locationAllowed: boolean) => {
    const finish = (result: object) => QuickHost.finish('', JSON.stringify(result));
    try {
      if (account !== session.account.userId || !vin || !id) throw new CloudSessionExpired();
      if (pendingSave) save({});
      if (vehicleRenewalDue(session.car, 30_000)) await renew();
      const state = await read().catch(async error => {
        if (!vehicleCredentialsRejected(error)) throw error;
        await renew();
        return read(true);
      });
      if (!state) { finish({ interrupt: '车辆行程授权已变更' }); return; }
      if (state.vehicleId !== id) { finish({ interrupt: '车辆信息不匹配' }); return; }
      polling.observe(state);
      const report = mayLocate && locationAllowed ? state : { ...state, latitude: null, longitude: null };
      const frame = cloudFrame(report, mayLocate && locationAllowed, Date.now(), polling.delay());
      const sample = frame && frame.at >= startedAt - 1000 ? parking.observe(frame, Date.now()) ?? frame : null;
      finish({ report, frame: sample, delay: polling.delay() });
    } catch (error) {
      if (error instanceof CloudSessionExpired) { finish({ interrupt: '请解锁并刷新登录后继续' }); return; }
      if (error instanceof CloudRateLimited) polling.rateLimit();
      finish({ delay: error instanceof CloudRateLimited ? polling.delay() : 30_000, note: '等待车辆服务恢复' });
    }
  };
}
