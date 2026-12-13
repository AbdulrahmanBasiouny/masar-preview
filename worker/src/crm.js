// crm.js — CRM payload formatting + env-gated forward client.
// The CRM (Masar CRM & ERP) has NO public import API yet. forwardToCRM is
// INERT by default: without BOTH CRM_IMPORT_URL and CRM_SHARED_SECRET in
// env it returns { ok:false, reason:"not-connected" } and makes no network
// call. It is still NEVER called in the live path (register/pay prepare
// payloads only) — wiring it in needs the CRM-side import action, an
// outbox/retry decision, and owner approval. See CRM_INTEGRATION.md.
//
// Contract (Worker -> CRM):
//   POST {CRM_IMPORT_URL}            (https; http only for localhost dev)
//   Authorization: Bearer <CRM_SHARED_SECRET>   (env secret, never logged)
//   Idempotency-Key: reg:{reference} | pay:{orderId}:{paymentStatus}
//   Body: { type: "registration"|"payment", idempotencyKey, payload }
//   CRM must: verify the shared secret (timing-safe), validate program
//   slug + amount against ITS catalog (never trust payload amounts),
//   dedupe on idempotencyKey, default-deny entitlement until a verified
//   paid payment exists, answer 2xx JSON { ok:true, crmId?, duplicate? }.

export function formatRegistrationForCRM(registration) {
  return {
    name: registration.name,
    phone: registration.phone,
    email: registration.email,
    programSlug: registration.program_slug,
    mode: registration.mode,
    marketerId: registration.marketer_id || null,
    amountSar: registration.amount_sar,
    plan: registration.plan,
    status: registration.status,
    reference: registration.reference,
    source: "preview-worker",
    createdAt: registration.created_at,
  };
}

export function formatPaymentForCRM(order, payment) {
  return {
    orderId: order.id,
    paymentStatus: payment ? payment.status : order.status,
    fawaterkInvoiceId: order.fawaterk_invoice_id || null,
    method: payment ? payment.method : null,
    amountSar: order.amount_sar,
    programSlug: order.program_slug,
    mode: order.mode,
    plan: order.plan,
    source: "preview-worker",
    createdAt: order.created_at,
  };
}

export function crmIdempotencyKey(payload) {
  if (payload && typeof payload.reference === "string" && payload.reference) {
    return `reg:${payload.reference}`;
  }
  if (payload && typeof payload.orderId === "string" && payload.orderId) {
    return `pay:${payload.orderId}:${payload.paymentStatus || "unknown"}`;
  }
  return null;
}

/**
 * Forward one prepared payload to the CRM import endpoint. Inert
 * (not-connected, no network) until CRM_IMPORT_URL + CRM_SHARED_SECRET
 * are configured via env secrets. Never throws into registration/payment
 * flows; failures return a result object for retry bookkeeping.
 */
export async function forwardToCRM(payload, env = {}, fetchImpl) {
  const url = env.CRM_IMPORT_URL;
  const secret = env.CRM_SHARED_SECRET;
  if (!url || !secret) {
    return {
      ok: false,
      reason: "not-connected",
      detail: "CRM has no public API; the write needs a CRM action + owner approval (CRM_IMPORT_URL/CRM_SHARED_SECRET unset)",
    };
  }
  const idempotencyKey = crmIdempotencyKey(payload);
  if (!idempotencyKey) return { ok: false, reason: "invalid_payload" };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "invalid_config" };
  }
  const isLocalhost = ["127.0.0.1", "localhost"].includes(parsed.hostname);
  if (parsed.protocol !== "https:" && !(isLocalhost && parsed.protocol === "http:")) {
    return { ok: false, reason: "invalid_config" };
  }
  const type = idempotencyKey.startsWith("reg:") ? "registration" : "payment";
  const fetchFn = fetchImpl || env.__fetch || globalThis.fetch;
  try {
    const res = await fetchFn(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${secret}`,
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify({ type, idempotencyKey, payload }),
    });
    if (!res.ok) return { ok: false, reason: "crm_error", status: res.status };
    const data = await res.json().catch(() => ({}));
    return { ok: true, crmId: data.crmId ?? null, duplicate: Boolean(data.duplicate) };
  } catch {
    return { ok: false, reason: "network_error" };
  }
}
