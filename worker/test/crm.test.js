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
    "amountSar", "createdAt", "email", "kind", "marketerId", "mode", "name",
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

test("crm: forward is inert without env config (no network call)", async () => {
  let called = false;
  const result = await forwardToCRM(formatRegistrationForCRM(registration), {}, async () => { called = true; });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "not-connected");
  assert.equal(called, false);
});

test("crm: forward posts contract shape with bearer + idempotency key when configured", async () => {
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, json: async () => ({ ok: true, crmId: 42, duplicate: false }) };
  };
  const env = { CRM_IMPORT_URL: "https://crm.example/import", CRM_SHARED_SECRET: "test-secret-value" };
  const result = await forwardToCRM(formatRegistrationForCRM(registration), env, fetchImpl);
  assert.deepEqual(result, { ok: true, crmId: 42, duplicate: false });
  assert.equal(seen.opts.headers["idempotency-key"], "reg:REG-2026-ABC123");
  assert.equal(seen.opts.headers.authorization, "Bearer test-secret-value");
  const body = JSON.parse(seen.opts.body);
  assert.equal(body.type, "registration");
  assert.equal(body.idempotencyKey, "reg:REG-2026-ABC123");
  assert.equal(body.payload.reference, "REG-2026-ABC123");
});

test("crm: forward rejects non-https non-localhost URL and payload without key", async () => {
  const env = { CRM_IMPORT_URL: "http://crm.example/import", CRM_SHARED_SECRET: "test-secret-value" };
  assert.equal((await forwardToCRM(formatRegistrationForCRM(registration), env, async () => { throw new Error("must not call"); })).reason, "invalid_config");
  const env2 = { CRM_IMPORT_URL: "https://crm.example/import", CRM_SHARED_SECRET: "test-secret-value" };
  assert.equal((await forwardToCRM({ source: "preview-worker" }, env2, async () => { throw new Error("must not call"); })).reason, "invalid_payload");
});

test("crm: forward surfaces CRM/network failure as result, never throws", async () => {
  const env = { CRM_IMPORT_URL: "https://crm.example/import", CRM_SHARED_SECRET: "test-secret-value" };
  const r1 = await forwardToCRM(formatRegistrationForCRM(registration), env, async () => ({ ok: false, status: 503, json: async () => ({}) }));
  assert.deepEqual(r1, { ok: false, reason: "crm_error", status: 503 });
  const r2 = await forwardToCRM(formatRegistrationForCRM(registration), env, async () => { throw new Error("down"); });
  assert.deepEqual(r2, { ok: false, reason: "network_error" });
});
