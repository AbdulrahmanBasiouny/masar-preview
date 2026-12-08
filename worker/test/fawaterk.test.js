import test from "node:test";
import assert from "node:assert/strict";
import { handlePayWebhook } from "../src/pay.js";
import { extractWebhookTimestamp, isWebhookTimestampFresh } from "../src/fawaterk.js";
import { createPaidOrder, makeEnv, paidPayload, programs, req, json } from "./helpers.js";

const nowSec = () => Math.floor(Date.now() / 1000);
const nowMs = () => Date.now();

async function webhookWith(env, payload, headers = {}) {
  return handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: payload, headers }), env, programs);
}

async function orderStatus(env) {
  const order = await env.DB.prepare("SELECT * FROM orders WHERE fawaterk_invoice_id = ?").bind("INV-100").first();
  return order ? order.status : null;
}

// ---- Header variants: 3 headers x fresh/stale ---------------------------

for (const header of ["x-fawaterk-timestamp", "x-timestamp", "x-webhook-timestamp"]) {
  test(`fawaterk timestamp: fresh ${header} header (seconds) -> webhook accepted`, async () => {
    const env = makeEnv();
    await createPaidOrder(env);
    const res = await webhookWith(env, paidPayload(), { [header]: String(nowSec()) });
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(await orderStatus(env), "paid");
  });

  test(`fawaterk timestamp: stale ${header} header (10 min old) -> 401 stale_webhook, order untouched`, async () => {
    const env = makeEnv();
    await createPaidOrder(env);
    const res = await webhookWith(env, paidPayload(), { [header]: String(nowSec() - 600) });
    assert.equal(res.status, 401);
    assert.equal((await json(res)).error, "stale_webhook");
    assert.equal(await orderStatus(env), "pending");
  });
}

// ---- Payload variants: 6 keys x fresh/stale -----------------------------

const payloadVariants = [
  ["timestamp", nowSec()], // numeric seconds
  ["eventTimestamp", nowMs()], // numeric milliseconds
  ["created_at", new Date().toISOString()], // ISO string
  ["createdAt", nowSec()], // numeric seconds
  ["time", nowMs()], // numeric milliseconds
  ["eventTime", new Date().toISOString()], // ISO string
];

for (const [key, freshValue] of payloadVariants) {
  test(`fawaterk timestamp: fresh payload.${key} -> webhook accepted`, async () => {
    const env = makeEnv();
    await createPaidOrder(env);
    const res = await webhookWith(env, paidPayload({ [key]: freshValue }));
    assert.equal(res.status, 200, await res.clone().text());
    assert.equal(await orderStatus(env), "paid");
  });

  test(`fawaterk timestamp: stale payload.${key} (10 min old) -> 401, order untouched`, async () => {
    const env = makeEnv();
    await createPaidOrder(env);
    const staleValue =
      typeof freshValue === "number"
        ? freshValue < 1e12 ? nowSec() - 600 : nowMs() - 600_000
        : new Date(Date.now() - 600_000).toISOString();
    const res = await webhookWith(env, paidPayload({ [key]: staleValue }));
    assert.equal(res.status, 401);
    assert.equal((await json(res)).error, "stale_webhook");
    assert.equal(await orderStatus(env), "pending");
  });
}

// ---- No timestamp, boundary, future, garbage, precedence ----------------

test("fawaterk timestamp: NO timestamp anywhere -> freshness check skipped, webhook accepted", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const res = await webhookWith(env, paidPayload());
  assert.equal(res.status, 200);
  assert.equal(await orderStatus(env), "paid");
});

test("fawaterk timestamp: 4m59s old -> accepted; 5m01s old -> 401 (5-minute window)", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const ok = await webhookWith(env, paidPayload({ timestamp: nowSec() - 299 }));
  assert.equal(ok.status, 200);
  const env2 = makeEnv();
  await createPaidOrder(env2);
  const stale = await webhookWith(env2, paidPayload({ timestamp: nowSec() - 301 }));
  assert.equal(stale.status, 401);
  assert.equal((await json(stale)).error, "stale_webhook");
});

test("fawaterk timestamp: 60s in the FUTURE -> accepted (within window); 10 min in the future -> 401", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const near = await webhookWith(env, paidPayload({ timestamp: nowSec() + 60 }));
  assert.equal(near.status, 200);
  const env2 = makeEnv();
  await createPaidOrder(env2);
  const far = await webhookWith(env2, paidPayload({ timestamp: nowSec() + 600 }));
  assert.equal(far.status, 401);
  assert.equal((await json(far)).error, "stale_webhook");
});

test("fawaterk timestamp: unparseable timestamp value is treated as ABSENT (lenient, documented) -> accepted", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const res = await webhookWith(env, paidPayload({ timestamp: "not-a-date" }));
  assert.equal(res.status, 200, "garbage timestamp must not break a valid signed webhook");
  assert.equal(await orderStatus(env), "paid");
});

test("fawaterk timestamp: header wins over payload — stale header + fresh payload -> 401", async () => {
  const env = makeEnv();
  await createPaidOrder(env);
  const res = await webhookWith(env, paidPayload({ timestamp: nowSec() }), { "x-fawaterk-timestamp": String(nowSec() - 600) });
  assert.equal(res.status, 401);
  assert.equal((await json(res)).error, "stale_webhook");
  assert.equal(await orderStatus(env), "pending");
});

// ---- Unit-level: extractor + freshness -----------------------------------

test("fawaterk timestamp: extractWebhookTimestamp parses seconds / ms / numeric strings / ISO", async () => {
  const ms = Date.now();
  const headers = { get: () => null };
  assert.equal(extractWebhookTimestamp({ timestamp: Math.floor(ms / 1000) }, headers), Math.floor(ms / 1000) * 1000);
  assert.equal(extractWebhookTimestamp({ timestamp: ms }, headers), ms);
  assert.equal(extractWebhookTimestamp({ timestamp: String(Math.floor(ms / 1000)) }, headers), Math.floor(ms / 1000) * 1000);
  assert.equal(extractWebhookTimestamp({ created_at: new Date(ms).toISOString() }, headers), ms);
  assert.equal(extractWebhookTimestamp({}, headers), null);
  assert.equal(extractWebhookTimestamp({ timestamp: "garbage" }, headers), null);
  assert.equal(extractWebhookTimestamp({}, { get: (n) => (n === "x-timestamp" ? String(Math.floor(ms / 1000)) : null) }), Math.floor(ms / 1000) * 1000);
});

test("fawaterk timestamp: isWebhookTimestampFresh — null means 'cannot check, do not reject'", async () => {
  assert.equal(isWebhookTimestampFresh(null), true);
  assert.equal(isWebhookTimestampFresh(undefined), true);
  assert.equal(isWebhookTimestampFresh(Date.now()), true);
  assert.equal(isWebhookTimestampFresh(Date.now() - 5 * 60 * 1000 + 1000), true);
  assert.equal(isWebhookTimestampFresh(Date.now() - 5 * 60 * 1000 - 1000), false);
});
