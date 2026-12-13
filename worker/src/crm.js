// crm.js — CRM payload formatting + env-gated forward client.
// forwardToCRM is INERT by default: without BOTH CRM_IMPORT_URL and
// CRM_SHARED_SECRET in env it returns { ok:false, reason:"not-connected" }
// and makes no network call. Since 2026-12-13 it IS called in the live
// path, but only through the durable outbox (crm-outbox.js, migration
// 0006): lead/registration/payment rows are retained in D1 first, queued,
// attempted once, and retried via POST /api/admin/crm-retry — a failed or
// unconfigured forward is visible state, never silent loss and never
// reported as CRM success. Production stays off until the owner sets the
// shared secret on both sides and approves. See CRM_INTEGRATION.md.
//
// Contract (Worker -> CRM):
//   POST {CRM_IMPORT_URL}            (https; http only for localhost dev)
//   Authorization: Bearer <CRM_SHARED_SECRET>   (env secret, never logged)
//   Idempotency-Key: reg:{reference} (registration AND lead/contact/
//   corporate — payload.kind distinguishes; the CRM import checks this
//   exact form) | pay:{orderId}:{paymentStatus}
//   Body: { type: "registration"|"payment", idempotencyKey, payload }
//   CRM must: verify the shared secret (timing-safe), validate program
//   slug + amount against ITS catalog (never trust payload amounts),
//   dedupe on idempotencyKey, default-deny entitlement until a verified
//   paid payment exists, answer 2xx JSON { ok:true, crmId?, duplicate? }.

export function formatRegistrationForCRM(registration) {
  return {
    kind: "registration",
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

/**
 * Lead / contact / corporate inquiry payload (POST /api/lead rows).
 * kind is the lead source ('contact' | 'corporate') or 'lead' for a TBD
 * price-notification lead. The CRM treats every non-registration kind as
 * lead-only. No amount is ever attached to an inquiry.
 */
export function formatLeadForCRM(lead) {
  return {
    kind: lead.source === "contact" || lead.source === "corporate" ? lead.source : "lead",
    name: lead.name,
    phone: lead.phone,
    email: lead.email,
    programSlug: lead.program_slug || null,
    mode: "live",
    marketerId: null,
    amountSar: null,
    plan: null,
    status: "lead",
    reference: lead.reference,
    source: "preview-worker",
    notes: lead.notes || null,
    createdAt: lead.created_at,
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
