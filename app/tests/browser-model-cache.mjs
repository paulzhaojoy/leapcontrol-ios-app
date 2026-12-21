// Optional compatibility check using the locally available viewer from the demo assets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { zipSync } from 'fflate';
import { browser } from './cdp.mjs';

const base = process.env.LEAPMORE_DEMO_ORIGIN ?? 'http://127.0.0.1:5175/';
const h5 = readFileSync(new URL('../public/car3d-demo/index.js', import.meta.url));
const pack = entries => Buffer.from(zipSync(entries)).toString('base64');
const tab = await browser(new URL('/@vite/client', base).href);
try {
  await tab.send('Page.bringToFront');
  const run = await tab.run(`(async () => {
    const { prepareCloud3D, sendViewerAssets } = await import('/src/data/cloud/cloud3d.ts');
    const { modelCacheId } = await import('/src/data/cloud/modelCache.ts');
    const id = 'test-model-cache-' + crypto.randomUUID();
    const unpack = text => Uint8Array.from(atob(text), char => char.charCodeAt(0)).buffer;
    const client = { get3DPackages: async () => ({ h5: unpack(${JSON.stringify(pack({ 'index.js': h5 }))}),
      src: unpack(${JSON.stringify(pack({ 'C01_2023改款/C01_2023改款_full_car.fbx': new Uint8Array([1]) }))}),
      modelParam: { carType: 'C01', year: '2023改款' } }) };
    try {
      const fresh = await prepareCloud3D(client, id);
      const cache = await caches.open('cloud3d-v6-' + fresh.webId);
      const url = name => new URL(name, fresh.url).href;
      const original = await (await cache.match(url('index.js'))).text();
      const patched = await (await cache.match(url('index.c01-v1.js'))).text();
      const manifest = await (await cache.match(url('manifest.json'))).json();
      delete manifest.viewerSha256;
      await cache.put(url('manifest.json'), new Response(JSON.stringify(manifest)));
      await cache.delete(url('index.c01-v1.js'));
      const events = [];
      const cached = await prepareCloud3D({ get3DPackages: () => { throw Error('Unexpected download'); } }, id,
        undefined, undefined, (step, facts) => events.push({ step, facts }));
      const checked = [];
      await prepareCloud3D({ get3DManifest: async () => { throw Error('UnknownHostException'); },
        get3DPackages: () => { throw Error('Unexpected download'); } }, id,
        undefined, undefined, (step, facts) => checked.push({ step, facts }), true);
      if (!checked.some(event => event.step === 'manifestCheckError' && event.facts.kind === 'dns')) throw Error('Missing live manifest failure');
      let entries;
      await sendViewerAssets({postMessage: message => { entries = message.files.map(([path]) => path.split('/').pop()); }},
        fresh.webId, cached.params);
      const repairedCache = await (await cache.match(url('index.c01-v1.js'))).text() === patched;
      // Exercise the shipped wrapper with the fast-worker ordering, independently of the FBX fixture.
      await cache.put(url('index.c01-v1.js'), new Response(
        'window.newInit = config => { if (JSON.parse(config).year !== "2023改款") throw Error("Year changed"); window.onFullCarLoaded(); setTimeout(window.onFirstFrame, 300); };',
        { headers: { 'Content-Type': 'text/javascript' } }));
      const frame = document.createElement('iframe');
      frame.sandbox = 'allow-scripts';
      frame.style.cssText = 'position:fixed;inset:0;width:100%;height:100%';
      const signals = [];
      const ready = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error('Viewer did not become ready: ' + signals.join(','))), 5000);
        function observe(event) {
          if (event.source !== frame.contentWindow || event.origin !== 'null') return;
          if (event.data?.t === 'runtime-error' || event.data?.t === 'err') reject(Error('Wrapper failed: ' + JSON.stringify(event.data)));
          if (['viewer-boot', 'first', 'full', 'ready'].includes(event.data?.t)) signals.push(event.data.t);
          if (event.data?.t === 'ready') {
            clearTimeout(timer);
            window.removeEventListener('message', observe);
            resolve();
          }
        }
        window.addEventListener('message', observe);
        frame.onload = () => sendViewerAssets(frame.contentWindow, cached.webId, cached.params).catch(reject);
      });
      frame.srcdoc = cached.document;
      document.body.append(frame);
      try { await ready; } finally { frame.remove(); }
      return { freshPatched: new URL(fresh.url).searchParams.get('c01Compat'), cachedPatched: new URL(cached.url).searchParams.get('c01Compat'),
        originalPreserved: original.includes('new CarModelModules('), corrected: !patched.includes('new CarModelModules('),
        repairedCache, entries, events, signals };
    } finally { await caches.delete('cloud3d-v6-' + await modelCacheId(id)); }
  })()`);
  assert.equal(run.freshPatched, '1');
  assert.equal(run.cachedPatched, '1');
  assert.ok(run.originalPreserved && run.corrected && run.repairedCache);
  assert.ok(run.entries.includes('index.c01-v1.js') && !run.entries.includes('index.js'));
  assert.ok(run.events.some(event => event.step === 'hit'));
  assert.equal(run.events.find(event => event.step === 'viewerBuild').facts.c01Compat, true);
  assert.deepEqual(run.signals, ['viewer-boot', 'full', 'first', 'ready']);
  const years = await tab.run(`(async () => {
    const values = [];
    window.viewerAsset = () => 'data:text/javascript,export default {}';
    window.newInit = config => { values.push(JSON.parse(config)); };
    for (const params of ['car=C10&year=2024', 'car=B10&year=2101', 'car=C01']) {
      window.viewerParams = params;
      await import('/viewer/view.js?' + params);
    }
    return values.map(cfg => [cfg.carType, cfg.year ?? null]);
  })()`);
  assert.deepEqual(years, [['C10', 2024], ['B10', 2101], ['C01', null]]);
  await tab.reload();
  const native = await tab.run(`(async () => {
    const folders = new Set();
    const removed = [];
    window.androidBridge = {};
    window.Capacitor = {
      PluginHeaders: [{ name: 'Filesystem', methods: [{ name: 'rmdir', rtype: 'promise' }] }],
      nativePromise: async (plugin, method, { path, directory, recursive }) => {
        if (plugin !== 'Filesystem' || method !== 'rmdir' || directory !== 'DATA' || !recursive) throw Error('Unexpected filesystem call');
        removed.push(path);
        if (path === 'cloud3d2') throw Error('No such directory');
        if (!folders.delete(path)) throw Object.assign(Error('Missing directory'), { code: 'OS-PLUG-FILE-0008' });
      },
    };
    const { clearCloud3DCache, writeModelCache } = await import('/src/data/cloud/modelCache.ts');
    const client = { cancelQueries: async () => {}, getQueriesData: () => [], removeQueries: () => {} };
    let finishWrite;
    const writing = writeModelCache(() => new Promise(resolve => { finishWrite = resolve; }).then(() => folders.add('cloud3d-v6')));
    const clearing = clearCloud3DCache(client);
    await new Promise(resolve => setTimeout(resolve, 25));
    const callsBeforeWriteFinished = removed.length;
    finishWrite();
    await writing;
    return { callsBeforeWriteFinished, cleared: await clearing, empty: !folders.size,
      repeated: await clearCloud3DCache(client), removed };
  })()`);
  assert.deepEqual(native, {
    callsBeforeWriteFinished: 0, cleared: true, empty: true, repeated: false,
    removed: ['cloud3d-v6', 'cloud3d2', 'cloud3d-v6', 'cloud3d2'],
  });
  console.log('C01 fresh install and offline upgrade of a legacy cache both select the corrected viewer.');
  console.log('Native cache cleanup waits for disk writes and distinguishes missing directories from deletion.');
} finally { await tab.close(); }
