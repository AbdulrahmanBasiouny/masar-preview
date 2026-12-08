import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { handlePayCreate, handlePayWebhook } from "../src/pay.js";
import { handleAuthLogin, handleAuthRegister } from "../src/auth.js";
import { authHeaders, makeAuthedUser, makeEnv, programs, req, json } from "./helpers.js";

const SECRET = "test-webhook-secret";

function signInvoice({ invoiceId, invoiceKey, paymentMethod }) {
  return createHmac("sha256", SECRET)
    .update(`InvoiceId=${invoiceId}&InvoiceKey=${invoiceKey}&PaymentMethod=${paymentMethod}`)
    .digest("hex");
}

function mockFetchFactory() {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    if (String(url).endsWith("/oauth/token")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "mock-access-token" }) };
    }
    if (String(url).includes("/api/v3/createTransaction")) {
      return {
        ok: true, status: 200,
        json: async () => ({ invoiceId: "INV-100", invoiceKey: "KEY-100", paymentUrl: "https://staging.fawaterk.com/pay/INV-100" }),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  fetchFn.calls = calls;
  return fetchFn;
}

const payBody = {
  name: "Ahmed Ali", phone: "+966501234567", email: "ahmed@example.com",
  programSlug: "pmp", mode: "live", plan: "install",
};

async function createPaidOrder(env, extraBody = {}, headers = {}) {
  const fetchFn = mockFetchFactory();
  env.__fetch = fetchFn;
  const res = await handlePayCreate(req("/api/pay/create", { method: "POST", body: { ...payBody, ...extraBody }, headers }), env, programs);
  assert.equal(res.status, 200, await res.clone().text().catch(() => ""));
  const data = await json(res);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(data.orderId).first();
  return { data, order, fetchFn };
}

function paidPayload(overrides = {}) {
  const base = {
    InvoiceId: "INV-100", InvoiceKey: "KEY-100", PaymentMethod: "card",
    TransactionId: "TX-100", status: "paid", amount: 230,
  };
  const payload = { ...base, ...overrides };
  payload.hashKey = signInvoice({ invoiceId: payload.InvoiceId, invoiceKey: payload.InvoiceKey, paymentMethod: payload.PaymentMethod });
  return payload;
}

test("pay: amount is computed server-side; a browser-supplied amount is ignored", async () => {
  const env = makeEnv();
  const { data, order, fetchFn } = await createPaidOrder(env, { amount: 1, amountSar: 999999 });
  assert.equal(data.amountSar, 230); // PMP live install: first payment, not 1 / 999999
  assert.equal(data.totalSar, 1150);
  assert.equal(order.amount_sar, 230);
  // The Fawaterk call carried the server-side amount.
  const txCall = fetchFn.calls.find((c) => String(c.url).includes("createTransaction"));
  assert.ok(txCall);
  assert.equal(JSON.parse(txCall.init.body).cartTotal, 230);
});

test("pay: create records a pending order and returns a payment URL", async () => {
  const env = makeEnv();
  const { data, order } = await createPaidOrder(env);
  assert.equal(data.paymentUrl, "https://staging.fawaterk.com/pay/INV-100");
  assert.equal(order.status, "pending");
  assert.equal(order.fawaterk_invoice_id, "INV-100");
  assert.equal(order.fawaterk_invoice_key, "KEY-100");
  assert.equal(order.currency, "SAR");
});

test("pay: TBD program rejected; free program makes NO Fawaterk call", async () => {
  const env = makeEnv();
  const fetchFn = mockFetchFactory();
  env.__fetch = fetchFn;
  const tbd = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...payBody, programSlug: "grcp" } }), env, programs);
  assert.equal(tbd.status, 400);
  assert.equal(fetchFn.calls.length, 0);
  const free = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...payBody, programSlug: "risk-management-workshop" } }),
    env, programs);
  assert.equal(free.status, 200);
  const freeData = await json(free);
  assert.equal(freeData.status, "free");
  assert.equal(freeData.amountSar, 0);
  assert.equal(fetchFn.calls.length, 0, "free program must not call Fawaterk");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(freeData.orderId).first();
  assert.equal(order.status, "free");
  assert.equal(order.amount_sar, 0);
});

test("pay: FAWATERK_MOCK=1 returns a fake payment URL with no network", async () => {
  const env = makeEnv({ FAWATERK_MOCK: "1" });
  env.__fetch = async () => { throw new Error("network must not be called in mock mode"); };
  const res = await handlePayCreate(req("/api/pay/create", { method: "POST", body: payBody }), env, programs);
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.match(data.paymentUrl, /mock-checkout\/MOCK-INV-/);
});

test("pay (Qwen d): valid paid webhook marks the order paid AND creates an active enrolment", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "buyer@example.com" });
  const { data } = await createPaidOrder(env, { traineeId: trainee.id, email: "buyer@example.com" }, authHeaders(token));
  // Fix the invoice id on the stored order to the mock one (createPaidOrder used INV-100 already).
  void data;
  const res = await handlePayWebhook(
    req("/api/pay/webhook", { method: "POST", body: paidPayload(), headers: {} }), env, programs);
  assert.equal(res.status, 200);
  assert.equal((await json(res)).status, "paid");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  assert.equal(order.status, "paid");
  const enrolments = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ?")
    .bind(trainee.id, "pmp").all();
  assert.equal(enrolments.results.length, 1);
  assert.equal(enrolments.results[0].status, "active");
  assert.equal(enrolments.results[0].source, "payment");
  const payments = await env.DB.prepare("SELECT * FROM payments WHERE fawaterk_transaction_id = ?").bind("TX-100").all();
  assert.equal(payments.results.length, 1);
  assert.equal(payments.results[0].amount_sar, 230);
});

test("pay: webhook with an invalid HMAC returns 401 and changes nothing", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const bad = paidPayload();
  bad.hashKey = "0".repeat(64);
  const res = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: bad }), env, programs);
  assert.equal(res.status, 401);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  assert.equal(order.status, "pending");
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 0);
  const events = await env.DB.prepare("SELECT * FROM webhook_events").bind().all();
  assert.equal(events.results.length, 0, "no DB writes before a valid signature");
});

test("pay (Qwen b): webhook with a stale timestamp returns 401 and changes nothing", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const stale = paidPayload({ timestamp: Math.floor(Date.now() / 1000) - 600 }); // 10 min ago
  const res = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: stale }), env, programs);
  assert.equal(res.status, 401);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  assert.equal(order.status, "pending");
});

test("pay (Qwen a): webhook amount mismatch is rejected — order unchanged, no enrolment", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "buyer@example.com" });
  await createPaidOrder(env, { traineeId: trainee.id, email: "buyer@example.com" }, authHeaders(token));
  const mismatch = paidPayload({ amount: 1150 }); // total, not the approved 230 due now
  const res = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: mismatch }), env, programs);
  assert.equal(res.status, 400);
  assert.equal((await json(res)).error, "amount_mismatch");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  assert.equal(order.status, "pending");
  const enrolments = await env.DB.prepare("SELECT * FROM enrolments").bind().all();
  assert.equal(enrolments.results.length, 0);
});

test("pay: duplicate paid webhook (same transaction, no event id) is idempotent", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const first = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs);
  assert.equal(first.status, 200);
  const second = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs);
  assert.equal(second.status, 200);
  assert.equal((await json(second)).status, "duplicate");
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 1);
});

test("pay: duplicate Fawaterk event id is rejected (409 replay protection)", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const payload = paidPayload({ eventId: "evt-replay-1" });
  const first = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: payload }), env, programs);
  assert.equal(first.status, 200);
  const second = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: payload }), env, programs);
  assert.equal(second.status, 409);
  assert.equal((await json(second)).error, "duplicate_event");
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 1);
});

test("pay: failed webhook marks the order failed and creates no enrolment", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const failed = paidPayload({ status: "failed" });
  const res = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: failed }), env, programs);
  assert.equal(res.status, 200);
  assert.equal((await json(res)).status, "failed");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  assert.equal(order.status, "failed");
  const enrolments = await env.DB.prepare("SELECT * FROM enrolments").bind().all();
  assert.equal(enrolments.results.length, 0);
});

test("pay (IDOR): traineeId that does not match the session -> 403; traineeId without auth -> 401", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "a@example.com" });
  const other = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "b@example.com" });
  // A tries to pay as B.
  const mismatch = await handlePayCreate(
    req("/api/pay/create", {
      method: "POST", body: { ...payBody, traineeId: other.trainee.id },
      headers: authHeaders(token),
    }), env, programs);
  assert.equal(mismatch.status, 403);
  // No auth at all, but a traineeId is supplied.
  const noAuth = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...payBody, traineeId: trainee.id } }), env, programs);
  assert.equal(noAuth.status, 401);
  void trainee;
});
