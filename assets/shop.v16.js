/* Masar preview — shop, cart and checkout state machine (localStorage only). */
(function () {
  var KEY = 'masar_cart_v1';
  var fmt = function (n) { return n.toLocaleString('en-US'); };
  function read() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
  function write(v) { localStorage.setItem(KEY, JSON.stringify(v)); }

  /* add to cart */
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.add');
    if (!b) return;
    var cart = read();
    var id = b.dataset.id;
    var found = cart.filter(function (x) { return x.id === id; })[0];
    if (found) found.qty += 1;
    else cart.push({ id: id, name: b.dataset.name, price: +b.dataset.price, qty: 1 });
    write(cart);
    var old = b.textContent;
    b.textContent = 'تمت الإضافة ✓';
    b.disabled = true;
    setTimeout(function () { b.textContent = old; b.disabled = false; }, 1200);
  });

  function rows(cart) {
    return cart.map(function (it) {
      return '<div class="les" data-id="' + it.id + '" style="justify-content:space-between">' +
        '<div><b>' + it.name + '</b><small>' + fmt(it.price) + ' ر.س × ' + it.qty + '</small></div>' +
        '<div style="display:flex;gap:8px;align-items:center">' +
        '<button class="qty" data-d="-1" aria-label="تقليل">−</button>' +
        '<b style="min-width:18px;text-align:center">' + it.qty + '</b>' +
        '<button class="qty" data-d="1" aria-label="زيادة">+</button>' +
        '<button class="rm" aria-label="حذف">✕</button></div></div>';
    }).join('');
  }

  function totals(cart) {
    var t = cart.reduce(function (s, x) { return s + x.price * x.qty; }, 0);
    return { total: t, now: Math.round(t * 0.2), later: t - Math.round(t * 0.2) };
  }

  function renderCart() {
    var list = document.getElementById('cartList');
    if (!list) return;
    var cart = read();
    var empty = document.getElementById('cartEmpty');
    if (!cart.length) { list.innerHTML = ''; if (empty) empty.hidden = false; }
    else { list.innerHTML = rows(cart); if (empty) empty.hidden = true; }
    var t = totals(cart);
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = fmt(v) + ' ر.س'; };
    set('sumTotal', t.total); set('sumNow', t.now); set('sumLater', t.later);
    var go = document.getElementById('toCheckout');
    if (go) go.style.pointerEvents = cart.length ? 'auto' : 'none', go.style.opacity = cart.length ? 1 : .5;
  }

  document.addEventListener('click', function (e) {
    var row = e.target.closest('.les[data-id]');
    if (!row) return;
    var id = row.dataset.id, cart = read();
    var it = cart.filter(function (x) { return x.id === id; })[0];
    if (!it) return;
    if (e.target.classList.contains('rm')) cart = cart.filter(function (x) { return x.id !== id; });
    else if (e.target.classList.contains('qty')) {
      it.qty += +e.target.dataset.d;
      if (it.qty < 1) cart = cart.filter(function (x) { return x.id !== id; });
    } else return;
    write(cart); renderCart();
  });

  /* checkout state machine */
  function checkout() {
    var form = document.getElementById('coForm');
    if (!form) return;
    var cart = read();
    var t = totals(cart);
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = fmt(v) + ' ر.س'; };
    set('coTotal', t.total); set('coNow', t.now); set('coLater', t.later);

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var step = function (n) {
        ['st1', 'st2', 'st3'].forEach(function (id, i) {
          var el = document.getElementById(id);
          if (el) el.classList.toggle('on', i === n - 1);
        });
      };
      step(2);
      var btn = form.querySelector('button[type=submit]');
      var label = btn.textContent;
      btn.textContent = 'جارٍ تنفيذ الدفعة التجريبية…';
      btn.setAttribute('aria-busy', 'true');
      setTimeout(function () {
        step(3);
        form.hidden = true;
        var done = document.getElementById('coDone');
        var msg = document.getElementById('coMsg');
        var order = 'MSR-' + new Date().getFullYear() + '-' + String(Math.floor(Math.random() * 9000) + 1000);
        if (msg) msg.textContent = 'رقم الطلب ' + order + ' · دفعت الآن ' + fmt(t.now) + ' ر.س · المتبقي ' + fmt(t.later) +
          ' ر.س قبل الجلسة الأولى. هذا طلب تجريبي ولم يُحصّل أي مبلغ.';
        if (done) done.classList.add('show');
        btn.textContent = label;
        btn.removeAttribute('aria-busy');
        write([]);
      }, 1100);
    });
  }

  renderCart();
  checkout();
})();

/* ===== v16: header cart badge + catalogue filter/search ===== */
(function(){
  var KEY='masar_cart_v1';
  function read(){ try{ return JSON.parse(localStorage.getItem(KEY))||[] }catch(e){ return [] } }
  function badge(){
    var n = read().reduce(function(a,b){ return a + b.qty }, 0);
    document.querySelectorAll('.cartb i').forEach(function(el){ el.textContent = n; el.style.display = n ? 'grid' : 'none'; });
  }
  document.addEventListener('DOMContentLoaded', function(){
    var hd = document.querySelector('.hd .in');
    if (hd && !document.querySelector('.cartb')) {
      var a = document.createElement('a');
      a.className = 'btn s cartb'; a.href = 'cart'; a.setAttribute('aria-label','سلة المشتريات');
      a.innerHTML = 'السلة <i style="display:none">0</i>';
      var cta = hd.querySelector('.cta');
      if (cta) hd.insertBefore(a, cta); else hd.appendChild(a);
    }
    badge();
    var bar = document.querySelector('.fbar');
    if (bar) {
      var items = [].slice.call(document.querySelectorAll('[data-cat]'));
      var q = bar.querySelector('.fsearch'), active = 'all';
      var none = document.querySelector('.fnone');
      var apply = function(){
        var term = (q && q.value || '').trim();
        var shown = 0;
        items.forEach(function(it){
          var okCat = active === 'all' || it.dataset.cat === active;
          var okTxt = !term || it.textContent.indexOf(term) > -1;
          var on = okCat && okTxt;
          it.style.display = on ? '' : 'none';
          if (on) shown++;
        });
        if (none) none.style.display = shown ? 'none' : 'block';
      };
      bar.addEventListener('click', function(e){
        var c = e.target.closest('.chip'); if (!c) return;
        bar.querySelectorAll('.chip').forEach(function(x){ x.classList.toggle('on', x === c); x.setAttribute('aria-pressed', x === c); });
        active = c.dataset.f; apply();
      });
      if (q) q.addEventListener('input', apply);
    }
  });
  var origAdd = document.addEventListener;
})();
