import test from "node:test";
import assert from "node:assert/strict";
import { handleReconcile } from "../src/reconcile.js";
import { handlePayCreate } from "../src/pay.js";
import { handleAuthLogin, handleAuthRegister } from "../src/auth.js";
import {
  adminHeaders, authHeaders, createPaidOrder, makeAuthedUser, makeEnv,
  programs, req, json,
} from "./helpers.js";

/** Create a pending order in MOCK mode (no network, MOCK-INV-... id). */
async function createMockOrder(env, extraBody = {}, headers = {}) {
  const res = await handlePayCreate(
    req("/api/pay/create", {
      method: "POST",
      body: { name: "Ahmed Ali", phone: "+966501234567", email: "ahmed@example.com", programSlug: "pmp", mode: "live", plan: "install", ...extraBody },
      headers,
    }),
    env, programs,
  );
  assert.equal(res.status, 200, await res.clone().text());
  const data = await json(res);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(data.orderId).first();
  return { data, order };
}

function mockEnv(seed = {}) {
  const state = new Map(Object.entries(seed));
  return makeEnv({ FAWATERK_MOCK: "1", __fawaterkMockState: state });
}

async function reconcile(env, body, headers = adminHeaders()) {
  return handleReconcile(req("/api/admin/reconcile", { method: "POST", body, headers }), env, programs);
}

test("reconcile: mock Fawaterk says PAID at the exact amount -> order paid, payment + enrolment created, audit row", async () => {
  const env = mockEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "rec@example.com" });
  const { order } = await createMockOrder(env, { traineeId: trainee.id, email: "rec@example.com" }, authHeaders(token));
  env.__fawaterkMockState.set(order.fawaterk_invoice_id, { status: "paid", amount: 230, transactionId: "TX-REC-1", method: "card" });
  const res = await reconcile(env, { orderId: order.id });
  assert.equal(res.status, 200, await res.clone().text());
  const data = await json(res);
  assert.equal(data.outcome, "reconciled_paid");
  const updated = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
  assert.equal(updated.status, "paid");
  const payments = await env.DB.prepare("SELECT * FROM payments WHERE order_id = ?").bind(order.id).all();
  assert.equal(payments.results.length, 1);
  assert.equal(payments.results[0].fawaterk_transaction_id, "TX-REC-1");
  assert.equal(payments.results[0].amount_sar, 230);
  const enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1, "reconcile creates the enrolment the lost webhook would have created");
  const audit = await env.DB.prepare("SELECT * FROM audit_log WHERE action = ?").bind("reconcile.paid").all();
  assert.equal(audit.results.length, 1);
});

test("reconcile: mock Fawaterk says PAID but the amount MISMATCHES -> order untouched, no payment/enrolment", async () => {
  const env = mockEnv();
  const { order } = await createMockOrder(env);
  env.__fawaterkMockState.set(order.fawaterk_invoice_id, { status: "paid", amount: 1150, transactionId: "TX-REC-2", method: "card" });
  const res = await reconcile(env, { orderId: order.id });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).outcome, "amount_mismatch");
  const updated = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
  assert.equal(updated.status, "pending");
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 0);
  const audit = await env.DB.prepare("SELECT * FROM audit_log WHERE action = ?").bind("reconcile.amount_mismatch").all();
  assert.equal(audit.results.length, 1);
});

test("reconcile: mock Fawaterk has NO such invoice -> not_found, order untouched", async () => {
  const env = mockEnv(); // empty mock state: nothing seeded
  const { order } = await createMockOrder(env);
  const res = await reconcile(env, { orderId: order.id });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).outcome, "not_found");
  const updated = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
  assert.equal(updated.status, "pending");
});

test("reconcile: mock Fawaterk says FAILED -> order marked failed", async () => {
  const env = mockEnv();
  const { order } = await createMockOrder(env);
  env.__fawaterkMockState.set(order.fawaterk_invoice_id, { status: "failed", amount: 230 });
  const res = await reconcile(env, { invoiceId: order.fawaterk_invoice_id });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).outcome, "marked_failed");
  const updated = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
  assert.equal(updated.status, "failed");
});

test("reconcile: mock Fawaterk says UNPAID -> still_pending, order untouched", async () => {
  const env = mockEnv();
  const { order } = await createMockOrder(env);
  env.__fawaterkMockState.set(order.fawaterk_invoice_id, { status: "unpaid", amount: 230 });
  const res = await reconcile(env, { orderId: order.id });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).outcome, "still_pending");
  const updated = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(order.id).first();
  assert.equal(updated.status, "pending");
});

test("reconcile: reconciling an ALREADY-PAID order is a no-op (idempotent, no second payment)", async () => {
  const env = mockEnv();
  const { order } = await createMockOrder(env);
  env.__fawaterkMockState.set(order.fawaterk_invoice_id, { status: "paid", amount: 230, transactionId: "TX-REC-3" });
  const first = await reconcile(env, { orderId: order.id });
  assert.equal((await json(first)).outcome, "reconciled_paid");
  const second = await reconcile(env, { orderId: order.id });
  assert.equal((await json(second)).outcome, "already_paid");
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 1);
});

test("reconcile: sweep { pending: true } reconciles every pending order (max 20)", async () => {
  const env = mockEnv();
  const a = await createMockOrder(env);
  const b = await createMockOrder(env, { programSlug: "pmp", mode: "self", email: "b@example.com" });
  env.__fawaterkMockState.set(a.order.fawaterk_invoice_id, { status: "paid", amount: 230, transactionId: "TX-SWEEP-A" });
  // b is NOT seeded: Fawaterk has no record of it.
  const res = await reconcile(env, { pending: true });
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.reconciled, 2);
  const byId = Object.fromEntries(data.results.map((r) => [r.orderId, r.outcome]));
  assert.equal(byId[a.order.id], "reconciled_paid");
  assert.equal(byId[b.order.id], "not_found");
  const updatedB = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(b.order.id).first();
  assert.equal(updatedB.status, "pending");
});

test("reconcile: auth — no secret -> 401, wrong secret -> 401, unconfigured -> 503", async () => {
  const env = mockEnv();
  const { order } = await createMockOrder(env);
  const noAuth = await reconcile(env, { orderId: order.id }, {});
  assert.equal(noAuth.status, 401);
  const wrong = await reconcile(env, { orderId: order.id }, adminHeaders("wrong-secret"));
  assert.equal(wrong.status, 401);
  const unconfigured = makeEnv({ FAWATERK_MOCK: "1", ADMIN_SECRET: undefined });
  // makeEnv default sets ADMIN_SECRET; override to empty to simulate unset.
  unconfigured.ADMIN_SECRET = "";
  const res = await handleReconcile(
    req("/api/admin/reconcile", { method: "POST", body: { orderId: order.id }, headers: adminHeaders() }),
    unconfigured, programs,
  );
  assert.equal(res.status, 503);
  assert.equal((await json(res)).error, "admin_not_configured");
});

test("reconcile: unknown order -> 404; free order (no invoice) -> 400; bad body -> 400", async () => {
  const env = mockEnv();
  const missing = await reconcile(env, { orderId: "no-such-order" });
  assert.equal(missing.status, 404);
  const bad = await reconcile(env, {});
  assert.equal(bad.status, 400);
  // Free order has no Fawaterk invoice.
  const free = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { name: "Free User", phone: "+966501234567", email: "free@example.com", programSlug: "risk-management-workshop", mode: "live" } }),
    env, programs,
  );
  assert.equal(free.status, 200);
  const freeData = await json(free);
  const noInvoice = await reconcile(env, { orderId: freeData.orderId });
  assert.equal(noInvoice.status, 400);
  assert.equal((await json(noInvoice)).error, "order_has_no_invoice");
});

test("reconcile: REAL-path parsing — documented v2 getInvoiceData shape (paid:1, total, invoice_transactions)", async () => {
  const env = makeEnv({ FAWATERK_MOCK: "0" });
  // The pending order is created with the standard mock transaction fetch.
  const { data } = await createPaidOrder(env);
  // Then the query fetch answers /oauth/token + the documented v2 shape.
  env.__fetch = async (url, init) => {
    if (String(url).endsWith("/oauth/token")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "mock-access-token" }) };
    }
    assert.match(String(url), /\/api\/v2\/getInvoiceData\/INV-100$/);
    assert.match(init.headers.authorization, /^Bearer /);
    return {
      ok: true, status: 200,
      json: async () => ({
        status: "success",
        data: {
          invoice_id: 100, invoice_key: "KEY-100", paid: 1, total: 230,
          payment_method: "Credit-Debit Card", paid_at: "2026-12-08T10:00:00.000000Z",
          invoice_transactions: [{ refrence_id: "TX-REAL-1", status: "paid", amount: 230 }],
        },
      }),
    };
  };
  const res = await reconcile(env, { orderId: data.orderId });
  assert.equal(res.status, 200, await res.clone().text());
  assert.equal((await json(res)).outcome, "reconciled_paid");
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 1);
  assert.equal(payments.results[0].fawaterk_transaction_id, "TX-REAL-1");
});
