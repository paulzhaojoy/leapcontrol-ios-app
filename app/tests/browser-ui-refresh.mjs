import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

// Exercise the demo account only. No SMS, device commands or remote writes.
const url = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b = await browser('about:blank', 390, 844);
const renderIssues = new Set();
b.on('Runtime.consoleAPICalled', ({ type, args }) => {
  const message = String(args[0]?.value ?? '');
  if (['error', 'warning'].includes(type) && /same key|unique.*key|validateDOMNesting|cannot be a descendant|cannot be a child/i.test(message)) {
    renderIssues.add(args.map(arg => arg.value).join(' ').split('\n').slice(0, 5).join(' '));
  }
});
const query = selector => 'document.querySelector(' + JSON.stringify(selector) + ')';
async function until(expression) {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await b.run(expression)) return;
    await wait(75);
  }
  assert.fail(expression + ' on ' + await b.run('location.hash + " " + document.body.innerText.slice(0, 200)'));
}
async function click(label, selector = 'button,a') {
  const element = `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e =>
    e.getClientRects().length && e.checkVisibility() && !e.disabled && e.textContent.trim() === ${JSON.stringify(label)})`;
  await until('!!' + element);
  await b.run(element + '.click()');
  await wait(120);
}
async function route(path, ready) {
  await b.run('location.hash=' + JSON.stringify('/' + path));
  await until(query(ready) + '?.checkVisibility()');
  await wait(130);
}
async function input(selector, value) {
  await b.run(`(() => {
    const field = ${query(selector)};
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
}
async function swipe(selector) {
  const { x, y } = await b.run(`(() => {
    const item = ${query(selector)};
    item.scrollIntoView({ block: 'center', behavior: 'instant' });
    const { right, top, height } = item.getBoundingClientRect();
    return { x: right - 32, y: top + height * .5 };
  })()`);
  for (const dx of [0, 18, 38, 60, 82]) {
    await b.send('Input.dispatchTouchEvent', { type: dx ? 'touchMove' : 'touchStart', touchPoints: [{ x: x - dx, y }] });
    await wait(22);
  }
  await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until('!!document.querySelector(".record-swipe[data-open=true] .record-delete")');
}
async function checkCards(selector) {
  const result = await b.run(`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(el => el.checkVisibility()).map(el => {
    const style = getComputedStyle(el);
    return { name: el.className, border: style.borderWidth, shadow: style.boxShadow,
      fits: el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1 };
  })`);
  assert.ok(result.length > 0, selector);
  for (const item of result) {
    assert.equal(item.border, '0px', item.name);
    assert.notEqual(item.shadow, 'none', item.name);
    assert.doesNotMatch(item.shadow, / 0px 0px 0px [1-9]/, item.name);
    assert.ok(item.fits, item.name);
  }
  assert.ok(await b.run('document.querySelector(".app-view").scrollWidth <= innerWidth'), selector);
}
async function showFee() {
  await route('charges/demo-charge-0', '.record-stack');
  await until('!!document.querySelector(".charge-info[aria-busy=false]")');
  if (await b.run('!!document.querySelector(".record-stack[data-active=chart]")')) await b.click('.record-face-switch');
  await until('document.querySelector(".trip-metrics-handle")?.checkVisibility()');
  if (await b.run('!!document.querySelector(".trip-metrics-handle[aria-expanded=false]")')) await b.click('.trip-metrics-handle');
  await wait(200);
}
async function editCharge(title) {
  const selector = '.charge-info .tm dt [aria-label=' + title + ']:enabled';
  await until(query(selector) + '?.checkVisibility()');
  assert.ok(await b.run(`(() => {
    const button = ${query(selector)}, icon = button.querySelector('svg');
    const cell = button.closest('.tm').getBoundingClientRect();
    const pencil = icon.getBoundingClientRect();
    return !button.textContent.trim() && icon.checkVisibility() && button.ariaHasPopup === 'dialog' &&
      button.offsetWidth >= 44 && button.offsetHeight >= 44 &&
      pencil.left > cell.left + cell.width / 2 && pencil.bottom <= button.closest('.tm').querySelector('dd').getBoundingClientRect().top + 1;
  })()`), title);
  await b.click(selector);
  await until('!!document.querySelector("dialog[open] .charge-fee-form")');
}
async function showRecordList(path) {
  await route(path, '.record-list-heading');
  // Demo sessions can start on Sunday even when viewed just after midnight on Monday.
  if (await b.run('!!document.querySelector(".record-period-empty")')) {
    await b.click('.record-range-toggle');
    await click('全部', '.range-menu button');
  }
  if (await b.run('!!document.querySelector(".record-month")')) {
    if (!await b.run('!!document.querySelector(".record-day")')) await b.click('.record-month > button');
    if (!await b.run('document.querySelector(".record-day").open')) await b.click('.record-day summary');
  }
  await until('document.querySelector(".trip-row")?.checkVisibility()');
}
try {
  await b.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'local_storage,indexeddb' });
  await b.navigate(url);
  await click('我知道了');
  await input('#login-phone', '+86 138 0000 0000');
  assert.equal(await b.run('document.querySelector("#login-phone").value'), '13800000000');
  assert.equal(await b.run('!!document.querySelector(".login-scene, #login-code")'), false);
  await click('获取验证码');
  await until('document.getElementById("login-feedback").innerText.includes("同意")');
  await click('使用演示账号');
  await click('进入车辆');
  await route('records-source', '.source-opt');
  await b.click('.source-opt');
  await route('home', '.home-entries');
  // Scaling the lens must not scale its translation near the far edge.
  const nav = await b.run(`[...document.querySelectorAll('.tabbar button')].map(button => {
    const rect = button.getBoundingClientRect();
    return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
  })`);
  await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [nav[0]] });
  await b.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [nav[3]] });
  await until('document.querySelector(".tabbar[data-dragging] .tab[data-highlighted=true]")?.ariaLabel === "我的"');
  await wait(240);
  const center = await b.run(`(() => {
    const lens = document.querySelector('.tab-indicator').getBoundingClientRect();
    return lens.left + lens.width / 2;
  })()`);
  assert.ok(Math.abs(center - nav[3].x) < 1, '导航底座偏移 ' + (center - nav[3].x).toFixed(1) + ' px');
  await b.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
  await until('document.querySelector(".tab[data-highlighted=true]")?.ariaLabel === "车辆"');
  await b.click('.hero-refresh');
  await until('document.body.innerText.includes("演示车况已更新")');
  await b.click('.hero-title .name-btn');
  await until('document.querySelector(".fleet-sheet .vcard[aria-pressed=true]")?.disabled');
  assert.equal(await b.run('document.querySelectorAll(".fleet-sheet .vcard").length'), 4);
  await b.click('button.fleet-option');
  await until('document.activeElement?.ariaLabel === "车辆昵称"');
  await input('.fleet-rename input', '通勤车');
  await click('保存昵称');
  await until('document.querySelector(".name-btn")?.textContent === "通勤车"');
  await route('location', '[aria-label=在地图显示家]');
  await b.click('[aria-label=在地图显示家]');
  await until('document.querySelector(".amap-favorite")?.ariaLabel === "家"');
  await route('home', '.home-entries');
  await b.click('[aria-label=切换车辆]');
  await b.click('.fleet-sheet .vcard:nth-child(2)');
  await until('document.querySelector(".name-btn")?.textContent?.includes("B10")');
  await route('location', '[aria-label=在地图显示家]');
  assert.equal(await b.run('document.querySelector("[aria-label=在地图显示家]").ariaPressed'), 'false', '车辆间不应共享标点状态');
  assert.equal(await b.run('!!document.querySelector(".location-map .amap-favorite")'), false);
  await route('home', '.home-entries');
  await b.click('[aria-label=切换车辆]');
  await b.click('.fleet-sheet .vcard:first-child');
  await until('document.querySelector(".name-btn")?.textContent === "通勤车" && !document.querySelector("dialog[open]")');
  await click('控制');
  await b.click('.control-menu [aria-label=哨兵模式]');
  await until('!!document.querySelector("dialog[open] .confirm-sheet")');
  assert.deepEqual(await b.run('[document.querySelectorAll("dialog[open]").length, document.querySelectorAll("dialog[open] .grabber").length]'), [1, 1]);
  await click('取消');
  await until(`!!document.querySelector('.control-menu .sentry-slider[aria-valuenow="0"]')`);
  await b.click('.control-menu [aria-label=中控手机遥控器]');
  await click('下一首');
  await click('播放');
  await click('更多控制');
  await until('document.querySelector(".media-track strong")?.textContent === "晨间漫游"');
  await b.click('.handset-sheet .sheet-back');
  await until('document.querySelector(".handset-playback")?.textContent.includes("暂停")');
  await b.click('.handset-sheet .sheet-back');
  await b.click('.control-menu [aria-label=关闭]');
  await route('charging', '.charging-status');
  const limit = '.charge-options [aria-label=充电上限]';
  const health = '.charge-options [role=switch][aria-label=健康充电]';
  assert.equal(await b.run(query(health) + '.ariaChecked'), 'true');
  assert.equal(await b.run(query(limit) + '.disabled'), true, '开启健康充电时上限应锁定');
  await b.click(limit);
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false);
  await b.click(health);
  await until('document.querySelector(".confirm-sheet h2")?.textContent.includes("关闭健康充电")');
  await click('确认发送');
  await until('!document.querySelector("dialog[open]") && ' + query(health) + '.ariaChecked === "false"');
  assert.equal(await b.run(query(limit) + '.disabled'), false);
  const gaps = await b.run(`new Promise(resolve => {
    const gaps = [];
    ${query(limit)}.click();
    const start = performance.now();
    function measure(time) {
      const dialog = document.querySelector('dialog[open]');
      if (dialog) gaps.push(Math.max(dialog.scrollTop, innerHeight - dialog.querySelector('.sheet').getBoundingClientRect().bottom));
      if (time - start < 350) requestAnimationFrame(measure);
      else resolve(gaps);
    }
    requestAnimationFrame(measure);
  })`);
  assert.ok(gaps.length && Math.max(...gaps) < 1, '弹窗展开时不能向上滚动或露出底边');
  const dial = await b.run(`(() => {
    const box = document.querySelector('.uc-dial').getBoundingClientRect();
    return {x:box.left + box.width/2, y:box.top + box.height/2, r:box.width * .4,
      gap:innerHeight - document.querySelector('dialog[open] .sheet').getBoundingClientRect().bottom};
  })()`);
  assert.ok(Math.abs(dial.gap) < 1);
  for (const degrees of [-128, -90, 0, 45, 90, 128]) {
    const a = degrees * Math.PI / 180;
    await b.send('Input.dispatchTouchEvent', { type: degrees === -128 ? 'touchStart' : 'touchMove',
      touchPoints: [{ x: dial.x + dial.r * Math.sin(a), y: dial.y - dial.r * Math.cos(a) }] });
    if (degrees === 0) await until('document.querySelector(".uc-dial").ariaValueNow === "75"');
  }
  await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until('document.querySelector(".uc-dial").ariaValueNow === "100"');
  await b.click('dialog[open] [aria-label=关闭]');
  const batteryLayout = () => b.run(`['.charging-status','.uc-soc','.uc-range','.uc-temperature'].map(selector=>{
    const el = document.querySelector(selector);
    return [el.offsetLeft, el.offsetTop, el.offsetHeight, el.offsetWidth];
  })`);
  async function plug(state) {
    await b.click('[aria-label=模拟插枪状态]');
    await click(state, 'dialog[open] .charge-option');
    await until('!document.querySelector("dialog[open]") && document.querySelector(".charging-status")?.dataset.live === ' + JSON.stringify(String(state === '充电中')));
    if (state !== '充电中') await checkIdle();
  }
  async function checkIdle() {
    assert.deepEqual(await batteryLayout(), chargingLayout, '缺少充电数据时，电池卡和保留读数的位置与尺寸不变');
    assert.deepEqual(await b.run('Array.from(document.querySelectorAll(".uc-metrics dt"), item => item.textContent)'), ['电池最低温']);
    assert.doesNotMatch(await b.run('document.querySelector(".charging-status").innerText'), /上次充电|本次充入|充电时长|更新/);
  }
  await plug('充电中');
  const chargingLayout = await batteryLayout();
  assert.ok(chargingLayout[0][2] >= 235);
  assert.ok(await b.run('!!document.querySelector(".charging-status[data-live=true] .uc-wave-front")'));
  assert.match(await b.run('document.querySelector(".uc-metrics").innerText'), /本次充入/);
  await click('结束充电');
  await click('确认发送');
  await until('!document.querySelector("dialog[open]") && document.querySelector(".charging-status")?.dataset.live === "false"');
  await checkIdle();
  await click('解锁充电枪');
  await click('确认发送');
  await until('!document.querySelector("dialog[open]") && document.querySelector(".charge-status-action:disabled")?.textContent === "充电枪已解锁"');
  await plug('充电完成');
  assert.equal(await b.run('document.querySelector(".uc-soc").textContent'), await b.run(query(limit + ' small') + '.textContent'));
  await plug('已插枪');
  assert.ok(await b.run('!!document.querySelector(".charge-status-action:enabled")'));
  await plug('未插枪');
  assert.equal(await b.run('!!document.querySelector(".charge-status-action")'), false);
  await route('location', '.location-position');
  assert.equal(await b.run('document.querySelector("[aria-label=在地图显示家]").ariaPressed'), 'true', '切回车辆后应恢复该车的常用标点');
  await b.click('[aria-label=在地图定位家]');
  await b.click('[aria-label=管理常用地址]');
  await b.click('[aria-label=更换图标家]');
  await until('document.querySelector(".favorite-icons [aria-pressed=true]")?.textContent === "家"');
  await click('星标', '.favorite-icons button');
  const star = await b.run('document.querySelector(".favorite-icons [aria-pressed=true] svg").innerHTML');
  await click('保存图标');
  await until('!document.querySelector("dialog[open]")');
  await click('完成', '.location-favorites button');
  assert.equal(await b.run('document.querySelectorAll(".amap-favorite,.amap-focus-pin").length'), 1);
  assert.equal(await b.run('document.querySelector(".amap-favorite.is-focused svg").innerHTML'), star);
  await route('home', '.home-entries');
  await route('location', '.location-map .amap-favorite');
  assert.equal(await b.run('document.querySelector("[aria-label=在地图定位家] svg").innerHTML'), star);
  assert.equal(await b.run('document.querySelector(".amap-favorite svg").innerHTML'), star);
  await b.click('[aria-label=在地图显示家]');
  await click('步行到车');
  await until('!!document.querySelector(".parking-walk .parking-route")');
  assert.equal(await b.run('document.querySelector(".parking-walk h2").textContent'), '步行到车');
  await click('返回车辆位置');
  await click('驻车照片');
  await until('document.querySelector(".parking-view img")?.naturalWidth > 0');
  await b.click('.parking-heading [aria-label=放大]'); await wait(160);
  assert.ok(await b.run('document.querySelector(".parking-view").scrollLeft > 0'));
  await b.click('.parking-heading [aria-label=还原]'); await wait(160);
  assert.equal(await b.run('document.querySelectorAll(".parking-photo-sheet input[type=file]").length'), 0);
  for (const [width, height] of [[1600, 600], [600, 600], [600, 1200]]) {
    await b.run(`(() => {
      const canvas = document.createElement('canvas');
      canvas.width = ${width};
      canvas.height = ${height};
      document.querySelector('.parking-view img').src = canvas.toDataURL();
    })()`);
    await until(`(() => {
      const view = document.querySelector('.parking-view');
      const img = view.querySelector('img');
      const box = view.getBoundingClientRect();
      return img.naturalWidth === ${width} && img.naturalHeight === ${height}
        && box.width > 0 && box.height <= innerHeight * 0.62 + 1
        && Math.abs(box.height - box.width * ${height / width}) < 1
        && view.scrollWidth === view.clientWidth && view.scrollHeight === view.clientHeight;
    })()`);
  }
  await b.click('.parking-photo-sheet [aria-label=关闭]');
  await until('!document.querySelector(".parking-photo-sheet")');
  assert.equal(await b.run('document.querySelectorAll(".location-favorites").length'), 1, 'Closing a parking photo must keep exactly one address list');
  const addressHeights = () => b.run('[...document.querySelectorAll(".location-favorites .favorite-edit-row")].map(row => row.offsetHeight)');
  const beforeEdit = await addressHeights();
  assert.ok(beforeEdit.length > 0);
  assert.ok(await b.run(`(() => {
    const button = document.querySelector('.location-favorites .favorite-add');
    const box = button.getBoundingClientRect(), list = button.closest('.location-favorites').getBoundingClientRect();
    return box.width >= 44 && box.width <= 64 && box.height >= 44 &&
      Math.abs((box.left + box.right) - (list.left + list.right)) < 2 && !!button.querySelector('svg');
  })()`), '新增地址应使用居中的小加号按钮并保留可点击范围');
  await b.click('[aria-label=管理常用地址]');
  await until('!!document.querySelector(".favorite-edit-row .favorite-delete")');
  assert.deepEqual(await addressHeights(), beforeEdit, '编辑常用地址时行高应保持不变');
  await click('完成', '.location-favorites button');
  assert.deepEqual(await addressHeights(), beforeEdit);
  await route('home', '.home-entries');
  await b.click('.map-pills [aria-label=驻车照片]');
  assert.equal(await b.run('document.querySelectorAll(".parking-photo-sheet input[type=file]").length'), 0);
  await until('document.querySelector(".parking-view img")?.naturalWidth === 960');
  await b.click('.parking-photo-sheet [aria-label=关闭]');
  await route('appearance', '.appearance-sheet');
  const samples = await b.run('[...document.querySelectorAll(".appearance-sheet .swatches [title] i")].map(node => node.style.backgroundColor)');
  assert.equal(samples.length, 17);
  assert.equal(new Set(samples).size, samples.length);
  const originalCar = await b.run('document.querySelector(".vehicle-scene [data-landscape]")?.src');
  await b.click('.swatches [aria-label=金属黑]');
  if (originalCar) {
    const changed = await b.run('document.querySelector(".vehicle-scene [data-landscape]")?.src');
    assert.ok(changed && changed !== originalCar);
  }
  await b.click('.swatches [aria-label=自定义车漆]');
  await until('document.querySelector(".paint-channel input[aria-label=饱和度]")?.value === "0"');
  await click('完成', '.appearance-sheet button');
  await click('夜间', '[aria-label=背景] button');
  assert.equal(await b.run('document.querySelector("[aria-label=首页悬浮按钮]")'), null);
  await route('mine', 'a[href="#/mine/appearance"]');
  assert.match(await b.run(`document.querySelector('a[href="#/mine/appearance"]').innerText`), /应用外观/);
  await route('mine/appearance', '[aria-label=首页悬浮按钮]');
  assert.equal(await b.run('document.querySelector("[aria-label=首页悬浮按钮] button:first-child[aria-pressed=true]")?.textContent'), '仅图标');
  await click('图标与文字');
  await click('仅图标');
  await b.reload();
  await route('home', '.vehicle-surfaces[data-icons] .home-entries');
  await until('document.querySelector(".vehicle-surfaces[data-night-sky]") && document.querySelector("meta[name=theme-color]").content === "#0d1728"');
  assert.equal(await b.run('getComputedStyle(document.querySelector(".energy-val")).color'), 'rgb(237, 243, 248)');
  assert.equal(await b.run('document.querySelector(".home-caption")'), null);
  for (const size of [44, 48]) {
    await b.run(`document.querySelector('.home').style.setProperty('--tap-size', '${size}px')`);
    const buttons = await b.run(`[...document.querySelectorAll('.tile-actions button')].map(button => {
      const face = button.querySelector('span');
      const style = getComputedStyle(face);
      return !!button.ariaLabel && style.fontSize === '0px' && style.borderRadius === '50%' &&
        face.clientWidth === ${size} && face.clientWidth === face.clientHeight;
    })`);
    assert.deepEqual(buttons, [true, true, true, true]);
  }
  await b.run("document.querySelector('.home').style.removeProperty('--tap-size')");
  await route('appearance', '.appearance-sheet');
  await b.click('.swatches [aria-label=冰川蓝]');
  await click('跟随主题', '[aria-label=背景] button');
  await route('mine/appearance', '[aria-label=首页悬浮按钮]');
  await click('图标与文字');
  await route('home', '.vehicle-surfaces:not([data-icons]) .home-entries');
  await route('vehicle-manage/energy', '.vehicle-energy-page');
  const efficiency = () => b.run('Number(document.querySelector("[aria-label=交流充电效率]").value)');
  const old = await efficiency();
  await b.click('[aria-label=提高交流充电效率]');
  assert.equal(await efficiency(), Number((old + .1).toFixed(1)));
  await input('[aria-label=交流充电效率]', '101');
  await click('保存设置');
  assert.match(await b.run('document.querySelector(".vehicle-energy-page [role=alert]").textContent'), /50%–100%/);
  await input('[aria-label=交流充电效率]', String(old));
  await click('保存设置');
  await until('location.hash === "#/vehicle-manage"');

  await showFee();
  const fee = () => b.run('document.querySelector(".charge-info > dl .tm:nth-child(3) dd b").textContent');
  const estimated = await fee();
  await editCharge('修改本次电价');
  await input('[aria-label=本次单价]', '1.2345');
  assert.ok(await b.run('document.querySelector(".charge-fee-form [type=submit]").disabled'));
  await input('[aria-label=本次单价]', '1.234');
  const adjusted = await b.run('document.querySelector(".charge-fee-form output").textContent');
  await click('保存', '.charge-fee-form button');
  assert.equal(await fee(), adjusted);
  assert.notEqual(adjusted, estimated);
  const rate = () => b.run('document.querySelector(".charge-breakdown .tm:has([aria-label=修改本次电价]) dd b").textContent');
  assert.equal(await rate(), '1.234');
  await editCharge('修改本次电费');
  await input('[aria-label=本次实付金额]', '17.85');
  await click('保存', '.charge-fee-form button');
  await b.reload();
  await showFee();
  assert.equal(await fee(), '17.85');
  assert.equal(await rate(), '1.234');
  assert.match(await b.run('document.querySelector(".charge-breakdown").textContent'), /实付折合电价/);
  await editCharge('修改本次电费');
  await click('恢复自动估算');
  assert.equal(await fee(), adjusted);
  await showRecordList('records?tab=charges');
  await until('document.querySelector(".charge-estimate [aria-label=本次电价已手动调整]")?.checkVisibility()');
  await showFee();
  await editCharge('修改本次电价');
  await click('使用默认电价');
  assert.equal(await fee(), estimated);

  await route('energy', '.energy-grid');
  await b.click('[aria-label=编辑]');
  for (const key of ['breakdownRing', 'monthDriveMap']) {
    await b.click('.card-edit-toolbar button');
    await until('!!document.querySelector("[aria-label=卡片类别] button:nth-child(3)")');
    await b.click('[aria-label=卡片类别] button:nth-child(3)');
    await until('!!document.querySelector("[data-card-option=' + key + ']")');
    await b.click('[data-card-option=' + key + ']');
    await wait(250);
  }
  await b.click('[aria-label=完成]');
  await b.reload();
  await until('!!document.querySelector(".drive-grid button[aria-current=date]")');
  await b.click('.ring-legend button:nth-child(2)');
  await until('document.querySelector(".ring-legend button:nth-child(2)").ariaPressed === "true"');
  const selected = () => b.run('document.querySelector(".drive-grid button[aria-pressed=true]").dataset.day');
  const today = await selected();
  await b.run('document.querySelector(".drive-grid button[aria-pressed=true]").focus()');
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key });
    await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    assert.equal(Date.parse(today) - Date.parse(await selected()), key === 'ArrowLeft' ? 7 * 86400000 : 0);
  }
  await route('widgets?from=mine', '.widget-picker');
  assert.equal(await b.run('document.querySelector(".widget-desktop").dataset.phone'), 'ios');
  assert.equal(await b.run('Array.from(document.querySelectorAll("button")).some(b=>/^(Android|iPhone)$/.test(b.innerText))'), false);
  await b.click('.widget-picker button:last-child');
  await until('!!document.querySelector(".widget-map")');
  assert.ok(await b.run(`(() => {
    const rect = sel => document.querySelector(sel).getBoundingClientRect();
    return rect('.widget-map').left >= rect('.widget-stat').right &&
      rect('.widget-telemetry').top >= rect('.widget-stat').bottom;
  })()`));
  assert.equal(await b.run('document.querySelector(".widget-desktop").dataset.columns'), '4');
  assert.equal(await b.run('!!document.querySelector(".widget-columns")'), false);
  await b.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Mobile' });
  await b.reload();
  await until('document.querySelector(".widget-desktop")?.dataset.phone === "android"');
  await b.click('.widget-picker button:last-child');
  await click('5 列');
  assert.equal(await b.run('document.querySelector(".widget-desktop").dataset.columns'), '5');
  for (const [width, height, scheme] of [[320, 568, 'light'], [320, 622, 'light'], [375, 667, 'light'], [390, 844, 'dark'], [430, 932, 'light']]) {
    await b.send('Emulation.setDeviceMetricsOverride', { width, height, mobile: true, deviceScaleFactor: 1 });
    await b.send('Emulation.setEmulatedMedia', { features: [
      { name: 'prefers-color-scheme', value: scheme }, { name: 'prefers-reduced-motion', value: 'reduce' },
    ] });
    await until('document.documentElement.dataset.theme === ' + JSON.stringify(scheme));
    await route('home', '.home-cards');
    await checkCards('.home-cards .grid2 > .card');
    if (height >= 622) {
      assert.ok(await b.run(`(() => {
        const bar = document.querySelector('.tabbar').getBoundingClientRect();
        const labels = [...document.querySelectorAll('.home-entries .entry-title')];
        return labels.length === 3 && labels.every(n => n.getBoundingClientRect().bottom < bar.top);
      })()`), width + ' × ' + height + ' 车辆工具不应被底栏遮住');
    }
    await route('energy', '.drive-grid');
    await checkCards('.energy-grid .card');
    assert.equal(await b.run('!!document.querySelector(".energy-grid .dm-rolls")'), false);
    await showRecordList('records?tab=charges');
    for (const [view, label] of [['cards', '卡片'], ['thumbnail', '缩略图'], ['simple', '列表']]) {
      await b.click('[aria-label=充电显示] [aria-label=' + label + ']');
      await until('!!document.querySelector(".record-rows[data-view=' + view + '] .charge-estimate")');
      if (view === 'cards') assert.deepEqual(await b.run('Array.from(document.querySelector(".charge-legend").children, item => item.dataset.series)'),
        ['bolt', 'battery', 'thermometer']);
      assert.ok(await b.run(`(() => {
        const sameSize = (amount, fee) => amount?.checkVisibility() && fee?.checkVisibility() &&
          parseFloat(getComputedStyle(amount).fontSize) > 0 && getComputedStyle(amount).fontSize === getComputedStyle(fee).fontSize;
        const summary = document.querySelectorAll('.record-summary-top .record-reading b');
        const rows = [...document.querySelectorAll('.record-day[open] .trip-row')];
        return sameSize(summary[0], summary[3]) && rows.length > 0 && rows.every(row =>
          sameSize(row.querySelector('.record-amount:not(.charge-estimate)'), row.querySelector('.charge-estimate')) &&
          row.scrollWidth <= row.clientWidth + 1);
      })()`), width + 'px ' + label + '的充入电量与预估电费应同字号且不溢出');
    }
    await showRecordList('records');
    await b.click('[aria-label=卡片]');
    await checkCards('.record-rows[data-view=cards] .record-swipe');
  }

  const row = 'a[href="#/charges/demo-charge-0"]';
  await showRecordList('records?tab=charges');
  await until(query(row) + '?.checkVisibility()');
  assert.equal(await b.run('document.querySelector(".record-panel").tabIndex'), -1);
  assert.equal(await b.run('document.querySelector(".record-summary-top").tabIndex'), 0);
  await swipe(row);
  await b.click('.record-swipe[data-open=true] .record-delete');
  await click('取消', 'dialog[open] button');
  assert.equal(await b.run('location.hash'), '#/records?tab=charges');
  await swipe(row);
  await b.click('.record-swipe[data-open=true] .record-delete');
  await click('确认删除', 'dialog[open] button');
  await until('!' + query(row));
  await b.click('[aria-label=撤销删除]');
  await until('document.body.innerText.includes("已恢复充电记录")');
  await showRecordList('records?tab=charges');
  await until(query(row) + '?.checkVisibility()');
  await swipe(row);
  await b.click('.record-swipe[data-open=true] .record-delete');
  await click('确认删除', 'dialog[open] button');
  await until('!' + query(row));
  await b.reload();
  await route('charges/demo-charge-0', '.record-detail .hint');
  assert.match(await b.run('document.body.innerText'), /未找到这次充电记录/);
  assert.deepEqual(b.errors, []);
  assert.deepEqual([...renderIssues], []);
  console.log('UI refresh checks passed');
} finally {
  await b.close();
}
