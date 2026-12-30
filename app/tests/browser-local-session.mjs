import assert from 'node:assert/strict';
import { createCipheriv, createHash, createHmac } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zipSync } from 'fflate';
import { browser, wait } from './cdp.mjs';

const base = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const origin = new URL(base).origin;
const vehicle = { carId: 'fixture-car', vin: 'LFB1A2B3C4D000001', nickName: '本地验收车辆', seriesName: 'C10', carType: 'C10', year: 2026 };
const secondVehicle = { carId: 'fixture-second', vin: 'FIXTURE0054321', nickName: '第二辆验收车辆', seriesName: 'C11' };
const access = 'local-session-test-account';
const requests = { sms: 0, signIn: 0, exchange: 0 };
const verifiedPins = [];
const verifiedPinIdentities = [];
const remoteWrites = [];
let pinCode = 0, pinHttpStatus = 200, commandStatus = 'pending', commandHttpStatus = 200, gear = 0;
let failWhenSent;
let stalePinToken = '', commandCode = 0;
let retainedPinToken = '', rotatedPinSignature = false;
let b01RequiresVehicleIdentity = false;
const renewedPinKey = Buffer.alloc(16, 17);
let lockQuery;
let windowQuery;
let chargeCommandResult;
let expectedStateUser = 'fixture-account';
let t03 = '', routeRequests = 0, regionReads = 0;
let state401 = false, route503 = false, movedRegion = false, accountRefreshCode = 0;
let accountRefreshes = 0, deniedStateReads = 0, rejectNextExchange = false;
let staleReadToken = '', rejectSignedReads = false, signatureRejections = 0, c10Regional = false;
let wakeNetworkTest;
const carHosts = ['appuser.leapmotor.cn', 'app-gw-global-master.leapmotor.com', 'appgateway.leapmotor.com'];
const marketHosts = ['www-app.leapmotor.com', 'apptec.leapmotor.cn', 'ueapp.oss-cn-hangzhou.aliyuncs.com', 'carod-center.leapmotor.cn', 'ueapp-oss-static.leapmotor.com'];
let searchCity, searchLocation;
const reverseLookups = [];
const amapAddress = '上海市浦东新区锦绣路100号验收车位';
const weatherRequests = [];
let weatherFailure = false;
const weatherReport = new Date(Date.now() + 8 * 3_600_000 - 5 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
const hybridHA = process.env.LEAPMORE_HYBRID_HA_TEST_ORIGIN;
const recoveryOnly = process.argv.includes('--cloud-recovery-only');
// Serve both tagged builds on the same loopback origin, built with NODE_ENV=development to enable the local session vault.
const upgradeOnly = process.argv.includes('--cloud-upgrade-019-only');
const doorLockTimeoutOnly = process.argv.includes('--door-lock-timeout-only');
const foregroundRecoveryOnly = process.argv.includes('--foreground-recovery-only');
const chargeCycleOnly = process.argv.includes('--charge-cycle-only');
const pinOnly = process.argv.includes('--operation-pin-only');
const healthOnly = process.argv.includes('--health-charging-only');
const widgetDirectOnly = process.argv.includes('--widget-direct-only');
const amapWeatherOnly = process.argv.includes('--amap-weather-only');
const cacheOnly = process.argv.includes('--cache-only');
const fixtureModelCache = 'cloud3d-v6-' + createHash('sha256').update(vehicle.carId).digest('hex').slice(0, 24);
const appearanceOnly = process.argv.includes('--vehicle-appearance-only');
const statsLayoutOnly = process.argv.includes('--stats-layout-only');
const energyRecoveryOnly = process.argv.includes('--energy-recovery-only');
const t03ControlOnly = process.argv.includes('--t03-control-only');
const b01ControlOnly = process.argv.includes('--b01-control-only');
const sentryOnly = process.argv.includes('--sentry-only');
const windowControlOnly = process.argv.includes('--window-control-only');
const distinctIdentities = recoveryOnly || upgradeOnly || b01ControlOnly || appearanceOnly || windowControlOnly || energyRecoveryOnly || chargeCycleOnly;
if (t03ControlOnly) t03 = 'signature';
if (b01ControlOnly) Object.assign(vehicle, { carType: 'B01', seriesName: 'B01' });
const greenRender = 'https://ueapp-oss-static.leapmotor.com/fixture-green.png';
const blueRender = 'https://ueapp-oss-static.leapmotor.com/fixture-blue.png';
const whiteRender = 'https://ueapp-oss-static.leapmotor.com/fixture-white.png';
const ownerPicture = 'https://ueapp-oss-static.leapmotor.com/fixture-owner.png';
const legacyPicture = 'https://ueapp-oss-static.leapmotor.com/fixture-legacy.png';
const marketReads = [];
let catalogReads = 0;
let legacyPictureReads = 0;
const nonce = Buffer.alloc(16, 11).toString('base64url');
let moduleRights = '100,200,300,400';
const defaultCommandRights = '110,120,130,161,170,171,180,192,193,230,240,301,320,360,361,370,440';
let commandRights = defaultCommandRights;
let boundOwner = false, sentrySignal = 0, sentryAbilities;
if (sentryOnly) {
  boundOwner = true;
  sentryAbilities = ['50'];
  commandRights += ',400';
  commandStatus = 'success';
}
let preparationPlans = [];
let includeSecondVehicle = false;
const viewer = new URL('../public/car3d-demo/', import.meta.url);
const assets = (directory, names) => Object.fromEntries(names.map(name => [name, readFileSync(new URL(name, directory))]));
const makeZip = files => Buffer.from(zipSync(files, { level: 0 })).toString('base64');
let appearanceFixture = '2d';
const appearanceDownloads = [];
const appearanceManifestIdentities = [];
let staleEnergyToken = '', rejectWeeklyEnergy = false, rateLimitEnergy = false, weeklyDrive = '8.2';
let weeklyEnergyReads = 0, failedDailyReads = 0, successfulDailyReads = 0;
const weeklyEnergyIdentities = [];
const appearanceManifest = { modelType: 3, shareBindUrl: ownerPicture, h5Key: 'viewer', srcKey: 'model',
  modelParam: { carType: 'C10', year: 2026, carTypeCode: '605激光雷达版', colorCode: 2 } };
const zip = process.env.LEAPMORE_TEST_3D === '1' ? {
  viewer: makeZip({ ...assets(viewer, ['index.js', 'FBX.worker.js']),
    ...assets(viewer, ['textures/', 'models/'].flatMap(dir => readdirSync(new URL(dir, viewer), { recursive: true, withFileTypes: true })
      .filter(item => item.isFile()).map(item => relative(fileURLToPath(viewer), join(item.parentPath, item.name))))) }),
  model: makeZip(assets(viewer, readdirSync(new URL('C10_2026/', viewer)).map(name => 'C10_2026/' + name))),
} : null;
const ended = Date.now() - 300_000, started = ended - 3_600_000;
const energyDay = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
let chargeRequests = 0;
let noChargeHistory = false;
const fuelRequests = [];
let soc = 73, reportedAt = Date.now() - 3_600_000, emptySignals = false, minExchange = 0, collectedAt = null;
if (sentryOnly) reportedAt = Date.now();
let recordSignals = {};
if (statsLayoutOnly) recordSignals[1318] = 9411; // Live odometer differs from the mileage summary.
if (healthOnly) { reportedAt = Date.now(); recordSignals[48] = 0; }
let rejectSession = false;
let openings = { 1298: 0, 1281: 1, 1693: 2, 1694: 0, 1695: 0, 1696: 0, 1724: 100 };
if (b01ControlOnly) openings[1298] = 1;
if (windowControlOnly) openings[1693] = 0;
const upgradeReadIdentities = [];
let reloginWithMixedBase64 = false;
const secondPreheat = { set_id: 'another-plan', on: '0', start_time: '2026-11-27 09:00:00', days: [], preserved: true };
let preheatPlans = [{ set_id: 'preheat-test', on: '1', start_time: '2026-11-26 07:00:00', days: [1] }, secondPreheat];
const carToken = count => 'eyJhbGciOiJub25lIn0.' + Buffer.from(JSON.stringify({ fixture: count, device: 'local-browser-test' })).toString('base64url') + '.' + nonce;
const expectedPin = token => {
  const middle = text => createHash('md5').update(text).digest('hex').slice(8, 24);
  const cipher = createCipheriv('aes-128-cbc', middle(token.slice(0, 32)), middle(token.slice(32, 64)));
  return Buffer.concat([cipher.update('654321'), cipher.final()]).toString('base64');
};

async function open() {
  const tab = await browser('about:blank');
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: 'delete AbortSignal.prototype.throwIfAborted; delete AbortSignal.timeout;' });
  tab.on('Fetch.requestPaused', ({ request, requestId }) => {
    const url = new URL(request.url), path = url.pathname;
    if (pinOnly && url.origin === origin && path === '/src/platform/secure.ts') {
      if (url.searchParams.has('real-storage')) return void tab.send('Fetch.continueRequest', { requestId });
      // Replace just the system prompt. Use the normal web fixture store for all PIN reads and writes.
      const source = `
        export * from './secure.ts?real-storage';
        import { secureGet } from './secure.ts?real-storage';
        export const biometricsAvailable = async () => true;
        export async function secureGetWithBiometrics(key, action) {
          window.prompts ??= [];
          window.prompts.push(action);
          const response = await new Promise(resolve => { window.finishPrompt = resolve; });
          if (response === 'cancel') throw { code: 'BIOMETRIC_CANCELLED' };
          if (response === 'failed') throw new Error('生物识别未通过');
          return response === 'approve' ? secureGet(key) : null;
        }`;
      return void tab.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
        responseHeaders: [{name:'Content-Type',value:'text/javascript'}], body:Buffer.from(source).toString('base64') });
    }
    const headers = Object.fromEntries(Object.entries(request.headers).map(([key, value]) => [key.toLowerCase(), value]));
    let data = {}, status = 200, code, binary, payload, contentType, replyDelay = 0;
    if (request.method === 'OPTIONS') status = 204;
    else if (rejectSession && ['/signal/info/query', '/account/v1/login', '/appuseroperate/getnewtoken'].some(suffix => path.endsWith(suffix))) code = 302002004;
    else if (state401 && path.endsWith('/signal/info/query')) { status = 401; deniedStateReads++; }
    else if (recoveryOnly && path.endsWith('/appuseroperate/getnewtoken')) {
      accountRefreshes++;
      code = accountRefreshCode;
      data = { token: access, refreshToken: 'fixture-refresh', tokenExpired: 7200 };
    }
    else if (route503 && path.endsWith('/v1/vehicle/getCarRoute')) { status = 503; routeRequests++; }
    else if (movedRegion && headers.deviceid === 'fixture-device' && path.endsWith('/signal/info/query') && headers['content-type']?.includes('json')) status = 404;
    else if ((rejectSignedReads || staleReadToken && headers.token === staleReadToken) &&
      ['/v1/vehicle/list', '/signal/info/query'].some(suffix => path.endsWith(suffix))) {
      signatureRejections++;
      code = 302010205;
    }
    else if (url.hostname === 'restapi.amap.com' && path.endsWith('/regeo')) {
      reverseLookups.push(url.searchParams.get('location'));
      payload = { status:'1', regeocode:{ formatted_address:amapAddress, addressComponent:{citycode:'021',adcode:'310115'} } };
    }
    else if (url.hostname === 'restapi.amap.com' && path.endsWith('/weatherInfo')) {
      weatherRequests.push([url.searchParams.get('city'), url.searchParams.get('extensions')]);
      payload = weatherFailure ? { status:'0' } : { status:'1', lives:[{ adcode:'310115', weather:'多云', temperature:'18', reporttime:weatherReport }] };
    }
    else if (url.hostname === 'restapi.amap.com' && path.endsWith('/around')) payload = {status:'1', pois:[{
      id:'nearby', name:'验收附近车站', cityname:'上海市', adname:'浦东新区', location:'121.471,31.231' }]};
    else if (url.hostname === 'restapi.amap.com' && path.endsWith('/inputtips')) {
      searchCity = url.searchParams.get('city');
      searchLocation = url.searchParams.get('location');
      payload = { status:'1', tips:[{
      id:'mock-library', name:'验收图书馆', district:'上海市浦东新区', address:'锦绣路200号', location:'121.471,31.231' }] };
    }
    else if (path.endsWith('/sendmessagecode')) requests.sms++;
    else if (path.endsWith('/check_login_with_phone')) {
      requests.signIn++;
      data = { appLoginVO: { token: access, accountId: 'fixture-account', expiresIn: 7200, refreshToken: 'fixture-refresh' } };
    } else if (path.endsWith('/account/v1/login')) {
      requests.exchange++;
      if (rejectNextExchange) {
        rejectNextExchange = false;
        code = 302002004;
      } else {
        const token = retainedPinToken || carToken(requests.exchange);
        if (retainedPinToken) rotatedPinSignature = true;
        data = { ...(distinctIdentities && {accountId:'fixture-vehicle-user'}),
          accessToken: reloginWithMixedBase64 ? token.replace(/\.[^.]+$/, '.-___') : token,
          signParam: reloginWithMixedBase64 ? { r2: '+//A', r3: '/+7d' } :
            { r2: rotatedPinSignature ? renewedPinKey.toString('base64url') : nonce, r3: nonce },
          tokenExpireTime: !upgradeOnly && !energyRecoveryOnly && !t03ControlOnly && !b01ControlOnly && !windowControlOnly && requests.exchange === 1 ? 1 : 7200 };
      }
    } else if (path.endsWith('/v1/vehicle/list')) {
      if (distinctIdentities && !upgradeOnly) assert.equal(headers.userid, 'fixture-account');
      if (windowQuery?.measure) {
        windowQuery.listStartedAt = Date.now();
        replyDelay = 450;
      }
      data = { [boundOwner ? 'bindcars' : 'sharedcars']: [
      { ...vehicle, ...(t03 ? { carType: t03ControlOnly ? undefined : 'T03', seriesName: 'T03' } : {}), moduleRights, rightList: commandRights, abilities: sentryAbilities ?? vehicle.abilities },
      ...(includeSecondVehicle ? [{ ...secondVehicle, moduleRights }] : []),
      ] };
    } else if (path.endsWith('/v1/vehicle/getCarRoute')) {
      routeRequests++;
      const vin = url.searchParams.get('vin');
      assert.ok([vehicle.vin, secondVehicle.vin].includes(vin));
      data = { vin, appRegion: 'https://appgateway.leapmotor.com', appCenter: 'https://appgateway.leapmotor.com' };
    }
    else if (path.endsWith('/appremotectl/getappointment')) {
      assert.ok([vehicle.vin, secondVehicle.vin].includes(url.searchParams.get('carvin')));
      assert.ok(['161', '361'].includes(url.searchParams.get('cmdid')));
      const { signStr, ...query } = Object.fromEntries(url.searchParams);
      const signed = { ...query, token: headers.deviceid === 'fixture-device' ? 'fixture' : access };
      assert.equal(signStr, createHash('md5').update(Object.keys(signed).sort().map(key => signed[key]).join('')).digest('hex').slice(8, 24));
      data = JSON.stringify({ controls: url.searchParams.get('cmdid') === '361' ? preparationPlans : preheatPlans });
    }
    else if (path.endsWith('/signal/info/query')) {
      if (wakeNetworkTest) {
        const now = Date.now();
        wakeNetworkTest.startedAt ??= now;
        wakeNetworkTest.attempts.push(now - wakeNetworkTest.startedAt);
        if (now - wakeNetworkTest.startedAt < wakeNetworkTest.downForMs) {
          void tab.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' });
          return;
        }
      }
      if (recoveryOnly && headers.deviceid !== 'fixture-device') assert.equal(headers.userid, expectedStateUser);
      if (windowControlOnly) assert.equal(headers.userid, 'fixture-account');
      if (windowQuery?.measure) windowQuery.stateStartedAt ??= Date.now();
      if (upgradeOnly) upgradeReadIdentities.push(headers.userid);
      if (lockQuery?.sent && lockQuery.delayTelemetry) {
        lockQuery.telemetryStarted = true;
        replyDelay = lockQuery.delayTelemetry;
      }
      if (t03) {
        if (!(recoveryOnly && t03 === 'numbered')) assert.equal(headers.cartype, 'T03');
        if (t03 === 'numbered') {
          data = { vin: vehicle.vin, collectTime: '2026-10-20 08:09:10',
            signalMap: { 1204: 62, 1298: true, 3724: 120.5, 3725: 30.25 } };
        } else if (headers['content-type'].includes('json')) {
          regionReads++;
          data = { vin: vehicle.vin, signal: { sts: Date.now(), soc: '61', expectedMileage: 172, 2188: 0, totalMileage: 2445,
            speed: 0, gearStatus: 0, driverDoorLockStatus: true, bbcmBackDoorStatus: 'false', leftFrontWindowPercent: '18',
            rightFrontWindowPercent: 0, leftRearWindowPercent: 0, rightRearWindowPercent: 0, leftFrontTirePressure: 239,
            acSwitch: 'false', chargeState: 5, minSingleTemp: -3.5 } };
        } else code = t03 === 'signature' ? 302010205 : 100;
      } else if (minExchange && headers.token !== carToken(minExchange)) code = 302002004;
      else if (c10Regional && headers.deviceid === 'fixture-device' && !headers['content-type'].includes('json')) code = 100;
      else data = { collectTime: collectedAt ?? Date.now(), signalMap: emptySignals ? {} : { sts: windowControlOnly ? Date.now() : reportedAt, 100003: soc, 2188: 312, 1010: gear, 3636: sentrySignal,
        2: 121.47, 3: 31.23, 2646: 234, 2653: 235, 2660: 231, 1182: 0, 1186: 1, ...openings, ...recordSignals } };
    } else if (path.endsWith('/verifyoperatepwdnew')) {
      const form = new URLSearchParams(request.postData);
      assert.equal(form.get('vin'), vehicle.vin);
      assert.equal(form.get('oprpwd'), expectedPin(headers.token));
      assert.equal(headers.carvin, vehicle.vin);
      assert.match(headers['content-type'], /application\/x-www-form-urlencoded/i);
      if (recoveryOnly && headers.token !== stalePinToken || windowControlOnly) assert.equal(headers.userid, 'fixture-account');
      if (t03ControlOnly) assert.equal(headers.cartype, 'T03');
      if (b01ControlOnly) assert.equal(headers.cartype, 'B01');
      verifiedPins.push(form.get('oprpwd'));
      verifiedPinIdentities.push(headers.userid);
      const incompatibleIdentity = b01RequiresVehicleIdentity && headers.userid === 'fixture-account';
      code = incompatibleIdentity || headers.token === stalePinToken && !rotatedPinSignature ? 302010205 : pinCode;
      status = pinHttpStatus;
    } else if (path.endsWith('/appremotectl')) {
      const form = new URLSearchParams(request.postData);
      assert.equal(form.get('carvin'), vehicle.vin);
      if (t03ControlOnly) assert.equal(headers.cartype, 'T03');
      if (b01RequiresVehicleIdentity) assert.equal(headers.userid, 'fixture-vehicle-user');
      if (windowControlOnly || recoveryOnly) assert.equal(headers.userid, 'fixture-account');
      assert.equal(form.get('oppwd'), verifiedPins.at(-1));
      assert.match(form.get('nonce'), /^\d{7}$/);
      const signedFields = Object.fromEntries(['acceptLanguage', 'channel', 'deviceType', 'source', 'timestamp', 'version', 'deviceId']
        .map(key => [key, headers[key.toLowerCase()]]));
      const fields = { ...Object.fromEntries(form), ...signedFields };
      const key = headers.deviceid === 'fixture-device' ? Buffer.from('ab'.repeat(16), 'hex') :
        rotatedPinSignature ? renewedPinKey : Buffer.alloc(16, 11);
      const sign = createHmac('sha256', key).update(Object.keys(fields).sort().map(key => fields[key]).join('')).digest('hex');
      assert.equal(headers.sign, sign);
      assert.equal(headers.digest, sign);
      remoteWrites.push([form.get('cmdid'), JSON.parse(form.get('state'))]);
      // The first receipt poll runs immediately, before the test's next timer tick.
      if (failWhenSent && form.get('cmdid') === failWhenSent) {
        commandStatus = 'failed';
        failWhenSent = undefined;
      }
      if (form.get('cmdid') === '400') sentrySignal = JSON.parse(form.get('state')).value === 'on' ? 1 : 0;
      if (form.get('cmdid') === '361') preparationPlans = JSON.parse(form.get('state')).controls;
      if (form.get('cmdid') === '161') preheatPlans = JSON.parse(form.get('state')).controls;
      data = 'mock-command-id';
      if (form.get('cmdid') === '110' && lockQuery) {
        lockQuery.sent = true;
        data = lockQuery.event ? { eventId: lockQuery.id } : lockQuery.id;
      }
      if (form.get('cmdid') === '230' && windowQuery) {
        windowQuery.sentAt = Date.now();
        data = windowQuery.event ? { eventId: windowQuery.id, sendtype: windowQuery.sendType } : windowQuery.id;
        openings[1693] = windowQuery.opens ? 2 : 0;
      }
      status = commandHttpStatus;
      code = commandCode;
    } else if (path.endsWith('/healthyCharging/control')) {
      const form = new URLSearchParams(request.postData);
      assert.equal(form.get('carvin'), vehicle.vin);
      assert.equal(form.get('oppwd'), verifiedPins.at(-1));
      remoteWrites.push(['healthyCharging', form.get('state')]);
    } else if (path.endsWith('/appremotectl/query')) {
      const id = url.searchParams.get('msgID');
      const commandQuery = [lockQuery, windowQuery].find(query => query?.id === id);
      if (commandQuery) {
        commandQuery.firstPollAt ??= Date.now();
        const regional = path.startsWith('/app/app-control-service/');
        commandQuery.polls.push(regional ? 'regional' : 'owner');
        if (regional) {
          const { signStr, ...query } = Object.fromEntries(url.searchParams);
          assert.equal(headers['xfx-cdn-cross-node'], access);
          assert.equal(query.deviceID, headers.deviceid);
          const signed = { ...query, token: access };
          assert.equal(signStr, createHash('md5').update(Object.keys(signed).sort().map(key => signed[key]).join('')).digest('hex').slice(8, 24));
        }
        if (commandQuery.ownerOnly && regional) status = 404;
        if (b01RequiresVehicleIdentity) assert.equal(headers.userid, 'fixture-vehicle-user');
        if (windowControlOnly || recoveryOnly) assert.equal(headers.userid, 'fixture-account');
        data = commandQuery.result;
      } else {
        assert.equal(id, 'mock-command-id');
        data = chargeCommandResult ?? { status: commandStatus };
      }
    }
    else if (path.endsWith('/charge/daily/detail/page')) {
      if (chargeCycleOnly || energyRecoveryOnly) assert.equal(headers.userid, 'fixture-account');
      const payload = JSON.parse(request.postData);
      chargeRequests++;
      assert.match(headers['content-type'], /application\/json/i);
      if (noChargeHistory || payload.vin === secondVehicle.vin) data = { total: 0, list: [] };
      else {
        assert.equal(payload.vin, vehicle.vin);
        const row = { chargeGunStartTs: started, chargeGunEndTs: ended, chargeInEnergy: '23.50', chargeType: 'QUICK',
          chargeStartLatitude: '31.12345', chargeStartLongitude: '121.23456' };
        data = { total: 2, list: payload.pageNum === 1 ? [row] : [row, { ...row, chargeGunStartTs: started - 86_400_000, chargeGunEndTs: ended - 86_400_000, chargeType: 'SLOW' }] };
      }
    } else if (path.endsWith('/vehicleinfo/commonConfig')) data = { config: { 3: { percent: '80', isEnable: '1', circulation: '1', beginTime: '23:00', endTime: '06:00', cycles: '1,1,1,1,1,1,1', recharge: 1 } } };
    else if (path.endsWith('/mileage/energy/detail')) {
      if (rateLimitEnergy) {
        assert.equal(headers.userid, 'fixture-account');
        status = 429;
        code = 302010205;
      } else data = { deliveryDays: 436, totalmileage: 9598, totalAccumulatedMileage: 604,
        totalEnergy: Number(url.searchParams.get('begintime')) < Date.now() - 365 * 86_400_000 ? 1935 : 81,
        detail: Array.from({ length: statsLayoutOnly ? 31 : 1 }, (_, i) => ({
          day: new Date(Date.parse(energyDay) - i * 86_400_000).toISOString().slice(0, 10),
          accumulatedMileage: String(40 + i), accumulatedEnergyConsume: 0,
        })) };
    }
    else if (path.endsWith('/getLastweekEC')) {
      assert.match(url.searchParams.get('begintime'), /^\d{10}$/);
      assert.match(url.searchParams.get('endtime'), /^\d{10}$/);
      data = { driverEC: '8.2', acEC: '1.2', otherEC: '.6' };
      if (energyRecoveryOnly) {
        const span = Number(url.searchParams.get('endtime')) - Number(url.searchParams.get('begintime'));
        if (span === 7 * 86_400 - 1) {
          weeklyEnergyReads++;
          weeklyEnergyIdentities.push(headers.userid);
          if (headers.token === staleEnergyToken) status = 401;
          else if (rejectWeeklyEnergy) code = 302010205;
          else data.driverEC = weeklyDrive;
        } else if (!failedDailyReads) {
          failedDailyReads++;
          status = 503;
        } else successfulDailyReads++;
      }
    }
    else if (path.endsWith('/getLastNweeks100kmECAndRank')) data = { rankResult: { rank: '8%', hundredKmEC: '21.3' } };
    else if (path.endsWith('/getPlugInLastNweeks100kmEC')) {
      fuelRequests.push(url.searchParams.get('carvin'));
      data = { oc100km: 6.2 };
    }
    else if (path.endsWith('/love_car_default_header.txt')) {
      catalogReads++;
      payload = { carIntroduction: [{ carName: 'C10',
        actionButtons: [{ jumpUrl: 'https://www-app.leapmotor.cn/configuration-v4.html?carCode=fixture-C10' }] }] };
    }
    else if (path === '/mallResourceConfig/getByCode') {
      const code = url.searchParams.get('code');
      assert.ok(['fixture-C10', 'C10', 'C11', '2021C10', '2022C10', '2024C10', '2026C10'].includes(code));
      data = ['2021C10','2024C10'].includes(code) ? null : { carType: code === '2022C10' ? 'historical-exact' :
        code === 'C10' ? 'c10-archive' : code === 'C11' ? 'c11-mall-type' : 'c10-mall-type' };
    }
    else if (path.endsWith('/resourceConfig/getByCode') || path.endsWith('/getSaleVehicleEdition') || path.endsWith('/getVehicleConfig')) data = null;
    else if (path.includes('/getVehicleModelSeatList') && url.searchParams.get('carType') === 'historical-exact') {
      data = path.endsWith('V4') ? { modelList: [
        { carModel: 'exact-only', vehicleYear: 2022, vehicleModel: '历史款', vehicleSpecs: '纯电', carTypeImgsDemo: whiteRender },
        { carModel: 'different-year', vehicleYear: 2025, vehicleModel: '其他年款', vehicleSpecs: '纯电' },
      ] } : [];
    }
    else if (path.includes('/getVehicleModelSeatList') && url.searchParams.get('carType') === 'c11-mall-type') data = [];
    else if (path.includes('/getVehicleModelSeatList') && url.searchParams.get('carType') === 'c10-archive') {
      data = path.endsWith('V4') ? { modelList: [] } : [{ pureEVList: [
        { carModel: 'c10-legacy', vehicleYear: '2024款', vehicleModel: '测试舒享版' },
      ] }];
    }
    else if (path.endsWith('/getVehicleModelSeatListV4')) {
      assert.equal(url.searchParams.get('carType'), 'c10-mall-type');
      assert.equal(url.searchParams.get('platform'), '3');
      data = { modelList: [
        { carModel: 'c10-bev', vehicleYear: 2026, vehicleModel: '测试长续航版', vehicleSpecs: '纯电' },
        { carModel: 'c10-reev', vehicleYear: 2026, vehicleModel: '测试长续航版', vehicleSpecs: '增程' },
      ] };
    }
    else if (path.endsWith('/getVehicleModelSeatList')) data = [];
    else if (path.endsWith('/getVehicleProductConfigV4') || path.endsWith('/getVehicleProductConfig')) {
      const type = url.searchParams.get('carType');
      marketReads.push(type);
      if (type === 'c10-bev') data = { vehicleYear: 2026, vehicleModel: '测试长续航版', vehicleSpecs: '纯电',
        outColor: [{ color: '测试绿', appearanceCarImgs: greenRender }, { color: '测试蓝', slideshowImgsPc: blueRender },
          { color: '不可信图片', image: 'https://example.invalid/unsafe.png' }] };
      else if (type === 'c10-legacy' && path.endsWith('/getVehicleProductConfig')) data = { vehicleYear: 2024, vehicleModel: '测试舒享版',
        outColor: [{ color: '经典白', appearanceCarImgs: whiteRender }] };
    }
    else if (url.hostname === 'ueapp-oss-static.leapmotor.com') {
      binary = readFileSync(new URL('../public/assets/c10.png', import.meta.url)).toString('base64');
      contentType = 'image/png';
    }
    else if (path.endsWith('/carpicture/3d/key')) {
      if (!t03 && url.searchParams.get('vin') === vehicle.vin) assert.equal(headers.cartype, vehicle.carType);
      assert.equal(url.searchParams.has('year'), false);
      if (appearanceOnly) replyDelay = 250;
      if (appearanceOnly && appearanceFixture !== 'signature-recovery') assert.equal(headers.userid, 'fixture-account');
      if (appearanceOnly && appearanceFixture !== '2d') {
        if (appearanceFixture === 'signature-recovery') {
          appearanceManifestIdentities.push(headers.userid);
          if (headers.userid === 'fixture-account') code = 302010205;
          else data = appearanceManifest;
        } else if (appearanceFixture === 'none') data = { modelType: 1, shareBindUrl: ownerPicture };
        else if (appearanceFixture === 'partial') data = { ...appearanceManifest, srcKey: '' };
        else if (appearanceFixture === 'legacy') data = { imageUrl: ownerPicture };
        else if (appearanceFixture === 'manifest-error') status = 503;
        else data = appearanceManifest;
      } else data = zip ? appearanceManifest : url.searchParams.has('deviceID')
        ? { modelParam: {}, h5Key: '', srcKey: '' } : { modelType: 2, modelVersion: '1.0', srcKey: '2d-only', imageUrl: ownerPicture };
    }
    else if (path.endsWith('/carpicture/key')) { legacyPictureReads++; data = { picUrl: legacyPicture }; }
    else if (path.endsWith('/carpicture/key/package') && appearanceOnly) {
      const key = url.searchParams.get('key');
      appearanceDownloads.push(key);
      assert.equal(headers.userid, appearanceFixture === 'signature-recovery' ? 'fixture-vehicle-user' : 'fixture-account');
      if (appearanceFixture === 'download-error') status = 503;
      else if (key === 'viewer') binary = makeZip({ 'index.js': Buffer.from(appearanceFixture === 'broken-render'
        ? 'window.newInit = () => { throw new Error("fixture viewer error"); };'
        : 'window.newInit = () => { window.onFirstFrame(); window.onFullCarLoaded(); };') });
      else binary = makeZip({ 'C10_2026/fixture_full_car.fbx': new Uint8Array([1]) });
    }
    else if (path.endsWith('/carpicture/key/package') && zip) binary = zip[url.searchParams.get('key')];
    else status = 404;
    const responseHeaders = [
      { name: 'Content-Type', value: contentType ?? (binary ? 'application/zip' : 'application/json') }, { name: 'Access-Control-Allow-Origin', value: origin },
      { name: 'Access-Control-Allow-Headers', value: headers['access-control-request-headers'] ?? '*' },
      { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
    ];
    const reply = () => void tab.send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders,
      ...(status !== 204 ? { body: binary ?? Buffer.from(JSON.stringify(payload ?? { code: code ?? (status === 200 ? 0 : status), data })).toString('base64') } : {}),
    }).catch(error => {
      // Navigating away can cancel a paused request before CDP delivers the fixture.
      if (error.message !== 'Invalid InterceptionId.') tab.errors.push(error.message);
    });
    if (statsLayoutOnly && /mileage\/energy|getLastweekEC|AndRank/.test(path)) {
      const lifetime = path.endsWith('/mileage/energy/detail') && Number(url.searchParams.get('begintime')) < Date.now() - 365 * 86_400_000;
      replyDelay = lifetime ? 550 : 100;
    }
    if (replyDelay) setTimeout(reply, replyDelay); else reply();
  });
  await tab.send('Fetch.enable', { patterns: [
    ...[...carHosts, ...marketHosts, 'restapi.amap.com'].map(host => ({ urlPattern: 'https://' + host + '/*' })),
    ...(pinOnly ? [{urlPattern: origin + '/src/platform/secure.ts*'}] : []),
  ] });
  return tab;
}

async function text(tab, pattern, timeoutMs = 7500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const visible = await tab.run('document.body.innerText');
    if (pattern.test(visible)) return;
    await wait(125);
  }
  assert.fail('页面未显示 ' + pattern + '，页面为 ' + await tab.run('document.body.innerText.slice(0, 480)'));
}
async function savedConfirmation(tab) {
  await until(tab, '!!document.querySelector("dialog[open] .confirm-sheet .confirm-btns .accent:enabled")');
  assert.equal(await tab.run('!!document.querySelector(".confirm-sheet .command-pin")'), false);
  assert.doesNotMatch(await tab.run('document.querySelector(".confirm-sheet").innerText'), /使用本机保存的操作密码|零跑远程控车/);
}
async function until(tab, expression) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await tab.run(expression)) return;
    await wait(125);
  }
  assert.fail('页面条件未满足 ' + expression);
}
const click = (tab, caption) => tab.run(`Array.from(document.querySelectorAll('button,a')).find(b => b.textContent.trim() === ${JSON.stringify(caption)}).click()`);
const fill = (tab, label, value) => tab.run(`(() => {
  const input = document.querySelector('[aria-label=' + ${JSON.stringify(JSON.stringify(label))} + ']');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event('input', { bubbles: true }));
})()`);
async function chooseC10Pack(tab) {
  await tab.click('.battery-picker-trigger');
  await until(tab, '!!document.querySelector(".battery-picker-options:not([hidden])")');
  await tab.run(`Array.from(document.querySelectorAll('.battery-picker-option')).find(option =>
    option.textContent.includes('67.0 kWh') && option.textContent.includes('可用容量')).click()`);
  await until(tab, 'document.querySelector(".vehicle-energy-sheet .battery-picker-option[aria-pressed=true]")?.textContent.includes("67.0 kWh")');
  assert.equal(await tab.run('document.querySelector(".vehicle-energy-sheet input").value'), '67');
}

let tab = await open();
sessionTests: try {
  await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage,indexeddb' });
  await tab.navigate((upgradeOnly ? new URL('v019/index.html', base).href : base) + '#/login');
  await tab.run(`import('/src/data/cloud/cloud3d.ts').then(module => module.dropCloud3D('fixture-car'))`);
  await until(tab, '!!document.querySelector(\'[aria-label="同意条款"]\')');
  await click(tab, '故障诊断与导出');
  await text(tab, /检测网络与车辆/);
  await click(tab, '检测网络与车辆');
  await text(tab, /跳过 · 未使用零跑账号登录/);
  if (upgradeOnly) await text(tab, /LeapMore 0\.1\.9/);
  assert.deepEqual(requests, { sms: 0, signIn: 0, exchange: 0 });
  await tab.run('location.hash="/login"');
  await until(tab, `!!document.querySelector('[aria-label="同意条款"]')`);
  await tab.click('[aria-label="同意条款"]');
  await fill(tab, '手机号', '13800001234');
  await click(tab, '获取验证码');
  await text(tab, /验证码已发送/);
  if (sentryOnly) {
    assert.equal(await tab.run('location.hash'), '#/login/code');
    assert.equal(await tab.run('!!document.querySelector("#login-phone")'), false);
    assert.equal(await tab.run('document.querySelector("#login-code").autocomplete'), 'one-time-code');
    assert.doesNotMatch(await tab.run('document.body.innerText + location.href'), /13800001234/);
    await fill(tab, '验证码', '12 34-567');
    assert.equal(await tab.run('document.querySelector(".login-code-slots").textContent'), '123456');
    await tab.click('.login-back');
    await until(tab, 'document.querySelector("#login-phone")?.value === "13800001234"');
    await click(tab, '继续输入验证码');
    await until(tab, 'document.querySelector("#login-code")?.value === ""');
    assert.equal(requests.sms, 1);
  }
  await fill(tab, '验证码', '654321');
  if (recoveryOnly) staleReadToken = carToken(1);
  await click(tab, '登录');
  await text(tab, /本地验收车辆/);
  if (recoveryOnly) {
    assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 2 });
    assert.equal(signatureRejections, 1);
    staleReadToken = '';
    signatureRejections = 0;
  }
  await click(tab, '进入车辆');
  if (pinOnly) {
    await text(tab, /选择电池容量|73%/);
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await tab.run('location.hash="/operation-pin"');
    await until(tab, '!!document.querySelector(".operation-page .source-opt.on")');
    assert.deepEqual(await tab.run('[...document.querySelectorAll(".source-opt b")].map(el=>el.textContent)'),
      ['点击验证', '密码或者指纹面容验证', '不二次确认']);
    await tab.click('.source-opt:nth-of-type(2)');
    await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "密码或者指纹面容验证"');
    await tab.run('location.hash="/home"');
    const find = '.home [aria-label=鸣笛寻车]';
    const password = 'document.activeElement?.ariaLabel === "零跑操作密码"';
    await until(tab, '!!document.querySelector(".home [aria-label=鸣笛寻车]")');
    await tab.click(find);
    await until(tab, password);
    assert.equal(await tab.run('document.querySelector("dialog h2").textContent'), '鸣笛寻车');
    assert.equal(await tab.run('!!document.querySelector(".confirm-sheet")'), false);
    await fill(tab, '零跑操作密码', '654321');
    commandStatus = 'success';
    await click(tab, '验证并发送');
    await until(tab, '!document.querySelector("dialog[open]")');
    assert.equal(remoteWrites.length, 1);
    for (const [i, outcome] of ['cancel', 'password', 'failed', 'approve'].entries()) {
      await tab.click(find);
      await until(tab, 'window.prompts?.length === ' + (i+1));
      assert.equal(await tab.run('window.prompts.at(-1)'), '鸣笛寻车');
      assert.equal(await tab.run('!!document.querySelector("dialog[open]")'), false);
      assert.equal(remoteWrites.length, 1);
      await tab.run('window.finishPrompt(' + JSON.stringify(outcome) + ')');
      if (outcome === 'password' || outcome === 'failed') {
        await until(tab, password);
        assert.equal(await tab.run('document.activeElement.value'), '');
        await click(tab, '取消');
      } else if (outcome === 'approve') {
        await text(tab, /操作成功|已受理|车端已确认/);
      }
      await until(tab, '!document.querySelector("dialog[open]")');
      assert.equal(remoteWrites.length, outcome === 'approve' ? 2 : 1);
    }
    assert.deepEqual(tab.errors, []);
    console.log('优先使用生物识别，未通过时直接聚焦密码框，取消时不发送，成功只发送一次。');
    break sessionTests;
  }
  if (healthOnly) {
    await text(tab, /选择电池容量|73%/);
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await text(tab, /73%/);
    await tab.run('location.hash="/charging"');
    const health = '.charge-options [aria-label=健康充电]';
    for (const target of [true, false]) {
      await until(tab, `!!document.querySelector('${health}[aria-checked=${!target}]:enabled')`);
      const before = remoteWrites.length;
      await tab.click(health);
      await until(tab, '!!document.querySelector("dialog[open] [aria-label=零跑操作密码],dialog[open] .confirm-btns button:last-child:enabled")');
      if (await tab.run('!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")')) await fill(tab, '零跑操作密码', '654321');
      await click(tab, '确认发送');
      await until(tab, '!!document.querySelector(".charge-option [role=status]") && !document.querySelector(".cmd-sheet")');
      await wait(1500);
      assert.ok(await tab.run(`!!document.querySelector('${health}[aria-checked=${!target}]:disabled')`));
      assert.ok(await tab.run('!!document.querySelector(".charge-options [aria-label=充电上限]:disabled")'));
      await tab.click(health);
      recordSignals[48] = Number(target); // Collection time advances, sts stays unchanged.
      await until(tab, `!!document.querySelector('${health}[aria-checked=${target}]:enabled')`);
      assert.equal(await tab.run('document.querySelector(".charge-options [aria-label=充电上限]").disabled'), target);
      assert.deepEqual(remoteWrites.slice(before), [['healthyCharging', String(Number(target))]]);
    }
    assert.deepEqual(tab.errors, []);
    console.log('健康充电延迟回传、开关防重、上限联动和双向切换通过。');
    break sessionTests;
  }
  if (sentryOnly) {
    await text(tab, /选择电池容量|73%/);
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await text(tab, /73%/);
    const slider = '[role=slider][aria-label=哨兵模式]';
    const expectMode = n => until(tab, `!!document.querySelector('${slider}[aria-valuenow="${n}"]:enabled')`);
    const select = key => tab.run(`document.querySelector('${slider}').dispatchEvent(new KeyboardEvent('keydown', {key:'${key}',bubbles:true}))`);
    const confirm = async () => {
      await until(tab, '!!document.querySelector("dialog[open] [aria-label=零跑操作密码],dialog[open] .confirm-btns button:last-child:enabled")');
      if (await tab.run('!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")')) await fill(tab, '零跑操作密码', '654321');
      await click(tab, '确认发送');
      await text(tab, /车端已确认/);
      await until(tab, '!document.querySelector(".cmd-sheet")');
    };
    await click(tab, '控制');
    await expectMode(0);
    await tab.click('[aria-label=哨兵模式说明]');
    await text(tab, /回到前台/);
    assert.doesNotMatch(await tab.run('document.body.innerText'), /仅演示账号/);
    await tab.run('document.querySelector(".sentry-explanation").closest("dialog").dispatchEvent(new Event("cancel",{cancelable:true}))');
    await until(tab, '!document.querySelector(".sentry-explanation")');
    await tab.run('Promise.all(document.querySelector(".control-menu").getAnimations().map(a => a.finished)).then(() => true)');
    const { x, y } = await tab.run(`(() => {
      const rect = document.querySelector('${slider}').getBoundingClientRect();
      return { x: rect.left + 14, y: rect.top + rect.height / 2 };
    })()`);
    for (const [type, offset] of [['touchStart', 0], ['touchMove', 32], ['touchMove', 66], ['touchEnd', 66]]) {
      await tab.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + offset, y }] });
    }
    await text(tab, /确认保持哨兵模式/);
    await click(tab, '取消');
    await expectMode(0);
    assert.deepEqual(remoteWrites, []);
    await select('End');
    await confirm();
    await expectMode(2);
    await select('ArrowLeft');
    await expectMode(1);
    await select('End');
    await expectMode(2);
    assert.deepEqual(remoteWrites, [['400', { value: 'on' }]]);
    await tab.reload();
    await until(tab, 'document.querySelector(".hero-sentry")?.textContent === "保持哨兵"');
    assert.equal(await tab.run('!!document.querySelector(".confirm-sheet")'), false);
    await tab.run(`window.setSentryVisible = visible => {
      Object.defineProperty(document, 'visibilityState', {configurable:true, value:visible?'visible':'hidden'});
      Object.defineProperty(document, 'hidden', {configurable:true, value:!visible});
      document.dispatchEvent(new Event('visibilitychange'));
    }`);
    const resume = async () => {
      reportedAt = Date.now();
      await tab.run('setSentryVisible(false);setSentryVisible(true);setSentryVisible(true)');
    };
    gear = 3;
    sentrySignal = 0;
    await resume();
    await until(tab, '!document.querySelector(".hero-sentry")');
    assert.equal(await tab.run('!!document.querySelector(".confirm-sheet")'), false);
    gear = 0;
    await resume();
    await text(tab, /已设置保持哨兵/);
    assert.equal(remoteWrites.length, 1);
    await tab.run('setSentryVisible(false)');
    await until(tab, '!document.querySelector(".confirm-sheet")');
    await resume();
    await text(tab, /已设置保持哨兵/);
    await confirm();
    assert.equal(remoteWrites.length, 2);
    await until(tab, 'document.querySelector(".hero-sentry")?.textContent === "保持哨兵"');
    // Instant controls may resume without a prompt, but only once per fresh parked report.
    await tab.run('location.hash="/operation-pin"');
    await text(tab, /不二次确认/);
    await tab.click('.operation-warning');
    await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "不二次确认"');
    await tab.run('location.hash="/home"');
    await text(tab, /73%/);
    sentrySignal = 0;
    reportedAt = Date.now();
    await tab.reload();
    await text(tab, /车端已确认/);
    await until(tab, '!document.querySelector(".cmd-sheet")');
    assert.deepEqual(remoteWrites, Array(3).fill(['400', { value: 'on' }]));
    await tab.run('location.hash="/operation-pin"');
    await text(tab, /不二次确认/);
    await tab.click('.source-opt:first-of-type');
    await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "点击验证"');
    await tab.run('location.hash="/home"');
    await text(tab, /73%/);
    await click(tab, '控制');
    await expectMode(2);
    await tab.click(slider);
    await text(tab, /关闭哨兵模式/);
    await confirm();
    await expectMode(0);
    assert.deepEqual(remoteWrites.at(-1), ['400', { value: 'off' }]);
    await tab.reload();
    await text(tab, /73%/);
    await click(tab, '控制');
    await expectMode(0);
    assert.equal(remoteWrites.length, 4);
    await select('End');
    await text(tab, /确认保持哨兵模式/);
    commandRights = defaultCommandRights;
    await click(tab, '确认发送');
    await text(tab, /没有哨兵模式授权/);
    assert.equal(remoteWrites.length, 4);
    assert.deepEqual(tab.errors, []);
    console.log('主账号哨兵三档、取消、重新打开、前台驻车检查、行驶跳过、权限复核通过。');
    break sessionTests;
  }
  if (t03ControlOnly || b01ControlOnly || windowControlOnly) {
    const battery = t03ControlOnly ? /61%/ : new RegExp(soc + '%');
    await text(tab, new RegExp(battery.source + '|选择电池容量'));
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await text(tab, battery);
    const trigger = async (selector = '.hero-actions [aria-label=解锁车门]') => {
      await until(tab, '!!document.querySelector(' + JSON.stringify(selector + ':not(:disabled)') + ')');
      await tab.click(selector);
      const passwordField = '!!document.querySelector("dialog [aria-label=零跑操作密码]")';
      await until(tab, passwordField + ' || !!document.querySelector(".confirm-sheet .confirm-btns .accent:enabled")');
      if (await tab.run(passwordField)) await fill(tab, '零跑操作密码', '654321');
      await click(tab, '确认发送');
    };
    if (windowControlOnly) {
      const start = () => trigger('.hero-actions .circ[aria-label^="车窗"]');
      windowQuery = { id: 'window-vent-event', event: true, sendType: '0', result: { state: 0 }, polls: [], measure: true };
      await start();
      await text(tab, /等待车辆确认/);
      windowQuery.result = { state: 1 };
      await text(tab, /车端已确认/);
      assert.deepEqual([...new Set(windowQuery.polls)], ['regional']);
      assert.ok(Math.abs(windowQuery.stateStartedAt - windowQuery.listStartedAt) < 400);
      assert.ok(windowQuery.firstPollAt - windowQuery.sentAt < 450);
      assert.deepEqual(remoteWrites, [['230', { value: '2' }]]);

      await tab.run('location.reload()');
      await text(tab, battery);
      windowQuery = { id: 'window-vent-message', ownerOnly: true, result: { state: '1' }, polls: [] };
      await start();
      await text(tab, /车端已确认/);
      assert.deepEqual(windowQuery.polls, ['regional', 'owner']);

      await tab.run('location.reload()');
      await text(tab, battery);
      windowQuery = { id: 'window-vent-without-ack', event: true, sendType: '0', result: { state: 0 }, polls: [], opens: true };
      await start();
      await text(tab, /车况显示车窗已打开，具体开度待确认/, 9_000);
      assert.deepEqual(remoteWrites, Array.from({ length: 3 }, () => ['230', { value: '2' }]));
      assert.equal(await tab.run('document.querySelector(".cmd-sheet")?.innerText.includes("车端已确认")'), false);
      console.log('C10 车窗微开支持两种数字回执，只有开关信号时提示开度待确认，每次只下发一条指令。');
      break sessionTests;
    }
    const before = requests.exchange;
    pinCode = t03ControlOnly ? 49 : 4;
    if (b01ControlOnly) pinHttpStatus = 401;
    await trigger();
    await text(tab, t03ControlOnly ? /零跑显示未设置操作密码/ : /零跑操作密码错误/);
    assert.equal(remoteWrites.length, 0);
    assert.equal(requests.exchange, before);
    const refusal = await tab.run(`import('/src/data/readDiagnostics.ts').then(module =>
      module.readFailure('fixture-account:fixture-car', 'control-pin'))`);
    assert.equal(refusal.httpStatus, pinHttpStatus);
    assert.equal(refusal.businessCode, pinCode);
    assert.doesNotMatch(JSON.stringify(refusal), /654321|fixture-account|fixture-car/);
    await click(tab, '关闭');

    pinCode = 0;
    pinHttpStatus = 200;
    if (b01ControlOnly) {
      b01RequiresVehicleIdentity = true;
      lockQuery = { id: 'b01-compatibility-pin', ownerOnly: true, result: 1, polls: [] };
      await trigger();
      await text(tab, /车端已确认/);
      assert.deepEqual(verifiedPinIdentities, ['fixture-account', 'fixture-account', 'fixture-vehicle-user']);
      assert.deepEqual(remoteWrites, [['110', { value: 'unlock' }]]);
      assert.deepEqual(lockQuery.polls, ['regional', 'owner']);
      assert.equal(requests.exchange, before);

      await until(tab, '!document.querySelector("dialog[open]")');
      commandCode = 302010205;
      await trigger();
      await text(tab, /零跑云未通过车端签名校验/);
      assert.deepEqual(verifiedPinIdentities, ['fixture-account', 'fixture-account', 'fixture-vehicle-user', 'fixture-vehicle-user']);
      assert.equal(remoteWrites.length, 2);
      assert.equal(requests.exchange, before);
      console.log('B01 默认登录账号身份，明确拒签后才用车辆服务身份，通过校验后只下发一次。');
      break sessionTests;
    }
    stalePinToken = carToken(before);
    retainedPinToken = stalePinToken;
    lockQuery = { id: 'vehicle-lock', result: 1, polls: [] };
    const priorRegionReads = regionReads;
    await trigger();
    await text(tab, /车端已确认/);
    assert.equal(requests.exchange, before + 1);
    if (t03ControlOnly) assert.ok(regionReads >= priorRegionReads + 2);
    assert.equal(verifiedPins.length, 3);
    assert.deepEqual(remoteWrites, [['110', { value: 'unlock' }]]);
    assert.equal(requests.signIn, 1);
    console.log('T03 区域车况与未设置密码验证通过，拒签后仅更新签名密钥也能完成一次指令提交。');
    break sessionTests;
  }
  if (upgradeOnly) {
    await text(tab, /73%|选择电池容量/);
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await text(tab, /73%/);
    assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 1 });
    assert.ok(upgradeReadIdentities.length && upgradeReadIdentities.every(identity => identity === 'fixture-vehicle-user'));
    console.log('0.1.9 实际登录并写入会话，使用车辆服务身份读取车况。');

    const beforeUpgrade = upgradeReadIdentities.length;
    await tab.navigate(new URL('v010/index.html#/states', base).href);
    await until(tab, '!!document.querySelector(\'a[href="#/states/identity"]\')');
    await click(tab, '检测网络与车辆');
    await text(tab, /读取授权车辆列表\s+成功.*读取所选车辆车况\s+成功/s);
    assert.ok(upgradeReadIdentities.slice(beforeUpgrade).includes('fixture-account'));
    assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 1 });
    console.log('同一会话原地升级到原版 0.1.10 后，默认改用登录账号身份，列表和车况均正常，未重新登录或换证。');

    const beforeFix = upgradeReadIdentities.length;
    soc = 74;
    reportedAt = Date.now();
    await tab.navigate(base + '#/home');
    await text(tab, /74%/);
    assert.ok(upgradeReadIdentities.slice(beforeFix).includes('fixture-account'));
    assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 1 });
    console.log('保留原会话切换到修复版后，继续以登录账号身份读取新车况。');

    reloginWithMixedBase64 = true;
    soc = 75;
    reportedAt = Date.now();
    await tab.navigate(new URL('v010/index.html#/login', base).href);
    await until(tab, '!!document.querySelector(\'[aria-label="同意条款"]\')');
    await tab.click('[aria-label="同意条款"]');
    await fill(tab, '手机号', '13800001234');
    await click(tab, '获取验证码');
    await text(tab, /验证码已发送/);
    await fill(tab, '验证码', '654321');
    await tab.click('.login form button[type=submit]');
    await text(tab, /本地验收车辆/);
    await click(tab, '进入车辆');
    await text(tab, /75%|选择电池容量/);
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await text(tab, /75%/);
    assert.deepEqual(requests, { sms: 2, signIn: 2, exchange: 2 });
    assert.equal(upgradeReadIdentities.at(-1), 'fixture-account');
    console.log('原版 0.1.10 重新登录通过共享解码器接受同一种格式的换证参数，身份选择仍为登录账号，主页读到新车况。');
    break sessionTests;
  }
  await text(tab, /选择电池容量/);
  assert.equal(await tab.run('document.querySelectorAll(".vehicle-energy-sheet input").length'), 1);
  assert.equal(await tab.run('document.querySelectorAll(".vehicle-energy-sheet select").length'), 0);
  assert.doesNotMatch(await tab.run('document.querySelector(".battery-picker-options").textContent'), /海外/);
  await click(tab, '保存并进入');
  await text(tab, /请选择车型容量或手动填写/);
  await tab.reload();
  await text(tab, /选择电池容量/);
  await chooseC10Pack(tab);
  await click(tab, '保存并进入');
  await text(tab, /73%/);
  if (cacheOnly) {
    await tab.run('location.hash="/mine"');
    await text(tab, /缓存管理/);
    const sibling = 'cloud3d-v6-browser-test-second-car';
    const unrelated = 'browser-test-unrelated-cache';
    const cacheName = JSON.stringify(fixtureModelCache);
    await tab.run(`(async () => {
      const cache = await caches.open(${cacheName});
      const id = ${cacheName}.slice('cloud3d-v6-'.length);
      await cache.put('/viewer/cloud/' + id + '/manifest.json',
        Response.json({ params: 'car=C10&year=2026', colors: [], defaultColor: '', viewerSha256: 'a'.repeat(64) }));
      await cache.put('/viewer/cloud/' + id + '/index.js',
        new Response('/* cached viewer fixture */', { headers: { 'Content-Type': 'text/javascript' } }));
      await caches.open(${JSON.stringify(sibling)});
      await caches.open(${JSON.stringify(unrelated)});
      location.hash = '/appearance';
    })()`);
    // The home view may have checked the model before the cache fixture was installed.
    await tab.reload();
    await text(tab, /清理模型缓存/);
    await click(tab, '清理模型缓存');
    await text(tab, /已清理下载的车模缓存/);
    assert.equal(await tab.run(`caches.has(${cacheName})`), false);
    assert.equal(await tab.run(`caches.has(${JSON.stringify(sibling)})`), true);

    await tab.run('location.hash="/amap"');
    await until(tab, '!!document.querySelector(".amap-settings input:not(:disabled)")');
    assert.equal(await tab.run('!!document.querySelector(".amap-key-sheet")'), false);
    await fill(tab, '高德地图 Key', '1'.repeat(32));
    await until(tab, 'document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
    await tab.run('location.hash="/location"');
    await text(tab, new RegExp(amapAddress));
    const requestsBeforeClear = reverseLookups.length;
    await tab.run('location.hash="/mine"');
    await text(tab, /缓存管理/);
    await click(tab, '缓存管理');
    await until(tab, '!!document.querySelector(".cache-settings .btn.secondary")');
    await tab.run(`window.originalCacheDelete = CacheStorage.prototype.delete;
      CacheStorage.prototype.delete = function (name) {
        if (name === ${JSON.stringify(sibling)}) return Promise.reject(new DOMException('缓存无法删除', 'InvalidStateError'));
        return window.originalCacheDelete.call(this, name);
      };`);
    await click(tab, '清理缓存');
    await tab.click('dialog[open] .confirm-btns button:last-child');
    await text(tab, /车模缓存未能完全清理，请重试。\s*已清理地址查询缓存/);
    assert.equal(await tab.run(`caches.has(${JSON.stringify(sibling)})`), true);
    await tab.run('CacheStorage.prototype.delete = window.originalCacheDelete');
    await click(tab, '清理缓存');
    await tab.click('dialog[open] .confirm-btns button:last-child');
    await text(tab, /已清理车模缓存。\s*没有可清理的地址查询缓存/);
    assert.equal(await tab.run(`caches.has(${JSON.stringify(sibling)})`), false);
    assert.equal(await tab.run(`caches.has(${JSON.stringify(unrelated)})`), true);
    await tab.run(`caches.delete(${JSON.stringify(unrelated)})`);
    await tab.click('.settings-back [aria-label=返回]');
    await tab.run('location.hash="/location"');
    await text(tab, new RegExp(amapAddress));
    assert.ok(reverseLookups.length > requestsBeforeClear, '清理后重新获取地址，高德 Key 仍然有效');
    assert.deepEqual(tab.errors, []);
    console.log('车辆外观按车清理，缓存管理全量清理、部分失败、重试及重新获取地址通过。');
    break sessionTests;
  }
  if (statsLayoutOnly) {
    await text(tab, /选择电池容量|73%/);
    if (await tab.run('!!document.querySelector(".vehicle-energy-sheet")')) await click(tab, '稍后设置');
    await tab.run(`window.layouts = new Set(); window.cardEntrances = [];
      window.firstReadings = new Set(); window.rolling = new Set();
      const animate = Element.prototype.animate;
      Element.prototype.animate = function(frames, options) {
        if (this.matches('.energy-card > .card')) cardEntrances.push([this.parentElement.dataset.energyCard, options.delay]);
        if (this.matches('.energy-card .dm-glyph')) rolling.add(this.closest('.energy-card').dataset.energyCard);
        return animate.call(this, frames, options);
      };
      function measure() {
        const cards = [...document.querySelectorAll('.energy-screen:not([hidden]) .energy-card')];
        if (cards.length) layouts.add(cards.map(card => [card.offsetTop,card.offsetHeight].join(':')).join(','));
        for (const card of cards) {
          if (!['monthKm','totalKm','totalKwh'].includes(card.dataset.energyCard)) continue;
          const reading = card.querySelector('.dm-source')?.textContent ?? 'pending';
          firstReadings.add(card.dataset.energyCard + '=' + reading);
        }
        requestAnimationFrame(measure);
      }
      measure();location.hash='/energy'`);
    await until(tab, '!!document.querySelector(".energy-grid")');
    await until(tab, 'firstReadings.has("totalKm=9,598") && firstReadings.has("totalKwh=pending")');
    assert.ok(!await tab.run('firstReadings.has("totalKwh=1,935.0")'), '里程先于累计能耗显示');
    await until(tab, 'firstReadings.has("totalKwh=1,935.0") && rolling.has("totalKm") && rolling.has("monthKm")');
    assert.deepEqual(await tab.run('[...firstReadings].sort()'), [
      'monthKm=604.0', 'monthKm=pending', 'totalKm=9,598', 'totalKm=pending', 'totalKwh=1,935.0', 'totalKwh=pending',
    ], '等待汇总期间不显示临时小计或车辆快照');
    await until(tab, '!!document.querySelector(".trend-card .plot-series") && !!document.querySelector(".rank-progress")');
    await wait(350);
    const layouts = await tab.run('[...window.layouts]');
    assert.equal(layouts.length, 1, '图表到达前后布局应一致 ' + layouts.join(' / '));
    const entries = await tab.run('window.cardEntrances');
    assert.ok(entries.length >= 4);
    assert.ok(entries[0][1] < entries[1][1], '第二行在首行之后入场');
    assert.equal(entries[1][1], entries[2][1], '同一行同步出现');
    await tab.run('location.hash="/home"');
    await until(tab, 'document.querySelector(".energy-screen").hidden');
    await tab.run('location.hash="/energy"');
    await until(tab, '!document.querySelector(".energy-screen").hidden');
    await tab.run('firstReadings.clear()');
    await tab.click('[aria-label=刷新统计]');
    await until(tab, '!document.querySelector("[aria-label=刷新统计]").disabled');
    assert.ok(await tab.run('![...firstReadings].some(value => value.endsWith("=pending"))'), '刷新时保留已有数字');
    await tab.click('.stats-actions [aria-label=编辑]');
    await until(tab, '!!document.querySelector(".energy-card.editing")');
    await tab.click('.stats-actions [aria-label=完成]');
    await wait(150);
    assert.deepEqual(await tab.run('window.cardEntrances'), entries, '回到统计、刷新和编辑不重复入场');
    assert.deepEqual(tab.errors, []);
    console.log('延迟加载时统计卡片位置稳定，首次按行入场，切页、刷新与编辑不重播。');
    break sessionTests;
  }
  if (energyRecoveryOnly) {
    await tab.run(`localStorage.setItem('leapmore.energyCards', JSON.stringify({
      'fixture-car': {version: 2, cards: ['breakdown','trend','rank']}
    }));`);
    const before = requests.exchange;
    staleEnergyToken = carToken(before);
    await tab.run('location.hash="/energy"');
    const weeklyTotal = expected => until(tab, `document.querySelector('[data-energy-card=breakdown] .chart-head b')?.textContent === ${JSON.stringify(expected + ' kWh')}`);
    await weeklyTotal('10.0');
    assert.equal(requests.exchange, before + 1);
    assert.equal(weeklyEnergyReads, 2);
    assert.deepEqual(weeklyEnergyIdentities, ['fixture-account', 'fixture-account']);
    for (let attempt = 0; !successfulDailyReads && attempt < 30; attempt++) await wait(100);
    assert.equal(failedDailyReads, 1);
    assert.ok(successfulDailyReads > 0);

    rejectWeeklyEnergy = true;
    await tab.click('[aria-label="刷新统计"]');
    await text(tab, /更新失败，显示上次数据/);
    await weeklyTotal('10.0');
    assert.equal(requests.exchange, before + 2);
    assert.equal(weeklyEnergyReads, 6);
    assert.deepEqual(weeklyEnergyIdentities.slice(-4), ['fixture-account', 'fixture-vehicle-user', 'fixture-account', 'fixture-vehicle-user']);
    await until(tab, '!document.querySelector(\'[aria-label="刷新统计"]\').disabled');

    rejectWeeklyEnergy = false;
    weeklyDrive = '13.2';
    await tab.click('[aria-label="刷新统计"]');
    await weeklyTotal('15.0');
    assert.equal(weeklyEnergyReads, 7);
    assert.equal(weeklyEnergyIdentities.at(-1), 'fixture-account');
    assert.equal(requests.signIn, 1);
    await until(tab, '!document.querySelector(\'[aria-label="刷新统计"]\').disabled');

    rateLimitEnergy = true;
    const dailyBeforeLimit = successfulDailyReads;
    await tab.click('[aria-label="刷新统计"]');
    await until(tab, '!document.querySelector(\'[aria-label="刷新统计"]\').disabled');
    assert.equal(successfulDailyReads, dailyBeforeLimit);

    rateLimitEnergy = false;
    rejectWeeklyEnergy = true;
    await tab.run(`(() => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + 7 * 86_400_000;
      document.dispatchEvent(new Event('visibilitychange'));
    })()`);
    await text(tab, /更新失败，显示上次数据/);
    await weeklyTotal('15.0');
    assert.match(await tab.run("document.querySelector('[data-energy-card=breakdown] .composition-note').textContent"), /\d{4}-\d{2}-\d{2} – \d{4}-\d{2}-\d{2}/);
    console.log('周统计 401 自动换证，拒签或跨周读取失败时保留旧值，手动刷新绕过缓存；单日失败继续补拉，限流时停止。');
    break sessionTests;
  }
  if (appearanceOnly) {
    const modelStatus = state => until(tab, `!!document.querySelector('.vehicle-scene [data-model-status="${state}"]')`);
    const picture = () => until(tab, `document.querySelector('.vehicle-scene [data-model-status="2d"] img')?.currentSrc === ${JSON.stringify(ownerPicture)}`);
    const selection = label => until(tab, `document.querySelector('[aria-label="车模显示"] [aria-pressed="true"]')?.textContent === ${JSON.stringify(label)}`);
    await picture();
    assert.notEqual(await tab.run('JSON.parse(localStorage.getItem("leapmore.visualMode"))'), '2d');

    appearanceFixture = 'none';
    await tab.run('location.hash="/appearance"');
    await tab.reload();
    await modelStatus('missing');
    assert.equal(await tab.run('!!document.querySelector(".vehicle-scene img")'), false);
    await selection('自动 / 3D');
    await click(tab, '仅 2D');
    await picture();
    await tab.reload();
    await selection('仅 2D');
    await picture();

    appearanceFixture = 'partial';
    await click(tab, '自动 / 3D');
    await modelStatus('unavailable');
    assert.equal(appearanceDownloads.length, 0);
    assert.equal(await tab.run('!!document.querySelector(".vehicle-scene img")'), false);
    await tab.run('location.hash="/home"');
    await until(tab, '!!document.querySelector(".home-model[data-model-status=unavailable]")');

    const retry = async () => {
      await click(tab, '重新加载车模');
      await modelStatus('loading');
    };
    appearanceFixture = 'download-error';
    await retry();
    await modelStatus('unavailable');
    assert.deepEqual(appearanceDownloads, ['viewer']);
    assert.equal(await tab.run('!!document.querySelector(".vehicle-scene img")'), false);

    appearanceFixture = 'broken-render';
    await retry();
    await modelStatus('unavailable');
    await text(tab, /3D 车模暂不可用/);
    const beforeRepair = appearanceDownloads.length;
    appearanceFixture = 'signature-recovery';
    await retry();
    await modelStatus('full');
    assert.equal(appearanceDownloads.length, beforeRepair + 2);
    assert.deepEqual(appearanceManifestIdentities, ['fixture-account', 'fixture-vehicle-user']);

    appearanceFixture = 'manifest-error';
    await tab.reload();
    await modelStatus('full');
    assert.equal(appearanceDownloads.length, beforeRepair + 2);

    appearanceFixture = 'legacy';
    assert.equal(await tab.run(`(async () => {
      const cache = await caches.open(${JSON.stringify(fixtureModelCache)});
      const viewer = (await cache.keys()).find(request => new URL(request.url).pathname.endsWith('/index.js'));
      return cache.delete(viewer);
    })()`), true);
    await tab.reload();
    await picture();
    assert.notEqual(await tab.run('JSON.parse(localStorage.getItem("leapmore.visualMode"))'), '2d');
    assert.deepEqual(tab.errors, []);
    console.log('清单明确拒签后切换身份，两个素材包沿用同一身份，3D 渲染成功。2D 显示、缓存复用和手动切换回归通过。');
    break sessionTests;
  }
  if (chargeCycleOnly) {
    const card = '[data-energy-card="sinceChargeKm"]';
    await tab.run(`localStorage.setItem('leapmore.source', JSON.stringify('off'));
      localStorage.setItem('leapmore.energyCards', JSON.stringify({
        'fixture-car': {version: 2, cards: ['sinceChargeKm', 'sinceChargeKwh']}
      }));`);
    noChargeHistory = true;
    await tab.reload();
    await text(tab, /73%/);
    await tab.run('location.hash="/energy"');
    await until(tab, `document.querySelector(${JSON.stringify(card)})?.innerText.includes('暂无已完成充电')`);
    assert.equal(chargeRequests, 1);

    noChargeHistory = false;
    reportedAt = Date.now();
    recordSignals = { 1318: 105 };
    await tab.reload();
    await until(tab, `document.querySelector(${JSON.stringify(card)})?.innerText.includes('缺少里程数据')`);
    assert.equal(chargeRequests, 3);
    await tab.run(`import('/src/data/localDatabase.ts').then(db => db.saveDataset('cloud-frames:fixture-account:fixture-car', [
      { at: ${ended - 60_000}, changed: ['odometer'], data: { odometer: 100 } }
    ]))`);
    await tab.reload();
    await until(tab, `document.querySelector(${JSON.stringify(card)})?.innerText.includes('里程表差值')`);
    assert.equal(await tab.run(`Number(document.querySelector(${JSON.stringify(card + ' strong')}).textContent)`), 5);
    console.log('关闭App 后台记录时，仍可读取官方充电历史；缺少记录、缺少里程和有效里程可区分。');
    break sessionTests;
  }
  if (foregroundRecoveryOnly) {
    const beforeWake = { ...requests };
    const mockVisibility = () => tab.run(`(() => {
      let visible = true;
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visible ? 'visible' : 'hidden' });
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => !visible });
      window.setVehicleVisible = value => {
        visible = value;
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
      };
    })()`);
    await mockVisibility();
    await tab.run('setVehicleVisible(false)');
    wakeNetworkTest = { attempts: [], downForMs: 8_000 };
    soc = 78;
    reportedAt = Date.now();
    await tab.run('setVehicleVisible(true)');
    await text(tab, /正在重新读取车况 · 上次更新/);
    await text(tab, /73%/);
    assert.doesNotMatch(await tab.run('document.body.innerText'), /查看诊断/);
    try {
      await text(tab, /78%/, 15_000);
    } catch (error) {
      console.log('回前台后各次请求距首次请求的时间（毫秒）', wakeNetworkTest.attempts);
      throw error;
    }
    assert.equal(wakeNetworkTest.attempts.length, 4);
    assert.ok(wakeNetworkTest.attempts[1] >= 1_000);
    assert.doesNotMatch(await tab.run('document.body.innerText'), /查看诊断|显示上次车况|暂无车况/);

    wakeNetworkTest = { attempts: [], downForMs: 2_500 };
    soc = 79;
    reportedAt += 1;
    await tab.reload();
    await text(tab, /79%/, 8_000);
    assert.equal(wakeNetworkTest.attempts.length, 3);

    await mockVisibility();
    wakeNetworkTest = { attempts: [], downForMs: Infinity };
    await tab.click('[aria-label="刷新"]');
    await text(tab, /正在重新读取车况/);
    await tab.run('setVehicleVisible(false)');
    await wait(1_750);
    assert.equal(wakeNetworkTest.attempts.length, 1);
    wakeNetworkTest = undefined;
    soc = 80;
    reportedAt += 1;
    await tab.run(`(() => {
      const now = Date.now.bind(Date);
      window.restoreVehicleClock = () => { Date.now = now; };
      Date.now = () => now() + 31_000;
      setVehicleVisible(true);
    })()`);
    await text(tab, /80%/, 5_000);
    await tab.run('restoreVehicleClock()');

    wakeNetworkTest = { attempts: [], downForMs: Infinity };
    await tab.click('[aria-label="刷新"]');
    await text(tab, /正在重新读取车况 · 上次更新/);
    await text(tab, /未收到可读取的网络响应，显示上次车况\s*查看诊断/, 32_000);
    await text(tab, /80%/);
    assert.match(await tab.run('document.querySelector(".hero-title .sub span:last-child").textContent'), /^上次车况 · \d/);
    assert.ok(wakeNetworkTest.attempts.length >= 4 && wakeNetworkTest.attempts.length <= 7);
    assert.ok(wakeNetworkTest.attempts.every(at => at < 30_000));
    assert.deepEqual(requests, beforeWake);
    console.log('短暂中断后回前台、冷启动均自动恢复。持续断网时保留最后车况和更新时间，结束补查后显示诊断入口。');
    break sessionTests;
  }
  if (doorLockTimeoutOnly) {
    openings[1298] = 1;
    reportedAt = Date.now();
    await tab.click('[aria-label="刷新"]');
    await until(tab, 'document.querySelector(".hero-lock .lock-state span")?.textContent === "车门已锁"');
    await tab.run(`(() => {
      const fetchReal = window.fetch.bind(window);
      window.fetch = async (url, options) => {
        if (typeof url === 'string' && url.includes('/' + window.stallDoorRequest)) {
          window.stalledDoorRequests = (window.stalledDoorRequests ?? 0) + 1;
          // A native bridge may fail to settle even after the HTTP request's timeout.
          if (window.stallDoorRequest === 'appremotectl') await fetchReal(url, options);
          return new Promise(resolve => { window.replyDoorRequest = resolve; });
        }
        return fetchReal(url, options);
      };
      const schedule = window.setTimeout.bind(window);
      window.setTimeout = (callback, delay, ...args) => schedule(callback, delay === 30_000 ? 750 : delay, ...args);
    })()`);
    async function unlock() {
      await tab.click('.hero-actions [aria-label=解锁车门]');
      await until(tab, 'document.querySelector("dialog[open] h2")?.textContent === "确认解锁车门？"');
      if (await tab.run('!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")')) {
        await fill(tab, '零跑操作密码', '654321');
      }
      await click(tab, '确认发送');
    }
    await tab.run('window.stallDoorRequest = "signal/info/query"');
    await unlock();
    await until(tab, 'window.stalledDoorRequests >= 1');
    await text(tab, /准备控车超时，解锁指令未发送/, 3_000);
    assert.deepEqual(remoteWrites, []);
    await tab.run(`window.stallDoorRequest = null; window.replyDoorRequest(new Response(JSON.stringify({
      code: 0, data: { collectTime: Date.now(), signalMap: { 1298: 1 } }
    })))`);
    await click(tab, '关闭');

    await tab.run('window.stalledDoorRequests = 0; window.stallDoorRequest = "appremotectl"');
    await unlock();
    await until(tab, 'window.stalledDoorRequests === 1');
    await text(tab, /等待云端响应超时，无法确认零跑是否收到解锁指令/, 3_000);
    assert.deepEqual(remoteWrites, [['110', { value: 'unlock' }]]);
    await tab.run(`window.stallDoorRequest = null; window.replyDoorRequest(new Response(JSON.stringify({
      code: 0, data: { eventId: 'late-unlock-result' }
    })))`);
    await until(tab, 'document.querySelector(".cmd-sheet")?.dataset.step === "unconfirmed"');
    await click(tab, '查询车况');
    await text(tab, /已刷新车况，请核对车辆状态/);
    assert.deepEqual(remoteWrites, [['110', { value: 'unlock' }]]);
    lockQuery = { id: 'unlock-after-timeout', event: true, result: { state: 1 }, polls: [] };
    await unlock();
    await text(tab, /已解锁 · 车端已确认/);
    assert.deepEqual(remoteWrites, [['110', { value: 'unlock' }], ['110', { value: 'unlock' }]]);
    console.log('解锁发送前卡住、发送后丢失回调均退出转圈，迟到的响应不重发、不覆盖状态。');
    break sessionTests;
  }
  if (amapWeatherOnly) {
    await tab.run('location.hash="/climate"');
    await text(tab, /车内温度/);
    assert.equal(await tab.run('!!document.querySelector(".climate-weather")'), false);
    assert.deepEqual(weatherRequests, []);
    await tab.run('location.hash="/amap"');
    await until(tab, '!!document.querySelector(".amap-settings input:not(:disabled)")');
    await until(tab, '!!document.querySelector(\'[aria-label="高德地图 Key"]\')');
    await fill(tab, '高德地图 Key', '1'.repeat(32));
    await until(tab, 'document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
    await tab.run('location.hash="/location"');
    await text(tab, /上海市浦东新区锦绣路100号验收车位/);
    const before = reverseLookups.length;
    await tab.run('location.hash="/climate"');
    await until(tab, 'document.querySelector(".climate-weather")?.getAttribute("aria-label") === "室外 18℃ 多云"');
    assert.equal(reverseLookups.length, before);
    assert.deepEqual(weatherRequests, [['310115', 'base']]);
    await tab.run('location.hash="/mine"');
    await text(tab, /高德地图 Key/);
    await tab.run('location.hash="/climate"');
    await until(tab, '!!document.querySelector(".climate-weather")');
    assert.equal(weatherRequests.length, 1);
    weatherFailure = true;
    await tab.run('location.hash="/mine"');
    await text(tab, /高德地图 Key/);
    await tab.run('const weatherClock = Date.now.bind(Date); Date.now = () => weatherClock() + 31 * 60000; location.hash="/climate"');
    await until(tab, '!!document.querySelector(".climate-weather time")');
    assert.equal(weatherRequests.length, 2);
    await tab.run('location.hash="/mine"');
    await text(tab, /高德地图 Key/);
    await tab.run('location.hash="/climate"');
    await until(tab, '!!document.querySelector(".climate-weather time")');
    assert.equal(weatherRequests.length, 2);
    await tab.run('location.hash="/mine"');
    await text(tab, /高德地图 Key/);
    await tab.run('Date.now = () => weatherClock() + 121 * 60000; location.hash="/climate"');
    await text(tab, /车内温度/);
    assert.equal(await tab.run('!!document.querySelector(".climate-weather")'), false);
    console.log('空调天气复用区县缓存，30 分钟限频，失败回退并在两小时后隐藏。');
    break sessionTests;
  }
  if (widgetDirectOnly) {
    const scope = JSON.stringify(['fixture-account', vehicle.vin]);
    await tab.run(`(async () => {
      window.Capacitor.getPlatform = () => 'android';
      // Vite may have refreshed this module. Stub the instance actually loaded by the app.
      const widgets = performance.getEntriesByType('resource')
        .find(entry => new URL(entry.name).pathname === '/src/platform/widgets.ts');
      const { widgetBridge } = await import(widgets?.name ?? '/src/platform/widgets.ts');
      widgetBridge.directAvailable = async () => true;
      widgetBridge.update = async summary => { window.latestDesktopSummary = summary };
      const { setOperationAuth } = await import('/src/platform/operationAuth.ts');
      await setOperationAuth(${JSON.stringify(scope)}, 'verify');
      location.hash = '/mine';
    })()`);
    await click(tab, '桌面卡片与快捷方式');
    await text(tab, /桌面卡片与快捷方式/);
    const toggle = '[role="switch"][aria-label="小组件免密码控车"]';
    const shortcut = '[role="switch"][aria-label="快捷方式免密码控车"]';
    await until(tab, `!!document.querySelector('${toggle}:enabled[aria-checked="false"]')`);
    await tab.click(toggle);
    await fill(tab, '车辆操作密码', '654321');
    const before = remoteWrites.length;
    pinCode = 4;
    await click(tab, '验证并开启');
    await text(tab, /零跑操作密码错误/);
    assert.equal(await tab.run(`document.querySelector('${toggle}').getAttribute('aria-checked')`), 'false');
    pinCode = 0;
    await click(tab, '验证并开启');
    await until(tab, `!!document.querySelector('${toggle}[aria-checked="true"]') && !!window.latestDesktopSummary?.directTarget`);
    assert.deepEqual(await tab.run('JSON.parse(window.latestDesktopSummary.directTarget)'), ['cloud:fixture-account', vehicle.carId, vehicle.vin]);
    assert.equal(await tab.run('JSON.stringify(window.latestDesktopSummary).includes("654321")'), false);
    assert.equal(await tab.run('typeof window.latestDesktopSummary.canLocate'), 'boolean');
    assert.doesNotMatch(await tab.run('JSON.stringify(window.latestDesktopSummary)'), /"?(latitude|longitude|address|coordinates|lat|lng)"?:/i);
    assert.deepEqual(await tab.run(`(async () => {
      const auth = await import('/src/platform/operationAuth.ts');
      return [(await auth.operationAuth(${JSON.stringify(scope)})).mode,
        await auth.hasSurfacePin('widget', ${JSON.stringify(JSON.stringify(['fixture-account', secondVehicle.vin]))})];
    })()`), ['verify', false]);
    await tab.run('location.hash="/widget-action?action=find"');
    await text(tab, /确认鸣笛寻车/);
    await click(tab, '取消');
    assert.equal(remoteWrites.length, before);
    const quickFind = '/quick-action?' + new URLSearchParams({
      action: 'find', target: JSON.stringify(['cloud:fixture-account', vehicle.carId, vehicle.vin]),
    });
    const openFind = () => tab.run('location.hash=' + JSON.stringify(quickFind));
    await openFind();
    await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
    await click(tab, '取消');
    await tab.run('location.hash="/widgets"');
    await until(tab, `!!document.querySelector('${shortcut}:enabled[aria-checked="false"]')`);
    await tab.click(shortcut);
    await text(tab, /开启快捷方式免密码控车/);
    await fill(tab, '车辆操作密码', '654321');
    await click(tab, '验证并开启');
    await until(tab, `!!document.querySelector('${shortcut}[aria-checked="true"]')`);
    assert.equal(await tab.run(`document.querySelector('${toggle}').getAttribute('aria-checked')`), 'true');
    assert.equal(await tab.run(`(async () => {
      const auth = await import('/src/platform/operationAuth.ts');
      return auth.hasSurfacePin('shortcut', ${JSON.stringify(JSON.stringify(['fixture-account', secondVehicle.vin]))});
    })()`), false);
    await click(tab, '配置快捷方式');
    await until(tab, 'location.hash.startsWith("#/quick-controls?from=widgets")');
    await tab.run('location.hash="/widgets"');
    await until(tab, `!!document.querySelector('${shortcut}:enabled[aria-checked="true"]')`);
    await openFind();
    await savedConfirmation(tab);
    await click(tab, '取消');
    assert.equal(remoteWrites.length, before);
    await tab.run('location.hash="/widgets"');
    await until(tab, `!!document.querySelector('${toggle}:enabled[aria-checked="true"]')`);
    await tab.click(toggle);
    await until(tab, `!!document.querySelector('${toggle}[aria-checked="false"]') && !window.latestDesktopSummary?.directTarget`);
    assert.equal(await tab.run(`document.querySelector('${shortcut}').getAttribute('aria-checked')`), 'true');
    await tab.click(shortcut);
    await until(tab, `!!document.querySelector('${shortcut}[aria-checked="false"]')`);
    await openFind();
    await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
    await click(tab, '取消');
    assert.equal(remoteWrites.length, before);
    console.log('桌面卡片和系统快捷方式各自验证、保存和移除本车密码，快捷方式始终要求确认。');
    break sessionTests;
  }
  if (recoveryOnly) {
    await tab.run('location.hash="/mine"');
    await click(tab, '故障诊断与导出');
    await text(tab, /3D 车模诊断/);
    await tab.click('a[href="#/states/identity"]');
    await until(tab, `document.querySelector('[aria-label="车况读取身份"] button[aria-pressed="true"]:not(:disabled)')?.textContent === '登录账号身份'`);
    expectedStateUser = 'fixture-vehicle-user';
    soc = 74;
    await click(tab, '车辆服务身份');
    await text(tab, /已保存，车况已更新/);
    await tab.run('location.hash="/home"');
    await text(tab, /74%/);
    await tab.run('location.hash="/states/identity"');
    await tab.reload();
    await until(tab, `document.querySelector('[aria-label="车况读取身份"] button[aria-pressed="true"]:not(:disabled)')?.textContent === '车辆服务身份'`);
    await tab.click('[data-page-back]');
    await click(tab, '检测网络与车辆');
    await until(tab, '!document.querySelector(".diagnostic-card button.accent").disabled');
    const loggedIdentity = await tab.run(`Object.keys(localStorage).filter(key => key.startsWith('leapmore.networkDiagnostic.v4.'))
      .flatMap(key => JSON.parse(localStorage.getItem(key)).trace?.events ?? [])
      .some(event => event.operation === 'vehicle-state' && event.identity === 'vehicle' && event.identityMatchesLogin === false)`);
    assert.equal(loggedIdentity, true);
    await tab.click('a[href="#/states/identity"]');
    expectedStateUser = 'fixture-account';
    soc = 73;
    await click(tab, '登录账号身份');
    await text(tab, /已保存，车况已更新/);
    await tab.click('[data-page-back]');
    await text(tab, /3D 车模诊断/);
    console.log('车况默认使用登录账号身份。切换后主页显示新电量，重载保留车辆服务身份，诊断记录实际读取身份。');
    const beforeRotation = requests.exchange;
    staleReadToken = carToken(beforeRotation);
    minExchange = 0;
    await click(tab, '检测网络与车辆');
    await until(tab, '!document.querySelector(".diagnostic-card button.accent").disabled');
    await text(tab, /读取授权车辆列表\s+成功.*读取所选车辆车况\s+成功/s);
    assert.equal(requests.exchange, beforeRotation + 1);
    assert.equal(signatureRejections, 2);
    staleReadToken = '';
    rejectSignedReads = true;
    await click(tab, '检测网络与车辆');
    await until(tab, '!document.querySelector(".diagnostic-card button.accent").disabled');
    await text(tab, /读取所选车辆车况\s+零跑云未通过车端签名校验（HTTP 200）（业务码 302010205）/);
    assert.equal(requests.exchange, beforeRotation + 2);
    assert.equal(signatureRejections, 6);
    rejectSignedReads = false;
    await click(tab, '检测网络与车辆');
    await until(tab, '!document.querySelector(".diagnostic-card button.accent").disabled');
    await text(tab, /读取所选车辆车况\s+成功/);
    const beforeC10Routes = routeRequests;
    const setupRegionalClient = () => tab.run(`(async () => {
      const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
      const client = new LiveVehicleClient({accessToken: 'fixture', hkdfKeyHex: 'ab'.repeat(16), expiresAt:Date.now()+60000},
        {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
      const [vehicle] = await client.getVehicles();
      window.readRegionalState = () => client.getState(vehicle.id).then(state => state.soc, error => [error.kind, error.httpStatus]);
      return vehicle.carType;
    })()`);
    const regionalSoc = () => tab.run('window.readRegionalState()');
    c10Regional = true;
    assert.equal(await setupRegionalClient(), 'C10');
    assert.equal(await regionalSoc(), soc);
    assert.equal(await regionalSoc(), soc);
    assert.equal(routeRequests, beforeC10Routes + 1);
    c10Regional = false;
    movedRegion = true;
    assert.equal(await regionalSoc(), soc);
    movedRegion = false;
    await setupRegionalClient();
    c10Regional = true;
    route503 = true;
    assert.deepEqual(await regionalSoc(), ['service', 503]);
    route503 = false;
    assert.equal(await regionalSoc(), soc);
    c10Regional = false;

    const check = async () => {
      await click(tab, '检测网络与车辆');
      await until(tab, '!document.querySelector(".diagnostic-card button.accent").disabled');
      await text(tab, /读取授权车辆列表\s+成功.*读取所选车辆车况\s+成功/s);
    };
    const expireAccount = async () => tab.run(`(async () => {
      const {secureGet,secureSet}=await import('/src/platform/secure.ts');
      const session=await secureGet('leapmotor-session');
      session.account.expiresAt=Date.now()-1000;
      await secureSet('leapmotor-session',session);
    })()`);
    const beforeFallback = requests.exchange;
    await expireAccount();
    accountRefreshCode = 45;
    staleReadToken = carToken(beforeFallback);
    await check();
    assert.equal(accountRefreshes, 1);
    assert.equal(requests.exchange, beforeFallback + 1);
    staleReadToken = '';
    accountRefreshCode = 0;
    console.log('账号续期返回 45 后，一次车端交换恢复车辆列表及车况。');

    t03 = 'numbered';
    await check();
    t03 = 'signature';
    const beforeT03 = [requests.exchange, routeRequests, regionReads];
    await check();
    // Each diagnostic run also looks up the assigned region for the report.
    assert.deepEqual([requests.exchange, routeRequests, regionReads], [beforeT03[0] + 1, beforeT03[1] + 2, beforeT03[2] + 1]);
    await check();
    assert.deepEqual([requests.exchange, routeRequests, regionReads], [beforeT03[0] + 1, beforeT03[1] + 3, beforeT03[2] + 2]);
    console.log('T03 默认网关换证后继续拒签，自动读到区域 JSON 车况，后续复用该路由。');
    t03 = '';
    await check();

    const beforeExchangeAuth = requests.exchange, beforeAccountRetry = accountRefreshes;
    staleReadToken = carToken(beforeExchangeAuth);
    rejectNextExchange = true;
    await check();
    assert.equal(accountRefreshes, beforeAccountRetry + 1);
    assert.equal(requests.exchange, beforeExchangeAuth + 2);
    staleReadToken = '';
    await tab.run('location.hash="/home"');
    await until(tab, '!!document.querySelector(".hero-refresh:not(:disabled)")');
    state401 = true;
    const before401 = requests.exchange;
    await tab.click('.hero-refresh');
    await text(tab, /车辆服务暂未接受凭据/);
    assert.equal(deniedStateReads, 2);
    assert.equal(requests.exchange, before401 + 1);
    assert.equal(await tab.run('location.hash'), '#/home');
    state401 = false;
    soc = 81;
    reportedAt = Date.now();
    await text(tab, /81%/, 75000);
    assert.equal(requests.exchange, before401 + 1);
    assert.equal(requests.sms, 1);
    assert.equal(requests.signIn, 1);
    console.log('连续两次车况 401 后仍留在主页，下一轮自动轮询显示 81%，无额外登录。');

    const beforeControl = [requests.exchange, verifiedPins.length, remoteWrites.length];
    stalePinToken = carToken(requests.exchange);
    lockQuery = { id: 'pin-renewal-lock', result: 1, polls: [] };
    const lockButton = '.hero-actions [aria-label=解锁车门]';
    await tab.click(lockButton);
    await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
    await fill(tab, '零跑操作密码', '654321');
    await click(tab, '确认发送');
    await text(tab, /车端已确认/);
    assert.deepEqual([requests.exchange, verifiedPins.length, remoteWrites.length],
      [beforeControl[0] + 1, beforeControl[1] + 3, beforeControl[2] + 1]);
    await until(tab, '!document.querySelector("dialog[open]")');
    stalePinToken = '';

    commandCode = 302010205;
    await tab.click(lockButton);
    await savedConfirmation(tab);
    await click(tab, '确认发送');
    await text(tab, /零跑云未通过车端签名校验/);
    assert.deepEqual([requests.exchange, verifiedPins.length, remoteWrites.length],
      [beforeControl[0] + 1, beforeControl[1] + 4, beforeControl[2] + 2]);
    await click(tab, '关闭');
    commandCode = 0;
    lockQuery = undefined;
    console.log('密码校验收到签名拒绝后换证一次并发送一次。已提交的指令遇到签名拒绝也不会重发。');

    await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      const open = indexedDB.open.bind(indexedDB);
      let once = true;
      indexedDB.open = function(name, ...args) {
        if (once && name === 'leapmore-local-vault') { once = false; throw new DOMException('fixture', 'UnknownError'); }
        return open(name, ...args);
      };
    })()` });
    await tab.reload();
    await text(tab, /81%/);
    assert.equal(await tab.run('location.hash'), '#/home');
    rejectSession = true;
    await tab.click('.hero-refresh');
    await text(tab, /零跑账号登录已失效/);
    assert.equal(requests.sms, 1);
    console.log('临时存储故障自动恢复，账号与车端均确认失效时才提示重新登录。');
    break sessionTests;
  }
  await tab.run('location.hash="/records-source"');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "关闭记录"');
  assert.equal(chargeRequests, 0);
  await tab.click('.source-opt:first-of-type');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "App 后台记录"');
  await tab.run('location.hash="/home"');
  await text(tab, /73%/);
  if (!zip) {
    await until(tab, `document.querySelector('.home-model[data-model-status="2d"] img')?.currentSrc === ${JSON.stringify(ownerPicture)}`);
    assert.equal(await tab.run('document.querySelectorAll(".home-model iframe").length'), 0);
    assert.notEqual(await tab.run('JSON.parse(localStorage.getItem("leapmore.visualMode"))'), '2d');
  }
  await click(tab, '胎压');
  await text(tab, /200–270 kPa/);
  assert.equal(await tab.run('document.querySelector(".tire-3")?.dataset.pressureState'), 'missing');
  assert.equal(await tab.run('document.querySelector(".tire-3")?.ariaLabel'), '右后轮，未上报');
  await tab.click('dialog[open] [aria-label=关闭]');
  assert.doesNotMatch(await tab.run('document.body.innerText'), /数据可能过期|上次车况/);
  collectedAt = reportedAt;
  await tab.click('[aria-label="刷新"]');
  await text(tab, /上次车况/);
  collectedAt = null;
  await tab.click('[aria-label="刷新"]');
  await until(tab, 'document.querySelector(".hero-title .sub span:last-child")?.textContent.endsWith(" 更新")');
  const quickStates = () => tab.run(`Array.from(document.querySelectorAll('.hero-actions .circ'), button =>
    [button.parentElement.hasAttribute('data-open'), button.getAttribute('aria-description'), button.disabled])`);
  assert.deepEqual(await quickStates(), [
    [true, '车门未锁', false], [false, '车门未锁', false],
    [true, '后备箱未关', false], [true, '未关，开度未知', false], [true, '遮阳帘未关', false],
  ]);
  const unlockButton = '.hero-actions [aria-label=解锁车门]';
  const lockButton = '.hero-actions [aria-label=上锁车门]';
  const confirmControl = async () => {
    await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
    await fill(tab, '零跑操作密码', '654321');
    await tab.click('dialog[open] .confirm-btns .accent');
  };
  await tab.click(lockButton);
  await until(tab, '!!document.querySelector(".confirm-sheet")');
  assert.doesNotMatch(await tab.run('document.querySelector(".confirm-sheet").innerText'), /零跑远程控车/);
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  assert.equal(await tab.run('document.querySelector("dialog .confirm-btns button:last-child").disabled'), true);
  assert.equal(remoteWrites.length, 0);
  pinCode = 4;
  await confirmControl();
  await text(tab, /零跑操作密码错误/);
  assert.equal(remoteWrites.length, 0);
  await click(tab, '关闭');
  pinCode = 0;
  gear = 1;
  lockQuery = { id: 'owner-lock-id', ownerOnly: true, result: 0, polls: [], delayTelemetry: 3_000 };
  await tab.click(lockButton);
  await confirmControl();
  await text(tab, /云端已受理/);
  assert.deepEqual(remoteWrites, [['110', { value: 'lock' }]]);
  await text(tab, /等待车辆确认/);
  for (let i = 0; i < 25 && !lockQuery.telemetryStarted; i++) await wait(80);
  assert.equal(lockQuery.telemetryStarted, true);
  lockQuery.result = 1;
  await text(tab, /已上锁 · 车端已确认/, 2_300);
  assert.deepEqual(lockQuery.polls, ['regional', 'owner', 'owner']);
  assert.equal(await tab.run('document.querySelector(".hero-lock .lock-state span").textContent'), '车门已锁');
  assert.equal(openings[1298], 0);
  lockQuery = undefined;
  gear = 0;
  await until(tab, '!document.querySelector("dialog[open]")');
  openings[1298] = 1;
  reportedAt = Date.now() + 1;
  await tab.click('[aria-label="刷新"]');
  await until(tab, '!document.querySelector(".hero-tools button[aria-busy=true]")');
  openings[1298] = 0;
  reportedAt += 1;
  await tab.click('[aria-label="刷新"]');
  await until(tab, '!!document.querySelector(".lock-open-status")');
  await tab.run('location.hash="/widget-action?action=unlock"');
  await text(tab, /车门已解锁/);
  assert.equal(await tab.run('!!document.querySelector("dialog[open]")'), false, 'Unlock must never offer to lock the car');
  assert.equal(remoteWrites.length, 1);
  commandHttpStatus = 503;
  await tab.click(lockButton);
  await savedConfirmation(tab);
  assert.equal(await tab.run('!!document.querySelector("dialog [aria-label=零跑操作密码]")'), false);
  assert.doesNotMatch(await tab.run('document.querySelector("dialog").innerText'), /改用操作密码/);
  await click(tab, '确认发送');
  await text(tab, /无法确认零跑是否收到操作/);
  assert.equal(remoteWrites.length, 2);
  await click(tab, '关闭');
  commandHttpStatus = 200;
  await text(tab, /73%/);
  await tab.click(lockButton);
  await savedConfirmation(tab);
  await click(tab, '取消');
  openings[1298] = true;
  reportedAt = Date.now();
  await tab.click('[aria-label="刷新"]');
  await until(tab, 'document.querySelector(".hero-lock .lock-state span")?.textContent === "车门已锁"');
  await until(tab, `!document.querySelector(${JSON.stringify(unlockButton)})?.disabled && !document.querySelector('dialog[open]')`);
  lockQuery = { id: 'event-unlock-id', event: true, result: { state: 0 }, polls: [] };
  const writesBeforeUnlock = remoteWrites.length;
  await tab.click(unlockButton);
  await savedConfirmation(tab);
  await click(tab, '确认发送');
  await text(tab, /车门指令已发送，车辆待确认/);
  await until(tab, '!document.querySelector("dialog[open]")');
  assert.equal(await tab.run(`document.querySelector(${JSON.stringify(unlockButton)}).disabled`), true);
  assert.equal(await tab.run(`document.querySelector(${JSON.stringify(lockButton)}).disabled`), true);
  await tab.click(unlockButton);
  assert.deepEqual(remoteWrites.slice(writesBeforeUnlock), [['110', { value: 'unlock' }]]);
  await tab.run('location.hash="/charging"');
  await text(tab, /车门指令已发送，车辆待确认/);
  lockQuery.result = { state: '1' };
  await text(tab, /已解锁 · 车端已确认/, 5_500);
  assert.ok(lockQuery.polls.length > 1 && lockQuery.polls.every(route => route === 'regional'));
  lockQuery = undefined;
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".lock-open-status")');
  openings[1298] = 0;
  reportedAt = Date.now();
  await tab.run('location.hash="/operation-pin"');
  await text(tab, /发送前验证/);
  assert.deepEqual(await tab.run('[...document.querySelectorAll(".source-opt b")].map(el=>el.textContent)'), ['点击验证', '密码或者指纹面容验证', '不二次确认']);
  await text(tab, /容易误触/);
  const warningColor = await tab.run('getComputedStyle(document.querySelector(".operation-warning")).color');
  const [wr, wg, wb] = warningColor.match(/\d+/g).map(Number);
  assert.ok(wr > wg + 40 && wr > wb + 40);
  await tab.click('.operation-warning');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "不二次确认"');
  openings[1298] = 1;
  reportedAt = Date.now();
  await tab.reload();
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "不二次确认"');
  async function quickAction(action, target) {
    const query = new URLSearchParams({ action, target: JSON.stringify(target) });
    await tab.run('location.hash=' + JSON.stringify('/quick-action?' + query));
  }
  const quickCar = ['cloud:fixture-account', vehicle.carId, vehicle.vin];
  const beforeInstant = remoteWrites.length;
  await tab.run('location.hash="/widget-action?action=unlock"');
  await text(tab, /确认解锁车门/);
  await click(tab, '取消');
  assert.equal(remoteWrites.length, beforeInstant, 'Launcher unlock requires confirmation even with instant controls');
  openings[1298] = 0;
  reportedAt = Date.now();
  await tab.click('[aria-label="刷新"]');
  await until(tab, '!!document.querySelector(".lock-open-status")');
  await quickAction('find', quickCar);
  await text(tab, /确认鸣笛寻车/);
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  assert.equal(remoteWrites.length, beforeInstant);
  await click(tab, '取消');
  await quickAction('lock-only', ['cloud:different-account', vehicle.carId, vehicle.vin]);
  await text(tab, /绑定的车辆或预设已不可用/);
  assert.equal(remoteWrites.length, beforeInstant);
  await quickAction('prepare', [...quickCar, 'removed-preset']);
  await text(tab, /绑定的车辆或预设已不可用/);
  assert.equal(remoteWrites.length, beforeInstant);

  await tab.run('location.hash="/widget-action?action=find"');
  await savedConfirmation(tab);
  assert.equal(remoteWrites.length, beforeInstant);
  await click(tab, '取消');
  commandStatus = 'success';
  await tab.run(`(() => {
    const find = [...document.querySelectorAll('.home button')].find(b => b.ariaLabel === '鸣笛寻车');
    find.click(); find.click();
  })()`);
  await text(tab, /操作成功 · 车端已确认/);
  assert.deepEqual(remoteWrites.slice(beforeInstant), [['120', { value: 'true' }]]);
  await until(tab, '!document.querySelector("dialog[open]")');
  gear = 1;
  await tab.click('.home [aria-label=鸣笛寻车]');
  await text(tab, /未确认车辆已驻车/);
  await click(tab, '关闭');
  gear = 0;
  pinCode = 4;
  await tab.click('.home [aria-label=鸣笛寻车]');
  await text(tab, /已保存的操作密码失效/);
  await click(tab, '关闭');
  pinCode = 0;
  await tab.click('.home [aria-label=鸣笛寻车]');
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  assert.equal(remoteWrites.length, beforeInstant + 1);
  await confirmControl();
  await text(tab, /操作成功 · 车端已确认/);
  await until(tab, '!document.querySelector("dialog[open]")');
  commandStatus = 'pending';
  await tab.run('location.hash="/operation-pin"');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "不二次确认"');
  await tab.click('.source-opt:first-of-type');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "点击验证"');
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".home [aria-label=鸣笛寻车]")');
  await tab.click('.home [aria-label=鸣笛寻车]');
  await savedConfirmation(tab);
  assert.equal(remoteWrites.length, beforeInstant + 2);
  await click(tab, '取消');
  await tab.run('location.hash="/operation-pin"');
  await text(tab, /发送前验证/);
  await tab.click('.source-opt:nth-of-type(2)');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "密码或者指纹面容验证"');
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".home:not([hidden]) .hero-actions")');
  await tab.click(lockButton);
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  await click(tab, '取消');
  const [red, green, blue] = (await tab.run('getComputedStyle(document.querySelector(".lock-open-status")).color')).match(/\d+/g).map(Number);
  assert.ok(red > green + 40 && red > blue + 40);
  assert.deepEqual(await tab.run('Array.from(document.querySelectorAll(".home-entries .entry-title"),e=>e.textContent)'), ['充电', '胎压', '控制']);
  await click(tab, '控制');
  await text(tab, /车辆控制/);
  assert.equal(await tab.run("!!document.querySelector('.vehicle-controls .proximity-controls')"), false);
  const sentrySwitch = '[role="slider"][aria-label="哨兵模式"]';
  const sentryButton = 'document.querySelector(' + JSON.stringify(sentrySwitch) + ')';
  assert.ok(await tab.run('!' + sentryButton));
  await tab.run('location.hash="/vehicle-manage"');
  await until(tab, '!!document.querySelector(".manage-vehicles .vcard[aria-description*=授权账号]")');
  await tab.run('location.hash="/control/straight"');
  await until(tab, "location.hash === '#/control'");
  const beforeSpecial = remoteWrites.length;
  const sentryAttempt = () => tab.run(`(async () => {
    const { loadCloudSession, cloudClient } = await import('/src/features/account/session.ts');
    const client = cloudClient(await loadCloudSession());
    try { await client.sendCommand('fixture-car', {kind:'sentry',on:true}, '654321', new AbortController().signal, () => {}); return 'ok'; }
    catch (error) { return error.message; }
  })()`);
  sentryAbilities = '50';
  commandRights += ',400';
  assert.match(await sentryAttempt(), /仅绑定车主/);
  boundOwner = true;
  sentryAbilities = ['12'];
  assert.match(await sentryAttempt(), /未确认车辆支持哨兵模式/);
  sentryAbilities = ['50'];
  sentrySignal = undefined;
  assert.match(await sentryAttempt(), /哨兵状态待确认/);
  assert.equal(remoteWrites.length, beforeSpecial);
  boundOwner = false;
  sentrySignal = 0;
  sentryAbilities = undefined;
  commandRights = defaultCommandRights;
  commandStatus = 'success';
  await click(tab, '日常通勤');
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  await confirmControl();
  await text(tab, /车端已确认/);
  await until(tab, '!document.querySelector(".cmd-sheet")');
  assert.equal(remoteWrites.at(-1)[0], '360');
  assert.equal(remoteWrites.at(-1)[1].air_condition.temperature, '24');
  await quickAction('prepare', [...quickCar, 'winter']);
  await text(tab, /冬日温暖 · 空调 26℃/);
  await confirmControl();
  await text(tab, /车端已确认/);
  await until(tab, '!document.querySelector(".cmd-sheet")');
  assert.equal(remoteWrites.at(-1)[0], '360');
  assert.equal(remoteWrites.at(-1)[1].air_condition.temperature, '26');
  for (const [action, kind, expected] of [['lock-only','110','lock'], ['climate-on','170','manual'], ['climate-off','170','off']]) {
    recordSignals[1938] = action === 'climate-off' ? 1 : 0;
    recordSignals[1298] = 0;
    await quickAction(action, quickCar);
    await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
    await confirmControl();
    await text(tab, /车端已确认/);
    await until(tab, '!document.querySelector(".cmd-sheet")');
    const [cmd, payload] = remoteWrites.at(-1);
    assert.equal(cmd, kind);
    assert.equal(kind === '110' ? payload.value : payload.operate, expected);
  }
  delete recordSignals[1938];
  delete recordSignals[1298];
  await tab.run('location.hash="/control"');
  await text(tab, /管理预设/);
  await click(tab, '冬日温暖');
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  await click(tab, '取消');
  await tab.click('.schedule-entry button');
  await text(tab, /暂无预约备车/);
  await click(tab, '添加预约');
  await click(tab, '保存预约');
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  await confirmControl();
  await text(tab, /预约备车已更新/);
  await until(tab, '!document.querySelector(".cmd-sheet")');
  assert.equal(remoteWrites.at(-1)[0], '361');
  assert.equal(preparationPlans.length, 1);
  assert.equal(preparationPlans[0].datacontent.air_condition.temperature, '26');
  await tab.click('.prep-plan-details');
  await click(tab, '删除预约');
  await until(tab, '!!document.querySelector("dialog [aria-label=零跑操作密码]")');
  await confirmControl();
  await text(tab, /预约备车已更新/);
  await until(tab, '!document.querySelector(".cmd-sheet")');
  assert.equal(preparationPlans.length, 0);
  await until(tab, '!!document.querySelector(".prep-schedules")');
  await tab.click('.prep-schedules [aria-label=关闭]');
  commandStatus = 'pending';
  await tab.run('location.hash="/climate"');
  await until(tab, '!!document.querySelector(".climate-page")');
  const heaters = () => tab.run('[...document.querySelectorAll(".climate-page [role=switch]")].map(el => [el.getAttribute("aria-label"), el.getAttribute("aria-checked")])');
  assert.deepEqual(await heaters(), []);
  assert.equal(await tab.run('!!document.querySelector(".cabin-seat")'), false);
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
  await tab.click('[aria-label="刷新"]');
  await text(tab, /车辆暂无新上报/);
  minExchange = 3; soc = 74; reportedAt += 1000;
  await tab.click('[aria-label="刷新"]');
  await text(tab, /74%/);
  await text(tab, /车况已更新/);
  emptySignals = true;
  await tab.click('[aria-label="刷新"]');
  await text(tab, /正在重新读取车况 · 上次更新/);
  await text(tab, /云端本次未返回车况，显示上次车况/, 35000);
  await text(tab, /74%/);
  emptySignals = false; soc = 73; reportedAt += 1000;
  openings = { 1298: 1, 1281: 0, 1693: 0, 1694: 0, 1695: 0, 1724: 0 };
  await tab.click('[aria-label="刷新"]');
  await text(tab, /73%/);
  assert.deepEqual(await quickStates(), [
    [false, '车门已锁', false], [false, '后备箱已关', false], [false, '车窗状态未知', true], [false, '遮阳帘已关', false],
  ]);
  assert.equal(await tab.run('document.querySelector(".lock-open-status")'), null);
  assert.deepEqual(await tab.run(`(() => {
    const card = document.querySelector('.map-card');
    return [card.querySelectorAll('.map-title').length, card.querySelectorAll('.map-pin,.amap-car').length,
      !!card.querySelector('.map-time'), card.querySelector('.amap-view').clientHeight === card.clientHeight];
  })()`), [1, 1, true, true]);
  await tab.run('location.hash="/records?tab=charges"');
  // Page two contains yesterday's charge. A Monday-based week may contain only one or neither.
  await until(tab, '!!document.querySelector(".record-panel .record-day, .record-panel .record-period-empty")');
  const weeklyCharges = await tab.run(`(() => {
    const monday = new Date();
    monday.setHours(0, 0, 0, 0);
    monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
    return [${started}, ${started - 86_400_000}].filter(time => time >= monday.getTime()).length;
  })()`);
  assert.equal(await tab.run('document.querySelectorAll(".record-panel .trip-row").length'), weeklyCharges);
  if (weeklyCharges < 2) {
    await tab.click('.record-range-toggle');
    await tab.click('.range-menu button:last-child');
    await until(tab, '!!document.querySelector(".record-month")');
    await tab.run('document.querySelectorAll(".record-month > button").forEach(month => month.click())');
    await until(tab, '!!document.querySelector(".record-day")');
    await tab.run('document.querySelectorAll(".record-day summary").forEach(day => day.click())');
  }
  await text(tab, /23.5 kWh/);
  assert.equal(await tab.run('document.querySelectorAll(".record-panel .trip-row").length'), 2);
  assert.match(await tab.run('document.querySelector(".record-panel .trip-row .charge-place-value").textContent'), /31\.12345, 121\.23456/);
  assert.equal(chargeRequests, 4);
  await tab.click('.record-panel .trip-row');
  await text(tab, /充电详情/);
  await text(tab, /23\.5\s*kWh/);
  assert.equal(await tab.run('!!document.querySelector(".sample-timeline,.charge-info .sample-card")'), false);
  assert.doesNotMatch(await tab.run('document.body.innerText'), /充电功率|采样|—%/);
  const midnight = Date.parse(energyDay + 'T00:00:00+08:00');
  const dayBefore = n => new Date(midnight + 8 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);
  const cacheKey = 'cloud-energy:fixture-account:fixture-car';
  const previousEnergy = {
    [dayBefore(1)]: { kwh: 1, fetched: midnight - 12 * 3_600_000 },
    [dayBefore(2)]: { kwh: 32, fetched: midnight - 12 * 3_600_000 },
  };
  await tab.run(`import('/src/data/localDatabase.ts').then(db => db.saveDataset('${cacheKey}', ${JSON.stringify(previousEnergy)}))`);
  await tab.run('location.hash="/energy"');
  await text(tab, /21.3/);
  await text(tab, /40.0/);
  assert.deepEqual(await tab.run(`['totalDays','totalKm','totalKwh','monthKm'].map(key =>
    document.querySelector('[data-energy-card="'+key+'"] strong').textContent.trim())`), ['436','9,598','1,935.0','604.0 km']);
  assert.equal(await tab.run('document.querySelectorAll(".energy-page > .hint").length'), 0);
  await until(tab, `import('/src/data/localDatabase.ts').then(async db =>
    (await db.readDataset('${cacheKey}'))['${dayBefore(1)}']?.fetched >= ${midnight})`);
  const finalized = await tab.run(`import('/src/data/localDatabase.ts').then(db => db.readDataset('${cacheKey}'))`);
  assert.ok(Math.abs(finalized[dayBefore(1)].kwh - 10) < 1e-6);
  assert.deepEqual(finalized[dayBefore(2)], previousEnergy[dayBefore(2)]);
  await tab.run('location.hash="/mine/appearance"');
  await text(tab, /浅色/);
  await click(tab, '深色');
  await tab.run('location.hash="/location"');
  await until(tab, '!!document.querySelector(".location-map .amap-view")');
  assert.equal(await tab.run('document.documentElement.dataset.theme'), 'dark');
  assert.equal(await tab.run('document.querySelector(".location-map .amap-view").dataset.mapStyle'), 'system');
  await tab.click('[aria-label="地图设置"]');
  await tab.click('[aria-label="切换底图"]');
  await until(tab, '!!document.querySelector(\'.location-map .amap-view[data-map-style="vector"]\')');
  const mapFilter = () => tab.run('getComputedStyle(document.querySelector(".location-map .amap-tiles")).filter');
  assert.ok(await tab.run('!!document.querySelector(".location-map .amap-tiles.amap-paper")'));
  assert.match(await mapFilter(), /#amap-paper-light/);
  assert.ok(await tab.run('!!document.querySelector("#amap-paper-light feColorMatrix")'));
  await tab.click('[aria-label="切换底图"]');
  await until(tab, '!!document.querySelector(".location-map .amap-view[data-map-style=satellite]")');
  assert.equal(await mapFilter(), 'none');
  await tab.click('[aria-label="切换底图"]');
  await until(tab, '!!document.querySelector(".location-map .amap-view.is-dark")');
  assert.match(await mapFilter(), /#amap-paper-dark/);
  assert.ok(await tab.run('!!document.querySelector("#amap-paper-dark feColorMatrix")'));
  for (let i = 0; i < 2; i++) await tab.click('[aria-label="切换底图"]');
  await until(tab, '!!document.querySelector(\'.location-map .amap-view[data-map-style="vector"]\')');
  await tab.run('location.hash="/charging"');
  await text(tab, /80%/);
  await text(tab, /电池最低温\s*0\.0\s*°C/);
  await text(tab, /上报时加热中/);
  await until(tab, '!!document.querySelector(".charge-options [aria-label=启用预约充电]:enabled")');
  await until(tab, '!!document.querySelector(\'.charge-options [aria-label="启用电池预热预约 2"]:enabled\')');
  assert.deepEqual(await tab.run(`[...document.querySelectorAll('.charge-options [role=switch][aria-label^=启用]')]
    .map(button => [button.ariaLabel, button.ariaChecked])`),
    [['启用预约充电', 'true'], ['启用电池预热预约 1', 'true'], ['启用电池预热预约 2', 'false']]);
  const beforeSchedules = remoteWrites.length;
  await tab.click('.charge-options [aria-label="启用电池预热预约 2"]');
  await text(tab, /开启电池预热预约/);
  assert.match(await tab.run('document.querySelector(".command-auth-sheet .confirm-desc").textContent'), /09:00/);
  await click(tab, '取消');
  assert.equal(remoteWrites.length, beforeSchedules, '取消不应更改任何一条预热计划');
  await tab.click('[aria-label=预约充电]');
  assert.equal(await tab.run('document.querySelector(".schedule-sheet [aria-label=充电时段]").textContent.slice(0,5)'), '23:00');
  await tab.click('.schedule-sheet [aria-label=充电时段]');
  await until(tab, 'document.querySelectorAll(".time-range-wheels .choice-list").length === 4');
  await tab.click('.time-columns > div:first-child [data-value="20"]');
  await tab.click('.time-columns > div:last-child [data-value="37"]');
  await tab.click('.choice-sheet .confirm-btns .ghost');
  assert.equal(await tab.run('document.querySelector(".schedule-sheet [aria-label=充电时段]").textContent.slice(0,5)'), '23:00');
  await tab.click('.schedule-sheet [aria-label=关闭]');
  const chargeAction = 'document.querySelector(".charging-settings .charge-status-action")?.textContent.trim()';
  async function sendChargeAction(label) {
    await click(tab, label);
    await until(tab, '!!document.querySelector(".confirm-sheet .confirm-btns button:last-child:not(:disabled), dialog[open] [aria-label=零跑操作密码]")');
    if (await tab.run('!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")')) await confirmControl();
    else await click(tab, '确认发送');
  }
  async function reportCharging(state, fast, locked) {
    reportedAt = Date.now();
    recordSignals = { ...recordSignals, 1149: state, 47: fast ? 0 : 1, 1197: fast ? 1 : 0, 94: locked ? 1 : 0 };
    await tab.run('location.hash="/home"');
    await until(tab, '!!document.querySelector(".home-entries")');
    await tab.click('[aria-label="刷新"]');
    await until(tab, '!document.querySelector(\'[aria-label="刷新"]\').disabled');
    await tab.run('location.hash="/charging"');
  }
  recordSignals[48] = 1;
  await reportCharging(2, true, false);
  await until(tab, '!!document.querySelector(".charging-status[data-live=false] .uc-metrics > div:only-child")');
  assert.equal(await tab.run(chargeAction), undefined, '直流快充结束后不显示交流枪解锁');
  await until(tab, '!!document.querySelector(".charge-options [aria-label=健康充电][aria-checked=true]")');
  assert.ok(await tab.run('!!document.querySelector(".charge-options [aria-label=充电上限]:disabled")'));
  recordSignals[48] = 0;
  await reportCharging(2, false, true);
  await until(tab, chargeAction + ' === "解锁充电枪"');
  await until(tab, '!!document.querySelector(".charge-options [aria-label=充电上限]:enabled")');
  delete recordSignals[48];
  await reportCharging(1, false, true);
  await until(tab, chargeAction + ' === "结束充电"');
  chargeCommandResult = 1;
  await sendChargeAction('结束充电');
  await until(tab, '!!document.querySelector(".cmd-sheet")');
  await wait(2200);
  assert.deepEqual(remoteWrites.at(-1), ['193', { value: 'finish' }]);
  await until(tab, chargeAction + ' === "结束充电"');
  assert.doesNotMatch(await tab.run('document.querySelector(".cmd-sheet .cmd-status").textContent'), /操作成功/);
  reportedAt = Date.now();
  recordSignals = { ...recordSignals, 1149: 6 };
  await until(tab, chargeAction + ' === "解锁充电枪"');
  await until(tab, '!document.querySelector(".cmd-sheet")');
  chargeCommandResult = 0;
  await sendChargeAction('解锁充电枪');
  await wait(2200);
  assert.deepEqual(remoteWrites.at(-1), ['192', { operation: 'unlock' }]);
  assert.doesNotMatch(await tab.run('document.querySelector(".cmd-sheet .cmd-status").textContent'), /操作成功/);
  chargeCommandResult = 1;
  await text(tab, /充电枪已解锁/);
  await until(tab, '!document.querySelector(".cmd-sheet")');
  await reportCharging(6, false, false);
  await until(tab, '!!document.querySelector(".charging-status[data-live=false] .uc-temperature")');
  assert.equal(await tab.run(chargeAction), undefined, '交流枪已解锁时隐藏解锁按钮');
  chargeCommandResult = undefined;
  recordSignals = { ...recordSignals, 1149: 0, 47: 0 };
  if (zip) {
    if (process.env.LEAPMORE_TEST_3D_DEBUG) {
      await tab.send('Log.enable'); await tab.send('Network.enable');
      await tab.run(`window.testViewerEvents=[]; window.addEventListener('message',e=>{if(e.data?.t) testViewerEvents.push([e.origin,e.data.t,e.data.msg])});`);
      tab.on('Log.entryAdded', ({ entry }) => console.log(entry.level, entry.text.slice(0, 250)));
      tab.on('Network.responseReceived', ({ response }) => { if (response.url.includes('/viewer/cloud/')) console.log(response.status, response.url.split('/').at(-1)); });
      tab.on('Network.loadingFailed', data => console.log(data.errorText, data.blockedReason ?? '', data.corsErrorStatus?.corsError ?? ''));
    }
    await tab.run('location.hash="/appearance"');
    try { await until(tab, 'document.querySelector(".c3d-stage")?.dataset.modelStatus === "full"'); }
    catch (error) { if (process.env.LEAPMORE_TEST_3D_DEBUG) console.log(await tab.run('document.body.innerText'), await tab.run('testViewerEvents'), tab.errors); throw error; }
    assert.equal(await tab.run('document.querySelector(\'iframe[title="3D 车模"]\').sandbox.value'), 'allow-scripts');
    assert.equal(await tab.run('document.querySelector(".c3d-stage").dataset.modelStatus'), 'full');
    await tab.click('[aria-label="切换静态图"]');
    await tab.run('location.hash="/home"');
    await until(tab, 'document.querySelector(".home-model")?.dataset.modelStatus === "2d"');
    assert.equal(await tab.run('document.querySelectorAll(".home-model iframe").length'), 0);
    await tab.run('location.hash="/appearance"');
    await until(tab, '!!document.querySelector(\'[aria-label="切换静态图"]\')');
    await tab.click('[aria-label="切换静态图"]');
    await tab.run('location.hash="/home"');
    await until(tab, 'document.querySelector(".home-model")?.dataset.modelStatus === "full"');
    await wait(900);
    const box = await tab.run(`(() => { const r = document.querySelector('.home-model iframe').getBoundingClientRect();
      return { x: Math.round(r.left + r.width * .22), y: Math.round(r.top + r.height * .23),
        width: Math.round(r.width * .56), height: Math.round(r.height * .58), scale: 1 }; })()`);
    const before = await tab.send('Page.captureScreenshot', { format: 'png', clip: box });
    const x = box.x + Math.round(box.width * .35), y = box.y + Math.round(box.height * .53);
    assert.equal(await tab.run(`document.elementFromPoint(${x}, ${y})?.getAttribute('aria-label')`), '旋转首页车模');
    await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (const dx of [12, 30, 51, 70]) {
      await tab.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y }] });
      await wait(40);
    }
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await wait(450);
    const after = await tab.send('Page.captureScreenshot', { format: 'png', clip: box });
    assert.ok(after.data !== before.data, '首页 3D 随触摸拖动旋转');
    const pair = distance => [{ x: x - distance, y, id: 1 }, { x: x + distance, y, id: 2 }];
    await tab.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pair(14) });
    for (const distance of [20, 28, 38]) {
      await tab.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pair(distance) });
      await wait(40);
    }
    await tab.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await wait(300);
    const zoomed = await tab.send('Page.captureScreenshot', { format: 'png', clip: box });
    assert.ok(zoomed.data !== after.data, '首页 3D 随双指手势缩放');
  }
  await tab.run('location.hash="/appearance"');
  await until(tab, '!!document.querySelector(".appearance-tools [aria-label=切换静态图]")');
  const toStatic = await tab.run(`JSON.parse(localStorage.getItem('leapmore.visualMode')) !== '2d'`);
  if (toStatic) await tab.click('.appearance-tools [aria-label=切换静态图]');
  await until(tab, `document.querySelector('.c3d-stage img.static3d')?.currentSrc === ${JSON.stringify(ownerPicture)}`);
  assert.equal(catalogReads, 0);
  assert.equal(legacyPictureReads, 0);
  await click(tab, '商城选图');
  await until(tab, 'document.querySelector(".market-line [aria-label=版本]")?.textContent.includes("测试长续航版")');
  await click(tab, '查询商城车模');
  await text(tab, /测试绿/);
  await click(tab, '测试蓝');
  await until(tab, `document.querySelector('.c3d-stage img.static3d')?.currentSrc === ${JSON.stringify(blueRender)}`);
  await click(tab, '自动获取');
  await until(tab, `document.querySelector('.c3d-stage img.static3d')?.currentSrc === ${JSON.stringify(ownerPicture)}`);
  assert.match(await tab.run("document.querySelector('.c3d-badge').textContent"), /VIN/);
  await tab.run("document.querySelector('.c3d-stage img.static3d').dispatchEvent(new Event('error'))");
  await until(tab, `document.querySelector('.c3d-stage img.static3d')?.currentSrc === ${JSON.stringify(legacyPicture)}`);
  assert.equal(legacyPictureReads, 1);
  await tab.run("document.querySelector('.c3d-stage img.static3d').dispatchEvent(new Event('error'))");
  await text(tab, /原车图加载失败/);
  await click(tab, '重新加载外观图');
  await until(tab, `document.querySelector('.c3d-stage img.static3d')?.currentSrc === ${JSON.stringify(ownerPicture)}`);
  await click(tab, '商城选图');
  await until(tab, `document.querySelector('.c3d-stage img.static3d')?.currentSrc === ${JSON.stringify(blueRender)}`);
  assert.doesNotMatch(await tab.run('document.body.innerText'), /不可信图片/);
  assert.deepEqual(marketReads, ['c10-bev']);
  async function enterYear(year) {
    await tab.click('[aria-label=年款]'); await fill(tab, '输入年款', year);
    await tab.click('.choice-entry .btn');
  }
  await enterYear('2021');
  await text(tab, /暂未查到 C10 2021 款的外观图/);
  assert.equal(await tab.run("document.querySelector('.market-line [aria-label=版本]').disabled"), true);
  assert.equal(await tab.run("document.querySelector('.c3d-stage img.static3d').currentSrc"), blueRender);
  await enterYear('2022');
  await text(tab, /历史款/);
  await click(tab, '查询商城车模');
  await until(tab, `document.querySelector('[aria-label="商城车漆"]')?.textContent.includes("车型外观")`);
  await enterYear('24');
  await text(tab, /测试舒享版/);
  await click(tab, '查询商城车模');
  await text(tab, /经典白/);
  assert.deepEqual(marketReads, ['c10-bev', 'exact-only', 'exact-only', 'c10-legacy']);
  await tab.run('location.hash="/home"');
  await until(tab, `document.querySelector('.home-model img.static3d')?.currentSrc === ${JSON.stringify(whiteRender)}`);
  await tab.run('location.hash="/mine"');
  await text(tab, /车辆账号 · 138•{4}1234/);
  assert.doesNotMatch(await tab.run('document.querySelector(".profile-name").innerText'), /13800001234/);
  await tab.run('location.hash="/home"');
  assert.ok(await tab.run(`(async () => {
    const {readLocalSecret} = await import('/src/platform/localVault.ts');
    return JSON.parse(await readLocalSecret('leapmotor-session')).account.token === ${JSON.stringify(access)} &&
      !JSON.stringify(localStorage).includes(${JSON.stringify(access)});
  })()`));
  await tab.reload();
  await text(tab, /73%/);
  await until(tab, `document.querySelector('.home-model img.static3d')?.currentSrc === ${JSON.stringify(whiteRender)}`);
  assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 3 });
  assert.deepEqual(tab.errors, []);
  await tab.close();
  tab = await open();
  await tab.navigate(base + '#/home');
  await text(tab, /73%/);
  assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 3 });
  await tab.run('location.hash="/vehicle-access"');
  await text(tab, /刷新授权/);
  const badges = () => tab.run(`Array.from(document.querySelectorAll('.shared-grants .pill'), node => node.textContent)`);
  assert.deepEqual(await badges(), ['必选', '已授权', '已授权', '已授权']);
  moduleRights = [100, 300];
  await click(tab, '刷新授权');
  await text(tab, /授权已刷新/);
  assert.deepEqual(await badges(), ['必选', '未授权', '已授权', '未授权']);
  await tab.run('location.hash="/home"');
  await text(tab, /车辆控制未授权/);
  assert.deepEqual((await quickStates()).map(item => item[2]), [false]);
  await tab.run('location.hash="/vehicle-access"');
  await text(tab, /刷新授权/);
  moduleRights = '100,200,300,400';
  await click(tab, '刷新授权');
  await text(tab, /授权已刷新/);
  assert.deepEqual(await badges(), ['必选', '已授权', '已授权', '已授权']);
  await tab.run('location.hash="/mine"');
  await text(tab, /退出登录/);
  assert.doesNotMatch(await tab.run('document.body.innerText'), /切换账号/);
  await tab.run('location.hash="/login"');
  await until(tab, 'location.hash === "#/home" && !!document.querySelector(".home-entries")');
  assert.doesNotMatch(await tab.run('document.body.innerText'), /使用演示账号/);
  // A stale login entry is skipped. Enter the demo through an explicit sign-in action.
  await tab.run('location.hash="/states"');
  await text(tab, /常见问题与处理/);
  await tab.click('.diagnostic-folds > details:first-child > summary');
  await click(tab, '重新登录');
  await text(tab, /使用演示账号/);
  await click(tab, '使用演示账号');
  await text(tab, /进入车辆/);
  await click(tab, '进入车辆');
  await text(tab, /42%/);
  await tab.run('location.hash="/mine"');
  await text(tab, /演示情景/);
  await click(tab, '演示情景');
  await tab.click('[aria-label="数据状态"]');
  await tab.click('dialog[open] [data-value=offline]');
  await tab.run('location.hash="/states"');
  await text(tab, /常见问题与处理/);
  await tab.click('.diagnostic-folds > details:first-child > summary');
  await click(tab, '重新登录');
  await text(tab, /使用演示账号/);
  await click(tab, '使用演示账号');
  await text(tab, /进入车辆/);
  await click(tab, '进入车辆');
  await text(tab, /42%/);
  await tab.run('location.hash="/mine"');
  await text(tab, /退出登录/);
  await click(tab, '退出登录');
  await tab.click('dialog[open] .confirm-btns button:last-child');
  await text(tab, /继续使用已登录账号/);
  await click(tab, '继续使用已登录账号');
  await text(tab, /进入车辆/);
  await click(tab, '进入车辆');
  await text(tab, /73%/);
  assert.deepEqual(requests, { sms: 1, signIn: 1, exchange: 3 });
  await tab.run('location.hash="/vehicle-manage?setting=energy"');
  await text(tab, /电池与充电/);
  assert.equal(await tab.run('location.hash'), '#/vehicle-manage/energy');
  await until(tab, 'document.querySelector(".vehicle-energy-page input")?.value === "67"');
  await tab.run(`(() => {
    const [, ac, dc] = document.querySelectorAll('.vehicle-energy-page input');
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, value] of [[ac,'80'], [dc,'75']]) {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles:true }));
    }
  })()`);
  await click(tab, '保存设置');
  await text(tab, /67\.0 kWh/);
  await tab.reload();
  await text(tab, /67\.0 kWh/);
  await tab.click('a[href="#/vehicle-manage/energy"]');
  await until(tab, '!!document.querySelector(".vehicle-energy-page")');
  assert.deepEqual(await tab.run('[...document.querySelectorAll(".vehicle-energy-page input")].map(input => input.value)'), ['67', '80', '75']);
  assert.equal(await tab.run(`(() => {
    const sheet = document.querySelector('.vehicle-energy-page').getBoundingClientRect();
    return [...document.querySelectorAll('.vehicle-energy-page input, .battery-picker-trigger')].every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= sheet.left && box.right <= sheet.right;
    });
  })()`), true);
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
  const geocodesBeforeDriving = reverseLookups.length;
  const sampleStart = Math.max(Date.now() - 10_000, reportedAt + 1000);
  for (const [second, battery, speed, mileage, charging] of [
    [0, 80, 0, 100, false], [6, 80, 35, 100, false], [12, 78, 40, 103, false], [18, 78, 0, 105, false],
    [28, 78, 0, 105, true], [44, 79, 0, 105, true], [50, 79, 0, 105, false],
  ]) {
    reportedAt = sampleStart + second * 1000;
    soc = battery;
    gear = charging ? null : speed ? 1 : 0;
    recordSignals = { 1318: mileage, 1319: charging ? null : speed, 1149: charging ? 1 : 0, 1197: 0, 47: charging ? 1 : 0,
      1177: 400, 1178: charging ? -16 : 0, 1182: charging ? -2.5 : -11 };
    if (speed) recordSignals[2] = second === 6 ? 121.471 : 121.472;
    await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
    await tab.click('[aria-label="刷新"]');
    await until(tab, `(async () => {
      const { readDataset } = await import('/src/data/localDatabase.ts');
      return (await readDataset('cloud-frames:fixture-account:fixture-car'))?.at(-1)?.at === ${reportedAt};
    })()`);
    if (speed) {
      await tab.run('location.hash="/location"');
      await text(tab, new RegExp(speed + ' km/h'));
      if (second === 6) {
        await tab.run(`(async () => {
          await (await import('/src/platform/secure.ts')).secureSet('amap-key', 'fixture-moving');
          window.dispatchEvent(new Event('leapmore-amap-key-changed'));
        })()`);
        await until(tab, '!document.querySelector(".location-page").textContent.includes("未配置高德 Key")');
      }
      assert.equal(await tab.run("document.querySelector('.driving-notice a')?.getAttribute('href')"), '#/driving-lock');
      assert.equal(reverseLookups.length, geocodesBeforeDriving);
      if (second === 12) await tab.run(`(async () => {
        await (await import('/src/platform/secure.ts')).secureRemove('amap-key');
        window.dispatchEvent(new Event('leapmore-amap-key-changed'));
      })()`);
    }
    if ([6, 12, 28, 44].includes(second)) {
      const activeTab = charging ? 'charges' : 'trips';
      const otherTab = charging ? 'trips' : 'charges';
      await tab.run(`location.hash="/records?tab=${activeTab}"`);
      await until(tab, '!!document.querySelector(".record-panel .recording")');
      assert.equal(await tab.run('document.querySelector(".recording b").textContent'), charging ? '正在记录充电' : '正在记录行程');
      assert.deepEqual(await tab.run('[...document.querySelectorAll(".recording dd")].map(e => e.textContent)'),
        charging ? second === 28 ? ['78.0%', '0.0 kWh', '6.4 kW'] : ['79.0%', '0.7 kWh', '6.4 kW'] :
          second === 6 ? ['35 km/h', '0.0 km'] : ['40 km/h', '3.0 km']);
      await tab.run(`location.hash="/records?tab=${otherTab}"`);
      await until(tab, `document.querySelector('.record-panel')?.getAttribute('aria-labelledby') === 'record-tab-${charging ? 0 : 1}'`);
      assert.equal(await tab.run('document.querySelectorAll(".recording").length'), 0);
      await tab.run('location.hash="/home"');
    }
  }
  await tab.run('location.hash="/records?tab=charges"');
  await until(tab, 'document.querySelector(".record-panel")?.getAttribute("aria-labelledby") === "record-tab-1"');
  if (weeklyCharges < 2) {
    await tab.click('.record-range-toggle');
    await tab.run('[...document.querySelectorAll(".range-menu button")].find(button => button.textContent === "本周").click()');
  }
  assert.equal(await tab.run('document.querySelectorAll(".recording").length'), 0);
  await tab.run('location.hash="/amap"');
  await until(tab, '!!document.querySelector(".amap-settings .amap-key-form input[type=password]:enabled")');
  assert.equal(await tab.run('!!document.querySelector("dialog[open]")'), false);
  await tab.click('.key-status [aria-label="如何获取 Key"]');
  assert.deepEqual(await tab.run("[...document.querySelectorAll('.amap-key-steps a')].map(a => a.href)"),
    ['https://lbs.amap.com/', 'https://console.amap.com/dev/key/app']);
  await tab.click('dialog[open] [aria-label=关闭]');
  await fill(tab, '高德地图 Key', '0123456789abcdef0123456789abcdef');
  await until(tab, 'document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
  await tab.run('location.hash="/home"');
  await until(tab, `document.querySelector('.map-title')?.textContent === ${JSON.stringify('…' + amapAddress.slice(-8))}`);
  await tab.run('location.hash="/location"');
  await text(tab, new RegExp(amapAddress));
  await tab.run('window.open = url => { window.amapOpened = url; }');
  await click(tab, '步行到车');
  const walkingRoute = new URL(await tab.run('window.amapOpened'));
  assert.equal(walkingRoute.origin + walkingRoute.pathname, 'https://uri.amap.com/navigation');
  assert.equal(walkingRoute.searchParams.get('callnative'), '1');
  assert.equal(walkingRoute.searchParams.get('mode'), 'walk');
  await tab.click('[aria-label=管理常用地址]');
  await tab.click('[aria-label=新增地址]');
  await text(tab, /验收附近车站/);
  await fill(tab, '搜索地址', '图');
  await text(tab, /验收图书馆/);
  assert.equal(searchCity, '021');
  assert.match(searchLocation, /^121\.\d+,31\.\d+$/);
  await tab.click('[aria-label="选择验收图书馆"]');
  await fill(tab, '名称', '常去处');
  await tab.run('Array.from(document.querySelectorAll(".favorite-icons button")).find(button => button.textContent === "充电").click()');
  await click(tab, '保存地址');
  await until(tab, "Object.values(JSON.parse(localStorage.getItem('leapmore.favorites.v2')))[0].at(-1).icon === 'bolt'");
  assert.deepEqual(await tab.run("Object.values(JSON.parse(localStorage.getItem('leapmore.favorites.v2')))[0].at(-1).point"),
    { lat:31.231, lon:121.471, poiId:'mock-library' });
  await until(tab, '!document.querySelector("dialog[open]") && !!document.querySelector(".location-favorites [aria-label=完成]")');
  await tab.click('.location-favorites [aria-label=完成]');
  await until(tab, '!!document.querySelector(".location-favorites [aria-label=在地图显示常去处]:enabled")');
  await tab.click('[aria-label=在地图显示常去处]');
  await until(tab, 'document.querySelector(".location-map .amap-favorite")?.ariaLabel === "常去处"');
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".map-card .amap-preview")');
  assert.equal(await tab.run('!!document.querySelector(".map-card .amap-favorite")'), false);
  await tab.run('location.hash="/location"');
  await until(tab, 'document.querySelector("[aria-label=在地图显示常去处]")?.ariaPressed === "true"');
  assert.equal(await tab.run('document.querySelector(".location-map .amap-favorite")?.ariaLabel'), '常去处');
  const openRecordData = async () => {
    await until(tab, '!!document.querySelector(".record-stack .trip-info[aria-busy=false]")');
    if (await tab.run('!!document.querySelector(".record-stack[data-active=chart]")')) await tab.click('.record-face-switch');
    await until(tab, '!!document.querySelector(".record-face:not([hidden]) .trip-info")');
  };
  const showFeeDetails = async () => {
    await openRecordData();
    await tab.click('.trip-metrics-handle'); await wait(280);
  };
  await tab.run(`location.hash="/trips/live-${sampleStart + 6000}"`);
  await until(tab, '!!document.querySelector(".record-detail-content .trip-legs")');
  await openRecordData();
  assert.equal(await tab.run('!!document.querySelector(".record-detail-content .amap-favorite")'), false);
  await text(tab, /估算耗电/);
  await text(tab, new RegExp(amapAddress));
  assert.equal(await tab.run(`document.querySelectorAll('.trip-leg small').length`), 0);
  await text(tab, /1\.3\s*kWh/);
  await text(tab, /80\.0% → 78\.0%/);
  assert.equal(await tab.run('document.querySelector(".record-detail-header .src-badge").textContent'), '零跑云');
  assert.doesNotMatch(await tab.run('document.querySelector(".trip-info").innerText'), /零跑云车况采样|轨迹或采样有缺口/);
  await tab.run(`location.hash="/charges/sampled-charge-${sampleStart + 28000}"`);
  await until(tab, '!!document.querySelector(".record-detail-content .charge-info")');
  await showFeeDetails();
  assert.equal(await tab.run('!!document.querySelector(".record-detail-content .amap-favorite")'), false);
  await text(tab, /估算充入电量/);
  await text(tab, /平均采样功率/);
  await text(tab, /估算取电\s*0\.8\s*kWh/);
  await text(tab, /电池最低温\s*-2\.5\s*°C/);
  await until(tab, `document.querySelector('.charge-place-value')?.textContent === ${JSON.stringify(amapAddress)}`);
  await tab.run(`location.hash="/charges/official-${started}-${ended}"`);
  await until(tab, 'document.querySelector(".charge-info")?.textContent.includes("官方充入电量")');
  await showFeeDetails();
  await text(tab, /官方充入电量/);
  assert.equal(await tab.run('document.querySelector(".charge-place-value").textContent'), '31.12345, 121.23456');
  await text(tab, /估算取电\s*31\.3\s*kWh/);
  await tab.run('location.hash="/records-source"');
  await text(tab, /导出记录/);
  await tab.run(`(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download.endsWith('.csv') && !this.download.endsWith('.txt')) return click.call(this);
      window.recordsCsv = fetch(this.href).then(response => response.text()).then(csv => ({name: this.download, csv}));
    };
  })()`);
  await tab.click('[aria-label="导出记录"]');
  await until(tab, '!!document.querySelector(".record-export-sheet")');
  await click(tab, '导出 CSV');
  const all = await tab.run('window.recordsCsv');
  assert.equal(all.name, 'leapmore-records-all.csv');
  const [csvHeader, ...allRows] = all.csv.trim().split(/\r?\n/);
  assert.equal(csvHeader, 'type,source,date,distance_km,energy_kwh,coverage');
  const tripDay = allRows.find(row => row.startsWith('trip,')).split(',')[2];
  assert.ok(allRows.some(row => row.startsWith('charge,') && row.split(',')[2] !== tripDay));
  await until(tab, '!document.querySelector(".record-export-sheet")');
  // A trusted gesture gives each nested native dialog its own browser close request.
  async function tapControl(selector) {
    const point = await tab.run(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)}); el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    })()`);
    await tab.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, ...point });
    await tab.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, clickCount: 1, ...point });
    await wait(300);
  }
  await tab.send('Page.bringToFront');
  await tapControl('[aria-label="导出记录"]');
  await tapControl('.record-export-sheet [aria-label=导出范围] button:nth-child(2)');
  await tapControl('.record-export-dates [aria-label=开始日期]');
  await until(tab, 'document.querySelectorAll("dialog[open]").length === 2');
  await tab.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 });
  await tab.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await until(tab, '!!document.querySelector(".record-export-sheet") && !document.querySelector(".choice-sheet")');
  async function setDate(label, value) {
    await tab.click('.record-export-dates [aria-label="' + label + '"]');
    await fill(tab, '输入日期', value);
    await tab.click('.choice-sheet .confirm-btns .accent');
  }
  await setDate('开始日期', '1900-01-01');
  await setDate('结束日期', '1900-01-01');
  await text(tab, /此范围内没有可导出的记录/);
  assert.equal(await tab.run('document.querySelector(".record-export-sheet .confirm-btns .accent").disabled'), true);
  await setDate('结束日期', tripDay);
  await setDate('开始日期', tripDay);
  await until(tab, '!document.querySelector(".record-export-sheet .confirm-btns .accent").disabled');
  await click(tab, '导出 CSV');
  const ranged = await tab.run('window.recordsCsv');
  assert.equal(ranged.name, `leapmore-records-${tripDay}_${tripDay}.csv`);
  assert.deepEqual(ranged.csv.trim().split(/\r?\n/).slice(1), allRows.filter(row => row.split(',')[2] === tripDay));
  await tab.run('location.hash="/mine"');
  await text(tab, /故障诊断与导出/);
  await click(tab, '故障诊断与导出');
  await text(tab, /3D 车模诊断/);
  await click(tab, '检测网络与车辆');
  await text(tab, /读取所选车辆车况\s+成功/);
  await click(tab, '检测本车 3D 车模');
  await until(tab, '!!document.querySelector(".diagnostic-preview")');
  await tab.run('document.querySelector(".diagnostic-preview").scrollIntoView({ block: "center" })');
  await until(tab, zip ? 'document.querySelector(".diagnostic-preview [data-model-status]")?.dataset.modelStatus === "full"' :
    'document.querySelector(".diagnostic-run summary")?.textContent.includes("仅返回 2D")');
  await click(tab, '导出报告');
  await click(tab, '导出 CSV');
  await text(tab, /诊断报告已导出/);
  const diagnostics = await tab.run('window.recordsCsv');
  assert.match(diagnostics.name, /^leapmore-diagnostics-\d+\.csv$/);
  assert.match(diagnostics.csv, zip ? /viewerSha256/ : /modelType""\s*:\s*2/);
  assert.match(diagnostics.csv, /"powertrainReason","no-fuel-range-evidence"/);
  if (!zip) assert.match(diagnostics.csv, /"fallback"/);
  assert.ok(diagnostics.csv.includes('"build","' + JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).buildNumber + '"'));
  assert.match(diagnostics.csv, /"abortCheckFallback","true"/);
  assert.match(diagnostics.csv, /"check.account","[^\r\n]*404/);
  assert.match(diagnostics.csv, /"check.list","[^\r\n]*辆授权车辆/);
  assert.doesNotMatch(diagnostics.csv, /fixture-car|LFB1A2B3C4D000001|13800001234|private-model-url|fixture-device|local-session-test-account/);
  await click(tab, '导出 TXT');
  await until(tab, 'Promise.resolve(window.recordsCsv).then(r => r?.name.endsWith(".txt"))');
  const txt = await tab.run('window.recordsCsv');
  assert.match(txt.csv, /零控 诊断报告/);
  assert.match(txt.csv, /设备与服务[\s\S]*check.list[\s\S]*车模检测/);
  assert.doesNotMatch(txt.csv, /fixture-car|LFB1A2B3C4D000001|13800001234|private-model-url|fixture-device|local-session-test-account/);
  await click(tab, '结束检测');
  await tab.run('location.hash="/records-source"');
  if (hybridHA) {
    const overlap = new URLSearchParams({ tripStart:sampleStart + 6000, tripEnd:sampleStart + 18_000,
      chargeStart:sampleStart + 28_000, chargeEnd:sampleStart + 44_000 });
    assert.ok((await fetch(hybridHA + '/fixture-overlap?' + overlap, { method:'POST' })).ok);
    await tab.run('location.hash="/records-source"');
    await text(tab, /App 后台记录 \+ HA 同步/);
    await tab.run("[...document.querySelectorAll('.source-opt')].find(b => b.querySelector('b')?.textContent === 'App 后台记录 + HA 同步').click()");
    await text(tab, /手动输入长期访问令牌/);
    await click(tab, '手动输入长期访问令牌');
    await fill(tab, 'HA 地址', hybridHA);
    await fill(tab, '访问令牌', 'local-manual-fixture');
    await click(tab, '连接并测试');
    await text(tab, /已读取 2 条行程 · 2 条充电记录/);
    await tab.run('location.hash="/records"');
    await until(tab, 'document.querySelectorAll(".trip-row").length === 2');
    assert.equal(await tab.run('document.querySelectorAll(".trip-row[href*=same-drive]").length'), 1);
    const visibleRows = () => tab.run('[...document.querySelectorAll(".trip-row")].map(el => el.getAttribute("href")).sort()');
    const savedTrips = await visibleRows();
    await tab.run('location.hash="/records?tab=charges"');
    await until(tab, 'document.querySelectorAll(".trip-row[href*=same-charge]").length === 1');
    const overlappingPhoneCharge = `.trip-row[href$="sampled-charge-${sampleStart + 28_000}"]`;
    assert.equal(await tab.run(`document.querySelectorAll(${JSON.stringify(overlappingPhoneCharge)}).length`), 0);
    const savedCharges = await visibleRows();
    await tab.run(`location.hash="/trips/live-${sampleStart + 6000}"`);
    await until(tab, 'document.querySelector(".record-detail-header .src-badge")?.textContent === "HA"');
    await tab.run(`location.hash="/charges/sampled-charge-${sampleStart + 28000}"`);
    await until(tab, 'document.querySelector(".record-detail-header .src-badge")?.textContent === "HA"');
    const setHA = mode => fetch(hybridHA + '/fixture-mode?mode=' + mode, { method:'POST' });
    const chooseSource = async label => {
      await tab.run('location.hash="/records-source"');
      await until(tab, '!!document.querySelector(".source-opt")');
      await tab.run(`[...document.querySelectorAll('.source-opt')].find(el => el.querySelector('b').textContent === ${JSON.stringify(label)}).click()`);
    };
    await chooseSource('HA 同步');
    await tab.run('location.hash="/records?tab=charges"');
    await until(tab, 'document.querySelectorAll(".trip-row").length === ' + savedCharges.length);
    assert.deepEqual(await visibleRows(), savedCharges);
    await chooseSource('关闭记录');
    const counters = async () => {
      const {trips, charges, history} = await (await fetch(hybridHA + '/fixture-stats')).json();
      return [trips, charges, history, chargeRequests];
    };
    const before = await counters();
    await tab.run('location.hash="/records"'); await tab.reload();
    await until(tab, 'document.querySelectorAll(".trip-row").length === ' + savedTrips.length);
    assert.deepEqual(await visibleRows(), savedTrips);
    await tab.run('location.hash="/records?tab=charges"');
    await until(tab, 'document.querySelectorAll(".trip-row").length === ' + savedCharges.length);
    assert.deepEqual(await visibleRows(), savedCharges);
    await tab.run(`location.hash="/trips/live-${sampleStart + 6000}"`);
    await until(tab, 'document.querySelector(".record-detail-header .src-badge")?.textContent === "HA"');
    assert.deepEqual(await counters(), before, '只读历史不应触发行程、充电或采样同步');
    await chooseSource('App 后台记录 + HA 同步');
    await setHA('offline');
    await tab.run('location.hash="/ha"');
    await text(tab, /立即同步/);
    await click(tab, '立即同步');
    await text(tab, /连接中断|服务暂不可用|LeapToHA 行程和充电记录暂不可用/, 40_000);
    await tab.run('location.hash="/records"');
    await until(tab, 'document.querySelectorAll(".trip-row").length === 2');
    await setHA('normal');
    await tab.run('location.hash="/ha"');
    await text(tab, /立即同步/);
    await click(tab, '立即同步');
    await text(tab, /已读取 2 条行程 · 2 条充电记录/);
    assert.equal(await tab.run("JSON.parse(localStorage.getItem('leapmore.source'))"), 'hybrid');
    console.log('手机与 HA 断线重连、同车行程和充电去重通过。');
  }
  await tab.run('location.hash="/records"');
  const deleteRow = JSON.stringify(hybridHA ? '.trip-row[data-deletable][href*="ha-trip-same-drive"]' : '.trip-row[data-deletable]');
  await until(tab, `!!document.querySelector(${deleteRow})`);
  const rowPoint = await tab.run(`(() => {
    const row = document.querySelector(${deleteRow});
    row.closest('details').open = true;
    row.scrollIntoView({block:'center'});
    const {left, top, width, height} = row.getBoundingClientRect();
    return {x: left + width / 2, y: top + height / 2};
  })()`);
  const longPressTrip = async () => {
    await tab.send('Page.bringToFront');
    await tab.send('Input.dispatchTouchEvent', { type:'touchStart', touchPoints:[rowPoint] });
    await text(tab, /确认删除/);
    await tab.send('Input.dispatchTouchEvent', { type:'touchEnd', touchPoints:[] });
    assert.equal(await tab.run('location.hash'), '#/records');
  };
  await longPressTrip();
  await click(tab, '取消');
  assert.equal(await tab.run(`document.querySelectorAll(${deleteRow}).length`), 1);
  await longPressTrip();
  await click(tab, '确认删除');
  await text(tab, /已从本机删除行程/);
  if (hybridHA) {
    await tab.run('location.hash="/ha"');
    await text(tab, /立即同步/);
    await click(tab, '立即同步');
    await text(tab, /已读取 2 条行程 · 2 条充电记录/);
    assert.equal((await (await fetch(hybridHA + '/fixture-stats')).json()).deletes, 0);
    await tab.run('location.hash="/records"');
    await tab.reload();
    await until(tab, '!!document.querySelector(".trip-row[href*=ledger-test]")');
    assert.equal(await tab.run(`document.querySelectorAll(${deleteRow}).length`), 0);
    await tab.run('location.hash="/records-source"');
    await until(tab, '!!document.querySelector(".source-opt")');
    await tab.click('.source-opt:first-of-type');
    await tab.run('location.hash="/records"');
  }
  Object.assign(vehicle, { abilities: '21,22,32,43,60,67', seatLayout: 0 });
  await tab.reload();
  if (hybridHA) {
    await until(tab, '!!document.querySelector(".trip-row[href*=ledger-test]")');
    assert.equal(await tab.run('document.querySelectorAll(".trip-row[href*=same-drive]").length'), 0);
  } else {
    await text(tab, /暂无行程记录/);
    assert.equal(await tab.run('document.querySelectorAll(".trip-row").length'), 0);
  }
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
  const previousCabinSignals = recordSignals;
  recordSignals = { ...recordSignals, 1879: 0, 1880: 1, 3727: 0, 2119: 1, isRightRearSeatFold: true, 10709: 1, 10708: 0, 10707: -2, 11184: 0, 11183: 1, 11182: 8 };
  recordSignals = { ...recordSignals, 1816: 0, 1624: 15, 49: 0, 50: 1, 2100: 0, 1349: 31, 2183: 0, 2184: '23.5' };
  reportedAt += 1000;
  await tab.click('[aria-label="刷新"]');
  await text(tab, /车况已更新/);
  await until(tab, 'document.querySelector(".home .temp-target")?.textContent === "目标 23.5℃"');
  await tab.run('location.hash="/climate"');
  await until(tab, 'document.querySelectorAll(".climate-page [role=switch]").length === 3');
  assert.deepEqual(await heaters(), [['左后视镜加热', 'true'], ['方向盘加热', 'false'], ['右后视镜加热', 'true']]);
  assert.equal(await tab.run('!!document.querySelector(".cabin-seat [aria-label=主驾座椅通风]")'), false);
  assert.deepEqual(await tab.run(`(() => {
    const map = document.querySelector('.cabin-map'), buttons = s => map.querySelector('[aria-label="' + s + '"]');
    return [map.dataset.lastRow, map.dataset.layout, buttons('二排左侧座椅加热').disabled, buttons('二排左侧座椅通风').disabled,
      buttons('二排右侧座椅加热').disabled, buttons('二排右侧座椅通风').textContent, !!buttons('三排左侧座椅加热')];
  })()`), ['2','two',false,false,true,'—',false]);
  const writesBeforeFridges = remoteWrites.length;
  for (const [name, reading, temperature] of [['前排车载冰箱', '制冷中', '-2 ℃'], ['后排车载冰箱', '已关闭', '8 ℃']]) {
    await tab.click('.cabin-fridge[aria-label="' + name + '"]');
    await until(tab, '!!document.querySelector("dialog[open] .fridge-readings")');
    assert.deepEqual(await tab.run('[...document.querySelectorAll("dialog[open] .fridge-readings dd")].map(el => el.textContent)'), [reading, temperature]);
    assert.equal(await tab.run('document.querySelectorAll("dialog[open] button").length'), 1);
    await tab.click('dialog[open] [aria-label="关闭"]');
  }
  assert.equal(remoteWrites.length, writesBeforeFridges);
  const rearHeat = '[aria-label="二排左侧座椅加热"]';
  for (let i = 0; i < 3; i++) await tab.click(rearHeat);
  await tab.click('[aria-label="方向盘加热"]');
  await tab.click('[aria-label="右后视镜加热"]');
  assert.equal(await tab.run('document.querySelector("dialog[open]") === null'), true);
  assert.equal(await tab.run('document.querySelector(' + JSON.stringify(rearHeat) + ').dataset.level'), '3');
  assert.equal(remoteWrites.length, writesBeforeFridges);
  async function expectWrite(count, expected) {
    for (let i = 0; i < 100 && remoteWrites.length < writesBeforeFridges + count; i++) await wait(125);
    assert.deepEqual(remoteWrites.slice(writesBeforeFridges + count - 1), [expected]);
  }
  await click(tab, '发送座舱设置');
  await confirmControl();
  await expectWrite(1, ['301', { position: 'left_rear', level: '3' }]);
  commandStatus = 'success';
  await wait(900);
  assert.equal(remoteWrites.length, writesBeforeFridges + 1, '后排需要新车况确认才继续');
  failWhenSent = '320';
  recordSignals[1879] = 3;
  reportedAt = Math.max(Date.now(), reportedAt + 1000);
  await expectWrite(2, ['320', { level: '2' }]);
  await text(tab, /已完成 1\/3.*方向盘加热/);
  await until(tab, '!!document.querySelector(".cmd-sheet[data-step=failed]")');
  await tab.click('.cmd-sheet button');
  assert.equal(await tab.run('document.querySelectorAll(".cabin-level[data-pending]").length'), 0);
  assert.equal(remoteWrites.length, writesBeforeFridges + 2);
  commandStatus = 'pending';
  await click(tab, '发送座舱设置');
  await confirmControl();
  await expectWrite(3, ['320', { level: '2' }]);
  recordSignals[1816] = 2;
  reportedAt = Math.max(Date.now(), reportedAt + 1000);
  await expectWrite(4, ['440', { value: '1' }]);
  recordSignals[50] = 0;
  reportedAt = Math.max(Date.now(), reportedAt + 1000);
  commandStatus = 'success';
  await text(tab, /操作成功 · 车端已确认/);
  await until(tab, '!document.querySelector("dialog[open]")');
  assert.equal(await tab.run('!!document.querySelector(".climate-send")'), false);
  assert.deepEqual(await heaters(), [['左后视镜加热', 'false'], ['方向盘加热', 'true'], ['右后视镜加热', 'false']]);
  commandStatus = 'pending';
  assert.equal(await tab.run('document.querySelector(".climate-target").textContent'), '23.5℃');
  await tab.click('[aria-label="提高目标温度"]');
  await click(tab, '制热');
  await tab.run(`(() => { const input = document.querySelector('input[type=range][aria-label=风量]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '5');
    input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await click(tab, '发送空调设置');
  await confirmControl();
  await text(tab, /云端已受理/);
  assert.equal(remoteWrites.at(-1)[1].temperature, '24.5');
  assert.equal(remoteWrites.at(-1)[1].operate, 'manual');
  assert.equal(remoteWrites.at(-1)[1].mode, 'hot');
  assert.equal(remoteWrites.at(-1)[1].windlevel, 5);
  Object.assign(recordSignals, { 1938: 1, 2183: '24.5', 1941: 5, 3713: 3 });
  reportedAt += 1000;
  commandStatus = 'success';
  await text(tab, /操作成功 · 车端已确认/);
  await until(tab, '!document.querySelector("dialog[open]")');
  // A temperature-only adjustment must still respect the user's “密码或者指纹面容验证” setting.
  const writesBeforeTemperature = remoteWrites.length;
  await tab.click('.climate-deck [aria-label=降低目标温度]');
  await click(tab, '发送空调设置');
  await until(tab, '!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")');
  assert.equal(await tab.run('document.querySelector("dialog[open] h2").textContent'), '调温前验证身份');
  assert.equal(await tab.run('document.querySelector("dialog[open] .confirm-btns .accent").textContent'), '验证并发送');
  assert.equal(remoteWrites.length, writesBeforeTemperature);
  await click(tab, '取消');
  assert.equal(remoteWrites.length, writesBeforeTemperature);
  await tab.run('location.hash="/operation-pin"');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "密码或者指纹面容验证"');
  await tab.click('.source-opt:first-of-type');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "点击验证"');
  await tab.run('location.hash="/climate"');
  await until(tab, 'document.querySelector(".climate-target")?.textContent === "24.5℃"');
  // Save the PIN on the first adjustment. The next adjustment must skip review and write exactly once.
  for (const [control, target, first] of [['降低目标温度', '23.5', true], ['提高目标温度', '24.5', false]]) {
    const before = remoteWrites.length;
    commandStatus = 'pending';
    await tab.click('.climate-deck [aria-label=' + control + ']');
    await click(tab, '发送空调设置');
    if (first) {
      await until(tab, '!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")');
      assert.equal(remoteWrites.length, before);
      await fill(tab, '零跑操作密码', '654321');
      await click(tab, '验证并发送');
    }
    await text(tab, /云端已受理/);
    assert.equal(await tab.run('!!document.querySelector("dialog[open] .confirm-sheet")'), false);
    recordSignals[2183] = target;
    reportedAt = Math.max(Date.now(), reportedAt + 1000);
    commandStatus = 'success';
    await text(tab, /操作成功 · 车端已确认/);
    await until(tab, '!document.querySelector("dialog[open]")');
    assert.equal(await tab.run('document.querySelector(".climate-target").textContent'), target + '℃');
    assert.deepEqual(remoteWrites.slice(before), [['170', { operate: 'manual', mode: 'hot', circle: 'out',
      position: 'all', temperature: target, windlevel: 5, wshld: '0' }]]);
  }
  await click(tab, '风挡除霜');
  await click(tab, '发送空调设置');
  await text(tab, /确认启用风挡除霜/);
  await savedConfirmation(tab);
  await click(tab, '取消');
  assert.equal(remoteWrites.length, writesBeforeTemperature + 2);
  await tab.run('location.hash="/operation-pin"');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "点击验证"');
  await tab.click('.source-opt:nth-of-type(2)');
  await until(tab, 'document.querySelector(".source-opt.on b")?.textContent === "密码或者指纹面容验证"');
  console.log('调温遵循密码或者指纹面容验证，保存密码后仅调温直接发送一次，风挡除霜仍要求确认。');
  await tab.run('location.hash="/home"');
  await until(tab, 'document.querySelector(".home .temp-target")?.textContent === "目标 24.5℃"');
  commandStatus = 'pending';
  delete vehicle.abilities;
  delete vehicle.seatLayout;
  for (const key of ['1879','1880','3727','2119','isRightRearSeatFold','10709','10708','10707','11184','11183','11182']) {
    if (key in previousCabinSignals) recordSignals[key] = previousCabinSignals[key];
    else delete recordSignals[key];
  }
  console.log('App 后台记录经模拟车况、SOC 采样和持久化生成行程与充电；容量和交流、直流效率按车保存，并回算费用。');
  if (!hybridHA) {
    await tab.run('location.hash="/records-source"');
    await until(tab, '!!document.querySelector(".source-opt")');
    await tab.run("Array.from(document.querySelectorAll('button.row')).find(el=>el.innerText.includes('清理本地记录')).click()");
    await fill(tab, '输入清除本地记录', '清除本地记录');
    await click(tab, '清除记录');
    await text(tab, /本车本地记录已清理/);
    assert.equal(await tab.run("JSON.parse(localStorage.getItem('leapmore.source'))"), 'off');
    const readFrames = "import('/src/data/localDatabase.ts').then(db=>db.readDataset('cloud-frames:fixture-account:fixture-car'))";
    assert.equal(await tab.run(readFrames + '.then(rows=>rows?.length ?? 0)'), 0);
    await tab.run("Array.from(document.querySelectorAll('.source-opt')).find(el=>el.querySelector('b')?.textContent==='App 后台记录').click()");
    await until(tab, "JSON.parse(localStorage.getItem('leapmore.source'))==='phone'");
    await tab.run('location.hash="/home"');
    reportedAt = Math.max(reportedAt + 1000, Date.now());
    const previousSignals = recordSignals;
    recordSignals = { ...recordSignals, 47: 1, 1149: 1, 1319: 0 };
    gear = 0;
    await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
    await tab.click('[aria-label="刷新"]');
    await until(tab, readFrames + '.then(rows=>rows?.at(-1)?.at===' + reportedAt + ' && rows.at(-1).data.charge==="charging")');
    recordSignals = previousSignals;
    console.log('清理关闭App 后台记录，重选App 后台记录后新充电样本写入成功。');
  }
  await tab.run('location.hash="/control"');
  boundOwner = true;
  sentryAbilities = ['50'];
  commandRights = undefined;
  sentrySignal = 0;
  gear = 0;
  reportedAt = Date.now();
  commandStatus = 'success';
  const writesBeforeCheck = remoteWrites.length;
  await tab.run(`localStorage.setItem('leapmore.always-sentry:cloud:fixture-account:' + ${JSON.stringify(vehicle.vin)}, 'true')`);
  await tab.reload();
  await until(tab, sentryButton + '?.matches(\'[aria-valuenow="0"]:enabled\')');
  assert.equal(await tab.run("document.querySelectorAll('dialog[open]').length"), 0);
  assert.equal(remoteWrites.length, writesBeforeCheck);
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".home:not([hidden]) .hero-lock")');
  assert.equal(await tab.run('!!document.querySelector(".hero-sentry")'), false);
  await tab.run('location.hash="/control"');
  await until(tab, sentryButton + '?.matches(\'[aria-valuenow="0"]:enabled\')');
  const confirmSentry = async () => {
    await until(tab, '!!document.querySelector("dialog[open] .confirm-btns button:last-child:not(:disabled), dialog[open] [aria-label=零跑操作密码]")');
    if (await tab.run('!!document.querySelector("dialog[open] [aria-label=零跑操作密码]")')) await confirmControl();
    else await click(tab, '确认发送');
  };
  await tab.click(sentrySwitch);
  await text(tab, /开启哨兵模式/);
  await confirmSentry();
  await text(tab, /车端已确认/);
  assert.deepEqual(remoteWrites.at(-1), ['400', {value:'on'}]);
  await until(tab, sentryButton + '?.matches(\'[aria-valuenow="1"]:enabled\') && !document.querySelector("dialog[open]")');
  await tab.run('location.hash="/home"');
  await until(tab, 'document.querySelector(".hero-sentry")?.textContent === "哨兵模式"');
  await tab.run('location.hash="/widgets"');
  await until(tab, '!!document.querySelector(".widget-medium .sentry-indicator")');
  for (const position of ['first', 'last']) {
    await tab.click('.widget-picker button:' + position + '-child');
    assert.equal(await tab.run('document.querySelector(".widget .sentry-indicator")?.textContent'), '哨兵模式');
  }
  await tab.run('location.hash="/control"');
  await until(tab, sentryButton + '?.matches(\'[aria-valuenow="1"]:enabled\')');
  await tab.click(sentrySwitch);
  await text(tab, /关闭哨兵模式/);
  await confirmSentry();
  await text(tab, /车端已确认/);
  assert.deepEqual(remoteWrites.at(-1), ['400', {value:'off'}]);
  await until(tab, sentryButton + '?.matches(\'[aria-valuenow="0"]:enabled\') && !document.querySelector("dialog[open]")');
  await tab.run('location.hash="/home"');
  await until(tab, '!document.querySelector(".hero-sentry") && !!document.querySelector(".home .hero-lock")');
  await tab.run('location.hash="/widgets"');
  await until(tab, '!!document.querySelector(".widget-medium")');
  assert.equal(await tab.run('!!document.querySelector(".widget .sentry-indicator")'), false);
  await tab.run('location.hash="/vehicle-manage"');
  await text(tab, /车主账号/);
  boundOwner = false;
  sentryAbilities = undefined;
  sentrySignal = 0;
  commandRights = defaultCommandRights;
  includeSecondVehicle = true;
  await tab.run('location.hash="/vehicle-access"');
  await text(tab, /刷新授权/);
  await click(tab, '刷新授权');
  await text(tab, /授权已刷新/);
  await tab.run('location.hash="/home"');
  gear = 0;
  openings[1298] = 0;
  reportedAt = Math.max(reportedAt + 1, Date.now());
  await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
  await tab.click('[aria-label="刷新"]');
  await until(tab, '!!document.querySelector(".lock-open-status")');
  lockQuery = { id: 'switch-vehicle-lock-id', event: true, result: { state: 0 }, polls: [] };
  await tab.click(lockButton);
  await confirmControl();
  await text(tab, /车门指令已发送，车辆待确认/);
  await tab.run('location.hash="/vehicles"');
  await text(tab, /第二辆验收车辆/);
  await tab.click('.vcard:nth-of-type(2)');
  await click(tab, '进入车辆');
  await text(tab, /选择电池容量/);
  await click(tab, '稍后设置');
  await until(tab, 'location.hash === "#/home"');
  const oldVehiclePolls = lockQuery.polls.length;
  lockQuery.result = { state: 1 };
  await wait(2_300);
  assert.equal(lockQuery.polls.length, oldVehiclePolls);
  assert.doesNotMatch(await tab.run('document.body.innerText'), /车门指令已发送|已上锁 · 车端已确认/);
  lockQuery = undefined;
  await tab.reload();
  await until(tab, '!!document.querySelector(".home:not([hidden])")');
  await tab.run('location.hash="/vehicles"');
  await text(tab, /第二辆验收车辆/);
  await click(tab, '进入车辆');
  await until(tab, 'location.hash === "#/home"');
  assert.equal(await tab.run('!!document.querySelector(".vehicle-energy-sheet")'), false);
  recordSignals = { 2188: null, 3235: 80, 3261: 383 };
  const rememberedKey = 'leapmore.powertrain.knownReev:' + JSON.stringify(['fixture-account', secondVehicle.vin]);
  await tab.run('localStorage.setItem(' + JSON.stringify(rememberedKey) + ', "true")');
  await tab.reload();
  async function refreshFuel() {
    reportedAt += 1000;
    await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
    await tab.click('[aria-label="刷新"]');
    await until(tab, '!document.querySelector(".hero-tools button[aria-busy=true]")');
  }
  await refreshFuel();
  const fuelBar = '!!document.querySelector(".hero[data-reev] .split-range") && !!document.querySelector(".soc-line svg")';
  await until(tab, 'document.querySelector(".hero .energy-val")?.textContent === "383km"');
  assert.equal(await tab.run(fuelBar), false);
  await tab.run('location.hash="/states"');
  await until(tab, '!!document.querySelector(".card.diagnostic-fold > summary")');
  await tab.click('.card.diagnostic-fold > summary');
  await text(tab, /尚无燃油贡献续航的记录/);
  await text(tab, /综合续航 · 383 km/);
  await tab.run('location.hash="/widgets"');
  await text(tab, /桌面卡片与快捷方式/);
  await tab.click('.widget-picker button:last-child');
  await until(tab, '!!document.querySelector(".widget-large .widget-level.battery")');
  assert.ok(await tab.run('!!document.querySelector(".widget-large .widget-vehicle svg") && !!document.querySelector(".widget-large .widget-vehicle b").textContent'));
  assert.equal(await tab.run('!!document.querySelector(".widget-level.fuel")'), false);
  assert.match(await tab.run('document.querySelector(".widget-range").innerText'), /383/);
  await tab.run('location.hash="/energy"');
  await text(tab, /21.3/);
  assert.doesNotMatch(await tab.run('document.body.innerText'), /平均油耗/);
  assert.ok(!fuelRequests.includes(secondVehicle.vin));
  await tab.run('location.hash="/home"');
  Object.assign(recordSignals, { 3259: 420, 3260: 150, 3261: 570 });
  await refreshFuel();
  await until(tab, fuelBar);
  assert.equal(await tab.run('JSON.parse(localStorage.getItem(' + JSON.stringify(rememberedKey) + '))'), 'fuel-range');
  assert.equal(await tab.run('document.querySelector(".hero .energy-val").textContent'), '570km');
  Object.assign(recordSignals, { 3259: 0, 3261: 150 });
  await tab.reload();
  await text(tab, new RegExp(soc + '%'));
  await until(tab, fuelBar);
  await tab.run('location.hash="/energy"');
  await text(tab, /平均油耗/);
  await text(tab, /6\.2/);
  assert.ok(fuelRequests.includes(secondVehicle.vin));
  await tab.run('location.hash="/states"');
  await until(tab, '!!document.querySelector(".card.diagnostic-fold > summary")');
  await tab.click('.card.diagnostic-fold > summary');
  await text(tab, /本车此前已识别为增程/);
  await click(tab, '管理本车动力类型');
  await tab.click('[aria-label="动力类型"] button:nth-child(2)');
  await tab.reload();
  await text(tab, /当前按纯电显示/);
  await tab.run('location.hash="/home"');
  await text(tab, new RegExp(soc + '%'));
  Object.assign(recordSignals, { 3259: 420, 3261: 570 });
  await refreshFuel();
  assert.equal(await tab.run('JSON.parse(localStorage.getItem(' + JSON.stringify(rememberedKey) + '))'), null);
  Object.assign(recordSignals, { 3259: 0, 3261: 150 });
  await refreshFuel();
  assert.equal(await tab.run(fuelBar), false);
  await tab.run('location.hash="/vehicle-manage"');
  await text(tab, /动力类型/);
  await tab.click('[aria-label="动力类型"] button:first-child');
  await text(tab, /当前按纯电显示/);
  await tab.click('.vcard');
  await text(tab, /当前按纯电显示/);
  console.log('C11 固定 80% 虚假油量、增程空油箱记忆、按车手动覆盖及车辆切换验收通过。');
  includeSecondVehicle = false;
  console.log('首次选车的容量引导可保存或稍后设置，刷新后保留选择。');
  await tab.run('location.hash="/home"');
  await until(tab, '!!document.querySelector(".hero-tools button:not(:disabled)")');
  rejectSession = true;
  await tab.click('[aria-label="刷新"]');
  await text(tab, /零跑账号登录已失效/);
  await tab.click('dialog[open] .confirm-btns button:last-child');
  assert.equal(await tab.run("location.hash"), '#/login');
  assert.equal(await tab.run("document.querySelectorAll('dialog[open]').length"), 0);
  rejectSession = false;
  await tab.click('[aria-label="同意条款"]');
  await fill(tab, '手机号', '13800001234');
  await click(tab, '获取验证码'); await text(tab, /验证码已发送/);
  await fill(tab, '验证码', '654321');
  await tab.click('.login form button[type=submit]');
  await text(tab, /本地验收车辆/);
  assert.equal(await tab.run("document.querySelectorAll('dialog[open]').length"), 0);
  await tab.run('location.hash="/mine"');
  await text(tab, /退出登录/);
  await click(tab, '退出登录');
  await tab.click('dialog[open] .confirm-btns button:last-child');
  await text(tab, /获取验证码/);
  assert.equal(await tab.run(`(async () => {
    const {readLocalSecret} = await import('/src/platform/localVault.ts');
    return (await readLocalSecret('leapmotor-session')) === undefined;
  })()`),true);
  assert.deepEqual(tab.errors, []);
  // The mock server refreshes rights before every write, including a grant revoked after the UI opened.
  Object.assign(vehicle, { abilities: '22,67,85', seatLayout: 1 });
  Object.assign(recordSignals, { 1879: 0, 1880: 0, 3727: 0, 12276: 1, isRightRearSeatFold: true });
  const trySeat = (position, feature) => tab.run(`(async () => {
    const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
    const client = new LiveVehicleClient({accessToken: ${JSON.stringify(carToken(3))}, hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now()+60000},
      {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
    try {
      await client.sendCommand('fixture-car', {kind:'seat', position:${JSON.stringify(position)}, feature:${JSON.stringify(feature)}, level: 2},
        '654321', new AbortController().signal, () => {});
      return 'sent';
    } catch (error) { return error.message; }
  })()`);
  const firstRearWrite = remoteWrites.length;
  commandRights = '19,301';
  assert.equal(await trySeat('rearLeft','seat'), 'sent');
  assert.equal(await trySeat('thirdLeft','seat'), 'sent');
  assert.match(await trySeat('rearLeft','vent'), /配置或账号授权/);
  assert.match(await trySeat('rearRight','seat'), /已折叠/);
  commandRights = '370';
  assert.equal(await trySeat('rearLeft','vent'), 'sent');
  assert.match(await trySeat('rearLeft','seat'), /配置或账号授权/);
  assert.match(await trySeat('thirdLeft','vent'), /配置或账号授权/);
  assert.match(await trySeat('rearRight','vent'), /已折叠/);
  delete recordSignals[3727];
  assert.match(await trySeat('rearLeft','vent'), /配置或账号授权/);
  assert.deepEqual(remoteWrites.slice(firstRearWrite), [['301',{position:'left_rear',level:'2'}],
    ['301',{position:'left_third',level:'2'}], ['370',{position:'left_rear',level:'2'}]]);
  delete vehicle.abilities;
  delete vehicle.seatLayout;
  delete recordSignals.isRightRearSeatFold;
  commandRights = defaultCommandRights;
  const beforeProtocolChecks = remoteWrites.length;
  recordSignals[2101] = 0;
  commandStatus = 'success';
  recordSignals[48] = 1;
  assert.match(await tab.run(`(async () => {
    const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
    const client = new LiveVehicleClient({accessToken: ${JSON.stringify(carToken(3))}, hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now()+60000},
      {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
    try {
      await client.sendCommand('fixture-car', {kind:'charge',plan:{limit:85}}, '654321', new AbortController().signal, () => {});
      return 'sent';
    } catch (error) { return error.message; }
  })()`), /请先关闭健康充电/);
  assert.equal(remoteWrites.length, beforeProtocolChecks, '健康充电已开启时，不向车端写入新的充电上限');
  delete recordSignals[48];
  assert.deepEqual(await tab.run(`(async () => {
    const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
    const client = new LiveVehicleClient({accessToken: ${JSON.stringify(carToken(3))}, hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now()+60000},
      {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
    const commands = [
      {kind:'trunk',open:true}, {kind:'window',position:'vent'}, {kind:'shade',open:false},
      {kind:'climate',on:false,temp:26,fan:4,mode:'cool'}, {kind:'seat',feature:'vent',level:2},
      {kind:'find'}, {kind:'charge',health:false}, {kind:'charge',plan:{limit:85}},
      {kind:'navigation',destination:{name:'测试',address:'合成地址',lat:31.2,lon:121.4}},
    ];
    const result = [];
    for (const command of commands) {
      const receipt = await client.sendCommand('fixture-car', command, '654321', new AbortController().signal, () => {});
      result.push(await client.queryCommand(receipt));
    }
    return result;
  })()`), ['confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'confirmed', 'pending', 'confirmed', 'confirmed']);
  assert.deepEqual(remoteWrites.slice(beforeProtocolChecks), [
    ['130', { value: 'true' }], ['230', { value: '2' }], ['240', { value: '0' }],
    ['170', { operate: 'off', mode: 'nohotcold', circle: 'out', position: 'all', temperature: '26', windlevel: 4, wshld: '1' }],
    ['370', { position: 'driver', level: '2' }], ['120', { value: 'true' }], ['healthyCharging', '0'],
    ['190', { chargeEnable: 1, chargesoc: 85, circulation: 1, cycles: '1,1,1,1,1,1,1', endtime: '06:00', recharge: 1, starttime: '23:00' }],
    ['180', { addresskey: '', address: '合成地址', addressname: '测试', latitude: '31.2', longitude: '121.4', linenum: '0' }],
  ]);
  await tab.run(`(async () => {
    const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
    const client = new LiveVehicleClient({accessToken: ${JSON.stringify(carToken(3))}, hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now()+60000},
      {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
    const [previous] = await client.getPreheatSchedules('fixture-car');
    await client.sendCommand('fixture-car', {kind:'preheat', edit:{previous, enabled:true, start:'06:30', days:[1,3]}}, '654321',
      new AbortController().signal, () => {});
  })()`);
  assert.equal(remoteWrites.at(-1)[0], '161');
  assert.match(preheatPlans[0].start_time, / 06:30:00$/);
  assert.deepEqual(preheatPlans[0].days, [1, 3]);
  assert.deepEqual(preheatPlans[1], secondPreheat);
  const beforeT03Routes = routeRequests;
  t03 = 'named';
  const t03States = await tab.run(`(async () => {
    const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
    const client = new LiveVehicleClient({accessToken: ${JSON.stringify(carToken(3))}, hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now()+60000},
      {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
    const [vehicle] = await client.getVehicles();
    const frame = await client.getState(vehicle.id);
    const again = await client.getState(vehicle.id);
    return [vehicle.carType, frame.soc, frame.rangeKm, frame.odometer, frame.tirePressureKpa[0], frame.windowOpen, frame.locked,
      frame.trunkOpen, frame.isDriving, frame.charging, frame.seatHeat, again.soc, frame.batteryMinTempC];
  })()`);
  assert.deepEqual(t03States, ['T03', 61, 172, 2445, 239, true, true, false, false, 'unplugged', null, 61, -3.5]);
  assert.equal(routeRequests, beforeT03Routes + 1);
  assert.equal(regionReads, 2);
  t03 = 'numbered';
  assert.deepEqual(await tab.run(`(async () => {
    const { LiveVehicleClient } = await import('/src/data/cloud/LiveClient.ts');
    const client = new LiveVehicleClient({accessToken: ${JSON.stringify(carToken(3))}, hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now()+60000},
      {token:'fixture',userId:'fixture-account',expiresAt:Date.now()+60000}, 'fixture-device');
    const [vehicle] = await client.getVehicles();
    const frame = await client.getState(vehicle.id);
    return [frame.soc, frame.locked, frame.latitude, frame.longitude, new Date(frame.updatedAt).toISOString()];
  })()`), [62, true, 30.25, 120.5, '2026-10-20T00:09:10.000Z']);
  assert.equal(routeRequests, beforeT03Routes + 1);
  assert.deepEqual(tab.errors, []);
  console.log('模拟零跑通过操作密码校验、驻车与授权限制、请求受理和车端回读。T03 具名字段与区域路由复用通过。');
  console.log('刷新时自动续期，授权失效弹窗后可重新短信登录。重开标签恢复车况，切换演示保留真实会话，退出真实账号清除会话。');
} finally {
  await tab.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage,indexeddb' }).catch(() => {});
  await tab.close();
}
