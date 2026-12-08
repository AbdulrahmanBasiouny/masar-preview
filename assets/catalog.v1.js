(function () {
  var grid = document.getElementById('cgrid');
  if (!grid) return;
  var cards = [].slice.call(grid.querySelectorAll('.pcard'));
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

  function apply() {
    var term = (q.value || '').trim().toLowerCase(),
        tr = track.value,
        shown = [];
    cards.forEach(function (c) {
      var ok = (tr === 'all' || c.getAttribute('data-track') === tr) &&
               priceOk(c) &&
               (!term || (c.getAttribute('data-search') || '').toLowerCase().indexOf(term) > -1);
      c.hidden = !ok;
      if (ok) shown.push(c);
    });
    if (sort.value === 'plo' || sort.value === 'phi') {
      var dir = sort.value === 'plo' ? 1 : -1;
      shown.sort(function (a, b) {
        var pa = a.getAttribute('data-price'), pb = b.getAttribute('data-price');
        pa = pa === '' ? 1e9 : parseInt(pa, 10);
        pb = pb === '' ? 1e9 : parseInt(pb, 10);
        return (pa - pb) * dir;
      });
    } else if (sort.value === 'az') {
      shown.sort(function (a, b) {
        return a.querySelector('h3').textContent.localeCompare(b.querySelector('h3').textContent, 'ar');
      });
    } else {
      shown.sort(function (a, b) { return cards.indexOf(a) - cards.indexOf(b); });
    }
    shown.forEach(function (c) { grid.appendChild(c); });
    num.textContent = shown.length;
    if (empty) empty.hidden = shown.length > 0;
    grid.hidden = shown.length === 0;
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
