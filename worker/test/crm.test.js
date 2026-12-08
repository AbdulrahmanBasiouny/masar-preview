import test from "node:test";
import assert from "node:assert/strict";
import { formatPaymentForCRM, formatRegistrationForCRM, forwardToCRM } from "../src/crm.js";

const registration = {
  name: "Ahmed Ali", phone: "+966501234567", email: "ahmed@example.com",
  program_slug: "pmp", mode: "live", marketer_id: "marketer-1", amount_sar: 1150,
  plan: "install", status: "pending", reference: "REG-2026-ABC123", created_at: "2026-12-08T00:00:00.000Z",
};

test("crm: registration payload has the exact documented fields", () => {
  const payload = formatRegistrationForCRM(registration);
  assert.deepEqual(Object.keys(payload).sort(), [
    "amountSar", "createdAt", "email", "marketerId", "mode", "name",
    "phone", "plan", "programSlug", "reference", "source", "status",
  ].sort());
  assert.equal(payload.source, "preview-worker");
  assert.equal(payload.programSlug, "pmp");
  assert.equal(payload.amountSar, 1150);
  assert.equal(payload.reference, "REG-2026-ABC123");
});

test("crm: payment payload has the exact documented fields", () => {
  const order = {
    id: "ord-1", program_slug: "pmp", mode: "live", plan: "install",
    amount_sar: 230, fawaterk_invoice_id: "INV-100", created_at: "2026-12-08T00:00:00.000Z", status: "paid",
  };
  const payment = { status: "paid", method: "card" };
  const payload = formatPaymentForCRM(order, payment);
  assert.equal(payload.orderId, "ord-1");
  assert.equal(payload.paymentStatus, "paid");
  assert.equal(payload.fawaterkInvoiceId, "INV-100");
  assert.equal(payload.method, "card");
  assert.equal(payload.amountSar, 230);
  assert.equal(payload.source, "preview-worker");
});

test("crm: forward stub returns not-connected and is never a real write", async () => {
  const result = await forwardToCRM(formatRegistrationForCRM(registration));
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not-connected");
  assert.match(result.detail, /CRM has no public API/);
});
