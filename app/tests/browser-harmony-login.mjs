import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

const base = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
function fixture() {
  window.CapacitorCustomPlatform = { name: 'openharmony' };
  Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
  const plugins = { App: ['getInfo'], LeapNet: ['request'], LeapVault: ['get'], LeapSettings: ['diagnosticEnvironment', 'saveText'] };
  window.Capacitor = {
    PluginHeaders: Object.entries(plugins).map(([name, methods]) => ({ name, methods: methods.map(name => ({ name, rtype: 'promise' })) })),
    nativePromise: async (name, op, options) => {
      if (name === 'LeapNet') {
        const path = new URL(options.url).pathname;
        if (path.endsWith('sendmessagecode')) return { status: 200, data: '{"code":0}' };
        if (path.endsWith('check_login_with_phone')) {
          if (!window.testVehicleFailure) throw { code: 'HARMONY_HTTP_2300006', message: 'private-network-message' };
          return { status: 200, data: JSON.stringify({ code: 0, data: { token: 'test-secret', accountId: 'test-user-id' } }) };
        }
        if (path.endsWith('account/v1/login')) throw { code: 'HARMONY_HTTP_2300060' };
        return { status: 404, data: '' };
      }
      if (name === 'App') return { version: 'fixture', build: '1' };
      if (op === 'diagnosticEnvironment') return { os: 'OpenHarmony fixture', sdk: 26, activeNetwork: true, validated: true, wifi: true };
      if (op === 'saveText') { window.testReport = options.text; return { saved: true }; }
      return {};
    },
  };
}
const tab = await browser('about:blank');
async function until(expr) {
  for (let n = 0; n < 100; n++) { if (await tab.run(expr)) return; await wait(80); }
  throw Error('未满足预期 ' + expr);
}
const fill = (label, value) => tab.run(`(() => { const input = document.querySelector('[aria-label="${label}"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});
  input.dispatchEvent(new Event('input',{bubbles:true})); })()`);
const click = text => tab.run(`[...document.querySelectorAll('button,a')].find(n=>n.textContent.trim()===${JSON.stringify(text)}).click()`);
try {
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: '(' + fixture.toString() + ')()' });
  await tab.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'local_storage,indexeddb' });
  await tab.navigate(base + '#/login');
  await until("!!document.querySelector('[aria-label=同意条款]')");
  await tab.click('[aria-label=同意条款]');
  await fill('手机号', '13800001234'); await click('获取验证码');
  await until("document.body.innerText.includes('验证码已发送')");
  await fill('验证码', '123');
  assert.equal(await tab.run('document.querySelector(".login form [type=submit]").disabled'), true);
  await tab.click('.login-back');
  await until('!!document.querySelector("#login-phone")');
  await fill('手机号', '13800005678');
  await click('获取验证码');
  await until("document.body.innerText.includes('**** 5678')");
  assert.equal(await tab.run('document.querySelector("#login-code").value'), '');
  await fill('验证码', '654321'); await click('登录');
  await until("document.body.innerText.includes('域名解析失败（鸿蒙 2300006）')");
  await tab.run('window.testVehicleFailure=true');
  await click('登录');
  await until("document.body.innerText.includes('获取车辆服务授权失败。安全连接或证书校验失败')");
  await click('故障诊断与导出');
  await until("document.body.innerText.includes('最近失败')");
  await click('检测网络与车辆');
  await until("document.body.innerText.includes('已收到 HTTP 响应')");
  await click('导出报告');
  await click('导出 TXT');
  await until('!!window.testReport');
  const report = await tab.run('window.testReport');
  assert.match(report, /network\s+connected/);
  assert.match(report, /webViewOnline\s+false/);
  assert.match(report, /lastLoginFailure[^\r\n]*"stage":"vehicle-auth"/);
  assert.match(report, /lastLoginFailure[^\r\n]*"activeNetwork":true/);
  assert.match(report, /lastLoginFailure[^\r\n]*"nativeCode":2300060/);
  assert.doesNotMatch(report, /test-secret|test-user-id|13800001234|13800005678|654321|private-network-message/);
  await tab.run('location.hash="/login"');
  await until("document.body.innerText.includes('使用演示账号')");
  await click('使用演示账号');
  await until("document.body.innerText.includes('进入车辆')");
  await click('进入车辆');
  await until("location.hash === '#/home'");
  await tab.run("localStorage.setItem('leapmore.experimentalLiquidGlass', 'true')");
  await tab.reload();
  await until('!!document.querySelector(".tabbar")');
  assert.equal(await tab.run('!!document.querySelector(".tabbar.nav-glass")'), false, 'HarmonyOS ignores the previously enabled glass experiment');
  await tab.run('location.hash="/mine/experiments"');
  await until('!!document.querySelector("[role=switch][aria-label=自动签到]")');
  assert.equal(await tab.run('!!document.querySelector("[aria-label=液态玻璃底栏]")'), false, 'HarmonyOS no longer exposes a glass experiment switch');
  await tab.run('location.hash="/records-source"');
  for (const [stored, expected] of [['phone','off'],['hybrid','ha']]) {
    await tab.run(`localStorage.setItem('leapmore.source', ${JSON.stringify(JSON.stringify(stored))})`);
    await tab.reload();
    await until(`JSON.parse(localStorage.getItem('leapmore.source')) === ${JSON.stringify(expected)} && document.querySelectorAll('.source-opt').length === 4`);
    assert.deepEqual(await tab.run("[...document.querySelectorAll('.source-opt')].map(row=>[row.querySelector('b').textContent,row.disabled,row.getAttribute('aria-pressed')])"),
      [['App 后台记录',true,'false'],['HA 同步',false,String(expected==='ha')],['App 后台记录 + HA 同步',true,'false'],['关闭记录',false,String(expected==='off')]]);
    assert.equal(await tab.run("[...document.querySelectorAll('.source-opt:disabled')].every(row=>row.innerText.includes('无法使用')&&row.getAttribute('aria-description')?.includes('后台持续采集车况'))"), true);
  }
  await tab.click('.source-opt:last-of-type');
  await until("JSON.parse(localStorage.getItem('leapmore.source')) === 'off'");
  await tab.run('location.hash="/background-guide"');
  await until("document.body.innerText.includes('鸿蒙版无法在后台持续采集车况')");
  console.log('鸿蒙模拟桥回归通过：登录与网络诊断、App 后台记录禁用、旧版数据源迁移和 HA 同步入口。');
} finally { await tab.close(); }
