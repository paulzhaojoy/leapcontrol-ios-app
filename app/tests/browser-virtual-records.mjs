import assert from 'node:assert/strict';
import { browser, wait } from './cdp.mjs';

// Exercise the real records page against a large, local-only Vite demo fixture.
const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const b = await browser('about:blank', 390, 844);
const count = () => b.run("document.querySelectorAll('.record-block .trip-row').length");
async function until(expression) {
  for (let i = 0; i < 80; i++) {
    if (await b.run(expression)) return;
    await wait(75);
  }
  assert.fail(expression);
}
try {
  await b.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
  await b.send('Network.setCacheDisabled', { cacheDisabled: true });
  b.on('Fetch.requestPaused', async ({ requestId }) => {
    const { body, base64Encoded } = await b.send('Fetch.getResponseBody', { requestId });
    const source = base64Encoded ? Buffer.from(body, 'base64').toString() : body;
    const fixture = source.replace(/return \{\s*trips,\s*charges\s*\};/, `
      const repeat = row => Array.from({length: 1000}, (_, i) => ({
        ...row, id: row.id + '-large-' + i, startedAt: now, endedAt: now
      }));
      return { trips: repeat(trips[0]), charges: repeat(charges[0]) };`);
    await b.send('Fetch.fulfillRequest', { requestId, responseCode: 200,
      responseHeaders: [{ name: 'Content-Type', value: 'text/javascript' }], body: Buffer.from(fixture).toString('base64') });
  });
  await b.send('Fetch.enable', { patterns: [{ urlPattern: '*/src/data/demo.ts*', requestStage: 'Response' }] });
  await b.navigate(app);
  await until('!!document.querySelector(".app-view")');
  await b.run(`localStorage.setItem('leapmore.mode', '"demo"'); localStorage.setItem('leapmore.activeVehicle', '"demo-c10"');
    localStorage.setItem('leapmore.recordPeriod', '"month"');
    localStorage.setItem('leapmore.recordListViews', JSON.stringify({trips:'thumbnail',charges:'simple'}))`);
  await b.reload();
  for (const tab of ['trips', 'charges']) {
    await b.run(`location.hash = '/records?tab=${tab}'`);
    await until(`!!document.querySelector('.record-block a[href*="/${tab}/"][href$="-large-0"]')`);
    const topCount = await count();
    assert.ok(topCount <= 42);
    await b.run("document.querySelector('.app-view').scrollTop = 1e6");
    await until("!!document.querySelector('.record-block a[href$=\"-large-999\"]')");
    await wait(1100);
    assert.equal(await b.run("!!document.querySelector('.record-block a[href$=\"-large-0\"]')"), false);
    const bottomCount = await count();
    assert.ok(bottomCount <= 42 && bottomCount > 0);
    await b.run("document.querySelector('.app-view').scrollTop = 32000");
    await wait(350);
    const visible = `Array.from(document.querySelectorAll('.record-block a')).find(a => {
      const y = a.getBoundingClientRect().top; return y > 240 && y < 540;
    })`;
    await until(`!!(${visible})`);
    const target = await b.run(`(${visible}).hash`);
    await b.click('.record-list-heading [aria-label="卡片"]');
    await until(`!!document.querySelector('.record-block a.trip-card[href="${target}"]')`);
    await wait(350);
    assert.ok(await b.run(`(() => {
      const row = document.querySelector('.record-block a[href="${target}"]');
      return row && row.getBoundingClientRect().bottom > 0 && row.getBoundingClientRect().top < innerHeight;
    })()`));
    await b.click('.record-list-heading [aria-label="' + (tab === 'trips' ? '缩略图' : '列表') + '"]');
    await wait(350);
    const top = await b.run("document.querySelector('.app-view').scrollTop");
    await b.run(`document.querySelector('.record-block a[href="${target}"]').click()`);
    await until(`location.hash === ${JSON.stringify(target)} && !!document.querySelector('[data-page-back]')`);
    await wait(450);
    await b.click('.appbar [data-page-back]');
    await until(`!!document.querySelector('.record-block a[href="${target}"]')`);
    await wait(450);
    assert.ok(Math.abs(await b.run("document.querySelector('.app-view').scrollTop") - top) < 2);
    await b.run("document.querySelector('.app-view').scrollTop = 0");
    await until("!!document.querySelector('.record-block a[href$=\"-large-0\"]')");
    await b.click('.record-day summary');
    await until("!document.querySelector('.record-day[open]')");
    await b.click('.record-day summary');
    await until("!!document.querySelector('.record-day[open] .trip-row')");
    console.log(tab, { topCount, bottomCount, total: 1000 });
  }
  assert.deepEqual(b.errors, []);
} finally { await b.close(); }
