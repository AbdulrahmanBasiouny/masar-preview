/* Package 2: programs.json is the single source of truth for the prices
   shown on catalog / program / Live / Self pages.
   Every price element that must follow the JSON carries a data attribute
   (data-price-live, data-price-self, data-first-live, data-remaining-live,
   data-first-self, data-remaining-self). The static text in the HTML is an
   identical fallback, so the page stays correct if the JSON cannot be
   fetched (e.g. file://). The program for an element is its closest
   [data-slug] ancestor, or body[data-p] on single-program pages.
   null in the JSON means "يحدد قبل الدفع". 0 in the JSON means a
   confirmed free price — show «مجانًا», never «0 ر.س».
   Risk Workshop is confirmed free (owner decision 2026-12-08, A4 closed);
   it carries no data-* price attributes, so this script never touches its
   displayed price.
   Lesson counts (P1-5): any element carrying data-lessons is shown only
   when the JSON lessons value is a confirmed count > 1; null / 0 / 1
   (e.g. mba=1, human-resources-management=0 — placeholders, not real
   counts) hide the element instead of displaying a bogus number. No page
   renders a lesson count today, so this is a guard for markup added
   later; such markup must still ship hidden or with correct static text,
   because this runs only after the JSON loads. */
(function () {
  var SRC = (function () { try { return document.currentScript ? document.currentScript.src : ''; } catch (e) { return ''; } })();
  var fmt = function (v) { return v.toLocaleString('en-US') + ' ر.س'; };
  var TBD = 'يحدد قبل الدفع';

  function apply(data) {
    var map = {};
    (data.programs || []).forEach(function (p) { map[p.slug] = p; });
    window.MASAR_PROGRAMS = data;
    var bodySlug = (document.body && document.body.getAttribute('data-p')) || '';
    function progFor(el) {
      var n = el.closest ? el.closest('[data-slug]') : null;
      if (n && map[n.getAttribute('data-slug')]) return map[n.getAttribute('data-slug')];
      if (bodySlug && map[bodySlug]) return map[bodySlug];
      return null;
    }
    function setPrice(els, get) {
      els.forEach(function (el) {
        var p = progFor(el);
        if (!p) return;
        var v = get(p);
        el.textContent = (v == null) ? TBD : (v === 0 ? 'مجانًا' : fmt(v));
      });
    }
    setPrice(document.querySelectorAll('[data-price-live]'), function (p) { return p.modes.live.priceSar; });
    setPrice(document.querySelectorAll('[data-price-self]'), function (p) { return p.modes.self.priceSar; });
    setPrice(document.querySelectorAll('[data-first-live]'), function (p) { return p.modes.live.firstPaymentSar; });
    setPrice(document.querySelectorAll('[data-remaining-live]'), function (p) { return p.modes.live.remainingSar; });
    setPrice(document.querySelectorAll('[data-first-self]'), function (p) { return p.modes.self.firstPaymentSar; });
    setPrice(document.querySelectorAll('[data-remaining-self]'), function (p) { return p.modes.self.remainingSar; });
    /* Keep the catalog price filter/sort (data-price = Live price) in sync
       with the JSON. Only non-null Live prices are written; the Risk
       Workshop card keeps its existing data-price="0" (confirmed free,
       owner decision 2026-12-08, A4 closed). */
    document.querySelectorAll('[data-lessons]').forEach(function (el) {
      var p = progFor(el);
      var n = p ? p.lessons : null;
      el.hidden = !(typeof n === 'number' && n > 1);
    });
    document.querySelectorAll('.pcard[data-slug]').forEach(function (card) {
      var p = map[card.getAttribute('data-slug')];
      if (p && p.modes.live.priceSar != null) card.setAttribute('data-price', String(p.modes.live.priceSar));
    });
  }

  function url() {
    if (SRC) { try { return new URL('data/programs.json', new URL('.', SRC).href).href; } catch (e) { /* fall through */ } }
    return (location.pathname.indexOf('/p/') > -1)
      ? '../assets/data/programs.json'
      : 'assets/data/programs.json';
  }

  fetch(url())
    .then(function (res) { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
    .then(apply)
    .catch(function () { /* static fallback text stays in effect */ });
})();
