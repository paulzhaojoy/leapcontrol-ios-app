#!/usr/bin/env node
/**
 * 通过 GitHub REST API 把本仓库推上去并触发「iOS IPA」构建，下载 .ipa。
 * 适用于 github.com 主站被拦截、只有 api.github.com 可达的环境。
 *
 * 用法:
 *   GH_TOKEN=<PAT> node scripts/publish-ios.mjs
 *   GH_TOKEN=<PAT> node scripts/publish-ios.mjs --watch            # 只轮询并下载
 *   GH_TOKEN=<PAT> RUN_ID=<id> node scripts/publish-ios.mjs --watch # 断点续跑
 *
 * PAT 需 classic token，勾选 repo + workflow。Token 只从环境变量读取，不落盘。
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TOKEN = process.env.GH_TOKEN || '';
const REPO = process.env.REPO_NAME || 'leapcontrol-ios-app';
const WORKFLOW = process.env.WORKFLOW || 'ios-ipa.yml';
const RUN_NAME = process.env.RUN_NAME || 'iOS IPA';
const ART_PREFIX = process.env.ART_PREFIX || 'LeapControl-iOS';
const COMMIT_MSG = process.env.COMMIT_MSG || 'LeapControl fork: selfhost trip/charge sync + selfhost bundle id';
const WATCH_ONLY = process.argv.includes('--watch');
const API = 'https://api.github.com';
const DIST = path.join(ROOT, 'dist');

if (!TOKEN) { console.error('缺少 GH_TOKEN 环境变量'); process.exit(2); }

const H = {
  Authorization: 'Bearer ' + TOKEN,
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'leapcontrol-publisher',
};
async function api(method, url, body, raw = false) {
  const opt = { method, headers: { ...H } };
  if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  let lastErr;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await fetch(API + url, opt);
      if (r.status >= 500) throw new Error('HTTP ' + r.status);
      if (raw) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return { status: r.status, data: Buffer.from(await r.arrayBuffer()), headers: r.headers };
      }
      let data = null;
      const txt = await r.text();
      try { data = txt ? JSON.parse(txt) : null; } catch { data = txt; }
      if (!r.ok) {
        const msg = (data && data.message) || txt || r.statusText;
        const err = new Error(method + ' ' + url + ' → ' + r.status + ' ' + msg);
        err.status = r.status; throw err;
      }
      return { status: r.status, data, headers: r.headers };
    } catch (e) {
      if (e.status && e.status < 500) throw e;
      lastErr = e;
      if (attempt < 4) { log('    (网络重试 ' + (attempt + 1) + '/4: ' + e.message + ')'); await sleep(2000 * (attempt + 1)); }
    }
  }
  throw lastErr;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);

async function main() {
  const { data: me } = await api('GET', '/user');
  const owner = me.login;
  log('==> GitHub 账号:', owner, '(', me.type, ')');

  let repo;
  try {
    ({ data: repo } = await api('POST', '/user/repos', {
      name: REPO, description: '零控 · LeapMore 改造版（行程/充电自有云同步）',
      private: process.env.REPO_PRIVATE === 'true', auto_init: true,
    }));
    log('==> 已创建仓库:', repo.full_name);
  } catch (e) {
    if (e.status !== 422) throw e;
    ({ data: repo } = await api('GET', `/repos/${owner}/${REPO}`));
    log('==> 复用已有仓库:', repo.full_name);
  }
  const R = `/repos/${owner}/${REPO}`;

  if (!WATCH_ONLY) {
    const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' })
      .trim().split('\n').filter(Boolean);
    log('==> 待上传文件:', files.length);
    const blobs = [];
    let idx = 0;
    async function worker() {
      while (idx < files.length) {
        const i = idx++;
        const f = files[i];
        const content = fs.readFileSync(path.join(ROOT, f));
        const { data } = await api('POST', `${R}/git/blobs`, { content: content.toString('base64'), encoding: 'base64' });
        blobs[i] = { path: f, mode: f.endsWith('.sh') ? '100755' : '100644', type: 'blob', sha: data.sha };
      }
    }
    await Promise.all(Array.from({ length: 6 }, worker));
    log('==> blob 上传完成');

    const { data: ref } = await api('GET', `${R}/git/ref/heads/main`);
    const { data: tree } = await api('POST', `${R}/git/trees`, { tree: blobs });
    const { data: commit } = await api('POST', `${R}/git/commits`, {
      message: COMMIT_MSG, tree: tree.sha, parents: [ref.object.sha],
    });
    await api('PATCH', `${R}/git/refs/heads/main`, { sha: commit.sha });
    log('==> 已提交到 main:', commit.sha.slice(0, 8), repo.html_url);
  }

  let run = null;
  const since = new Date(Date.now() - 10000).toISOString();
  if (process.env.RUN_ID) {
    ({ data: run } = await api('GET', `${R}/actions/runs/${process.env.RUN_ID}`));
  } else {
    for (let i = 0; i < 12; i++) {
      const { data } = await api('GET', `${R}/actions/runs?per_page=10`);
      run = data.workflow_runs.find(x => x.name === RUN_NAME && x.head_branch === 'main' && x.created_at >= since);
      if (run) break;
      await sleep(10000);
    }
  }
  if (!run) {
    log('==> push 未触发 run，改用 workflow_dispatch');
    await api('POST', `${R}/actions/workflows/${WORKFLOW}/dispatches`, { ref: 'main' });
    for (let i = 0; i < 8; i++) {
      const { data } = await api('GET', `${R}/actions/runs?per_page=10`);
      run = data.workflow_runs.find(x => x.name === RUN_NAME && x.event === 'workflow_dispatch');
      if (run) break;
      await sleep(10000);
    }
  }
  if (!run) throw new Error('未能触发 ' + RUN_NAME + '，请到 Actions 页面手动运行');
  log('==> Run:', run.id, run.html_url, run.status);

  const deadline = Date.now() + 60 * 60 * 1000;
  let lastStatus = '';
  while (Date.now() < deadline) {
    try {
      const { data } = await api('GET', `${R}/actions/runs/${run.id}`);
      run = data;
      if (data.status === 'completed') { log('==> 结束:', data.conclusion); break; }
      const probe = await api('GET', `${R}/actions/runs/${run.id}/artifacts`);
      if (probe.data.artifacts?.some(a => a.name.startsWith(ART_PREFIX) && !a.expired)) {
        log('==> 已出现 ipa 产物，提前下载'); break;
      }
      if (data.status !== lastStatus) { log('    ...', data.status, data.created_at, '→', new Date().toISOString().slice(11, 19)); lastStatus = data.status; }
      if (data.status === 'in_progress') {
        const { data: jobs } = await api('GET', `${R}/actions/runs/${run.id}/jobs`);
        for (const j of jobs.jobs) {
          const st = (j.steps || []).filter(s => s.status === 'completed').map(s => s.name + ':' + s.conclusion);
          if (st.length) log('    [' + j.name + ']', st.join(' | '));
        }
      }
    } catch (e) { log('    (轮询异常，继续):', e.message); }
    await sleep(20000);
  }
  if (Date.now() >= deadline) throw new Error('轮询超时，请查看 ' + run.html_url);

  const { data: jobs } = await api('GET', `${R}/actions/runs/${run.id}/jobs`);
  for (const j of jobs.jobs) {
    log('    job', j.name, j.conclusion);
    for (const s of j.steps || []) if (s.conclusion === 'failure') log('      ✗ 失败步骤:', s.name);
  }
  if (run.conclusion !== 'success') log('    ⚠ 整体结论非 success（matrix 允许部分 job 失败），尝试提取已成功的 artifact');

  const { data: arts } = await api('GET', `${R}/actions/runs/${run.id}/artifacts`);
  const art = arts.artifacts.find(a => a.name.startsWith(ART_PREFIX) && !a.expired);
  if (!art) {
    log('    未找到 ipa artifact，日志:', run.html_url);
    process.exitCode = 1;
    return;
  }
  log('==> artifact:', art.name, (art.size_in_bytes / 1024 / 1024).toFixed(2), 'MB');
  const zip = await api('GET', `${R}/actions/artifacts/${art.id}/zip`, undefined, true);
  fs.mkdirSync(DIST, { recursive: true });
  const zipPath = path.join(DIST, 'artifact.zip');
  fs.writeFileSync(zipPath, zip.data);
  const out = execFileSync('python', ['-c',
    'import zipfile,sys; z=zipfile.ZipFile(sys.argv[1]); z.extractall(sys.argv[2]); print("\n".join(z.namelist()))',
    zipPath, DIST], { encoding: 'utf8' });
  log('==> zip 内容:', out.trim());
  const ipa = fs.readdirSync(DIST).find(f => f.endsWith('.ipa'));
  if (!ipa) throw new Error('artifact 中未找到 .ipa');
  const final = path.join(DIST, ipa);
  log('');
  log('✅ .ipa 已下载:', final, '(' + (fs.statSync(final).size / 1024 / 1024).toFixed(2) + ' MB)');
  log('   仓库:', repo.html_url);
  log('   Actions:', run.html_url);
  log('   未签名包：用 AltStore / Sideloadly / 爱思助手 重签后安装。');
}

main().catch(e => { console.error('✗', e.message); process.exit(1); });
