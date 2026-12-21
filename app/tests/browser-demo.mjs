import { browser,wait } from './cdp.mjs';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import { join } from 'node:path';
const url=process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b=await browser('about:blank');
const states=[];
const find=(text,selector='button,a')=>`Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e=>e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(text)})`;
const click=async(text,selector)=>{await b.run(`(() => {const e=${find(text,selector)}; if (!e) throw Error('missing '+${JSON.stringify(text)});e.click()})()`);await wait(160);};
async function waitForCommandClose() {
 const open = () => b.run('!!document.querySelector("dialog[open] .cmd-sheet, dialog[open] .confirm-sheet")');
 for (let attempt = 0; attempt < 80 && await open(); attempt++) await wait(100);
 assert.equal(await open(), false, '控车确认窗口应自动关闭');
}
async function commandStatus(label) {
 const expression = `window.seenCommandStatus.some(step => step.includes(${JSON.stringify(label)}))`;
 const deadline = Date.now() + 6000;
 while (Date.now() < deadline) {
  if (await b.run(expression)) return;
  await wait(70);
 }
 assert.fail('缺少控车状态 '+label);
}
const page=async(path)=>{await b.run('location.hash='+JSON.stringify(path)); await wait(180); await measure(path);};
const slide=async(selector, maxHeight)=>{
 const box=await b.run(`(() => {const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.left+24,y:r.top+r.height/2,height:r.height};})()`);
 if(maxHeight) assert.ok(box.height<=maxHeight, '记录切换控件高度 '+box.height);
 await b.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x,y:box.y}]});
 await b.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:box.x+(selector.includes('主导航')?70:80),y:box.y}]});
 await b.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
 await wait(240);
};
const measure=async(path)=>{
 const m=await b.run(`({width:document.querySelector('.view')?.clientWidth,scroll:document.querySelector('.view')?.scrollWidth,title:document.querySelector('.appbar .title')?.textContent, hash:location.hash})`);
 assert.ok(m.width>=300&&m.scroll<=m.width+1,JSON.stringify({path,m})); states.push([path,m.title??'']);
};
const cardSurfaces = selector => b.run(`Array.from(document.querySelectorAll(${JSON.stringify(selector)}), card => {
  const style = getComputedStyle(card);
  return [style.backgroundColor, style.borderRadius, style.borderWidth, style.boxShadow];
})`);
const surfaceRoutes = {
  '/control': '.sec', '/charging': '.charging-status', '/location': '.location-card',
  '/energy': '.energy-card .card', '/trips/demo-trip-0': '.record-face', '/charges/demo-charge-0': '.record-face',
};
async function sameSurfaces(expected, selector) {
 const surfaces = await cardSurfaces(selector);
 assert.ok(surfaces.length > 0, selector);
 for (const surface of surfaces) {
   assert.deepEqual(surface, expected, selector);
   assert.equal(surface[2], '0px', selector + ' 应无外框');
   assert.doesNotMatch(surface[3], / 0px 0px 0px [1-9]/, selector + ' 不应用扩散阴影模拟描边');
   assert.match(surface[3], / 0px 7px 18px -3px/, selector + ' 应使用原型的微悬浮阴影');
 }
}
try{
 await b.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'local_storage,indexeddb' });
 await b.navigate(url);
 await b.send('Page.bringToFront');
 for (let attempt=0; attempt<80 && !(await b.run('document.body.innerText.includes("欢迎使用 LeapMore")')); attempt++) await wait(100);
 assert.match(await b.run('document.body.innerText'),/欢迎使用 LeapMore/);
 await click('我知道了');
 await click('使用演示账号');
 await click('进入车辆');
 assert.match(await b.run('document.body.innerText'),/我的 C10/);
 assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('.tabbar .tab'), button =>
   [button.textContent, button.getAttribute('aria-label'), !!button.querySelector('svg'), button.offsetHeight >= 44])`),
 ['车辆', '记录', '统计', '我的'].map(label => [label, label, true, true]));
 assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('.home-entries.card > .entry'), entry => entry.textContent)`),
 ['充电', '胎压', '控制']);
 assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('.home-entries > .entry'), entry => {
   const i = getComputedStyle(entry, '::before');
   return [entry.offsetHeight >= 44, i.content !== 'none' && i.width === '1px' && parseFloat(i.height) < entry.offsetHeight];
 })`), Array(3).fill([true,false]));
 const shot=async(name)=>{if (!process.env.LEAPMORE_SCREENSHOT_DIR) return; const s=await b.send('Page.captureScreenshot',{format:'png',fromSurface:true});await writeFile(join(process.env.LEAPMORE_SCREENSHOT_DIR,'leapmore-'+name+'.png'), Buffer.from(s.data,'base64'));};
 await shot('home-320');
 assert.ok((await cardSurfaces('.home-cards > .grid2 > .card')).every(surface => surface[1] === '23px' && surface[2] === '0px' && / 0px 7px 18px -3px/.test(surface[3])));
 assert.doesNotMatch(await b.run("document.querySelector('.temp-main').textContent + document.querySelector('.temp-target').textContent"), /\.0℃/);
 await page('/records-source');
 assert.doesNotMatch(await b.run('document.querySelector(".records-source").innerText'), /充电费用/);
 const [lightSurface] = await cardSurfaces('.sec');
 await b.click('.source-opt:first-of-type');
 for(const path of ['/home','/control','/climate','/charging','/location','/appearance','/energy','/records','/trips/demo-trip-0','/charges/demo-charge-0','/records-source','/background-guide','/ha','/ha-mapping','/mine','/mine/appearance','/vehicle-manage','/operation-pin','/amap','/vehicle-access','/states','/widgets','/driving-lock','/subaccount']) {
   await page(path);
   if (surfaceRoutes[path]) await sameSurfaces(lightSurface, surfaceRoutes[path]);
 }
 await page('/mine/appearance'); await click('深色'); await page('/home');
 const mapButtons = await b.run(`Array.from(document.querySelectorAll('.home .map-card .map-pill'), button => {
   const { backgroundColor, color } = getComputedStyle(button.firstElementChild);
   return [button.ariaLabel, button.textContent.trim(), backgroundColor, color];
 })`);
 assert.deepEqual(mapButtons.map(button => button.slice(0, 2)), [['驻车照片','照片'],['鸣笛寻车','寻车']]);
 assert.deepEqual(mapButtons[0].slice(2), mapButtons[1].slice(2));
 assert.notEqual(mapButtons[0][2], 'rgba(0, 0, 0, 0)');
 await page('/records-source');
 const [darkSurface] = await cardSurfaces('.sec');
 for (const [path, selector] of Object.entries(surfaceRoutes)) { await page(path); await sameSurfaces(darkSurface, selector); }
 await page('/mine/appearance'); await click('浅色');
 await page('/location');
 const mapRatio = await b.run('(() => {const box = document.querySelector(".location-map").getBoundingClientRect(); return box.width / box.height})()');
 assert.ok(Math.abs(mapRatio - 1.58) < .01, '车辆位置地图随屏幕等比缩放');
 assert.equal(await b.run('document.querySelector(".appbar .title").textContent'),'车辆位置');
 const navigationWidths = await b.run('Array.from(document.querySelectorAll(".loc-actions .btn"), el => el.getBoundingClientRect().width)');
 assert.equal(navigationWidths.length, 3);
 assert.ok(Math.max(...navigationWidths) - Math.min(...navigationWidths) < 1);
 await b.click('.location-map [aria-label="地图设置"]');
 assert.equal(await b.run('document.querySelector(".location-map .amap-style").textContent.trim()'),'底图跟随');
 for (const label of ['日间', '卫星', '深色', '跟随']) {
   await b.click('[aria-label="切换底图"]'); await wait(80);
   assert.equal(await b.run('document.querySelector(".location-map .amap-style").textContent.trim()'),'底图' + label);
 }
 const mapIsDark = () => b.run('document.querySelector(".location-map .amap-view").classList.contains("is-dark")');
 const waitMapTheme = async dark => {
   for (let attempt = 0; attempt < 30 && await mapIsDark() !== dark; attempt++) await wait(100);
   assert.equal(await mapIsDark(),dark);
 };
 await b.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'dark'}]});
 await waitMapTheme(true);
 assert.equal(await b.run('document.documentElement.dataset.theme'),'light');
 await b.send('Emulation.setEmulatedMedia',{features:[{name:'prefers-color-scheme',value:'light'}]});
 await waitMapTheme(false);
 await b.send('Emulation.setEmulatedMedia',{features:[]});
 await page('/records');
 assert.deepEqual(await b.run('[...document.querySelectorAll(".records-actions button,.records-actions a")].map(el=>el.ariaLabel)'),
   ['刷新记录','行程时间范围，本周','记录设置']);
 assert.ok(await b.run('document.querySelector(".appbar .record-tabs") && [...document.querySelectorAll(".records-actions .icon-action")].every(el=>!el.textContent.trim())'));
 assert.doesNotMatch(await b.run('document.body.innerText'),/记录说明/);
 const openCharging = async () => {
   await page('/charging');
   for (let i = 0; i < 50 && !await b.run('!!document.querySelector(".charging-settings .charge-schedule-edit:enabled")'); i++) await wait(100);
 };
 await openCharging();
 const scheduleSwitch = name => '.charge-options [role=switch][aria-label=启用' + name + ']';
 const scheduleState = name => b.run(`document.querySelector(${JSON.stringify(scheduleSwitch(name))})?.ariaChecked`);
 const toggleSchedule = async (name, enabled) => {
   assert.equal(await scheduleState(name), String(!enabled));
   await b.click(scheduleSwitch(name));
   assert.match(await b.run('document.querySelector("dialog[open] .confirm-sheet h2")?.textContent ?? ""'),
     new RegExp('确认' + (enabled ? '开启' : '关闭') + name));
   assert.equal(await b.run('!!document.querySelector(".schedule-sheet")'), false);
   await click('确认发送'); await waitForCommandClose();
   assert.equal(await scheduleState(name), String(enabled));
 };
 await toggleSchedule('预约充电', true);
 await b.click('[aria-label="预约充电"]');
 await b.click('.schedule-sheet [aria-label=充电时段]');
 assert.equal(await b.run('document.querySelectorAll(".time-range-wheels [role=spinbutton]").length'), 4);
 await b.click('[aria-label=结束时间] [aria-label=小时] [data-value="22"]');
 assert.ok(await b.run('!!document.querySelector(".choice-sheet .confirm-btns button:last-child:disabled")'));
 await b.click('[aria-label=结束时间] [aria-label=小时] [data-value="06"]');
 await click('确定', '.choice-sheet button');
 await b.click('[aria-label="充电重复日期"] [aria-label="周一"]');
 assert.equal(await b.run('!!document.querySelector("dialog[open] .schedule-sheet")'),true);
 assert.equal(await b.run('!!document.querySelector(".schedule-sheet [role=switch]")'), false);
 await click('保存预约'); assert.match(await b.run('document.querySelector("dialog[open] .confirm-sheet").innerText'),/22:00–06:00/);
 await click('确认发送'); await waitForCommandClose();
 await page('/home'); assert.ok(await b.run('!!document.querySelector(".entry[data-scheduled]")'));
 await openCharging(); await b.click('[aria-label="预约充电"]');
 assert.equal(await b.run('document.querySelector(\'[aria-label="充电重复日期"] [aria-label="周一"]\').getAttribute("aria-pressed")'),'false');
 await b.click('.schedule-sheet [aria-label=关闭]');
 await toggleSchedule('预约充电', false);
 assert.equal(await scheduleState('电池预热预约'), 'false');
 await b.click(scheduleSwitch('电池预热预约')); await wait(120);
 assert.equal(await b.run('!!document.querySelector(".schedule-sheet [role=switch]")'), false);
 assert.match(await b.run('document.querySelector(".schedule-readonly").innerText'),/结束时间[\s\S]*车辆自动结束/);
 await b.click('[aria-label="周一"]'); await b.click('[aria-label="周三"]');
 await click('保存并开启预热预约'); assert.match(await b.run('document.querySelector("dialog[open] .confirm-sheet").innerText'),/07:00 · 周一、周三/);
 await click('确认发送');
 await wait(2400); assert.match(await b.run('document.querySelector(".cmd-status")?.textContent ?? ""'),/云端预热预约已更新/);
 await wait(900);
 await page('/home'); assert.ok(await b.run('!!document.querySelector(".entry[data-scheduled]")'));
 await openCharging(); await b.click('[aria-label="电池预热预约"]');
 assert.equal(await scheduleState('电池预热预约'), 'true');
 assert.deepEqual(await b.run('[...document.querySelectorAll(".preheat-week [aria-pressed=true]")].map(el=>el.getAttribute("aria-label"))'),['周一','周三']);
 await b.click('.schedule-sheet [aria-label=关闭]');
 await toggleSchedule('电池预热预约', false);
 assert.equal(await b.run('document.querySelector(\'[aria-label="电池预热预约"] small\').textContent'),'已关闭');
 await b.click(scheduleSwitch('电池预热预约'));
 assert.match(await b.run('document.querySelector("dialog[open] .confirm-sheet")?.innerText ?? ""'), /确认开启电池预热预约[\s\S]*07:00 · 周一、周三/);
 await click('取消');
 assert.equal(await scheduleState('电池预热预约'), 'false');
 await page('/home');
 assert.equal(await b.run('!!document.querySelector(".entry[data-scheduled]")'),false);
 await page('/mine');
 await b.click('[aria-label="编辑个人资料"]'); await wait(200);
 assert.equal(await b.run('location.hash'),'#/mine/profile');
 await b.run(`(async () => {
   const input = document.querySelector('[aria-label="昵称"]');
   Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'测试昵称');
   input.dispatchEvent(new Event('input',{bubbles:true}));
   const canvas = document.createElement('canvas'); canvas.width=canvas.height=16;
   const data = new DataTransfer();
   data.items.add(new File([await new Promise(resolve=>canvas.toBlob(resolve))],'avatar.png',{type:'image/png'}));
   const photo = document.querySelector('.settings-detail input[type=file]'); photo.files=data.files;
   photo.dispatchEvent(new Event('change',{bubbles:true}));
 })()`); await wait(200);
 await click('保存资料'); await page('/home'); await page('/mine');
 assert.equal(await b.run('document.querySelector(".profile-name b").textContent'),'测试昵称');
 assert.ok(await b.run('document.querySelector(".profile .avatar img")?.src.startsWith("data:image/jpeg")'));
 await page('/home');
 await b.click('[aria-label="空调预设"]');
 await wait(220);
 assert.ok(Math.abs(await b.run(`(() => {
   const bubble = document.querySelector('.preset-bubble'), opener = document.querySelector('[aria-label="空调预设"]');
   const rect = opener.getBoundingClientRect();
   return bubble.getBoundingClientRect().left + parseFloat(bubble.style.transformOrigin) - (rect.left + rect.width / 2);
 })()`)) < 2);
 await b.click('dialog.anchored-dialog'); await wait(110);
 await b.click('[aria-label="座椅与加热"]');
 assert.equal(await b.run('!!document.querySelector(".preset-bubble")'),false);
 assert.ok(await b.run(`(() => {
   const map = document.querySelector('dialog[open] .cabin-map');
   if (!map || !map.querySelector('[aria-label="主驾座椅加热"]')) return false;
   const box = map.getBoundingClientRect(), targets = [...map.querySelectorAll('button')].map(b => b.getBoundingClientRect());
   return targets.every((r, i) => r.width >= 44 && r.height >= 44 && r.left >= box.left && r.right <= box.right &&
     targets.slice(i + 1).every(t => r.right <= t.left || r.left >= t.right || r.bottom <= t.top || r.top >= t.bottom));
 })()`));
 await b.click('dialog[open] [aria-label="关闭"]');
 await page('/widgets'); assert.ok(await b.run(`${find('寻车')}.getAttribute('aria-label') === '鸣笛寻车'`));
 assert.equal(await b.run("document.querySelectorAll('.widget-medium .widget-stat, .widget-medium .widget-energy').length"), 2);
 const widgetRangeCaption = () => b.run(`(() => {
   const label = document.querySelector('.widget-range .widget-stat > span');
   return [label.textContent, getComputedStyle(label).fontSize];
 })()`);
 const [rangeCaption, rangeFontSize] = await widgetRangeCaption();
 assert.equal(rangeCaption, '剩余续航');
 assert.ok(await b.run("!!document.querySelector('.widget-telemetry .widget-charge-state')"));
 await b.click('.widget-picker button:first-child'); assert.equal(await b.run(`!!${find('寻车')}`),false);
 await b.click('.widget-picker button:last-child'); assert.equal(await b.run(`!!${find('寻车')}`),true); await shot('widget-320');

 async function openDemoSettings() {
   await page('/mine');
   if (!await b.run('!!document.querySelector(".demo-settings-sheet")')) await click('演示情景');
 }
 async function revealLatestRecord() {
   // The latest demo record may start on Sunday just after the week changes.
   if (await b.run('!!document.querySelector(".record-period-empty")')) {
     await b.click('.record-range-toggle'); await click('全部', '.range-menu button');
   }
   if (await b.run('!!document.querySelector(".record-month")')) {
     if (!await b.run('!!document.querySelector(".record-day")')) await b.click('.record-month > button');
     if (!await b.run('document.querySelector(".record-day").open')) await b.click('.record-day summary');
   }
 }
 const grantSelectors=['.debug-grants label:nth-of-type(2) input','.debug-grants label:nth-of-type(3) input','.debug-grants label:nth-of-type(4) input'];
 for(let mask=0;mask<8;mask++) {
  await openDemoSettings();
  for(let i=0;i<3;i++) {
   const s=grantSelectors[i], wanted=!!(mask & (1<<i));
   const checked=await b.run('document.querySelector('+JSON.stringify(s)+').checked');
   if(checked!==wanted) await b.click(s);
  }
  await page('/home');
  assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=解锁车门]").disabled'),false);
  assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=车窗]").disabled'),!(mask&1));
  assert.equal(await b.run('document.body.innerText.includes("车辆定位未授权")'),!(mask&2));
  if (mask === 0) {
   // The compact home now fits at 320 x 700. Use a shorter viewport to exercise real scrolling.
   const screen = await b.run('({ width: innerWidth, height: innerHeight, deviceScaleFactor: devicePixelRatio, mobile: true })');
   await b.send('Emulation.setDeviceMetricsOverride', { ...screen, height: 568 });
   await wait(160);
   const top = await b.run('const homeScroll = document.querySelector(".app-view"); homeScroll.scrollTop = 190; homeScroll.scrollTop');
   assert.ok(top > 0);
   await b.click('.home .grant-card a[href$="/vehicle-access"]'); await wait(180);
   assert.equal(await b.run('location.hash'), '#/vehicle-access');
   await b.click('.appbar [data-page-back]'); await wait(180);
   assert.equal(await b.run('location.hash'), '#/home');
   assert.equal(await b.run('document.querySelector(".app-view").scrollTop'), top);
   await b.send('Emulation.setDeviceMetricsOverride', screen);
   await wait(160);
  }
  await page('/energy');
  assert.equal(await b.run('document.body.innerText.includes("里程能耗未授权")'),!(mask&4));
  if (mask === 0) {
   await page('/energy?section=cost');
   await b.click('.energy-screen:not([hidden]) .grant-card a'); await wait(180);
   assert.equal(await b.run('location.hash'), '#/vehicle-access');
   await b.click('.appbar [data-page-back]'); await wait(180);
   assert.equal(await b.run('location.hash'), '#/energy?section=cost');
   await page('/vehicle-access');
   await b.click('.appbar [data-page-back]'); await wait(180);
   assert.equal(await b.run('location.hash'), '#/mine');
  }
  if (mask === 4 || mask === 6) {
    for (const path of ['/records?tab=charges', '/charges/demo-charge-0']) {
      await page(path);
      if (path.startsWith('/charges/')) {
        assert.equal(await b.run('!!document.querySelector(".charge-place")'), !!(mask & 2));
        assert.equal(await b.run('!!document.querySelector(".amap-record")'), !!(mask & 2));
      } else {
        await b.click('[aria-label=卡片]');
        await revealLatestRecord();
        assert.ok(await b.run('document.querySelector(".trip-card")?.checkVisibility()'));
        assert.equal(await b.run('document.body.innerText.includes("交流充电区") || document.body.innerText.includes("公共快充站")'), !!(mask & 2));
      }
    }
  }
 }
 await openDemoSettings(); await b.run("Array.from(document.querySelectorAll('.debug-grants input:not(:disabled)')).forEach(x=>x.click())"); await page('/home');
 assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=解锁车门]").disabled'),false);
 assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=车窗]").disabled'),true);
 assert.match(await b.run('document.body.innerText'),/车辆定位未授权/);
 await b.run(`(() => {
   window.seenCommandStatus = [];
   const observer = new MutationObserver(() => {
     const label = document.querySelector('.cmd-status')?.textContent;
     if (label && window.seenCommandStatus.at(-1) !== label) window.seenCommandStatus.push(label);
   });
   observer.observe(document.getElementById('root'), { childList: true, characterData: true, subtree: true });
 })()`);
 const lockAppearance = () => b.run(`(() => {
   const button = document.querySelector('.hero-actions .circ'), label = button.nextElementSibling;
   const style = getComputedStyle(button), dot = getComputedStyle(label, '::after');
   return [style.color, style.backgroundColor, dot.content !== 'none'];
 })()`);
 const closedLock = await lockAppearance();
 assert.equal(closedLock[2],false);
 await b.click('.hero-actions [aria-label=解锁车门]'); await click('确认发送');
 await commandStatus('已受理');
 await commandStatus('车端已确认');
 await wait(1000); assert.equal(await b.run('!!document.querySelector("dialog[open]")'),false);
 assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=上锁车门]").disabled'),false);
 const openedLock = await lockAppearance();
 assert.equal(openedLock[2], true);
 assert.notEqual(openedLock[0],closedLock[0]);
 assert.equal(openedLock[1], await b.run('getComputedStyle(document.querySelector(".hero-actions .act[data-open] .act-label")).color'));
 await page('/energy'); assert.match(await b.run('document.body.innerText'),/里程能耗未授权/);
 await openDemoSettings();
 await b.click('[aria-label="能源类型"]'); await b.click('dialog[open] [data-value=reev]');
 await b.click('[aria-label=模拟行驶]'); await page('/home'); assert.match(await b.run('document.body.innerText'),/停车挂 P/);
 await page('/widgets');
 assert.deepEqual(await widgetRangeCaption(), ['CLTC', rangeFontSize]);
 assert.deepEqual(await b.run('[...document.querySelectorAll(".widget-actions button")].map(button => button.disabled)'), [false, true, true, true]);
 await b.click('.widget-actions [aria-label=上锁车门]'); await click('确认发送');
 await waitForCommandClose();
 await page('/home');
 assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=解锁车门]").disabled'), false);
 await b.click('.hero-actions [aria-label=解锁车门]'); await click('确认发送');
 await waitForCommandClose();
 assert.equal(await b.run('document.querySelector(".hero-actions [aria-label=上锁车门]").disabled'), false);
 await openDemoSettings(); await b.click('[aria-label=模拟行驶]');
 await b.click('[aria-label="能源类型"]'); await b.click('dialog[open] [data-value=bev]');
 await b.click('[aria-label=数据状态]'); await b.click('dialog[open] [data-value=pending]');
 await page('/home');await b.click('.hero-actions [aria-label=上锁车门]');await click('确认发送');
 await commandStatus('车辆未确认');await click('关闭');
 await openDemoSettings();
 await b.click('[aria-label=数据状态]'); await b.click('dialog[open] [data-value=normal]');
 await openDemoSettings(); await b.run("Array.from(document.querySelectorAll('.debug-grants input:not(:disabled)')).forEach(x=>x.click())");
 await page('/energy'); let rect=await b.run('(()=>{const r=document.querySelector(".energy-plot").getBoundingClientRect();return {x:r.left+30,y:r.top+50,width:r.width}})()');
 await b.send('Input.dispatchMouseEvent',{type:'mousePressed',x:rect.x,y:rect.y,button:'left',buttons:1,clickCount:1});
 await b.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:rect.x+rect.width/2,y:rect.y,button:'left',buttons:1});
 await b.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:rect.x+rect.width/2,y:rect.y,button:'left',clickCount:1});
 assert.equal(await b.run('document.querySelector(".energy-plot").classList.contains("show-guide")'),true);
 const reading=await b.run('document.querySelector("#energy-day-reading").textContent');
 const outside=await b.run('(()=>{const r=document.querySelector(".trend-card h3").getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2};})()');
 await b.send('Input.dispatchMouseEvent',{type:'mousePressed',...outside,button:'left',buttons:1,clickCount:1});
 await b.send('Input.dispatchMouseEvent',{type:'mouseReleased',...outside,button:'left',clickCount:1});
 assert.equal(await b.run('document.querySelector(".energy-plot").classList.contains("show-guide")'),false);
 assert.equal(await b.run('document.querySelector("#energy-day-reading").textContent'),reading);
 await click('上月'); await click('耗电'); await b.click('[aria-label="切换为折线图"]');
 assert.match(await b.run('document.querySelector("#energy-day-reading").textContent'),/kWh/); await shot('energy-320');
 await page('/home');
 const navCenters = await b.run(`Array.from(document.querySelectorAll('.tabbar button'), el => {
   const r = el.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.top + r.height / 2};
 })`);
 const navTouch = (type, point) => b.send('Input.dispatchTouchEvent', {type, touchPoints: point ? [point] : []});
 await navTouch('touchStart', navCenters[0]); await navTouch('touchMove', navCenters[2]);
 await b.run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
 assert.equal(await b.run("document.querySelector('.tabbar [data-highlighted=true]').ariaLabel"), '统计');
 assert.equal(await b.run("document.querySelector('.tabbar [aria-current=page]').ariaLabel"), '车辆');
 await navTouch('touchCancel'); await wait(240);
 assert.equal(await b.run("document.querySelector('.tabbar [data-highlighted=true]').ariaLabel"), '车辆');
 await navTouch('touchStart', navCenters[0]); await navTouch('touchMove', navCenters[3]); await navTouch('touchEnd'); await wait(240);
 assert.match(await b.run('location.hash'), /^#\/mine/);
 assert.deepEqual(await b.run(`[...document.querySelectorAll('.tabbar .tab svg')].map(s=>getComputedStyle(s).filter)`),
   ['none', 'none', 'none', 'none']);
 await page('/home');
 await slide('[aria-label="主导航"]');
 assert.match(await b.run('location.hash'), /^#\/records/);
 await slide('[aria-label="记录类型"]', 44);
 assert.match(await b.run('location.hash'), /tab=charges/);
 assert.ok(await b.run(`(() => {
   const summary = document.querySelector('.period-summary'), record = summary.nextElementSibling.querySelector('h2');
   return record.getBoundingClientRect().top - summary.getBoundingClientRect().bottom >= 10;
 })()`));
 await page('/records-source');
 await b.run("[...document.querySelectorAll('button.row')].find(e=>e.innerText.startsWith('电价设置')).click()");
 for (let i=0; i<30 && !await b.run("!!document.querySelector('dialog[open] .tariff-sheet')"); i++) await wait(80);
 assert.match(await b.run('document.querySelector(".tariff-sheet").innerText'),/直流快充/);
 const tariffInputFontSizes = await b.run(`Array.from(document.querySelectorAll('.tariff-sheet input[type=number]'),
   input => parseFloat(getComputedStyle(input).fontSize))`);
 assert.ok(tariffInputFontSizes.length > 0 && tariffInputFontSizes.every(size => size >= 16),
   'Tariff number inputs meet the iOS focus zoom threshold: ' + tariffInputFontSizes.join(', '));
 assert.ok(await b.run(`(() => {
   const sheet = document.querySelector('.tariff-sheet'), edge = sheet.getBoundingClientRect().right;
   return Array.from(sheet.querySelectorAll('input')).every(input => input.getBoundingClientRect().right <= edge - 10);
 })()`));
 await click('分时电价');
 await b.click('[aria-label=添加交流时段]');
 assert.equal(await b.run('document.querySelectorAll(".period-row").length'), 3);
 assert.ok(await b.run('Array.from(document.querySelectorAll(".period-row .choice-trigger")).every(e=>e.scrollWidth<=e.clientWidth)'));
 const price = () => b.run('Number(document.querySelector(".period-row input").value)');
 const initial = await price();
 await b.click('.period-row [aria-label^=提高]');
 assert.ok(Math.abs(await price() - initial - .01) < 1e-6);
 await b.click('.period-row .time-range-trigger');
 await b.click('[aria-label=结束时间] [aria-label=分钟] [data-value="01"]');
 await click('确定', '.choice-sheet button');
 await click('保存电价');
 assert.match(await b.run('document.querySelector(".tariff-sheet [role=alert]").textContent'), /覆盖全天/);
 await b.click('.period-row .time-range-trigger');
 await b.click('[aria-label=结束时间] [aria-label=分钟] [data-value="00"]');
 await click('确定', '.choice-sheet button');
 await click('直流快充');
 assert.equal(await b.run('document.querySelectorAll(".period-row").length'), 3);
 await click('保存电价');
 await page('/records-source');
 await click('电价设置', '.records-source button.row');
 assert.equal(await b.run('document.querySelectorAll(".period-row").length'), 3);
 assert.ok(Math.abs(await price() - initial - .01) < 1e-6);
 await click('取消'); await page('/records-source');
 await b.run("[...document.querySelectorAll('button.row')].find(e=>e.innerText.startsWith('清理本地记录')).click()");
 assert.ok(!(await b.run('document.body.innerText')).includes('建议每辆车选择一个记录来源'));
 assert.equal(await b.run(`${find('清除记录')}.disabled`),true);
 await openDemoSettings();
 await b.click('[aria-label="模拟行驶"][aria-checked="false"]');
 await page('/records');
 await click('结束本段');
 assert.equal(await b.run('!!document.querySelector(".trip-end-action")'), false);
 await revealLatestRecord();
 assert.ok(await b.run('document.body.innerText.includes("12.4 km")'), '结束本段应保留已生成的演示行程');
 await page('/home');
 assert.equal(await b.run('document.querySelector(".hero-state").textContent.trim()'), '行驶中');
 await openDemoSettings();
 await b.click('[aria-label="模拟行驶"][aria-checked="true"]');
 await b.click('[aria-label="模拟行驶"][aria-checked="false"]');
 await page('/records');
 assert.ok(await b.run('!!document.querySelector(".trip-end-action")'), '再次模拟行驶应显示新一段的结束入口');
 assert.equal(b.errors.length,0,JSON.stringify(b.errors));
 console.log(JSON.stringify({states, command:'accepted/confirmed/dismiss',grants:'all 8 combinations',chart:'horizontal/outside retains reading',swipe:'bottom navigation and record tabs',widgets:'2×2/4×2/4×4',errors:b.errors}));
} catch(error){console.error(error.stack); console.error(await b.run('document.body.innerText.slice(0,1400)')); console.error(b.errors); process.exitCode=1;}
finally{await b.close();}
