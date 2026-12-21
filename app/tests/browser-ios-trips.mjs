import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browser, wait } from './cdp.mjs';

const url = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
function installFixture() {
  const vehicle = { id: 'review-c10', vin: 'REVIEWVIN00000001', nickname: '我的 C10', model: 'C10', source: 'live', carType: 'C10', seatLayout: 0, boundOwner: true,
    abilities: ['6','12','21','30','32','42','43','50','60','88','89'], abilitySource: 'abilities' };
  const second = { ...vehicle, id:'review-b10', vin:'REVIEWVIN00000002', nickname:'家里的 B10', model:'B10' };
  const cars = [vehicle, second];
  const account = sessionStorage.getItem('trip-fixture-account') ?? crypto.randomUUID();
  sessionStorage.setItem('trip-fixture-account', account);
  const scope = JSON.stringify([account, vehicle.id, vehicle.vin]);
  for (const [key, value] of Object.entries({ mode: 'cloud', activeVehicle: vehicle.id, ...(!sessionStorage.getItem('android') && {source:'phone'}), theme: 'light', recordPeriod: 'week', recordListViews: { trips: 'simple', charges: 'simple' } })) {
    localStorage.setItem('leapmore.' + key, JSON.stringify(value));
  }
  localStorage.setItem('leapmore.experimentalLiquidGlass', sessionStorage.getItem('android') ? 'true' : 'false');
  const creds = { account: { userId: account, token: 'fixture', expiresAt: Date.now() + 86400000 },
    car: { accessToken: 'fixture'.repeat(12), hkdfKeyHex: 'ab'.repeat(16), expiresAt: Date.now() + 86400000 },
    deviceId: 'fixture', vehicles: cars };
  let status = JSON.parse(sessionStorage.getItem('trip-fixture-state') ?? 'null') ?? {
    scope, vehicleId:vehicle.id, vehicle: vehicle.nickname, phase: 'idle', lastSample: 0, note: '',
  };
  let sampling = sessionStorage.getItem('trip-fixture-report') ? JSON.parse(sessionStorage.getItem('trip-fixture-report')) : undefined;
  const counts = () => JSON.parse(sessionStorage.getItem('trip-fixture-counts') ?? '{"web":{},"native":0,"start":0}');
  function count(fn) { const values = counts(); fn(values); sessionStorage.setItem('trip-fixture-counts',JSON.stringify(values)); }
  window.tripCounts = counts;
  window.tripActivity = 'charge';
  const store = () => sessionStorage.setItem('trip-fixture-state', JSON.stringify(status));
  let seq = 0, active = false;
  const pending = [];
  function frame(at, motion, odometer, speed) {
    pending.push({ seq: ++seq, frame: { at, data: { motion, odometer, speed, soc: 80, charge: 'unplugged' },
      changed: ['motion', 'odometer', 'speed', 'soc', 'charge'] } });
  }
  if (!sessionStorage.getItem('trip-fixture-history')) {
    const t = Date.now() - 18 * 60000;
    frame(t, 'parked', 12080, 0);
    for (let i = 0; i <= 12; i++) frame(t + (i + 1) * 60000, 'driving', 12080 + i * .8, 48);
    frame(t + 14 * 60000, 'parked', 12090.4, 0);
    frame(t + 15 * 60000, 'parked', 12090.4, 0);
  }
  const methods = { LeapTrip: ['configure','reading','state','start','stop','batch','ack','clear','pendingShortcut','applyShortcut','addListener','removeListener'], LeapVault: ['get','set','remove'],
    CapacitorHttp: ['request'], LeapWidget: ['configure','update','consumeDemo'], App: ['addListener','removeListener','getLaunchUrl','getInfo'],
    Browser: ['addListener','removeListener','close'], LeapSettings: ['setEdgeBackEnabled'],
    LeapGlassNavigation: ['update','addListener','removeListener'] };
  window.webkit = { messageHandlers: { bridge: {} } };
  if (sessionStorage.getItem('older-ios')) delete methods.LeapTrip;
  const listeners = new Map();
  if (sessionStorage.getItem('android')) {
    window.androidBridge = {};
    methods.LeapVault.push('credentials','rememberVehicles');
    methods.LeapRecorder = ['addListener','removeListener','getDiagnostics','start','stop','read','stage','batch','ack','clearScope','reconcile','requestRecordingNotifications'];
    methods.LeapSettings = ['checkBackground','open'];
  }
  const emitNative = (event, payload) => {
    for (const listener of listeners.values()) if (listener.event === event) listener.cb(payload);
  };
  window.openLauncher = action => emitNative('appUrlOpen', { url: 'com.leapmore.app://widget/launcher?action=' + action });
  window.glassNavigationUpdates = [];
  window.selectSystemTab = index => emitNative('systemTabSelected', { index });
  let shortcut;
  window.requestRecordingShortcut = (index, start) => {
    const car = cars[index];
    shortcut = { id: crypto.randomUUID(), target: JSON.stringify(['cloud:' + account, car.id, car.vin]), start };
    window.shortcutResult = null;
    emitNative('recordingShortcut', {});
  };
  let androidReport = JSON.parse(sessionStorage.getItem('android-report') ?? 'null');
  const androidRows = key => JSON.parse(sessionStorage.getItem('journal-' + key) ?? '[]');
  const androidSave = (key, rows) => sessionStorage.setItem('journal-' + key, JSON.stringify(rows));
  window.androidTick = (km, notify = true) => {
    emitNative('appStateChange', {isActive:false});
    const at = Date.now();
    androidReport = { queue:sessionStorage.getItem('android-queue'), received:at, delay:6000, t03:false, payload:{data:{vin:vehicle.vin,signalMap:{sts:at,1010:1,1318:km,1319:45}}} };
    sessionStorage.setItem('android-report', JSON.stringify(androidReport));
    const key = sessionStorage.getItem('android-queue');
    androidSave(key,[...androidRows(key),{seq:++seq, row:androidReport}]);
    if (notify) emitNative('sample', {scope:sessionStorage.getItem('android-running'),report:androidReport});
  };
  window.androidForeground = () => emitNative('appStateChange', {isActive:true});
  window.androidBack = () => emitNative('backButton', { canGoBack: true });
  window.androidTimeout = () => {
    emitNative('appStateChange', {isActive:false});
    const scope = sessionStorage.getItem('android-running');
    sessionStorage.removeItem('android-running');
    sessionStorage.setItem('android-sessions-' + scope, JSON.stringify([{reason:'timeout', stoppedAt:Date.now()}]));
    emitNative('status', {running:false, reason:'timeout', scope});
  };
  window.Capacitor = {
    PluginHeaders: Object.entries(methods).map(([name, list]) => ({ name, methods: list.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) })),
    nativeCallback: (plugin, method, opts, cb) => {
      const id = crypto.randomUUID();
      if (['LeapRecorder','LeapTrip','LeapGlassNavigation','App'].includes(plugin)) listeners.set(id, { event: opts.eventName, cb });
      return id;
    }, nativePromise: async (plugin, method, opts) => {
      if (plugin === 'LeapGlassNavigation') {
        if (method === 'removeListener') listeners.delete(opts.callbackId);
        if (method === 'update') window.glassNavigationUpdates.push(opts);
        return { system: opts.visible && opts.systemTabBar };
      }
      if (plugin === 'LeapSettings' && method === 'setEdgeBackEnabled') {
        window.edgeBackEnabled = opts.enabled;
        return {};
      }
      if (plugin === 'LeapSettings' && method === 'checkBackground') return {
        sdk:35, brand:'Android', release:'15', notifications:true, timeoutNotifications:false,
        recording:!!sessionStorage.getItem('android-running'),
        recordingType:sessionStorage.getItem('android-running') ? sessionStorage.getItem('fixture-fgs-type') ?? 'specialUse' : undefined,
      };
      if (plugin === 'LeapRecorder') {
        const scope = sessionStorage.getItem('android-running');
        if (method === 'read') return { owned:scope === opts.scope, report:androidReport };
        if (method === 'batch') {
          const rows = androidRows(opts.scope);
          return { cursor:rows.at(-1)?.seq ?? 0, rows:rows.map(r=>r.row) };
        }
        if (method === 'stage') androidSave(opts.scope,[...androidRows(opts.scope),...opts.frames.map(frame=>({seq:++seq,row:{frame}}))]);
        if (method === 'ack') androidSave(opts.scope,androidRows(opts.scope).filter(r=>r.seq > opts.cursor));
        if (method === 'clearScope') androidSave(opts.scope,[]);
        if (method === 'getDiagnostics') return { running: !!scope && scope === opts.scope, paused:sessionStorage.getItem('android-paused-' + opts.scope),
          sessions: JSON.parse(sessionStorage.getItem('android-sessions-' + opts.scope) ?? '[]') };
        if (method === 'removeListener') listeners.delete(opts.callbackId);
        if (method === 'start' || method === 'stop') {
          const running = method === 'start', reason = running ? '' : opts?.reason || 'user';
          if (running) {
            sessionStorage.removeItem('android-paused-' + opts.scope);
            sessionStorage.setItem('android-running', opts.scope);
            sessionStorage.setItem('android-queue',opts.binding.queue);
            sessionStorage.setItem('android-starts', 1 + Number(sessionStorage.getItem('android-starts')));
          } else {
            sessionStorage.removeItem('android-running');
            sessionStorage.setItem('android-sessions-' + scope, JSON.stringify([{reason}]));
          }
          emitNative('status', {running,reason,scope: running ? opts.scope : scope});
        }
        return {};
      }
      if (plugin === 'App' && method === 'removeListener') listeners.delete(opts.callbackId);
      if (plugin === 'LeapVault' && method === 'credentials') return creds;
      if (plugin === 'LeapVault') return method === 'get' && opts.key === 'leapmotor-session' ? { value: JSON.stringify(creds) } : {};
      if (plugin === 'CapacitorHttp') {
        const path = new URL(opts.url).pathname;
        let data = [];
        if (path.endsWith('/vehicle/list')) data = { bindcars: cars.map(c=>({carId:c.id,vin:c.vin,nickName:c.nickname,seriesName:c.model,carType:c.model,abilities:c.abilities})) };
        if (path.endsWith('/signal/info/query')) {
          const car = cars.find(c => c.vin === opts.headers.carvin) ?? vehicle;
          count(v => v.web[car.id] = (v.web[car.id] ?? 0) + 1);
          if (window.holdTripQuery) await new Promise(resolve => { window.releaseTripQuery = () => { window.holdTripQuery = false; resolve(); }; });
          data = {vin:car.vin,signalMap:{sts:Date.now(),1010:0,644:0,865:0,645:0,866:0,100003:car === second ? 34 : 65}};
          if (window.androidOdometer) Object.assign(data.signalMap, {1318:window.androidOdometer,1010:1,1319:45});
        }
        return {status:200, data:{code:0,data}};
      }
      if (plugin !== 'LeapTrip') return {};
      if (method === 'removeListener') { listeners.delete(opts.callbackId); return {}; }
      if (method === 'pendingShortcut') return shortcut ?? {};
      if (method === 'applyShortcut') {
        if (!shortcut || opts.id !== shortcut.id) throw Error('快捷指令已失效');
        const requested = shortcut; shortcut = undefined;
        window.shortcutResult = opts.issue ?? 'ok';
        if (opts.issue) throw Error(opts.issue);
        if (requested.start !== (status.phase === 'recording')) {
          await window.Capacitor.nativePromise('LeapTrip', requested.start ? 'start' : 'stop', {account, id:vehicle.id, vin:vehicle.vin});
        }
        return {};
      }
      if (method === 'configure') { active = opts.account === account && opts.cars.some(c => c.id === vehicle.id); return {}; }
      if (opts.account !== account || !cars.some(c => c.id === opts.id && c.vin === opts.vin)) throw Error('车辆未绑定');
      if (method === 'start') {
        if (!active || opts.id !== vehicle.id) throw Error('车辆未授权');
        if (window.denyNextTripStart) { window.denyNextTripStart = false; throw Error('系统暂未允许后台记录，请稍后重试'); }
        const previousSample = status.lastSample;
        const lastSample = Math.max(Date.now(), previousSample + 2), charging = window.tripActivity === 'charge';
        count(v=>{ v.start++; v.native++; });
        status = {...status, phase:'recording', lastSample, note:''};
        sampling = {vehicleId:vehicle.id,updatedAt:lastSample,reportedAt:lastSample,soc:73,locked:true,charging:charging?'charging':'unplugged',
          chargeType:'ac',chargingPowerKw:charging?7.2:null,isDriving:!charging,parked:charging,speedKmh:charging?0:42,tirePressureKpa:[null,null,null,null]};
        sessionStorage.setItem('trip-fixture-report',JSON.stringify(sampling));
        if (charging) {
          pending.push({seq:++seq,frame:{at:lastSample,data:{motion:'parked',soc:73,charge:'charging',chargeType:'ac',power:7.2},
            changed:['motion','soc','charge','chargeType','power']}});
        } else {
          frame(Math.max(lastSample-1000, previousSample+1), 'driving', 12091, 36);
          frame(lastSample, 'driving', 12091.7, 42);
        }
        store();
      }
      if (method === 'stop') { status = {...status, phase:'ended', note:''}; store(); }
      const ownsSampling = opts.id === vehicle.id && status.phase === 'recording';
      const reading = ownsSampling ? { ownsSampling, report:sampling, reportVersion:status.lastSample } : { ownsSampling };
      if (method === 'reading') return reading;
      if (method === 'batch') return opts.id === vehicle.id ? {cursor:pending.at(-1)?.seq ?? 0, frames:pending.map(s=>s.frame)} : {cursor:0,frames:[]};
      if (method === 'ack') { while (pending[0]?.seq <= opts.cursor) pending.shift(); sessionStorage.setItem('trip-fixture-history','1'); return {}; }
      return { ...status, ...reading };
    }
  };
  window.publishChargeFixture = () => {
    const at = Math.max(Date.now(), status.lastSample + 1);
    count(v => v.native++);
    status = {...status, lastSample:at};
    sampling = {...sampling, reportedAt:at, updatedAt:at, soc:74};
    pending.push({ seq:++seq, frame:{at,data:{motion:'parked',soc:74,charge:'charging',chargeType:'ac',power:7.2},
      changed:['motion','soc','charge','chargeType','power']} });
    sessionStorage.setItem('trip-fixture-report',JSON.stringify(sampling));
    store();
    document.dispatchEvent(new Event('visibilitychange'));
  };
  window.interruptTripFixture = () => {
    status = {...status, phase:'interrupted', note:'已保留中断前的采样'};
    pending.push({seq:++seq, frame:{at:status.lastSample+1,data:{},changed:[],tripBoundary:'interrupted'}});
    store();
    document.dispatchEvent(new Event('visibilitychange'));
  };
}
const b = await browser('about:blank', 390, 844);
async function until(check) {
  for (let i=0;i<100;i++) { if (await b.run(check)) return; await wait(100); }
  throw Error('未达到 ' + check + '\n' + await b.run('document.body.innerText') + '\n' + b.errors.join('\n'));
}
async function phase(value) {
  await until('document.querySelector(".manual-trip")?.dataset.phase === '+JSON.stringify(value)+' && !document.querySelector(".manual-trip button")?.disabled');
}
async function capture(name) {
  if (!process.env.LEAP_TRIP_SCREENSHOTS) return;
  await until('!document.querySelector(".toast")?.innerText');
  await b.run('document.fonts.ready.then(()=>true)');
  const {data} = await b.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
  await writeFile(join(process.env.LEAP_TRIP_SCREENSHOTS, name+'.png'),Buffer.from(data,'base64'));
}
const touch = (type, point) => b.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
async function revealFixtureRecord() {
  // The iOS history starts 18 minutes ago, the restored Android snapshot 29 minutes ago.
  await until('!!document.querySelector(".record-day, .record-period-empty, .record-month")');
  if (await b.run('!!document.querySelector(".record-period-empty")')) {
    await b.click('.record-range-toggle');
    await b.click('.range-menu button:last-child');
    await until('!!document.querySelector(".record-month")');
  }
  if (await b.run('!!document.querySelector(".record-month")')) {
    if (!await b.run('!!document.querySelector(".record-day")')) await b.click('.record-month > button');
    if (!await b.run('document.querySelector(".record-day").open')) await b.click('.record-day summary');
  }
}
async function dragFromTitle(distance) {
  const y = await b.run(`(() => { const title = document.querySelector('.settings-title, .appbar .title').getBoundingClientRect(); return title.top + title.height / 2; })()`);
  await touch('touchStart', { x: 132, y });
  for (const fraction of [.25, .5, .75, 1]) await touch('touchMove', { x: 132 + distance * fraction, y });
}
try {
  await b.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+ installFixture.toString() +')()'});
  await b.navigate(url+'#/records');
  await phase('idle'); await revealFixtureRecord(); await until('document.body.innerText.includes("10.4 km")');
  assert.ok(await b.run('document.querySelector(".manual-trip").getBoundingClientRect().height <= 72'), '待记录控件应保持紧凑');
  assert.ok(await b.run('document.querySelector(".manual-trip button").getBoundingClientRect().height >= 44'), '缩小记录卡后仍应保留按钮的触控区域');
  await capture('trip-idle');
  const route = async path => { await b.run('location.hash=' + JSON.stringify(path)); };
  const checkHomeTools = () => until(`(() => {
    const tools = [...document.querySelectorAll('.app-view .home-entries .entry')];
    const cards = document.querySelector('.app-view .home-cards .grid2')?.getBoundingClientRect();
    return cards && tools.map(item => item.textContent).join() === '充电,胎压,控制' && tools.every(item => {
      const box = item.getBoundingClientRect();
      const label = item.querySelector('.entry-title').getBoundingClientRect();
      return box.height >= 44 && box.top >= cards.bottom - 1 && label.bottom < innerHeight - 64 &&
        item.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    });
  })()`);
  await route('/home'); await until(`!!document.querySelector('.hero-tools button[aria-label="刷新"]:not(:disabled)')`);
  assert.equal(await b.run('!!document.querySelector("[data-gesture-diagnostics]")'), false, 'The temporary gesture overlay is no longer installed');
  await until('!document.querySelector(".tabbar") && window.glassNavigationUpdates.at(-1)?.visible === true');
  await checkHomeTools();
  const nativeIcons = await b.run('window.glassNavigationUpdates.find(update => update.visible && update.systemTabBar)?.iconMasks');
  assert.equal(new Set(nativeIcons).size, 4, 'The system tab bar receives a distinct original icon for each tab');
  assert.ok(nativeIcons.every(icon => icon.startsWith('iVBORw0KGgo')), 'The original icons are encoded as PNG masks');
  for (const trigger of ['[aria-label=空调预设]', '.hero-actions [aria-label^=车窗]']) {
    const count = await b.run('window.glassNavigationUpdates.length');
    await until('!!document.querySelector(' + JSON.stringify(trigger + ':not(:disabled)') + ')');
    await b.click(trigger);
    await until('!!document.querySelector("dialog[open].anchored-dialog") && window.glassNavigationUpdates.at(-1)?.blocked === true');
    assert.equal(await b.run('!!document.querySelector(".tabbar")'), false);
    await b.run('window.selectSystemTab(1)');
    assert.equal(await b.run('location.hash'), '#/home');
    await b.click('dialog.anchored-dialog');
    await until('!document.querySelector("dialog[open]") && window.glassNavigationUpdates.at(-1)?.blocked === false');
    assert.ok(await b.run('window.glassNavigationUpdates.slice(' + count + ').every(update => update.visible && update.systemTabBar)'));
  }
  await b.click('[aria-label=座椅与加热]');
  await until('!!document.querySelector("dialog[open]") && window.glassNavigationUpdates.at(-1)?.visible === false');
  assert.equal(await b.run('!!document.querySelector(".tabbar")'), false);
  await b.click('dialog[open] [aria-label=关闭]');
  await until('!document.querySelector("dialog[open]") && window.glassNavigationUpdates.at(-1)?.visible === true');
  await b.run('window.selectSystemTab(1)');
  await until('location.hash === "#/records"');
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  await until('!document.querySelector(".tabbar") && window.glassNavigationUpdates.at(-1)?.selected === 1');
  assert.ok(await b.run('window.glassNavigationUpdates.at(-1).systemTabBar'), 'UIKit handles reduced transparency');
  await route('/mine/experiments');
  await until('!!document.querySelector("[role=switch][aria-label=自动签到]")');
  assert.equal(await b.run('!!document.querySelector("[aria-label=液态玻璃底栏]")'), false, 'iOS no longer exposes a glass experiment switch');
  await b.send('Emulation.setEmulatedMedia', { features: [] });
  await route('/home');
  const edge = (edgePhase, distance = 0) => b.run(`window.dispatchEvent(Object.assign(new Event('leapmore:edgeback'), ${JSON.stringify({ edgePhase, distance })}))`);
  const edgeBack = async () => { await edge('began'); await edge('committed', 145); };
  await until('window.edgeBackEnabled === false');
  await edgeBack();
  assert.equal(await b.run('location.hash'), '#/home', 'Edge back ignores hidden return links');
  for (const [tab, index] of [['/records', 1], ['/energy', 2], ['/mine', 3]]) {
    await until('!document.querySelector(".tabbar") && window.glassNavigationUpdates.at(-1)?.visible === true');
    await b.run('window.selectSystemTab(' + index + ')');
    await until(`location.hash === ${JSON.stringify('#' + tab)}`);
    await until('window.edgeBackEnabled === false');
    assert.equal(await b.run(`Array.from(document.querySelectorAll('a[aria-label="返回"]')).some(a => a.getClientRects().length > 0)`), false, 'Root tabs have no page back button');
  }
  await until(`!!document.querySelector('a[href="#/mine/appearance"]')`);
  await b.run(`(() => {
    window.appearanceEntered = false;
    const observer = new MutationObserver(() => {
      if (document.querySelector('.page-entering > .app-view')) {
        window.appearanceEntered = true;
        observer.disconnect();
      }
    });
    observer.observe(document.querySelector('.app-screen'), { attributes:true, attributeFilter:['class'] });
    document.querySelector('a[href="#/mine/appearance"]').click();
  })()`);
  await until('!!document.querySelector(".swipe-back-enabled") && location.hash === "#/mine/appearance"');
  await until('window.appearanceEntered');
  await until('!document.querySelector(".page-entering")');
  const edgeY = await b.run('document.querySelector(".settings-title, .appbar .title").getBoundingClientRect().top + 8');
  await touch('touchStart', { x: 5, y: edgeY });
  for (const x of [25, 65, 140]) await touch('touchMove', { x, y: edgeY });
  await until('!!document.querySelector(".swipe-back-previewing > .swipe-back-snapshot")');
  assert.match(await b.run('document.querySelector(".swipe-back-snapshot").style.transform'), /translateX\(-/);
  await touch('touchMove', { x: 96, y: edgeY });
  await touch('touchEnd');
  await until('!document.querySelector(".swipe-back-snapshot")');
  assert.equal(await b.run('location.hash'), '#/mine/appearance', 'Pulling back after a long edge drag cancels the swipe');
  await dragFromTitle(60);
  await until(`document.querySelector('.swipe-back-snapshot .appbar .title')?.textContent === '我的'`);
  assert.match(await b.run(`document.querySelector('.swipe-back-previewing > .app-view').style.transform`), /translateX\([1-9]/, 'Appearance preview follows the finger before navigation');
  await touch('touchEnd');
  await until('!document.querySelector(".swipe-back-snapshot")');
  assert.equal(await b.run('location.hash'), '#/mine/appearance', 'Short swipe rolls back without navigation');
  await dragFromTitle(145);
  await touch('touchCancel');
  await until('!document.querySelector(".swipe-back-snapshot")');
  assert.equal(await b.run('location.hash'), '#/mine/appearance', 'Cancelled touch never navigates');
  await dragFromTitle(145);
  assert.equal(await b.run('location.hash'), '#/mine/appearance');
  await touch('touchEnd');
  await until('location.hash === "#/mine" && !document.querySelector(".swipe-back-snapshot")');
  await until(`!!document.querySelector('a[href="#/mine/experiments"]')`);
  await b.click('a[href="#/mine/experiments"]');
  await until('location.hash === "#/mine/experiments" && document.querySelector(".settings-title")?.textContent === "实验功能"');
  await dragFromTitle(145);
  assert.equal(await b.run('!!document.querySelector(".swipe-back-snapshot .settings-page")'), true, 'A secondary page outside the pilot previews its actual back destination');
  await touch('touchEnd');
  await until('location.hash === "#/mine" && !document.querySelector(".swipe-back-snapshot")');
  await b.click('a[href="#/mine/experiments"]');
  await until('document.querySelector(".settings-title")?.textContent === "实验功能" && window.edgeBackEnabled === true');
  await edge('began', 12);
  await edge('moved', 96);
  assert.equal(await b.run(`document.querySelector('.swipe-back-previewing > .app-view')?.style.transform`), 'translateX(96px)', 'Native left-edge progress drives the same preview without changing route');
  assert.equal(await b.run('location.hash'), '#/mine/experiments');
  await edge('cancelled', 96);
  await until('!document.querySelector(".swipe-back-snapshot")');
  assert.equal(await b.run('location.hash'), '#/mine/experiments', 'Native left-edge cancellation rolls back');
  await edge('began', 12);
  await edge('moved', 120);
  await b.run(`window.previewDialog = document.body.appendChild(document.createElement('dialog')); previewDialog.showModal()`);
  await until('!document.querySelector(".swipe-back-snapshot") && window.edgeBackEnabled === false');
  await edge('committed', 145);
  assert.equal(await b.run('location.hash'), '#/mine/experiments', 'A dialog opening during native preview prevents navigation');
  await b.run('previewDialog.remove()');
  await until('window.edgeBackEnabled === true');
  await edgeBack();
  await until('location.hash === "#/mine" && !document.querySelector(".swipe-back-snapshot")');
  await until(`!!document.querySelector('.mine-page a[href="#/appearance"]')`);
  await b.click('.mine-page a[href="#/appearance"]');
  await until(`!!document.querySelector('.appearance-route:not([hidden]) .appearance-controls h2')`);
  const settingsY = await b.run(`(() => {
    const r = document.querySelector('.appearance-controls h2').getBoundingClientRect();
    return r.top + r.height / 2;
  })()`);
  await touch('touchStart', { x: 60, y: settingsY });
  for (const x of [95, 130, 165, 205]) await touch('touchMove', { x, y: settingsY });
  assert.equal(await b.run('!!document.querySelector(".swipe-back-snapshot .mine-page")'), true, 'The vehicle appearance settings heading can start an interactive return');
  await touch('touchEnd');
  await until('location.hash === "#/mine" && !document.querySelector(".swipe-back-snapshot")');
  await route('/home');
  await checkHomeTools();
  const detailRoute = '/charges/edge-back-fixture';
  const chargeBack = '.appbar a[aria-label="返回"][href="#/records?tab=charges"]';
  await route(detailRoute); await until(`!!document.querySelector('${chargeBack}')`);
  await b.click(chargeBack);
  await until('location.hash === "#/records?tab=charges"');
  const buttonDestination = await b.run('location.hash');
  await route('/home');
  await route(detailRoute); await until(`!!document.querySelector('${chargeBack}')`);
  await until('window.edgeBackEnabled === true');
  await b.run('const edgeBackDialog = document.body.appendChild(document.createElement("dialog")); edgeBackDialog.showModal()');
  await until('window.edgeBackEnabled === false');
  await dragFromTitle(145);
  await touch('touchEnd');
  assert.equal(await b.run('location.hash'), '#' + detailRoute, 'Content swipe leaves an open modal in place');
  await edgeBack();
  assert.equal(await b.run('location.hash'), '#' + detailRoute, 'Edge back leaves an open modal in place');
  assert.equal(await b.run('edgeBackDialog.open'), true);
  await b.run('edgeBackDialog.close()');
  await until('window.edgeBackEnabled === true');
  await b.run('edgeBackDialog.showModal()');
  await until('window.edgeBackEnabled === false');
  await b.run('edgeBackDialog.remove()');
  await until('window.edgeBackEnabled === true');
  await edgeBack();
  await until('location.hash === ' + JSON.stringify(buttonDestination));
  await route(detailRoute);
  await until(`!!document.querySelector('${chargeBack}')`);
  await dragFromTitle(145);
  assert.equal(await b.run('!!document.querySelector(".swipe-back-snapshot")'), false, 'Cold entry does not preview a different page');
  await touch('touchEnd');
  await until('location.hash === ' + JSON.stringify(buttonDestination));
  await route('/home'); await until(`!!document.querySelector('.hero-tools button[aria-label="刷新"]:not(:disabled)')`);
  await b.run('window.holdTripQuery = true'); await b.click('.hero-tools [aria-label="刷新"]');
  await until('typeof window.releaseTripQuery === "function"');
  await route('/charging'); await phase('idle');
  await capture('charging-idle');
  const startReads = await b.run('tripCounts().web["review-c10"]');
  await b.click('.manual-trip button');
  await wait(120);
  assert.equal(await b.run('tripCounts().start'),0,'启动应等待在途的同车查询结束');
  await b.run('releaseTripQuery()'); await phase('recording');
  await until('document.querySelector(".charging-status")?.innerText.includes("73%")');
  await capture('charging-recording');
  const stamp = await b.run('document.querySelector(".manual-trip time").dateTime');
  await route('/records?tab=charges'); await phase('recording');
  await until('document.body.innerText.includes("7.2 kW")');
  await revealFixtureRecord();
  await capture('charging-history-recording');
  const chargeEntry = 'a.trip-row[href^="#/charges/"]';
  await until(`!!document.querySelector('${chargeEntry}')`);
  await b.click(chargeEntry);
  await until('location.hash.startsWith("#/charges/") && !!document.querySelector(".swipe-back-enabled")');
  await dragFromTitle(145);
  await until('!!document.querySelector(".swipe-back-snapshot .records-page")');
  assert.equal(await b.run('location.hash.startsWith("#/charges/")'), true, 'Charge details stay mounted during the charge-list preview');
  await touch('touchEnd');
  await until('location.hash === "#/records?tab=charges" && !document.querySelector(".swipe-back-snapshot")');
  await b.run('publishChargeFixture()');
  await until('document.querySelector(".manual-trip-metrics")?.innerText.includes("74.0%")');
  await route('/charging'); await until('document.querySelector(".charging-status")?.innerText.includes("74%")');
  const updatedStamp = await b.run('document.querySelector(".manual-trip time").dateTime');
  assert.notEqual(updatedStamp,stamp);
  await route('/records'); await phase('recording');
  assert.equal(await b.run('document.querySelector(".manual-trip time").dateTime'),updatedStamp);
  await route('/home'); await until(`!!document.querySelector('.hero-tools button[aria-label="刷新"]:not(:disabled)')`);
  await b.click('.hero-tools [aria-label="刷新"]');
  await route('/charging'); await b.reload(); await phase('recording');
  await until('document.querySelector(".charging-status")?.innerText.includes("74%")');
  await route('/vehicle-manage'); await until('document.querySelectorAll(".vcard").length === 2');
  await b.click('.vcard:nth-of-type(2)'); await route('/charging');
  await until('document.querySelector(".charging-status")?.innerText.includes("34%")');
  assert.ok(await b.run('tripCounts().web["review-b10"] >= 1'));
  await route('/vehicle-manage'); await until('document.querySelectorAll(".vcard").length === 2');
  await b.click('.vcard'); await route('/records?tab=charges'); await phase('recording');
  assert.equal(await b.run('tripCounts().web["review-c10"]'),startReads,'记录页切换、手动刷新、切车、重开均应复用原生采样');
  assert.equal(await b.run('tripCounts().native'),2);
  await route('/records'); await phase('recording'); await b.click('.manual-trip button'); await phase('ended');
  await until('tripCounts().web["review-c10"] > '+startReads);
  await route('/charging'); await phase('ended');
  await b.run("window.tripActivity = 'drive'"); await route('/records'); await phase('ended');
  await b.click('.manual-trip button'); await phase('recording');
  assert.match(await b.run('document.querySelector(".manual-trip time").innerText'),/\d{2}:\d{2}:\d{2}/);
  await until("document.querySelector('.manual-trip-metrics')?.innerText.includes('0.7 km')");
  await capture('trip-recording');
  await b.click('.manual-trip .trip-end-action');
  await until('document.querySelector(".app-toast")?.innerText.includes("后台继续记录")');
  await phase('recording');
  await until('!document.querySelector(".manual-trip .trip-end-action")');
  await b.run('interruptTripFixture()'); await phase('interrupted');
  const timestamp = await b.run('document.querySelector(".manual-trip time").dateTime');
  await until('document.querySelector(".manual-trip-note")?.textContent.includes("中断")');
  await capture('trip-interrupted');
  await b.reload(); await phase('interrupted');
  assert.equal(await b.run('document.querySelector(".manual-trip time").dateTime'),timestamp);
  await b.click('.manual-trip button'); await phase('recording');
  await b.click('.manual-trip button'); await phase('ended');
  const selectSource = async label => {
    await route('/records-source'); await until('!!document.querySelector(".source-opt")');
    await b.run(`[...document.querySelectorAll('.source-opt')].find(el => el.querySelector('b').textContent === ${JSON.stringify(label)}).click()`);
  };
  const starts = await b.run('tripCounts().start');
  await selectSource('关闭记录');
  await route('/records'); await revealFixtureRecord(); await until('document.body.innerText.includes("10.4 km")');
  assert.equal(await b.run('!!document.querySelector(".manual-trip,.recording")'), false);
  await b.run('requestRecordingShortcut(0, true)'); await until('window.shortcutResult?.includes("启用 App 后台记录")');
  await selectSource('App 后台记录');
  await until('tripCounts().start === ' + (starts + 1));
  await phase('recording');
  assert.equal(await b.run("document.querySelector('.manual-trip-name b').textContent"),'后台记录');
  await selectSource('App 后台记录');
  await route('/records'); await phase('recording');
  assert.equal(await b.run('tripCounts().start'), starts + 1);
  await b.click('.manual-trip button'); await phase('ended');
  await route('/records-source'); await phase('ended');
  await b.run('window.denyNextTripStart = true');
  await selectSource('App 后台记录');
  await until('document.querySelector(".manual-trip-note")?.textContent.includes("系统暂未允许")');
  assert.equal(await b.run('document.querySelector(".manual-trip button").textContent'),'开始记录');
  await b.click('.manual-trip button'); await phase('recording');
  await route('/records?tab=charges'); await phase('recording');
  await b.click('.manual-trip button'); await phase('ended');
  const shortcutStarts = await b.run('tripCounts().start');
  await b.run('requestRecordingShortcut(0, true)'); await phase('recording');
  await b.run('requestRecordingShortcut(0, true)'); await until('window.shortcutResult === "ok"');
  assert.equal(await b.run('tripCounts().start'), shortcutStarts + 1);
  await b.run('requestRecordingShortcut(1, false)'); await until('window.shortcutResult?.includes("另一辆车")');
  await b.run('requestRecordingShortcut(0, false)'); await phase('ended');
  await b.run('requestRecordingShortcut(0, false)'); await until('window.shortcutResult === "ok"');
  await b.run("sessionStorage.setItem('older-ios','1')"); await b.reload();
  await until('!!document.querySelector(".period-summary")'); assert.equal(await b.run('!!document.querySelector(".manual-trip")'),false);
  await until('window.glassNavigationUpdates.at(-1)?.systemTabBar === true && !document.querySelector(".tabbar")');
  await route('/mine/appearance');
  await until('!!document.querySelector(".theme-page")');
  assert.equal(await b.run('!!document.querySelector("[aria-label=底栏样式]")'), false);
  await route('/charging'); await until('!!document.querySelector(".charging-status")');
  assert.equal(await b.run('!!document.querySelector(".manual-trip")'),false);
  await route('/records?tab=charges'); await until('!!document.querySelector(".period-summary")');
  assert.equal(await b.run('!!document.querySelector(".manual-trip")'),false);
  await b.run("sessionStorage.removeItem('older-ios');sessionStorage.setItem('android','1');localStorage.removeItem('leapmore.source');localStorage.removeItem('leapmore.chosePhoneRecording');localStorage.removeItem('leapmore.androidGlassNavigation')"); await b.reload();
  await until('!!document.querySelector(".period-summary")');
  await route('/vehicles');
  await until('!!document.querySelector(".vcard.selected")');
  const selectionHistoryLength = await b.run('history.length');
  await b.run('[...document.querySelectorAll("button")].find(button => button.textContent === "进入车辆").click()');
  await until('!!document.querySelector(".vehicle-energy-sheet") || location.hash === "#/home"');
  if (await b.run('!!document.querySelector(".vehicle-energy-sheet")')) {
    await b.run('[...document.querySelectorAll(".vehicle-energy-sheet button")].find(button => button.textContent === "稍后设置").click()');
  }
  await until('location.hash === "#/home" && !!document.querySelector(".tabbar")');
  assert.equal(await b.run('history.length'), selectionHistoryLength, 'Entering a vehicle replaces the selection page');
  const checkLite = async () => {
    await until('!!document.querySelector(".tabbar:not(.nav-glass)")');
    assert.equal(await b.run('getComputedStyle(document.querySelector(".tabbar")).backdropFilter'), 'none');
    assert.equal(await b.run('!!document.querySelector(".tabbar .glass-filter-defs, .tabbar[data-edge-refraction]")'), false);
  };
  await checkLite();
  const liteTabs = await b.run(`Array.from(document.querySelectorAll('.tabbar button'), button => {
    const r = button.getBoundingClientRect(); return {x:r.left + r.width / 2, y:r.top + r.height / 2};
  })`);
  await touch('touchStart', liteTabs[0]);
  await touch('touchMove', liteTabs[1]);
  await until('!!document.querySelector(".tabbar[data-dragging] [aria-label=记录][data-highlighted=true]")');
  await touch('touchEnd');
  await until('location.hash === "#/records"');
  await checkLite();
  await b.click('.tabbar [aria-label=我的]');
  await until(`location.hash === "#/mine" && !!document.querySelector('a[href="#/mine/appearance"]')`);
  await b.click('a[href="#/mine/appearance"]');
  await until('!!document.querySelector("[aria-label=底栏样式] button:first-child[aria-pressed=true]")');
  await b.click('[aria-label=底栏样式] button:last-child');
  await until('localStorage.getItem("leapmore.androidGlassNavigation") === "true"');
  await route('/home');
  await b.reload();
  await until('!!document.querySelector(".tabbar.nav-glass")');
  await until('!!document.querySelector(".tabbar[data-edge-refraction]")');
  assert.equal(await b.run('document.querySelectorAll(".tabbar feDisplacementMap").length'), 1);
  assert.match(await b.run('getComputedStyle(document.querySelector(".tabbar")).backdropFilter'), /^url\(.*#glass-edge-.*\)$/);
  // On Android a zero-size SVG can shift the entire backdrop, even when the
  // filter URL resolves. Check the viewport and the actual texture on resize.
  const checkRim = async () => {
    await until(`(() => {
      const bar = document.querySelector('.tabbar'), svg = bar.querySelector('.glass-filter-defs');
      return svg.clientWidth === bar.offsetWidth && svg.clientHeight === bar.offsetHeight;
    })()`);
    const [center, left, right, top, bottom, nearLeft, nearRight] = await b.run(`(async () => {
      const map = new Image();
      map.src = document.querySelector('.tabbar feImage').getAttribute('href');
      await map.decode();
      const canvas = document.createElement('canvas');
      const w = canvas.width = map.naturalWidth, h = canvas.height = map.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(map, 0, 0);
      return [[w/2,h/2],[2,h/2],[w-3,h/2],[w/2,2],[w/2,h-3],[w/4,2],[3*w/4,2]]
        .map(([x,y])=>Array.from(ctx.getImageData(x,y,1,1).data));
    })()`);
    assert.ok(Math.abs(center[0]-128)<=1 && Math.abs(center[1]-128)<=1);
    assert.ok(left[0] > 165 && right[0] < 91 && top[1] > 165 && bottom[1] < 91);
    assert.ok(nearLeft[0] > 140 && nearRight[0] < 116, 'The long edge bends towards the centre');
  };
  await checkRim();
  for (const width of [340, 390]) {
    await b.send('Emulation.setDeviceMetricsOverride', { width, height: 844, deviceScaleFactor: 1, mobile: true });
    await checkRim();
  }
  const centers = await b.run(`Array.from(document.querySelectorAll('.tabbar button'), button => {
    const r = button.getBoundingClientRect(); return {x:r.left + r.width / 2, y:r.top + r.height / 2};
  })`);
  const lensAtRest = `!document.querySelector('.tabbar:is([data-dragging],[data-lens-travel])') &&
    !document.querySelector('.tab-indicator').getAnimations().some(animation => animation.transitionProperty === 'translate') &&
    getComputedStyle(document.querySelector('.tab-indicator'),'::before').opacity === '0'`;
  await b.run(`(() => {
    const bar = document.querySelector('.tabbar'), lens = bar.querySelector('.tab-indicator');
    window.lensSamples = [];
    bar.addEventListener('transitionrun', e => {
      if (e.target !== lens || e.propertyName !== 'opacity' || e.pseudoElement !== '::before') return;
      const glass = getComputedStyle(lens, '::before'), tint = getComputedStyle(lens, '::after');
      function measure() {
        const zoom = +glass.opacity;
        if (zoom > 0 && zoom < 1)
          window.lensSamples.push([bar.hasAttribute('data-dragging'), zoom, +tint.opacity, glass.scale, tint.scale]);
        if (lens.getAnimations({subtree:true}).some(t => t.transitionProperty === 'opacity')) requestAnimationFrame(measure);
      }
      measure();
    });
  })()`);
  await touch('touchStart', centers[0]);
  await until(`parseFloat(getComputedStyle(document.querySelector('.tab-indicator'),'::before').scale) > 1.1`);
  await touch('touchMove', centers[2]);
  await until(`parseFloat(getComputedStyle(document.querySelector('.tabbar [aria-label="统计"]')).scale) > 1.1`);
  assert.equal(await b.run('document.querySelector(".tabbar [aria-current]").ariaLabel'), '车辆');
  assert.equal(await b.run('getComputedStyle(document.querySelector(".tab-indicator"),"::before").backdropFilter'), 'none',
    'Android zooms a single set of glyphs. Nested SVG backdrops can double the text.');
  await touch('touchCancel');
  await until(lensAtRest);
  assert.equal(await b.run('location.hash'), '#/home');
  const samples = await b.run('window.lensSamples');
  for (const held of [true, false]) {
    assert.ok(samples.some(([pressed]) => pressed === held), 'The lens interpolates on both press and release');
  }
  for (const [, glass, tint, glassScale, tintScale] of samples) {
    assert.ok(Math.abs(glass + tint - 1) < .001, 'Tint stays visible until the lens takes over');
    assert.equal(glassScale, tintScale);
  }
  await touch('touchStart', centers[2]);
  await until('!!document.querySelector(".tabbar[data-lens-held][data-lens-travel]")');
  await touch('touchCancel');
  await until(lensAtRest);
  assert.equal(await b.run('location.hash'), '#/home');
  await b.run(`document.querySelector('.tabbar').addEventListener('transitionrun', event => {
    if (event.propertyName === 'translate') window.sawLensTravel = !!document.querySelector('.tabbar[data-lens-travel]');
  });`);
  await b.click('.tabbar [aria-label="记录"]');
  await until('location.hash === "#/records" && window.sawLensTravel === true');
  await until(lensAtRest);
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await b.click('.tabbar [aria-label="车辆"]');
  await until('location.hash === "#/home"');
  assert.equal(await b.run('getComputedStyle(document.querySelector(".tab-indicator")).transitionDuration'), '0s');
  await b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
  await until('!document.querySelector(".tabbar[data-edge-refraction]")');
  assert.equal(await b.run('getComputedStyle(document.querySelector(".tabbar")).backdropFilter'), 'none');
  await b.send('Emulation.setEmulatedMedia', { features: [] });
  await until('!!document.querySelector(".tabbar[data-edge-refraction]")');
  await b.run('window.climateRequest = "climate&request=" + crypto.randomUUID(); window.openLauncher(window.climateRequest)');
  await until('location.hash === "#/climate" && !document.querySelector("dialog[open]")');
  await b.run('window.openLauncher("walk")');
  await until('location.hash === "#/location" && !!document.querySelector(".location-page") && !history.state?.usr?.walkToCar');
  await b.run('window.openLauncher("lock")');
  assert.equal(await b.run('location.hash'), '#/location', 'The launcher does not expose a two-way lock toggle');
  await b.run('window.openLauncher(window.climateRequest)');
  await wait(120);
  assert.equal(await b.run('location.hash'), '#/location', 'A retained iOS launch request is consumed only once');
  await route('/mine/experiments');
  await until('!!document.querySelector("[role=switch][aria-label=自动签到]")');
  assert.equal(await b.run('!!document.querySelector("[aria-label=液态玻璃底栏]")'), false, 'Android no longer exposes a glass experiment switch');
  await route('/home');
  await until('!!document.querySelector(".tabbar")');
  await b.click('.tabbar [aria-label="记录"]');
  await until('location.hash === "#/records"');
  await b.click('[aria-label="记录设置"]');
  await until('location.hash === "#/records-source"');
  await b.run('androidBack()');
  await until('location.hash === "#/records"');
  await b.run('androidBack()');
  await until('location.hash === "#/home"');
  await b.run('androidBack()');
  assert.equal(await b.run('location.hash'), '#/home', 'Android back stops at the vehicle home tab');
  await route('/records?tab=charges');
  await until('!!document.querySelector(".period-summary")');
  assert.equal(await b.run("sessionStorage.getItem('android-starts')"), null);
  // Older releases wrote their hybrid default even before the first source selection.
  await b.run("localStorage.setItem('leapmore.source', JSON.stringify('hybrid'))"); await b.reload();
  await until('document.body.innerText.includes("开启后台记录")');
  assert.equal(await b.run("sessionStorage.getItem('android-starts')"), null);
  await selectSource('App 后台记录');
  await until('document.body.innerText.includes("记录中")');
  const webBeforeNative = await b.run('tripCounts().web["review-c10"]');
  await b.run('androidTick(5101,false)');
  await b.reload();
  await until(`import('/src/data/localDatabase.ts').then(async db => (await db.readDataset('cloud-frames:' +
    sessionStorage.getItem('trip-fixture-account') + ':review-c10'))?.some(frame => frame.data.odometer === 5101))`);
  assert.equal(await b.run('tripCounts().web["review-c10"]'), webBeforeNative);
  await b.run('androidForeground()');
  await selectSource('App 后台记录');
  await route('/records'); await b.reload();
  await until('!!document.querySelector(".period-summary")');
  assert.equal(await b.run("Number(sessionStorage.getItem('android-starts'))"), 1);
  await route('/background-guide');
  await until('document.body.innerText.includes("specialUse") && !document.body.innerText.includes("6 小时")');
  await b.run("sessionStorage.setItem('fixture-fgs-type','dataSync')");
  await b.reload();
  await until('document.body.innerText.includes("6 小时") && document.body.innerText.includes("打开并继续记录")');
  const recorderScope = await b.run("sessionStorage.getItem('android-running')");
  await b.run('androidTimeout()');
  assert.equal(await b.run("sessionStorage.getItem('android-running')"), null);
  await b.run('androidForeground()');
  await until("Number(sessionStorage.getItem('android-starts')) === 2");
  assert.equal(await b.run("sessionStorage.getItem('android-running')"), recorderScope);
  await b.run('androidTimeout()');
  await b.reload();
  await until("Number(sessionStorage.getItem('android-starts')) === 3");
  assert.equal(await b.run("sessionStorage.getItem('android-running')"), recorderScope);
  await until('[...document.querySelectorAll("button")].some(el => el.textContent === "停止后台记录")');
  await b.run('[...document.querySelectorAll("button")].find(el => el.textContent === "停止后台记录").click()');
  await route('/records'); await b.reload();
  await until('document.body.innerText.includes("开启后台记录")');
  assert.equal(await b.run("sessionStorage.getItem('android-running')"), null);
  await route('/records-source');
  await until('document.body.innerText.includes("可能加快手机耗电")');
  await b.run(`sessionStorage.setItem('android-paused-' + ${JSON.stringify(recorderScope)}, 'task-removed'); sessionStorage.setItem('android-sessions-' + ${JSON.stringify(recorderScope)}, JSON.stringify([{reason:'task-removed',stoppedAt:Date.now()}]))`);
  await b.reload();
  await until('document.body.innerText.includes("记录中")');
  await b.run(`sessionStorage.removeItem('android-running'); sessionStorage.setItem('android-sessions-' + ${JSON.stringify(recorderScope)}, JSON.stringify([{processExitReason:10}]))`);
  await b.reload();
  await until('document.body.innerText.includes("可手动继续记录")');
  assert.equal(await b.run("sessionStorage.getItem('android-running')"), null);
  await b.run('[...document.querySelectorAll("button")].find(el => el.textContent === "继续记录").click()');
  await until('document.body.innerText.includes("记录中")');
  await selectSource('App 后台记录 + HA 同步');
  await until('location.hash === "#/ha" && !!sessionStorage.getItem("android-running")');
  await selectSource('HA 同步');
  await until('!sessionStorage.getItem("android-running")');
  await selectSource('App 后台记录');
  await until('!!sessionStorage.getItem("android-running")');
  await selectSource('关闭记录');
  await until('!sessionStorage.getItem("android-running")');
  await selectSource('App 后台记录');
  await route('/records');
  await until('!!document.querySelector(".period-summary")'); assert.equal(await b.run('!!document.querySelector(".manual-trip")'),false);
  await route('/charging'); await until('!!document.querySelector(".charging-status")');
  assert.equal(await b.run('!!document.querySelector(".manual-trip")'),false);
  await route('/records?tab=charges'); await until('!!document.querySelector(".period-summary")');
  assert.equal(await b.run('!!document.querySelector(".manual-trip")'),false);
  // Reopen an Android store written by the version that persisted a gap after 90 s.
  await b.run(`(async () => {
    const { saveDataset } = await import('/src/data/localDatabase.ts');
    sessionStorage.removeItem('android-report');
    const at = Date.now() - 29 * 60000;
    const samples = [[0,0],[20,0],[420,4],[460,5],[720,8],[760,9],[1260,14],[1280,14],[1300,14]];
    const frames = samples.flatMap(([s, km], i) => {
      const row = { at: at + s * 1000, changed: ['motion', 'odometer'],
        data: { motion: i === samples.length - 1 ? 'parked' : 'driving', odometer: 5000 + km } };
      return [1,3,5].includes(i) ? [row, { at: row.at + 1, changed: [], data: {} }] : [row];
    });
    frames.push({...frames.at(-1),at:frames.at(-1).at + 60000});
    await saveDataset('cloud-frames:' + sessionStorage.getItem('trip-fixture-account') + ':review-c10', frames);
  })()`);
  await route('/records?tab=trips'); await b.reload();
  await revealFixtureRecord();
  await until('[...document.querySelectorAll(".record-summary-top .record-reading")].slice(0,2).map(x=>x.textContent).join("/") === "14.0 km/1 段"');
  assert.equal(await b.run('document.querySelectorAll(".trip-row").length'), 1);
  await b.click('.trip-row');
  await until('document.querySelector(".trip-info")?.innerText.includes("14.0")');
  const detailHash = await b.run('location.hash');
  await selectSource('关闭记录');
  await until('!sessionStorage.getItem("android-running")');
  await route('/records'); await b.reload();
  await revealFixtureRecord();
  await until('[...document.querySelectorAll(".record-summary-top .record-reading")].slice(0,2).map(x=>x.textContent).join("/") === "14.0 km/1 段"');
  assert.equal(await b.run('!!document.querySelector(".recording,.manual-trip")'), false);
  assert.equal(await b.run('!!document.querySelector(".record-range-toggle")'), true);
  await b.click('.trip-row'); await until('document.querySelector(".trip-info")?.innerText.includes("14.0")');
  assert.equal(await b.run('location.hash'), detailHash);
  assert.deepEqual(b.errors,[]);
  console.log('通过：一级标签页无返回、内容区与 iOS 左缘跟手和取消、车模设置页普通区域返回、直接打开降级、弹层阻止返回，以及行程和充电回归');
} finally { await b.close(); }
