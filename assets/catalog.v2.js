/* Package 2: catalog filter/sort for programs.html.
   Like catalog.v1.js, but section-aware: the grid is split into the three
   live-site sections (.csec > .pgrid2), so filtering hides empty sections
   and sorting happens inside each section grid, never across sections. */
(function () {
  var grids = [].slice.call(document.querySelectorAll('.csec .pgrid2'));
  if (!grids.length) return;
  var cards = [];
  grids.forEach(function (g) {
    [].slice.call(g.querySelectorAll('.pcard')).forEach(function (c, i) {
      cards.push({ el: c, grid: g, index: i });
    });
  });
  var sections = [].slice.call(document.querySelectorAll('.csec'));
  var q = document.getElementById('cq'),
      track = document.getElementById('ctrack'),
      price = document.getElementById('cprice'),
      sort = document.getElementById('csort'),
      num = document.getElementById('cnum'),
      empty = document.getElementById('cempty'),
      reset = document.getElementById('creset');

  function priceOk(card) {
    var v = price.value;
    if (v === 'all') return true;
    var p = card.getAttribute('data-price');
    p = p === '' ? null : parseInt(p, 10);
    if (v === 'free') return p === 0;
    if (p === null) return false;
    if (v === 'lo') return p < 1000;
    if (v === 'mid') return p >= 1000 && p <= 1300;
    if (v === 'hi') return p > 1300;
    return true;
  }
  function priceOf(card) {
    var p = card.getAttribute('data-price');
    return p === '' ? 1e9 : parseInt(p, 10);
  }
  function nameOf(card) {
    var h = card.querySelector('h3');
    return h ? h.textContent : '';
  }

  function apply() {
    var term = (q.value || '').trim().toLowerCase(),
        tr = track.value,
        shown = [];
    cards.forEach(function (c) {
      var el = c.el;
      var ok = (tr === 'all' || el.getAttribute('data-track') === tr) &&
               priceOk(el) &&
               (!term || (el.getAttribute('data-search') || '').toLowerCase().indexOf(term) > -1);
      el.hidden = !ok;
      if (ok) shown.push(c);
    });
    grids.forEach(function (g) {
      var inGrid = shown.filter(function (c) { return c.grid === g; });
      if (sort.value === 'plo' || sort.value === 'phi') {
        var dir = sort.value === 'plo' ? 1 : -1;
        inGrid.sort(function (a, b) { return (priceOf(a.el) - priceOf(b.el)) * dir; });
      } else if (sort.value === 'az') {
        inGrid.sort(function (a, b) { return nameOf(a.el).localeCompare(nameOf(b.el), 'ar'); });
      } else {
        inGrid.sort(function (a, b) { return a.index - b.index; });
      }
      inGrid.forEach(function (c) { g.appendChild(c.el); });
    });
    sections.forEach(function (s) {
      var any = shown.some(function (c) { return s.contains(c.el); });
      s.hidden = !any;
    });
    num.textContent = shown.length;
    if (empty) empty.hidden = shown.length > 0;
  }

  [q, track, price, sort].forEach(function (el) {
    el.addEventListener(el === q ? 'input' : 'change', apply);
  });
  if (reset) reset.addEventListener('click', function () {
    q.value = ''; track.value = 'all'; price.value = 'all'; sort.value = 'def'; apply();
  });
  /* ?q= from the site search (or a shared link) filters the catalogue on load. */
  var qq = new URLSearchParams(location.search).get('q');
  if (qq) q.value = qq;
  apply();
})();
