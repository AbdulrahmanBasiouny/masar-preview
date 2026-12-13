/* Masar Preview — Worker API wiring (Phase 1 design flows).
   Connects register / checkout / pricing / login / dashboard / profile to the local
   Cloudflare Worker backend (worker/src) via the local harness.
   - SINGLE configurable API base: window.MASAR_API_BASE (default: the
     local harness on http://127.0.0.1:8787). Production activation still
     needs a real Cloudflare deployment + owner approval — no deployed URL
     is invented here.
   - The session token is the ONLY credential kept client-side, in
     sessionStorage (never localStorage, never logged). Passwords are sent
     only over the login/register calls and never stored.
   - This script intercepts the flow forms in the CAPTURE phase on
     document (registered after forms.js, so forms.js validation still runs
     first and blocks invalid submits). stopImmediatePropagation() keeps the
     old simulation handlers in site.js / shop.v16.js from running.
   - Amounts are NEVER trusted from the browser: the Worker computes every
     amount server-side from programs.json. The pages only display the
     server's response.
   - Fawaterk is a hosted checkout: no card data is ever entered on this
     site. checkout.html redirects to the paymentUrl the Worker returns.
     In local mock mode that URL is the harness mock-checkout page; the
     harness posts a signed webhook, and only the webhook marks an order
     paid.
   - pricing.html #payForm does NOT pay here: it forwards to register.html
     (real registration, with the entered name/phone/email pre-filled),
     because account creation needs a password the pricing form does not
     collect. TBD programs go to the same register flow, which shows the
     lead panel.
   - Lead capture (POST /api/lead) exists on register.html AND checkout.html
     (#leadPanel / #leadForm on both). The checkout panel adds an optional
     notes field; the Worker stores name/phone/email/programSlug (notes are
     sent but not persisted by the current Worker — a Worker change, not
     a browser one). */
(function () {
  "use strict";

  /* ---- Single configurable API base (override before this script loads) ---- */
  var API_BASE = window.MASAR_API_BASE || "http://127.0.0.1:8787";
  window.MASAR_API_BASE = API_BASE;

  var TOKEN_KEY = "masar_session_token";
  var TRAINEE_KEY = "masar_trainee";

  /* ---------------- small helpers ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fmt(n) { return Number(n).toLocaleString("en-US") + " ر.س"; }
  function val(id) { var el = document.getElementById(id); return el ? el.value.trim() : ""; }
  function setText(id, v) { var el = document.getElementById(id); if (el) el.textContent = v; }
  function show(el) { if (el) el.hidden = false; }
  function hide(el) { if (el) el.hidden = true; }

  var programsPromise = null;
  function getPrograms() {
    if (!programsPromise) {
      programsPromise = fetch(new URL("assets/data/programs.json", location.href))
        .then(function (r) { return r.ok ? r.json() : null; })
        .catch(function () { return null; });
    }
    return programsPromise;
  }
  function programBySlug(data, slug) {
    if (!data || !data.programs) return null;
    for (var i = 0; i < data.programs.length; i++) if (data.programs[i].slug === slug) return data.programs[i];
    return null;
  }
  function modeLabel(mode) { return mode === "self" ? "مسجّل — دراسة ذاتية" : "مع مدرب — بث مباشر"; }
  function planLabel(plan) { return plan === "full" ? "دفع كامل 100%" : "تقسيط 20% + 80%"; }
  function orderStatusLabel(s) {
    return { paid: "مدفوعة", pending: "بانتظار الدفع", failed: "فشلت", free: "مجانية" }[s] || s;
  }

  /* ---------------- API client ---------------- */
  function token() { try { return sessionStorage.getItem(TOKEN_KEY); } catch (e) { return null; } }
  function setToken(t, trainee) {
    try {
      if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY);
      if (trainee) sessionStorage.setItem(TRAINEE_KEY, JSON.stringify(trainee)); else sessionStorage.removeItem(TRAINEE_KEY);
    } catch (e) { /* storage unavailable: session-only */ }
  }
  function clearSession() { setToken(null, null); }
  function cachedTrainee() {
    try { var t = sessionStorage.getItem(TRAINEE_KEY); return t ? JSON.parse(t) : null; } catch (e) { return null; }
  }

  function api(path, opts) {
    opts = opts || {};
    var headers = { "content-type": "application/json" };
    var t = token();
    if (opts.auth !== false && t) headers.authorization = "Bearer " + t;
    return fetch(API_BASE + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { data = { _raw: text }; }
        return { status: res.status, ok: res.ok, data: data };
      });
    }).catch(function (err) {
      return { status: 0, ok: false, data: { error: "network_error", detail: String(err && err.message ? err.message : err) } };
    });
  }

  var ERR_AR = {
    network_error: "تعذّر الاتصال بالخادم المحلي — تأكد أن مخدّم الـ Worker يعمل (node worker/local-harness.mjs 8787).",
    invalid_credentials: "البريد الإلكتروني أو كلمة المرور غير صحيحة.",
    unauthorized: "انتهت الجلسة — سجّل دخولك مجددًا.",
    validation_failed: "تحقق من الحقول المطلوبة ثم أعد المحاولة.",
    email_exists: "هذا البريد مسجّل بالفعل — سجّل دخولك بكلمة مرورك.",
    price_not_determined: "السعر يُحدَّد قبل الدفع — سيتواصل معك فريق مسار لتأكيد السعر.",
    program_not_found: "البرنامج غير موجود.",
    program_has_price: "هذا البرنامج له سعر مؤكد — سجّل فيه مباشرة بدل ترك بيانات تواصل.",
    rate_limited: "تم إرسال عدة طلبات متتالية — انتظر قليلًا ثم أعد المحاولة، أو راسلنا مباشرة على support@masar-academy.org.",
    invalid_json: "تعذّر إرسال البيانات — أعد المحاولة.",
    invalid_token: "رابط الاستعادة غير صالح أو انتهت صلاحيته — اطلب رابطًا جديدًا من صفحة استعادة كلمة المرور.",
  };
  function errText(res) {
    if (!res || !res.data) return ERR_AR.network_error;
    if (res.data.error && ERR_AR[res.data.error]) return ERR_AR[res.data.error];
    if (res.data.errors && res.data.errors.length) return res.data.errors.map(function (e) { return e.message; }).join("، ");
    if (res.data.detail) return res.data.detail;
    return "حدث خطأ غير متوقع (رمز " + res.status + ").";
  }

  /* Inline form error box (one per form, created on demand). Phase 1
     CSS has no .flow-error class, so the box carries its own inline
     styling (same red error treatment as forms.js .emsg). */
  function formError(form, msg) {
    if (!form) return;
    var box = form.querySelector(".flow-error");
    if (!box) {
      box = document.createElement("p");
      box.className = "flow-error";
      box.setAttribute("role", "alert");
      box.style.cssText = "background:rgba(255,107,129,.12);border:1px solid rgba(255,107,129,.55);border-radius:12px;padding:12px 16px;color:#FF9AA9;font-size:15px;font-weight:700;margin:0 0 16px";
      form.insertBefore(box, form.firstChild);
    }
    box.textContent = msg;
    /* WhatsApp fallback: a failed form/API submit is never a dead end.
       Context: corporate form -> corporate template; contact form ->
       the selected program (if any); anything else -> general.
       Number/templates come from window.MasarWhatsApp (assets/site.js,
       loaded before this file on every page); if it is unavailable the
       plain error text still shows. DOM-built anchor: no user input is
       interpolated into HTML. */
    if (window.MasarWhatsApp) {
      var waContext = "general", waProgram = "";
      if (form.id === "corpForm") waContext = "corporate";
      else if (form.id === "contactForm") {
        var sel = form.querySelector("#contactProgram");
        if (sel && sel.value && sel.value !== "other" && sel.selectedOptions[0]) {
          waContext = "program"; waProgram = sel.selectedOptions[0].textContent;
        }
      }
      var wa = document.createElement("a");
      wa.href = window.MasarWhatsApp.link(waContext, waProgram);
      wa.target = "_blank"; wa.rel = "noopener";
      wa.setAttribute("data-wa-auto", "form-error");
      wa.style.cssText = "color:#7CF0B4;text-decoration:underline";
      wa.textContent = "راسلنا عبر واتساب";
      box.appendChild(document.createTextNode(" — أو "));
      box.appendChild(wa);
      box.appendChild(document.createTextNode(" وسنرد عليك مباشرة."));
    }
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function clearFormError(form) { var b = form && form.querySelector(".flow-error"); if (b) b.hidden = true; }

  function formSuccess(form, msg) {
    if (!form) return;
    var box = form.querySelector(".flow-success");
    if (!box) {
      box = document.createElement("p");
      box.className = "flow-success";
      box.setAttribute("role", "status");
      box.style.cssText = "background:rgba(124,240,180,.12);border:1px solid rgba(124,240,180,.55);border-radius:12px;padding:12px 16px;color:#7CF0B4;font-size:15px;font-weight:700;margin:0 0 16px";
      form.insertBefore(box, form.firstChild);
    }
    box.textContent = msg;
    box.hidden = false;
    box.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function setBusy(btn, busy, label) {
    if (!btn) return;
    if (busy) { btn.disabled = true; if (!btn.dataset.label) btn.dataset.label = btn.textContent; btn.textContent = label || "جارٍ الإرسال…"; }
    else { btn.disabled = false; if (btn.dataset.label) { btn.textContent = btn.dataset.label; delete btn.dataset.label; } }
  }

  /* ---------------- auth helpers ---------------- */
  function me() { return api("/api/auth/me", { method: "GET" }); }
  function login(email, password) { return api("/api/auth/login", { method: "POST", auth: false, body: { email: email, password: password } }); }
  function authRegister(name, phone, email, password) {
    return api("/api/auth/register", { method: "POST", auth: false, body: { name: name, phone: phone, email: email, password: password } });
  }
  /* Create the trainee account if needed, then log in. Returns
     { token, trainee } or { error } (Arabic message). */
  function ensureAccount(name, phone, email, password) {
    return authRegister(name, phone, email, password).then(function (r) {
      if (r.status === 201) return login(email, password).then(finishLogin);
      if (r.status === 409) {
        // Email already has an account: log in with the given password.
        return login(email, password).then(function (lr) {
          if (lr.ok && lr.data.token) return { token: lr.data.token, trainee: lr.data.trainee };
          return { error: "هذا البريد مسجّل بحساب آخر — سجّل دخولك بكلمة مرورك الحالية، أو استخدم بريدًا آخر." };
        });
      }
      return { error: errText(r) };
    });
    function finishLogin(lr) {
      if (lr.ok && lr.data.token) return { token: lr.data.token, trainee: lr.data.trainee };
      return { error: errText(lr) };
    }
  }

  /* ---------------- register.html ---------------- */
  function regProgramAndMode() {
    var sel = $("#regProg");
    var v = sel ? sel.value : "";
    var mode = "live";
    var radios = $all('input[name="mode"]');
    for (var i = 0; i < radios.length; i++) if (radios[i].checked) mode = radios[i].value;
    if (v === "pmp-live") return { slug: "pmp", mode: "live" };
    if (v === "pmp-self") return { slug: "pmp", mode: "self" };
    return { slug: v, mode: mode };
  }

  function seedCart(slug, mode, totalSar, name) {
    try {
      var key = "masar_cart_v1";
      var cart = JSON.parse(localStorage.getItem(key) || "[]");
      if (!Array.isArray(cart)) cart = [];
      var found = false;
      cart.forEach(function (it) { if (it.id === slug) { it.price = totalSar; it.free = totalSar === 0; found = true; } });
      if (!found) cart.push({ id: slug, name: name, price: totalSar, qty: 1, free: totalSar === 0 });
      localStorage.setItem(key, JSON.stringify(cart));
      if (window.masarBadge) window.masarBadge();
    } catch (e) { /* cart seeding is a convenience; checkout still works from the reference */ }
  }

  function showLeadPanel(form, preset) {
    var panel = $("#leadPanel");
    if (!panel) return;
    panel.hidden = false;
    ["leadName", "leadPhone", "leadEmail"].forEach(function (id) {
      var el = document.getElementById(id);
      if (el && preset[id.replace("lead", "").toLowerCase()]) el.value = preset[id.replace("lead", "").toLowerCase()];
    });
    var slugEl = document.getElementById("leadSlug");
    if (slugEl) slugEl.value = preset.programSlug || "";
    var nameEl = document.getElementById("leadProgName");
    if (nameEl) nameEl.textContent = preset.programName || preset.programSlug || "";
    panel.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  /* Lead capture (POST /api/lead) — shared by register.html and
     checkout.html: both pages carry #leadPanel / #leadForm / #leadDone /
     #leadRef with the same ids (one page loads at a time). The checkout
     panel adds an optional #leadNotes field; it is sent in the body and
     the Worker ignores unknown fields (it does not persist notes yet). */
  function bindLeadForm() {
    var leadForm = $("#leadForm");
    if (!leadForm || leadForm.dataset.bound) return;
    leadForm.dataset.bound = "1";
    leadForm.addEventListener("submit", function (e) {
      e.preventDefault();
      e.stopPropagation();
      var btn = leadForm.querySelector('button[type="submit"]');
      setBusy(btn, true, "جارٍ الإرسال…");
      var body = { name: val("leadName"), phone: val("leadPhone"), email: val("leadEmail"), programSlug: val("leadSlug") };
      var notes = val("leadNotes");
      if (notes) body.notes = notes;
      api("/api/lead", { method: "POST", auth: false, body: body }).then(function (r) {
        setBusy(btn, false);
        if (r.status === 201) {
          leadForm.hidden = true;
          var done = $("#leadDone");
          if (done) { done.hidden = false; setText("leadRef", r.data.reference || "—"); }
        } else {
          formError(leadForm, errText(r));
        }
      });
    });
  }

  function initRegister() {
    var form = $("#regForm");
    if (!form) return;
    bindLeadForm();
    // Prefill from the pricing page: #payForm stores the entered
    // name/phone/email in sessionStorage and forwards here. Fill only
    // empty fields, then drop the prefill (single use).
    try {
      var pre = JSON.parse(sessionStorage.getItem("masar_prefill") || "null");
      if (pre) {
        [["fullName", pre.name], ["phone", pre.phone], ["email", pre.email]].forEach(function (pair) {
          var el = document.getElementById(pair[0]);
          if (el && !el.value && pair[1]) el.value = pair[1];
        });
        sessionStorage.removeItem("masar_prefill");
      }
    } catch (e) { /* prefill is a convenience; the form works without it */ }
  }

  function showRegSuccess(d, prog, pm, name, marketer) {
    // Success: real reference + server amounts (never browser-computed).
    var form = $("#regForm");
    if (form) { form.hidden = true; form.style.setProperty("display", "none", "important"); }
    var succ = $("#regSuccess");
    if (succ) succ.hidden = false;
    setText("sumName", name);
    setText("sumProg", (prog ? prog.name : pm.slug) + " — " + modeLabel(pm.mode));
    setText("sumMode", modeLabel(pm.mode));
    setText("sumMarketer", marketer || "—");
    setText("sumTotal", d.status === "free" ? "مجانًا" : fmt(d.totalSar));
    setText("sumRef", d.reference || "—");
    setText("sumFirst", d.status === "free" ? "مجانًا" : fmt(d.firstPaymentSar));
    var head = $("#regSuccessTitle");
    if (head) head.textContent = d.status === "free" ? "تم تسجيلك مجانًا" : "تم استلام تسجيلك";
    var sub = $("#regSuccessSub");
    if (sub) {
      sub.textContent = d.status === "free"
        ? "تسجيلك المجاني محفوظ في النظام برقم مرجعي، ويمكنك متابعته من لوحة المتدرب."
        : "تسجيلك محفوظ في النظام برقم مرجعي. أكمل الدفعة الأولى لتثبيت مقعدك.";
    }
    var toPay = $("#toPricing");
    if (toPay) {
      if (d.status === "free") { toPay.textContent = "الانتقال إلى لوحة المتدرب"; toPay.href = "dashboard.html"; }
      else {
        seedCart(pm.slug, pm.mode, d.totalSar, prog ? prog.name : pm.slug);
        toPay.textContent = "الانتقال إلى الدفع";
        toPay.href = "checkout.html";
      }
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function handleRegisterSubmit(e, form) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var btn = form.querySelector('button[type="submit"]');
    var pm = regProgramAndMode();
    var name = val("fullName"), phone = val("phone"), email = val("email"), password = val("regPassword");
    var marketer = val("marketer");
    var payload = { name: name, phone: phone, email: email, programSlug: pm.slug, mode: pm.mode, plan: "install" };
    if (marketer) payload.marketerId = marketer;

    // TBD check first (client-side, from programs.json — the server is the
    // truth and re-checks; this only avoids creating an account for a lead).
    getPrograms().then(function (data) {
      var prog = programBySlug(data, pm.slug);
      var price = prog && prog.modes && prog.modes[pm.mode] ? prog.modes[pm.mode].priceSar : null;
      if (price === null || price === undefined) {
        showLeadPanel(form, { name: name, phone: phone, email: email, programSlug: pm.slug, programName: prog ? prog.name : pm.slug });
        return;
      }
      setBusy(btn, true, "جارٍ إنشاء حسابك وتسجيلك…");
      ensureAccount(name, phone, email, password).then(function (acc) {
        if (acc.error) { setBusy(btn, false); formError(form, acc.error); return; }
        setToken(acc.token, acc.trainee);
        swapHeaderCta();
        api("/api/register", { method: "POST", body: payload }).then(function (r) {
          setBusy(btn, false);
          if (r.status === 400 && r.data.error === "price_not_determined") {
            showLeadPanel(form, { name: name, phone: phone, email: email, programSlug: pm.slug, programName: prog ? prog.name : pm.slug });
            return;
          }
          if (r.status !== 201) { formError(form, errText(r)); return; }
          var d = r.data;
          // Free program: the registration alone creates no enrolment —
          // the free path of POST /api/pay/create does (order + active
          // enrolment, no Fawaterk call). Call it so the trainee sees the
          // program in the dashboard immediately.
          var afterFree = Promise.resolve();
          if (d.status === "free") {
            afterFree = api("/api/pay/create", {
              method: "POST",
              body: { programSlug: pm.slug, mode: pm.mode, plan: "install", name: name, phone: phone, email: email, traineeId: acc.trainee ? acc.trainee.id : undefined },
            }).then(function () { /* registration is saved either way */ });
          }
          afterFree.then(function () { showRegSuccess(d, prog, pm, name, marketer); });
        });
      });
    });
  }

  /* ---------------- checkout.html ---------------- */
  function readCart() {
    try { var c = JSON.parse(localStorage.getItem("masar_cart_v1") || "[]"); return Array.isArray(c) ? c : []; } catch (e) { return []; }
  }
  function resolveMode(data, slug, price) {
    var prog = programBySlug(data, slug);
    if (!prog || !prog.modes) return "live";
    if (prog.modes.live && prog.modes.live.priceSar === price) return "live";
    if (prog.modes.self && prog.modes.self.priceSar === price) return "self";
    return "live";
  }

  function initCheckout() {
    var form = $("#coForm");
    if (!form) return;
    bindLeadForm();
    var q = new URLSearchParams(location.search);
    var status = q.get("status");
    var orderId = q.get("orderId");
    // Return from the (mock) payment gateway: the webhook already decided
    // the outcome; show it and keep the form hidden (shop.js already did).
    if (status === "success" || status === "fail") {
      var done = $("#coDone"), msg = $("#coMsg"), head = done ? done.querySelector("b") : null;
      if (done && msg) {
        if (head) head.textContent = status === "success" ? "تم تأكيد الدفع" : "لم يكتمل الدفع";
        msg.textContent = status === "success"
          ? "أكّدت بوابة الدفع العملية عبر الـ webhook، وطابق المبلغ المعتمد في النظام تمامًا." + (orderId ? " رقم الطلب: " + orderId + "." : "") + " يمكنك متابعة تسجيلك ومدفوعاتك من لوحة المتدرب."
          : "لم يكتمل الدفع أو أُلغي. لم يُحصّل أي مبلغ، ويمكنك إعادة المحاولة من صفحة الأسعار." + (orderId ? " رقم الطلب: " + orderId + "." : "");
        done.classList.add("show");
      }
      var back = $("#coBackToDash");
      if (back && status === "success") back.hidden = false;
      return;
    }
    // Keep the summary method row honest: hosted Fawaterk checkout.
    setText("coMethod", "فواتيرك — صفحة دفع آمنة");
    // Hosted checkout only: no card data is ever entered on this site.
    // The checkout page carries no card fields and no payment-method
    // picker at all — Fawaterk's hosted page takes the payment — so
    // there is nothing here to hide or disable.
    // shop.v16.js (shared, not this flow's file) also writes the submit
    // button + step 2 text from the plan; syncCheckoutLabels re-asserts
    // the real hosted-checkout labels after shop.js runs, and again
    // whenever the plan changes (shop's own change listener runs first —
    // it was registered earlier — so ours wins). shop.v16.js no longer
    // writes demo wording (retired in WS2); this stays as defence in depth.
    syncCheckoutLabels();
    $all('input[name="plan"]', form).forEach(function (r) {
      r.addEventListener("change", syncCheckoutLabels);
    });
  }

  function syncCheckoutLabels() {
    var form = $("#coForm");
    if (!form) return;
    var btn = form.querySelector('button[type="submit"]');
    var plan = "install";
    var checked = form.querySelector('input[name="plan"]:checked');
    if (checked) plan = checked.value;
    var cart = readCart();
    var freeOnly = cart.length > 0 && cart.every(function (x) { return x.free === true && x.price === 0; });
    if (btn && !btn.disabled) {
      if (freeOnly) btn.textContent = "سجّل مجانًا";
      else if (plan === "full") btn.textContent = "ادفع كامل المبلغ الآن عبر فواتيرك";
      else btn.textContent = "ادفع 20% الآن عبر فواتيرك";
    }
    var st2d = $("#st2Desc");
    if (st2d) {
      if (freeOnly) st2d.textContent = "تسجيل مجاني — بلا دفع.";
      else if (plan === "full") st2d.textContent = "دفع كامل لتثبيت المقعد.";
      else st2d.textContent = "20% لتثبيت المقعد عبر فواتيرك.";
    }
  }

  function handleCheckoutSubmit(e, form) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var btn = form.querySelector('button[type="submit"]');
    var cart = readCart();
    if (!cart.length) { formError(form, "سلتك فارغة — اختر برنامجًا بسعر مؤكد من صفحة الأسعار أو المتجر ثم أعد المحاولة."); return; }
    var plan = "install";
    var planChecked = form.querySelector('input[name="plan"]:checked');
    if (planChecked) plan = planChecked.value;
    var q = new URLSearchParams(location.search);
    var marketer = (q.get("m") || "").trim();
    var trainee = cachedTrainee();

    setBusy(btn, true, "جارٍ إنشاء طلب الدفع…");
    getPrograms().then(function (data) {
      var items = cart.map(function (it) {
        return { id: it.id, name: it.name, price: it.price, free: it.free === true && it.price === 0, mode: resolveMode(data, it.id, it.price) };
      });
      // One Worker order per cart item (the Worker API is per-program).
      var chain = Promise.resolve([]);
      items.forEach(function (it) {
        chain = chain.then(function (results) {
          var body = {
            programSlug: it.id, mode: it.mode, plan: plan,
            name: val("coName"), phone: val("coPhone"), email: val("coMail"),
          };
          if (marketer) body.marketerId = marketer;
          if (trainee) body.traineeId = trainee.id;
          return api("/api/pay/create", { method: "POST", body: body }).then(function (r) {
            results.push({ item: it, res: r });
            return results;
          });
        });
      });
      return chain.then(function (results) {
        setBusy(btn, false);
        var blocked = results.filter(function (x) { return x.res.status === 400 && x.res.data.error === "price_not_determined"; });
        if (blocked.length) {
          var b = blocked[0];
          formError(form, "«" + (b.item.name || b.item.id) + "»: " + ERR_AR.price_not_determined + " يمكنك ترك بياناتك ليُعلمك الفريق عند تحديد السعر.");
          showLeadPanel(form, { name: val("coName"), phone: val("coPhone"), email: val("coMail"), programSlug: b.item.id, programName: b.item.name });
          return;
        }
        var failed = results.filter(function (x) { return !x.res.ok; });
        if (failed.length) { formError(form, errText(failed[0].res)); return; }
        var paid = results.filter(function (x) { return x.res.data.paymentUrl; });
        var free = results.filter(function (x) { return x.res.data.status === "free"; });
        try { localStorage.removeItem("masar_cart_v1"); if (window.masarBadge) window.masarBadge(); } catch (err) { /* ignore */ }
        var done = $("#coDone"), msg = $("#coMsg"), head = done ? done.querySelector("b") : null;
        form.hidden = true;
        form.style.setProperty("display", "none", "important");
        if (done) done.classList.add("show");
        if (!paid.length) {
          // Free-only checkout: no Fawaterk call was made at all.
          if (head) head.textContent = "تم إنشاء تسجيلك المجاني";
          if (msg) msg.textContent = free.map(function (x) { return "«" + (x.item.name || x.item.id) + "» — مجانًا، رقم التسجيل: " + (x.res.data.reference || "—"); }).join(" ") + " يمكنك متابعته من لوحة المتدرب.";
          var back = $("#coBackToDash"); if (back) back.hidden = false;
          window.scrollTo({ top: 0, behavior: "smooth" });
          return;
        }
        if (paid.length === 1) {
          var p = paid[0];
          if (head) head.textContent = "جارٍ تحويلك إلى بوابة الدفع الآمنة";
          if (msg) msg.textContent = "أنشأ النظام طلبك (رقم الطلب: " + (p.res.data.orderId || "—") + "، المطلوب الآن: " + fmt(p.res.data.amountSar) + "). ستُدخل بيانات الدفع في صفحة فواتيرك الآمنة — لا تُدخل أي بيانات بطاقة هنا.";
          var url = p.res.data.paymentUrl;
          // Local mock only: point the mock checkout back at this page.
          if (url.indexOf("/mock-checkout/") !== -1) {
            url += (url.indexOf("?") === -1 ? "?" : "&") + "return=" + encodeURIComponent(location.origin + "/checkout.html");
          }
          var link = $("#coPayLink");
          if (link) { link.href = url; link.hidden = false; }
          window.scrollTo({ top: 0, behavior: "smooth" });
          setTimeout(function () { location.href = url; }, 1200);
          return;
        }
        // Multiple paid items: one hosted checkout per order — list them.
        if (head) head.textContent = "تم إنشاء " + paid.length + " طلبات دفع";
        if (msg) {
          msg.innerHTML = "لكل برنامج صفحة دفع مستقلة في فواتيرك. أكملها واحدًا تلو الآخر:<br>" + paid.map(function (x) {
            var u = x.res.data.paymentUrl;
            if (u.indexOf("/mock-checkout/") !== -1) u += (u.indexOf("?") === -1 ? "?" : "&") + "return=" + encodeURIComponent(location.origin + "/checkout.html");
            return "«" + esc(x.item.name || x.item.id) + "» — " + fmt(x.res.data.amountSar) + ' — <a href="' + esc(u) + '">ادفع الآن</a>';
          }).join("<br>");
        }
        var back2 = $("#coBackToDash"); if (back2) back2.hidden = false;
        window.scrollTo({ top: 0, behavior: "smooth" });
      });
    });
  }

  /* ---------------- pricing.html ----------------
     #payForm is a price calculator, not a payment: the real payment needs
     an account (password), which this form does not collect. On submit,
     forward to register.html with the program/mode and the entered
     name/phone/email pre-filled (single-use sessionStorage). TBD programs
     forward the same way — register.html shows the lead panel for them.
     site.js still owns the calculator (totals, ?p=, plan labels); this
     only corrects the submit button labels it writes and intercepts the
     submit. site.js's DOMContentLoaded handler runs first (registered
     earlier), so corrections here win; plan/select changes re-apply them,
     and window load covers the late programs.json re-apply. */
  function syncPricingLabels() {
    var form = $("#payForm");
    if (!form) return;
    var btn = form.querySelector('button[type="submit"]');
    if (!btn || btn.disabled) return; // TBD: site.js disables + labels it honestly.
    var want = null;
    var total = document.getElementById("sumTotal");
    if (total && total.textContent.trim() === "مجانًا") want = "سجّل مجانًا";
    else {
      var plan = "install";
      var checked = form.querySelector('input[name="plan"]:checked');
      if (checked) plan = checked.value;
      want = plan === "full" ? "ادفع كامل المبلغ الآن عبر فواتيرك" : "ادفع 20% الآن عبر فواتيرك";
    }
    // Assign only on change: a MutationObserver below re-runs this
    // whenever site.js rewrites the label, and an unconditional assign
    // would re-trigger the observer forever.
    if (btn.textContent !== want) btn.textContent = want;
  }

  function initPricing() {
    var form = $("#payForm");
    if (!form) return;
    syncPricingLabels();
    $all('input[name="plan"]', form).forEach(function (r) {
      r.addEventListener("change", syncPricingLabels);
    });
    var sel = document.getElementById("prog");
    if (sel) sel.addEventListener("change", syncPricingLabels);
    window.addEventListener("load", syncPricingLabels);
    // site.js re-applies its labels when programs.json loads (async,
    // after DOMContentLoaded) and on plan/select changes; watch the
    // button and re-assert the real labels whenever it is rewritten.
    var btn = form.querySelector('button[type="submit"]');
    if (btn && window.MutationObserver) {
      new MutationObserver(function () { syncPricingLabels(); })
        .observe(btn, { childList: true, characterData: true, subtree: true });
    }
  }

  function handlePayFormSubmit(e, form) {
    e.preventDefault();
    e.stopImmediatePropagation();
    var sel = document.getElementById("prog");
    var v = sel ? sel.value : "mba";
    var q = "p=" + (v === "pmp-live" ? "pmp" : v === "pmp-self" ? "pmp&mode=self" : encodeURIComponent(v));
    try {
      sessionStorage.setItem("masar_prefill", JSON.stringify({
        name: val("fullName"), phone: val("phone"), email: val("email"),
      }));
    } catch (err) { /* prefill is a convenience; the redirect still works */ }
    location.href = "register.html?" + q;
  }

  /* ---------------- login.html ---------------- */
  function safeNext() {
    var q = new URLSearchParams(location.search);
    var next = (q.get("next") || "").trim();
    if (next && !/^[a-z0-9_-]+\.html(\?[^]*)?$/i.test(next)) return "dashboard.html";
    return next || "dashboard.html";
  }

  function initLogin() {
    var form = $("#portalLoginForm");
    if (!form) return;
    if (token()) {
      me().then(function (r) {
        if (r.ok) location.replace(safeNext());
        else clearSession();
      });
    }
  }

  function handleLoginSubmit(e, form) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "جارٍ تسجيل الدخول…");
    login(val("loginEmail"), val("loginPass")).then(function (r) {
      setBusy(btn, false);
      if (!r.ok || !r.data.token) { formError(form, errText(r)); return; }
      setToken(r.data.token, r.data.trainee);
      swapHeaderCta();
      location.replace(safeNext());
    });
  }

  /* ---------------- forgot-password.html ----------------
     Two states on one page: no ?token -> request a reset link by email
     (POST /api/auth/forgot, always a generic answer); with ?token (the
     link Resend emails) -> choose a new password (POST /api/auth/reset).
     The token is captured in memory and stripped from the URL so it does
     not linger in history or screenshots. */
  var resetToken = null;
  function initForgot() {
    var forgot = $("#forgotForm"), reset = $("#resetForm");
    if (!forgot || !reset) return;
    var t = (new URLSearchParams(location.search).get("token") || "").trim();
    if (t) {
      resetToken = t;
      try { history.replaceState(null, "", location.pathname); } catch (e) { /* token still works from memory */ }
      forgot.hidden = true;
      reset.hidden = false;
      var h = $("#forgotHeading");
      if (h) h.textContent = "اختر كلمة مرور جديدة";
    }
  }

  function handleForgotSubmit(e, form) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var email = val("forgotEmail").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { formError(form, "اكتب بريدًا إلكترونيًا صحيحًا."); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "جارٍ الإرسال…");
    api("/api/auth/forgot", { method: "POST", auth: false, body: { email: email } }).then(function (r) {
      setBusy(btn, false);
      if (!r.ok) { formError(form, errText(r)); return; }
      formSuccess(form, "إن كان هذا البريد مسجلًا لدينا، فسيصلك رابط لاختيار كلمة مرور جديدة. تحقّق من بريدك ومن مجلد الرسائل غير المرغوبة.");
    });
  }

  function handleResetSubmit(e, form) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var pw = val("resetPass"), pw2 = val("resetPass2");
    if (pw.length < 8 || pw.length > 128) { formError(form, "كلمة المرور يجب أن تكون بين 8 و128 حرفًا."); return; }
    if (pw !== pw2) { formError(form, "كلمتا المرور غير متطابقتين — أعد كتابتهما."); return; }
    if (!resetToken) { formError(form, ERR_AR.invalid_token); return; }
    var btn = form.querySelector('button[type="submit"]');
    setBusy(btn, true, "جارٍ الحفظ…");
    api("/api/auth/reset", { method: "POST", auth: false, body: { token: resetToken, newPassword: pw } }).then(function (r) {
      setBusy(btn, false);
      if (!r.ok) { formError(form, errText(r)); return; }
      resetToken = null;
      clearSession(); // reset revoked every session server-side
      formSuccess(form, "تم حفظ كلمة المرور الجديدة. جارٍ تحويلك إلى تسجيل الدخول…");
      setTimeout(function () { location.replace("login.html"); }, 1400);
    });
  }

  /* ---------------- dashboard.html / profile.html ---------------- */
  function requireAuth(next) {
    if (!token()) { location.replace("login.html?next=" + encodeURIComponent(next)); return false; }
    return true;
  }

  function renderDashboard(d) {
    var t = d.trainee || {};
    setText("dashName", "أهلًا، " + (t.name || "متدرب"));
    setText("dashEmail", t.email || "");
    var regs = d.registrations || [], orders = d.orders || [], enrs = d.enrolments || [];
    setText("statRegs", String(regs.length));
    setText("statEnrs", String(enrs.filter(function (x) { return x.status === "active"; }).length));
    setText("statPaid", String(orders.filter(function (x) { return x.status === "paid"; }).length));
    var totalPaid = orders.filter(function (x) { return x.status === "paid"; }).reduce(function (s, x) { return s + (x.amount_sar || 0); }, 0);
    setText("statTotalPaid", fmt(totalPaid));
    getPrograms().then(function (data) {
      function pname(slug) { var p = programBySlug(data, slug); return p ? p.name : slug; }
      /* Phase 1 markup: each list container is a .paysum whose rows are
         <div><span>label</span><b>value</b></div>; empty states are a
         <p class="tiny">. No extra CSS classes are used. */
      function row(l, v) { return '<div><span>' + l + "</span><b>" + v + "</b></div>"; }
      function empty(t) { return '<p class="tiny">' + t + "</p>"; }
      var enrBox = $("#enrolmentsList");
      if (enrBox) {
        enrBox.innerHTML = enrs.length ? enrs.map(function (en) {
          return row(esc(pname(en.program_slug)) + " — " + modeLabel(en.mode), (en.status === "active" ? "نشط" : esc(en.status)) + " · " + (en.source === "free" ? "مجاني" : "مدفوع"));
        }).join("") : empty("لا توجد تسجيلات نشطة بعد — سجّل في برنامج وستظهر تسجيلاتك هنا.");
      }
      var payBox = $("#paymentsList");
      if (payBox) {
        payBox.innerHTML = orders.length ? orders.map(function (o) {
          return row(esc(pname(o.program_slug)) + " — " + modeLabel(o.mode) + " · " + planLabel(o.plan), fmt(o.amount_sar) + " · " + orderStatusLabel(o.status));
        }).join("") : empty("لا توجد مدفوعات بعد.");
      }
      var instBox = $("#instalmentsList");
      if (instBox) {
        var rows = regs.filter(function (r) { return r.plan === "install" && r.amount_sar > 0; }).map(function (r) {
          var ord = null;
          orders.forEach(function (o) { if (o.registration_id === r.id) ord = o; });
          var now = ord ? ord.amount_sar : Math.round(r.amount_sar * 0.2);
          var later = r.amount_sar - now;
          var paidNow = ord && ord.status === "paid";
          return row(esc(pname(r.program_slug)) + " — الدفعة الأولى 20%", fmt(now) + " · " + (paidNow ? "مدفوعة" : "بانتظار الدفع"))
            + row(esc(pname(r.program_slug)) + " — الدفعة المتبقية 80%", fmt(later) + " · قبل الجلسة الأولى (تُدفع يدويًا عبر رابط — لا تُخصم تلقائيًا)");
        });
        instBox.innerHTML = rows.length ? rows.join("") : empty("لا توجد أقساط — الأقساط تظهر هنا للبرامج المسجلة بخطة التقسيط.");
      }
      var invBox = $("#invoicesList");
      if (invBox) {
        invBox.innerHTML = orders.length ? orders.map(function (o) {
          return row("طلب " + esc(String(o.id).slice(0, 8)) + " — " + esc(pname(o.program_slug)), fmt(o.amount_sar) + " · " + orderStatusLabel(o.status));
        }).join("") : empty("لا توجد فواتير بعد.");
      }
      var regBox = $("#registrationsList");
      if (regBox) {
        regBox.innerHTML = regs.length ? regs.map(function (r) {
          return row(esc(pname(r.program_slug)) + " — " + modeLabel(r.mode), esc(r.reference || "") + " · " + (r.status === "free" ? "مجاني" : r.status === "pending" ? "بانتظار الدفع" : esc(r.status)));
        }).join("") : empty("لا توجد تسجيلات بعد.");
      }
    });
  }

  function initDashboard() {
    if (!$("#dashRoot")) return;
    if (!requireAuth("dashboard.html")) return;
    api("/api/me/dashboard", { method: "GET" }).then(function (r) {
      if (!r.ok) { clearSession(); location.replace("login.html?next=dashboard.html"); return; }
      renderDashboard(r.data);
    });
  }

  function initProfile() {
    if (!$("#profileRoot")) return;
    if (!requireAuth("profile.html")) return;
    api("/api/auth/me", { method: "GET" }).then(function (r) {
      if (!r.ok) { clearSession(); location.replace("login.html?next=profile.html"); return; }
      var t = r.data.trainee || {};
      setText("profileNameView", t.name || "—");
      setText("profileEmailView", t.email || "—");
      setText("profilePhoneView", t.phone || "—");
      var n = $("#profileName"); if (n) n.value = t.name || "";
      var em = $("#profileEmail"); if (em) em.value = t.email || "";
      var ph = $("#profilePhone"); if (ph) ph.value = t.phone || "";
    });
    api("/api/me/registrations", { method: "GET" }).then(function (r) {
      if (r.ok) setText("profileRegsView", String((r.data.registrations || []).length) + " برامج");
    });
  }

  function handleProfileSubmit(e, form) {
    // Real save: POST /api/me/profile (name + phone; email is the login
    // identity and is read-only here). Success updates the view from the
    // server response — never from the typed values alone.
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var btn = form.querySelector('button[type="submit"]');
    var body = { name: val("profileName") };
    var phone = val("profilePhone");
    if (phone) body.phone = phone;
    setBusy(btn, true, "جارٍ الحفظ…");
    api("/api/me/profile", { method: "POST", body: body }).then(function (r) {
      setBusy(btn, false);
      if (r.ok && r.data.trainee) {
        var t = r.data.trainee;
        setText("profileNameView", t.name || "—");
        setText("profilePhoneView", t.phone || "—");
        var note = $("#profileSaved");
        if (note) {
          note.hidden = false;
          var badge = note.querySelector(".testbadge"); if (badge) badge.textContent = "تم الحفظ";
          var h = note.querySelector("h3"); if (h) h.textContent = "تم حفظ تعديلاتك";
          var p = note.querySelector("p");
          if (p) p.textContent = "بياناتك المحدّثة محفوظة في حسابك الآن: الاسم والجوال كما يظهران أعلاه.";
          note.scrollIntoView({ behavior: "smooth", block: "center" });
        }
      } else if (r.status === 401) {
        clearSession();
        location.replace("login.html?next=profile.html");
      } else {
        formError(form, errText(r));
      }
    });
  }

  /* ---------------- header auth state + logout ---------------- */
  function swapHeaderCta() {
    var cta = document.querySelector(".hd .cta");
    if (cta) { cta.textContent = "لوحة المتدرب"; cta.href = "dashboard.html"; }
  }
  function initHeaderAuth() {
    var t = token();
    if (!t) return;
    me().then(function (r) {
      if (!r.ok) { clearSession(); return; }
      swapHeaderCta();
    });
  }
  document.addEventListener("click", function (e) {
    var el = e.target.closest("[data-logout]");
    if (!el) return;
    e.preventDefault();
    clearSession();
    location.replace("login.html");
  });

  /* Contact / corporate inquiry capture (POST /api/lead with source).
     contact.html (#contactForm) + for-companies.html (#corpForm): real
     capture into the leads table (source=contact|corporate) instead of
     the old data-demo simulation. Priced programs are accepted here —
     this is an inquiry with a required message, not a TBD
     price-notification lead. Success shows the server reference; the
     form locks so the same inquiry is not sent twice. */
  function handleInquirySubmit(e, form, source) {
    e.preventDefault();
    e.stopImmediatePropagation();
    clearFormError(form);
    var btn = form.querySelector('button[type="submit"]');
    var body;
    if (source === "corporate") {
      var notes = "المؤسسة: " + val("corpOrg") + " | عدد المتدربين: " + val("corpCount") +
        " | المجال: " + val("corpField") + " | الرسالة: " + val("corpMessage");
      body = { source: source, name: val("corpName"), phone: val("corpPhone"), email: val("corpEmail"), notes: notes.slice(0, 1000) };
    } else {
      body = { source: source, name: val("contactName"), phone: val("contactPhone"), email: val("contactEmail"), notes: val("contactMessage") };
      var slug = val("contactProgram");
      // "other" is not a catalog slug (the Worker 404s unknown slugs):
      // record it in the message instead of sending it as programSlug.
      if (slug && slug !== "other") body.programSlug = slug;
      else if (slug === "other") body.notes = ("البرنامج: أخرى | " + body.notes).slice(0, 1000);
    }
    setBusy(btn, true, "جارٍ الإرسال…");
    api("/api/lead", { method: "POST", auth: false, body: body }).then(function (r) {
      setBusy(btn, false);
      if (r.status === 201) {
        var ok = form.querySelector(".ok");
        if (ok) {
          ok.innerHTML = "تم استلام رسالتك وحفظها في النظام برقم مرجعي <b dir=\"ltr\">" + esc(r.data.reference || "—") +
            "</b>. سيتواصل معك فريق مسار قريبًا. للرد السريع: <a href=\"mailto:support@masar-academy.org\">support@masar-academy.org</a>" +
            " أو <a href=\"tel:+966577480348\" dir=\"ltr\">+966 57 748 0348</a>.";
          ok.classList.add("show");
          ok.scrollIntoView({ behavior: "smooth", block: "center" });
        }
        form.querySelectorAll("input,textarea,select,button").forEach(function (el) { el.disabled = true; });
      } else {
        formError(form, errText(r) + " — أو راسلنا مباشرة على support@masar-academy.org.");
      }
    });
  }

  /* ---------------- capture-phase form interception ----------------
     Registered at script execution (defer, after forms.js): forms.js
     validation runs first; only valid submits reach this handler, and
     stopImmediatePropagation() keeps the old simulation handlers out. */
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (!f || f.tagName !== "FORM") return;
    if (f.id === "regForm") handleRegisterSubmit(e, f);
    else if (f.id === "coForm") handleCheckoutSubmit(e, f);
    else if (f.id === "payForm") handlePayFormSubmit(e, f);
    else if (f.id === "portalLoginForm") handleLoginSubmit(e, f);
    else if (f.id === "forgotForm") handleForgotSubmit(e, f);
    else if (f.id === "resetForm") handleResetSubmit(e, f);
    else if (f.id === "profileForm") handleProfileSubmit(e, f);
    else if (f.id === "contactForm") handleInquirySubmit(e, f, "contact");
    else if (f.id === "corpForm") handleInquirySubmit(e, f, "corporate");
  }, true);

  document.addEventListener("DOMContentLoaded", function () {
    initRegister();
    initCheckout();
    initPricing();
    initLogin();
    initForgot();
    initDashboard();
    initProfile();
    initHeaderAuth();
  });

  /* Public surface for debugging / the journey tests. */
  window.MasarApi = {
    base: API_BASE, api: api, getPrograms: getPrograms, token: token,
    setToken: setToken, clearSession: clearSession, seedCart: seedCart,
  };
})();
