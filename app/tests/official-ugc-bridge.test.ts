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
  // 评论提交表单字段对齐官方 App：pid=-1、uIdReply=-1、apiCommentId=0、deviceId、token 等 13 项
  assert.match(ugc, /pid: '-1'/);
  assert.match(ugc, /uIdReply: '-1'/);
  assert.match(ugc, /apiCommentId: '0'/);
  assert.match(ugc, /deviceId: deviceId\(\)/);
  assert.match(ugc, /topRankId: infoId/);
  assert.match(ugc, /token: ''/);
  assert.doesNotMatch(ugc, /pId: ''/);
  assert.doesNotMatch(ugc, /content: content/);
  assert.doesNotMatch(ugc, /delegationToken: ''/);
  assert.doesNotMatch(ugc, /versionNumber: '1\.22\.77'/);
  assert.doesNotMatch(ugc, /commentSource: 'app'/);
  // 评论已关闭的资讯（commentStatus=0）不挂写评论底栏；先读取详情确认评论开关
  assert.match(ugc, /\/information\/getInformationDetail/);
  assert.match(ugc, /\/infoUserPosted\/get/);
  assert.match(ugc, /commentStatus/);
  assert.match(ugc, /commentsClosed/);
  assert.match(ugc, /__lpHideDownloadBars/);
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
