import test from "node:test";
import assert from "node:assert/strict";
import { handleRefund } from "../src/refunds.js";
import { handlePayWebhook } from "../src/pay.js";
import { handleAuthLogin, handleAuthRegister } from "../src/auth.js";
import { isEntitled } from "../src/entitlements.js";
import {
  adminHeaders, authHeaders, createPaidOrder, makeAuthedUser, makeEnv,
  paidPayload, programs, req, json,
} from "./helpers.js";

async function paidOrderWithTrainee(env, email) {
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email });
  const { data, order } = await createPaidOrder(env, { traineeId: trainee.id, email }, authHeaders(token));
  const wh = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs);
  assert.equal(wh.status, 200);
  return { token, trainee, orderId: data.orderId, order };
}

async function refund(env, body, headers = adminHeaders()) {
  return handleRefund(req("/api/admin/refund", { method: "POST", body, headers }), env);
}

test("refund: FULL refund records the refund, reverses the entitlement, and audit-logs it", async () => {
  const env = makeEnv();
  const { trainee, orderId } = await paidOrderWithTrainee(env, "refund@example.com");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true, "entitled before the refund");
  const res = await refund(env, { orderId, reason: "customer request — Fawaterk refund RF-1" });
  assert.equal(res.status, 200, await res.clone().text());
  const data = await json(res);
  assert.equal(data.status, "refunded");
  assert.equal(data.amountSar, 230);
  assert.equal(data.entitlementRevoked, true);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first();
  assert.equal(order.status, "refunded");
  const payment = await env.DB.prepare("SELECT * FROM payments WHERE order_id = ?").bind(orderId).first();
  assert.equal(payment.status, "refunded");
  const enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1);
  assert.equal(enr.results[0].status, "revoked");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false, "no longer entitled after a full refund");
  const refunds = await env.DB.prepare("SELECT * FROM refunds WHERE order_id = ?").bind(orderId).all();
  assert.equal(refunds.results.length, 1);
  assert.equal(refunds.results[0].reason, "customer request — Fawaterk refund RF-1");
  const audit = await env.DB.prepare("SELECT * FROM audit_log WHERE order_id = ?").bind(orderId).all();
  const actions = audit.results.map((r) => r.action).sort();
  assert.deepEqual(actions, ["refund.created", "refund.entitlement_revoked"]);
});

test("refund: PARTIAL refund keeps the entitlement; a second partial completing the total DOES revoke it", async () => {
  const env = makeEnv();
  const { trainee, orderId } = await paidOrderWithTrainee(env, "partial@example.com");
  const first = await refund(env, { orderId, amountSar: 100, reason: "goodwill partial" });
  assert.equal(first.status, 200);
  assert.equal((await json(first)).status, "partially_refunded");
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(orderId).first();
  assert.equal(order.status, "paid", "order stays paid after a partial refund");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true, "entitlement kept after a partial refund");
  const payment = await env.DB.prepare("SELECT * FROM payments WHERE order_id = ?").bind(orderId).first();
  assert.equal(payment.status, "partially_refunded");
  const second = await refund(env, { orderId, amountSar: 130, reason: "remainder" });
  assert.equal(second.status, 200);
  const secondData = await json(second);
  assert.equal(secondData.status, "refunded");
  assert.equal(secondData.refundedTotalSar, 230);
  assert.equal(secondData.entitlementRevoked, true);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false);
});

test("refund: amounts can never exceed the order total (single or cumulative)", async () => {
  const env = makeEnv();
  const { orderId } = await paidOrderWithTrainee(env, "exceed@example.com");
  const tooBig = await refund(env, { orderId, amountSar: 231 });
  assert.equal(tooBig.status, 400);
  assert.equal((await json(tooBig)).error, "amount_exceeds_order");
  const part = await refund(env, { orderId, amountSar: 200 });
  assert.equal(part.status, 200);
  const over = await refund(env, { orderId, amountSar: 100 });
  assert.equal(over.status, 400, "200 + 100 exceeds the 230 order total");
  const exact = await refund(env, { orderId, amountSar: 30 });
  assert.equal(exact.status, 200, "200 + 30 completes the total exactly");
});

test("refund: a fully-refunded order cannot be refunded again (409 already_refunded)", async () => {
  const env = makeEnv();
  const { orderId } = await paidOrderWithTrainee(env, "twice@example.com");
  assert.equal((await refund(env, { orderId })).status, 200);
  const again = await refund(env, { orderId });
  assert.equal(again.status, 409);
  assert.equal((await json(again)).error, "already_refunded");
  const refunds = await env.DB.prepare("SELECT * FROM refunds WHERE order_id = ?").bind(orderId).all();
  assert.equal(refunds.results.length, 1);
});

test("refund: only a PAID order can be refunded — pending / failed / free -> 409", async () => {
  const env = makeEnv();
  const { order } = await createPaidOrder(env); // pending, never paid
  const pending = await refund(env, { orderId: order.id });
  assert.equal(pending.status, 409);
  assert.equal((await json(pending)).error, "order_not_paid");
  const failed = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload({ status: "failed" }) }), env, programs);
  assert.equal(failed.status, 200);
  const failedRefund = await refund(env, { orderId: order.id });
  assert.equal(failedRefund.status, 409);
});

test("refund: unknown order -> 404; bad body -> 400; auth — no/wrong secret -> 401, unconfigured -> 503", async () => {
  const env = makeEnv();
  const missing = await refund(env, { orderId: "no-such-order" });
  assert.equal(missing.status, 404);
  const badAmount = await refund(env, { orderId: "x", amountSar: -5 });
  assert.equal(badAmount.status, 400);
  const badType = await refund(env, { orderId: "x", amountSar: "230" });
  assert.equal(badType.status, 400, "a string amount is rejected — strict schema");
  const { orderId } = await paidOrderWithTrainee(env, "auth@example.com");
  assert.equal((await refund(env, { orderId }, {})).status, 401);
  assert.equal((await refund(env, { orderId }, adminHeaders("wrong-secret"))).status, 401);
  const unconfigured = makeEnv();
  unconfigured.ADMIN_SECRET = "";
  const res = await handleRefund(
    req("/api/admin/refund", { method: "POST", body: { orderId }, headers: adminHeaders() }),
    unconfigured,
  );
  assert.equal(res.status, 503);
});
