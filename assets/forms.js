/* Masar preview — form validation + states. */
(function () {
  var MSG = {
    required: 'هذا الحقل مطلوب',
    email: 'اكتب بريدًا إلكترونيًا صحيحًا',
    phone: 'اكتب رقم جوال صحيح (مثال 05xxxxxxxx)',
    short: 'النص قصير جدًا',
    card: 'رقم البطاقة يجب أن يكون 16 رقمًا',
    exp: 'التاريخ بصيغة MM/YY',
    cvc: '3 أرقام'
  };

  function label(field) {
    var el = field.closest('.field');
    if (!el) {
      el = document.createElement('div');
      el.className = 'field';
      field.parentNode.insertBefore(el, field);
      el.appendChild(field);
    }
    return el;
  }

  function msgEl(el) {
    var m = el.querySelector('.emsg');
    if (!m) {
      m = document.createElement('span');
      m.className = 'emsg';
      m.id = 'e' + Math.random().toString(36).slice(2, 8);
      el.appendChild(m);
    }
    return m;
  }

  function setError(field, text) {
    var el = label(field), m = msgEl(el);
    if (text) {
      el.classList.add('bad');
      m.textContent = text;
      field.setAttribute('aria-invalid', 'true');
      field.setAttribute('aria-describedby', m.id);
    } else {
      el.classList.remove('bad');
      m.textContent = '';
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    }
    return !text;
  }

  function check(field) {
    var v = (field.value || '').trim();
    var t = (field.type || '').toLowerCase();
    var name = (field.name || field.id || '').toLowerCase();
    if (t === 'checkbox' && field.required && !field.checked) return setError(field, MSG.required);
    if (field.required && !v) return setError(field, MSG.required);
    if (!v) return setError(field, '');
    if (t === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return setError(field, MSG.email);
    if ((t === 'tel' || /phone|mobile|jawal/.test(name)) && !/^[+]?[\d\s()-]{8,}$/.test(v)) return setError(field, MSG.phone);
    if (/card|pan/.test(name) && !/^\d{16}$/.test(v.replace(/\s/g, ''))) return setError(field, MSG.card);
    if (/exp|expiry/.test(name) && !/^(0[1-9]|1[0-2])\/\d{2}$/.test(v)) return setError(field, MSG.exp);
    if (/cvc|cvv/.test(name) && !/^\d{3,4}$/.test(v)) return setError(field, MSG.cvc);
    if (field.tagName === 'TEXTAREA' && field.required && v.length < 10) return setError(field, MSG.short);
    return setError(field, '');
  }

  function validate(form) {
    var fields = form.querySelectorAll('input,textarea,select');
    var first = null;
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.type === 'hidden' || f.disabled) continue;
      if (!check(f) && !first) first = f;
    }
    if (first) { first.focus(); return false; }
    return true;
  }

  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (!f || f.tagName !== 'FORM') return;
    if (!validate(f)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    var btn = f.querySelector('button[type=submit]');
    if (f.id !== 'verifyForm' && btn && !btn.dataset.busy) {
      btn.dataset.busy = '1';
      btn.dataset.label = btn.textContent;
      btn.textContent = 'جارٍ الإرسال…';
      btn.setAttribute('aria-busy', 'true');
      setTimeout(function () {
        btn.textContent = btn.dataset.label;
        btn.removeAttribute('aria-busy');
        delete btn.dataset.busy;
      }, 1400);
    }
  }, true);

  document.addEventListener('blur', function (e) {
    var f = e.target;
    if (f && (f.tagName === 'INPUT' || f.tagName === 'TEXTAREA' || f.tagName === 'SELECT') && f.closest('form')) check(f);
  }, true);

  document.addEventListener('input', function (e) {
    var f = e.target;
    if (f && f.getAttribute('aria-invalid') === 'true') check(f);
  }, true);
  /* Preselect contact program from ?p=<slug> (quote-request context). */
  document.addEventListener('DOMContentLoaded', function () {
    var sel = document.getElementById('contactProgram');
    if (!sel) return;
    var slug = new URLSearchParams(location.search).get('p');
    if (slug && sel.querySelector('option[value="' + slug + '"]')) sel.value = slug;
  });
})();
