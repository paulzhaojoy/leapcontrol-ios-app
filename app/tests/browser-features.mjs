import { browser, wait } from './cdp.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const origin = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b = await browser('about:blank', 390, 844);
const match = async (pattern, timeout = 6500) => {
  let body = '';
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    body = await b.run('document.body.innerText');
    if (pattern.test(body)) return;
    await wait(100);
  }
  throw new Error('未找到 ' + pattern + '\n' + body.slice(0, 800));
};
const click = async (label, selector = 'button,a') => {
  await b.run(`(() => {
    const element = Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(e=>e.getClientRects().length&&e.textContent.trim()===${JSON.stringify(label)});
    if (!element) throw Error(${JSON.stringify(label)});
    element.click();
  })()`);
  await wait(145);
};
const route = async (path) => { await b.run('location.hash=' + JSON.stringify(path)); await wait(190); };
const fill = async (label, value) => {
  await b.run(`(() => {
    const i = document.querySelector('[aria-label='+CSS.escape(${JSON.stringify(label)})+']') ?? [...document.querySelectorAll('input')].find(el=>el.labels?.[0]?.textContent.trim() === ${JSON.stringify(label)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,${JSON.stringify(value)});
    i.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
};
try {
  await b.send('Storage.clearDataForOrigin', { origin: new URL(origin).origin, storageTypes: 'local_storage,indexeddb' });
  await b.navigate(origin);
  await b.send('Page.bringToFront');
  await match(/欢迎回来|照片|使用演示账号/);
  if (process.env.LEAPMORE_TEST_3D === '1') await b.run(`localStorage.setItem('leapmore.wrap',JSON.stringify({
    'demo-c10': { rear: {kind:'stripe',color:'#102938',x:50,y:50,rotation:15,scale:100,opacity:75} }
  }))`);
  if ((await b.run('document.body.innerText')).includes('欢迎使用 LeapMore')) await click('我知道了');
  const session = await b.run("localStorage.getItem('leapmore.mode')");
  if (session !== '"demo"') {
    await route('/login');
    await match(/使用演示账号/);
    await click('使用演示账号');
    await click('进入车辆');
  }
  await route('/quick-controls');
  assert.deepEqual(await b.run('[...document.querySelectorAll(".page .secH")].map(el => el.textContent)'), ['备车','空调','车窗','车锁与寻车']);
  assert.equal(await b.run('document.querySelectorAll(".page .sec button.row").length'), 12);
  const quick = (action, key) => route('/quick-action?' + new URLSearchParams({ action, target: JSON.stringify(key) }));
  await quick('find', ['demo', 'demo-b10', 'DEMO••3106']);
  await match(/确认鸣笛寻车/);
  assert.equal(await b.run("JSON.parse(localStorage.getItem('leapmore.activeVehicle'))"), 'demo-b10');
  assert.doesNotMatch(await b.run("document.querySelector('.confirm-sheet').textContent"), /家里的 B10|模拟操作/);
  await click('取消');
  await quick('prepare', ['demo', 'demo-c10', 'DEMO••8821', 'winter']);
  await match(/确认立即备车/);
  assert.equal(await b.run("JSON.parse(localStorage.getItem('leapmore.activeVehicle'))"), 'demo-c10');
  assert.doesNotMatch(await b.run("document.querySelector('.confirm-sheet').textContent"), /我的 C10|模拟操作/);
  assert.match(await b.run("document.querySelector('.confirm-sheet .confirm-desc').textContent"), /冬日温暖/);
  await click('取消');
  await route('/home');
  await match(/世纪公园/);
  assert.equal(await b.run("document.querySelector('.map-card .map-title').textContent"), '世纪公园');
  for (const [x, y] of [[.07, .15], [.12, .6], [.5, .51], [.94, .58]]) {
    await b.run(`(() => {
      const card = document.querySelector('.map-card');
      card.scrollIntoView({ block: 'center' });
      const r = card.getBoundingClientRect();
      const point = document.elementFromPoint(r.x + r.width * ${x}, r.y + r.height * ${y});
      if (point?.closest('a') !== card.querySelector('.home-map-link')) throw Error('地图存在点击空区');
      point.click();
    })()`);
    await match(/车辆位置/);
    await b.click('.appbar [aria-label=返回]');
    await match(/世纪公园/);
  }
  await b.click('.map-pills [aria-label="驻车照片"]'); await wait(120);
  assert.equal(await b.run("document.querySelector('dialog[open] h2')?.textContent"), '驻车照片');
  assert.equal(await b.run("location.hash"), '#/home');
  await b.click('.parking-photo-sheet [aria-label="关闭"]');
  await b.click('.map-pills [aria-label="鸣笛寻车"]');
  await match(/确认鸣笛寻车/);
  await click('取消');
  assert.equal(await b.run('document.querySelector(".home .fan-btn").getAttribute("aria-pressed")'), 'false');
  await b.click('.home .fan-btn');
  await match(/确认开启空调/);
  await click('取消');
  await route('/climate');
  await match(/目标温度/);
  await b.click('.climate-deck [aria-label=提高目标温度]');
  await click('发送空调设置');
  await match(/确认发送空调设置/);
  assert.match(await b.run('document.querySelector(".confirm-sheet .confirm-desc").textContent'), /19℃/);
  await click('取消');
  await route('/home');
  assert.equal(await b.run('document.querySelector(".home .fan-btn").getAttribute("aria-pressed")'), 'false');
  if (process.env.LEAPMORE_TEST_3D === '1') {
    await b.run(`new Promise((resolve, reject) => {
      const stop = Date.now() + 19000;
      function check() {
        if (document.querySelector('.home-model')?.dataset.modelStatus === 'full') { resolve(); return; }
        if (Date.now() > stop) { reject(new Error('首页 3D 未加载')); return; }
        setTimeout(check, 100);
      }
      check();
    })`);
    await b.run("window.checkedHomeViewer = document.querySelector('.home-model iframe'); window.checkedHomeViewerLoads = 0; window.checkedHomeViewer.addEventListener('load', () => window.checkedHomeViewerLoads++);");
    const drag = await b.run(`new Promise(resolve => {
      const frame = window.checkedHomeViewer.contentWindow;
      const startingAngle = frame.viewer.controls.getAzimuthalAngle();
      frame.addEventListener('message', function check(event) {
        if (event.data?.t !== 'test-orbit-check') return;
        frame.removeEventListener('message', check);
        const difference = frame.viewer.controls.getAzimuthalAngle() - startingAngle;
        resolve(Math.atan2(Math.sin(difference),Math.cos(difference)));
        frame.postMessage({t:'orbit-reset', animate:false}, location.origin);
      });
      frame.postMessage({t:'orbit', azimuth:.22, pitch:0, zoom:1}, location.origin);
      frame.postMessage({t:'test-orbit-check'}, location.origin);
    })`);
    assert.ok(Math.abs(drag - .22) < .03, '触摸消息到达时应直接更新镜头');
    await route('/energy');
    assert.equal(await b.run(`(() => {
      const {renderer, scene, camera} = window.checkedHomeViewer.contentWindow.viewer;
      const frame = renderer.info.render.frame;
      renderer.render(scene, camera);
      return renderer.info.render.frame === frame;
    })()`), true);
    await route('/mine');
    await route('/home');
    assert.equal(await b.run("window.checkedHomeViewer === document.querySelector('.home-model iframe') && window.checkedHomeViewerLoads === 0"), true);
  }
  await click('胎压');
  assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('.tire-point'), point => point.ariaLabel)`),
    ['左前轮，240 kPa','右前轮，240 kPa','左后轮，230 kPa','右后轮，230 kPa']);
  assert.equal(await b.run(`(() => {
    const wheels = document.querySelectorAll('.tire-car .tire-wheel');
    return wheels.length === 4 && [...document.querySelectorAll('.tire-point')].every((point, i) => {
      const text = point.getBoundingClientRect(), wheel = wheels[i].getBoundingClientRect();
      return Math.abs(text.top + text.height/2 - wheel.top - wheel.height/2) < 2 &&
        (i % 2 ? text.left > wheel.left : text.right < wheel.right);
    });
  })()`), true, '四轮读数要与对应车轮对齐');
  await b.click('.tire-sheet [aria-label="设置范围"]');
  await b.click('.tire-range [aria-label="提高最低胎压"]');
  assert.equal(await b.run("document.querySelector('.pressure-field input').value"), '201');
  await b.click('dialog[open] .sheet-back');
  await match(/200–270 kPa/);
  await b.click('.tire-sheet [aria-label="设置范围"]');
  await fill('最低胎压（kPa）','270');
  assert.ok(await b.run("document.querySelector('.tire-range button[type=submit]').disabled"));
  await fill('最低胎压（kPa）','230');
  await fill('最高胎压（kPa）','240');
  await match(/均在提醒范围内/);
  await fill('最低胎压（kPa）','231');
  await fill('最高胎压（kPa）','239');
  await match(/4 个轮胎将触发提醒/);
  await click('保存范围');
  await match(/231–239 kPa/);
  for (const selector of ['.tire-point', '.tire-wheel']) {
    assert.deepEqual(await b.run(`Array.from(document.querySelectorAll('${selector}'), node => node.dataset.pressureState)`),
      ['high','high','low','low']);
  }
  assert.deepEqual(await b.run("Array.from(document.querySelectorAll('.tire-point small'), el => el.textContent)"),
    ['偏高','偏高','偏低','偏低']);
  await b.click('.tire-sheet [aria-label="设置范围"]');
  await fill('最低胎压（kPa）','235');
  await fill('最高胎压（kPa）','245');
  await click('保存范围');
  await match(/235–245 kPa/);
  assert.equal(await b.run("document.querySelectorAll('.tire-diagram .tire[data-pressure-alert]').length"), 2);
  await b.click('dialog[open] [aria-label=关闭]');
  assert.equal(await b.run("document.querySelector('.home-entries button').getAttribute('aria-description')"), '胎压异常');
  assert.equal(await b.run("getComputedStyle(document.querySelector('.home-entries button .entry-ic'), '::after').backgroundColor"), 'rgb(219, 68, 55)');
  await b.run(`(() => {
    const car = JSON.parse(localStorage.getItem('leapmore.activeVehicle'));
    const config = { climate: true, temperature: 21, fan: 2, seat: 'none', steering: false, mirrors: false, destination: null };
    const presets = [{ ...config, id: 'commute', name: '日常通勤' }, { ...config, id: 'my-trip', name: '我的旧预设' }];
    localStorage.setItem('leapmore.preparation-presets:demo:' + car, JSON.stringify({presets, selected: 'my-trip'}));
  })()`);
  await click('控制', '.home-entries button');
  await match(/一键备车/);
  assert.deepEqual(await b.run('[...document.querySelectorAll(".control-shortcuts small")].map(e => e.textContent)'), ['已上锁','已关闭','已关闭','已关闭']);
  await b.click('.control-menu [aria-label="蓝牙钥匙"]');
  await match(/感应区设置/);
  await b.click('.control-subpanel [aria-label="返回上一级"]');
  await b.click('.control-menu [aria-label="一键备车"]');
  await match(/我的旧预设/);
  await b.click('.control-subpanel [aria-label="返回上一级"]');
  await b.click('.control-menu [aria-label="预约备车"]');
  await match(/添加预约/);
  await b.click('.prep-schedules [aria-label="关闭"]');
  await b.click('.control-menu [aria-label="中控手机遥控器"]');
  await match(/模拟车机状态/);
  await b.click('.handset-sheet [aria-label="返回上一级"]');
  await match(/车辆控制/);
  assert.ok(await b.run('!!document.querySelector("dialog[open] .control-menu")'));
  await b.click('.control-menu [aria-label="关闭"]');
  await route('/control');
  await match(/一键备车/);
  assert.equal(await b.run("document.querySelectorAll('.vehicle-controls .tpms, .vehicle-controls .tire').length"), 0);
  const sentrySwitch = '[role="slider"][aria-label="哨兵模式"]';
  assert.equal(await b.run(`document.querySelector(${JSON.stringify(sentrySwitch)}).disabled`), false);
  await b.click(sentrySwitch);
  await match(/开启哨兵模式/);
  await click('取消');
  assert.equal(await b.run("document.querySelector('.appbar .ble-status').textContent.trim()"),'演示模式');
  assert.equal(await b.run("[...document.querySelectorAll('.bluetooth-key-card button')].some(b => /^(?:蓝牙)?(?:解锁|闭锁|蓝牙诊断)$/.test(b.textContent.trim()))"), false);
  const keySwitch = '[role="switch"][aria-label="蓝牙钥匙"]';
  assert.equal(await b.run(`document.querySelector(${JSON.stringify(keySwitch)}).getAttribute('aria-checked')`), 'true');
  await b.click(keySwitch);
  assert.equal(await b.run("document.querySelector('[aria-label=解闭锁方式]').disabled"), true);
  assert.equal(await b.run("document.querySelector('.bluetooth-key-warning')"), null);
  await b.click('[aria-label="感应区设置"]');
  await b.click('[aria-label="感应区"] button:nth-child(2)');
  assert.equal(await b.run("document.querySelector('[aria-label=感应区] [aria-pressed=true]').textContent"), '近');
  await b.click('dialog[open] [aria-label="关闭"]');
  await b.click(keySwitch);
  await b.click('[aria-label="解闭锁方式"]');
  assert.equal(await b.run("document.querySelectorAll('dialog[open] [role=switch]').length"), 0);
  assert.equal(await b.run("document.querySelectorAll('dialog[open] .bluetooth-key-setting small').length"), 0);
  await b.click('[aria-label="仅自动闭锁"]');
  assert.equal(await b.run("document.querySelector('dialog[open] input:checked').getAttribute('aria-label')"), '仅自动闭锁');
  await b.click('dialog[open] [aria-label="关闭"]');
  await b.click('[aria-label="感应区设置"]');
  await b.click('[aria-label="感应区"] button:last-child');
  assert.equal(await b.run("document.querySelector('[aria-label=感应区] [aria-pressed=true]').textContent"), '远');
  await b.click('dialog[open] [aria-label="关闭"]');
  await click('中控手机遥控器');
  await match(/中控手机遥控器/);
  assert.equal(await b.run('location.hash'), '#/control/remote');
  assert.equal(await b.run(`(() => {
    const rects = [...document.querySelectorAll('.handset-media-actions button')].map(button => button.getBoundingClientRect());
    return rects.length === 3 && rects.every(rect => rect.top === rects[0].top && rect.width > 44);
  })()`), true);
  await b.click('[aria-label="播放"]');
  await b.click('[aria-label="下一首"]');
  await match(/晨间漫游/);
  await click('搜索');
  await fill('媒体关键词', '微风');
  await b.click('dialog[open] .row');
  await match(/微风/);
  await b.click('[aria-label="空调模式"] button:nth-child(2)');
  assert.equal(await b.run("document.querySelector('[aria-label=空调模式] [aria-pressed=true]').textContent"), '制热');
  await b.click('[aria-label="遥控器面板"] button:nth-child(2)');
  await b.click('[aria-label="选择座椅"] button:nth-child(2)');
  await click('坐垫前调');
  assert.match(await b.run("document.querySelector('.handset-adjust output').textContent"), /51%/);
  await b.click('[aria-label="遥控器面板"] button:nth-child(3)');
  await b.click('[aria-label="左前阅读灯"]');
  assert.equal(await b.run("document.querySelector('[aria-label=左前阅读灯]').getAttribute('aria-pressed')"), 'true');
  await b.click('.appbar [aria-label="返回"]');
  await match(/一键备车/);
  assert.match(await b.run("document.querySelector('[aria-label=解闭锁方式]').textContent"), /仅自动闭锁/);
  assert.match(await b.run("document.querySelector('[aria-label=感应区设置]').textContent"), /远/);
  // 只保留真实直进直出（需 iOS 真机蓝牙证书），演示模式不再显示近场占位入口
  assert.equal(await b.run("!!document.querySelector('.proximity-controls')"), false);
  assert.equal(await b.run("[...document.querySelectorAll('.control-menu-list button')].some(e => e.textContent.includes('直进直出'))"), false);
  await route('/control/straight');
  await match(/车辆已停止/);
  await match(/演示蓝牙已连接/);
  await b.click('.appbar [aria-label="返回"]');
  await match(/一键备车/);
  await route('/control/parking');
  assert.equal(await b.run("location.hash"), '#/control');
  assert.equal(await b.run("document.querySelectorAll('dialog[open]').length"), 0);
  assert.ok(await b.run("[...document.querySelectorAll('.prepare-options button')].some(e => e.textContent === '我的旧预设')"));
  await click('冬日温暖');
  await match(/冬日温暖 · 空调 26℃ · 自动风量/);
  await click('取消');
  await click('管理预设');
  await b.click('[aria-label="编辑冬日温暖"]');
  await click('删除预设');
  await click('确认删除预设');
  await b.reload();
  await match(/一键备车/);
  assert.equal(await b.run("[...document.querySelectorAll('.prepare-options button')].some(e => e.textContent === '冬日温暖')"), false);
  await click('管理预设');
  await b.click('[aria-label="编辑日常通勤"]');
  await match(/编辑备车预设/);
  await b.click('.prep-editor [aria-label="关闭"]');
  await click('新建预设');
  assert.equal(await b.run("document.querySelectorAll('[aria-label=备车空调预设] button').length"), 4);
  await click('风挡除霜');
  assert.equal(await b.run(`document.querySelector('.prep-editor [aria-label="空气循环"] [aria-pressed="true"]').textContent`), '内循环');
  await click('外循环', '[aria-label="空气循环"] button');
  assert.equal(await b.run(`document.querySelector('.prep-editor [aria-label="空气循环"] [aria-pressed="true"]').textContent`), '外循环');
  await fill('预设名称', '测试出发');
  await b.click('.prep-editor button.row');
  await match(/附近地点/);
  await fill('搜索目的地', '图');
  await match(/上海图书馆东馆/);
  await fill('搜索目的地', '家');
  await b.click('[aria-label="选择家"]');
  await b.click('[aria-label="主驾座椅设置"]');
  await click('加热 2 档', '.choice-sheet button');
  await b.click('[aria-label="方向盘加热"]');
  await b.click('.prep-editor [aria-label="后视镜加热"]');
  assert.equal(await b.run(`document.querySelector('.prep-editor [aria-label="后视镜加热"]').getAttribute('aria-checked')`), 'true');
  await click('保存预设');
  await click('测试出发');
  await match(/测试出发 · 家、风挡除霜 · 外循环、主驾座椅加热 2 档、方向盘加热、后视镜加热/);
  await click('确认发送');
  await match(/车端已确认/);
  await wait(1000);
  await b.click('.schedule-entry button');
  await click('添加预约');
  await b.click('[aria-label="备车重复日期"] [aria-label="周一"]');
  await click('保存预约');
  await click('确认发送');
  await match(/预约备车已更新/);
  await wait(1000);
  await match(/周一/);
  assert.equal(await b.run("document.querySelector('.prep-plan-details span').textContent"), '测试出发');
  await b.click('.prep-plan-details');
  await click('删除预约');
  await click('确认发送');
  await match(/预约备车已更新/);
  await wait(1000);
  await match(/暂无预约备车/);
  await click('添加预约');
  await click('自定义', '[aria-label="预约配置方式"] button');
  assert.equal(await b.run('document.querySelectorAll("dialog[open]").length'), 1);
  await b.click('[aria-label="预设空调"]');
  assert.equal(await b.run('!!document.querySelector("input[aria-label=风量]")'), false);
  await b.click('.prep-editor [aria-label="提高目标温度"]');
  await click('使用预设', '[aria-label="预约配置方式"] button');
  await click('自定义', '[aria-label="预约配置方式"] button');
  assert.equal(await b.run('document.querySelector(".prep-editor input[aria-label=目标温度]").value'), '25');
  await click('保存预约');
  await click('确认发送');
  await match(/预约备车已更新/);
  await wait(1000);
  assert.equal(await b.run("document.querySelector('.prep-plan-details span').textContent"), '自定义备车');
  await b.click('.prep-plan-details');
  assert.equal(await b.run('document.querySelector(".prep-editor input[aria-label=目标温度]").value'), '25');
  await b.click('.prep-editor [aria-label=关闭]');
  await b.click('dialog[open] [aria-label="关闭"]');
  await route('/home');
  await route('/control');
  await click('测试出发');
  await match(/确认立即备车/);
  await click('取消');
  await route('/home');
  await b.click('[aria-label=车窗]');
  assert.deepEqual(await b.run("[...document.querySelectorAll('dialog[open] .window-bubble button')].map(el=>el.textContent)"), ['全关','微开','半开','全开']);
  await click('微开');
  await match(/确认车窗通风/);
  await click('确认发送');
  await match(/车端已确认/);
  await wait(1050);
  await b.click('[aria-label=车窗]');
  assert.equal(await b.run('document.querySelector(".window-bubble [aria-pressed=true]").textContent'), '微开');
  await click('全关'); await match(/确认关闭车窗/);
  await click('取消');
  await b.click('[aria-label=空调预设]');
  await click('极速降温');
  await match(/确认启用极速降温/);
  await click('确认发送');
  await match(/车端已确认/);
  await wait(1050);
  await match(/18℃/);
  const climateReadout = () => b.run(`(() => {
    const rect = s => document.querySelector('.home-cards ' + s).getBoundingClientRect();
    const fan = rect('.fan-btn.on'), slider = rect('.temp-popover');
    return { x: fan.left + fan.width / 2, y: fan.top + fan.height / 2,
      center: (rect('.climate').right + rect('.map-card').left) / 2,
      rail: slider.left + slider.width / 2, level: slider.top + slider.height / 2,
      grip: rect('.temp-grip').width, track: rect('.temp-travel').width,
      inside: rect('.temp-main').height, target: rect('.temp-reading').height,
      value: Number(document.querySelector('.home-cards .temp-reading').textContent) };
  })()`);
  const touchFan = (type, point) => b.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
  const assertTemperatureSent = async () => {
    for (let n = 0; n < 25 && !await b.run('!!document.querySelector("dialog[open]")'); n++) await wait(40);
    assert.equal(await b.run('!!document.querySelector("dialog[open] .confirm-sheet")'), false, '已开空调单独调温无需二次确认');
    assert.equal(await b.run('document.querySelector("dialog[open] .cmd-sheet h2")?.textContent'), '发送空调设置');
    await match(/车端已确认/);
    for (let n = 0; n < 30 && await b.run('!!document.querySelector("dialog[open]")'); n++) await wait(50);
    assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false);
  };
  const idle = await climateReadout();
  await touchFan('touchStart', { x: idle.x, y: idle.y });
  await wait(480);
  const held = await climateReadout();
  assert.ok(Math.abs(held.center - held.rail) < 1 && Math.abs(held.level - held.y) < 1);
  assert.equal(held.grip, 16);
  assert.equal(held.track, 3);
  assert.ok(held.inside < idle.inside * .8 && held.target > idle.target * 1.2);
  await touchFan('touchMove', { x: idle.x, y: idle.y - 32 });
  await wait(150);
  assert.ok((await climateReadout()).value > idle.value);
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false, '长按拖动中的温度仅供预览');
  await touchFan('touchCancel');
  await wait(250);
  assert.equal((await climateReadout()).value, idle.value);
  assert.equal(await b.run('!!document.querySelector("dialog[open], .climate[data-adjusting]")'), false);
  await touchFan('touchStart', { x: idle.x, y: idle.y });
  await wait(300);
  await touchFan('touchEnd');
  await wait(180);
  assert.equal(await b.run('!!document.querySelector("dialog[open], .climate[data-adjusting]")'), false, '长按未改变温度时松开不发送');
  await touchFan('touchStart', { x: idle.x, y: idle.y });
  await wait(300);
  await touchFan('touchMove', { x: idle.x, y: idle.y - 32 });
  await wait(80);
  const requestedTemperature = (await climateReadout()).value;
  assert.ok(requestedTemperature > idle.value);
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false);
  await touchFan('touchEnd');
  await assertTemperatureSent();
  assert.equal((await climateReadout()).value, requestedTemperature);
  await b.run('document.querySelector(".home .fan-btn").dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true}))');
  await fill('快速调节目标温度', requestedTemperature === 20 ? '21' : '20');
  assert.notEqual((await climateReadout()).value, requestedTemperature);
  await b.run('document.querySelector(".temp-popover input").dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}))');
  assert.equal((await climateReadout()).value, requestedTemperature);
  assert.equal(await b.run('!!document.querySelector("dialog[open], .climate[data-adjusting]")'), false);
  await b.click('.home .fan-btn');
  await match(/确认关闭空调/);
  await click('取消');
  await b.click('[aria-label="座椅与加热"]');
  const vent = 'dialog[open] .cabin-map button[aria-label="主驾座椅通风"]';
  assert.equal(await b.run(`document.querySelector('${vent}').textContent`), '关');
  for (const step of [1,2,3,0]) {
    await b.click(vent);
    assert.equal(await b.run('!!document.querySelector(".confirm-sheet")'), false);
    assert.equal(await b.run(`document.querySelector('${vent}').textContent`), step ? String(step) : '关');
    assert.deepEqual(await b.run(`(() => {
      const button = document.querySelector('${vent}'), svg = button.querySelector('svg');
      return [button.dataset.level, !!svg.querySelector('path[d="m3 3 18 18"]'), getComputedStyle(svg).animationName];
    })()`), [String(step), !step, step ? 'cabin-fan-turn' : 'none']);
  }
  assert.equal(await b.run('[...document.querySelectorAll("button")].some(b => b.textContent === "发送座舱设置")'), false);
  await wait(320); // Let the sheet settle after the pending-action row disappears.
  const contact = await b.run(`(() => {
    const el = document.querySelector('${vent}'); el.scrollIntoView({block:'nearest'});
    const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  assert.ok(await b.run(`document.elementFromPoint(${contact.x},${contact.y})?.closest("button") === document.querySelector('${vent}')`));
  await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [contact] });
  for (let attempt = 0; attempt < 30 && !await b.run('!!document.querySelector(".seat-level-choices")'); attempt++) await wait(80);
  await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  assert.ok(await b.run('!!document.querySelector(".seat-level-choices")'), '长按松手后应保留档位选择器');
  await click('3 档', '.seat-level-choices button');
  await click('发送座舱设置');
  await match(/确认主驾座椅通风/);
  assert.equal(await b.run('document.querySelector(".confirm-desc").textContent'), '3 档');
  await click('确认发送');
  await match(/车端已确认/);
  await wait(1050);
  assert.equal(await b.run(`document.querySelector('${vent}').textContent`), '3');
  await b.click('dialog[open] [aria-label="关闭"]');
  await route('/climate');
  assert.equal(await b.run('document.querySelector(".climate-target").textContent'), requestedTemperature + '℃');
  await fill('目标温度', '22.5');
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false);
  await click('发送空调设置');
  await assertTemperatureSent();
  assert.equal(await b.run('document.querySelector(".climate-target").textContent'), '22.5℃');
  assert.equal(await b.run('!!document.querySelector(".climate-send")'), false);
  await click('极速升温', '.climate-quick button');
  await click('发送空调设置');
  await match(/确认启用极速升温/);
  await click('取消');
  await click('极速升温', '.climate-quick button');
  await b.click('.climate-deck [aria-label=提高目标温度]');
  await b.click('.climate-page .cabin-map [aria-label=主驾座椅通风]');
  await click('发送座舱设置');
  await match(/确认发送座舱设置/);
  assert.match(await b.run('document.querySelector(".confirm-sheet .confirm-desc").textContent'), /23\.5℃.*主驾座椅通风/);
  await click('取消');
  await route('/home');
  assert.equal((await climateReadout()).value, 22.5, '取消混合调节后应保留上次发送的目标温度');
  await route('/location');
  await match(/车辆位置/);
  const marker = await b.run(`(() => {
    const map = document.querySelector('.location-map .amap-view').getBoundingClientRect();
    const button = document.querySelector('.location-map .amap-car');
    const pin = button.getBoundingClientRect(), icon = button.querySelector('svg').getBoundingClientRect();
    const center = rect => [rect.x + rect.width / 2, rect.y + rect.height / 2];
    return { width: pin.width, pin: center(pin), map: center(map), icon: center(icon) };
  })()`);
  assert.equal(marker.width, 26);
  assert.ok(marker.pin.every((value, i)=>Math.abs(value-marker.map[i])<1 && Math.abs(value-marker.icon[i])<1));
  assert.equal(await b.run(`document.querySelector('.location-page .hint').classList.contains('warn')`),false);
  await b.click('.location-page details summary');
  await click('去配置');
  await match(/Web 服务 Key/);
  await b.click('dialog [aria-label="关闭"]');
  await wait(300);
  for (const label of ['公司', '家']) {
    await b.click('[aria-label=在地图显示' + label + ']');
    await wait(90);
    assert.equal(await b.run('document.querySelector("[aria-label=在地图显示' + label + ']").getAttribute("aria-pressed")'), 'true');
  }
  const pins = await b.run(`(() => {
    const view = document.querySelector('.location-map .amap-view').getBoundingClientRect();
    return [...document.querySelectorAll('.amap-favorite')].filter(pin => {
      const box = pin.getBoundingClientRect();
      return box.left >= view.left && box.right <= view.right && box.top >= view.top && box.bottom <= view.bottom;
    }).map(pin => pin.ariaLabel);
  })()`);
  assert.ok(await b.run('[...document.querySelectorAll(".amap-favorite")].every(pin => !pin.textContent && pin.querySelector("svg") && pin.offsetWidth <= 32)'));
  assert.deepEqual(pins.sort(), ['公司', '家']);
  await b.click('.location-bar [aria-label=返回]');
  await match(/车内空调/);
  assert.equal(await b.run('document.querySelector(".home-caption")'), null);
  assert.equal(await b.run('location.hash'), '#/home');
  assert.equal(await b.run('document.querySelectorAll(".home .amap-favorite").length'), 0);
  await b.reload();
  await match(/世纪公园/);
  await route('/location');
  await match(/常用地址/);
  const visiblePlaces = () => b.run('[...document.querySelectorAll(".location-map .amap-favorite")].map(pin => pin.ariaLabel).sort()');
  assert.deepEqual(await visiblePlaces(), ['公司', '家'], '再次打开车辆位置应保留此前显示的常用地址');
  assert.deepEqual(await b.run('[...document.querySelectorAll(".favorite-tools [aria-pressed=true]")].map(button => button.ariaLabel).sort()'),
    ['在地图显示公司', '在地图显示家']);
  const assertCentered = async (selector, label) => {
    const focus = await b.run(`(() => {
      const view = document.querySelector('.location-map .amap-view');
      const pin = view.querySelector(${JSON.stringify(selector)});
      if (!pin) return null;
      return { label: pin.ariaLabel || pin.textContent, dx: parseFloat(pin.style.left) - view.clientWidth / 2,
        dy: parseFloat(pin.style.top) - view.clientHeight / 2 };
    })()`);
    assert.equal(focus?.label, label);
    assert.ok(Math.hypot(focus.dx, focus.dy) < 1, label + ' 应在地图中心');
  };
  await b.click('.favorite-focus[aria-label=在地图定位公司]');
  await assertCentered('.amap-favorite.is-focused', '公司');
  await b.click('.location-map [aria-label=跟随车辆]');
  await assertCentered('.amap-car', '车辆位置');
  assert.deepEqual(await visiblePlaces(), ['公司', '家'], '定位车辆时不应关闭常用地址标点');
  await b.click('[aria-label=在地图显示公司]');
  assert.deepEqual(await visiblePlaces(), ['家']);
  await b.click('.favorite-focus[aria-label=在地图定位公司]');
  await assertCentered('.amap-focus-pin', '公司');
  assert.equal(await b.run('document.querySelector("[aria-label=在地图显示公司]").ariaPressed'), 'false');
  await b.click('.location-map [aria-label=跟随车辆]');
  await assertCentered('.amap-car', '车辆位置');
  assert.equal(await b.run('!!document.querySelector(".amap-focus-pin,dialog[open]")'), false);
  assert.deepEqual(await visiblePlaces(), ['家']);
  await b.click('[aria-label=在地图显示家]');
  assert.equal(await b.run('document.querySelectorAll(".amap-favorite").length'), 0);
  await b.click('[aria-label=管理常用地址]');
  assert.equal(await b.run('document.querySelectorAll(".favorite-delete").length'), 3);
  await b.click('[aria-label=新增地址]');
  await match(/附近地点/);
  await fill('搜索地址','模拟车位 A');
  await click('使用输入的地址');
  await fill('名称','测试车位');
  await click('保存地址');
  await match(/模拟车位 A/);
  await click('完成');
  await b.click('.favorite-edit-row:has([aria-label=在地图显示测试车位]) [aria-label=发送导航到车机]');
  await match(/确认发送导航到车机/);
  assert.match(await b.run('document.querySelector(".confirm-sheet .confirm-desc").textContent'), /测试车位.*模拟车位 A/);
  await click('取消');
  await b.click('[aria-label=管理常用地址]');
  await b.click('[aria-label="删除测试车位"]');
  await click('删除', 'dialog button');
  assert.ok(!(await b.run('document.body.innerText')).includes('模拟车位 A'));
  await click('完成');
  // Favorite address buttons can start a return swipe without activating their action.
  for (const selector of ['.location-favorites .favorite-edit-row', '.favorite-add']) {
    await wait(320); // Let the sheet settle after the pending-action row disappears.
    const contact = await b.run(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      button.scrollIntoView({ block: 'center' });
      const { left, top, width, height } = button.getBoundingClientRect();
      return { x: Math.round(left + Math.min(48, width / 2)), y: Math.round(top + height / 2) };
    })()`);
    await b.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [contact] });
    for (const dx of [24, 64, 128]) {
      await b.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...contact, x: contact.x + dx }] });
    }
    await b.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await wait(220);
    assert.equal(await b.run('location.hash'), '#/home', `Favorite address swipe returns to home from ${selector}`);
    assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false, 'Favorite address swipe does not activate the button');
    await route('/location');
    await match(/常用地址/);
    assert.deepEqual(await visiblePlaces(), [], '关闭标点后重新进入应保持关闭');
  }
  await route('/records-source');
  await b.click('.source-opt:first-of-type');
  await route('/trips/demo-trip-0');
  const mapZoom = () => b.run("Number(document.querySelector('.amap-trip').dataset.mapZoom)");
  const originalZoom = await mapZoom();
  await b.click('[aria-label=地图设置]');
  await b.click('[aria-label=放大]');
  assert.ok(await mapZoom() > originalZoom);
  await b.click('[aria-label=回到路线]');
  await b.click('[aria-label=地图设置]');
  await b.click('[aria-label=切换底图]');
  await match(/日间/);
  await b.click('[aria-label=切换底图]');
  await match(/卫星/);
  await route('/appearance');
  if (process.env.LEAPMORE_TEST_3D === '1') {
    await match(/本地车模/,23000);
    assert.equal(await b.run('document.querySelector(".scene-picker [aria-pressed=true] [data-sky]")?.dataset.sky'), 'day', '未设置 3D 背景时默认选中日间');
    assert.equal(await b.run("document.querySelector('[aria-label=\"3D 设置\"]').getAttribute('aria-expanded')"),'true');
    assert.ok(await b.run(`(() => {
      const preview=document.querySelector('.appearance-preview').getBoundingClientRect();
      const settings=document.querySelector('.appearance-controls').getBoundingClientRect();
      window.appearanceFrame=document.querySelector('.c3d-stage iframe');
      const tip=document.querySelector('.appearance-preview .c3d-tip').getBoundingClientRect();
      // The rounded sheet overlaps the bottom of the preview by 13px.
      return settings.top - preview.top >= 190 && preview.bottom - settings.top <= 14 &&
        tip.bottom <= settings.top && window.appearanceFrame && !document.querySelector('dialog[open]');
    })()`), '浮层上方应完整显示车模操作区及手势提示');
    for (const label of ['影棚', '极光', '花海', '沙滩', '稻田', '雪地']) {
      await click(label, '[aria-label="背景"] button');
      let ready = false;
      for (let attempt=0; attempt<30 && !ready; attempt++) {
        ready = await b.run(`(() => {
          const selected=document.querySelector('.scene-picker [aria-pressed=true] [data-sky]')?.dataset.sky;
          const u=window.appearanceFrame.contentWindow.__api?.skyNode()?.material.uniforms;
          const image=u?.dayTexture.value.image;
          if(!selected || !image?.src?.endsWith('/hd-'+selected+'.webp'))return false;
          const [widthScale,heightScale,overlap]=u.panoramaSize.value;
          const horizontalPixels=image.width*2*(1-overlap)*widthScale/(2*Math.PI);
          const verticalPixels=image.height*.5*heightScale;
          const [front,rear,base,surface]=u.trackProfile.value;
          const expected=selected==='winter'?1:selected==='summer'?-1:0;
          const tracksReady=surface===expected && (!expected || (front>0 && rear>0 && base>0));
          return tracksReady && horizontalPixels>1200 && Math.abs(horizontalPixels-verticalPixels)<.1;
        })()`);
        if (!ready) await wait(140);
      }
      assert.ok(ready, label + '应使用等比例高清背景，且仅雪地与沙滩显示车辙');
    }
    await click('夜间','[aria-label="背景"] button');
    for(let attempt=0;attempt<15;attempt++){
      if(await b.run(`(() => {const node=window.appearanceFrame.contentWindow.__api?.skyNode(), u=node?.material.uniforms;
        return u?.dayOrNight?.value===1&&u.nightTexture.value.image.dataset?.source==='procedural-night';})()`)) break;
      await wait(140);
    }
    assert.equal(await b.run(`(() => {const node=window.appearanceFrame.contentWindow.__api?.skyNode(), u=node?.material.uniforms;
      const sky=u?.nightTexture?.value?.image;
      if(u?.dayOrNight?.value!==1||sky?.dataset?.source!=='procedural-night')return false;
      const pixel=sky.getContext('2d').getImageData(0,sky.height-1,1,1).data;
      const floor=getComputedStyle(document.documentElement).getPropertyValue('--night-floor').trim();
      const expected=[1,3,5].map(offset=>Number.parseInt(floor.slice(offset,offset+2),16));
      return expected.every((value,i)=>pixel[i]===value && value<60);
    })()`),true);
    await route('/home');
    await wait(600);
    assert.ok(await b.run(`(() => {
      const frame = document.querySelector('.home-model iframe');
      const bounds = frame.getBoundingClientRect();
      const camera = frame.contentWindow.viewer.camera;
      const stage = frame.contentWindow.__api.skyNode().material.uniforms.stage;
      return frame === window.appearanceFrame && Math.abs(bounds.top - document.querySelector('.hero').getBoundingClientRect().top) < 1 &&
        camera.view?.enabled && camera.view.offsetY < 0 && stage.value[0] === -1;
    })()`), '夜间背景应铺到首页顶部，车模沿用原来的取景位置');
    await route('/appearance');
    await wait(600);
    assert.equal(await b.run('window.appearanceFrame.contentWindow.viewer.camera.view?.enabled'), false, '进入外观时恢复预览镜头');
    await b.click('[aria-label=冰川蓝]');
    await match(/冰川蓝/);
    await b.click('[aria-label=自定义车漆]');
    await match(/色相/);
    assert.equal(await b.run("window.appearanceFrame===document.querySelector('.c3d-stage iframe') && !!document.querySelector('.model-orbit') && !document.querySelector('dialog[open]')"),true);
    await click('完成');
    await click('自定义车衣');
    await click('车尾', '.wrap-faces button');
    assert.match(await b.run("document.querySelector('[aria-label=自定义车衣颜色]').textContent"), /#102938/);
    await click('车头', '.wrap-faces button');
    await click('条纹');
    await b.click('[aria-label=自定义车衣颜色]');
    await fill('十六进制颜色', '#13579B');
    await click('确定', '.choice-sheet button');
    assert.match(await b.run("document.querySelector('[aria-label=自定义车衣颜色]').textContent"), /#13579B/);
    await b.click('.wrap-palette [aria-label=珊瑚红]');
    assert.equal(await b.run("document.querySelector('.wrap-adjustments').open"), false);
    await b.click('.wrap-adjustments summary');
    await match(/不透明度/);
    await fill('旋转', '45');
    await match(/45°/);
    await click('左侧', '.wrap-faces button');
    await click('渐变');
    await b.click('.wrap-palette [aria-label=冰川蓝]');
    await b.click('[aria-label=渐变结束色]');
    await fill('十六进制颜色', '#FF1122');
    await click('确定', '.choice-sheet button');
    await b.click('[aria-label="槽位 2"]');
    await click('纯色');
    await b.click('.wrap-palette [aria-label=琥珀黄]');
    await fill('缩放', '20'); await fill('不透明度', '100');
    const centerPixel = () => b.run(`(() => {
      const u = window.appearanceFrame.contentWindow.car.carPaint_CarPaintMaterial.uniforms;
      const canvas = u.haWrapTexture?.value?.image, r = u.haWrapLeftRect?.value;
      if (!canvas || !r?.[2]) return [];
      return [...canvas.getContext('2d').getImageData((r[0]+r[2]/2)*canvas.width,(1-r[1]-r[3]/2)*canvas.height,1,1).data];
    })()`);
    async function waitForPixel(accept, message) {
      const deadline = Date.now() + 6500;
      let pixel;
      do {
        pixel = await centerPixel();
        if (accept(pixel)) return;
        await wait(100);
      } while (Date.now() < deadline);
      assert.fail(message + '，实际像素 ' + pixel.join(','));
    }
    await waitForPixel(([r,g,b,a]) => r === 219 && g === 168 && b === 72 && a === 255, '上层槽位应覆盖其下的渐变');
    await fill('水平移动', '180'); await fill('垂直移动', '-60');
    await waitForPixel(([r,g,b,a]) => r > g && b > g && a > 200 && a < 230, '平移后应露出下层渐变');
    const cameraAngle = () => b.run("window.appearanceFrame.contentWindow.viewer.controls.getAzimuthalAngle()");
    const leftAngle = await cameraAngle();
    await click('右侧', '.wrap-faces button');
    // Software WebGL can take more than one frame to finish the camera turn.
    const turnDeadline = Date.now() + 6500;
    let rightAngle = await cameraAngle();
    while (Math.cos(leftAngle - rightAngle) >= -.95 && Date.now() < turnDeadline) {
      await wait(80);
      rightAngle = await cameraAngle();
    }
    assert.ok(Math.cos(leftAngle - rightAngle) < -.95, '左右车身预览应朝向相反的两侧');
    assert.equal(await b.run("document.querySelector('.wrap-clear button').disabled"), true);
    await click('车头', '.wrap-faces button');
    assert.equal(await b.run("document.querySelector('.wrap-materials [aria-pressed=true]').innerText.trim()"), '条纹');
    await match(/45°/);
    await click('清除本面');
    await click('完成');
    await click('自定义车衣');
    await click('左侧', '.wrap-faces button');
    assert.equal(await b.run("document.querySelector('.wrap-materials [aria-pressed=true]').innerText.trim()"), '渐变');
    assert.equal(await b.run("document.querySelector('.wrap-palette [aria-pressed=true]').ariaLabel"), '冰川蓝');
    await click('车顶', '.wrap-faces button');
    await click('条纹');
    await click('位置与透明度', 'summary');
    await fill('缩放','180');
    await wait(400);
    assert.ok(await b.run(`(() => {
      const car = window.appearanceFrame.contentWindow.car;
      const top = car.carPaint_CarPaintMaterial.uniforms;
      const roof = car.getObjectByName('body_m_glass_os')?.material.uniforms;
      const frontGlass = car.getObjectByName('body_m_glass')?.material.uniforms;
      return top.haWrapTopSize?.value[1] > 4.7 && roof?.haWrapTopOpacity?.value > 0 && !frontGlass?.haWrapTopOpacity;
    })()`), 'C10 车顶应完整覆盖，前挡风玻璃应保留原材质');
    await click('右侧', '.wrap-faces button');
    const uploadDecal = color => b.run(`(async () => {
      const canvas=document.createElement('canvas');
      canvas.width=8; canvas.height=4;
      canvas.getContext('2d').fillStyle=${JSON.stringify(color)};
      canvas.getContext('2d').fillRect(0,0,4,4);
      const file=new File([await new Promise(resolve=>canvas.toBlob(resolve,'image/png'))], 'decal.png', {type:'image/png'});
      const transfer=new DataTransfer(); transfer.items.add(file);
      const input=document.querySelector('.wrap-upload input'); input.files=transfer.files; input.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await uploadDecal('#215081');
    await match(/碳纤维\s+图片/);
    await b.click('[aria-label="槽位 3"]');
    await uploadDecal('#891fa2');
    await match(/碳纤维\s+图片/);
    await click('预设');
    await fill('预设名称','车顶条纹');
    await click('保存','dialog button');
    await match(/已保存「车顶条纹」/);
    await b.click('dialog[open] [aria-label=关闭]');
    await click('清除全部');
    await b.reload();
    await route('/appearance');
    await match(/本地车模/,23000);
    await click('自定义车衣');
    await click('预设');
    await match(/车顶条纹/);
    await b.click('[aria-label=应用预设车顶条纹]');
    await click('右侧', '.wrap-faces button');
    assert.equal(await b.run("document.querySelector('.wrap-materials [aria-pressed=true]').innerText.trim()"),'图片');
    await b.click('[aria-label="槽位 3"]');
    assert.equal(await b.run("document.querySelector('.wrap-materials [aria-pressed=true]').innerText.trim()"),'图片');
    assert.equal(await b.run("document.querySelector('[aria-label=\"槽位 1\"] i').style.backgroundImage !== document.querySelector('[aria-label=\"槽位 3\"] i').style.backgroundImage"), true);
    await click('车顶', '.wrap-faces button');
    assert.equal(await b.run("document.querySelector('.wrap-slider input[aria-label=缩放]').value"),'180');
    await click('左侧', '.wrap-faces button');
    assert.equal(await b.run("document.querySelector('.wrap-palette [aria-pressed=true]').ariaLabel"), '冰川蓝');
    assert.match(await b.run("document.querySelector('[aria-label=渐变结束色]').textContent"), /#FF1122/);
    await b.click('[aria-label="槽位 2"]');
    assert.deepEqual(await b.run("[...document.querySelectorAll('[aria-label=水平移动],[aria-label=垂直移动]')].map(el => el.value)"), ['180','-60']);
    await click('清除本槽');
    await b.click('[aria-label="槽位 1"]');
    assert.match(await b.run("document.querySelector('[aria-label=渐变结束色]').textContent"), /#FF1122/);
    await b.send('Emulation.setDeviceMetricsOverride',{width:320,height:568,deviceScaleFactor:1,mobile:true});
    assert.ok(await b.run("document.querySelector('.wrap-body').scrollWidth===document.querySelector('.wrap-body').clientWidth && document.querySelector('.wrap-header .btn').getBoundingClientRect().right<=innerWidth"));
    await b.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await click('预设');
    await b.click('[aria-label=删除预设车顶条纹]');
    await click('确认删除','dialog button');
    await match(/已删除「车顶条纹」/);
    await b.click('dialog[open] [aria-label=关闭]');
    await click('清除全部');
    await click('完成');
  }
  let marketUnavailable = true;
  b.on('Fetch.requestPaused', ({ requestId, request }) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith('.png')) {
      void b.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
        responseHeaders: [{ name: 'Content-Type', value: 'image/png' }], body: readFileSync(new URL('../public/assets/b10.png', import.meta.url)).toString('base64') });
      return;
    }
    if (marketUnavailable) {
      void b.send('Fetch.failRequest', { requestId, errorReason: 'InternetDisconnected' }).catch(() => {});
      return;
    }
    const payload = path.endsWith('love_car_default_header.txt') ? { carIntroduction: [] } :
      { data: path.endsWith('getByCode') ? { carType: 'demo-b10' } :
        path.endsWith('getVehicleModelSeatListV4') ? { modelList: [{ carModel: 'demo-edition', vehicleYear: 2025, vehicleModel: '测试版', vehicleSpecs: '纯电' }] } :
        path.endsWith('getVehicleProductConfigV4') ? { outColor: [{ color: '测试白', image: 'https://lpmall-dop-prod.oss-cn-hangzhou.aliyuncs.com/test.png' }] } : [] };
    void b.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Access-Control-Allow-Origin', value: '*' }, { name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(payload)).toString('base64') }).catch(() => {});
  });
  await b.send('Fetch.enable', { patterns: ['ueapp.oss-cn-hangzhou.aliyuncs.com', 'carod-center.leapmotor.cn', 'apptec.leapmotor.cn', 'www-app.leapmotor.com', 'lpmall-dop-prod.oss-cn-hangzhou.aliyuncs.com'].map(host => ({ urlPattern: 'https://' + host + '/*' })) });
  const chooseMarketOption = async (field, value) => {
    await b.click(`.market-line [aria-label="${field}"]`);
    // The local year/paint snapshot and online model catalogue settle independently.
    const selector = `dialog[open] .choice-sheet button[data-value="${value}"]:enabled`;
    const end = Date.now() + 6500;
    while (Date.now() < end) {
      if (await b.run(`!!document.querySelector(${JSON.stringify(selector)})`)) {
        await b.click(selector);
        assert.ok(await b.run(`document.querySelector('.market-line [aria-label="${field}"]').textContent.includes("${value}")`));
        return;
      }
      await wait(50);
    }
    assert.fail(`${field}缺少选项 ${value}\n` + await b.run(`[...document.querySelectorAll('.market-picker, dialog[open]')].map(el => el.innerText).join('\\n')`));
  };
  await click('仅 2D'); await click('商城选图');
  assert.ok(await b.run('!!document.querySelector(".c3d-stage img.static3d")'), '选择车漆前应保留当前外观');
  await chooseMarketOption('车型', 'C16');
  await chooseMarketOption('年款', '2026');
  await b.click('[aria-label="商城车漆"] button');
  assert.ok(await b.run(`document.querySelector('.c3d-stage img.static3d')?.src.includes('/2026_C16/')`));
  marketUnavailable = false;
  await chooseMarketOption('车型', 'B10');
  await chooseMarketOption('年款', '2025');
  await match(/测试版/);
  await click('查询商城车模'); await match(/测试白/);
  await b.send('Fetch.disable');
  await click('完成');
  await match(/B10 · 2D 车模/);
  await route('/home');
  assert.equal(await b.run("document.querySelector('.home-model')?.dataset.modelStatus"), '2d');
  await route('/energy');
  for (let i = 0; i < 50 && !await b.run('!!document.querySelector(\'[aria-label="编辑"]\')'); i++) await wait(100);
  await b.click('[aria-label="编辑"]');
  await b.click('[aria-label="删除近 6 周能耗排名"]');
  await click('添加卡片');
  await b.click('.card-library [data-card-option=rank]');
  await b.click('[aria-label="完成"]');
  await route('/operation-pin');
  await fill('设置操作密码','5566');
  await fill('确认操作密码','5566');
  await click('保存操作密码');
  await match(/已加密保存/);
  await route('/mine');
  await b.click('.settings-page a[href="#/mine/experiments"]');
  const checkIn = '[role=switch][aria-label=自动签到]';
  assert.equal(await b.run(`document.querySelector('${checkIn}').getAttribute('aria-checked')`), 'false');
  await b.click(checkIn);
  await match(/演示 · 今日已签到/);
  await b.reload();
  await match(/演示 · 今日已签到/);
  await b.click(checkIn);
  assert.equal(await b.run(`document.querySelector('${checkIn}').getAttribute('aria-checked')`), 'false');
  await b.click('.settings-back [aria-label=返回]'); await wait(190);
  await b.click('.settings-page a[href="#/mine/appearance"]');
  await match(/主题色/);
  await click('深色');
  assert.equal(await b.run('document.documentElement.dataset.theme'),'dark');
  assert.ok(await b.run(`(() => {
    const group = document.querySelector('[aria-label="主题"]');
    const [system,light,dark] = group.children;
    return Math.abs(light.offsetWidth - dark.offsetWidth) <= 1 && system.getBoundingClientRect().left >= group.getBoundingClientRect().left && dark.getBoundingClientRect().right <= group.getBoundingClientRect().right+1 &&
      dark.getAttribute('aria-pressed') === 'true' && !['切换账号', '单位与格式'].some(label => document.body.innerText.includes(label));
  })()`));
  await route('/home');
  assert.equal(await b.run('getComputedStyle(document.querySelector(".hero-actions .circ svg")).stroke'),'rgb(237, 243, 248)');
  await route('/mine/appearance');
  await click('紫色');
  const accent = () => b.run('getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()');
  assert.equal(await accent(), '#bc9cfa');
  await route('/home');
  assert.equal(await b.run('getComputedStyle(document.querySelector(".hero-actions .circ svg")).stroke'),'rgb(188, 156, 250)');
  await route('/mine/appearance');
  const systemColor = value => b.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value }] });
  await systemColor('light');
  await click('跟随系统');
  assert.equal(await b.run('document.documentElement.dataset.theme'),'light');
  assert.equal(await accent(), '#6e4bb4');
  await systemColor('dark');
  await wait(180);
  assert.equal(await b.run('document.documentElement.dataset.theme'),'dark');
  await b.reload();
  await match(/主题色/);
  assert.equal(await accent(), '#bc9cfa');
  assert.equal(await b.run('document.querySelector(".theme-swatches [aria-pressed=true]").textContent'),'紫色');
  await click('默认蓝');
  assert.equal(await accent(), '#8ac0fa');
  await click('浅色');
  assert.equal(await b.run('document.documentElement.dataset.theme'),'light');
  await systemColor('light');
  await b.click('.settings-back [aria-label="返回"]'); await wait(190);
  assert.equal(await b.run("[...document.querySelectorAll('.mine-page .logout-action')].filter(row => row.textContent === '退出登录').length"), 1);
  await click('退出登录');
  await match(/退出登录？/);
  assert.equal(await b.run("!!document.querySelector('dialog[open] .btn.danger')"), false);
  await click('取消');
  assert.equal(await b.run(`[...document.querySelectorAll('.list-row')].find(row => row.textContent.trim() === '关于 LeapMore')
    ?.nextElementSibling?.textContent.trim()`), '赞赏作者');
  await click('赞赏作者');
  assert.equal(await b.run("document.querySelector('.reward-sheet a[target=_blank]').href"), 'https://afdian.com/a/mirato');
  await b.click('.reward-wechat summary');
  assert.ok(await b.run('document.querySelector(".reward-wechat img").checkVisibility()'));
  assert.deepEqual(await b.run(`(async () => {
    const image = document.querySelector('.reward-wechat img');
    await image.decode();
    const download = document.querySelector('.reward-download');
    return [image.naturalWidth > 0, download.href === image.src, download.download];
  })()`), [true, true, 'LeapMore-微信赞赏码.png']);
  await b.click('.settings-back [aria-label=返回]'); await wait(190);
  await click('关于 LeapMore');
  const packageVersion = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
  assert.ok((await b.run('document.querySelector(".about-brand").textContent')).includes(packageVersion));
  await b.send('Emulation.setDeviceMetricsOverride', { width: 320, height: 700, deviceScaleFactor: 1, mobile: true });
  assert.ok(await b.run(`(() => {
    const links = [...document.querySelectorAll('.about-channels a')];
    return links.length === 4 && links.every(link => link.checkVisibility() && !link.closest('details'));
  })()`));
  const destinations = await b.run(`[...document.querySelectorAll('.about-sheet a')].map(link =>
    ({ href: link.href, label: link.textContent.trim(), button: link.classList.contains('btn'), fits: link.clientWidth >= link.scrollWidth }))`);
  assert.equal(destinations.length, 4);
  assert.ok(await b.run('!!document.querySelector(".about-update-actions .update-destination:disabled")'), '无公开安装包时不拼接虚假下载地址');
  assert.equal(new Set(destinations.map(link => link.href)).size, destinations.length);
  assert.ok(destinations.every(link => link.button && link.fits));
  assert.deepEqual(destinations.map(link => link.href), [
    'https://leapmore.mirato66.cloud/', 'https://github.com/MiRaToo/LeapMore/releases', 'https://gitcode.com/MiraRato/LeapMore',
    'https://pan.quark.cn/s/9e6168a73f21',
  ]);
  assert.equal(await b.run(`!!document.querySelector('.about-sheet [aria-label="首选更新源"]')`), false);
  await b.click('.about-sheet .about-license summary');
  assert.doesNotMatch(await b.run("document.querySelector('.about-license').innerText"), /版权所有/);
  assert.match(await b.run("document.querySelector('.about-sheet details[open] .about-license-text').innerText"), /GNU GENERAL PUBLIC LICENSE/);
  assert.equal(b.errors.length, 0, JSON.stringify(b.errors));
  // The iOS build exposes the same Capacitor platform name to the shared UI.
  await b.run("window.Capacitor.getPlatform = () => 'ios'");
  await route('/records-source');
  await b.click('.records-source a[href="#/background-guide"]');
  await match(/iPhone 记录方式/);
  assert.equal(await b.run("!!document.querySelector('.background-check')"), false);
  await click('连接 Home Assistant');
  await match(/HA 同步设置/);
  await route('/background-guide');
  await click('选择记录数据源');
  await match(/选择数据源/);
  for (const [name, layout] of [['三排 C16', 'three'], ['我的 C10', 'two'], ['家里的 B10', 'two']]) {
    await route('/vehicles');
    await click(name, '.vcard .name');
    await click('进入车辆');
    if (layout === 'three') {
      await b.click('[aria-label=车窗]');
      assert.deepEqual(await b.run("[...document.querySelectorAll('dialog[open] .window-bubble button')].map(el=>el.textContent)"), ['全关','微开','半开','全开']);
      await click('半开');
      await match(/确认车窗半开/);
      await click('取消');
    }
    const cabinHeights = [];
    for (const [width, height, theme] of [[320, 568, 'dark'], [390, 640, 'light'], [390, 844, 'light']]) {
      await b.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: true });
      await route('/mine/appearance');
      await click(theme === 'dark' ? '深色' : '浅色');
      await route('/climate');
      const art = await b.run(`(async () => {
        const stage = document.querySelector('.cabin-stage');
        const style = getComputedStyle(stage, '::before');
        const image = new Image();
        image.src = style.backgroundImage.slice(5, -2);
        await image.decode();
        const box = stage.getBoundingClientRect();
        const view = document.querySelector('.app-view').getBoundingClientRect();
        const header = document.querySelector('.climate-bar').getBoundingClientRect();
        const targets = [...document.querySelectorAll('.cabin-stage button, .climate-quick button')].map(b => b.getBoundingClientRect());
        const firstScreen = targets.every((r, i) => r.width >= 44 && r.height >= 44 &&
          r.top >= header.bottom && r.bottom <= view.bottom && r.left >= view.left && r.right <= view.right &&
          targets.slice(i + 1).every(t => r.right <= t.left || t.right <= r.left || r.bottom <= t.top || t.bottom <= r.top));
        const rows = [...document.querySelectorAll('.climate-deck input[type=range]')].map(input => {
          const slider = input.parentElement;
          const label = slider.previousElementSibling.getBoundingClientRect(), track = slider.getBoundingClientRect();
          return { aligned: label.right <= track.left && label.top >= track.top - 1 && label.bottom <= track.bottom + 1,
            height: slider.parentElement.getBoundingClientRect().height, x: input.getBoundingClientRect().left };
        });
        return { path: new URL(image.src).pathname, fit: style.backgroundSize, height: box.height, firstScreen, rows,
          quick: [...document.querySelectorAll('.climate-quick button')].map(el => el.textContent),
          fanControl: !!document.querySelector('.climate-deck input[aria-label="风量"]'),
          thirdRow: !!stage.querySelector('.cabin-seat[data-row="3"]'),
          error: Math.abs(box.height - box.width * image.naturalHeight / image.naturalWidth) };
      })()`);
      assert.equal(art.path, '/cabin/' + layout + '-row-' + theme + '.webp');
      assert.equal(art.fit, 'contain');
      assert.ok(art.error < 1, JSON.stringify({ layout, width, height, art }));
      assert.ok(art.firstScreen, JSON.stringify({ layout, width, height, art }));
      assert.equal(art.fanControl, name === '家里的 B10');
      assert.equal(art.rows.length, art.fanControl ? 2 : 1);
      assert.ok(art.rows.every(row => row.aligned && row.height <= 46 && Math.abs(row.x - art.rows[0].x) <= 1),
        JSON.stringify({name, width, height, rows: art.rows}));
      if (name === '我的 C10') assert.deepEqual(art.quick, ['空调', '极速降温', '极速升温', '快速除味', '风挡除霜']);
      const before = await b.run("['.climate-deck', '.climate-setting', '.climate-quick', '.cabin-stage'].map(s => document.querySelector(s).getBoundingClientRect().top)");
      await b.click('[aria-label=提高目标温度]');
      await wait(180);
      assert.deepEqual(await b.run("['.climate-deck', '.climate-setting', '.climate-quick', '.cabin-stage'].map(s => document.querySelector(s).getBoundingClientRect().top)"), before);
      assert.ok(await b.run(`(() => {
        const button = document.querySelector('.climate-send').getBoundingClientRect();
        return button.top >= 0 && button.bottom <= document.querySelector('.climate-deck').getBoundingClientRect().top &&
          [...document.querySelectorAll('.cabin-stage button')].every(el => el.getBoundingClientRect().bottom <= button.top);
      })()`));
      await b.click('[aria-label=降低目标温度]');
      if (layout === 'three') {
        assert.ok(art.thirdRow);
        assert.deepEqual(art.quick, ['空调', '极速降温', '极速升温', '快速除味', '风挡除霜']);
        if (width === 390) cabinHeights.push(art.height);
      }
    }
    if (name === '家里的 B10') {
      assert.deepEqual(await b.run("[...document.querySelectorAll('.climate-quick button')].map(b=>b.textContent)"), ['空调','制冷','制热','通风']);
      assert.ok(await b.run(`(() => {
        const rect = selector => document.querySelector(selector).getBoundingClientRect();
        const fan = rect('input[aria-label=风量]');
        return rect('input[aria-label=目标温度]').bottom <= fan.top && fan.bottom <= rect('.climate-quick').top;
      })()`));
      await click('制热', '.climate-quick button');
      assert.equal(await b.run("document.querySelector('.climate-quick button:nth-child(3)').getAttribute('aria-pressed')"), 'true');
      await fill('风量', '5');
      assert.equal(await b.run("document.querySelector('input[aria-label=风量]').getAttribute('aria-valuetext')"), '5 档');
      assert.equal(await b.run("document.querySelector('[aria-label=提高风量]').disabled"), true);
      assert.equal(await b.run("getComputedStyle(document.querySelector('.climate-send')).backgroundColor"), 'rgb(255, 255, 255)');
      await route('/control');
      assert.equal(await b.run(`!!document.querySelector(${JSON.stringify(sentrySwitch)})`), false);
      await click('管理预设');
      await click('新建预设');
      assert.deepEqual(await b.run('[...document.querySelectorAll(".prep-air-controls .climate-quick button")].map(el => el.textContent)'), ['制冷','制热','通风']);
      await click('制热', '.prep-air-controls button');
      await fill('风量', '4');
      assert.equal(await b.run("document.querySelector('input[aria-label=风量]').getAttribute('aria-valuetext')"), '4 档');
      await b.click('.prep-editor [aria-label=关闭]');
    }
    if (layout === 'three') {
      assert.ok(cabinHeights[0] < cabinHeights[1], JSON.stringify(cabinHeights));
      await click('快速除味', '.climate-quick button');
      assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false);
      await click('发送空调设置');
      await match(/启用快速除味/);
      await click('取消');
    }
    await b.send('Emulation.setDeviceMetricsOverride', {width:320, height:568, deviceScaleFactor:1, mobile:true});
    await route('/climate');
    await click('预约备车'); await click('添加预约'); await click('自定义', '[aria-label="预约配置方式"] button');
    assert.equal(await b.run('!!document.querySelector(".prep-editor .cabin-map")'), false);
    await b.click('[aria-label="主驾座椅设置"]');
    await click('加热 1 档', '.choice-sheet button');
    if (layout === 'three') {
      await b.click('[aria-label="副驾座椅设置"]'); await click('通风 2 档', '.choice-sheet button');
      await b.click('[aria-label="三排左侧座椅设置"]');
      assert.deepEqual(await b.run('[...document.querySelectorAll(".choice-row")].map(b => b.textContent)'), ['跳过', '加热 1 档', '加热 2 档', '加热 3 档']);
      await click('加热 3 档', '.choice-sheet button');
      await click('保存预约'); await click('确认发送'); await match(/预约备车已更新/); await wait(1000);
      await b.click('.prep-plan-details');
      for (const [label, reading] of [['主驾','加热 1 档'], ['副驾','通风 2 档'], ['三排左侧','加热 3 档']]) {
        assert.equal(await b.run(`document.querySelector('[aria-label="${label}座椅设置"]').textContent`), reading);
      }
    }
    await b.click('.prep-editor [aria-label=关闭]'); await b.click('.prep-schedules [aria-label=关闭]');
  }
  await route('/vehicle-manage');
  assert.equal(await b.run("document.querySelectorAll('.manage-vehicles .vcard .meta').length"), 0);
  assert.equal(await b.run("document.querySelectorAll('.vehicle-grants small').length"), 4);
  await b.click('.vcard:last-of-type');
  await route('/control');
  assert.equal(await b.run(`!!document.querySelector(${JSON.stringify(sentrySwitch)})`), false);
  await route('/home');
  assert.equal(await b.run("!!document.querySelector('.hero-actions [aria-label=车窗]')"), false);
  console.log('控车弹层、空调预设、常用地址导航、路线地图、车型、能源卡片、操作密码、主题和关于页通过。');
} finally {
  await b.close();
}
