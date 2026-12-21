import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const url = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const page = await browser('about:blank', 390, 844);
const touch = (type, point) => page.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (await page.run(expression)) return;
    await wait(60);
  }
  assert.fail(expression);
}

try {
  await page.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    localStorage.setItem('leapmore.mode', JSON.stringify('demo'));
    localStorage.setItem('leapmore.activeVehicle', JSON.stringify('demo-c10'));
    localStorage.setItem('leapmore.androidGlassNavigation', 'true');
    window.androidBridge = {};
    window.Capacitor = {
      PluginHeaders: ['App', 'LeapVault', 'LeapWidget'].map(name => ({
        name, methods: ['getLaunchUrl', 'getInfo', 'get', 'update', 'addListener', 'removeListener'].map(name => ({ name, rtype: 'promise' })),
      })),
      nativeCallback: () => 'test',
      nativePromise: async () => ({}),
    };` });
  await page.navigate(new URL('#/home', url).href);
  await until('!!document.querySelector(".tabbar[data-edge-refraction]")');
  const centers = await page.run(`[...document.querySelectorAll('.tabbar button')].map(button => {
    const r = button.getBoundingClientRect();
    return {x:r.left + r.width / 2, y:r.top + r.height / 2};
  })`);
  const point = i => ({ x: centers[0].x + i * (centers[1].x - centers[0].x), y: centers[0].y });
  const follow = async i => {
    const finger = point(i);
    // CDP can acknowledge touch input before Chromium dispatches pointermove.
    // Read geometry in the same event, after the React handler on #root.
    await page.run(`window.dragFrame = null;
      window.addEventListener('pointermove', event => {
        const bar = document.querySelector('.tabbar'), lens = bar.querySelector('.tab-indicator').getBoundingClientRect();
        window.dragFrame = {
          touchX: event.clientX, x: lens.x + lens.width / 2,
          moving: bar.querySelector('.tab-indicator').getAnimations().some(a => a.transitionProperty === 'translate'),
          dragging: bar.matches('[data-dragging]:not([data-lens-held])'),
        };
      }, { once: true });`);
    await touch('touchMove', finger);
    await until('!!window.dragFrame');
    const { touchX, x, moving, dragging } = await page.run('window.dragFrame');
    assert.equal(dragging, true);
    assert.ok(Math.abs(touchX - finger.x) < 1);
    assert.ok(Math.abs(x - finger.x) < 1, 'Touch ' + finger.x + ' vs lens ' + x);
    assert.equal(moving, false, 'No spring between the finger and the moving lens');
    await until(`document.querySelectorAll('.tabbar button')[${Math.round(i)}].dataset.highlighted === 'true'`);
    assert.equal(await page.run('location.hash'), '#/home');
  };
  // A non-centred press and a direction reversal must not leave an offset.
  await touch('touchStart', point(.34));
  await follow(1.13);
  await follow(2.38);
  await follow(.84);
  await touch('touchCancel');
  await until('!document.querySelector(".tabbar[data-dragging]") && !!document.querySelector(".tabbar [aria-current][data-highlighted=true]")');
  assert.equal(await page.run('location.hash'), '#/home');
  assert.equal(await page.run('document.querySelector(".tabbar").style.getPropertyValue("--nav-drag-position")'), '');

  // Grab a different tab, then release just over the next midpoint.
  await touch('touchStart', point(1.35));
  await until('!!document.querySelector(".tabbar[data-lens-held]")');
  await follow(1.61);
  await touch('touchEnd');
  await until('location.hash === "#/energy" && !!document.querySelector(".tabbar [aria-current][data-highlighted=true]")');
  assert.equal(await page.run('document.querySelector(".tabbar [aria-current]").ariaLabel'), '统计');
  assert.deepEqual(page.errors, []);
  console.log('安卓底栏偏心按下、跟随触点、反向拖动、取消、长按后移动及松手选中通过。');
} finally {
  await page.close();
}
