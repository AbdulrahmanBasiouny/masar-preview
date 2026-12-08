/* Masar preview — shop, cart and checkout state machine (localStorage only).
   The cart, plan choice (instalment 20%+80%, never auto-charged, or full
   100%) and payment-method UI live here. Payment itself is REAL now: the
   checkout submit is intercepted by assets/api.v1.js (capture phase) and
   goes to the Worker POST /api/pay/create, which returns the hosted
   checkout URL — no card data is ever entered on this site.
   The old client-side simulation (fake order reference, "not a real payment" wording)
   is RETIRED: if api.v1.js is absent, the submit handler below shows an
   honest error instead of faking a confirmation — a payment must never
   be faked. The mock hosted page exists ONLY inside the local
   test harness (mock mode); it is never presented as a real payment.
   Free programs (owner-confirmed, e.g. Risk Management Workshop, 2026-12-08):
   price 0 is a CONFIRMED free price, not a missing price. A cart item is
   free ONLY when its add button carries data-free="1" (explicit marker);
   a bare price-0 item without the marker is still rejected, so a
   hand-crafted localStorage cart can never smuggle a zero total through.
   A free-only cart checks out as a free registration (0 SAR, no payment
   method, no card fields) — handled by the Worker, not here.
   Package 0 fixes: price validation on add-to-cart; real disabled state on #toCheckout
   (aria-disabled + tabindex -1 + href removed when not ok); checkout() re-reads the cart
   at submit and blocks empty / zero-value / mixed carts; direct open of checkout.html
   with an invalid cart shows the empty-cart state instead of a fake order;
   depth-aware cart link (cart.html, ../cart.html from /p/); case-insensitive filters;
   badge refreshes after add / qty / remove; cart names escaped in rows(). */
(function () {
  var KEY = 'masar_cart_v1';
  var fmt = function (n) { return n.toLocaleString('en-US'); };
  function read() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
  function write(v) { localStorage.setItem(KEY, JSON.stringify(v)); }
  function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  /* Confirmed-free item: price exactly 0 AND the explicit free marker.
     A price-0 item without the marker is invalid (TBD / tampered cart). */
  function isFreeItem(x) { return !!x && x.free === true && x.price === 0; }
  function validItem(x) { return x && isFinite(x.price) && x.qty >= 1 && (x.price > 0 || isFreeItem(x)); }
  function validCart(cart) { return cart.length > 0 && cart.every(validItem); }
  function isFreeCart(cart) { return cart.length > 0 && cart.every(isFreeItem); }

  /* add to cart */
  document.addEventListener('click', function (e) {
    var b = e.target.closest('.add');
    if (!b) return;
    var pr = +b.dataset.price;
    /* Free add: only a button explicitly marked data-free="1" with price 0
       may add a free item; any other zero/negative/NaN price is refused. */
    var isFree = b.dataset.free === '1' && pr === 0;
    if (!(pr > 0 || isFree)) return;
    var cart = read();
    var id = b.dataset.id;
    var found = cart.filter(function (x) { return x.id === id; })[0];
    if (found) found.qty += 1;
    else cart.push({ id: id, name: b.dataset.name, price: pr, qty: 1, free: isFree });
    write(cart);
    if (window.masarBadge) window.masarBadge();
    var old = b.textContent;
    b.textContent = 'تمت الإضافة ✓';
    b.disabled = true;
    setTimeout(function () { b.textContent = old; b.disabled = false; }, 1200);
  });

  function rows(cart) {
    return cart.map(function (it) {
      return '<div class="les" data-id="' + esc(it.id) + '" style="justify-content:space-between">' +
        '<div><b>' + esc(it.name) + '</b><small>' + (isFreeItem(it) ? 'مجانًا' : fmt(it.price) + ' ر.س') + ' × ' + it.qty + '</small></div>' +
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
    var freeOnly = isFreeCart(cart);
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = fmt(v) + ' ر.س'; };
    var setTxt = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };
    if (freeOnly) { setTxt('sumTotal', 'مجانًا'); setTxt('sumNow', 'مجانًا'); setTxt('sumLater', '—'); }
    else { set('sumTotal', t.total); set('sumNow', t.now); set('sumLater', t.later); }
    var go = document.getElementById('toCheckout');
    if (go) {
      var ok = validCart(cart);
      go.style.pointerEvents = ok ? 'auto' : 'none';
      go.style.opacity = ok ? 1 : .5;
      if (ok) { go.removeAttribute('aria-disabled'); go.removeAttribute('tabindex'); if (!go.getAttribute('href')) go.setAttribute('href', 'checkout.html'); }
      else { go.setAttribute('aria-disabled', 'true'); go.setAttribute('tabindex', '-1'); go.removeAttribute('href'); }
    }
    if (window.masarBadge) window.masarBadge();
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
    function block() {
      form.hidden = true;
      var done = document.getElementById('coDone');
      var msg = document.getElementById('coMsg');
      if (msg) msg.textContent = 'سلتك فاضية أو فيها برنامج بدون سعر مؤكد. اختر برنامجًا بسعر مؤكد من صفحة الأسعار أو المتجر ثم أعد المحاولة.';
      if (done) done.classList.add('show');
      var btn = form.querySelector('button[type=submit]');
      if (btn) btn.disabled = true;
    }
    var cart = read();
    if (!validCart(cart)) { block(); return; }
    var t = totals(cart);
    var set = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = fmt(v) + ' ر.س'; };
    var setTxt = function (id, v) { var el = document.getElementById(id); if (el) el.textContent = v; };
    set('coTotal', t.total); set('coNow', t.now); set('coLater', t.later);

    /* Free-only cart: no payment is due, so the plan + method boxes and
       the card fields are hidden and the card inputs disabled (forms.js
       validation skips disabled fields). The summary shows «مجانًا» and
       the submit button becomes a free-registration button. A mixed cart
       (free + paid) keeps the normal payment flow. */
    var freeOnly = isFreeCart(cart);
    if (freeOnly) {
      var planBox = document.getElementById('planBox'), methodBox = document.getElementById('methodBox');
      if (planBox) planBox.hidden = true;
      if (methodBox) methodBox.hidden = true;
      var cf0 = document.getElementById('cardFields'); if (cf0) cf0.hidden = true;
      ['coCard', 'coExp', 'coCvc'].forEach(function (id) { var el = document.getElementById(id); if (el) el.disabled = true; });
      setTxt('coTotal', 'مجانًا'); setTxt('coNow', 'مجانًا'); setTxt('coLater', '—');
      setTxt('coPlan', 'تسجيل مجاني'); setTxt('coMethod', '—');
      setTxt('coNowLbl', 'المطلوب الآن'); setTxt('coLaterLbl', 'المتبقي');
      var na2 = document.getElementById('coNoAuto'); if (na2) na2.hidden = true;
      var st2d = document.getElementById('st2Desc'); if (st2d) st2d.textContent = 'تسجيل مجاني — بلا دفع.';
    }

    /* Package 5: payment-plan + payment-method choice (UI only — the
       payment itself is real and goes through the Worker + the hosted
       checkout page (see assets/api.v1.js). Plan: instalment 20% now + 80%
       before the first session (live-site rule, default) or full payment
       100% now. The 80% remainder is NEVER auto-charged: it is paid
       manually via a link, and no card is saved for automatic charging.
       Methods are shown only as labels here — the method box is hidden
       by api.v1.js because the hosted page takes the payment, so
       no card data is ever entered on this site. */
    var METHOD_LABELS = { card: 'بطاقة', wallet: 'محفظة إلكترونية', fawry: 'فوري', bank: 'تحويل بنكي', applepay: 'Apple Pay' };
    var METHOD_NOTES = {
      card: 'ستُدخل بيانات الدفع في صفحة فواتيرك الآمنة — لا تُدخل أي بيانات بطاقة في هذه الصفحة.',
      wallet: 'ستُدخل بيانات الدفع في صفحة فواتيرك الآمنة — لا تُدخل أي بيانات في هذه الصفحة.',
      fawry: 'ستُدخل بيانات الدفع في صفحة فواتيرك الآمنة — لا تُدخل أي بيانات في هذه الصفحة.',
      bank: 'ستُدخل بيانات الدفع في صفحة فواتيرك الآمنة — لا تُدخل أي بيانات في هذه الصفحة.',
      applepay: 'ستُدخل بيانات الدفع في صفحة فواتيرك الآمنة — لا تُدخل أي بيانات في هذه الصفحة.' };
    var submitBtn = form.querySelector('button[type=submit]');
    var planVal = function () { var c = form.querySelector('input[name="plan"]:checked'); return c ? c.value : 'install'; };
    var methodVal = function () { var c = form.querySelector('input[name="paymethod"]:checked'); return c ? c.value : 'card'; };
    function applyPlan() {
      if (freeOnly) return;
      var tt = totals(read());
      var plan = planVal();
      var now = plan === 'full' ? tt.total : tt.now, later = plan === 'full' ? 0 : tt.later;
      set('coNow', now); set('coLater', later);
      setTxt('coPlan', plan === 'full' ? 'دفع كامل 100%' : 'تقسيط 20% + 80%');
      setTxt('coNowLbl', plan === 'full' ? 'تدفعه الآن (100%)' : 'تدفعه الآن (20%)');
      setTxt('coLaterLbl', plan === 'full' ? 'الباقي — لا يوجد' : 'الباقي قبل الجلسة');
      var na = document.getElementById('coNoAuto'); if (na) na.hidden = (plan !== 'install');
      var nan = document.getElementById('coNoAutoNote'); if (nan) nan.hidden = (plan !== 'install');
      var st2 = document.getElementById('st2Desc'); if (st2) st2.textContent = plan === 'full' ? 'دفع كامل لتثبيت المقعد.' : '20% لتثبيت المقعد عبر فواتيرك — الباقي لا يُخصم تلقائيًا.';
      if (submitBtn) submitBtn.textContent = plan === 'full' ? 'ادفع كامل المبلغ الآن عبر فواتيرك' : 'ادفع 20% الآن عبر فواتيرك';
    }
    function applyMethod() {
      if (freeOnly) return;
      var m = methodVal();
      setTxt('coMethod', METHOD_LABELS[m] || m);
      setTxt('methodNote', METHOD_NOTES[m] || '');
      var cf = document.getElementById('cardFields');
      var isCard = (m === 'card');
      if (cf) { cf.hidden = !isCard; cf.style.display = isCard ? '' : 'none'; }
      /* forms.js validation skips disabled fields, so card inputs are only
         required when the card method is chosen. */
      ['coCard', 'coExp', 'coCvc'].forEach(function (id) { var el = document.getElementById(id); if (el) el.disabled = !isCard; });
    }
    form.querySelectorAll('input[name="plan"]').forEach(function (r) { r.addEventListener('change', applyPlan); });
    form.querySelectorAll('input[name="paymethod"]').forEach(function (r) { r.addEventListener('change', applyMethod); });
    applyPlan(); applyMethod();
    if (freeOnly && submitBtn) submitBtn.textContent = 'سجّل مجانًا';

    form.addEventListener('submit', function (e) {
      /* Fallback only: assets/api.v1.js intercepts this submit in the
         capture phase and runs the real Worker flow, so this handler
         normally never runs. If api.v1.js is absent, NEVER fake a
         confirmation — show an honest error and keep the cart, so the
         user can retry once the Worker wiring is back. */
      e.preventDefault();
      var nowCart = read();
      if (!validCart(nowCart)) { block(); return; }
      var btn = form.querySelector('button[type=submit]');
      if (btn) { btn.textContent = 'جارٍ إنشاء طلب الدفع…'; btn.setAttribute('aria-busy', 'true'); }
      var done = document.getElementById('coDone');
      var msg = document.getElementById('coMsg');
      var dh = document.querySelector('#coDone b');
      if (dh) dh.textContent = 'تعذّر إتمام الدفع';
      if (msg) msg.textContent = 'تعذّر الاتصال بالخادم المحلي — لم يُنشَأ أي طلب ولم يُحصَّل أي مبلغ. تأكد أن مخدّم الـ Worker يعمل (node worker/local-harness.mjs 8787) ثم أعد المحاولة.';
      if (done) {
        done.classList.add('show');
        done.style.background = '#FDECEC'; done.style.borderColor = 'rgba(255,107,129,.6)'; done.style.color = '#5B1220';
      }
      if (btn) { btn.textContent = 'أعد المحاولة'; btn.removeAttribute('aria-busy'); }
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
  window.masarBadge = badge;
  document.addEventListener('DOMContentLoaded', function(){
    var hd = document.querySelector('.hd .in');
    if (hd && !document.querySelector('.cartb')) {
      var a = document.createElement('a');
      a.className = 'btn s cartb'; a.href = (location.pathname.indexOf('/p/') !== -1 ? '../' : '') + 'cart.html'; a.setAttribute('aria-label','سلة المشتريات');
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
        var term = (q && q.value || '').trim().toLowerCase();
        var shown = 0;
        items.forEach(function(it){
          var okCat = active === 'all' || it.dataset.cat === active;
          var okTxt = !term || it.textContent.toLowerCase().indexOf(term) > -1;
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
})();
