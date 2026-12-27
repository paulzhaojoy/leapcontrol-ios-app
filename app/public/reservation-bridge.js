// Injected into the official Leapmotor after-sales reservation H5 page at document start.
// Mirrors the native iOS bridge functions consumed by apptec.leapmotor.cn/gateway static bundles.
(function (identity) {
  var current = identity;
  window.LMGetID1 = function () { return current; };
  window.LMSyncGetID1 = function () { return current; };
  window.LMGetStatusBarHeight = function () { return 44; };
  window.LPMAPPGetAuthorizationForResource = function () { return Promise.resolve(true); };
  window.LPCloseDownRefresh = function () {};
  window.LMBindCar = function () {};
  // Official H5 request interceptor awaits LPMRefreshToken() and JSON.parse()s its result on 401.
  window.LPMRefreshToken = function () {
    if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.LMRefreshIdentity) {
      return Promise.resolve(JSON.stringify(current));
    }
    return window.webkit.messageHandlers.LMRefreshIdentity.postMessage({}).then(function (fresh) {
      if (fresh && fresh.APPToken) current = fresh;
      return JSON.stringify(current);
    }).catch(function () { return JSON.stringify(current); });
  };
})
