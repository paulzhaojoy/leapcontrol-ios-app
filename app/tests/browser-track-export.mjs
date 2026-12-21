import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browser, wait } from './cdp.mjs';

const app = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const output = process.env.LEAPMORE_TRACK_REVIEW;
const b = await browser('about:blank', 390, 844);
async function until(predicate) {
  for (let n = 0; n < 120; n++) {
    if (await b.run(predicate)) return;
    await wait(80);
  }
  assert.fail(predicate + '\n' + await b.run('document.body.innerText.slice(0,380)'));
}
async function screenshot(name) {
  if (!output) return;
  await wait(340);
  const { data } = await b.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(join(output, name + '.png'), Buffer.from(data, 'base64'));
}
const touch = (type, point) => b.send('Input.dispatchTouchEvent', { type, touchPoints: point ? [point] : [] });
async function swipe(selector) {
  const { x, y } = await b.run(`(() => {
    const row = document.querySelector(${JSON.stringify(selector)});
    row.scrollIntoView({ block:'center', behavior:'instant' });
    const rect = row.getBoundingClientRect();
    return {x:rect.right - 30, y:rect.top + rect.height / 2};
  })()`);
  for (const dx of [0, 16, 37, 68, 100, 141]) {
    await touch(dx ? 'touchMove' : 'touchStart', { x:x-dx, y });
    await wait(20);
  }
  await touch('touchEnd');
}
try {
  await b.send('Storage.clearDataForOrigin', { origin: new URL(app).origin, storageTypes: 'local_storage,indexeddb' });
  await b.navigate(app);
  await until('!!document.querySelector(".app-view")');
  await b.run(`localStorage.setItem('leapmore.mode', '"demo"');
    localStorage.setItem('leapmore.activeVehicle', '"demo-c10"');
    localStorage.setItem('leapmore.recordListViews', JSON.stringify({trips:'thumbnail',charges:'simple'}));`);
  await b.reload();
  await b.run(`window.files = []; const follow = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (!this.download) return follow.call(this);
      const name = this.download;
      fetch(this.href).then(r => r.blob()).then(blob => window.files.push({name,blob}));
    };
    location.hash = '/records'`);
  await until('!!document.querySelector(".trip-row .trip-thumbnail-route")');
  await b.run(`window.firstMap = document.querySelector('.trip-row .trip-thumbnail-route');
    window.firstList = document.querySelector('.record-panel');
    window.firstSummary = document.querySelector('.period-summary'); void 0`);
  const assertReused = async () => {
    await until('!!document.querySelector(".trip-row .trip-thumbnail-route")');
    assert.ok(await b.run(`firstMap === document.querySelector('.trip-row .trip-thumbnail-route') &&
      firstList === document.querySelector('.record-panel') && firstSummary === document.querySelector('.period-summary')`),
    'Retain the original list, summary and map nodes');
  };
  await b.click('.tabbar [aria-label=车辆]');
  await until('location.hash === "#/home" && !firstList.isConnected');
  await b.click('.tabbar [aria-label=记录]');
  await assertReused();
  await b.click('.record-tabs button:last-child');
  await until('!!document.querySelector(".trip-row[href*=charges]")');
  await swipe('.trip-row');
  await until('!!document.querySelector(".record-swipe[data-open=true] [aria-label=导出充电记录]")');
  await screenshot('charge-swipe');
  await b.click('.record-swipe[data-open=true] .record-export');
  await until('!!document.querySelector(".record-export-sheet .accent:enabled")');
  await b.click('.record-export-sheet .accent');
  await until('files.length === 1 && !document.querySelector("dialog[open]")');
  assert.match(await b.run('files[0].name'), /^leapmore-charge-\d+\.csv$/);
  assert.match(await b.run('files.pop().blob.text()'), /^type,source,date,distance_km,energy_kwh,coverage\r\ncharge,[^\r\n]+\r\n$/);
  await b.click('.record-tabs button:first-child');
  await assertReused();
  await swipe('.trip-row');
  await until('!!document.querySelector(".record-swipe[data-open=true] .record-export")');
  await screenshot('swipe');
  assert.ok(await b.run(`(() => {
    const row = document.querySelector('.record-swipe[data-open=true]');
    const actions = [...row.querySelectorAll('.record-row-actions button')];
    return actions.every(button => button.offsetHeight === row.offsetHeight && button.offsetWidth >= 80) &&
      actions.reduce((sum, button) => sum + button.offsetWidth, 0) === row.querySelector('.record-row-actions').offsetWidth;
  })()`));
  await b.click('.record-swipe[data-open=true] .record-export');
  await until('!!document.querySelector("dialog[open] .track-export-sheet .accent:enabled")');
  await screenshot('formats');
  await b.click('.track-export-sheet .accent');
  await until('files.length === 1 && !document.querySelector("dialog[open]")');
  const csv = await b.run('files[0].blob.text()');
  assert.match(await b.run('files[0].name'), /^leapmore-track-\d{8}-\d{6}\.csv$/);
  assert.match(csv, /^timestamp_utc,timestamp_ms,latitude,longitude,coordinate_system,/);
  const data = csv.trim().split('\r\n').slice(1);
  assert.ok(data.length > 5 && data.every(row => row.split(',').length === 10));
  if (output) await writeFile(join(output, 'example.csv'), csv);
  await b.click('.trip-row');
  await until('!!document.querySelector(".record-detail-header [aria-label=导出轨迹]")');
  await swipe('.trip-legs');
  await until('!!document.querySelector(".track-export-sheet")');
  await b.click('.track-export-sheet .ghost');
  await until('!document.querySelector("dialog[open]")');
  assert.equal(await b.run('files.length'), 1);
  await b.click('.record-detail-header [aria-label=导出轨迹]');
  await until('!!document.querySelector(".track-export-sheet")');
  await b.click('.track-export-sheet .seg button:last-child');
  await until('!!document.querySelector(".track-export-sheet .accent:enabled")');
  await b.click('.track-export-sheet .accent');
  await until('files.length === 2 && !document.querySelector("dialog[open]")');
  assert.equal(await b.run('files[1].name === files[0].name.replace(".csv",".png")'), true);
  assert.deepEqual(await b.run(`(async()=>{const blob=files[1].blob; const image=await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(image, 0, 0);
    // Sample the exported pixels, not the underlying interactive map. The old
    // grid-only poster had no green park areas in the demo illustration.
    const pixels = ctx.getImageData(84, 476, 912, 400).data;
    let parks = 0;
    for (let i=0; i<pixels.length; i+=4) {
      if (pixels[i] > 190 && pixels[i+1]-pixels[i] > 16 && pixels[i+1]-pixels[i+2] > 6) parks++;
    }
    return [blob.type, image.width, image.height > 1400, parks > 1000];})()`), ['image/png', 1080, true, true]);
  if (output) {
    const bytes = await b.run('new Promise(resolve=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.readAsDataURL(files[1].blob)})');
    await writeFile(join(output, 'poster.png'), Buffer.from(bytes.split(',')[1], 'base64'));
  }
  await b.click('.record-detail-header [data-page-back]');
  await assertReused();
  await b.click('.record-range-toggle');
  await b.click('.range-menu button:last-child');
  await until('document.querySelectorAll(".record-month").length > 1');
  await wait(380);
  await b.run('document.querySelectorAll(".record-month > button")[1].click()');
  await b.click('.record-day summary');
  await until('!!document.querySelector(".record-day[open] .trip-row")');
  const listState = () => b.run(`[location.hash, history.state.idx, document.querySelector('.app-view').scrollTop,
    document.querySelector('.record-month [aria-expanded=true]')?.dataset.pageFold,
    document.querySelector('.record-day[open]')?.dataset.pageFold,
    document.querySelector('.record-day[open] .trip-row')?.hash]`);
  for (const systemBack of [false, true]) {
    await b.run("document.querySelector('.record-day[open] .trip-row').scrollIntoView({ block: 'center' })");
    await wait(300);
    const before = await listState();
    assert.ok(before[3] && before[4] && before[5]);
    await b.click('.record-day[open] .trip-row');
    await until('!!document.querySelector(".record-detail-header [data-page-back]")');
    assert.equal(await b.run('history.state.idx'), before[1] + 1);
    if (systemBack) await b.run('history.back()');
    else await b.click('.record-detail-header [data-page-back]');
    await until('!!document.querySelector(".record-day[open] .trip-row")');
    await wait(350);
    assert.deepEqual(await listState(), before);
  }
  await b.click('.record-range-toggle');
  await b.run(`[...document.querySelectorAll('.range-menu button')].find(b => b.textContent.includes('本周')).click()`);
  await until('!!document.querySelector(".trip-row")');
  await b.run('location.hash="/mine"');
  await until('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="演示情景")');
  await b.run('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="演示情景").click()');
  const locationGrant = '.debug-grants label:nth-of-type(3) input';
  await until(`document.querySelector('${locationGrant}')?.checked`);
  await b.click(locationGrant);
  await until(`document.querySelector('${locationGrant}')?.checked === false`);
  await b.run('location.hash="/records"');
  await until('!!document.querySelector(".trip-row")');
  assert.equal(await b.run('firstList.isConnected || !!document.querySelector(".record-export,.trip-thumbnail-route")'), false,
    'Changing location permissions must discard the cached DOM and export controls');
  await b.click('.trip-row');
  await until('!!document.querySelector(".record-detail-header")');
  assert.equal(await b.run('!!document.querySelector(".record-detail-header [aria-label=导出轨迹]")'), false);
  await b.run(`window.loginShown = false;
    new MutationObserver(() => { if (document.querySelector('.login, .welcome-sheet')) loginShown = true; })
      .observe(document.body, {childList:true, subtree:true});
    history.pushState({idx: history.state.idx + 1, key: 'stale-login'}, '', '#/login');
    history.pushState({idx: history.state.idx + 1, key: 'after-login'}, '', '#/home');
    history.back()`);
  await until('location.hash === "#/home" && !!document.querySelector(".home-screen")');
  assert.equal(await b.run('loginShown'), false);
  assert.deepEqual(b.errors, []);
  console.log('记录页复用、行程和充电切换、左滑导出 CSV、详情导出 PNG 与返回复用通过');
} finally {
  await b.close();
}
