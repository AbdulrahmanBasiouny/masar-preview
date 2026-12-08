// fawaterk.js — Fawaterk API v3 client + webhook HMAC verification.
// Credentials ONLY from env (FAWATERK_CLIENT_ID, FAWATERK_CLIENT_SECRET,
// FAWATERK_WEBHOOK_SECRET). Never in code, tests, or Git.
// Bases: staging https://staging.fawaterk.com, production https://app.fawaterk.com
// (FAWATERK_BASE_URL env var, default staging).
//
// ⚠️ STAGING VERIFICATION REQUIRED BEFORE LIVE USE:
// The exact v3 webhook canonical string and the exact timestamp field must
// be verified against Fawaterk's official webhook docs in staging. This
// file implements the documented scheme from the Phase 0 research:
//   hashKey = HMAC-SHA256("InvoiceId={id}&InvoiceKey={key}&PaymentMethod={method}",
//                          Vendor Key as secret)
// and also accepts the v3 transactionHashKey form:
//   HMAC-SHA256("TransactionId={id}&TransactionKey={key}&PaymentMethod={method}")
// If Fawaterk's staging docs give a different canonical string, change
// buildInvoiceHashKey / buildTransactionHashKey — and only there.
//
// QUERY PATH (reconciliation): getInvoiceData() calls the endpoint from
// Fawaterk's OFFICIAL API reference ("Get Transaction Data"):
//   GET {base}/api/v2/getInvoiceData/{invoiceId}   (Bearer access token)
//   -> { status: "success", data: { invoice_id, invoice_key, paid: 0|1,
//        total, payment_method, paid_at, invoice_transactions: [...] } }
// That endpoint shape is documented, but it is NOT yet verified against a
// real staging account: no staging credentials exist in this workspace,
// and whether the v2 query reflects v3-created invoices (and the exact
// paid/status values it returns for them) must be confirmed in staging
// before reconcile is trusted for live orders. Until then the query path
// is proven ONLY against the mock client (FAWATERK_MOCK=1, see below).

import { hmacSha256Hex, splitName, timingSafeCompare } from "./util.js";

export const STAGING_BASE_URL = "https://staging.fawaterk.com";
export const PRODUCTION_BASE_URL = "https://app.fawaterk.com";

export function getBaseUrl(env) {
  return (env.FAWATERK_BASE_URL || STAGING_BASE_URL).replace(/\/$/, "");
}

export function buildInvoiceHashKey({ invoiceId, invoiceKey, paymentMethod }, secret) {
  const canonical = `InvoiceId=${invoiceId}&InvoiceKey=${invoiceKey}&PaymentMethod=${paymentMethod}`;
  return hmacSha256Hex(secret, canonical);
}

export function buildTransactionHashKey({ transactionId, transactionKey, paymentMethod }, secret) {
  const canonical = `TransactionId=${transactionId}&TransactionKey=${transactionKey}&PaymentMethod=${paymentMethod}`;
  return hmacSha256Hex(secret, canonical);
}

/**
 * Verify a webhook signature. `payload` is the parsed JSON body, `signature`
 * is the hashKey / transactionHashKey supplied by Fawaterk (from the payload
 * or a header — the caller extracts it). Returns true only on a timing-safe
 * match against one of the two documented canonical strings.
 */
export async function verifyWebhookSignature(payload, signature, secret) {
  if (!payload || typeof payload !== "object" || !signature || !secret) return false;
  const sig = String(signature).trim().toLowerCase();
  const paymentMethod = payload.PaymentMethod ?? payload.paymentMethod ?? payload.method ?? "";
  // Invoice form.
  const invoiceId = payload.InvoiceId ?? payload.invoiceId ?? payload.invoice_id;
  const invoiceKey = payload.InvoiceKey ?? payload.invoiceKey ?? payload.invoice_key;
  if (invoiceId !== undefined && invoiceKey !== undefined) {
    const expected = await buildInvoiceHashKey({ invoiceId, invoiceKey, paymentMethod }, secret);
    if (timingSafeCompare(sig, expected)) return true;
  }
  // v3 transaction form.
  const transactionId = payload.TransactionId ?? payload.transactionId ?? payload.transaction_id;
  const transactionKey = payload.TransactionKey ?? payload.transactionKey ?? payload.transaction_key ?? invoiceKey;
  if (transactionId !== undefined && transactionKey !== undefined) {
    const expected = await buildTransactionHashKey({ transactionId, transactionKey, paymentMethod }, secret);
    if (timingSafeCompare(sig, expected)) return true;
  }
  return false;
}

/**
 * Extract a webhook timestamp, if the payload/headers carry one.
 * Returns a Date (ms epoch) or null when no timestamp is present.
 * Field names are checked in order; the exact Fawaterk timestamp field
 * must be confirmed in staging (see header comment). A numeric value is
 * seconds when < 1e12, milliseconds otherwise; ISO strings are parsed.
 */
export function extractWebhookTimestamp(payload, headers) {
  const candidates = [];
  if (headers) {
    for (const name of ["x-fawaterk-timestamp", "x-timestamp", "x-webhook-timestamp"]) {
      const v = typeof headers.get === "function" ? headers.get(name) : headers[name];
      if (v) candidates.push(v);
    }
  }
  if (payload && typeof payload === "object") {
    for (const key of ["timestamp", "eventTimestamp", "created_at", "createdAt", "time", "eventTime"]) {
      if (payload[key] !== undefined && payload[key] !== null) candidates.push(payload[key]);
    }
  }
  for (const raw of candidates) {
    let ms = null;
    if (typeof raw === "number") ms = raw < 1e12 ? raw * 1000 : raw;
    else if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
      const n = Number(raw.trim());
      ms = n < 1e12 ? n * 1000 : n;
    } else if (typeof raw === "string") {
      const parsed = Date.parse(raw);
      if (!Number.isNaN(parsed)) ms = parsed;
    }
    if (ms !== null && Number.isFinite(ms)) return ms;
  }
  return null;
}

/** Freshness window for webhook timestamps: 5 minutes. */
export const WEBHOOK_MAX_AGE_MS = 5 * 60 * 1000;

export function isWebhookTimestampFresh(timestampMs, nowMs = Date.now()) {
  if (timestampMs === null || timestampMs === undefined) return true; // no timestamp carried: cannot check, do not reject
  return Math.abs(nowMs - timestampMs) <= WEBHOOK_MAX_AGE_MS;
}

export function createFawaterkClient(env, fetchImpl) {
  const fetchFn = fetchImpl || globalThis.fetch;
  const baseUrl = getBaseUrl(env);
  return {
    baseUrl,
    async getAccessToken() {
      const clientId = env.FAWATERK_CLIENT_ID;
      const clientSecret = env.FAWATERK_CLIENT_SECRET;
      if (!clientId || !clientSecret) {
        throw Object.assign(new Error("Fawaterk credentials are not configured"), { status: 500 });
      }
      const res = await fetchFn(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "client_credentials",
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
      });
      if (!res.ok) throw Object.assign(new Error(`Fawaterk token request failed: ${res.status}`), { status: 502 });
      const data = await res.json();
      const token = data.access_token || data.token;
      if (!token) throw Object.assign(new Error("Fawaterk token response had no access_token"), { status: 502 });
      return token;
    },

    /**
     * Create a hosted-checkout transaction (API v3). payment_method_id is
     * deliberately omitted so Fawaterk returns a hosted checkout URL.
     * Returns { invoiceId, invoiceKey, paymentUrl, raw }.
     */
    async createTransaction({ customer, cartItems, cartTotal, redirectionUrls, webhookUrl, payLoad }) {
      const token = await this.getAccessToken();
      const res = await fetchFn(`${baseUrl}/api/v3/createTransaction`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({
          customer,
          cartItems,
          cartTotal,
          currency: "SAR",
          frequency: "once",
          redirectionUrls,
          webhookUrl,
          payLoad,
        }),
      });
      if (!res.ok) throw Object.assign(new Error(`Fawaterk createTransaction failed: ${res.status}`), { status: 502 });
      const data = await res.json();
      const invoiceId = data.invoiceId ?? data.invoice_id ?? data.InvoiceId ?? data.id ?? null;
      const invoiceKey = data.invoiceKey ?? data.invoice_key ?? data.InvoiceKey ?? data.key ?? null;
      const paymentUrl = data.paymentUrl ?? data.payment_url ?? data.url ?? data.checkoutUrl ?? data.redirectUrl ?? null;
      if (!paymentUrl) throw Object.assign(new Error("Fawaterk response had no payment URL"), { status: 502 });
      return { invoiceId, invoiceKey, paymentUrl, raw: data };
    },

    /**
     * Query one invoice by id (reconciliation path for a lost webhook).
     * Official endpoint: GET {base}/api/v2/getInvoiceData/{invoiceId}.
     * Returns a NORMALISED result — never the raw Fawaterk shape:
     *   { found, paid, amount, transactionId, method, paidAt, raw }
     *   found=false when Fawaterk has no such invoice (404) or the
     *   response carries no data.
     * MOCK MODE (FAWATERK_MOCK=1): no network. Reads the injected mock
     * state env.__fawaterkMockState (a Map invoiceId -> { status, amount,
     * transactionId, method }) that tests / the local harness seed to
     * simulate "Fawaterk says paid, webhook never arrived". A mock query
     * NEVER invents a paid status: an unseeded invoice returns
     * { found:false, status:"unknown", source:"mock" } and reconcile
     * leaves the order untouched.
     */
    async getInvoiceData(invoiceId) {
      const mockMode = env.FAWATERK_MOCK === "1" || env.FAWATERK_MOCK === "true";
      if (mockMode) {
        const state = env.__fawaterkMockState;
        const record = state && typeof state.get === "function" ? state.get(String(invoiceId)) : undefined;
        if (!record) return { found: false, paid: false, amount: null, transactionId: null, method: null, paidAt: null, source: "mock", raw: null };
        return {
          found: true,
          paid: record.status === "paid",
          status: record.status,
          amount: record.amount ?? null,
          transactionId: record.transactionId ?? null,
          method: record.method ?? null,
          paidAt: record.paidAt ?? null,
          source: "mock",
          raw: record,
        };
      }
      const token = await this.getAccessToken();
      const res = await fetchFn(`${baseUrl}/api/v2/getInvoiceData/${encodeURIComponent(String(invoiceId))}`, {
        method: "GET",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      });
      if (res.status === 404) return { found: false, paid: false, amount: null, transactionId: null, method: null, paidAt: null, source: "fawaterk", raw: null };
      if (!res.ok) throw Object.assign(new Error(`Fawaterk getInvoiceData failed: ${res.status}`), { status: 502 });
      const data = await res.json();
      const d = data && data.data ? data.data : null;
      if (!d) return { found: false, paid: false, amount: null, transactionId: null, method: null, paidAt: null, source: "fawaterk", raw: data };
      const txs = Array.isArray(d.invoice_transactions) ? d.invoice_transactions : [];
      const txWithId = txs.find((t) => t && t.refrence_id && t.refrence_id !== "-") || null;
      const total = d.total === undefined || d.total === null ? null : Number(d.total);
      return {
        found: true,
        paid: d.paid === 1 || d.paid === true,
        status: d.paid === 1 || d.paid === true ? "paid" : "unpaid",
        amount: Number.isFinite(total) ? total : null,
        transactionId: txWithId ? String(txWithId.refrence_id) : null,
        method: d.payment_method ?? null,
        paidAt: d.paid_at ?? null,
        source: "fawaterk",
        raw: data,
      };
    },
  };
}

export { splitName };
