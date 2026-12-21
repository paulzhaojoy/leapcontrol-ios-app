import { browser,wait } from './cdp.mjs';
import assert from 'node:assert/strict';
const app=process.env.LEAPMORE_HA_TEST_APP ?? 'http://127.0.0.1:5176/', ha=process.env.LEAPMORE_HA_TEST_ORIGIN ?? 'http://127.0.0.1:8139';
const b=await browser('about:blank');
const mode=name=>fetch(ha+'/fixture-mode?mode='+name,{method:'POST'});
const stats=()=>fetch(ha+'/fixture-stats').then(r=>r.json());
const find=(s)=>`Array.from(document.querySelectorAll('button,a')).find(e=>e.textContent.trim()===${JSON.stringify(s)})`;
async function click(s){await b.run(`(() => { const e=${find(s)}; if(!e) throw new Error('missing '+${JSON.stringify(s)}); e.click(); })()`);await wait(125);}
async function fill(sel,value,select=false){
 if(select){await b.click(sel); await b.click('dialog[open] [data-value="'+value+'"]'); return;}
 await b.run(`(() => {const e=document.querySelector(${JSON.stringify(sel)}); if(!e)throw new Error(${JSON.stringify(sel)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)}); e.dispatchEvent(new Event('input',{bubbles:true}));})()`);
 await wait(45);
}
async function text(pattern,timeout=6500){const end=Date.now()+timeout;let body=''; while(Date.now()<end){body=await b.run('document.body.innerText'); if(pattern.test(body)) return body; await wait(130);} throw new Error('expected '+pattern+' on '+body.slice(0,900));}
async function route(path){await b.run('location.hash='+JSON.stringify(path));await wait(220);}
async function choosePeriod(label) {
  await b.click('.record-range-toggle');
  await b.run(`[...document.querySelectorAll('.range-menu button')].find(button => button.textContent === ${JSON.stringify(label)}).click()`);
  await wait(125);
}
async function checkLatestDay() {
  await text(/\d+\.\d (km|kWh)/);
  assert.equal(await b.run('document.querySelector(".record-day")?.open'),true);
  assert.equal(await b.run('document.querySelectorAll(".record-day[open]").length'),1);
}
async function dragPlot(selector, from, to) {
  const rect = await b.run(`(() => {
    const timeline = document.querySelector(${JSON.stringify(selector)});
    timeline.scrollIntoView({block:'center'});
    const {left,top,width,height} = timeline.getBoundingClientRect();
    return {left,top,width,height};
  })()`);
  const send = (type, fraction) => b.send('Input.dispatchTouchEvent', {type, touchPoints: fraction == null ? [] :
    [{x:rect.left + rect.width * fraction, y:rect.top + rect.height * .45}]});
  const readings = [];
  await send('touchStart', from);
  for (const step of [.25,.5,.75,1]) {
    await send('touchMove', from + (to - from) * step);
    await wait(30);
    readings.push(await b.run(`document.querySelector(${JSON.stringify(selector)})?.parentElement.querySelector('[role=status], .sample-readout')?.textContent`));
  }
  await send('touchEnd');
  return readings;
}
const dragTimeline = (from,to) => dragPlot('.sample-timeline',from,to);
async function checkReadout(expected) {
  const actual = await b.run(`Object.fromEntries(document.querySelector('.sample-timeline').getAttribute('aria-valuetext')
    .split('，').map(pair => [pair.slice(0, pair.indexOf(' ')), pair.slice(pair.indexOf(' ') + 1)]))`);
  for (const [key, value] of Object.entries(expected)) assert.equal(actual[key], value, key);
}
async function tap(point) {
  await b.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
  await b.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
}
try{
 await b.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
 await b.navigate(app+'#/ha');
 await text(/登录 Home Assistant/); await mode('state'); await fill('[aria-label="HA 地址"]',ha); await click('登录 Home Assistant');
 await text(/授权回调无法校验/);
 await mode('normal'); await fill('[aria-label="HA 地址"]',ha); await click('登录 Home Assistant');
 await text(/已读取 1 条行程 · 1 条充电记录/);
 assert.doesNotMatch(await b.run('document.body.innerText'),/管理实体映射|保存映射/);
 await b.click('details summary'); await text(/不可用/);
 assert.equal(await b.run('document.querySelectorAll("select").length'),0);
 await b.reload(); await text(/已连接/);
 await text(/已读取 1 条行程 · 1 条充电记录/);
 await b.run(`(() => {
   const buttons = [...document.querySelectorAll('[aria-label="同步范围"] button')];
   if (buttons.length !== 3 || buttons.some(button => getComputedStyle(button).whiteSpace !== 'nowrap' || button.scrollWidth > button.clientWidth)) {
     throw new Error('同步范围选项在 320px 时折行或溢出');
   }
 })()`);
 await click('断开连接');
 await text(/确认断开/);
 await click('取消');
 await text(/立即同步/);
 await click('重新登录 HA');
 await text(/重新登录 Home Assistant/);
 await click('返回同步设置');
 await text(/立即同步/);
 await route('/home'); const home=await text(/登录零跑查看实时车况/); assert.doesNotMatch(home,/64%|288 km/); assert.match(home,/—/);
 await route('/records');
 await text(/本周行驶/);
 assert.equal(await b.run('document.querySelector(".record-range-toggle").ariaLabel'), '行程时间范围，本周');
 // The HA trip starts 55 minutes before the fixture clock and can fall outside the current week.
 await choosePeriod('本月');
 await checkLatestDay(); const trips=await text(/10.0 km/); assert.match(trips,/HA/); assert.doesNotMatch(trips,/1\.0 km/);
 assert.ok(await b.run(`(() => {
   const tabs = document.querySelector('.record-tabs'), group = tabs.getBoundingClientRect(), parent = tabs.parentElement.getBoundingClientRect();
   const actions = document.querySelector('.records-actions');
   const [active, inactive] = [...tabs.querySelectorAll('button')].map(button => getComputedStyle(button));
   return Math.abs(group.left - parent.left) < 2 && group.right < actions.getBoundingClientRect().left &&
     actions.contains(document.querySelector('.record-range-toggle')) && active.fontSize === getComputedStyle(tabs.parentElement).fontSize &&
     parseFloat(active.fontSize) > parseFloat(inactive.fontSize) && active.color !== inactive.color;
 })()`));
 const before=await b.run('document.querySelectorAll(".trip-row").length'); assert.equal(before,1);
 await b.click('.record-summary-top');
 assert.match(await b.run('document.querySelector("[aria-label=本月行程统计]").innerText'), /累计用时[\s\S]*行程耗电[\s\S]*平均单段/);
 const view = kind => b.run('document.querySelector("[aria-label=' + kind + '显示] button[aria-pressed=true]").ariaLabel');
 assert.equal(await view('行程'), '列表');
 await b.click('[aria-label="缩略图"]'); assert.equal(await view('行程'), '缩略图');
 await b.run("document.querySelector('.record-day summary').scrollIntoView({block:'center'})");
 for (let i = 0; i < 30 && await b.run('document.querySelectorAll(".record-day .trip-thumbnail-route").length') < 1; i++) await wait(100);
 assert.equal(await b.run('document.querySelectorAll(".record-day .trip-thumbnail-route").length'),1);
 assert.deepEqual(await b.run('[...document.querySelectorAll(".trip-day-totals span")].map(el=>el.textContent.trim())'), ['10.0 km', '11 分钟']);
 assert.equal(await b.run('[...document.querySelectorAll(".trip-thumbnail-map")].some(el=>el.textContent.includes("高德地图"))'),false);
 await b.click('[aria-label="卡片"]'); assert.equal(await view('行程'), '卡片');
 assert.equal(await b.run('document.querySelectorAll(".record-rows[data-view=cards] .trip-card").length'),1);
 assert.ok(await b.run('document.querySelector(".trip-card").offsetWidth >= 280'));
 await route('/records?tab=charges'); assert.equal(await view('充电'), '列表');
 assert.equal(await b.run('document.querySelector("[aria-label=本月行程统计]")'),null);
 await route('/records'); assert.equal(await view('行程'),'卡片');
 await b.click('[aria-label="列表"]'); assert.equal(await view('行程'), '列表');
 assert.equal(await b.run('document.querySelector("dialog[open]")'),null);
 await mode('slow-track');
 await route('/trips/ha-trip-ledger-test'); await text(/10\.0\s*km/);
 assert.deepEqual(await b.run("[...document.querySelectorAll('.trip-metrics-row:first-child dd b')].map(el => el.textContent)"), ['286', '266', '50.0']);
 const placeholder = await b.run(`(() => {
   const placeholder = document.querySelector('.trip-map-placeholder');
   const root = document.documentElement, theme = root.dataset.theme;
   const brightness = () => getComputedStyle(placeholder).backgroundColor.match(/[0-9]+/g).slice(0,3).reduce((sum, n) => sum + Number(n), 0);
   root.dataset.theme = 'light'; const light = brightness();
   root.dataset.theme = 'dark'; const dark = brightness();
   root.dataset.theme = theme;
   const bounds = el => [el.offsetTop, el.offsetWidth, el.offsetHeight];
   return {light, dark, height: placeholder.clientHeight, layout: ['.amap-view','.record-stack','.trip-legs', '.trip-leg:last-child'].map(sel => bounds(document.querySelector(sel)))};
 })()`);
 assert.equal(placeholder.height, 206);
 assert.ok(placeholder.light > placeholder.dark, JSON.stringify(placeholder));
 await text(/© 高德地图/);
 assert.equal(await b.run("document.querySelector('.amap-trip .amap-bar')"),null);
 assert.deepEqual(await b.run(`['.amap-view','.record-stack','.trip-legs','.trip-leg:last-child'].map(sel => { const el = document.querySelector(sel); return [el.offsetTop,el.offsetWidth,el.offsetHeight]; })`), placeholder.layout);
 assert.ok(await b.run(`(() => {
   const dots = [...document.querySelectorAll('.trip-legs .leg-dot')];
   const markers = [...document.querySelectorAll('.amap-route circle')];
   return dots.length === 2 && dots.every((dot,i) => getComputedStyle(dot).backgroundColor === getComputedStyle(markers[i]).fill) &&
     getComputedStyle(dots[0]).backgroundColor !== getComputedStyle(dots[1]).backgroundColor &&
     getComputedStyle(dots[0].parentElement,'::before').borderLeftStyle === 'dashed';
 })()`), '地图和地址使用一致的两种颜色');
 await mode('normal');
 assert.match(await b.run("document.querySelector('.record-detail-date').textContent"), /\d\d:\d\d – \d\d:\d\d/);
 assert.ok(await b.run('!!document.querySelector(".record-stack[data-active=data]") && !document.querySelector(".sample-card")'));
 await b.click('.record-face-switch');
 const firstSample = await b.run("document.querySelector('.sample-readout').dataset.sampleAt");
 assert.ok(Number(firstSample) > 0);
 assert.ok(await b.run('document.querySelectorAll(".amap-speed-path").length >= 2'));
 await b.run("document.querySelector('.amap-view').scrollIntoView({block:'center'})");
 const mapPoint = await b.run(`(() => {const r=document.querySelector('.amap-route circle').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
 await tap(mapPoint); await checkReadout({ 车速: '31.0 km/h', '电量':'62%', 电池温度:'-2 °C' });
 assert.equal(await b.run("!!document.querySelector('.record-face:not([hidden]) .sample-timeline')"),true);
 assert.deepEqual(await b.run("[...document.querySelectorAll('.sample-axis-primary')].map(el=>el.textContent)"),['0','40','80']);
 await dragTimeline(.10, .65); await checkReadout({ 车速: '68.0 km/h', '电量':'60%', 电池温度:'0 °C' });
 assert.equal(await b.run("document.querySelector('.amap-route-cursor').dataset.sampleAt"),
   await b.run("document.querySelector('.sample-readout').dataset.sampleAt"));
 await b.run("document.querySelector('.sample-timeline').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
 await checkReadout({ '电量':'59%', 电池温度:'暂无', 定位:'暂无定位' });
 assert.equal(await b.run("document.querySelector('.amap-route-cursor')"),null);
 await b.run("document.querySelector('.amap-view').scrollIntoView({block:'center'})");
 const blankMap = await b.run(`(() => {const r=document.querySelector('.amap-view').getBoundingClientRect();return {x:r.left+12,y:r.bottom-12};})()`);
 await tap(blankMap); await wait(120);
 assert.equal(await b.run("document.querySelector('.sample-readout').dataset.sampleAt"),firstSample);
 await b.run("document.querySelector('.amap-drag').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}))");
 await checkReadout({ 车速: '68.0 km/h', '电量':'60%' });
 await b.run("document.querySelector('.amap-drag').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");
 assert.equal(await b.run("document.querySelector('.sample-readout').dataset.sampleAt"),firstSample);
 assert.equal(await b.run('document.querySelector(".trip-coverage")'),null);
 const zoom = () => b.run('Number(document.querySelector(".amap-view").dataset.mapZoom)');
 const zoomBefore = await zoom();
 const firstPoint = await b.run(`(() => {
   const map = document.querySelector('.amap-drag');
   map.scrollIntoView({block:'center'});
   const box = map.getBoundingClientRect();
   return {x:box.left + box.width * .45, y:box.top + box.height / 2};
 })()`);
 const pinch = async (from, to) => {
   const touches = span => [-1, 1].map((sign, id) => ({id, x:firstPoint.x + sign * span, y:firstPoint.y}));
   await b.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:touches(from)});
   for (const fraction of [.33, .67, 1]) {
     await b.send('Input.dispatchTouchEvent', {type:'touchMove', touchPoints:touches(from + (to - from) * fraction)});
     await wait(25);
   }
   await b.send('Input.dispatchTouchEvent', {type:'touchEnd', touchPoints:[]});
 };
 await pinch(25, 55);
 assert.ok(await zoom() > zoomBefore + .8);
 assert.equal(await b.run('document.querySelector(".sample-readout").dataset.sampleAt'),firstSample);
 await pinch(55, 25);
 assert.ok(Math.abs(await zoom() - zoomBefore) < .1);
 await b.click('[aria-label="回到路线"]');
 assert.equal(await zoom(), zoomBefore);
 await route('/records?tab=charges'); await text(/16.2 kWh/);
 await checkLatestDay();
 await text(/本月充入/); await b.click('.record-summary-top');
 const summaryLayout = () => b.run(`[...document.querySelectorAll('.period-summary,.record-summary-top')].map(el => {
   const {x, y, width} = el.getBoundingClientRect();
   return [x, y, width];
 })`);
 const chargeLayout = await summaryLayout();
 assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('.record-summary-label'), el => el.textContent)`),
   ['本月充入','充电次数','累计用时','预估电费']);
 assert.deepEqual(await b.run(`[...document.querySelectorAll('.record-summary-metrics dt')].map(el => el.textContent)`), ['平均单次', '交流', '直流']);
 assert.match(await b.run("document.querySelector('.charge-estimate').textContent"),/预估 ¥/);
 assert.deepEqual(await b.run("[...document.querySelectorAll('[aria-label=记录类型] [role=tab]')].map(tab=>tab.textContent.trim())"), ['行程','充电']);
 assert.doesNotMatch(await b.run('document.body.innerText'),/31\.4 kWh|22\.8 kWh/);
 assert.equal(await b.run('document.querySelectorAll(".trip-row").length'),1);
 await choosePeriod('全部');
 await text(/全部充入/);
 await text(/36\.2\s*kWh[\s\S]*2 次/);
 await b.click('.record-month:last-of-type > button');
 await b.click('.record-month:last-of-type .record-day:last-of-type summary'); await wait(300);
 assert.ok(await b.run("document.querySelector('a[href*=older-dc]').checkVisibility()"));
 assert.match(await b.run("document.querySelector('.period-summary').innerText"), /36\.2\s*kWh[\s\S]*2 次/);
 await route('/charges/ha-charge-older-dc'); await text(/20\.0\s*kWh/); assert.equal(await b.run("!!document.querySelector('.sample-timeline')"), false);
 await route('/records-source');
 await b.run("[...document.querySelectorAll('.source-opt')].find(el=>el.querySelector('b').textContent==='关闭记录').click()");
 await mode('offline');
 await route('/records?tab=charges'); await b.reload();
 await text(/36\.2\s*kWh[\s\S]*2 次/);
 await route('/charges/ha-charge-older-dc'); await text(/20\.0\s*kWh/);
 await route('/trips/ha-trip-ledger-test'); await text(/10\.0\s*km/);
 assert.ok(await b.run('!!document.querySelector(".amap-route circle")'), '关闭同步后可离线读取已经查看过的轨迹');
 await mode('normal'); await route('/records-source');
 await b.run("[...document.querySelectorAll('.source-opt')].find(el=>el.querySelector('b').textContent==='HA 同步').click()");
 await route('/records?tab=charges');
 await choosePeriod('本月');
 await route('/records');
 assert.deepEqual(await summaryLayout(), chargeLayout);
 assert.deepEqual(await b.run(`[...document.querySelectorAll('.record-summary-metrics dt')].map(el => el.textContent)`), ['平均单段', '平均用时', '百公里能耗']);
 const showChargeData = async () => {
   await text(/充电数据与费用/);
   // The HA session restores the charge and its samples after the shell has mounted.
   for (let i = 0; i < 70 && !await b.run('!!document.querySelector(".record-face-switch")'); i++) await wait(90);
   if (await b.run('!!document.querySelector(".record-stack[data-active=chart]")')) await b.click('.record-face-switch');
   await text(/预估电费|实付电费/);
   assert.ok(await b.run('document.querySelector(".charge-info [aria-label=修改本次电费] svg")?.checkVisibility()'));
   if (await b.run('!!document.querySelector(".trip-metrics-handle[aria-expanded=false]")')) await b.click('.trip-metrics-handle');
   await wait(300);
 };
 await route('/charges/ha-charge-ledger-charge'); await showChargeData(); await text(/平均采样功率/);
 await text(/电池最低温\s*12\.5\s*°C/);
 await b.click('.record-face-switch');
 assert.deepEqual(await b.run("[...document.querySelectorAll('.sample-axis-primary')].map(el=>el.textContent)"),['0','4','8']);
 await b.click('.sample-switch [aria-label=电量]');
 assert.deepEqual(await b.run("[...document.querySelectorAll('.sample-axis-soc')].map(el=>el.textContent)"),['0','50','100']);
 await dragTimeline(.10, .50); await checkReadout({ 充电功率:'暂无', '电量':'55%' });
 await dragTimeline(.50, .75); await checkReadout({ 充电功率:'7.1 kW', '电量':'67%' });
 await dragTimeline(.75,.99); await checkReadout({ 电池最低温:'19 °C' });
 await showChargeData();
 const feeReading = () => b.run("document.querySelector('.charge-info > dl .tm:nth-child(3) dd b').textContent");
 const autoFee = await feeReading();
 await b.click('[aria-label=修改本次电费]'); await text(/自动估算 ¥/);
 await fill('[aria-label=本次实付金额]', '-1');
 assert.equal(await b.run("document.querySelector('.charge-fee-form button[type=submit]').disabled"), true);
 await fill('[aria-label=本次实付金额]', '23.45'); await click('保存');
 await text(/实付电费\s*23\.45/); await text(/折合电价/);
 await route('/records?tab=charges'); await text(/实付 ¥23\.45/);
 assert.match(await b.run("document.querySelector('.record-summary-top').innerText"), /实付电费\s*23\.45/);
 await route('/energy?section=cost'); await text(/合计\s*¥23\.45/);
 await route('/charges/ha-charge-ledger-charge'); await b.reload(); await showChargeData(); await text(/实付电费\s*23\.45/);
 await b.click('[aria-label=修改本次电费]');
 assert.equal(await b.run("document.querySelector('.charge-fee-form input').value"), '23.45');
 assert.ok((await b.run("document.querySelector('dialog .sub').textContent")).endsWith(autoFee));
 await fill('[aria-label=本次实付金额]', '0'); await click('保存'); await text(/实付电费\s*0\.00/);
 await b.click('[aria-label=修改本次电费]'); await click('恢复自动估算'); await text(/预估电费/);
 assert.equal(await feeReading(), autoFee);
 await route('/charging'); await text(/电池最低温\s*19\.0\s*°C/);
 assert.ok(await b.run(`(() => {
   const soc = document.querySelector('.charging-status .uc-soc').getBoundingClientRect();
   const range = document.querySelector('.uc-range').getBoundingClientRect();
   const temperature = document.querySelector('.uc-metrics > div:only-child').getBoundingClientRect();
   return range.left >= soc.right && (range.bottom <= temperature.top || range.right <= temperature.left) && temperature.right <= innerWidth;
 })()`), "未充电时，电量、续航和温度应在屏内且互不重叠");
 await route('/records-source');
 await b.run("[...document.querySelectorAll('button.row')].find(e=>e.innerText.startsWith('电价设置')).click()");
 await text(/保存电价/); await click('取消');
 await route('/records?tab=cost'); await text(/充电费用估算/);
 assert.match(await b.run('location.hash'),/^#\/energy\?section=cost/);
 assert.ok(await b.run(`(() => {
   const header=document.querySelector('.trend-card .chart-head'), h=header.getBoundingClientRect();
   const title=header.querySelector('h3').getBoundingClientRect();
   return [...header.querySelectorAll('.seg,.chart-style')].length===2 && [...header.querySelectorAll('.seg,.chart-style')].every(el=>{
     const r=el.getBoundingClientRect();return r.left>=title.right&&r.right<=h.right+1&&r.top<title.bottom&&r.bottom>title.top;
   });
 })()`));
 await b.click('[aria-label="费用统计范围"] button:nth-child(1)');
 assert.equal(await b.run('document.querySelector(".expense-plot").getAttribute("aria-label")'),'近 7 天预估电费柱状图');
 await b.click('[aria-label="费用统计范围"] button:nth-child(2)');
 assert.equal(await b.run('document.querySelectorAll(".expense-plot rect").length'),1);
 const expenseBar=await b.run(`(() => {
   document.querySelector('.expense-day-plot').scrollIntoView({block:'center'});
   const bar=document.querySelector('.expense-plot rect'), r=bar.getBoundingClientRect();
   return {day:bar.dataset.day,x:r.left+r.width/2,y:r.top+r.height/2};
 })()`);
 await tap({x:expenseBar.x,y:expenseBar.y}); await wait(120);
 assert.equal(await b.run("document.querySelector('#expense-day-reading').dataset.day"),expenseBar.day);
 assert.ok(await b.run("document.querySelector('#expense-day-reading').textContent.includes('¥') && document.querySelector('.expense-day-plot').classList.contains('show-guide')"));
 const scrubReadings = await dragPlot('.expense-day-plot',.88,.36);
 assert.ok(new Set(scrubReadings.filter(Boolean)).size >= 2, JSON.stringify(scrubReadings));
 const expenseReading=await b.run("document.querySelector('#expense-day-reading').dataset.day");
 assert.notEqual(expenseReading,expenseBar.day);
 const offChart=await b.run(`(() => {const r=document.querySelector('.expense-card h3').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
 await tap(offChart); await wait(120);
 assert.equal(await b.run("document.querySelector('.expense-day-plot').classList.contains('show-guide')"),false);
 assert.equal(await b.run("document.querySelector('#expense-day-reading').dataset.day"),expenseReading);
 await b.click('[aria-label="费用统计范围"] button:nth-child(3)');
 await text(/登录后查看排名/); await wait(500);
 assert.doesNotMatch(await b.run("document.querySelector('[data-energy-card=rank]').innerText"),/超过 8%|18.5/);
 await b.click('[aria-label="编辑"]');
 await b.click('.card-edit-toolbar button');
 await b.click('[aria-label="卡片类别"] button:nth-child(3)');
 // Exercise fast completion before the browser finishes popping the library route.
 await b.run(`document.querySelector('[data-card-option=composition]').click();
   document.querySelector('[aria-label="完成"]').click()`);
 await text(/行驶能耗构成\s*4\.2/);
 assert.equal(await b.run('location.hash'),'#/energy');
 assert.deepEqual(await b.run("[...document.querySelectorAll('.composition-card .energy-reading-value')].map(el => el.textContent)"),
   ['3.1 kWh','0.9 kWh','0.2 kWh']);
 await b.click('[aria-label="能耗构成周期"] button:nth-child(3)');
 const dayOfMonth = await b.run("new Date().getDate()");
 if (dayOfMonth > 1) await text(new RegExp('已有 1 / ' + dayOfMonth + ' 天'));
 await b.click('[aria-label="能耗构成周期"] button:first-child');
 await text(/行驶能耗构成\s*4\.2/);
 assert.equal(await b.run("document.querySelector('.composition-card input[type=date]')"),null);
 assert.equal(await b.run('document.querySelectorAll(".expense-plot rect").length'),2);
 await text(/耗电/); await text(/17.5/); assert.match(await b.run('document.querySelector("#energy-day-reading").textContent'),/\d|—/);
 await b.click('[aria-label="时间范围"] button:nth-child(2)');
 await text(/17.5/);
 const beforeStatsReturn = await stats();
 assert.ok(beforeStatsReturn.energy >= 1);
 await route('/mine'); await route('/energy');
 assert.equal(await b.run(`document.querySelector('[aria-label="时间范围"] button[aria-pressed="true"]').textContent`), '上月');
 assert.equal((await stats()).energy, beforeStatsReturn.energy);
 await route('/ha'); await text(/立即同步/);
 const firstSync = await stats();
 await click('立即同步'); await text(/已读取 1 条行程 · 1 条充电记录/);
 const manualSync = await stats();
 assert.ok(manualSync.trips > firstSync.trips && manualSync.charges > firstSync.charges);
 await route('/records'); assert.equal(await b.run('document.querySelectorAll(".trip-row").length'),1);
 await mode('reset'); await route('/ha'); await click('立即同步'); await wait(700);
 const scope=await stats(); assert.ok(scope.bootstrap>=4&&scope.pull>=2&&scope.membership>=2,JSON.stringify(scope));
 await mode('active-ledger'); await click('立即同步'); await route('/records'); await text(/正在记录行程/);
 assert.equal(await b.run('document.querySelectorAll(".trip-row").length'),1);
 assert.deepEqual(await b.run('[...document.querySelectorAll(".recording dd")].map(e => e.textContent)'), ['47 km/h', '4.5 km']);
 await b.run(`(async () => {
   const original = window.fetch;
   window.geocodes = [];
   window.fetch = (input, init) => {
     const url = new URL(input instanceof Request ? input.url : input, location.href);
     if (url.hostname !== 'restapi.amap.com' || !url.pathname.endsWith('/regeo')) return original(input, init);
     window.geocodes.push(url.searchParams.get('location'));
     return Promise.resolve(Response.json({status:'1',regeocode:{formatted_address:'测试地址 ' + url.searchParams.get('location')}}));
   };
   await (await import('/src/platform/secure.ts')).secureSet('amap-key', 'fixture-key');
   window.dispatchEvent(new Event('leapmore-amap-key-changed'));
 })()`);
 await choosePeriod('最近一次');
 await text(/正在记录行程/);
 assert.equal(await b.run('document.querySelector(".record-meta-status").textContent'), '正在记录行程');
 assert.match(await b.run('document.querySelector(".trip-info").textContent'), /4.5 km.*实时车速47 km\/h/);
 await text(/最新定位/);
 const latestPosition = () => b.run("document.querySelector('.trip-leg:last-child small, .trip-leg:last-child strong:only-of-type:last-child')?.textContent");
 assert.match(await latestPosition(), /^\d+\.\d{5}, \d+\.\d{5}$/);
 assert.equal(await b.run('window.geocodes.length'), 0);
 await route('/trips/ha-trip-ledger-test'); await text(/终点[\s\S]*测试地址/);
 assert.equal(await b.run('window.geocodes.length'), 2);
 await route('/trips/ha-trip-active-trip'); await text(/最新定位/);
 if (await b.run('!!document.querySelector(".record-stack[data-active=chart]")')) await b.click('.record-face-switch');
 await b.click('.trip-metrics-handle'); await wait(300);
 assert.deepEqual(await b.run("[...document.querySelectorAll('.trip-metrics-row:first-child dd b')].map(el => el.textContent)"), ['208', '—', '—']);
 assert.match(await b.run('document.querySelector(".trip-info").textContent'), /4.5 km.*实时车速47 km\/h/);
 assert.match(await latestPosition(), /^\d+\.\d{5}, \d+\.\d{5}$/);
 assert.equal(await b.run('window.geocodes.length'), 2);
 const beforeMove = await latestPosition();
 const pointsBefore = await b.run('document.querySelector(".trip-metrics .tm:last-child dd").textContent');
 await mode('moving-ledger');
 // The same detail stays mounted through the regular foreground polls.
 await text(/5\.5\s*km[\s\S]*实时车速\s*51\s*km\/h/, 40000);
 assert.notEqual(await latestPosition(), beforeMove);
 assert.notEqual(await b.run('document.querySelector(".trip-metrics .tm:last-child dd").textContent'), pointsBefore);
 assert.equal(await b.run('window.geocodes.length'), 2);
 await mode('finished-ledger');
 await text(/终点[\s\S]*测试地址/, 40000);
 assert.deepEqual(await b.run("[...document.querySelectorAll('.trip-metrics-row:first-child dd b')].map(el => el.textContent)"), ['208', '—', '—']);
 assert.equal(await b.run('window.geocodes.length'), 4);
 assert.ok(await b.run('document.querySelector(".amap-route [aria-label=终点]") !== null'));
 await route('/records');
 await choosePeriod('本月');
 await b.click('[aria-label=卡片]');
 const resolvedStops = () => b.run('document.querySelectorAll(".trip-card .record-places > span[title^=测试地址]").length');
 for(let attempt = 0; attempt < 24 && await resolvedStops() < 2; attempt++) await wait(80);
 assert.ok(await resolvedStops() >= 2, '已查看的行程卡片应复用详情中的起终点地址');
 assert.equal(await b.run('window.geocodes.length'), 4, '浏览卡片不应额外发送定位');
 await b.run(`(async () => { await (await import('/src/platform/secure.ts')).secureRemove('amap-key'); window.dispatchEvent(new Event('leapmore-amap-key-changed')); })()`);
 for(let attempt = 0; attempt < 24 && await resolvedStops(); attempt++) await wait(80);
 assert.equal(await resolvedStops(), 0, '移除地图配置后应收起地址');
 await b.click('[aria-label=列表]');
 await route('/records?tab=charges');
 assert.equal(await b.run('document.querySelectorAll(".recording").length'),0);
 await mode('active-charge'); await route('/ha'); await click('立即同步'); await text(/已读取 1 条行程 · 2 条充电记录/);
 await route('/records');
 assert.equal(await b.run('document.querySelectorAll(".recording").length'),0);
 await route('/records?tab=charges'); await text(/正在记录充电/);
 assert.deepEqual(await b.run('[...document.querySelectorAll(".recording dd")].map(e => e.textContent)'), ['61.0%', '4.2 kWh', '7.4 kW']);
 await choosePeriod('最近一次');
 await text(/正在记录充电/);
 assert.match(await b.run('document.querySelector(".trip-info").textContent'), /当前电量61.0 %.*充电功率7.4 kW/);
 await choosePeriod('本月');
 await mode('empty-ledger'); await route('/ha'); await click('立即同步'); await text(/已读取 0 条行程 · 0 条充电记录/);
 await route('/records?tab=charges'); await text(/暂无充电记录/);
 assert.equal(await b.run('document.querySelectorAll(".recording").length'),0);
 await route('/records'); await text(/暂无行程记录/);
 await mode('normal'); await route('/ha'); await click('立即同步'); await text(/已读取 1 条行程 · 1 条充电记录/);
 await mode('offline'); await click('立即同步'); await text(/网络不可用|服务暂不可用|连接中断/,9500);
 await route('/home'); await text(/登录零跑查看实时车况/);
 await mode('refresh'); await route('/ha'); await click('立即同步'); await wait(800); assert.ok((await stats()).refresh>=1);
 await mode('expired'); await click('立即同步'); await text(/授权失效/);
 await text(/Home Assistant 登录已失效/);
 await b.click('dialog[open] .confirm-btns button:last-child');
 assert.equal(await b.run("location.hash"), '#/ha');
 assert.equal(await b.run("document.querySelectorAll('dialog[open]').length"), 0);
 await mode('normal'); await click('手动输入长期访问令牌'); await fill('[aria-label="访问令牌"]','local-manual-fixture'); await click('连接并测试'); await text(/已连接/); await text(/立即同步/);
 await route('/records-source'); await text(/清理本地记录/); await b.run("Array.from(document.querySelectorAll('button.row')).find(e=>e.innerText.includes('清理本地记录')).click()");await text(/输入「清除本地记录」/);
 await fill('[aria-label="输入清除本地记录"]','清除本地记录');await click('清除记录');await text(/关闭记录/); assert.equal(await b.run("document.querySelector('.source-opt.on b')?.textContent"), '关闭记录');
 await route('/records'); await b.reload(); await text(/暂无行程记录/);
 await route('/records?tab=charges'); await text(/暂无充电记录/);
 assert.equal(await b.run('document.querySelectorAll(".trip-row").length'), 0);
 await mode('limited');
 await b.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
 await route('/ha'); await b.reload(); await text(/登录 Home Assistant/);
 await fill('[aria-label="HA 地址"]',ha); await click('登录 Home Assistant');
 await text(/HA 实体注册表不可用/);
 await text(/已读取 1 条行程 · 1 条充电记录/);
 await text(/零跑原始档案暂不可用/);
 await mode('charge-unavailable'); await click('立即同步'); await text(/LeapToHA 充电记录暂不可用/);
 await route('/records?tab=charges'); await choosePeriod('本月'); await text(/16.2 kWh/);
 await mode('multi'); await route('/ha'); await click('立即同步'); await text(/请选择要同步的车辆/);
 assert.doesNotMatch(await b.run('document.body.innerText'),/已读取 \d 条行程/);
 await fill('[aria-label="HA 车辆"]','LFB1A2B3C4D000002',true); await text(/已读取 1 条行程 · 0 条充电记录/);
 await route('/home'); assert.doesNotMatch(await text(/登录零跑查看实时车况/),/19%/);
 await route('/records'); await checkLatestDay(); await text(/77.0 km/); assert.doesNotMatch(await b.run('document.body.innerText'),/10.0 km/);
 await route('/ha'); await fill('[aria-label="HA 车辆"]','LFB1A2B3C4D000001',true); await text(/已读取 1 条行程 · 1 条充电记录/);
 await mode('offline'); await click('立即同步'); await text(/网络不可用|服务暂不可用|连接中断/);
 await route('/records'); await checkLatestDay();
 await b.run(`document.querySelector('.trip-row').dispatchEvent(new KeyboardEvent('keydown', {key:'Delete', bubbles:true}))`);
 await text(/仅从本机的行程列表和导出中移除/);
 assert.equal((await stats()).deletes, 0);
 await click('确认删除'); await text(/已从本机删除行程/);
 assert.equal(await b.run('document.querySelectorAll(".trip-row").length'), 0);
 await mode('normal'); await route('/ha'); await click('立即同步'); await text(/已读取 1 条行程 · 1 条充电记录/);
 assert.equal((await stats()).deletes, 0);
 await route('/records'); await b.reload(); await text(/暂无行程记录/);
 await route('/ha'); await mode('multi'); await click('立即同步'); await text(/HA 车辆/);
 await fill('[aria-label="HA 车辆"]','LFB1A2B3C4D000002',true); await text(/已读取 1 条行程 · 0 条充电记录/);
 await route('/records'); await checkLatestDay(); await text(/77.0 km/);
 assert.equal(b.errors.length,0,JSON.stringify(b.errors));
 console.log(JSON.stringify({auth:'state rejection and PKCE redirect/exchange',discovery:'automatic single VIN and isolated multiple vehicles',records:'HA list parity, active trip, server-associated official charge and sampled curve, empty ledger, costs, track and energy',deletion:'local removal while HA is offline, reload and sync keep server records',sync:'automatic and manual sync, no archive permission, bootstrap/membership/pull/reset/dedupe',recover:'partial failures, offline cache, refresh, expiry and manual token',stats:await stats(),browserErrors:b.errors}));
} catch(error){console.error(error); console.error(b.errors);process.exitCode=1;}
finally{await mode('normal');await b.close();}
