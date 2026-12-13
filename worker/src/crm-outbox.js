// crm-outbox.js — durable Worker -> CRM forwarding queue (migration 0006).
//
// Why: forwardToCRM (crm.js) was never called in the live path, so leads
// and registrations were retained in D1 but never reached the CRM, with
// no retry and no visible failure state. This module fixes that without
// ever risking the primary record:
//
//   1. The lead/registration/payment row is written to D1 FIRST (existing
//      handlers, unchanged).
//   2. enqueueCrmForward() writes a crm_outbox row (status 'pending',
//      UNIQUE idempotency_key) and immediately attempts one forward.
//   3. Unconfigured (no CRM_IMPORT_URL/CRM_SHARED_SECRET): no network
//      call, row stays 'pending', last_error 'not-connected'.
//      Configured but CRM unreachable / wrong secret / CRM error: row
//      becomes 'failed', attempts+1, last_error records the reason.
//      Success: 'sent' + sent_at + crm_id.
//   4. POST /api/admin/crm-retry (ADMIN_SECRET) re-attempts the oldest
//      pending/failed rows. The CRM dedupes on the idempotency key, so
//      redelivery after an ambiguous failure cannot duplicate records.
//
// Honesty rule: handlers report crmForward exactly as stored
// ('sent' | 'failed' | 'not-connected') — the API never claims CRM
// success when forwarding did not happen. enqueueCrmForward never
// throws into the lead/registration/payment flow; the D1 record and the
// outbox row are the retained truth.

import { dbAll, dbFirst, dbInsert, dbUpdate, isUniqueViolation } from "./db.js";
import { crmIdempotencyKey, forwardToCRM } from "./crm.js";
import { requireAdmin } from "./admin.js";
import { jsonResponse, nowIso, randomId } from "./util.js";

function publicStatus(row) {
  if (!row) return "failed";
  if (row.status === "sent") return "sent";
  if (row.status === "failed") return "failed";
  // pending: distinguish "never configured" from queued-after-config.
  return row.last_error === "not-connected" ? "not-connected" : "pending";
}

async function mirrorForwardState(env, payload, status) {
  // Keep the denormalised crm_forward column on the source row in sync
  // (registrations since 0001, leads since 0006). Best-effort only.
  try {
    if (payload && typeof payload.reference === "string") {
      const table = payload.reference.startsWith("LEAD-") ? "leads" : "registrations";
      await dbUpdate(env.DB, table, { crm_forward: status }, "reference = ?", [payload.reference]);
    }
  } catch {
    // Outbox row remains the source of truth.
  }
}

/** Attempt one forward for an outbox row; updates and returns the row. */
export async function attemptOutboxRow(env, row) {
  if (row.status === "sent") return row;
  let payload;
  try {
    payload = JSON.parse(row.payload_json);
  } catch {
    payload = null;
  }
  const result = payload
    ? await forwardToCRM(payload, env)
    : { ok: false, reason: "invalid_payload" };
  const now = nowIso();
  const patch = { updated_at: now };
  if (result.ok) {
    patch.status = "sent";
    patch.attempts = (row.attempts || 0) + 1;
    patch.last_error = null;
    patch.crm_id = result.crmId == null ? null : String(result.crmId);
    patch.sent_at = now;
  } else if (result.reason === "not-connected") {
    // No network call was made; do not burn an attempt. The row waits
    // for configuration + retry — visible, never silently dropped.
    patch.status = "pending";
    patch.last_error = "not-connected";
  } else {
    patch.status = "failed";
    patch.attempts = (row.attempts || 0) + 1;
    patch.last_error = result.status ? `${result.reason}:${result.status}` : result.reason;
  }
  await dbUpdate(env.DB, "crm_outbox", patch, "id = ?", [row.id]);
  const updated = { ...row, ...patch };
  await mirrorForwardState(env, payload, publicStatus(updated));
  return updated;
}

/**
 * Queue a CRM payload durably, then attempt delivery once.
 * Returns { status: 'sent'|'failed'|'not-connected'|'pending', duplicate }.
 * Never throws.
 */
export async function enqueueCrmForward(env, payload) {
  try {
    const idempotencyKey = crmIdempotencyKey(payload);
    if (!idempotencyKey) return { status: "failed", duplicate: false };
    const now = nowIso();
    const row = {
      id: randomId(),
      idempotency_key: idempotencyKey,
      kind: payload.kind || (idempotencyKey.startsWith("pay:") ? "payment" : "registration"),
      reference: payload.reference || payload.orderId || null,
      payload_json: JSON.stringify(payload),
      status: "pending",
      attempts: 0,
      last_error: null,
      crm_id: null,
      created_at: now,
      updated_at: now,
      sent_at: null,
    };
    let stored = row;
    let duplicate = false;
    try {
      await dbInsert(env.DB, "crm_outbox", row);
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      duplicate = true;
      stored = await dbFirst(env.DB, "SELECT * FROM crm_outbox WHERE idempotency_key = ?", [idempotencyKey]);
      if (!stored) return { status: "failed", duplicate };
      if (stored.status === "sent") return { status: "sent", duplicate };
    }
    const attempted = await attemptOutboxRow(env, stored);
    return { status: publicStatus(attempted), duplicate };
  } catch {
    // The primary D1 record is already retained; report honestly.
    return { status: "failed", duplicate: false };
  }
}

/**
 * POST /api/admin/crm-retry — operator retry of queued CRM forwards.
 * Body: { limit? } (1..50, default 20), oldest first.
 * Returns counts only; payloads/secrets are never echoed.
 */
export async function handleCrmRetry(request, env) {
  const denied = requireAdmin(request, env);
  if (denied) return denied;
  let limit = 20;
  try {
    const body = await request.json();
    if (body && Number.isFinite(body.limit)) {
      limit = Math.min(50, Math.max(1, Math.floor(body.limit)));
    }
  } catch {
    // Empty/invalid body = default limit.
  }
  const pending = await dbAll(env.DB, "SELECT * FROM crm_outbox WHERE status = ?", ["pending"]);
  const failed = await dbAll(env.DB, "SELECT * FROM crm_outbox WHERE status = ?", ["failed"]);
  const queue = [...pending, ...failed]
    .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)))
    .slice(0, limit);
  let sent = 0;
  let stillFailed = 0;
  let notConnected = 0;
  for (const row of queue) {
    const attempted = await attemptOutboxRow(env, row);
    const status = publicStatus(attempted);
    if (status === "sent") sent++;
    else if (status === "not-connected") notConnected++;
    else stillFailed++;
  }
  const remainingPending = (await dbAll(env.DB, "SELECT * FROM crm_outbox WHERE status = ?", ["pending"])).length;
  const remainingFailed = (await dbAll(env.DB, "SELECT * FROM crm_outbox WHERE status = ?", ["failed"])).length;
  return jsonResponse({
    attempted: queue.length,
    sent,
    failed: stillFailed,
    notConnected,
    remaining: { pending: remainingPending, failed: remainingFailed },
  });
}
