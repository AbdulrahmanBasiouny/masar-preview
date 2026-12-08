import test from "node:test";
import assert from "node:assert/strict";
import { handlePayCreate, handlePayWebhook } from "../src/pay.js";
import { handleRegister } from "../src/register.js";
import { handleAuthLogin, handleAuthRegister, handleMeDashboard } from "../src/auth.js";
import { dbBatch, insertStatement } from "../src/db.js";
import {
  authHeaders, createPaidOrder, makeAuthedUser, makeEnv, mockFawaterkFetch,
  paidPayload, payBody, programs, req, json,
} from "./helpers.js";

async function registerAndPay(env, token, traineeId, email) {
  env.__fetch = mockFawaterkFetch();
  const reg = await handleRegister(
    req("/api/register", {
      method: "POST",
      body: { name: "Test User", phone: "+966501234567", email, programSlug: "pmp", mode: "live", plan: "install" },
      headers: authHeaders(token),
    }),
    env, programs,
  );
  assert.equal(reg.status, 201);
  const regData = await json(reg);
  const pay = await handlePayCreate(
    req("/api/pay/create", {
      method: "POST",
      body: { ...payBody, email, traineeId },
      headers: authHeaders(token),
    }),
    env, programs,
  );
  assert.equal(pay.status, 200);
  return { regData, payData: await json(pay) };
}

test("atomicity (task 1): register -> pay/create journey produces exactly ONE registration", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "one@example.com" });
  const { regData, payData } = await registerAndPay(env, token, trainee.id, "one@example.com");
  assert.equal(payData.reference, regData.reference, "pay/create reuses the register reference");
  const regs = await env.DB.prepare("SELECT * FROM registrations WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(regs.results.length, 1, "exactly one registration");
  const orders = await env.DB.prepare("SELECT * FROM orders WHERE registration_id = ?").bind(regs.results[0].id).all();
  assert.equal(orders.results.length, 1, "exactly one order");
  // Full journey: pay the webhook, dashboard shows 1 registration + 1 enrolment.
  const wh = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs);
  assert.equal(wh.status, 200);
  const dash = await json(await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(token) }), env));
  assert.equal(dash.registrations.length, 1);
  assert.equal(dash.orders.length, 1);
  assert.equal(dash.enrolments.length, 1);
  assert.equal(dash.enrolments[0].source, "payment");
});

test("atomicity (task 1): a second POST /api/register for the same trainee+program reuses the first (201, reused)", async () => {
  const env = makeEnv();
  const { token } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "dup@example.com" });
  const body = { name: "Test User", phone: "+966501234567", email: "dup@example.com", programSlug: "pmp", mode: "live" };
  const first = await json(await handleRegister(req("/api/register", { method: "POST", body, headers: authHeaders(token) }), env, programs));
  const secondRes = await handleRegister(req("/api/register", { method: "POST", body, headers: authHeaders(token) }), env, programs);
  assert.equal(secondRes.status, 201, "reuse keeps 201 — register.html treats non-201 as an error");
  const second = await json(secondRes);
  assert.equal(second.reference, first.reference);
  assert.equal(second.reused, true);
  const regs = await env.DB.prepare("SELECT * FROM registrations").bind().all();
  assert.equal(regs.results.length, 1);
});

test("atomicity (task 1): anonymous register -> authed pay/create links the SAME registration to the trainee", async () => {
  const env = makeEnv();
  const anon = await handleRegister(
    req("/api/register", { method: "POST", body: { name: "Test User", phone: "+966501234567", email: "anon@example.com", programSlug: "pmp", mode: "live" } }),
    env, programs,
  );
  assert.equal(anon.status, 201);
  const anonRef = (await json(anon)).reference;
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "anon@example.com" });
  env.__fetch = mockFawaterkFetch();
  const pay = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...payBody, email: "anon@example.com", traineeId: trainee.id }, headers: authHeaders(token) }),
    env, programs,
  );
  assert.equal(pay.status, 200);
  assert.equal((await json(pay)).reference, anonRef, "pay/create reuses the anonymous registration");
  const regs = await env.DB.prepare("SELECT * FROM registrations").bind().all();
  assert.equal(regs.results.length, 1);
  assert.equal(regs.results[0].trainee_id, trainee.id, "registration is now linked to the trainee");
});

test("atomicity (task 1): free register creates the enrolment immediately; free pay/create does NOT duplicate it", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "free@example.com" });
  const freeBody = { name: "Test User", phone: "+966501234567", email: "free@example.com", programSlug: "risk-management-workshop", mode: "live" };
  const reg = await handleRegister(req("/api/register", { method: "POST", body: freeBody, headers: authHeaders(token) }), env, programs);
  assert.equal(reg.status, 201);
  assert.equal((await json(reg)).status, "free");
  let enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1, "register alone creates the free enrolment");
  assert.equal(enr.results[0].source, "free");
  const pay = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...freeBody, traineeId: trainee.id }, headers: authHeaders(token) }),
    env, programs,
  );
  assert.equal(pay.status, 200);
  assert.equal((await json(pay)).status, "free");
  const regs = await env.DB.prepare("SELECT * FROM registrations WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(regs.results.length, 1, "one registration after register + free pay/create");
  enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1, "one enrolment after register + free pay/create");
  // A second free pay/create is idempotent too.
  const pay2 = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...freeBody, traineeId: trainee.id }, headers: authHeaders(token) }),
    env, programs,
  );
  assert.equal(pay2.status, 200);
  assert.equal((await json(pay2)).reused, true);
  enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1);
});

test("atomicity (task 2): sequential double pay/create returns the SAME order and does NOT call Fawaterk again", async () => {
  const env = makeEnv();
  const { data, order, fetchFn } = await createPaidOrder(env);
  assert.equal(fetchFn.calls.filter((c) => String(c.url).includes("createTransaction")).length, 1);
  const second = await handlePayCreate(req("/api/pay/create", { method: "POST", body: payBody }), env, programs);
  assert.equal(second.status, 200);
  const secondData = await json(second);
  assert.equal(secondData.orderId, data.orderId, "same order id");
  assert.equal(secondData.paymentUrl, data.paymentUrl, "same payment URL");
  assert.equal(secondData.reused, true);
  assert.equal(fetchFn.calls.filter((c) => String(c.url).includes("createTransaction")).length, 1, "no second Fawaterk call");
  const orders = await env.DB.prepare("SELECT * FROM orders").bind().all();
  assert.equal(orders.results.length, 1);
  const regs = await env.DB.prepare("SELECT * FROM registrations").bind().all();
  assert.equal(regs.results.length, 1);
  void order;
});

test("atomicity (task 2): concurrent double pay/create creates exactly ONE order (UNIQUE backstop)", async () => {
  const env = makeEnv();
  const fetchFn = mockFawaterkFetch();
  env.__fetch = fetchFn;
  const [r1, r2] = await Promise.all([
    handlePayCreate(req("/api/pay/create", { method: "POST", body: payBody }), env, programs),
    handlePayCreate(req("/api/pay/create", { method: "POST", body: payBody }), env, programs),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  const d1 = await json(r1);
  const d2 = await json(r2);
  assert.equal(d1.orderId, d2.orderId, "both callers get the same order");
  const orders = await env.DB.prepare("SELECT * FROM orders").bind().all();
  assert.equal(orders.results.length, 1, "exactly one order row");
  const regs = await env.DB.prepare("SELECT * FROM registrations").bind().all();
  assert.equal(regs.results.length, 1, "exactly one registration row");
});

test("atomicity (task 2): pay/create after a PAID order -> 409 already_paid (no second charge)", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const wh = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs);
  assert.equal(wh.status, 200);
  const again = await handlePayCreate(req("/api/pay/create", { method: "POST", body: payBody }), env, programs);
  assert.equal(again.status, 409);
  assert.equal((await json(again)).error, "already_paid");
  const orders = await env.DB.prepare("SELECT * FROM orders").bind().all();
  assert.equal(orders.results.length, 1);
});

test("atomicity (task 2): pay/create after a FAILED order CAN create a fresh order", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const failed = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload({ status: "failed" }) }), env, programs);
  assert.equal(failed.status, 200);
  const retry = await handlePayCreate(req("/api/pay/create", { method: "POST", body: payBody }), env, programs);
  assert.equal(retry.status, 200);
  const orders = await env.DB.prepare("SELECT * FROM orders").bind().all();
  assert.equal(orders.results.length, 2, "failed order + fresh retry");
  assert.equal(orders.results.filter((o) => o.status === "pending").length, 1);
});

test("atomicity (task 2): pay/create with a DIFFERENT plan while one is pending -> 409 pending_order_exists", async () => {
  const env = makeEnv();
  await createPaidOrder(env, { plan: "install" });
  const other = await handlePayCreate(req("/api/pay/create", { method: "POST", body: { ...payBody, plan: "full" } }), env, programs);
  assert.equal(other.status, 409);
  assert.equal((await json(other)).error, "pending_order_exists");
  const orders = await env.DB.prepare("SELECT * FROM orders").bind().all();
  assert.equal(orders.results.length, 1);
});

test("atomicity (task 2): CONCURRENT duplicate webhook delivery -> exactly ONE payment, ONE enrolment", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "race@example.com" });
  await createPaidOrder(env, { traineeId: trainee.id, email: "race@example.com" }, authHeaders(token));
  const payload = paidPayload();
  const [r1, r2] = await Promise.all([
    handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: payload }), env, programs),
    handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 200]);
  const bodies = [await json(r1), await json(r2)].map((b) => b.status).sort();
  assert.ok(bodies.includes("paid") && bodies.includes("duplicate"), `one paid, one duplicate — got ${JSON.stringify(bodies)}`);
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 1, "exactly one payment row");
  const enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1, "exactly one enrolment — no doubled entitlement");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  assert.equal(order.status, "paid");
});

test("atomicity (task 2): CONCURRENT duplicate webhook WITH the same event id -> one paid, one 409", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const payload = paidPayload({ eventId: "evt-race-1" });
  const [r1, r2] = await Promise.all([
    handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: payload }), env, programs),
    handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload({ eventId: "evt-race-1" }) }), env, programs),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const payments = await env.DB.prepare("SELECT * FROM payments").bind().all();
  assert.equal(payments.results.length, 1);
});

test("atomicity (task 2): a failing batch applies NOTHING (all-or-nothing)", async () => {
  const env = makeEnv();
  // Seed one trainee, then a batch whose second insert violates the
  // UNIQUE email constraint: the first insert must be rolled back too.
  await env.DB.prepare(
    "INSERT INTO trainees (id, name, phone, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind("t-1", "A", "+966500000001", "a@example.com", "hash", new Date().toISOString(), new Date().toISOString()).run();
  await assert.rejects(
    dbBatch(env.DB, [
      insertStatement("trainees", { id: "t-2", name: "B", phone: "+966500000002", email: "b@example.com", password_hash: "hash", created_at: "x", updated_at: "x" }),
      insertStatement("trainees", { id: "t-3", name: "C", phone: "+966500000003", email: "a@example.com", password_hash: "hash", created_at: "x", updated_at: "x" }),
    ]),
    /UNIQUE constraint failed/,
  );
  const rows = await env.DB.prepare("SELECT * FROM trainees").bind().all();
  assert.equal(rows.results.length, 1, "the first insert was rolled back with the batch");
  assert.equal(rows.results[0].email, "a@example.com");
});
