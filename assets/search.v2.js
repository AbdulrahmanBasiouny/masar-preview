(function () {
  var base = location.pathname.indexOf('/p/') > -1 ? '../' : '';
  var data = null, ov = null, input = null, res = null;

  function build() {
    ov = document.createElement('div');
    ov.className = 'sover';
    ov.setAttribute('role', 'dialog');
    ov.setAttribute('aria-label', 'بحث في الموقع');
    ov.innerHTML = '<div class="box"><input type="search" placeholder="ابحث عن برنامج أو صفحة…" aria-label="بحث"><div class="res"></div><div class="hint">اضغط Esc للإغلاق</div></div>';
    document.body.appendChild(ov);
    input = ov.querySelector('input');
    res = ov.querySelector('.res');
    input.addEventListener('input', render);
    ov.addEventListener('click', function (e) { if (e.target === ov) close(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && ov.classList.contains('on')) close();
    });
  }

  function render() {
    var t = (input.value || '').trim().toLowerCase();
    if (!t) { res.innerHTML = ''; return; }
    var hits = (data || []).filter(function (it) {
      return (it.k || '').toLowerCase().indexOf(t) > -1 || it.t.toLowerCase().indexOf(t) > -1;
    }).slice(0, 9);
    if (!hits.length) { res.innerHTML = '<div class="none">لا نتائج مطابقة. جرّب رمز البرنامج مثل PMP أو GRCP.</div>'; return; }
    res.innerHTML = hits.map(function (it) {
      return '<a href="' + base + it.u + '"><span>' + it.t + '</span><i>' + (it.d || '') + '</i></a>';
    }).join('');
  }

  function open(q) {
    if (!ov) build();
    ov.classList.add('on');
    if (q) { input.value = q; render(); }
    setTimeout(function () { input.focus(); }, 30);
    if (!data && window.__MSEARCH) { data = window.__MSEARCH; if (input.value) render(); }
    else if (!data) {
      var sc = document.createElement('script');
      sc.src = base + 'assets/search-index.v1.js';
      sc.onload = function () { data = window.__MSEARCH || []; if (input.value) render(); };
      document.head.appendChild(sc);
    }
  }
  function close() { ov.classList.remove('on'); }

  window.masarSearch = open;

  /* ?q= on direct open: on programs.html the catalogue filters for real;
     anywhere else the overlay opens with the term. */
  document.addEventListener('DOMContentLoaded', function () {
    var q = new URLSearchParams(location.search).get('q');
    if (q && location.pathname.indexOf('programs.html') === -1) open(q);
  });

  document.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('.sopen') : null;
    if (b) { e.preventDefault(); open(''); }
  });

  document.addEventListener('submit', function (e) {
    if (e.target.classList && e.target.classList.contains('hsearch-form')) {
      e.preventDefault();
      var v = e.target.querySelector('input');
      var term = (v ? v.value : '').trim();
      if (!term) { open(''); return; }
      location.href = base + 'programs.html?q=' + encodeURIComponent(term);
    }
  });

  document.addEventListener('click', function (e) {
    var c = e.target.closest ? e.target.closest('.hchips button') : null;
    if (c) { e.preventDefault(); open(c.textContent.trim()); }
  });
})();
