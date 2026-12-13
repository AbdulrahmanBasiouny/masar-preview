// local-harness.mjs — LOCAL-DEV ONLY harness that runs the real Worker
// (worker/src/index.js) over HTTP with the test MockD1 and mock Fawaterk,
// so the static preview pages (127.0.0.1:8901) can call the real Worker
// endpoints from a browser. NOT a deployment: no Cloudflare account, no
// live credentials, no network calls to Fawaterk. Start it with:
//   node worker/local-harness.mjs [port]
// Default: http://127.0.0.1:8787
//
// Environment (dev-only placeholder secrets — clearly labelled, never real
// credentials, never committed as production values):
//   SESSION_SECRET = "local-dev-only-secret"
//   FAWATERK_WEBHOOK_SECRET = "local-dev-webhook-secret"
//   ADMIN_SECRET = "local-dev-only-admin-secret" (for /api/admin/*)
//   FAWATERK_MOCK = "1" (fake payment URL, no network)
//   FAWATERK_BASE_URL = this harness origin (so the mock payment URL
//     points back here, to the harness-only mock checkout page below).
//
// Harness-only routes (NOT part of the Worker — they live only in this
// file, so worker/src stays deployable unchanged):
//   GET  /                        status page (dev aid)
//   GET  /mock-checkout/:inv     mock Fawaterk hosted-checkout page
//   POST /mock-checkout/:inv/pay  simulate a successful payment: computes
//        the REAL Fawaterk webhook HMAC and POSTs a signed paid webhook
//        to the Worker's /api/pay/webhook, then redirects to the preview
//        checkout page (?status=success). This is the local stand-in for
//        the customer paying on Fawaterk's hosted page.
//   POST /mock-checkout/:inv/fail simulate a failed payment the same way.
//   POST /mock-checkout/:inv/pay-no-webhook  simulate a LOST webhook:
//        seed the mock Fawaterk state as "paid" WITHOUT posting any
//        webhook, so POST /api/admin/reconcile can then recover the order
//        from the query path (the lost-webhook scenario).
// CORS: the harness adds Access-Control-Allow-Origin: * to /api/*
// responses (local dev only) because the preview pages are served from
// 127.0.0.1:8901. The deployed Worker does NOT set CORS headers —
// production activation must decide the CORS policy + deployment origin.

import http from "node:http";
import worker from "./src/index.js";
import { MockD1 } from "./test/mock-d1.js";
import { buildInvoiceHashKey } from "./src/fawaterk.js";

const PORT = Number(process.argv[2] || process.env.PORT || 8787);
const HOST = "127.0.0.1";
const ORIGIN = `http://${HOST}:${PORT}`;

export function makeEnv() {
  return {
    DB: new MockD1(),
    SESSION_SECRET: "local-dev-only-secret",
    ADMIN_SECRET: "local-dev-only-admin-secret",
    FAWATERK_BASE_URL: ORIGIN,
    FAWATERK_MOCK: "1",
    FAWATERK_CLIENT_ID: "local-dev-only",
    FAWATERK_CLIENT_SECRET: "local-dev-only",
    FAWATERK_WEBHOOK_SECRET: "local-dev-webhook-secret",
    // Mock Fawaterk state for the reconcile path: invoiceId -> record.
    // Seeded ONLY by the harness-only /pay-no-webhook route below (and
    // by tests). The mock query NEVER invents a paid status for an
    // unseeded invoice.
    __fawaterkMockState: new Map(),
    // CRM forward (dev only): set CRM_IMPORT_URL + CRM_SHARED_SECRET in
    // the harness process env to exercise the outbox against a local
    // standalone CRM. Unset = inert 'not-connected', exactly like prod
    // before owner configuration. Never put a real secret here.
    ...(process.env.CRM_IMPORT_URL ? { CRM_IMPORT_URL: process.env.CRM_IMPORT_URL } : {}),
    ...(process.env.CRM_SHARED_SECRET ? { CRM_SHARED_SECRET: process.env.CRM_SHARED_SECRET } : {}),
  };
}

const env = makeEnv();

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, authorization",
  };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(payload);
}

function sendHtml(res, status, html) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}

function esc(s) {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function findOrderByInvoice(invoiceId) {
  return env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind(invoiceId).first();
}

/** POST a signed paid/failed webhook to the real Worker, exactly as
 *  Fawaterk would (HMAC over the documented canonical string). */
async function postMockWebhook(order, status) {
  const payload = {
    InvoiceId: order.fawaterk_invoice_id,
    InvoiceKey: order.fawaterk_invoice_key,
    PaymentMethod: "card",
    TransactionId: `MOCK-TX-${order.fawaterk_invoice_id}`,
    TransactionKey: order.fawaterk_invoice_key,
    status,
    amount: order.amount_sar,
    eventId: `mock-evt-${order.fawaterk_invoice_id}-${Date.now()}`,
  };
  payload.hashKey = await buildInvoiceHashKey(
    { invoiceId: payload.InvoiceId, invoiceKey: payload.InvoiceKey, paymentMethod: "card" },
    env.FAWATERK_WEBHOOK_SECRET,
  );
  const req = new Request(`${ORIGIN}/api/pay/webhook`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  return worker.fetch(req, env, {});
}

function mockCheckoutPage(order, returnUrl) {
  const paid = order.status === "paid";
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>بوابة دفع تجريبية محلية | مسار</title>
<style>body{font-family:system-ui,sans-serif;background:#00172f;color:#f8f9fb;margin:0;padding:40px 20px}
.card{max-width:520px;margin:0 auto;background:#fff;color:#071a2d;border-radius:16px;padding:32px}
h1{font-size:24px;margin:0 0 8px}.muted{color:#465463}.row{display:flex;justify-content:space-between;padding:12px 0;border-bottom:1px solid #e3e4e8}
b.big{font-size:28px}button{display:block;width:100%;margin-top:14px;min-height:48px;border:0;border-radius:11px;font:600 16px system-ui;cursor:pointer}
.pay{background:#25d98c;color:#00172f}.fail{background:#f8f8fa;color:#071a2d;border:1px solid #e3e4e8}
.note{margin-top:16px;font-size:14px;color:#465463}</style></head><body>
<div class="card">
<h1>بوابة دفع تجريبية — محلية فقط</h1>
<p class="muted">هذه صفحة محاكاة محلية من مخدّم التطوير، وليست صفحة فواتيرك الحقيقية. لا يُخصم أي مبلغ حقيقي.</p>
<div class="row"><span>رقم الفاتورة</span><b dir="ltr">${esc(order.fawaterk_invoice_id)}</b></div>
<div class="row"><span>البرنامج</span><b>${esc(order.program_slug)} — ${order.mode === "self" ? "مسجّل" : "مباشر"}</b></div>
<div class="row"><span>المبلغ المستحق الآن</span><b class="big">${esc(order.amount_sar)} ر.س</b></div>
<div class="row"><span>حالة الطلب</span><b>${paid ? "مدفوع" : esc(order.status)}</b></div>
${paid ? "<p>هذا الطلب مدفوع بالفعل.</p>" : `
<form method="post" action="/mock-checkout/${esc(order.fawaterk_invoice_id)}/pay">
<input type="hidden" name="return" value="${esc(returnUrl)}">
<button class="pay" type="submit">إتمام الدفع (محاكاة نجاح)</button></form>
<form method="post" action="/mock-checkout/${esc(order.fawaterk_invoice_id)}/fail">
<input type="hidden" name="return" value="${esc(returnUrl)}">
<button class="fail" type="submit">محاكاة فشل الدفع</button></form>`}
<p class="note">عند الضغط على «إتمام الدفع» يرسل المخدّم المحلي webhook موقَّعًا (HMAC) إلى الخادم تمامًا كما تفعل فواتيرك، ثم يعيدك إلى صفحة إتمام التسجيل. تأكيد الدفع لا يأتي من المتصفح أبدًا — فقط من الـ webhook المُتحقَّق منه.</p>
<p class="note"><a href="${esc(returnUrl)}">العودة إلى صفحة إتمام التسجيل بدون دفع</a></p>
</div></body></html>`;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, ORIGIN);
    const rawBody = await readBody(req);

    // ---- CORS preflight (local dev only).
    if (req.method === "OPTIONS") {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }

    // ---- Harness status page (dev aid, not a Worker route).
    if (req.method === "GET" && url.pathname === "/") {
      return sendHtml(res, 200, `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Masar Worker — local harness</title></head><body style="font-family:system-ui;background:#00172f;color:#f8f9fb;padding:40px">
<h1>Masar Preview Worker — local harness</h1>
<p>Local-dev only. Mock D1 + mock Fawaterk. Nothing deployed, no live credentials.</p>
<ul><li>GET /api/health</li><li>POST /api/register · /api/lead</li>
<li>POST /api/auth/register · /api/auth/login · /api/auth/logout · /api/auth/change-password · GET /api/auth/me</li>
<li>GET /api/me/dashboard · /api/me/registrations · /api/me/orders · /api/me/enrolments</li>
<li>POST /api/pay/create · POST /api/pay/webhook</li>
<li>POST /api/admin/reconcile · POST /api/admin/refund · POST /api/admin/grant · POST /api/admin/revoke (Bearer local-dev-only-admin-secret)</li>
<li>POST /mock-checkout/:inv/pay-no-webhook (seed a lost-webhook payment for reconcile)</li></ul>
<p>Preview static server: http://127.0.0.1:8901/</p></body></html>`);
    }

    // ---- Harness-only mock checkout page + simulated payment buttons.
    const mockMatch = /^\/mock-checkout\/([^/]+)(?:\/(pay|fail|pay-no-webhook))?$/.exec(url.pathname);
    if (mockMatch) {
      const invoiceId = decodeURIComponent(mockMatch[1]);
      const action = mockMatch[2] || null;
      const order = await findOrderByInvoice(invoiceId);
      if (!order) return send(res, 404, { error: "order_not_found" });
      // Lost-webhook simulation: Fawaterk HAS the money, but no webhook
      // is ever posted. Only the mock query state is seeded; the order
      // stays pending until /api/admin/reconcile recovers it.
      if (req.method === "POST" && action === "pay-no-webhook") {
        env.__fawaterkMockState.set(invoiceId, {
          status: "paid",
          amount: order.amount_sar,
          transactionId: `MOCK-TX-${invoiceId}`,
          method: "card",
        });
        return send(res, 200, { seeded: true, invoiceId, status: "paid", note: "no webhook posted — reconcile to recover" });
      }
      const params = new URLSearchParams(rawBody.toString("utf8"));
      const fallbackReturn = `http://127.0.0.1:8901/checkout.html?status=success&orderId=${encodeURIComponent(order.id)}`;
      const returnUrl = params.get("return") || url.searchParams.get("return") || fallbackReturn;
      if (req.method === "GET" && !action) {
        return sendHtml(res, 200, mockCheckoutPage(order, returnUrl));
      }
      if (req.method === "POST" && (action === "pay" || action === "fail")) {
        const wh = await postMockWebhook(order, action === "pay" ? "paid" : "failed");
        const whBody = await wh.text();
        if (!wh.ok) {
          return sendHtml(res, 502, `<p>mock webhook rejected: ${wh.status} ${esc(whBody)}</p>`);
        }
        const dest = new URL(returnUrl);
        if (action === "fail") {
          dest.searchParams.set("status", "fail");
        } else {
          dest.searchParams.set("status", "success");
        }
        dest.searchParams.set("orderId", order.id);
        res.writeHead(302, { location: dest.toString() });
        res.end();
        return;
      }
      return send(res, 405, { error: "method_not_allowed" });
    }

    // ---- Everything under /api/* is the REAL Worker, untouched.
    if (url.pathname.startsWith("/api/")) {
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (Array.isArray(v)) v.forEach((x) => headers.append(k, x));
        else if (v !== undefined) headers.set(k, v);
      }
      const workerReq = new Request(url.toString(), {
        method: req.method,
        headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : rawBody,
      });
      const workerRes = await worker.fetch(workerReq, env, {});
      const outHeaders = { ...corsHeaders() };
      workerRes.headers.forEach((v, k) => { outHeaders[k] = v; });
      const buf = Buffer.from(await workerRes.arrayBuffer());
      res.writeHead(workerRes.status, outHeaders);
      res.end(buf);
      return;
    }

    return send(res, 404, { error: "not_found", detail: `unknown harness route: ${req.method} ${url.pathname}` });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: "internal_error", detail: String(e && e.message ? e.message : e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Masar Worker local harness on ${ORIGIN} (mock D1 + mock Fawaterk)`);
  console.log(`Preview static server: http://127.0.0.1:8901/`);
});
