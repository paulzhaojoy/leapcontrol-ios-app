import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { browser, wait } from './cdp.mjs';

const base = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const tab = await browser('about:blank', 320, 700);
const title = () => tab.run('[...document.querySelectorAll("dialog[open] h2")].at(-1)?.textContent ?? ""');
const notice = () => tab.run('document.querySelector(".app-update-notice [role=status]")?.textContent ?? ""');
const about = () => tab.click('.app-update-notice a');
async function until(check) {
  for (let i = 0; i < 80; i++) { if (await check()) return; await wait(75); }
  throw Error('Unexpected screen: ' + await tab.run('document.body.innerText'));
}
async function click(label) {
  const button = `[...document.querySelectorAll('button,a')].find(b => b.getClientRects().length && b.textContent.trim() === ${JSON.stringify(label)})`;
  await until(() => tab.run(`!!(${button})`));
  await tab.run(`(${button}).click()`); await wait(180);
}
const positions = () => tab.run(`[...document.querySelectorAll('.about-brand,.about-update-actions > *, .about-channels a,.about-update-settings,.about-website,.about-license')].map(el => {
  const {x,y,width,height} = el.getBoundingClientRect();
  return [x,y,width,height].map(Math.round);
})`);
const probeStatus = name => tab.run(`[...document.querySelectorAll('.about-probe')].find(el => el.textContent.includes(${JSON.stringify(name)}))?.innerText ?? ''`);
async function reopen() {
  await tab.run(`window.testVisibility('hidden'); window.testVisibility('visible'); window.testVisibility('visible');`);
  await wait(150);
}
try {
  await tab.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    let visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { get: () => visibility });
    window.testVisibility = state => { visibility = state; document.dispatchEvent(new Event('visibilitychange', { bubbles: true })); };
    const original = window.fetch.bind(window);
    window.queries = { github: 0, gitcode: 0 };
    let releaseGate;
    window.holdUpdate = () => {
      releaseGate = new Promise(resolve => {
        window.finishUpdate = () => { releaseGate = undefined; resolve(); };
      });
    };
    window.fetch = async (url, options) => {
      const host = new URL(url, location.href).hostname;
      if (['github.com', 'gitcode.com', 'pan.quark.cn', 'leapmore.mirato66.cloud'].includes(host)) {
        if (sessionStorage.getItem('fixtureOffline')) throw new TypeError('Failed to fetch');
        if (String(url).includes('/download/') && options.method !== 'HEAD') throw Error('Unexpected package download');
        if (host === 'github.com' && !String(url).includes('/download/') && options.method === 'HEAD') return new Response(null, {status: 405});
        const status = host === 'gitcode.com' ? 503 : host === 'pan.quark.cn' ? 404 : 200;
        return new Response(null, {status});
      }
      if (!['api.github.com', 'api.gitcode.com'].includes(host)) return original(url, options);
      const github = host === 'api.github.com';
      window.queries[github ? 'github' : 'gitcode']++;
      await releaseGate;
      if (sessionStorage.getItem('fixtureOffline')) throw new TypeError('Failed to fetch');
      const tag = github ? sessionStorage.getItem('fixtureTag') || 'v99.1.0' : 'v0.1.1';
      const repo = 'https://github.com/MiRaToo/LeapMore/releases';
      return Response.json([{ tag_name: tag, ...(github ? { html_url: repo + '/tag/' + tag,
        body: tag === 'v99.2.0' ? '修复显示问题' :
          '### 行程记录\\n- **修复记录结束判断**\\n- 记住返回来源' + '\\n- 一条较长的更新说明'.repeat(50) } : {}),
        assets: [{ name: 'test.apk', ...(github ? { browser_download_url: repo + '/download/' + tag + '/test.apk' } : {}) }] }]);
    };
  ` });
  await tab.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'local_storage' });
  await tab.navigate(base + '#/welcome');
  await until(async () => await title() === '欢迎使用 LeapMore');
  assert.deepEqual(await tab.run('queries'), { github: 1, gitcode: 1 });
  await click('我知道了');
  await until(async () => await title() === '');
  assert.equal(await notice(), '');
  await click('使用演示账号');
  await until(() => tab.run('document.body.innerText.includes("进入车辆")'));
  assert.equal(await notice(), '');
  await click('进入车辆');
  await until(async () => await notice() === '发现新版本 v99.1.0');
  assert.equal(await title(), '');
  await tab.run(`document.querySelector('.name-btn').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))`);
  await until(() => tab.run('document.activeElement?.getAttribute("aria-label") === "车辆昵称"'));
  await until(async () => await notice() === '');
  await tab.run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await until(async () => await notice() === '发现新版本 v99.1.0');
  await tab.click('.app-update-notice [aria-label="稍后提醒"]');
  assert.equal(await notice(), '');

  await tab.run('location.hash="/charging"; window.holdUpdate()');
  await until(() => tab.run('!!document.querySelector(\'[aria-label="预约充电"]\')'));
  await reopen();
  await tab.click('.charge-options [aria-label="预约充电"]');
  await tab.click('[aria-label="充电重复日期"] [aria-label="周一"]');
  await tab.click('[aria-label="充电时段"]');
  await until(async () => await title() === '充电时段');
  await tab.run('window.finishUpdate()');
  await wait(150);
  assert.equal(await title(), '充电时段');
  assert.equal(await notice(), '');
  await click('确定');
  await until(async () => await title() === '预约充电');
  assert.equal(await notice(), '', '填写预约草稿期间延后更新');
  await click('保存预约');
  await until(async () => (await title()).includes('确认保存预约充电'));
  assert.match(await tab.run('document.querySelector(".confirm-sheet .confirm-desc").textContent'), /保存后仍为关闭/);
  assert.equal(await notice(), '');
  await click('取消');
  await tab.run('location.hash="/home"');
  await until(async () => await notice() === '发现新版本 v99.1.0');

  await tab.run('window.holdUpdate()');
  await reopen();
  await tab.click('.hero-actions [aria-label="解锁车门"]');
  await until(async () => (await title()).includes('确认解锁车门'));
  await tab.run('window.finishUpdate()');
  await wait(150);
  assert.match(await title(), /确认解锁车门/);
  assert.equal(await notice(), '');
  await click('取消');
  await until(async () => await notice() === '发现新版本 v99.1.0');
  await about();
  await until(() => tab.run('document.querySelector(".settings-title")?.textContent === "关于 LeapMore"'));
  assert.equal(await notice(), '');
  assert.match(await tab.run('document.querySelector(".about-sheet").innerText'), /发现新版本 v99\.1\.0/);
  assert.deepEqual(await tab.run('[...document.querySelectorAll(".about-sheet a")].map(a => a.href)'), [
    'https://github.com/MiRaToo/LeapMore/releases/download/v99.1.0/test.apk',
    'https://leapmore.mirato66.cloud/',
    'https://github.com/MiRaToo/LeapMore/releases/tag/v99.1.0', 'https://gitcode.com/MiraRato/LeapMore',
    'https://pan.quark.cn/s/9e6168a73f21',
  ]);

  assert.equal(await tab.run('document.querySelector(".about-channels a[href*=gitcode]").textContent'), 'GitCode 镜像仓库');
  assert.equal(await tab.run('document.querySelector(".about-channels a:last-child").textContent'), '夸克网盘备用下载');
  assert.equal(await tab.run('!!document.querySelector(".about-channels + .about-update-settings [role=switch]")'), true);
  assert.doesNotMatch(await tab.run('document.querySelector(".about-sheet").innerText'), /GitCode 是同步镜像|发布页和备用下载/);
  assert.deepEqual(await tab.run('queries'), { github: 3, gitcode: 3 });
  await click('查看详情');
  assert.equal(await tab.run('document.querySelector(".about-release-notes li strong").textContent'), '修复记录结束判断');
  const notesHeight = () => tab.run('document.querySelector(".about-release-notes").offsetHeight');
  const collapsedHeight = await notesHeight();
  assert.ok(collapsedHeight < 200);
  await click('展开全部');
  assert.ok(await notesHeight() > 700);
  await click('收起');
  assert.equal(await notesHeight(), collapsedHeight);
  await click('展开全部');
  await tab.click('.about-check-details [aria-label=关闭]');
  await click('查看详情');
  assert.equal(await notesHeight(), collapsedHeight);
  await click('此版本不再提示');
  await until(() => tab.run('location.hash === "#/home"'));
  await tab.click('[aria-label="我的"]'); await wait(210);
  await reopen();
  assert.equal(await notice(), '');
  assert.equal(await title(), '');
  await click('关于 LeapMore');
  await wait(300);
  const before = await positions();
  await tab.run('window.holdUpdate()');
  await click('检查更新');
  assert.deepEqual(await positions(), before, '检查中保持布局');
  await tab.run('window.finishUpdate()');
  await until(() => tab.run('document.querySelector(".about-update-actions button").ariaBusy === "false"'));
  assert.deepEqual(await positions(), before, '检查完成保持布局');
  await click('查看详情');
  assert.match(await probeStatus('GitCode'), /HTTP 503/);
  assert.match(await probeStatus('夸克'), /链接不存在 · HTTP 404/);
  assert.match(await probeStatus('官网'), /可访问 · HTTP 200/);
  assert.match(await probeStatus('GitHub'), /可访问 · HTTP 200/);
  await tab.click('.about-check-details [aria-label=关闭]');
  await tab.click('.settings-back [data-page-back]'); await until(() => tab.run('location.hash === "#/mine"'));
  await tab.run('sessionStorage.setItem("fixtureTag", "v99.2.0")');
  await reopen();
  await until(async () => await notice() === '发现新版本 v99.2.0');
  await tab.click('.app-update-notice [aria-label="稍后提醒"]');
  await click('关于 LeapMore');
  await tab.click('.about-sheet [role=switch]');
  await tab.click('.settings-back [data-page-back]'); await until(() => tab.run('location.hash === "#/mine"'));
  await tab.reload();
  await until(async () => (await tab.run('queries.github')) === 1);
  assert.equal(await title(), '');
  assert.equal(await notice(), '');
  await click('关于 LeapMore');
  assert.equal(await tab.run('document.querySelector(".about-sheet [role=switch]").getAttribute("aria-checked")'), 'false');
  assert.equal(await tab.run('document.querySelector(".about-sheet a[href*=mirato66]").href'), 'https://leapmore.mirato66.cloud/');
  await tab.run('sessionStorage.setItem("fixtureOffline", "1")');
  await wait(300);
  const onlineLayout = await positions();
  await click('检查更新');
  await until(async () => (await tab.run('document.body.innerText')).includes('暂时无法查询发布版本'));
  assert.deepEqual(await positions(), onlineLayout, '离线错误保持布局');
  await click('查看详情');
  await until(async () => (await probeStatus('下载 v')).includes('无法连接'));
  assert.equal(await tab.run('document.querySelector(".about-notes-body").innerText'), '修复显示问题');
  assert.equal(await tab.run('!!document.querySelector(".about-notes-header button")'), false);
  assert.equal(await tab.run('document.querySelector(".about-sheet a.update-destination.secondary").href'),
    'https://github.com/MiRaToo/LeapMore/releases/download/v99.2.0/test.apk');
  assert.equal(await tab.run('document.querySelector(".about-sheet a[href*=quark]").href'), 'https://pan.quark.cn/s/9e6168a73f21');
  await tab.click('.about-check-details [aria-label=关闭]');
  await tab.click('.about-sheet [role=switch]');
  await tab.click('.settings-back [data-page-back]'); await until(() => tab.run('location.hash === "#/mine"'));
  await reopen();
  assert.equal(await title(), '');
  await tab.run(`sessionStorage.removeItem("fixtureOffline"); sessionStorage.setItem("fixtureTag", ${JSON.stringify('v' + version)})`);
  await reopen();
  assert.equal(await title(), '');
  await click('关于 LeapMore');
  await click('检查更新');
  await until(async () => (await tab.run('document.body.innerText')).includes('当前已是最新版本'));
  assert.equal(await tab.run('!!document.querySelector(".about-release-notes")'), false);
  assert.ok((await tab.run('document.querySelector(".about-sheet a.update-destination.secondary").textContent')).includes(`下载 v${version} · APK`));
  await tab.click('.settings-back [data-page-back]'); await until(() => tab.run('location.hash === "#/mine"'));
  await click('演示情景');
  await tab.click('dialog[open] [aria-label="模拟有更新版本"]');
  await click('完成');
  await click('关于 LeapMore');
  assert.match(await tab.run('document.querySelector(".about-check-result [role=status]").textContent'), /发现新版本 v[\d.]+ · 模拟/);
  await click('查看详情');
  assert.equal(await tab.run('document.querySelector(".about-release-notes li strong").textContent'), '新增手动结束');
  assert.equal(await tab.run('!!document.querySelector(".about-update-actions button.update-destination:disabled")'), true);
  assert.equal(await tab.run('!!document.querySelector(".about-skip-update")'), false);
  await tab.click('.about-check-details [aria-label=关闭]');
  await tab.click('.settings-back [data-page-back]'); await until(() => tab.run('location.hash === "#/mine"'));
  await click('演示情景');
  await tab.click('dialog[open] [aria-label="模拟有更新版本"]');
  await click('完成');
  await click('关于 LeapMore');
  assert.equal(await tab.run('!!document.querySelector(".about-release-notes")'), false);
  assert.deepEqual(tab.errors, []);
  console.log('登录、预约和控车期间延后提示，关于页更新说明、下载入口、提醒设置和模拟更新通过。');
} finally { await tab.close(); }
