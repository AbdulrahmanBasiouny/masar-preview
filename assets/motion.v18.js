/* masar — motion layer v18
   Scroll reveals, stagger, parallax, pointer tilt and counters.
   Everything is opt-in from JS: if this file fails, the page renders as before.
   prefers-reduced-motion disables the lot. */
(function () {
  var doc = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) return;
  doc.classList.add('jm');

  function each(sel, fn) { Array.prototype.forEach.call(document.querySelectorAll(sel), fn); }

  /* ---- 1. reveals ------------------------------------------------------- */
  var groups = [
    ['.hero .kick, .hero h1, .hero .lead, .ph .kick, .ph h1, .ph .lead', 'rv'],
    ['.sec h2, .sec > .wrap > h2', 'rv'],
    ['.card, .prog, .pcard, .mod, .q, .fact, .stat, .relc, .cstep, .paystep, .plan', 'rv'],
    ['.pricebox, .specimen, .cstats>div, .sart', 'rv']
  ];
  var seen = new Set();
  groups.forEach(function (g) {
    each(g[0], function (el) {
      if (seen.has(el)) return; seen.add(el);
      if (el.closest('.stack3d')) return;
      el.classList.add('rv');
      var sibs = el.parentElement ? Array.prototype.slice.call(el.parentElement.children) : [];
      var i = sibs.indexOf(el);
      if (i > 0 && i < 5) el.classList.add('rv-d' + Math.min(i, 4));
    });
  });

  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) {
      if (!e.isIntersecting) return;
      e.target.classList.add('in');
      io.unobserve(e.target);
    });
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  each('.rv', function (el) { io.observe(el); });

  /* ---- 2. parallax on art bands and cover artwork ----------------------- */
  var px = [];
  each('.sart', function (el) { px.push([el, 0.16, el.querySelector('x')]); });
  each('.pcov .art', function (el) { px.push([el, 0.05, null]); });
  var ticking = false;
  function onScroll() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(function () {
      var vh = window.innerHeight;
      px.forEach(function (p) {
        var el = p[0], r = el.getBoundingClientRect();
        if (r.bottom < -200 || r.top > vh + 200) return;
        var mid = r.top + r.height / 2 - vh / 2;
        el.style.backgroundPositionY = (50 - mid * p[1] / 10) + '%';
      });
      ticking = false;
    });
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ---- 3. pointer tilt on cards (fine pointers only) -------------------- */
  if (window.matchMedia('(hover:hover) and (pointer:fine)').matches) {
    each('.pcard, .prog, .card, .relc', function (el) {
      el.classList.add('tilt');
      el.addEventListener('pointermove', function (ev) {
        var r = el.getBoundingClientRect();
        var dx = (ev.clientX - r.left) / r.width - 0.5;
        var dy = (ev.clientY - r.top) / r.height - 0.5;
        el.style.transform = 'perspective(760px) rotateX(' + (-dy * 4.2).toFixed(2) + 'deg) rotateY(' + (dx * 5).toFixed(2) + 'deg) translateY(-2px)';
      });
      el.addEventListener('pointerleave', function () { el.style.transform = ''; });
    });
  }

  /* ---- 4. counters ------------------------------------------------------ */
  function animate(el) {
    var raw = el.textContent.trim();
    var m = raw.match(/^([+]?)([\d,]+(?:\.\d+)?)$/);
    if (!m) return;
    var dec = (m[2].split('.')[1] || '').length;
    var target = parseFloat(m[2].replace(/,/g, ''));
    var start = performance.now(), dur = 1200;
    function step(t) {
      var k = Math.min(1, (t - start) / dur);
      var v = target * (1 - Math.pow(1 - k, 3));
      var out = dec ? v.toFixed(dec) : Math.round(v).toLocaleString('en-US');
      el.textContent = m[1] + out;
      if (k < 1) requestAnimationFrame(step);
      else el.textContent = raw;
    }
    requestAnimationFrame(step);
  }
  var cio = new IntersectionObserver(function (es) {
    es.forEach(function (e) { if (e.isIntersecting) { animate(e.target); cio.unobserve(e.target); } });
  }, { threshold: 0.6 });
  each('.stat b, .cstats b', function (el) { cio.observe(el); });
})();
