// crm.js — CRM payload formatting + forward stub.
// The CRM (Masar CRM & ERP) has NO public API. Nothing here connects to
// it, and forwardToCRM is NEVER called in the live path. See
// CRM_INTEGRATION.md for what the CRM side must build + owner approval.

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

/**
 * STUB — NOT CONNECTED. Returns { ok:false, reason:"not-connected" }.
 * Do not call this expecting a CRM write; the CRM has no public API and
 * the write needs a CRM action + owner approval (see CRM_INTEGRATION.md).
 */
export async function forwardToCRM(_payload) {
  return {
    ok: false,
    reason: "not-connected",
    detail: "CRM has no public API; the write needs a CRM action + owner approval",
  };
}
