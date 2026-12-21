import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const origin = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';

function installBridge(platform) {
  if (platform === 'ios') window.webkit = { messageHandlers: { bridge: {} } };
  else if (platform === 'android') window.androidBridge = {};
  else window.CapacitorCustomPlatform = { name: platform };
  localStorage.setItem('leapmore.mode', JSON.stringify('demo'));
  localStorage.setItem('leapmore.activeVehicle', JSON.stringify('demo-c10'));
  let pending = { action: 'find' };
  window.widgetPress = request => { pending = request; };
  const plugins = {
    App: ['getLaunchUrl', 'getInfo', 'addListener'],
    LeapWidget: ['pin', 'hasLargeWidget', 'update', 'clear', 'take', 'takeDemo', 'publishQuick'],
    LeapVault: ['get'],
  };
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({
      name, methods: methods.map(name => ({ name, rtype: 'promise' })),
    })),
    nativeCallback: () => 'fixture',
    nativePromise: async (plugin, op, options) => {
      if (plugin === 'LeapWidget' && op === 'pin') {
        window.lastPin = options;
        return { requested: true };
      }
      if (plugin === 'LeapWidget' && op === 'take') {
        const result = pending;
        pending = {};
        return result;
      }
      if (op === 'takeDemo') {
        const effects = sessionStorage.getItem('widget-test-effects') ?? '[]';
        sessionStorage.removeItem('widget-test-effects');
        return { effects };
      }
      return {};
    },
  };
}

async function confirmTitle(page, title) {
  const expected = 'document.querySelector(".confirm-sheet")?.textContent.includes(' + JSON.stringify(title) + ')';
  for (let i = 0; i < 80; i++) {
    if (await page.run(expected)) return;
    await wait(100);
  }
  assert.fail('未显示确认框 ' + title);
}
const cancel = page => page.run('[...document.querySelectorAll(".confirm-sheet button")].find(b => b.textContent === "取消").click()');

for (const platform of ['ios', 'openharmony', 'android']) {
  const page = await browser('about:blank', 390, 844);
  try {
    await page.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + installBridge + ')(' + JSON.stringify(platform) + ')' });
    await page.navigate(origin);
    if (platform === 'android') {
      await page.navigate(new URL('#/widgets', origin).href);
      for (let i = 0; i < 60 && !await page.run('!!document.querySelector(".widget-pin")'); i++) await wait(80);
      await page.click('.widget-columns button:last-child');
      for (const [index, size] of [[2, 'medium'], [3, 'large'], [1, 'small']]) {
        await page.click('.widget-picker button:nth-child(' + index + ')');
        await wait(100);
        await page.click('.widget-pin');
        await wait(100);
        assert.deepEqual(await page.run('window.lastPin'), { size, columns: size === 'small' ? 2 : 5 });
        assert.equal(await page.run('!!document.querySelector(".widget-vehicle svg")'), false);
      }
      await page.run(`localStorage.removeItem('leapmore.native-demo-controls');
        sessionStorage.setItem('widget-test-effects', JSON.stringify([{vehicleId:'demo-c10', action:'climate-heat'}]))`);
      await page.navigate(new URL('?widget-control=climate&vehicle=demo:demo-c10', origin).href);
      await confirmTitle(page, '关闭空调');
      await page.reload();
      await confirmTitle(page, '关闭空调');
    } else {
      await confirmTitle(page, '鸣笛寻车');
      await cancel(page);
      await page.run('window.widgetPress({action:"climate"})');
      await confirmTitle(page, '空调');
      await cancel(page);
      if (platform === 'ios') {
        await page.run('window.widgetPress({action:"climate-heat",target:JSON.stringify(["demo","demo-c10","DEMO••8821"])})');
        await confirmTitle(page, '极速升温');
      }
    }
    console.log(platform + ' 桌面控车确认通过');
  } finally { await page.close(); }
}
