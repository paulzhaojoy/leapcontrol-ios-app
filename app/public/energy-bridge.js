// Injected only into the official "我的能量" H5 page.
// Official bonus-point aggregate can report 0 while the energy detail ledger has
// real entries; refresh the identity and fall back to the detail sum so the
// displayed current energy matches the ledger.
(function () {
  if (!/my-energy\.html/i.test(location.href)) return;
  var detailURL = 'https://app-front-gateway.leapmotor.cn/app-usergrow/app/user-growth/crm-user-energy-detail';
  var patched = false;
  var tabClicked = false;

  function identity() {
    try {
      var sync = window.LMSyncGetID1 && window.LMSyncGetID1();
      return sync && sync.LMAccID ? sync : (window._userInfo || {});
    } catch (e) { return window._userInfo || {}; }
  }

  function sumDetails(uid, token) {
    var sum = 0, seen = 0;
    function page(n) {
      var url = detailURL + '?UserId=' + encodeURIComponent(uid)
        + '&IntegralType=&PageIndex=' + n + '&PageSize=100';
      return fetch(url, { headers: { 'XFX-CDN-CROSS-NODE': token || '', 'C-VERSIONS': 'H5' } })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          if (Number(res.code) !== 200 || !res.data || typeof res.data.detail !== 'string') throw new Error('detail');
          var payload = JSON.parse(res.data.detail);
          var rows = Array.isArray(payload.Data) ? payload.Data : [];
          if (!rows.length) return seen ? sum : null;
          rows.forEach(function (row) {
            var amount = Number(row.Num) || 0;
            sum += Number(row.IntegralType) === 0 ? amount : -amount;
          });
          seen += rows.length;
          if (Number(payload.TotalCount) > seen && n < 10) return page(n + 1);
          return sum;
        });
    }
    return page(1);
  }

  function fixNumber() {
    if (patched) return;
    var el = document.querySelector('.energyNum, .energyNumNew');
    if (!el || el.textContent.trim() !== '0') return;
    var info = identity();
    if (!info.LMAccID) return;
    patched = true;
    window.LPMRefreshToken().then(function () {
      info = identity();
      return sumDetails(info.LMAccID, info.APPToken);
    }).then(function (value) {
      if (!isFinite(value) || value <= 0) { patched = false; return; }
      el.textContent = Number(value).toLocaleString();
      el.classList.remove('energyNumNew');
      el.classList.add('energyNum');
    }).catch(function () { patched = false; });
  }

  function ensureDetails() {
    if (tabClicked) return;
    var tabs = document.querySelectorAll('.tabTitle .list-tab');
    if (!tabs.length || document.querySelector('.energy-item')) return;
    tabClicked = true;
    tabs[0].click();
  }

  var timer = setInterval(function () {
    if (document.querySelector('.myEnergy')) {
      ensureDetails();
      fixNumber();
    }
    if (patched) clearInterval(timer);
  }, 500);
  setTimeout(function () { clearInterval(timer); }, 25000);
})();
