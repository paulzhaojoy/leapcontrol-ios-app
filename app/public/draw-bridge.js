// Injected into the official Leapmotor sign-in / lucky-draw H5 page at document start.
// Only acts when explicitly asked to auto-draw and a genuine draw button is visible.
(function () {
  function notify(state) {
    if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.LMDrawStatus) {
      try { window.webkit.messageHandlers.LMDrawStatus.postMessage(state); } catch (e) {}
    }
  }
  function blocked() {
    var captcha = document.querySelector('.geetest_box, .geetest_panel, iframe[src*="geetest"], .captcha, .verify-box');
    return !!(captcha && captcha.getBoundingClientRect().height > 0);
  }
  function findDrawButton() {
    var nodes = document.querySelectorAll('button, a, div, span, .sign-pop-btn, .task-btn-sign');
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var rect = el.getBoundingClientRect();
      if (rect.width < 40 || rect.height < 24) continue;
      var text = (el.textContent || '').trim();
      if (!text || text.length > 24) continue;
      if (/^(立即抽奖|去抽奖|开始抽奖|抽一次|抽签|免费抽奖|抽奖)$/.test(text)) return el;
    }
    return null;
  }
  var tries = 0;
  var timer = setInterval(function () {
    tries++;
    if (tries > 60) { clearInterval(timer); notify('waiting'); return; }
    if (blocked()) return;
    var button = findDrawButton();
    if (!button) return;
    clearInterval(timer);
    notify('clicked');
    try { button.click(); } catch (e) { notify('waiting'); }
  }, 500);
})();
