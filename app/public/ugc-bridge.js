// Injected at document end into official apptec UGC detail pages
// (lpv/dynamic-details.html 动态详情、lpv/community-detail.html 资讯详情).
// 官方 App 在这两类页面外层提供原生「写评论…」底栏与评论数，H5 自身只有评论列表和
// 「下载App」底栏；这里隐藏下载底栏并补齐同样的评论输入栏，直接调用官方
// /comment/save、/comment/list 接口（携带 LMGetID1 的 APPToken）。
(function () {
  if (window.__lpUgcBridge) return;
  var host = (location.hostname || '').toLowerCase();
  if (!/^(?:[a-z0-9-]+\.)*leapmotor\.(cn|com)$/.test(host)) return;
  var path = (location.pathname || '') + (location.hash || '');
  var businessSource = /dynamic-details/.test(path) ? 'userPost'
    : (/community-detail/.test(path) ? 'information' : '');
  if (!businessSource) return;
  window.__lpUgcBridge = true;

  function query(name) {
    var found = '';
    try { found = new URLSearchParams(location.search).get(name) || ''; } catch (e) {}
    if (!found && location.hash.indexOf('?') >= 0) {
      try { found = new URLSearchParams(location.hash.slice(location.hash.indexOf('?') + 1)).get(name) || ''; } catch (e) {}
    }
    return found;
  }
  var infoId = query('id');
  if (!infoId) return;
  var targetDetail = null;

  function identity() {
    try {
      var info = typeof window.LMSyncGetID1 === 'function' ? window.LMSyncGetID1() : window._userInfo;
      if (!info && typeof window.LMGetID1 === 'function') info = window.LMGetID1();
      if (info && typeof info === 'object') return info;
    } catch (e) {}
    return {};
  }

  function token() {
    return identity().APPToken || '';
  }

  function deviceId() {
    var info = identity();
    return info && info.LMImei ? String(info.LMImei) : '';
  }

  function request(pathname, params, method, retried) {
    var verb = method || 'POST';
    var body = new URLSearchParams();
    Object.keys(params || {}).forEach(function (key) {
      var value = params[key];
      if (value !== undefined && value !== null) body.append(key, String(value));
    });
    var headers = { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'C-VERSIONS': 'H5' };
    var t = token();
    if (t) headers['XFX-CDN-CROSS-NODE'] = t;
    var url = pathname;
    var opts = { method: verb, headers: headers, credentials: 'include' };
    if (verb === 'GET') url += '?' + body.toString();
    else opts.body = body.toString();
    return fetch(url, opts).then(function (res) {
      if (res.status === 401 && !retried && typeof window.LPMRefreshToken === 'function') {
        return Promise.resolve(window.LPMRefreshToken('d9bc3ebda50f4132a6937dfdf8707a02')).then(function () {
          return request(pathname, params, verb, true);
        });
      }
      return res.text().then(function (text) {
        var json = null;
        try { json = JSON.parse(text); } catch (e) {}
        return { status: res.status, ok: res.ok, json: json, text: text };
      });
    }).catch(function () { return { status: 0, ok: false, json: null, text: '' }; });
  }

  function succeeded(reply) {
    if (!reply || !reply.ok || !reply.json) return false;
    var j = reply.json;
    if (j.success === true) return true;
    if (Number(j.code) === 200 || Number(j.code) === 0) return true;
    if (String(j.errorCode) === '0') return true;
    return false;
  }

  function messageOf(reply, fallback) {
    var j = reply && reply.json;
    if (j) {
      var msg = j.msg || j.message || j.errMsg || j.errorMessage;
      if (typeof msg === 'string' && msg) return msg;
    }
    return fallback;
  }

  function injectStyle() {
    var style = document.createElement('style');
    style.id = 'lp-ugc-style';
    style.textContent = [
      'body{padding-bottom:calc(64px + env(safe-area-inset-bottom))!important}',
      '#lp-ugc-bar{position:fixed;left:0;right:0;bottom:0;z-index:9998;display:flex;align-items:center;gap:10px;',
      '  background:#fff;border-top:1px solid #eceef1;padding:8px 12px calc(8px + env(safe-area-inset-bottom));',
      '  box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Helvetica Neue",sans-serif}',
      '#lp-ugc-bar .lp-ugc-input{flex:1;height:36px;line-height:36px;padding:0 14px;border-radius:18px;background:#f4f5f7;',
      '  color:#8b9099;font-size:15px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;-webkit-tap-highlight-color:transparent}',
      '#lp-ugc-bar .lp-ugc-input:active{background:#eceef1}',
      '#lp-ugc-bar .lp-ugc-comment{display:flex;flex-direction:column;align-items:center;justify-content:center;min-width:40px;height:40px;',
      '  color:#3c4046;-webkit-tap-highlight-color:transparent}',
      '#lp-ugc-bar .lp-ugc-comment svg{width:22px;height:22px;display:block}',
      '#lp-ugc-bar .lp-ugc-count{font-size:10px;line-height:12px;color:#8b9099;margin-top:1px}',
      '#lp-ugc-mask{position:fixed;left:0;top:0;right:0;bottom:0;z-index:10000;background:rgba(0,0,0,.45);display:none}',
      '#lp-ugc-mask.open{display:block}',
      '#lp-ugc-mask .lp-ugc-panel{position:absolute;left:0;right:0;bottom:0;background:#fff;border-radius:14px 14px 0 0;',
      '  padding-bottom:env(safe-area-inset-bottom);box-sizing:border-box;overflow:hidden}',
      '#lp-ugc-mask .lp-ugc-head{position:relative;display:flex;align-items:center;justify-content:space-between;height:48px;padding:0 14px;',
      '  border-bottom:1px solid #f0f1f3}',
      '#lp-ugc-mask .lp-ugc-head span{font-size:16px;font-weight:600;color:#1c1e21;position:absolute;left:50%;transform:translateX(-50%)}',
      '#lp-ugc-mask button{border:0;background:transparent;font-size:15px;padding:6px 4px;-webkit-tap-highlight-color:transparent}',
      '#lp-ugc-mask .lp-ugc-cancel{color:#5b6068}',
      '#lp-ugc-mask .lp-ugc-send{color:#009100;font-weight:600}',
      '#lp-ugc-mask .lp-ugc-send[disabled]{color:#b8c4b9}',
      '#lp-ugc-mask textarea{display:block;width:100%;height:132px;border:0;outline:none;resize:none;padding:12px 16px;',
      '  box-sizing:border-box;font-size:16px;line-height:1.5;color:#1c1e21;font-family:inherit;background:#fff}',
      '#lp-ugc-toast{position:fixed;left:50%;bottom:90px;transform:translateX(-50%);z-index:10002;max-width:78%;padding:9px 16px;',
      '  border-radius:8px;background:rgba(0,0,0,.78);color:#fff;font-size:14px;line-height:20px;text-align:center;display:none}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function toast(text) {
    var el = document.getElementById('lp-ugc-toast');
    if (!el) {
      el = document.createElement('div');
      el.id = 'lp-ugc-toast';
      document.body.appendChild(el);
    }
    el.textContent = text;
    el.style.display = 'block';
    clearTimeout(el.__timer);
    el.__timer = setTimeout(function () { el.style.display = 'none'; }, 2200);
  }

  function setCount(count) {
    var el = document.getElementById('lp-ugc-count');
    if (!el) return;
    el.textContent = count > 0 ? String(count) : '';
  }

  function readTotal(reply) {
    var j = reply && reply.json;
    if (!succeeded(reply) || !j) return null;
    var data = j.data;
    if (typeof data === 'number') return data;
    if (data && typeof data === 'object') {
      var keys = ['total', 'totalCount', 'count', 'rowCount', 'totalNum', 'totalSize', 'commentTotal'];
      for (var i = 0; i < keys.length; i++) {
        var value = Number(data[keys[i]]);
        if (Number.isFinite(value) && data[keys[i]] !== undefined && data[keys[i]] !== null) return value;
      }
    }
    var other = Number(j.total);
    return Number.isFinite(other) && j.total !== undefined ? other : null;
  }

  function loadCount() {
    var params = { infoId: infoId, businessSource: businessSource, page: 1, pageSize: 1, version: '1', uId: '' };
    var listCall = businessSource === 'userPost'
      ? request('/comment/list', params, 'GET')
      : request('/comment/list', params, 'POST');
    listCall.then(function (reply) {
      var total = readTotal(reply);
      if (total !== null) { setCount(total); return; }
      return request('/comment/commentTotal', { infoId: infoId, businessSource: businessSource }, 'POST').then(function (second) {
        var fallback = readTotal(second);
        if (fallback !== null) setCount(fallback);
      });
    });
  }

  function openEditor() {
    var mask = document.getElementById('lp-ugc-mask');
    var text = mask.querySelector('textarea');
    var send = mask.querySelector('.lp-ugc-send');
    mask.classList.add('open');
    send.disabled = !text.value.trim();
    setTimeout(function () { try { text.focus(); } catch (e) {} }, 60);
  }

  function closeEditor() {
    var mask = document.getElementById('lp-ugc-mask');
    mask.classList.remove('open');
    mask.querySelector('.lp-ugc-panel').style.transform = '';
    try { mask.querySelector('textarea').blur(); } catch (e) {}
  }

  function sendComment() {
    var mask = document.getElementById('lp-ugc-mask');
    var text = mask.querySelector('textarea');
    var send = mask.querySelector('.lp-ugc-send');
    var content = text.value.trim();
    if (!content) return;
    if (send.disabled) return;
    send.disabled = true;
    // 对齐官方 App `issueCommentWithpId:infoId:uIdReply:orgContent:apiCommentId:source:businessSource:userIds:topRankId:topRankType:delegationToken:commentSource:` 的 13 个表单字段：
    // 帖子/资讯的顶层评论 pid=-1、uIdReply=-1、apiCommentId=0，source 固定 app，delegationToken 映射为字段 token。
    var payload = {
      deviceId: deviceId(),
      pid: '-1',
      infoId: infoId,
      uIdReply: '-1',
      orgContent: content,
      apiCommentId: '0',
      source: 'app',
      businessSource: businessSource,
      userIds: '',
      topRankId: infoId,
      topRankType: targetDetail && targetDetail.topRankType !== undefined && targetDetail.topRankType !== null ? String(targetDetail.topRankType) : '',
      token: '',
      commentSource: targetDetail && targetDetail.commentSource !== undefined && targetDetail.commentSource !== null ? String(targetDetail.commentSource) : ''
    };
    request('/comment/save', payload, 'POST').then(function (reply) {
      if (succeeded(reply)) {
        text.value = '';
        closeEditor();
        toast('评论已发布');
        setTimeout(function () { location.reload(); }, 700);
        return;
      }
      send.disabled = false;
      toast(messageOf(reply, '评论发布失败，请稍后重试'));
    });
  }

  function fetchDetail() {
    var pathname = businessSource === 'userPost' ? '/infoUserPosted/get' : '/information/getInformationDetail';
    var params = businessSource === 'userPost'
      ? { id: infoId, uId: '', source: 'h5' }
      : { id: infoId, source: 'app' };
    return request(pathname, params, 'POST').then(function (reply) {
      var data = reply && reply.json && succeeded(reply) ? reply.json.data : null;
      return data && typeof data === 'object' ? data : null;
    });
  }

  function commentsClosed(data) {
    if (!data) return false;
    var status = data.commentStatus;
    if (status === undefined || status === null || status === '') return false;
    return !(String(status) === '1' || status === true);
  }

  function hideDownloadOnly() {
    if (typeof window.__lpHideDownloadBars === 'function') window.__lpHideDownloadBars();
  }

  function mount(detail) {
    if (!document.body || document.getElementById('lp-ugc-bar')) return;
    targetDetail = detail || null;
    injectStyle();
    hideDownloadOnly();
    var bar = document.createElement('div');
    bar.id = 'lp-ugc-bar';
    var input = document.createElement('div');
    input.className = 'lp-ugc-input';
    input.textContent = detail && detail.inputBoxTitle ? String(detail.inputBoxTitle) : '写评论...';
    input.addEventListener('click', openEditor);
    var comment = document.createElement('div');
    comment.className = 'lp-ugc-comment';
    comment.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
      + '<path d="M21 11.5a8.4 8.4 0 0 1-8.5 8.3 9 9 0 0 1-3.7-.8L3 21l1.9-5.1A8.1 8.1 0 0 1 4 11.5 8.4 8.4 0 0 1 12.5 3.2 8.4 8.4 0 0 1 21 11.5z"/></svg>'
      + '<span class="lp-ugc-count" id="lp-ugc-count"></span>';
    comment.addEventListener('click', function () {
      var target = document.querySelector('.commentTitle') || document.querySelector('[class*="commentTitle"]');
      if (target && target.scrollIntoView) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    bar.appendChild(input);
    bar.appendChild(comment);
    document.body.appendChild(bar);

    var mask = document.createElement('div');
    mask.id = 'lp-ugc-mask';
    mask.innerHTML = '<div class="lp-ugc-panel"><div class="lp-ugc-head"><button class="lp-ugc-cancel" type="button">取消</button>'
      + '<span>写评论</span><button class="lp-ugc-send" type="button" disabled>发布</button></div>'
      + '<textarea maxlength="500" placeholder="写评论..." autocapitalize="off" autocomplete="off"></textarea></div>';
    document.body.appendChild(mask);
    mask.addEventListener('click', function (event) { if (event.target === mask) closeEditor(); });
    mask.querySelector('.lp-ugc-cancel').addEventListener('click', closeEditor);
    mask.querySelector('.lp-ugc-send').addEventListener('click', sendComment);
    mask.querySelector('textarea').addEventListener('input', function (event) {
      mask.querySelector('.lp-ugc-send').disabled = !event.target.value.trim();
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', function () {
        var panel = mask.querySelector('.lp-ugc-panel');
        if (!mask.classList.contains('open')) return;
        var offset = Math.max(0, window.innerHeight - window.visualViewport.height - window.visualViewport.offsetTop);
        panel.style.transform = offset > 0 ? 'translateY(-' + offset + 'px)' : '';
      });
    }
    loadCount();
  }

  function start() {
    // 资讯详情（community-detail）官方以 commentStatus 控制是否可评论；评论已关闭（"0"）时
    // 官方 App 不展示写评论底栏，这里保持一致，避免提交后被服务端拒绝（评论对象不存在，请刷新）。
    fetchDetail().then(function (detail) {
      if (businessSource === 'information' && !detail) { hideDownloadOnly(); return; }
      if (commentsClosed(detail)) { hideDownloadOnly(); return; }
      mount(detail);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
