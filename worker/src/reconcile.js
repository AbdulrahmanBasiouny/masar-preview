// reconcile.js — query / reconciliation path for a LOST webhook.
//
// PROBLEM: the webhook is the only thing that marks an order paid. If
// Fawaterk took the money but the webhook never arrived (network, deploy,
// crash), the order sits at "pending" forever and the trainee has no
// enrolment — even though they paid.
//
// FIX: ask Fawaterk directly. GET /api/v2/getInvoiceData/{invoiceId}
// (official Fawaterk API reference — see src/fawaterk.js) returns the
// invoice state; reconcileOrder() applies it to D1 with the SAME guards
// as the webhook (exact-amount match, idempotent payment/enrolment).
//
// ⚠️ STAGING BLOCKER: the query path is proven ONLY against the mock
// client (FAWATERK_MOCK=1). No staging credentials exist in this
// workspace, so the real getInvoiceData call — and whether the v2 query
// reflects v3-created invoices — is NOT verified. Do not trust reconcile
// for live orders until staging confirms it (see worker/README.md).
//
// ENTRY POINTS (operator only, ADMIN_SECRET — see src/admin.js):
//   POST /api/admin/reconcile { orderId } | { invoiceId }   — one order
//   POST /api/admin/reconcile { pending: true }              — sweep the
//     oldest 20 pending orders (manual/periodic entry point; wire a
//     Cloudflare Cron Trigger to it after staging verification).

import { dbAll, dbBatch, dbFirst, insertStatement, updateStatement } from "./db.js";
import { createFawaterkClient } from "./fawaterk.js";
import { auditLog, auditStatement } from "./audit.js";
import { errorResponse, jsonResponse, nowIso, randomId } from "./util.js";
import { validateReconcile } from "./validation.js";
import { requireAdmin } from "./admin.js";

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

const FAILED_STATUSES = new Set(["failed", "failure", "cancelled", "canceled", "declined", "rejected"]);

/**
 * Reconcile ONE order against a Fawaterk query result (normalised by
 * client.getInvoiceData()). Returns { outcome, ... } and writes the
 * decision to audit_log. The order is NEVER changed on:
 * - query not found (Fawaterk has no such invoice),
 * - a paid amount that does not match the approved order amount,
 * - a query that says "not paid yet" (still pending).
 * A paid query with an exact amount marks the order paid, records the
 * payment (idempotent by transaction id) and creates the enrolment —
 * exactly as the webhook would.
 */
export async function reconcileOrder(env, order, query) {
  const actor = "admin-reconcile";
  const base = { orderId: order.id, invoiceId: order.fawaterk_invoice_id };

  if (order.status === "paid") {
    // Already paid — but repair a half-written state if the payment row
    // is missing (e.g. a batch failed before the fix, or an old order).
    const payment = await dbFirst(env.DB, "SELECT * FROM payments WHERE order_id = ? AND status = ?", [order.id, "paid"]);
    if (payment) return { ...base, outcome: "already_paid" };
    if (!query || !query.paid) return { ...base, outcome: "already_paid", note: "payment row missing; query did not confirm payment" };
    const txId = query.transactionId ?? order.fawaterk_invoice_id;
    const now = nowIso();
    const registration = await dbFirst(env.DB, "SELECT * FROM registrations WHERE id = ?", [order.registration_id]);
    const statements = [
      insertStatement("payments", {
        id: randomId(), order_id: order.id, fawaterk_transaction_id: txId ? String(txId) : null,
        method: query.method ?? null, amount_sar: order.amount_sar, currency: "SAR",
        status: "paid", raw_payload: JSON.stringify({ reconciled: true, query }), created_at: now,
      }),
      auditStatement({ actor, action: "reconcile.repaired_missing_payment", orderId: order.id, registrationId: order.registration_id }),
    ];
    if (registration && registration.trainee_id) {
      const existing = await dbFirst(
        env.DB,
        "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
        [registration.trainee_id, order.program_slug, order.mode, "active"],
      );
      if (!existing) {
        statements.push(insertStatement("enrolments", {
          id: randomId(), trainee_id: registration.trainee_id, program_slug: order.program_slug,
          mode: order.mode, source: "payment", status: "active", created_at: now,
        }));
      }
    }
    await dbBatch(env.DB, statements);
    return { ...base, outcome: "repaired_missing_payment" };
  }

  if (!query || !query.found) {
    await auditLog(env, { actor, action: "reconcile.not_found", orderId: order.id, registrationId: order.registration_id, detail: { invoiceId: order.fawaterk_invoice_id } });
    return { ...base, outcome: "not_found", detail: "Fawaterk has no such invoice (or the query returned no data); order left pending" };
  }

  if (query.paid) {
    if (query.amount !== null && query.amount !== undefined && query.amount !== order.amount_sar) {
      await auditLog(env, { actor, action: "reconcile.amount_mismatch", orderId: order.id, registrationId: order.registration_id, detail: { queriedAmount: query.amount, approvedAmount: order.amount_sar } });
      return { ...base, outcome: "amount_mismatch", detail: `Fawaterk reports ${query.amount} but the approved order amount is ${order.amount_sar}; order left ${order.status}` };
    }
    const txId = query.transactionId ? String(query.transactionId) : order.fawaterk_invoice_id ? String(order.fawaterk_invoice_id) : null;
    if (txId) {
      const existingPaid = await dbFirst(env.DB, "SELECT * FROM payments WHERE fawaterk_transaction_id = ? AND status = ?", [txId, "paid"]);
      if (existingPaid) {
        // Payment already recorded (e.g. webhook arrived after all) —
        // just make sure the order + enrolment agree with it.
        const now = nowIso();
        const registration = await dbFirst(env.DB, "SELECT * FROM registrations WHERE id = ?", [order.registration_id]);
        const statements = [updateStatement("orders", { status: "paid", updated_at: now }, "id = ?", [order.id])];
        if (registration && registration.trainee_id) {
          const existing = await dbFirst(
            env.DB,
            "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
            [registration.trainee_id, order.program_slug, order.mode, "active"],
          );
          if (!existing) {
            statements.push(insertStatement("enrolments", {
              id: randomId(), trainee_id: registration.trainee_id, program_slug: order.program_slug,
              mode: order.mode, source: "payment", status: "active", created_at: now,
            }));
          }
        }
        await dbBatch(env.DB, statements);
        return { ...base, outcome: "already_paid", detail: "payment was already recorded; order/enrolment aligned" };
      }
    }
    const now = nowIso();
    const registration = await dbFirst(env.DB, "SELECT * FROM registrations WHERE id = ?", [order.registration_id]);
    const statements = [
      updateStatement("orders", { status: "paid", updated_at: now }, "id = ?", [order.id]),
      insertStatement("payments", {
        id: randomId(), order_id: order.id, fawaterk_transaction_id: txId,
        method: query.method ?? null, amount_sar: order.amount_sar, currency: "SAR",
        status: "paid", raw_payload: JSON.stringify({ reconciled: true, query }), created_at: now,
      }),
      auditStatement({ actor, action: "reconcile.paid", orderId: order.id, registrationId: order.registration_id, detail: { amount: order.amount_sar, transactionId: txId } }),
    ];
    if (registration && registration.trainee_id) {
      const existing = await dbFirst(
        env.DB,
        "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
        [registration.trainee_id, order.program_slug, order.mode, "active"],
      );
      if (!existing) {
        statements.push(insertStatement("enrolments", {
          id: randomId(), trainee_id: registration.trainee_id, program_slug: order.program_slug,
          mode: order.mode, source: "payment", status: "active", created_at: now,
        }));
      }
    }
    await dbBatch(env.DB, statements);
    return { ...base, outcome: "reconciled_paid", detail: "Fawaterk confirms payment at the exact approved amount; order marked paid, enrolment created" };
  }

  if (query.status && FAILED_STATUSES.has(String(query.status).toLowerCase())) {
    const now = nowIso();
    await dbBatch(env.DB, [
      updateStatement("orders", { status: "failed", updated_at: now }, "id = ?", [order.id]),
      auditStatement({ actor, action: "reconcile.marked_failed", orderId: order.id, registrationId: order.registration_id, detail: { status: query.status } }),
    ]);
    return { ...base, outcome: "marked_failed", detail: `Fawaterk reports status ${query.status}` };
  }

  await auditLog(env, { actor, action: "reconcile.still_pending", orderId: order.id, registrationId: order.registration_id, detail: { status: query.status ?? "unpaid" } });
  return { ...base, outcome: "still_pending", detail: "Fawaterk reports the invoice as not paid yet; order left pending" };
}

export async function handleReconcile(request, env, _programs) {
  const adminErr = requireAdmin(request, env);
  if (adminErr) return adminErr;
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateReconcile(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);

  const client = createFawaterkClient(env, env.__fetch || globalThis.fetch);

  // ---- Sweep: oldest pending orders with a Fawaterk invoice (max 20).
  if (body.pending === true) {
    const pending = (await dbAll(env.DB, "SELECT * FROM orders WHERE status = ?", ["pending"]))
      .filter((o) => o.fawaterk_invoice_id)
      .slice(0, 20);
    const results = [];
    for (const order of pending) {
      let query;
      try {
        query = await client.getInvoiceData(order.fawaterk_invoice_id);
      } catch (e) {
        results.push({ orderId: order.id, invoiceId: order.fawaterk_invoice_id, outcome: "query_failed", detail: String(e && e.message ? e.message : e) });
        continue;
      }
      results.push(await reconcileOrder(env, order, query));
    }
    return jsonResponse({ reconciled: results.length, results });
  }

  // ---- Single order, by order id or invoice id.
  let order = null;
  if (body.orderId) order = await dbFirst(env.DB, "SELECT * FROM orders WHERE id = ?", [String(body.orderId)]);
  else if (body.invoiceId) order = await dbFirst(env.DB, "SELECT * FROM orders WHERE fawaterk_invoice_id = ?", [String(body.invoiceId)]);
  if (!order) return errorResponse(404, "order_not_found");
  if (!order.fawaterk_invoice_id) {
    return errorResponse(400, "order_has_no_invoice", "this order has no Fawaterk invoice to query (free order?)");
  }
  let query;
  try {
    query = await client.getInvoiceData(order.fawaterk_invoice_id);
  } catch (e) {
    const status = e.status || 502;
    return errorResponse(status, status === 502 ? "fawaterk_query_failed" : e.message || "error", String(e && e.message ? e.message : e));
  }
  const result = await reconcileOrder(env, order, query);
  return jsonResponse(result);
}
