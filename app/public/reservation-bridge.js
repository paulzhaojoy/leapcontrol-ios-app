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
  window.LMGetID1 = function () { return json(); };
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
  window.LMShareURLtoSocialNet = function () {};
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
  window.LMPushToURL = function (url) {
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) return;
    if (!native('LMPushURL', url)) window.location.assign(url);
  };
  window.LMPushToURLShowBtn = function (url) { window.LMPushToURL(url); };
  window.LMPopWebView = function () {
    if (!native('LMPopWebView', {})) window.history.back();
  };
  // Optional bridge methods used by lptestdrive.leapmotor.com/my-reservation-list
  window.LMGetID2 = function () { return json(); };
  window.LMJumpOnlineSupport = function () {};
  window.LMMapNavigation = function () {};
  window.LMOpenMapSelectPage = function () {};
  window.LMLocalQuery = function () { return ''; };
  window.LMLocalStore = function () {};
  window.LMUpdateCommunity = function () {};
  window.LMZPushToLocalUrl = function () {};
  window.LPMBindCarSuccess = function () {};
})
