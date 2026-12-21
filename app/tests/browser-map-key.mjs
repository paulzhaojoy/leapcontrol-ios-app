import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const tab = await browser('about:blank');
const toggle = '[role=switch][aria-label="使用 Key 显示高清底图"]';
const input = '[aria-label="高德地图 Key"]';
const publicTile = '.amap-tiles img:not(.amap-key-image)';
const keyedMap = '.amap-key-image';
const goodKey = '1'.repeat(32), invalidKey = '2'.repeat(32);
const requests = [];
const mockPixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/t7cAAAAASUVORK5CYII=';
const mockErrors = [];

// Exercise the same Capacitor bridge shape on each platform, without storing a real key.
function nativeMapFixture() {
  const android = sessionStorage.getItem('map-platform') === 'android';
  const plugins = { LeapVault: ['get','set','remove'], App: ['getLaunchUrl','addListener','removeListener','getInfo'],
    LeapWidget: ['configure','update','consumeDemo'], LeapSettings: ['setEdgeBackEnabled','checkBackground'] };
  if (android) window.androidBridge = {};
  else {
    window.webkit = { messageHandlers: { bridge: {} } };
    plugins.LeapMap = ['snapshot','search','address','navigate'];
  }
  window.nativeMapCalls = [];
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name,
      methods: methods.map(name => ({ name, rtype: name === 'addListener' ? 'callback' : 'promise' })) })),
    nativeCallback: () => crypto.randomUUID(),
    nativePromise: async (plugin, method, opts) => {
      if (plugin === 'LeapVault' && method === 'get' && opts.key === 'amap-key') return { value: JSON.stringify('1'.repeat(32)) };
      if (plugin === 'LeapMap' && method === 'snapshot') {
        // Force an asymmetric mapRect adjustment and actual snapshot size.
        const frame = { width: opts.width + 12, height: opts.height + 6, factorX: 1.04, factorY: .97 };
        window.nativeMapCalls.push({ ...opts, ...frame });
        const canvas = document.createElement('canvas');
        canvas.width = frame.width * 2; canvas.height = frame.height * 2;
        return { ...frame, x: frame.width / 2, y: frame.height / 2, image: canvas.toDataURL('image/jpeg').split(',')[1] };
      }
      return {};
    },
  };
}

async function until(expression) {
  for (let i = 0; i < 150; i++) {
    const result = await tab.run(expression);
    if (result) return result;
    await wait(100);
  }
  assert.fail('Expected: ' + expression);
}
async function clickText(label) {
  const search = '[...document.querySelectorAll("button")].find(button => button.textContent.trim() === ' + JSON.stringify(label) + ')';
  await until('!!(' + search + ')');
  await tab.run('(' + search + ').click()');
}
async function route(path) {
  await tab.run('location.hash = ' + JSON.stringify(path));
}
async function enterKey(key) {
  await tab.run('(() => { const input = document.querySelector(' + JSON.stringify(input) + '); ' +
    'Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ' + JSON.stringify(key) + '); ' +
    'input.dispatchEvent(new Event("input", { bubbles:true })); })()');
}

async function expectAligned(apple = false) {
  // A zoom can discard the old frame before the replacement has decoded.
  await until(apple ? '!!document.querySelector(".amap-trip .apple-map-image")?.naturalWidth' :
    `!!document.querySelector('.amap-trip .amap-key-image[style*="visibility: visible"]')?.naturalWidth`);
  const errors = await tab.run(`(() => {
    const view = document.querySelector('.amap-trip');
    const image = view.querySelector(${apple} ? '.apple-map-image' : '.amap-key-image[style*="visibility: visible"]');
    const rect = image.getBoundingClientRect();
    const svg = view.querySelector('.amap-route');
    const frame = ${apple} ? nativeMapCalls.at(-1) : null;
    const params = frame ? null : new URL(image.src).searchParams;
    const [lon, lat] = frame ? [frame.lon, frame.lat] : params.get('location').split(',').map(Number);
    const world = 256 * 2 ** (frame ? frame.zoom : Number(params.get('zoom')) + 2);
    const mercatorY = degrees => Math.asinh(Math.tan(degrees * Math.PI / 180));
    const points = [...svg.querySelector('g path').getAttribute('d').matchAll(/L([-.0-9]+) ([-.0-9]+)/g)];
    return [0, .5, 1].map(t => {
      const x = (121.5163 + .028*t + .002*Math.sin(t*5*Math.PI) - lon) / 360 * world;
      const y = (mercatorY(lat) - mercatorY(31.2108 + .018*t)) / (2 * Math.PI) * world;
      const px = rect.left + rect.width * (.5 + x * (frame ? frame.factorX / frame.width : 1 / image.naturalWidth));
      const py = rect.top + rect.height * (.5 + y * (frame ? frame.factorY / frame.height : 1 / image.naturalHeight));
      const pin = svg.querySelector(t ? '[aria-label="终点"]' : '[aria-label="起点"]');
      const middle = points[points.length / 2 - 1];
      const p = t === .5 ? new DOMPoint(+middle[1], +middle[2]) : new DOMPoint(pin.cx.baseVal.value, pin.cy.baseVal.value);
      const actual = p.matrixTransform((t === .5 ? svg.querySelector('g path') : pin).getScreenCTM());
      return Math.hypot(px - actual.x, py - actual.y);
    });
  })()`);
  console.log(apple ? 'MapKit' : 'AMap', errors.map(n => n.toFixed(3)).join(' '));
  assert.ok(errors.every(n => n < 1), 'Overlay should align within one CSS pixel: ' + errors);
}

async function checkMapSizes(apple) {
  await route('/trips/demo-trip-0');
  for (const [width, height, deviceScaleFactor] of [[320, 568, 2], [430, 932, 3], [375, 760, 3]]) {
    await tab.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: true });
    await wait(650);
    await expectAligned(apple);
  }
  assert.equal(await tab.run('document.querySelector(".record-stack").dataset.active'), 'data');
  await tab.click('.trip-metrics-handle');
  await wait(320);
  await expectAligned(apple);
  await tab.click('[aria-label="地图设置"]');
  await tab.click('[aria-label="放大"]');
  await wait(650);
  await expectAligned(apple);
}

tab.on('Fetch.requestPaused', async ({ request, requestId }) => {
  try {
    const url = new URL(request.url);
    let body = mockPixel, type = 'image/png';
    if (url.pathname === '/v3/staticmap') {
      const params = url.searchParams;
      const requestKey = params.get('key');
      const size = /^([0-9]+)\*([0-9]+)$/.exec(params.get('size') ?? '');
      assert.ok(size);
      assert.equal(params.get('scale'), '2');
      assert.match(params.get('location'), /^-?[0-9]+\.[0-9]{6},-?[0-9]+\.[0-9]{6}$/);
      assert.ok(Number(params.get('zoom')) <= 16);
      requests.push(requestKey);
      if (requestKey === goodKey) {
        if (requests.length === 1) {
          assert.equal(await tab.run('!!document.querySelector(' + JSON.stringify(publicTile) + ')'), false);
          assert.equal(await tab.run('document.querySelector(' + JSON.stringify(keyedMap) + ')?.style.visibility'), 'hidden');
        }
        const [width, height] = size.slice(1).map(n => Number(n) * 2);
        body = await tab.run('(() => { const image = document.createElement("canvas"); image.width = ' + width +
          '; image.height = ' + height + '; return image.toDataURL().split(",")[1]; })()');
      } else {
        type = 'application/json';
        body = Buffer.from(JSON.stringify({ status: '0', info: 'INVALID_USER_KEY' })).toString('base64');
      }
    }
    await tab.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: type }], body });
  } catch (error) {
    mockErrors.push(String(error));
    await tab.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
  }
});

try {
  await tab.send('Emulation.setDeviceMetricsOverride', { width: 375, height: 760, deviceScaleFactor: 3, mobile: true });
  await tab.send('Fetch.enable', { patterns: [
    '*://webrd*.is.autonavi.com/*', '*://webst*.is.autonavi.com/*', '*://tile.openstreetmap.org/*',
    'https://restapi.amap.com/v3/staticmap?*',
  ].map(urlPattern => ({ urlPattern })) });
  await tab.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
  await tab.navigate(app);
  await clickText('我知道了');
  await clickText('使用演示账号');
  await clickText('进入车辆');
  await until('document.querySelector(".amap-preview")?.dataset.mapZoom === "16.350"');
  await route('/location');
  await until('document.querySelector(".location-map .amap-view")?.dataset.mapZoom === "16.350"');
  await tab.click('[aria-label="地图设置"]');
  await tab.click('[aria-label="缩小"]');
  await until('document.querySelector(".location-map .amap-view")?.dataset.mapZoom === "15.350"');
  await tab.click('[aria-label="跟随车辆"]');
  await until('document.querySelector(".location-map .amap-view")?.dataset.mapZoom === "16.350"');
  await route('/charges/demo-charge-0');
  await until('document.querySelector(".amap-car.record-station[aria-label]")?.closest(".amap-view")?.dataset.mapZoom === "16.350"');

  await route('/amap'); await until('!!document.querySelector(".amap-settings .amap-key-form")');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.disabled');
  assert.equal(await tab.run('!!document.querySelector(".amap-key-form .btn.ink-button")'),false);
  await tab.click('.key-status [aria-label="如何获取 Key"]');
  await until('!!document.querySelector("dialog[open] .amap-key-steps")');
  await tab.click('dialog[open] [aria-label=关闭]');
  await enterKey('12345');
  await until('document.querySelector(".amap-key-form [role=status]")?.textContent.includes("32 位")');
  await enterKey(goodKey);
  await until('document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
  assert.equal(await tab.run('!!document.querySelector("dialog[open]")'), false);
  await tab.send('Animation.setPlaybackRate', { playbackRate: 0 });
  await route('/trips/demo-trip-0');
  await until('!!document.querySelector(' + JSON.stringify(publicTile) + ')');
  const drawing = await tab.run(`(() => {
    const trace = document.querySelector('.amap-route-trace');
    const start = document.querySelector('.amap-route [aria-label="起点"]');
    const end = document.querySelector('.amap-route [aria-label="终点"]');
    const toMarkers = start.getScreenCTM().inverse().multiply(trace.getScreenCTM());
    const startPoint = trace.getPointAtLength(0).matrixTransform(toMarkers);
    const endPoint = trace.getPointAtLength(trace.getTotalLength()).matrixTransform(toMarkers);
    const animation = trace.getAnimations()[0];
    const startOffset = parseFloat(getComputedStyle(trace).strokeDashoffset);
    animation.currentTime = animation.effect.getTiming().duration / 2;
    return {
      startOffset, middleOffset: parseFloat(getComputedStyle(trace).strokeDashoffset),
      startError: Math.hypot(startPoint.x - start.cx.baseVal.value, startPoint.y - start.cy.baseVal.value),
      endError: Math.hypot(endPoint.x - end.cx.baseVal.value, endPoint.y - end.cy.baseVal.value),
      endOpacity: Number(getComputedStyle(end).opacity),
    };
  })()`);
  assert.equal(drawing.startOffset, 1);
  assert.equal(drawing.middleOffset, .5);
  assert.ok(drawing.startError < .1 && drawing.endError < .1);
  assert.equal(drawing.endOpacity, 0);
  await tab.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await until('!document.querySelector(".amap-route-trace")');
  assert.ok(await tab.run(`(() => {
    const view = document.querySelector('.amap-trip');
    const route = view.querySelector('.amap-route');
    const { x, y, width, height } = route.getBBox();
    const zoom = Number(view.dataset.mapZoom);
    return zoom > 13 && zoom <= 13.35 && x >= 41 && y >= 30 &&
      x + width <= route.clientWidth - 41 && y + height <= route.clientHeight - 30;
  })()`));
  assert.ok(await tab.run('(() => { const view = document.querySelector(".amap-view"); const tile = view.querySelector("img"); ' +
    'return Number(new URL(tile.src).searchParams.get("z")) === Math.floor(Number(view.dataset.mapZoom)) + 1 ' +
    '&& parseFloat(tile.style.width) < 256 && !!view.querySelector(".amap-route"); })()'));
  assert.deepEqual(requests, []);

  await route('/location');
  await until('!!document.querySelector(".location-map .amap-view")');
  await tab.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await route('/trips/demo-trip-0');
  await until('!!document.querySelector(\'.amap-route [aria-label="终点"]\')');
  assert.equal(await tab.run('!!document.querySelector(".amap-route-trace")'), false);
  await tab.send('Emulation.setEmulatedMedia', { features: [] });

  await route('/amap'); await until('!!document.querySelector(".amap-key-form .btn.ghost")');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.disabled === false');
  assert.equal(await tab.run('document.querySelector(' + JSON.stringify(toggle) + ').getAttribute("aria-checked")'), 'false');
  await tab.click(toggle);
  await until('document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
  assert.equal(await tab.run('!!document.querySelector("dialog[open]")'), false);
  await tab.send('Animation.setPlaybackRate', { playbackRate: 0 });
  await route('/trips/demo-trip-0');
  await until('document.querySelector(' + JSON.stringify(keyedMap) + ')?.style.visibility === "visible"');
  assert.deepEqual(requests, [goodKey]);
  assert.equal(await tab.run('document.querySelectorAll(' + JSON.stringify(publicTile) + ').length'), 0);
  assert.equal(await tab.run('!!document.querySelector(".amap-route")'), true);
  await expectAligned();
  const point = await tab.run('(() => { const area = document.querySelector(".amap-drag"); ' +
    'area.scrollIntoView({ block:"center" }); const box = area.getBoundingClientRect(); return { x: box.x + 32, y: box.y + 30 }; })()');
  const imageLeft = () => tab.run('document.querySelector(' + JSON.stringify(keyedMap) + ').getBoundingClientRect().left');
  const previousLeft = await imageLeft();
  const touch = (type, offset) => tab.send('Input.dispatchTouchEvent', { type,
    touchPoints: offset === undefined ? [] : [{ x: point.x + offset, y: point.y }] });
  assert.equal(await tab.run('!!document.querySelector(".amap-route-trace")'), true);
  await touch('touchStart', 0);
  await until('!document.querySelector(".amap-route-trace")');
  await tab.send('Animation.setPlaybackRate', { playbackRate: 1 });
  await touch('touchMove', 24);
  await touch('touchEnd');
  await wait(450);
  assert.ok(Math.abs(await imageLeft() - previousLeft - 24) < 1);
  assert.deepEqual(requests, [goodKey]);
  await expectAligned();

  await tab.click('[aria-label="地图设置"]');
  await tab.click('[aria-label="放大"]');
  await until(`(() => {
    const view = document.querySelector('.amap-trip');
    const image = view.querySelector('.amap-key-image[style*="visibility: visible"]');
    return image && Number(new URL(image.src).searchParams.get('zoom')) === Math.round(Number(view.dataset.mapZoom)) - 1;
  })()`);
  await expectAligned();
  for (let i = 0; i < 4 && await tab.run('document.querySelector(".amap-view").dataset.mapStyle') !== 'satellite'; i++) {
    await tab.click('[aria-label="切换底图"]');
  }
  await until('document.querySelector(".amap-view").dataset.mapStyle === "satellite"');
  assert.equal(await tab.run('!!document.querySelector(' + JSON.stringify(keyedMap) + ')'), false);
  assert.match(await tab.run('document.querySelector(' + JSON.stringify(publicTile) + ').src'), /webst/);

  await tab.click('[aria-label="切换底图"]');
  await route('/amap'); await until('!!document.querySelector(".amap-key-form .btn.ghost")');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.getAttribute("aria-checked") === "true"');
  await enterKey(invalidKey);
  await until('document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
  assert.equal(await tab.run('!!document.querySelector("dialog[open]")'), false);
  await route('/trips/demo-trip-0');
  for (let i = 0; i < 80 && !requests.includes(invalidKey); i++) await wait(100);
  await until('!document.querySelector(' + JSON.stringify(keyedMap) + ') && !!document.querySelector(' + JSON.stringify(publicTile) + ')');
  assert.equal(requests.filter(key => key === invalidKey).length, 1);

  await route('/amap'); await until('!!document.querySelector(".amap-key-form .btn.ghost")');
  await clickText('清除自填 Key');
  await clickText('取消');
  assert.equal(await tab.run('document.querySelector(".amap-key-form .key-status small")?.textContent'), '已配置');
  await clickText('清除自填 Key');
  await clickText('确认清除'); await until('document.querySelector(".amap-key-form .key-status small")?.textContent === "未配置"');
  await route('/amap'); await until('!!document.querySelector(".amap-settings .amap-key-form")');
  await until('document.querySelector(' + JSON.stringify(toggle) + ')?.disabled === true');
  assert.equal(await tab.run('document.querySelector(' + JSON.stringify(toggle) + ').getAttribute("aria-checked")'), 'false');
  await tab.send('Page.addScriptToEvaluateOnNewDocument', {source: '(' + nativeMapFixture.toString() + ')()'});
  await tab.navigate(app + '?map-platform=ios#/amap');
  await until('document.querySelector("[aria-label=使用高德地图]")?.getAttribute("aria-checked") === "false"');
  await route('/location');
  await until('!!document.querySelector(".location-map .apple-map-image")?.naturalWidth');
  assert.equal(await tab.run('!!document.querySelector(".location-map .amap-key-image")'), false);
  assert.ok(await tab.run(`(() => {
    const pin = document.querySelector('.location-map .amap-car').getBoundingClientRect();
    const frame = document.querySelector('.location-map .apple-map-image').getBoundingClientRect();
    return Math.abs(pin.left + pin.width / 2 - frame.left - frame.width / 2) < 1 &&
      Math.abs(pin.top + pin.height / 2 - frame.top - frame.height / 2) < 1;
  })()`));
  await checkMapSizes(true);
  await route('/amap');
  await until('!!document.querySelector("[aria-label=使用高德地图]:not(:disabled)")');
  await tab.click('[aria-label=使用高德地图]');
  await tab.click('[aria-label=高德底图配色] button:first-child');
  await until('document.querySelector(".amap-key-form [role=status]")?.textContent === "已保存到本机。"');
  await route('/location');
  await until('!!document.querySelector(".location-map .amap-key-image")?.naturalWidth');
  assert.equal(await tab.run('!!document.querySelector(".location-map .apple-map-image")'), false);
  assert.equal(await tab.run('!!document.querySelector(".location-map .amap-paper")'), false);
  await checkMapSizes(false);
  await tab.run('sessionStorage.setItem("map-platform", "android"); localStorage.setItem("leapmore.amapUseKeyForMap", "false")');
  await tab.navigate(app + '?map-platform=android#/location');
  await until('document.documentElement.dataset.platform === "android" && !!document.querySelector(".location-map .amap-key-image")?.naturalWidth');
  await route('/home');
  await until('!!document.querySelector(".home-mini-map .amap-key-image")?.naturalWidth');
  const beforeReopen = requests.length;
  await tab.run('window.savedFullMap = document.querySelector(".location-map .amap-key-image"); window.savedMiniMap = document.querySelector(".home-mini-map .amap-key-image"); void 0');
  await route('/location');
  await until('!!document.querySelector(".location-page:not([hidden]) .location-map .amap-key-image")?.naturalWidth');
  assert.ok(await tab.run('window.savedFullMap === document.querySelector(".location-map .amap-key-image")'));
  await route('/home');
  await until('!!document.querySelector(".vehicle-surfaces[data-view=home]")');
  assert.ok(await tab.run('window.savedMiniMap === document.querySelector(".home-mini-map .amap-key-image")'));
  await wait(480);
  assert.equal(requests.length, beforeReopen, '在首页和车辆位置之间往返不应重新请求底图');
  const beforeTabs = requests.length;
  await tab.run('window.savedMiniMap = document.querySelector(".home-mini-map .amap-key-image"); void 0');
  await route('/mine');
  await until('!!document.querySelector(".vehicle-surfaces[hidden]")');
  await route('/home');
  await until('!!document.querySelector(".vehicle-surfaces[data-view=home]")');
  assert.ok(await tab.run('window.savedMiniMap === document.querySelector(".home-mini-map .amap-key-image")'));
  await wait(480);
  assert.equal(requests.length, beforeTabs, '切回车辆页不应重复请求同一张高德底图');
  await route('/amap');
  await until('document.querySelector(".amap-key-form .key-status small")?.textContent === "已配置"');
  assert.equal(await tab.run('document.querySelectorAll(".amap-key-form [role=switch]").length'), 0);
  assert.equal(await tab.run('document.querySelector("[aria-label=高德底图配色] button:first-child").ariaPressed'), 'true');
  assert.equal(await tab.run('getComputedStyle(document.querySelector(".amap-example .amap-tiles")).filter'), 'none');
  await tab.click('[aria-label=高德底图配色] button:last-child');
  await until('getComputedStyle(document.querySelector(".amap-example .amap-tiles")).filter.includes("amap-paper-light")');
  await until('localStorage.getItem("leapmore.amapPalette") === JSON.stringify("soft")');
  await route('/home');
  await until('!!document.querySelector(".home-mini-map .amap-paper .amap-key-image")');
  await until('!!document.querySelector(".home-mini-map .amap-paper .amap-key-image")?.naturalWidth');
  assert.match(await tab.run('getComputedStyle(document.querySelector(".home-mini-map .amap-paper")).filter'), /amap-paper-(light|dark)/);
  assert.deepEqual(mockErrors, []);
  assert.deepEqual(tab.errors, []);
  console.log('高分屏公共瓦片、授权 Key 开关、高清底图轨迹对齐、卫星模式、无效 Key 回退、iOS 切换 Apple 地图与高德及 Android 自动选用已存 Key 通过。');
} finally {
  await tab.close();
}
