// refunds.js — POST /api/admin/refund (operator only, ADMIN_SECRET).
//
// A refund records the money back, and a FULL refund reverses the
// entitlement: the trainee's active enrolment for that program+mode is
// revoked (status "revoked") so isEntitled() denies again. A PARTIAL
// refund keeps the entitlement (the trainee keeps access to what they
// still paid for) and only records the refund + audit rows.
// Every refund writes to audit_log (refund.created, and
// refund.entitlement_revoked on a full refund).
//
// Rules:
// - Only a "paid" order can be refunded (free / pending / failed /
//   already-refunded -> 409 order_not_paid / 409 already_refunded).
// - amountSar defaults to the full order amount; it must be > 0 and the
//   SUM of all refunds for the order must never exceed the order amount.
// - The refund + order/payment updates + enrolment revocation + audit
//   rows land in ONE dbBatch (atomic).
// - NOTE: this records the refund in OUR books. It does NOT call
//   Fawaterk's refund API — returning money through Fawaterk needs the
//   staging credentials + the refund endpoint confirmed in staging (same
//   blocker as the query path). The operator refunds in Fawaterk's
//   dashboard, then records it here. The `reason` field should name the
//   Fawaterk refund reference when there is one.

import { dbAll, dbBatch, dbFirst, insertStatement, updateStatement } from "./db.js";
import { auditStatement } from "./audit.js";
import { errorResponse, jsonResponse, nowIso, randomId } from "./util.js";
import { validateRefund } from "./validation.js";
import { requireAdmin } from "./admin.js";

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleRefund(request, env) {
  const adminErr = requireAdmin(request, env);
  if (adminErr) return adminErr;
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateRefund(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);

  const order = await dbFirst(env.DB, "SELECT * FROM orders WHERE id = ?", [String(body.orderId)]);
  if (!order) return errorResponse(404, "order_not_found");
  if (order.status === "refunded") {
    return errorResponse(409, "already_refunded", "this order was already fully refunded");
  }
  if (order.status !== "paid") {
    return errorResponse(409, "order_not_paid", `only a paid order can be refunded (current status: ${order.status})`);
  }

  const amount = body.amountSar === undefined || body.amountSar === null ? order.amount_sar : body.amountSar;
  if (amount > order.amount_sar) {
    return errorResponse(400, "amount_exceeds_order", `refund ${amount} exceeds the order amount ${order.amount_sar}`);
  }
  const priorRefunds = await dbAll(env.DB, "SELECT * FROM refunds WHERE order_id = ?", [order.id]);
  const refundedSoFar = priorRefunds.reduce((sum, r) => sum + (r.amount_sar || 0), 0);
  if (refundedSoFar + amount > order.amount_sar) {
    return errorResponse(400, "amount_exceeds_order", `already refunded ${refundedSoFar} of ${order.amount_sar}; ${amount} more would exceed it`);
  }
  const full = refundedSoFar + amount === order.amount_sar;
  const now = nowIso();

  const payment = await dbFirst(env.DB, "SELECT * FROM payments WHERE order_id = ?", [order.id]);
  const registration = await dbFirst(env.DB, "SELECT * FROM registrations WHERE id = ?", [order.registration_id]);

  // Decide the enrolment revocation BEFORE the batch (no reads inside it).
  let enrolmentToRevoke = null;
  if (full && registration && registration.trainee_id) {
    enrolmentToRevoke = await dbFirst(
      env.DB,
      "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
      [registration.trainee_id, order.program_slug, order.mode, "active"],
    );
  }

  const refund = {
    id: randomId(),
    order_id: order.id,
    payment_id: payment ? payment.id : null,
    amount_sar: amount,
    reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : null,
    status: full ? "refunded" : "partially_refunded",
    created_at: now,
  };
  const statements = [
    insertStatement("refunds", refund),
    auditStatement({ actor: "admin-refund", action: "refund.created", orderId: order.id, registrationId: order.registration_id, detail: { amount, full, reason: refund.reason } }),
  ];
  if (full) {
    statements.push(updateStatement("orders", { status: "refunded", updated_at: now }, "id = ?", [order.id]));
    if (payment) {
      statements.push(updateStatement("payments", { status: "refunded" }, "id = ?", [payment.id]));
    }
    if (enrolmentToRevoke) {
      statements.push(updateStatement("enrolments", { status: "revoked" }, "id = ?", [enrolmentToRevoke.id]));
      statements.push(auditStatement({ actor: "admin-refund", action: "refund.entitlement_revoked", orderId: order.id, registrationId: order.registration_id, detail: { programSlug: order.program_slug, mode: order.mode, traineeId: registration.trainee_id } }));
    }
  } else if (payment) {
    statements.push(updateStatement("payments", { status: "partially_refunded" }, "id = ?", [payment.id]));
  }
  await dbBatch(env.DB, statements);

  return jsonResponse({
    status: refund.status,
    orderId: order.id,
    refundId: refund.id,
    amountSar: amount,
    refundedTotalSar: refundedSoFar + amount,
    orderAmountSar: order.amount_sar,
    entitlementRevoked: Boolean(full && enrolmentToRevoke),
  });
}
