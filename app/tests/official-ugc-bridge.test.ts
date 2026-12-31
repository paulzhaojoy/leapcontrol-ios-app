import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

const app = resolve(import.meta.dirname, '..');
const read = (path: string) => readFileSync(resolve(app, path), 'utf8');

test('official UGC detail bridge is packaged and injected by the iOS official page plugin', () => {
  const ugc = read('public/ugc-bridge.js');
  assert.match(ugc, /写评论\.\.\./);
  assert.match(ugc, /dynamic-details/);
  assert.match(ugc, /community-detail/);
  assert.match(ugc, /'userPost'/);
  assert.match(ugc, /'information'/);
  assert.match(ugc, /'\/comment\/save'/);
  assert.match(ugc, /'\/comment\/list'/);
  assert.match(ugc, /XFX-CDN-CROSS-NODE/);
  assert.match(read('vite.config.ts'), /'ugc-bridge\.js'/);
  const plugin = read('native/ios/LeapOfficialPagePlugin.swift');
  assert.match(plugin, /forResource: "ugc-bridge"/);
  assert.match(plugin, /injectionTime: \.atDocumentEnd/);
});

test('official bridge exposes community H5 version/media capabilities and hides download bars only', () => {
  const bridge = read('public/reservation-bridge.js');
  for (const name of ['getLpAppVersionData', 'canScroll', 'canVideoAutoplay', 'LPMGetThumbImg',
    'LPMOpenNativeNewPhotoPicker', 'LPMPreviewImageAndVideo', 'LPMUploadImageOrVideoToOSS', '__lpHideDownloadBars']) {
    assert.match(bridge, new RegExp('window\\.' + name + '\\s*='), name);
  }
  assert.match(bridge, /versionName/);
  assert.match(bridge, /#downloadAppBtn/);
  assert.match(bridge, /下载App/);
});
