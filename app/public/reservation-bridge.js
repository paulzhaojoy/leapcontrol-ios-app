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
  window.LPCloseDownRefresh = function () {};
  window.LMBindCar = function () {};
  window.LPMSubscribeToTopic = function () { return []; };
  window.LPAppPushSwitchState = function () { return false; };
  window.LPAPPPushSwitchStateChange = function () {};
  window.LMShareURLtoSocialNet = function () {};
  // Official H5 request interceptor awaits LPMRefreshToken() and JSON.parse()s its result on 401.
  window.LPMRefreshToken = function () {
    if (!native('LMRefreshIdentity', {})) return Promise.resolve(json());
    return window.webkit.messageHandlers.LMRefreshIdentity.postMessage({}).then(function (fresh) {
      if (fresh && fresh.APPToken) {
        current = fresh;
        window._userInfo = fresh;
      }
      return json();
    }).catch(function () { return json(); });
  };
  // Our WKWebView handles push by loading the official URL in place; fall back to location.href.
  window.LMPushToURL = function (url) {
    if (typeof url !== 'string' || !/^https:\/\//.test(url)) return;
    if (!native('LMPushURL', url)) window.location.assign(url);
  };
  window.LMPopWebView = function () {
    if (!native('LMPopWebView', {})) window.history.back();
  };
})
