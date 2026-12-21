import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import type { CarState } from '../src/data/types.ts';
import type { Frame } from '../src/data/ha/measurements.ts';
import { encryptOperationPin } from '../src/data/cloud/remote.ts';
import { buildQuickWorker } from '../scripts/quick-worker.mjs';

let js = '';
before(async () => { js = (await buildQuickWorker(false))[0].output[0].code; });

async function press(action: string, options: {confirm?:boolean; shortcutPin?:boolean; revokeShortcutPin?:boolean; entered?:string; gear?:number; abilities?:string; carType?:string; denied?:boolean; rebind?:boolean; vinChanged?:boolean; uncertain?:boolean; loggedOut?:boolean; expired?:boolean; on?:boolean;
  widgetPin?: boolean; wrongWidgetAction?: boolean; revokeWidgetPin?: boolean; rejectedWidgetPin?: boolean; pending?: boolean; harmony?: boolean} = {}) {
  const vin = 'FIXTURE00012345678';
  const first = action === 'prepare';
  const id = JSON.stringify(['cloud:test', 'car-a', vin, ...(first ? ['winter'] : [])]);
  const target = { id, preset: first, ...(action.startsWith('widget-') && { widgetAction: options.wrongWidgetAction ? 'widget-find' : action }),
    ...(first && {definition:{ id:'winter', name:'冬日温暖', temperature:26, fan:3,
    climate:true, climatePreset:'warm', seat:'none', steering:false, mirrors:false, destination:null }}) };
  const writes: URLSearchParams[] = [];
  const keyReads: string[] = [];
  let listReads = 0, verified = false;
  let effect = '';
  let encryptedPin = '';
  const lock = ['lock-only', 'widget-lock', 'widget-unlock'].includes(action);
  const token = 'fixture-token'.repeat(8);
  let session = { account:{userId:'test',token:'fixture',accountNumber:'12345',refreshToken:'sample-refresh',expiresAt:Date.now()+(options.expired ? -1000 : 600_000)}, car:{userId:'vehicle-test',accessToken:token,hkdfKeyHex:'ab'.repeat(16),expiresAt:Date.now()+(options.expired ? -1000 : 600_000)}, deviceId:'device', vehicles:[] };
  let finish!: (message:string)=>void;
  let result = new Promise<string>(resolve => { finish = resolve; });
  const host = {
    enteredPin: () => options.entered ?? '',
    input: () => options.rebind && verified ? '' : JSON.stringify(target),
    vault: (key:string) => {
      keyReads.push(key);
      if (key === 'leapmotor-session') return options.loggedOut && verified ? '' : JSON.stringify(session);
      if (key.startsWith('widget-control:pin:')) {
        return options.widgetPin && !(options.revokeWidgetPin && verified) ? JSON.stringify('543210') : '';
      }
      if (key.startsWith('shortcut-control:pin:')) {
        return options.shortcutPin !== false && !(options.revokeShortcutPin && verified) ? JSON.stringify('678901') : '';
      }
      if (key.startsWith('remote-control:mode:')) return JSON.stringify({ mode:'instant', saved:true });
      if (key.startsWith('remote-control:pin:')) return JSON.stringify('654321');
      return '';
    },
    session: (previous:string,next:string) => {
      if(previous !== JSON.stringify(session)) return false;
      session=JSON.parse(next);
      return true;
    },
    http: (raw:string) => {
      const req=JSON.parse(raw), url=new URL(req.url), path=url.pathname;
      if (!path.endsWith('/getnewtoken') && !path.endsWith('/account/v1/login') && req.headers.userId !== 'test') {
        return JSON.stringify({status:403,body:JSON.stringify({code:403})});
      }
      let data:unknown;
      if(path.endsWith('/getnewtoken')) data={token:'renewed-account',refreshToken:'next-refresh',tokenExpired:7200};
      else if(path.endsWith('/account/v1/login')) data={accessToken:'test.'+'a'.repeat(64)+'.'+Buffer.alloc(32,1).toString('base64url'),
        signParam:{r2:'AQEB',r3:'AgIC'},tokenExpireTime:7200};
      else if (path.endsWith('/vehicle/list')) {
        listReads++;
        data={bindcars:[{carId:'car-a',vin:options.vinChanged && listReads>1 ? 'DIFFERENT' : vin,seriesName:options.carType ?? 'C10', carType:options.carType, abilities:options.abilities ?? '6,12,60',
          ...(options.denied && {rightList:'130'})}]};
      } else if (path.endsWith('/signal/info/query')) data={vin,signalMap:{sts:Date.now(),1010: options.gear ?? 0,1938:options.on == null ? undefined : +options.on}};
      else if (path.endsWith('/getCarRoute')) data={vin,appCenter:'https://appgateway.leapmotor.com',appRegion:'https://appgateway.leapmotor.com'};
      else if (path.endsWith('/verifyoperatepwdnew')) {
        verified=true;
        encryptedPin = new URLSearchParams(req.body).get('oprpwd') ?? '';
        if (options.rejectedWidgetPin) return JSON.stringify({status:200,body:JSON.stringify({code:4})});
        data=true;
      }
      else if (path.endsWith('/appremotectl')) {
        writes.push(new URLSearchParams(req.body));
        if (options.uncertain) throw new Error('timeout');
        data=lock ? {eventId:'ack'} : 'ack';
      } else if (path.endsWith('/appremotectl/query')) {
        if (lock) {
          assert.equal(path, '/app/app-control-service/v3/api/appremotectl/query');
          assert.equal(url.searchParams.get('msgID'), 'ack');
          data={state:1};
        } else data={status: options.pending ? 'pending' : 'success'};
      }
      else throw new Error('unexpected endpoint');
      return JSON.stringify({status:200,body:JSON.stringify({code:0,data})});
    },
    finish: (message: string, raw: string) => { effect = raw; finish(message); },
  };
  let start: (approval?: string) => void;
  if (options.harmony) {
    const harmony = (await buildQuickWorker(false, 'harmony'))[0].output[0].code;
    const worker = await import('data:text/javascript;base64,' + Buffer.from(harmony).toString('base64'));
    start = () => { void worker.runWidget(action, id, { ...host,
      http: async (raw: string) => host.http(raw),
      session: async (previous: string, next: string) => host.session(previous, next),
      encode: (value: string) => new TextEncoder().encode(value),
      digest: async (data: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
      sign: async (key: Uint8Array, data: Uint8Array) => new Uint8Array(await crypto.subtle.sign('HMAC',
        await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data)),
      encrypt: async (key: Uint8Array, iv: Uint8Array, data: Uint8Array) => new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv },
        await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']), data)),
      random: (size: number) => crypto.getRandomValues(new Uint8Array(size)),
      toBase64: (data: Uint8Array) => Buffer.from(data).toString('base64'),
      fromBase64: (value: string) => Uint8Array.from(Buffer.from(value, 'base64')),
    }); };
  } else {
    const context=vm.createContext({QuickHost:host, crypto, Uint8Array, Uint32Array, TextEncoder, URL, URLSearchParams, btoa, atob});
    vm.runInContext(js,context);
    start = approval => context.LeapDirect.run(action,id,approval);
  }
  start();
  let message=await result;
  if (options.confirm !== false && /^(pin|confirm):[a-f0-9]{64}$/.test(message)) {
    assert.equal(writes.length, 0);
    assert.equal(listReads, 0);
    result = new Promise(resolve => { finish = resolve; });
    start(message);
    message = await result;
  }
  return {message,writes,effect,keyReads,encryptedPin,token};
}

test('widget commands use a separate PIN and update controls only after a vehicle receipt', async () => {
  for (const [action, cmd, next] of [
    ['widget-lock', '110', 'widget-unlock'], ['widget-unlock', '110', 'widget-lock'],
    ['widget-climate-on', '170', 'widget-climate-off'], ['widget-climate-off', '170', 'widget-climate-on'],
    ['widget-trunk-open', '130', 'widget-trunk-close'], ['widget-trunk-close', '130', 'widget-trunk-open'],
    ['widget-find', '120', ''],
  ]) {
    const result = await press(action, { widgetPin: true });
    assert.equal(result.message, '车辆已确认', action);
    assert.equal(result.writes.length, 1);
    assert.equal(result.writes[0].get('cmdid'), cmd);
    assert.ok(result.keyReads.some(key => /^widget-control:pin:[a-f0-9]{64}$/.test(key)));
    assert.ok(result.keyReads.every(key => !/^(remote|shortcut)-control:/.test(key)));
    assert.equal(result.effect ? JSON.parse(result.effect).next : '', next);
  }
  for (const options of [{ widgetPin: false }, { revokeWidgetPin: true }, { rebind: true },
    { rejectedWidgetPin: true }, { gear: 3 }, { denied: true }, { loggedOut: true }]) {
    const result = await press('widget-find', { widgetPin: true, ...options });
    assert.equal(result.writes.length, 0, JSON.stringify(options));
    assert.equal(result.effect, '');
  }
  assert.equal((await press('widget-climate-on', { widgetPin: true, wrongWidgetAction: true })).writes.length, 0);
  assert.equal((await press('widget-climate-on', { widgetPin: true, pending: true })).effect, '');
  const quick = await press('find', { widgetPin: true, shortcutPin: false, confirm: false });
  assert.match(quick.message, /^pin:/);
  assert.ok(quick.keyReads.every(key => !/^(remote|widget)-control:/.test(key)));
});

test('shortcuts use the vehicle-scoped shortcut PIN only after confirmation', async () => {
  const prompt = await press('find', { confirm: false });
  assert.match(prompt.message, /^confirm:/);
  assert.equal(prompt.writes.length, 0);
  assert.ok(prompt.keyReads.includes('shortcut-control:pin:' +
    Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(['test', 'FIXTURE00012345678'])))).toString('hex')));
  const saved = await press('find');
  assert.equal(saved.writes.length, 1);
  assert.equal(saved.encryptedPin, await encryptOperationPin('678901', saved.token));
  const manual = await press('find', { shortcutPin: false, entered: '12345' });
  assert.equal(manual.writes.length, 1);
  assert.equal(manual.encryptedPin, await encryptOperationPin('12345', manual.token));
  assert.equal((await press('find', { shortcutPin: false })).writes.length, 0);
  assert.equal((await press('find', { revokeShortcutPin: true })).writes.length, 0);
});

test('the Harmony widget uses the asynchronous native transport and credential update', async () => {
  const result = await press('widget-find', { harmony: true, widgetPin: true, expired: true });
  assert.equal(result.message, '车辆已确认');
  assert.equal(result.writes.length, 1);
});

test('direct door lock and unlock can send in gear while other controls still require parking', async () => {
  for (const [action, value, gear] of [['widget-lock', 'lock', 1], ['widget-unlock', 'unlock', 3], ['lock-only', 'lock', 1]] as const) {
    const { message, writes } = await press(action, { widgetPin: true, gear, harmony: gear === 3 });
    assert.equal(message, '车辆已确认', action);
    assert.deepEqual(writes.map(write => [write.get('cmdid'), JSON.parse(write.get('state')!).value]), [['110', value]]);
  }
  for (const action of ['widget-climate-on', 'widget-trunk-open', 'window-close']) {
    const { message, writes } = await press(action, { widgetPin: true, gear: 1 });
    assert.match(message, /未确认车辆已驻车/);
    assert.equal(writes.length, 0);
  }
  assert.equal((await press('widget-unlock', { gear: 1, widgetPin: true, denied: true })).writes.length, 0);
  assert.equal((await press('widget-unlock', { gear: 1, widgetPin: false })).writes.length, 0);
});

test('system buttons send the bound command and wait for the vehicle receipt',async () => {
  for(const [action,id] of [['lock-only','110'],['climate-on','170'],['climate-off','170'],['find','120'],['prepare','360'],['climate-heat','170'],['climate-cool','170'],['climate-vent','170'],['climate-def','170'],['window-close','230'],['window-vent','230']]) {
    const {message,writes}=await press(action);
    assert.equal(message,'车辆已确认',action);
    assert.equal(writes.length,1);
    assert.equal(writes[0].get('cmdid'),id);
    assert.equal(writes[0].get('carvin'),'FIXTURE00012345678');
    const state=JSON.parse(writes[0].get('state')!);
    if(action==='lock-only') assert.equal(state.value,'lock');
    if(action === 'window-close' || action === 'window-vent') assert.equal(state.value, action === 'window-close' ? '0' : '2');
    if(action === 'climate-def') assert.equal(state.wshld, '2');
    if(action==='climate-on'||action==='climate-off') assert.equal(state.operate,action==='climate-on'?'auto':'off');
    if(action==='prepare') assert.match(JSON.stringify(state),/26/);
  }
});

test('window shortcuts validate car capability and use the model-specific remote levels', async () => {
  assert.equal((await press('window-vent', { abilities: '6,89' })).writes.length, 0);
  assert.equal((await press('window-close', { denied: true })).writes.length, 0);
  for (const [carType, abilities, close, vent] of [['T03','36','0','20'], ['S01','','10','8']]) {
    for (const [slot, value] of [['window-close', close], ['window-vent', vent]]) {
      const { writes, message } = await press(slot, { carType, abilities });
      assert.equal(message, '车辆已确认');
      assert.equal(JSON.parse(writes[0].get('state')!).value, value);
    }
  }
});

test('direct controls stop at revoked permission, changed bind, driving, or missing authorization',async () => {
  for(const options of [{shortcutPin:false},{confirm:false},{denied:true},{rebind:true},{gear:3},{vinChanged:true},{loggedOut:true}]) {
    const {message,writes}=await press('find',options);
    assert.equal(writes.length,0,JSON.stringify(options));
    assert.notEqual(message,'车辆已确认');
  }
  assert.equal((await press('climate-on',{on:true})).message,'空调已开启');
  assert.equal((await press('climate-heat',{abilities:'21,30'})).writes.length,0);
  assert.equal((await press('climate-def',{abilities:'6,30'})).writes.length,0);
  assert.equal((await press('find',{expired:true})).message,'车辆已确认');
  const uncertain=await press('find',{uncertain:true});
  assert.equal(uncertain.writes.length,1);
  assert.match(uncertain.message,/结果未知/);
});

test('iOS sampler verifies the bound vehicle, rejects stale reports and enforces location grants', async () => {
  const ios = (await buildQuickWorker(false, 'ios'))[0].output[0].code;
  const vin = 'FIXTUREVIN000001', vehicle = { carId: 'A', vin, seriesName: 'C10' };
  const creds = JSON.stringify({account:{userId:'owner',token:'sample',expiresAt:Date.now()+600000},
    car:{userId:'fixture-service',accessToken:'fixture'.repeat(12),hkdfKeyHex:'ab'.repeat(16),expiresAt:Date.now()+600000},deviceId:'fixture'});
  let stale = false, reply: { frame?: Frame | null; report?: CarState; interrupt?: string; delay?: number } = {};
  let reportTime = Date.now();
  let signals = { 1010:3, 1319:42, 1149:0 };
  let listed = vehicle;
  let collectionTimeOnly = false;
  const calls: string[] = [];
  let preference: string | null = null;
  const identities: string[] = [];
  const host = { vault: (key: string) => { assert.match(key,/^state-identity:[a-f0-9]{64}$/); return preference; }, finish: (_: string, raw: string) => { reply = JSON.parse(raw); }, http: (raw: string) => {
    const path = new URL(JSON.parse(raw).url).pathname;
    calls.push(path);
    if (path.endsWith('/signal/info/query')) identities.push(JSON.parse(raw).headers.userId);
    const data = path.endsWith('/vehicle/list') ? { bindcars: [listed] } : { vin, collectTimeMs: Date.now(), signalMap: {
      sts: collectionTimeOnly ? undefined : reportTime - (stale ? 180000 : 0), ...signals, 3:31, 2:121,
    } };
    return JSON.stringify({ status:200, body:JSON.stringify({ code:0, data }) });
  } };
  const ctx = vm.createContext({QuickHost:host, crypto, Uint8Array, Uint32Array, TextEncoder, URL, URLSearchParams, btoa, atob});
  vm.runInContext(ios,ctx);
  const sampler = ctx.LeapDirect.tripSampler(creds,'owner','A',vin);
  await sampler(false); assert.equal(reply.frame?.data.position,null);
  assert.equal(reply.report?.latitude,null);
  assert.equal(reply.report?.speedKmh,reply.frame?.data.speed);
  assert.equal(calls.filter(path=>path.endsWith('/signal/info/query')).length,1);
  assert.equal(identities.at(-1),'owner');
  preference = 'false';
  await sampler(true); assert.equal(reply.frame?.data.position?.lat,31);
  assert.equal(identities.at(-1),'fixture-service');
  assert.equal(reply.report?.latitude,31);
  // The same recording session spans parking, charging, unplugging and the next drive.
  for (const [gear, speed, connection, motion, charge] of [
    [0, 0, 0, 'parked', 'unplugged'],
    [0, 0, 1, 'parked', 'charging'],
    [0, 0, 0, 'parked', 'unplugged'],
    [3, 35, 0, 'driving', 'unplugged'],
  ] as const) {
    reportTime += 1000;
    signals = { 1010:gear, 1319:speed, 1149:connection };
    await sampler(true);
    assert.equal(reply.frame?.data.motion, motion);
    assert.equal(reply.frame?.data.charge, charge);
    assert.equal(reply.interrupt, undefined);
    assert.ok(typeof reply.delay === 'number' && reply.delay > 0);
  }
  stale = true; await sampler(true); assert.equal(reply.frame,null);
  collectionTimeOnly = true;
  await sampler(true);
  assert.equal(reply.frame, null, 'standard models require the vehicle clock');
  listed = { ...vehicle, seriesName: 'T03' };
  await ctx.LeapDirect.tripSampler(creds,'owner','A',vin)(true);
  assert.equal(reply.report?.reportedAt, null);
  assert.ok(reply.frame?.at && reply.frame.at === reply.report?.recordingFallbackAt);
  listed = {...vehicle,vin:'CHANGED'};
  await ctx.LeapDirect.tripSampler(creds,'owner','A',vin)(true);
  assert.match(reply.interrupt ?? '',/授权/);
  assert.ok(calls.every(path => path.endsWith('/vehicle/list') || path.endsWith('/signal/info/query')));
  assert.equal(vm.runInNewContext(js+'; typeof LeapDirect.tripSampler', {URL, URLSearchParams}), 'undefined');
});

test('iOS recording recovers credentials, retries T03 on its region and survives state-only 401s', async () => {
  const ios = (await buildQuickWorker(false, 'ios'))[0].output[0].code;
  const vin = 'TEST-T03', deviceId = 'test-device';
  const session = {
    account: {userId: 'login-id', token: 'account', expiresAt: 0, refreshToken: 'refresh', accountNumber: 'encrypted'},
    car: {accessToken: 'old', hkdfKeyHex: '01'.repeat(16), expiresAt: Date.now() + 600000}, deviceId,
  };
  let vault = JSON.stringify(session), locked = true, rejectState = false;
  let exchanges = 0, refreshes = 0, routes = 0, regionReads = 0;
  let result: {report?: CarState; interrupt?: string; delay?: number} = {};
  const host = {
    finish(_: string, value: string) { result = JSON.parse(value); },
    tripSession(previous: string, next: string) {
      if (locked) return '';
      if (vault === previous) vault = next;
      return vault;
    },
    http(raw: string) {
      const {url, headers} = JSON.parse(raw), {hostname, pathname} = new URL(url);
      let status = 200, code = 0, data: object = {};
      if (pathname.endsWith('/getnewtoken')) { refreshes++; code = 45; }
      else if (pathname.endsWith('/account/v1/login')) {
        exchanges++;
        data = {accountId:'vehicle-id', accessToken:'a.' + exchanges + '.AQID', signParam:{r2:'AQID', r3:'AQID'}};
      } else if (pathname.endsWith('/vehicle/list')) {
        assert.equal(headers.userId, 'login-id');
        data = {bindcars:[{vin, carId:'car', carType:'T03'}]};
      } else if (pathname.endsWith('/getCarRoute')) {
        routes++;
        assert.equal(headers.userId, 'login-id');
        data = {vin, appRegion:'https://region-test.leapmotor.cn'};
      } else if (pathname.endsWith('/signal/info/query')) {
        if (rejectState) status = 401;
        else if (hostname === 'region-test.leapmotor.cn') {
          regionReads++;
          assert.equal(headers.userId, 'login-id');
          assert.equal(headers['Content-Type'], 'application/json');
          data = {vin, collectTime: Date.now(), signalMap:{1204:62}};
        } else code = 302010205;
      } else assert.fail('Unexpected sampler request ' + pathname);
      return JSON.stringify({status, body:JSON.stringify({code,data})});
    },
  };
  const ctx = vm.createContext({QuickHost:host, crypto, Uint8Array, Uint32Array, TextEncoder, URL, URLSearchParams, btoa, atob});
  vm.runInContext(ios, ctx);
  const sample = ctx.LeapDirect.tripSampler(vault, 'login-id', 'car', vin);
  await sample(false);
  assert.equal(result.report?.soc, 62);
  assert.deepEqual([refreshes, exchanges, routes, regionReads], [1, 1, 1, 1]);
  locked = false;
  await sample(false);
  assert.equal(JSON.parse(vault).car.userId, 'vehicle-id');
  assert.equal(JSON.parse(vault).car.expiresAt, 0);
  assert.equal(exchanges, 1, 'a usable session with unknown expiry is not renewed again');
  assert.equal(regionReads, 2);
  rejectState = true;
  await sample(false);
  assert.equal(result.interrupt, undefined);
  assert.equal(result.report, undefined);
  assert.equal(exchanges, 2);
  rejectState = false;
  await sample(false);
  assert.equal(result.report?.soc, 62);
});
