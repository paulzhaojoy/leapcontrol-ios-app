// Injected at document start into official Leapmotor H5 pages.
// Mirrors the identity/navigation bridge exposed by the official iOS shell to
// apptec.leapmotor.cn/.com and user-growth.leapmotor.com/.cn.
(function (identity) {
  var current = identity;
  function json() { return JSON.stringify(current); }
  function native(name, payload) {
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers[name]) {
      try { window.webkit.messageHandlers[name].postMessage(payload); return true; } catch (e) {}
    }
    return false;
  }
  window._userInfo = current;
  // 官方新版 H5 会直接 LMGetID1().then(info => ...)，老页面则同步读取 LMGetID1() 并
  // JSON.parse / 直接当对象用。这里返回带 then/catch 且 toString 为 JSON 的对象，两种写法都兼容。
  function identityResult() {
    var snapshot = {};
    for (var key in current) {
      if (Object.prototype.hasOwnProperty.call(current, key)) snapshot[key] = current[key];
    }
    var plain = {};
    for (var k in snapshot) plain[k] = snapshot[k];
    var resolved = Promise.resolve(plain);
    Object.defineProperty(snapshot, 'then', {
      value: function (onFulfilled, onRejected) { return resolved.then(onFulfilled, onRejected); },
      enumerable: false, configurable: true
    });
    Object.defineProperty(snapshot, 'catch', {
      value: function (onRejected) { return resolved.catch(onRejected); },
      enumerable: false, configurable: true
    });
    Object.defineProperty(snapshot, 'finally', {
      value: function (onFinally) { return resolved.finally(onFinally); },
      enumerable: false, configurable: true
    });
    Object.defineProperty(snapshot, 'toString', {
      value: function () { return JSON.stringify(snapshot); },
      enumerable: false, configurable: true
    });
    return snapshot;
  }
  window.LMGetID1 = function () { return identityResult(); };
  window.LMSyncGetID1 = function () { return current; };
  window.LMGetStatusBarHeight = function () { return 44; };
  window.LPMAPPGetAuthorizationForResource = function () { return Promise.resolve(true); };
  // 门店列表页依赖此原生定位回调填写 areaShopCityCode / areaShopLocation；
  // 未提供定位时给默认城市码，页面仍可通过省市选择器切换查看全国门店。
  function locationInfo() {
    return {
      locationCityCode: current.locationCityCode || '310100',
      locationCity: current.locationCity || '上海市',
      locationProvinceCode: current.locationProvinceCode || '310000',
      currentLatitude: current.latitude || 31.2304,
      currentLongitude: current.longitude || 121.4737,
      allow: true,
      UserHadAgreePrivacy: 'true'
    };
  }
  window.LPCityOrientationAndShowPrivacyAlert = function (options) {
    var opts = {};
    try { opts = typeof options === 'string' ? JSON.parse(options) : (options || {}); } catch (e) {}
    var info = JSON.stringify(locationInfo());
    var callback = opts.callbackFunc || 'privacyCallBack';
    var alertCallback = opts.willReturnInfoByCallBackFunc || 'privacyAlertCallBack';
    if (typeof window[alertCallback] === 'function') {
      try { window[alertCallback](info); } catch (e) {}
    }
    if (typeof window[callback] === 'function') {
      try { window[callback](info); } catch (e) {}
    }
    return info;
  };
  window.LPCityOrientation = function () { return locationInfo(); };
  window.LPCloseDownRefresh = function () {};
  window.LMBindCar = function () {};
  window.LPMSubscribeToTopic = function () { return []; };
  window.LPAppPushSwitchState = function () { return false; };
  window.LPAPPPushSwitchStateChange = function () {};
  window.LMShareURLtoSocialNet = function () { return '{}'; };
  window.LMShareURLtoChannel = function () { return '{}'; };
  window.LMShareImagetoSocialNet = function () { return '{}'; };
  window.LMSaveBase64Bitmap = function () { return true; };
  window.LMJumpShortEssayEdit = function () {};
  window.LMLoadtStaticWebFinish = function () {};
  window.LMLoadtStaticWebFailed = function () {};
  window.LMCheckUserHadAgreePrivacy = function () { return true; };
  window.LPCanVideoAutoPlay = function () { return true; };
  window.LPCloseLoadingView = function () {};
  window.LPMCloseLoadingView = function () {};
  window.LMDeviceInfo = function () { return JSON.stringify({ os: 'iOS', platform: 'ios', appVersion: current.APPVersion || '1.22.77' }); };
  // apptec H5 awaits LPMRefreshToken() and JSON.parse()s a JSON string on 401;
  // lptestdrive H5 (my-reservation-list) expects a synchronous object with APPToken.
  function applyFresh(fresh) {
    if (fresh && fresh.APPToken) {
      current = fresh;
      window._userInfo = fresh;
    }
    return current;
  }
  window.LPMRefreshToken = function () {
    var isLptestdrive = /^lptestdrive\.leapmotor\.(cn|com)$/.test(location.hostname || '');
    if (!native('LMRefreshIdentity', {})) {
      return isLptestdrive ? applyFresh(null) : Promise.resolve(json());
    }
    var pending = window.webkit.messageHandlers.LMRefreshIdentity.postMessage({});
    if (isLptestdrive) {
      // Synchronous identity is immediately usable; refresh in background for subsequent requests.
      Promise.resolve(pending).then(applyFresh).catch(function () {});
      return current;
    }
    return Promise.resolve(pending).then(function (fresh) {
      applyFresh(fresh);
      return json();
    }).catch(function () { return json(); });
  };
  // Our WKWebView handles push by loading the official URL in place; fall back to location.href.
  // Official LMPushToURLNew polls the returned value and JSON.parse()s it, so return a JSON string.
  window.LMPushToURL = function (url) {
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return '{}';
    if (!native('LMPushURL', url)) window.location.assign(url);
    return '{}';
  };
  window.LMPushToURLShowBtn = function (url) { return window.LMPushToURL(url); };
  window.LMPopWebView = function () {
    if (!native('LMPopWebView', {})) window.history.back();
  };
  window.LPMPopWebView = window.LMPopWebView;
  // Official H5 shares call LMPushToURLNew -> window.LMPushToURL and may wait on the return value.
  // LMGetID1/LMGetID2 wrappers synchronously read window.LMGetID1; LMGetID2 also notifies window.LMRtnStr
  // with refreshed identity (used by user-growth / activity pages after login changes).
  window.LMGetID2 = function () {
    var initial = json();
    function deliver(value) {
      setTimeout(function () {
        if (typeof window.LMRtnStr === 'function') {
          try { window.LMRtnStr(typeof value === 'string' ? value : JSON.stringify(value)); } catch (e) {}
        }
      }, 0);
    }
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.LMRefreshIdentity) {
      try {
        var pending = window.webkit.messageHandlers.LMRefreshIdentity.postMessage({});
        Promise.resolve(pending).then(function (fresh) {
          applyFresh(fresh);
          return json();
        }).catch(function () { return initial; }).then(deliver);
      } catch (e) { deliver(initial); }
    } else {
      deliver(initial);
    }
    return initial;
  };
  window.LMJumpOnlineSupport = function () {};
  window.LMMapNavigation = function () {};
  window.LMOpenMapSelectPage = function () {};
  window.LMLocalQuery = function () { return ''; };
  window.LMLocalStore = function () {};
  window.LMUpdateCommunity = function () {};
  window.LMZPushToLocalUrl = function () {};
  window.LPMBindCarSuccess = function () {};
  window.LMGetCarList = function () { return []; };
  window.LMGetStaticWebUrl = function () { return []; };
  window.LPMDownloadFile = function () { return '{}'; };
  window.LPMHTTPSRequest = function () { return Promise.resolve('{}'); };
  // 新版社区 H5（community.leapmotor.cn，Vue3）在 App 环境下用 window.LeapJSBridge（Proxy 指向 window）
  // 取版本号/权限/媒体能力：getLpAppVersionData().versionName 用于版本门槛判断，缺失会直接抛错导致
  // 页面（分享/活动/评论等）不渲染 App 能力；这里补齐官方 iOS 1.22.77 返回值及其他可选桥接。
  window.getLpAppVersionData = function () {
    return {
      versionName: current.APPVersion || '1.22.77',
      versionCode: 122077,
      appVersion: current.APPVersion || '1.22.77',
      platform: 'ios'
    };
  };
  window.canScroll = function () {};
  window.canVideoAutoplay = function () { return true; };
  window.LPMGetThumbImg = function () { return ''; };
  window.LPMOpenNativeNewPhotoPicker = function () {};
  window.LPMPreviewImageAndVideo = function () {};
  window.LPMUploadImageOrVideoToOSS = function () {};
  // 在官方 App 内嵌 WebView 中隐藏「下载App」引导底栏（apptec 资讯/动态详情、community.leapmotor.cn
  // 活动页的 .foot-box，以及 #downloadAppBtn 所在容器）。预订/门店页同样使用 .foot-box 作为下单底栏，
  // 因此只隐藏带「下载App」文案或 #downloadAppBtn 的那些，避免误伤业务按钮。
  window.__lpHideDownloadBars = function () {
    var bars = document.querySelectorAll('.foot-box, .bottom-ad, [class*="download-bar"], [class*="downloadBar"]');
    for (var i = 0; i < bars.length; i++) {
      var bar = bars[i];
      if (bar.getAttribute('data-lp-download-hidden') === '1') continue;
      var isDownload = !!bar.querySelector('#downloadAppBtn') || /下载App/.test(bar.textContent || '');
      if (!isDownload) continue;
      bar.style.setProperty('display', 'none', 'important');
      bar.setAttribute('data-lp-download-hidden', '1');
    }
  };
  function scheduleHideDownloadBars() {
    window.__lpHideDownloadBars();
    if (window.__lpHideObserver || !document.documentElement) return;
    try {
      window.__lpHideObserver = new MutationObserver(function () { window.__lpHideDownloadBars(); });
      window.__lpHideObserver.observe(document.documentElement, { childList: true, subtree: true });
    } catch (e) {}
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleHideDownloadBars);
  } else {
    scheduleHideDownloadBars();
  }
})
