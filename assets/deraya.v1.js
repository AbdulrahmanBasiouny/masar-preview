/* Deraya-blueprint upgrade behaviour (2026-12-13, dev only).
   Dropdowns, Ctrl+K quick search (reuses search.v2.js overlay),
   program-page tabs scrollspy, sticky price-card live/self toggle,
   single floating WhatsApp button (official number only). */
(function () {
  'use strict';
  var WA = '966577480348'; /* official Masar WhatsApp only */

  /* ---- Header dropdowns: click toggles (hover/focus handled in CSS) ---- */
  var items = Array.prototype.slice.call(document.querySelectorAll('.nitem.has-sub'));
  function closeAll(except) {
    items.forEach(function (it) {
      if (it === except) return;
      it.classList.remove('open');
      var b = it.querySelector('.nlink');
      if (b) b.setAttribute('aria-expanded', 'false');
    });
  }
  items.forEach(function (it) {
    var btn = it.querySelector('button.nlink');
    if (!btn) return;
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      var open = it.classList.toggle('open');
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      closeAll(it);
    });
  });
  document.addEventListener('click', function (e) {
    if (!e.target.closest || !e.target.closest('.nitem')) closeAll(null);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeAll(null);
    /* ---- Quick search: Ctrl/Cmd+K reuses the existing search overlay ---- */
    if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      if (window.masarSearch) window.masarSearch('');
    }
  });

  /* ---- Program-page tabs scrollspy ---- */
  var tabLinks = Array.prototype.slice.call(document.querySelectorAll('.tabs a[href^="#"]'));
  if (tabLinks.length && 'IntersectionObserver' in window) {
    var byId = {};
    tabLinks.forEach(function (a) { byId[a.getAttribute('href').slice(1)] = a; });
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        tabLinks.forEach(function (a) { a.classList.remove('on'); });
        var a = byId[en.target.id];
        if (a) a.classList.add('on');
      });
    }, { rootMargin: '-25% 0px -65% 0px' });
    Object.keys(byId).forEach(function (id) {
      var el = document.getElementById(id);
      if (el) spy.observe(el);
    });
  }

  /* ---- Sticky price card: live / self-study toggle inside the card ---- */
  document.querySelectorAll('.pricebox[data-pb]').forEach(function (box) {
    var btns = Array.prototype.slice.call(box.querySelectorAll('.mode-toggle button[data-mode]'));
    if (!btns.length) return;
    var priceEl = box.querySelector('[data-pb-price]');
    var firstEl = box.querySelector('[data-pb-first]');
    var restEl = box.querySelector('[data-pb-rest]');
    var cta = box.querySelector('[data-pb-cta]');
    function fmt(v) { return Number(v).toLocaleString('en-US') + ' ر.س'; }
    function setMode(mode) {
      btns.forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false'); });
      var price = box.dataset[mode + 'Price'];
      if (priceEl) priceEl.textContent = (price === '' || price == null) ? 'استفسر عن السعر' : fmt(price);
      if (firstEl && box.dataset[mode + 'First']) firstEl.textContent = fmt(box.dataset[mode + 'First']);
      if (restEl && box.dataset[mode + 'Rest']) restEl.textContent = fmt(box.dataset[mode + 'Rest']);
      if (cta && box.dataset[mode + 'Href']) cta.href = box.dataset[mode + 'Href'];
    }
    btns.forEach(function (b) {
      b.addEventListener('click', function () { setMode(b.dataset.mode); });
    });
  });

  /* ---- Single floating WhatsApp button, bottom-left, safe spacing ---- */
  if (!document.querySelector('.wafloat')) {
    var a = document.createElement('a');
    a.className = 'wafloat';
    a.href = 'https://wa.me/' + WA + '?text=' + encodeURIComponent('السلام عليكم، أرغب في الاستفسار عن برامج أكاديمية مسار.');
    a.target = '_blank';
    a.rel = 'noopener';
    a.setAttribute('aria-label', 'راسلنا عبر واتساب');
    a.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.91.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z"/></svg>';
    document.body.appendChild(a);
  }
})();
