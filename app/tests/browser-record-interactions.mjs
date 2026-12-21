import { browser, wait } from './cdp.mjs';
import assert from 'node:assert/strict';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b = await browser('about:blank', 390, 844);
const route = async path => { await b.run('location.hash=' + JSON.stringify(path)); await wait(200); };
const touch = (type, point) => b.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
async function swipe(from, to, beforeEnd) {
  await touch('touchStart', from);
  for (const fraction of [.25, .5, .75, 1]) {
    await touch('touchMove', { x: from.x + (to.x - from.x) * fraction, y: from.y + (to.y - from.y) * fraction });
    await wait(25);
  }
  if (beforeEnd) await beforeEnd();
  await touch('touchEnd');
}

async function until(expression) {
  for (let i = 0; i < 60; i++) {
    if (await b.run(expression)) return;
    await wait(75);
  }
  assert.fail(expression);
}
const expectRoute = async path => {
  await until(`location.hash === ${JSON.stringify('#' + path)}`);
  await wait(100);
};
const appBack = () => b.click('.appbar [data-page-back]');

try {
  await b.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
  await b.navigate(app);
  for (let i = 0; i < 50 && !await b.run('!!document.querySelector(".app-view")'); i++) await wait(100);
  await b.run(`localStorage.setItem('leapmore.mode', '"demo"'); localStorage.setItem('leapmore.activeVehicle', '"demo-c10"');
    localStorage.setItem('leapmore.recordPeriod', '"days"');`);
  await b.reload();
  await route('/home');
  assert.equal(await b.run("JSON.parse(localStorage.getItem('leapmore.recordPeriod'))"), 'week');
  const tabDrag = async (direction, expected, beforeEnd) => {
    const y = await b.run(`(() => {
      if (!location.hash.startsWith('#/records')) return 12;
      const { top, bottom } = document.querySelector('.records-page').getBoundingClientRect();
      for (let y = Math.ceil(top + 8); y < Math.min(bottom, innerHeight - 80); y += 8) {
        const item = document.elementFromPoint(${direction === 'left' ? 298 : 92}, y);
        if (item?.closest('.records-page') && !item.closest('button, input, .amap-view, .sample-timeline')) return y;
      }
      throw Error('No record content swipe target');
    })()`);
    const left = { x: 92, y }, right = { x: 298, y };
    await swipe(direction === 'left' ? right : left, direction === 'left' ? left : right, beforeEnd);
    await until('!document.querySelector(".app-screen.tab-swipe-active")');
    assert.equal(await b.run('location.hash'), '#' + expected, `Root swipe chain: ${direction} to ${expected}`);
  };
  for (const [source, direction, destination, panel] of [
    ['charges', 'right', 'trips', 0],
    ['trips', 'left', 'charges', 1],
  ]) {
    await route('/records?tab=' + source);
    await b.reload();
    await tabDrag(direction, '/records?tab=' + destination, async () => {
      assert.equal(await b.run('location.hash'), '#/records?tab=' + source);
      const [current, preview, selection] = await b.run(`(() => {
        const root = document.querySelector('.app-screen');
        const preview = root.querySelector('.tab-swipe-snapshot');
        return [
          parseFloat(root.querySelector(':scope > .app-view').style.translate),
          preview ? parseFloat(preview.style.translate) : null,
          preview?.querySelector('.record-panel')?.getAttribute('aria-labelledby'),
        ];
      })()`);
      assert.equal(selection, 'record-tab-' + panel, `First ${source}-to-${destination} swipe reveals the destination before release`);
      assert.equal(current, direction === 'right' ? 206 : -206, 'The current records page travels the full drag distance');
      assert.equal(Math.abs(current - preview), 390, 'Both pages move together one viewport apart');
    });
    assert.equal(await b.run('!!document.querySelector(".tab-swipe-snapshot")'), false, 'A committed records swipe removes the preview');
  }
  await b.reload();
  await route('/home');
  const beforeTabSwipes = await b.run('history.length');
  await tabDrag('right', '/home');
  await tabDrag('left', '/records', async () => {
    assert.equal(await b.run('location.hash'), '#/home');
    assert.match(await b.run(`document.querySelector('.app-screen > .app-view').style.translate`), /^-[1-9]/, 'An unvisited tab follows the finger before routing');
    assert.equal(await b.run('!!document.querySelector(".tab-swipe-snapshot")'), false);
    const indicatorRatio = await b.run(`(() => {
      const lens = document.querySelector('.tab-indicator').getBoundingClientRect();
      const first = document.querySelector('.tabbar button').getBoundingClientRect();
      return (lens.left + lens.width / 2 - first.left - first.width / 2) / first.width;
    })()`);
    assert.ok(indicatorRatio > .4 && indicatorRatio < .7, 'The bottom indicator follows the page swipe before route commit');
  });
  const recordTransition = async (direction, expected) => {
    await tabDrag(direction, expected, async () => {
      await b.run(`(() => {
        window.recordSwipeAnimations = [];
        const animate = Element.prototype.animate;
        window.restoreRecordAnimation = () => { Element.prototype.animate = animate; };
        Element.prototype.animate = function (frames, options) {
          if (this.matches('.app-screen > .app-view, .tab-swipe-snapshot') && frames.every(frame => frame.translate)) {
            window.recordSwipeAnimations.push(frames.map(frame => parseFloat(frame.translate)));
          }
          return animate.call(this, frames, options);
        };
      })()`);
    });
    const transitions = await b.run('restoreRecordAnimation(); recordSwipeAnimations');
    const sign = direction === 'left' ? -1 : 1;
    assert.equal(transitions.some(([from, to]) => sign * from > 0 && sign * to <= 0), false,
      'A committed records swipe never sends the outgoing viewport back to center');
    assert.ok(transitions.some(([from, to]) => sign * from > 0 && sign * to > sign * from)
      && transitions.some(([from, to]) => sign * from < 0 && to === 0),
    'Outgoing and incoming records pages slide in the same direction');
  };
  await recordTransition('left', '/records?tab=charges');
  for (const path of ['/energy', '/mine', '/mine']) await tabDrag('left', path);
  await tabDrag('right', '/energy', async () => {
    assert.equal(await b.run('location.hash'), '#/mine');
    assert.equal(await b.run(`document.querySelector('.tab-swipe-snapshot .appbar .title')?.textContent`), '统计', 'A visited neighboring tab is previewed before routing');
  });
  await swipe({x:135,y:12}, {x:166,y:12});
  await wait(250);
  assert.equal(await b.run('location.hash'), '#/energy', 'A short tab drag rolls back');
  assert.equal(await b.run('!!document.querySelector(".tab-swipe-snapshot")'), false);
  assert.equal(await b.run(`document.querySelector('.app-screen > .tabbar').style.getPropertyValue('--nav-swipe-position')`), '', 'A cancelled swipe releases the bottom indicator');
  await tabDrag('right', '/records?tab=charges');
  await tabDrag('right', '/records?tab=trips', async () => {
    assert.ok(await b.run('!!document.querySelector(".tab-swipe-snapshot")'), 'Charging previews the previously visited Trips page before returning');
  });
  await tabDrag('right', '/home');
  assert.equal(await b.run('history.length'), beforeTabSwipes, 'Root swipe chain does not add history entries');
  await route('/records?tab=charges');
  await b.reload();
  await route('/records?tab=charges');
  await recordTransition('right', '/records?tab=trips');
  await route('/home');
  const refreshPoint = await b.run(`(() => {
    const button = document.querySelector('.hero-refresh');
    window.refreshClicks = 0;
    button.addEventListener('click', () => window.refreshClicks++);
    const r = button.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await swipe(refreshPoint, { x: refreshPoint.x - 150, y: refreshPoint.y });
  await wait(200);
  assert.equal(await b.run('location.hash'), '#/records', 'A horizontal drag starting on the vehicle refresh button switches pages');
  assert.equal(await b.run('window.refreshClicks'), 0, 'A swipe does not activate the button it started on');
  await route('/mine');
  const claimedMove = await b.run(`(() => {
    const target = document.querySelector('.settings-page');
    const fire = (type, clientX) => {
      const point = new Touch({ identifier: 7, target, clientX, clientY: 180 });
      return target.dispatchEvent(new TouchEvent(type, { bubbles: true, cancelable: true,
        touches: type === 'touchend' ? [] : [point], changedTouches: [point] }));
    };
    fire('touchstart', 100);
    target.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerType: 'touch' }));
    const claimed = !fire('touchmove', 170);
    fire('touchend', 245);
    return claimed;
  })()`);
  assert.equal(claimedMove, true, 'Horizontal touchmove is claimed even when the pointer stream is cancelled');
  await wait(200);
  assert.equal(await b.run('location.hash'), '#/energy', 'A complete touch swipe survives pointer cancellation');
  await route('/mine');
  const clickLabel = label => b.run(`[...document.querySelectorAll('button,a')].find(button => button.textContent.trim() === ${JSON.stringify(label)}).click()`);
  await clickLabel('隐私与免责声明');
  await wait(280);
  assert.equal(await b.run('location.hash'), '#/mine/privacy');
  assert.equal(await b.run('document.querySelector(".settings-title").textContent'), '隐私与免责声明');
  const privacy = await b.run('document.querySelector(".privacy-page").innerText');
  assert.match(privacy, /自愿使用.*车辆实际状态/);
  assert.match(privacy, /开发者不承担责任.*未核实车况.*相应责任/);
  assert.match(privacy, /隐私说明[\s\S]+保存在本机/);
  assert.doesNotMatch(privacy, /OpenStreetMap|在法律允许的范围内|无过错时|诊断导出|地图与地址/);
  await b.click('.settings-back [data-page-back]'); await wait(230);
  await clickLabel('演示情景'); await wait(280);
  const handleY = await b.run(`(() => { const r = document.querySelector('.sheet-swipe-handle').getBoundingClientRect(); return r.top + r.height / 2; })()`);
  await swipe({x:195,y:handleY}, {x:195,y:handleY + 18});
  await wait(230);
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), true, 'A short drag leaves the opt-in sheet open');
  await b.run(`(() => {
    const animate = Element.prototype.animate;
    window.sheetReturnedBeforeClose = false;
    window.restoreSheetAnimation = () => { Element.prototype.animate = animate; };
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.sheet') && parseFloat(frames.at(-1).translate?.split(' ').at(-1)) > 0) {
        const cancel = animation.cancel.bind(animation);
        animation.cancel = () => {
          cancel();
          if (this.closest('dialog[open]') && this.getBoundingClientRect().top < innerHeight) window.sheetReturnedBeforeClose = true;
        };
      }
      return animation;
    };
  })()`);
  await swipe({x:195,y:handleY}, {x:195,y:handleY + 115}, async () => {
    assert.match(await b.run('document.querySelector("dialog[open] .sheet").style.translate'), /^0(?:px)? [1-9]/, 'The sheet follows the handle while dragging');
  });
  await wait(250);
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false, 'A downward handle drag dismisses only the sheet');
  assert.equal(await b.run('location.hash'), '#/mine');
  await clickLabel('退出登录');
  await wait(280);
  assert.equal(await b.run('document.activeElement === document.querySelector("dialog[open] .sheet")'), true, 'Opening a confirmation keeps focus off the actions');
  await b.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await b.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  assert.equal(await b.run('document.activeElement.textContent.trim()'), '取消', 'Keyboard focus reaches the safe action first');
  await b.run(`document.querySelector('dialog[open] .sheet').insertAdjacentHTML('beforeend','<div data-scroll-fixture style="height:900px"></div>')`);
  await b.run(`document.querySelector('dialog[open] .sheet').scrollTop = 100`);
  const scrolledY = await b.run(`document.querySelector('dialog[open] .sheet').getBoundingClientRect().top + 120`);
  await swipe({x:195,y:scrolledY}, {x:195,y:scrolledY + 85});
  assert.equal(await b.run(`!!document.querySelector('dialog[open]') && document.querySelector('dialog[open] .sheet').scrollTop < 100`), true,
    'Dragging down from scrolled sheet content scrolls before dismissing');
  await b.run(`[...document.querySelectorAll('dialog[open] button')].find(button => button.textContent.trim() === '取消').click()`);
  await clickLabel('退出登录');
  await wait(280);
  const logoutY = await b.run(`(() => { const r = document.querySelector('dialog[open] .sheet h2').getBoundingClientRect(); return r.top + r.height / 2; })()`);
  await swipe({x:195,y:logoutY}, {x:195,y:logoutY + 115}, async () => {
    assert.match(await b.run('document.querySelector("dialog[open] .sheet").style.translate'), /^0(?:px)? [1-9]/, 'The sheet follows a drag started in its content');
  });
  await wait(250);
  assert.equal(await b.run('restoreSheetAnimation(); sheetReturnedBeforeClose'), false, 'The sheet never flashes back before closing');
  assert.equal(await b.run('!!document.querySelector("dialog[open]")'), false, 'A confirmation swipe takes the cancel action, not logout');
  assert.equal(await b.run('location.hash'), '#/mine');
  await route('/home');
  await b.run(`document.querySelector('.hero-title .name-btn').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  assert.equal(await b.run(`getComputedStyle(document.querySelector('input[aria-label="车辆昵称"]')).userSelect`), 'text');
  await b.run('document.activeElement.blur()');
  await route('/records-source');
  assert.equal(await b.run("document.querySelector('.source-opt.on b')?.textContent"), '关闭记录');
  await b.click('.source-opt:first-of-type');
  await route('/energy');
  for (let i = 0; i < 50 && !await b.run('!!document.querySelector("[data-energy-card]")'); i++) await wait(100);
  assert.deepEqual(await b.run('[...document.querySelectorAll("[data-energy-card]")].map(card => card.dataset.energyCard)'),
    ['monthKm','weekKm','efficiency','rank','trend','totalDays','totalKm','totalKwh','breakdown','cost']);
  assert.equal(await b.run('document.querySelectorAll(".compact-metric .metric-label .stat-icon svg").length'), 6);
  assert.equal(await b.run('getComputedStyle(document.body).userSelect'), 'none');
  const metricPoint = await b.run(`(() => {
    const r = document.querySelector('[data-energy-card=weekKm] .metric-label').getBoundingClientRect();
    return { x: r.left + 30, y: r.top + r.height / 2 };
  })()`);
  await touch('touchStart', metricPoint);
  await wait(650);
  assert.equal(await b.run('getSelection().toString()'), '');
  await touch('touchEnd');
  await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `{
    const animate = Element.prototype.animate;
    window.dataMotionLog = [];
    Element.prototype.animate = function (frames, options) {
      if (this.matches('[data-grow],[data-trace],.dm-glyph')) {
        window.dataMotionLog.push([this.closest('[data-energy-card]')?.dataset.energyCard ??
          (this.closest('.period-summary') ? 'summary' : ''), options.duration]);
      }
      return animate.call(this, frames, options);
    };
  }` });
  await b.run(`localStorage.setItem('leapmore.energyCards', JSON.stringify({'demo-c10':['stats','rank','trend','breakdown']}))`);
  await b.reload();
  await route('/energy');
  assert.equal(await b.run("JSON.parse(localStorage.getItem('leapmore.theme'))"), 'system');
  assert.equal(await b.run("JSON.parse(localStorage.getItem('leapmore.source'))"), 'phone');
  await b.run('document.querySelector(".trend-card").scrollIntoView({block:"center"})');
  await until('dataMotionLog.some(([card, ms]) => card === "trend" && ms === 310)');
  await until('dataMotionLog.some(([card, ms]) => card === "trend" && ms === 177)');
  await b.run('window.dataMotionLog = []');
  await b.click('.trend-card .series-chips button:nth-child(2)');
  await until('dataMotionLog.some(([card, ms]) => card === "trend" && ms === 360)');
  await until('dataMotionLog.some(([card, ms]) => card === "trend" && ms === 310)');
  await b.click('.trend-card .chart-style');
  await until('dataMotionLog.some(([card, ms]) => card === "trend" && ms === 330)');
  await b.click('.trend-card .chart-style');
  await b.click('.trend-card .series-chips button:first-child');
  await b.run('document.querySelector(".app-view").scrollTop = 0');
  await b.click('[aria-label="编辑"]');
  const order = () => b.run('[...document.querySelectorAll(".energy-card")].map(card => card.dataset.energyCard)');
  const beforeOrder = await order();
  assert.deepEqual(beforeOrder, ['weekKm', 'efficiency', 'rank', 'totalDays', 'totalKm', 'totalKwh', 'monthKm', 'trend', 'breakdown', 'cost']);
  assert.ok(await b.run(`(() => {
    const grid = document.querySelector('.energy-grid');
    const gap = parseFloat(getComputedStyle(grid).columnGap);
    const tiles = [...grid.children].slice(0,3).map(el => el.getBoundingClientRect());
    return tiles.every(tile => tile.top === tiles[0].top && Math.abs(3 * tile.width + 2 * gap - grid.clientWidth) < 1);
  })()`));
  const cardPoint = key => b.run(`(() => {
    const rect = document.querySelector('[data-energy-card="${key}"]').getBoundingClientRect();
    return { x: rect.left + 36, y: rect.top + 46 };
  })()`);
  const rankPoint = await cardPoint('rank');
  await swipe(rankPoint, { x:rankPoint.x, y:rankPoint.y - 140 });
  await wait(120);
  assert.ok(await b.run('document.querySelector(".app-view").scrollTop > 50'));
  assert.deepEqual(await order(), beforeOrder);
  // Wait for the compositor's fling to settle before resetting the scroll offset.
  await b.run(`new Promise(resolve => {
    const view = document.querySelector('.app-view');
    let previous = view.scrollTop, stable = 0;
    const tick = () => {
      stable = previous === view.scrollTop ? stable + 1 : 0;
      previous = view.scrollTop;
      if (stable < 5) requestAnimationFrame(tick);
      else { view.scrollTo({ top: 0, behavior: 'instant' }); resolve(); }
    };
    requestAnimationFrame(tick);
  })`);
  await until('document.querySelector(".app-view").scrollTop < 1');
  const fromCard = await cardPoint('weekKm'), toCard = await cardPoint('rank');
  await touch('touchStart', fromCard);
  await until('!!document.querySelector("[data-energy-card=weekKm][data-dragging]")');
  await touch('touchMove', toCard);
  await touch('touchEnd');
  assert.deepEqual((await order()).slice(0, 3), ['efficiency', 'rank', 'weekKm']);
  await b.run(`document.querySelector('[data-energy-card=cost] h3').scrollIntoView({block:'center'})`);
  const costPoint = await b.run(`(() => {
    const r = document.querySelector('[data-energy-card=cost] h3').getBoundingClientRect();
    return {x:r.left + 12, y:r.top + r.height / 2};
  })()`);
  await touch('touchStart', costPoint);
  await until('!!document.querySelector("[data-energy-card=cost][data-dragging]")');
  const aboveCost = await b.run(`(() => {
    const r = document.querySelector('[data-energy-card=breakdown]').getBoundingClientRect();
    return {x:r.left + 25, y:r.bottom - 10};
  })()`);
  await touch('touchMove', aboveCost);
  await touch('touchEnd');
  assert.equal((await order()).at(-2), 'cost');
  await b.click('[aria-label="完成"]');
  await b.reload();
  await wait(250);
  assert.equal((await order()).at(-2), 'cost');
  await b.click('[aria-label="编辑"]');
  await b.click('[aria-label="删除充电费用估算"]');
  await b.reload();
  await wait(250);
  assert.ok(!(await order()).includes('cost'));
  await route('/records?tab=cost');
  assert.ok(await b.run('!!document.querySelector("dialog[open] #expense-statistics")'));
  await b.click('dialog[open] [aria-label=关闭]');
  assert.ok(!(await order()).includes('cost'));
  await b.click('[aria-label="编辑"]');
  await b.click('.card-edit-toolbar button'); await until('!!document.querySelector(".card-library")');
  const groupTab = index => b.click('[aria-label="卡片类别"] button:nth-child(' + index + ')');
  await groupTab(3);
  await b.click('[data-card-option=cost]'); await until('!document.querySelector(".card-library")');
  assert.equal((await order()).at(-1), 'cost');
  const addedMetrics = ['dayKm','dayKwh','weekRangeAchievement','monthKmSmall','monthKwh','sinceChargeKm','sinceChargeKwh','dayKmWide','dayKwhWide','weekKmWide','weekKwhWide','monthKwhWide'];
  await b.click('.card-edit-toolbar button'); await until('!!document.querySelector(".card-library")');
  assert.deepEqual(await b.run("[...document.querySelectorAll('[aria-label=卡片类别] button')].map(e => e.textContent)"),
    ['小号 1×1','横向 1×3','图表与明细']);
  await groupTab(2);
  assert.deepEqual(await b.run("[...document.querySelectorAll('[data-card-option]')].map(e => e.dataset.cardOption)"),
    ['dayKmWide','dayKwhWide','weekKmWide','weekKwhWide','monthKm','monthKwhWide']);
  assert.equal(await b.run("document.querySelector('[data-card-option=monthKm]').disabled"), true);
  for (const key of [...addedMetrics, 'composition']) {
    await groupTab(key === 'composition' ? 3 : key.endsWith('Wide') ? 2 : 1);
    await b.click('[data-card-option=' + key + ']'); await until('!document.querySelector(".card-library")');
    assert.equal((await order()).at(-1), key);
    if (key !== 'composition') { await b.click('.card-edit-toolbar button'); await until('!!document.querySelector(".card-library")'); }
  }
  await b.click('[aria-label="完成"]');
  await b.reload();
  await route('/energy');
  const card = '[data-energy-card=composition]';
  assert.equal(await b.run(`document.querySelector('${card} input[type=date]')`), null);
  const reading = key => b.run(`parseFloat(document.querySelector('[data-energy-card="${key}"] strong').textContent.replaceAll(',', ''))`);
  for (const [key, unit] of [['sinceChargeKm', 'km'], ['sinceChargeKwh', 'kWh']]) {
    assert.ok(await b.run(`document.querySelector('[data-energy-card="${key}"]').classList.contains('compact-metric')
      && document.querySelector('[data-energy-card="${key}"] .energy-unit').textContent.includes('${unit}')`));
    assert.ok(await b.run(`(() => {
      const card = document.querySelector('[data-energy-card="${key}"]');
      return card.querySelector('strong').textContent !== '—' ||
        /暂无已完成充电|缺少里程数据|缺少能耗数据/.test(card.querySelector('.stat-foot span')?.textContent ?? '');
    })()`));
  }
  assert.ok(await b.run(`(() => {
    const el = document.querySelector('[data-energy-card=weekRangeAchievement]');
    return el.classList.contains('compact-metric') && /本周续航达成率/.test(el.textContent) &&
      (/段行程/.test(el.textContent) ? Number.isFinite(parseFloat(el.querySelector('strong').textContent)) : /暂无可比行程/.test(el.textContent));
  })()`));
  for (const [small, wide] of [['dayKm','dayKmWide'],['dayKwh','dayKwhWide'],['weekKm','weekKmWide'],['monthKmSmall','monthKm'],['monthKwh','monthKwhWide']]) {
    assert.equal(await reading(small), await reading(wide));
    assert.ok(await b.run(`document.querySelector('[data-energy-card="${small}"]').classList.contains('compact-metric')
      && !document.querySelector('[data-energy-card="${wide}"]').classList.contains('compact-metric')`));
  }
  for (const [index, wide] of ['dayKwhWide','weekKwhWide','monthKwhWide'].entries()) {
    await b.click(card + ' [aria-label=能耗构成周期] button:nth-child(' + (index + 1) + ')');
    assert.equal(await b.run(`parseFloat(document.querySelector('${card} h3 + .composition-total').textContent)`), await reading(wide));
  }
  const monthReading = await reading('monthKwhWide');
  await b.click('[aria-label="时间范围"] button:nth-child(2)');
  assert.equal(await reading('monthKwhWide'), monthReading);
  assert.ok(await b.run("document.querySelector('[data-energy-card=monthKwhWide] svg rect') !== null"));
  await b.click('[aria-label="编辑"]');
  await b.click('[aria-label="删除行驶能耗构成"]');
  assert.ok((await order()).includes('breakdown'));
  assert.ok(!(await order()).includes('composition'));
  for (const key of addedMetrics) await b.click('[data-energy-card=' + key + '] .card-del');
  await b.click('[aria-label="完成"]');
  await b.click('[aria-label="时间范围"] button:nth-child(2)');
  await b.click('[aria-label="切换为折线图"]');
  assert.ok(await b.run('!!document.querySelector("[aria-label=切换为柱状图]")'));
  await b.click('[aria-label="趋势指标"] button:nth-child(2)');
  await b.click('[aria-label="费用统计范围"] button:nth-child(3)');
  await b.run(`document.querySelector('.trend-card .energy-plot').dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowLeft',bubbles:true}));
    document.querySelector('.app-view').scrollTop=220;`);
  await wait(50);
  const energyView = () => b.run(`({
    options: [...document.querySelectorAll('.energy-screen [aria-pressed="true"]')].map(option => option.textContent.trim()),
    top: document.querySelector('.app-view').scrollTop,
    reading: document.querySelector('#energy-day-reading').textContent
  })`);
  const energyBefore = await energyView();
  assert.deepEqual(energyBefore.options, ['上月', '耗电', '90 天']);
  assert.ok(energyBefore.top > 0);
  await until('document.querySelector(".trend-card .plot-series").getAnimations({subtree:true}).length === 0');
  await b.run('window.dataMotionLog = []');
  await route('/home');
  assert.equal(await b.run("document.querySelector('.energy-screen').hidden"), true);
  await route('/energy');
  assert.deepEqual(await energyView(), energyBefore);
  assert.deepEqual(await b.run('dataMotionLog.filter(([card, ms]) => card === "trend" && ms === 330)'), []);
  await route('/home');
  assert.ok(await b.run(`(() => {
    const color = selector => getComputedStyle(document.querySelector(selector)).color;
    return color('.temp-target') === color('.map-time') && color('.temp-main') !== color('.temp-target');
  })()`));
  await route('/climate');
  assert.ok(await b.run(`(() => {
    const target = document.querySelector('.climate-target');
    const inside = document.querySelector('.climate-inside');
    const slider = document.querySelector('.climate-slider input');
    return parseFloat(getComputedStyle(target).fontSize) < parseFloat(getComputedStyle(inside).fontSize) &&
      inside.getBoundingClientRect().bottom < target.getBoundingClientRect().top && slider.step === '0.5' &&
      !document.querySelector('.climate-deck details');
  })()`));
  await route('/records');
  assert.equal(await b.run("document.querySelector('[aria-label=行程显示] [aria-pressed=true]').ariaLabel"),'列表');
  const period = async (kind, text) => {
    await b.click('.record-range-toggle');
    await b.run(`[...document.querySelectorAll('[aria-label=${kind}时间范围] button')].find(el=>el.textContent===${JSON.stringify(text)}).click()`);
  };
  assert.equal(await b.run("document.querySelector('.records-actions .record-range-toggle').getAttribute('aria-expanded')"),'false');
  await b.click('#record-tab-1');
  for (let i = 0; i < 40 && !await b.run("document.querySelector('#record-tab-1')?.getAttribute('aria-selected') === 'true'"); i++) await wait(50);
  assert.ok(await b.run(`(() => {
    const charge = document.querySelector('#record-tab-1'), trip = document.querySelector('#record-tab-0');
    return charge.getAttribute('aria-selected') === 'true' && parseFloat(getComputedStyle(charge).fontSize) > parseFloat(getComputedStyle(trip).fontSize) &&
      location.hash.includes('tab=charges') && !!document.querySelector('.record-list-heading [aria-label="充电显示"]');
  })()`));
  await b.run("document.querySelector('#record-tab-1').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))");
  assert.equal(await b.run("document.activeElement.id"),'record-tab-0');
  await b.click('.record-range-toggle');
  assert.deepEqual(await b.run("[...document.querySelectorAll('[aria-label=行程时间范围] button')].map(button=>button.textContent)"), ['最近一次','本周','本月','全部']);
  assert.equal(await b.run("document.querySelector('[aria-label=行程时间范围] [aria-pressed=true]').textContent"), '本周');
  await b.click('.record-range-toggle');
  await period('行程','最近一次');
  assert.ok(await b.run("!!document.querySelector('.record-meta time') && !document.querySelector('.record-list-heading')"));
  assert.equal(await b.run("document.querySelectorAll('.amap-trip .amap-route').length"),1);
  assert.ok(await b.run('!!document.querySelector(".record-stack[data-active=data]") && !document.querySelector(".sample-card")'));
  await b.click('.record-face-switch');
  await b.click('.sample-switch [aria-label=电量]');
  assert.equal(await b.run("document.querySelectorAll('.sample-lane[data-series=soc] .sample-curves').length"),1);
  await b.click('.sample-switch [aria-label=车速]');
  assert.equal(await b.run("document.querySelectorAll('.trip-row,.amap-bar').length"),0);
  assert.equal(await b.run("document.querySelector('.range-menu')"),null);
  await b.click('.sample-switch [aria-label=电池温度]');
  assert.ok(await b.run("!!document.querySelector('.sample-lane[data-series=temp] .sample-curves')"));
  assert.equal(await b.run("document.querySelector('.trip-metrics-extra').getBoundingClientRect().height"), 0);
  assert.ok(await b.run("!!document.querySelector('.record-face:not([hidden]) .sample-card') && !!document.querySelector('.record-face[hidden] .trip-info')"));
  await b.run("document.querySelector('.sample-timeline').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}))");
  assert.match(await b.run("document.querySelector('.sample-timeline').getAttribute('aria-valuetext')"), /电池温度 15\.5 °C/);
  assert.equal(await b.run("document.querySelectorAll('.sample-lane .chart-svg').length"), 1);
  await b.click('.record-face-switch'); await wait(260);
  assert.ok(await b.run("!!document.querySelector('.record-face:not([hidden]) .trip-info') && !!document.querySelector('.record-face[hidden] .sample-card')"));
  assert.ok(await b.run("document.querySelector('.trip-info').lastElementChild.matches('.trip-metrics-handle') && !document.querySelector('.trip-metrics-handle svg')"));
  assert.ok(await b.run(`(() => {
    const [from, to] = document.querySelectorAll('.trip-leg');
    const label = from.querySelector('strong');
    const old = label.textContent;
    label.textContent = '上海市浦东新区世纪公园停车场地下二层南侧电梯厅附近的慢充车位';
    const line = getComputedStyle(from, '::before');
    const center = leg => {
      const dot = leg.querySelector('.leg-dot').getBoundingClientRect();
      return dot.top + dot.height / 2;
    };
    const rect = from.getBoundingClientRect();
    const aligned = rect.height >= 40 && Math.abs(rect.top + parseFloat(line.top) - center(from)) < 1 &&
      Math.abs(rect.bottom - parseFloat(line.bottom) - center(to)) < 1;
    label.textContent = old;
    return aligned;
  })()`), '地址折行后，两端圆点仍与虚线对齐');
  const checkMetricsHandle = async () => {
    await until(`(() => {
      const footer = document.querySelector('.trip-info > .trip-metrics-extra + .trip-metrics-handle');
      if (!footer || document.querySelector('.trip-info .detail-source')) return false;
      const last = [...document.querySelectorAll('.trip-info > dl, .trip-info .trip-metrics-row[aria-hidden=false]')].at(-1);
      return last.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top + 1;
    })()`);
  };
  await checkMetricsHandle();
  const handle = await b.run(`(() => {
    const button = document.querySelector('.trip-metrics-handle');
    button.scrollIntoView({block:'center'});
    const rect = button.getBoundingClientRect();
    return {x:rect.left + rect.width / 2,y:rect.top + rect.height / 2};
  })()`);
  await swipe(handle, {x:handle.x,y:handle.y+55});
  assert.equal(await b.run("document.querySelector('.trip-metrics-handle').getAttribute('aria-expanded')"),'true');
  const rows = () => b.run("Number(document.querySelector('.trip-metrics-extra').dataset.rows)");
  assert.equal(await rows(),1);
  await checkMetricsHandle();
  assert.match(await b.run("document.querySelector('.trip-metrics-row[aria-hidden=false]').textContent"),/起始表显续航.*结束表显续航.*续航达成率/);
  assert.ok(await b.run("!!document.querySelector('.trip-info > dl ~ .trip-metrics-extra')"));
  await b.click('.trip-metrics-handle');
  assert.equal(await rows(),2);
  await checkMetricsHandle();
  assert.match(await b.run("document.querySelector('.trip-metrics-row:last-child').textContent"),/最高速度.*零速时长/);
  await b.click('[aria-label=地图设置]');
  assert.equal(await b.run("document.querySelector('.amap-tools-panel input[type=range]')"),null);
  await b.run(`localStorage.setItem('leapmore.tripMapControlOpacity', '52');
    localStorage.setItem('leapmore.tripMoreMetricRows', '2');`);
  await route('/trips/demo-trip-1');
  assert.equal(await b.run("document.querySelector('.trip-metrics-handle').getAttribute('aria-expanded')"),'false');
  assert.equal(await b.run("getComputedStyle(document.querySelector('.amap-trip .amap-attrib')).opacity"),'0.9');
  assert.equal(await b.run('document.querySelector(".record-stack").dataset.active'), 'data');
  await b.click('.record-face-switch');
  const plot = await b.run(`(() => {
    const timeline = document.querySelector('.sample-timeline');
    timeline.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    timeline.scrollIntoView({ block: 'center' });
    const { left, top, width, height } = timeline.getBoundingClientRect();
    return { x: left + width * .25, y: top + height / 2, distance: width * .5 };
  })()`);
  await swipe({ x: plot.x, y: plot.y }, { x: plot.x + plot.distance, y: plot.y });
  assert.equal(await b.run('location.hash'), '#/trips/demo-trip-1', 'Scrubbing a secondary-page chart does not go back');
  assert.ok(await b.run(`Number(document.querySelector('.sample-timeline').getAttribute('aria-valuenow')) > 1`), 'The chart still receives its horizontal drag');
  for (const path of ['/records?tab=charges','/charges/demo-charge-0']) {
    await route(path);
    assert.ok(await b.run("document.querySelector('.charge-info').firstElementChild.matches('dl') && !document.querySelector('.charge-info .pill')"));
    assert.ok(await b.run(`(() => {
      const map = document.querySelector('.record-detail-content .amap-record');
      return getComputedStyle(map).getPropertyValue('--map-control-opacity').trim() === '.9' &&
        !!map.querySelector('.record-station[aria-label]') && !map.querySelector('.amap-bar,.amap-route,.amap-tools-panel') &&
        map.querySelectorAll('.amap-ctl > button').length === 2;
    })()`));
    await b.click('[aria-label=地图设置]');
    assert.equal(await b.run("document.querySelector('.amap-tools-panel input[type=range]')"),null);
    const currentZoom = () => b.run("Number(document.querySelector('.amap-record').dataset.mapZoom)");
    const initialZoom = await currentZoom();
    await b.click('[aria-label=放大]');
    assert.equal(await currentZoom(), initialZoom + 1);
    await b.click('[aria-label=回到充电位置]');
    assert.equal(await currentZoom(), initialZoom);
    assert.ok(await b.run('!!document.querySelector(".record-stack[data-active=data]") && !document.querySelector(".sample-card")'));
    await b.click('.record-face-switch');
    assert.equal(await b.run("document.querySelector('.record-face .sample-card').ariaLabel"),'充电采样');
  }
  await route('/mine');
  await b.run("[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='演示情景').click()");
  await b.click('[aria-label=模拟行驶]');
  await route('/records');
  assert.match(await b.run("document.querySelector('.record-meta-status').textContent"),/正在记录行程/);
  assert.match(await b.run("document.querySelector('.record-detail-content').textContent"),/实时车速48 km\/h/);
  await route('/mine');
  await b.run("[...document.querySelectorAll('button')].find(button=>button.textContent.trim()==='演示情景').click()");
  await b.click('[aria-label=模拟行驶]');
  await b.click('[aria-label=充电情景]');
  await b.click('dialog[open] [data-value=charging]');
  await route('/records?tab=charges');
  assert.match(await b.run("document.querySelector('.record-meta-status').textContent"),/正在记录充电/);
  assert.equal(await b.run("document.querySelectorAll('.record-detail-content .amap-view').length"),1);
  assert.equal(await b.run('document.querySelector(".record-stack").dataset.active'), 'data');
  await b.click('.record-face-switch');
  assert.equal(await b.run("document.querySelectorAll('.record-detail-content .sample-timeline').length"),1);
  assert.ok(await b.run("document.querySelectorAll('.charge-info').length === 1 && document.querySelectorAll('.record-detail-content .trip-info').length === 1 && !!document.querySelector('.charge-info .charge-place-detail')"));
  assert.equal(await b.run("document.querySelectorAll('.sample-lane .chart-svg').length"),1);
  await route('/records');
  await period('行程','全部');
  await wait(100);
  assert.match(await b.run("document.querySelector('.record-summary-top > :nth-child(2) .record-reading').textContent"), /^6 段/);
  assert.ok(await b.run(`(() => {
    const months = [...document.querySelectorAll('.record-month')];
    const titles = months.map(el => el.querySelector('.month-title').textContent);
    return months.length > 1 && months.every(el => el.querySelector('button').getAttribute('aria-expanded') === 'false') && new Set(titles).size === months.length &&
      months.reduce((n, el) => n + parseInt(el.querySelector('button > span').textContent), 0) === 6 &&
      !document.querySelector('.record-day');
  })()`));
  await b.click('.record-month > button');
  await b.click('.record-month .record-day > summary');
  assert.ok(await b.run("!!document.querySelector('.record-month .record-day[open] a[href*=trips]')"));
  await swipe({x:270,y:243},{x:80,y:243});
  await wait(250);
  assert.equal(await b.run('location.hash'), '#/records?tab=charges', 'The existing records gesture completes its transition before assertions');
  assert.equal(await b.run("document.querySelector('.record-range-toggle').ariaLabel"),'充电时间范围，全部');
  await b.click('[aria-label=缩略图]'); await b.click('.record-month > button');
  await b.run("document.querySelector('.record-month').querySelectorAll('.record-day summary').forEach(e => e.click())");
  await wait(350);
  assert.ok(await b.run(`(() => {
    const month = document.querySelector('.record-month');
    const links = [...month.querySelectorAll('a[href*="/charges/"]')];
    return links.length === parseInt(month.querySelector('button > span').textContent) &&
      links.every(link => link.checkVisibility() && link.querySelector('.charge-thumbnail')) && !!month.querySelector('.record-day summary');
  })()`), 'The selected month exposes thumbnails for all charge records after expanding its days');
  await period('充电','全部');
  await wait(100);
  assert.match(await b.run("document.querySelector('.record-summary-top > :nth-child(2) .record-reading').textContent"), /^5 次/);
  for (const range of ['本周', '本月']) {
    await period('充电', range);
    await wait(100);
    assert.ok(await b.run(`(() => {
      const links = [...document.querySelectorAll('.record-day a[href*="/charges/"]')];
      const count = parseInt(document.querySelector('.record-summary-top > :nth-child(2) .record-reading').textContent);
      // Early on Monday the most recent demo charge can still belong to Sunday.
      if (count === 0) return !links.length && !!document.querySelector('.record-period-empty');
      return links.length === count &&
        links.every(link => link.checkVisibility()) && !document.querySelector('.record-month') && !!document.querySelector('.record-day summary');
    })()`));
  }
  await swipe({x:80,y:250},{x:270,y:250});
  await wait(250);
  for (const range of ['本周', '本月']) {
    await period('行程', range);
    await wait(100);
    if (await b.run('!!document.querySelector(".record-period-empty")')) {
      assert.equal(await b.run("document.querySelector('.record-summary-top > :nth-child(2) .record-reading').textContent"), '0 段');
      assert.equal(await b.run('document.querySelectorAll(".record-day").length'), 0);
      continue;
    }
    assert.ok(await b.run(`(() => {
      const days = [...document.querySelectorAll('.record-day')];
      return days[0]?.open && days.slice(0,7).every(day => day.open) && days.slice(7).every(day => !day.open) && days[0].querySelector('a[href*=trips]').checkVisibility();
    })()`));
    await b.click('.record-day summary');
    assert.equal(await b.run("document.querySelector('.record-day').open"), false);
  }
  assert.equal(await b.run("document.querySelectorAll('.record-month').length"), 0);
  if (await b.run('document.querySelectorAll(".trip-row").length < 3')) {
    // On the first day of a month the list can be too short to test both scroll boundaries.
    await period('行程', '全部');
    await until('!!document.querySelector(".record-month > button")');
    await b.run("document.querySelectorAll('.record-month > button').forEach(button => button.click())");
    await until('!!document.querySelector(".record-day summary")');
  }
  const daySummary = await b.run(`(() => {
    const summary = document.querySelector('.record-day summary');
    summary.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:1}));
    return summary.parentElement.querySelector('.record-day-items').getAnimations().length;
  })()`);
  assert.equal(daySummary, 1);
  await wait(250);
  assert.ok(await b.run('document.querySelector(".record-day").open'));
  await b.run(`document.querySelector('.record-day summary').dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,detail:1}))`);
  await wait(250);
  assert.equal(await b.run('document.querySelector(".record-day").open'), false);
  await b.send('Emulation.setDeviceMetricsOverride',{width:390,height:420,deviceScaleFactor:1,mobile:true});
  const headingTop = () => b.run('document.querySelector(".appbar, .hero-top").getBoundingClientRect().top');
  const recordsHeading = await headingTop();
  await b.run("document.querySelectorAll('.record-day').forEach(day => day.open = true)");
  const viewport = '.app-view';
  const navVisible = () => b.run('!document.querySelector(".tabbar").classList.contains("nav-concealed")');
  await b.run(`document.querySelector('${viewport}').scrollTop=130`);
  await wait(100);
  assert.equal(await navVisible(), false);
  assert.equal(await headingTop(), recordsHeading);
  await b.run(`document.querySelector('${viewport}').scrollTop=45`);
  await wait(100);
  assert.equal(await navVisible(), true);
  await b.run(`document.querySelector('${viewport}').scrollTop=0`);
  await swipe({ x:175, y:205 }, { x:175, y:288 }, async () => {
    assert.match(await b.run("getComputedStyle(document.querySelector('.app-scroll-content > .page')).translate"), /^0px [1-9]/);
    assert.equal(await headingTop(), recordsHeading);
  });
  await wait(280);
  assert.equal(await b.run("getComputedStyle(document.querySelector('.app-scroll-content > .page')).translate"), 'none');
  const dockPadding = () => b.run(`parseFloat(getComputedStyle(document.querySelector('${viewport}')).paddingBottom)`);
  const visiblePadding = await dockPadding();
  await b.run(`const view = document.querySelector('${viewport}'); view.scrollTop=view.scrollHeight`);
  await wait(250);
  assert.equal(await navVisible(), false, 'A layout clamp at the end of Records does not reveal the hidden navigation');
  assert.ok(visiblePadding - await dockPadding() >= 56, 'Hidden navigation leaves no extra dock gap in Records');
  assert.ok(await b.run(`(() => {
    const view = document.querySelector('${viewport}');
    const panel = view.querySelector('.record-panel');
    return view.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom <= 22;
  })()`), 'The final record sits near the bottom once the dock is hidden');
  await swipe({ x:175, y:265 }, { x:175, y:180 }, async () => {
    assert.match(await b.run("getComputedStyle(document.querySelector('.app-scroll-content > .page')).translate"), /^0px -[1-9]/);
    assert.equal(await headingTop(), recordsHeading);
  });
  for (const path of ['/mine', '/home']) {
    await route(path);
    const top = await headingTop();
    await b.run(`document.querySelector('${viewport}').scrollTop=200`);
    await wait(80);
    const scrolled = await b.run(`document.querySelector('${viewport}').scrollTop > 100`);
    assert.ok(scrolled, path + ' scrolls independently of its header');
    if (path === '/home') assert.ok(await headingTop() < top - 100);
    else assert.equal(await headingTop(), top);
  }
  const homeNotPulling = async () => {
    assert.equal(await b.run("document.querySelector('.app-scroll-content').style.getPropertyValue('--page-pull')"), '');
    assert.equal(await b.run("getComputedStyle(document.querySelector('.home .hero')).translate"), 'none');
  };
  await b.run(`document.querySelector('${viewport}').scrollTop=0`);
  await swipe({ x:175, y:205 }, { x:175, y:288 }, homeNotPulling);
  await b.run(`const homeView=document.querySelector('${viewport}'); homeView.scrollTop=homeView.scrollHeight`);
  assert.ok(await b.run(`(() => {
    const dock = document.querySelector('.tabbar').getBoundingClientRect();
    const cards = document.querySelector('.home-cards').getBoundingClientRect();
    return dock.top - cards.bottom <= 24 && dock.top >= cards.bottom;
  })()`), 'Vehicle cards scroll to the dock without a second bottom reserve');
  await swipe({ x:175, y:265 }, { x:175, y:180 }, homeNotPulling);
  await b.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await route('/records-source');
  const defaultOption = () => b.run(`[...document.querySelectorAll('.source-opt')].filter(b => b.querySelector('.pill')?.textContent === '默认')
    .map(b => [b.querySelector('b').textContent, b.getAttribute('aria-pressed')])`);
  assert.deepEqual(await defaultOption(), [['关闭记录', 'false']]);
  await b.run(`[...document.querySelectorAll('.source-opt')].find(b => b.querySelector('b').textContent === 'App 后台记录').click()`);
  await b.reload();
  assert.deepEqual(await defaultOption(), [['关闭记录', 'false']]);
  assert.equal(await b.run("document.querySelector('.source-opt[aria-pressed=true] b').textContent"), 'App 后台记录');
  assert.deepEqual(b.errors, []);
  await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 420, deviceScaleFactor: 1, mobile: true });
  await route('/records?tab=charges');
  await b.click('.record-range-toggle');
  await b.click('.range-menu button:last-child');
  await until('document.querySelectorAll(".record-month").length > 1');
  await b.click('.record-month > button');
  await b.run('document.querySelector(".app-view").scrollTop = 175');
  const recordView = () => b.run(`({
    tab: document.querySelector('.record-panel').getAttribute('aria-labelledby'),
    top: document.querySelector('.app-view').scrollTop,
    folds: Array.from(document.querySelectorAll('.record-panel [data-page-fold]'), fold =>
      [fold.dataset.pageFold, fold instanceof HTMLDetailsElement ? fold.open : fold.getAttribute('aria-expanded')])
  })`);
  const chargesBefore = await recordView();
  assert.equal(chargesBefore.tab, 'record-tab-1');
  assert.ok(chargesBefore.top > 0);
  assert.equal(chargesBefore.folds.find(([key]) => key.startsWith('record-次-'))[1], 'true');
  await b.click('[aria-label="记录设置"]');
  await expectRoute('/records-source');
  await b.run(`[...document.querySelectorAll('button')].find(el => el.textContent.includes('电价设置')).click()`);
  await until('!!document.querySelector("dialog[open] .tariff-sheet")');
  await b.click('.tariff-sheet [aria-label="关闭"]');
  await expectRoute('/records-source');
  await b.click('a[href$="/background-guide"]');
  await expectRoute('/background-guide');
  await appBack();
  await expectRoute('/records-source');
  await appBack();
  await expectRoute('/records?tab=charges');
  assert.deepEqual(await recordView(), chargesBefore);

  await route('/records?tab=trips');
  await until('!!document.querySelector(".record-month button")');
  await b.click('.record-month > button');
  await b.click('.record-month .record-day summary');
  await b.run('document.querySelector(".app-view").scrollTop = 160');
  const tripsBefore = await recordView();
  assert.ok(tripsBefore.top > 0 && tripsBefore.folds.some(([, open]) => open === true));
  await b.run('window.originalRecordSummary = document.querySelector(".period-summary"); void 0');
  await b.click('[aria-label="记录设置"]');
  await expectRoute('/records-source');
  await b.run('history.back()');
  await expectRoute('/records?tab=trips');
  assert.deepEqual(await recordView(), tripsBefore);

  await route('/charges/demo-charge-0');
  await until('!!document.querySelector(".charge-info [aria-label=修改本次电价]:enabled")');
  assert.equal(await b.run('document.querySelector(".record-stack").dataset.active'), 'data');
  await b.click('.trip-metrics-handle'); await wait(300);
  assert.equal(await b.run('!!document.querySelector(".charge-info a[href*=tariff]")'), false);
  assert.doesNotMatch(await b.run('document.querySelector(".charge-info").textContent'), /修改默认电价|电价设置/);
  await b.run('document.querySelector(".app-view").scrollTop = 170');
  const chargeTop = await b.run('document.querySelector(".app-view").scrollTop');
  assert.ok(chargeTop > 0);
  for (const title of ['修改本次电费', '修改本次电价']) {
    await b.click('.charge-info [aria-label=' + title + ']');
    await until('!!document.querySelector("dialog[open] .charge-fee-form")');
    assert.equal(await b.run('document.querySelector("dialog[open] h2").textContent'), title);
    await b.click('dialog[open] [aria-label=关闭]');
    await until('!document.querySelector("dialog[open]")');
    await expectRoute('/charges/demo-charge-0');
    assert.equal(await b.run('document.querySelector(".app-view").scrollTop'), chargeTop);
    assert.ok(await b.run('!!document.querySelector(".trip-metrics-handle[aria-expanded=true]")'));
  }

  await route('/records-source');
  await b.run('window.dataMotionLog = []');
  await appBack();
  await expectRoute('/records');
  await b.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await b.run('document.querySelector(".app-view").scrollTop = 0');
  await until('originalRecordSummary === document.querySelector(".period-summary") && originalRecordSummary.isConnected');
  await wait(230);
  assert.equal(await b.run('dataMotionLog.some(([card, ms]) => card === "summary" && ms === 177)'), false,
    'Returning to an unchanged record page should not replay its first load');
  await b.run('window.dataMotionLog = []');
  await period('行程', '本周');
  await until('dataMotionLog.some(([card, ms]) => card === "summary" && ms === 360)');
  await period('行程', '全部');
  await until('document.querySelector(".record-range-toggle")?.ariaLabel === "行程时间范围，全部"');
  await b.run('window.dataMotionLog = []');
  await b.click('.record-tabs button:last-child');
  await until('dataMotionLog.some(([card, ms]) => card === "summary" && ms === 360)');
  await b.send('Emulation.setEmulatedMedia', {features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  await b.run('window.dataMotionLog = []');
  await b.click('[aria-label="刷新记录"]');
  await wait(220);
  assert.equal(await b.run('dataMotionLog.some(([card]) => card === "summary")'), false);
  console.log('一级页面双向横滑、记录子页接续、端点不循环、不新增历史，以及统计卡长按、普通滚动、图表入场、每日展开收起、导航隐藏和列表两端回弹通过。');
} finally {
  await b.close();
}
