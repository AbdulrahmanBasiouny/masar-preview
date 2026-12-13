// CRM outbox: lead/registration retained in D1 first, queued durably,
// forwarded best-effort, failures visible + retryable, never reported
// as CRM success. Fake data + fake fetch only.
import test from "node:test";
import assert from "node:assert/strict";
import { handleLead, handleRegister } from "../src/register.js";
import { handleCrmRetry } from "../src/crm-outbox.js";
import { makeEnv, programs, req, json, adminHeaders } from "./helpers.js";

const leadBody = {
  name: "Fake Inquirer", phone: "+966501234567", email: "fake@example.com",
  programSlug: "pmp", source: "contact", notes: "fake inquiry message",
};
const regBody = {
  name: "Fake Trainee", phone: "+966501234567", email: "fake2@example.com",
  programSlug: "pmp", mode: "live", plan: "install",
};

async function rows(env, table) {
  return (await env.DB.prepare(`SELECT * FROM ${table}`).bind().all()).results;
}

test("outbox: unconfigured lead is retained + queued pending, crmForward honest", async () => {
  const env = makeEnv();
  const res = await handleLead(req("/api/lead", { method: "POST", body: leadBody }), env, programs);
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.equal(data.crmForward, "not-connected");
  const leads = await rows(env, "leads");
  assert.equal(leads.length, 1);
  assert.equal(leads[0].reference, data.reference);
  assert.equal(leads[0].crm_forward, "not-connected");
  const outbox = await rows(env, "crm_outbox");
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].status, "pending");
  assert.equal(outbox[0].attempts, 0);
  assert.equal(outbox[0].last_error, "not-connected");
  assert.equal(outbox[0].kind, "contact");
  assert.equal(JSON.parse(outbox[0].payload_json).reference, data.reference);
});

test("outbox: configured success marks sent + mirrors crm_forward", async () => {
  const seen = [];
  const env = makeEnv({
    CRM_IMPORT_URL: "https://crm.example/import/website",
    CRM_SHARED_SECRET: "test-secret-value",
    __fetch: async (url, opts) => {
      seen.push({ url, opts });
      return { ok: true, status: 200, json: async () => ({ ok: true, crmId: 7, duplicate: false }) };
    },
  });
  const res = await handleLead(req("/api/lead", { method: "POST", body: leadBody }), env, programs);
  const data = await json(res);
  assert.equal(data.crmForward, "sent");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].opts.headers["idempotency-key"], `reg:${data.reference}`);
  const body = JSON.parse(seen[0].opts.body);
  assert.equal(body.type, "registration");
  assert.equal(body.payload.kind, "contact");
  assert.equal(body.payload.amountSar, null);
  const outbox = await rows(env, "crm_outbox");
  assert.equal(outbox[0].status, "sent");
  assert.equal(outbox[0].attempts, 1);
  assert.equal(outbox[0].crm_id, "7");
  assert.ok(outbox[0].sent_at);
  assert.equal((await rows(env, "leads"))[0].crm_forward, "sent");
});

test("outbox: CRM unreachable/wrong-secret -> lead retained, failed, retry delivers once", async () => {
  let mode = "down";
  const env = makeEnv({
    CRM_IMPORT_URL: "https://crm.example/import/website",
    CRM_SHARED_SECRET: "test-secret-value",
    __fetch: async () => {
      if (mode === "down") throw new Error("ECONNREFUSED");
      if (mode === "wrong-secret") return { ok: false, status: 401, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ ok: true, crmId: 9, duplicate: false }) };
    },
  });
  const res = await handleLead(req("/api/lead", { method: "POST", body: leadBody }), env, programs);
  assert.equal(res.status, 201);
  assert.equal((await json(res)).crmForward, "failed");
  assert.equal((await rows(env, "leads")).length, 1);
  let outbox = await rows(env, "crm_outbox");
  assert.equal(outbox[0].status, "failed");
  assert.equal(outbox[0].attempts, 1);
  assert.equal(outbox[0].last_error, "network_error");

  // Retry while still failing (wrong secret): stays failed, attempts grow.
  mode = "wrong-secret";
  let retry = await handleCrmRetry(req("/api/admin/crm-retry", { method: "POST", body: {}, headers: adminHeaders() }), env);
  assert.equal(retry.status, 200);
  assert.deepEqual(await json(retry), {
    attempted: 1, sent: 0, failed: 1, notConnected: 0,
    remaining: { pending: 0, failed: 1 },
  });
  outbox = await rows(env, "crm_outbox");
  assert.equal(outbox[0].attempts, 2);
  assert.equal(outbox[0].last_error, "crm_error:401");

  // CRM fixed: retry delivers; a second retry attempts nothing.
  mode = "up";
  retry = await handleCrmRetry(req("/api/admin/crm-retry", { method: "POST", body: {}, headers: adminHeaders() }), env);
  assert.deepEqual(await json(retry), {
    attempted: 1, sent: 1, failed: 0, notConnected: 0,
    remaining: { pending: 0, failed: 0 },
  });
  outbox = await rows(env, "crm_outbox");
  assert.equal(outbox[0].status, "sent");
  assert.equal(outbox[0].attempts, 3);
  retry = await handleCrmRetry(req("/api/admin/crm-retry", { method: "POST", body: {}, headers: adminHeaders() }), env);
  assert.equal((await json(retry)).attempted, 0);
});

test("outbox: retry endpoint is admin-gated", async () => {
  const env = makeEnv();
  const noAuth = await handleCrmRetry(req("/api/admin/crm-retry", { method: "POST", body: {} }), env);
  assert.equal(noAuth.status, 401);
  const noSecret = await handleCrmRetry(
    req("/api/admin/crm-retry", { method: "POST", body: {}, headers: adminHeaders() }),
    makeEnv({ ADMIN_SECRET: undefined }),
  );
  assert.equal(noSecret.status, 503);
});

test("outbox: registration queued once across reuse; sent state reported", async () => {
  let calls = 0;
  const env = makeEnv({
    CRM_IMPORT_URL: "https://crm.example/import/website",
    CRM_SHARED_SECRET: "test-secret-value",
    __fetch: async () => {
      calls++;
      return { ok: true, status: 200, json: async () => ({ ok: true, crmId: 3, duplicate: calls > 1 }) };
    },
  });
  const first = await json(await handleRegister(req("/api/register", { method: "POST", body: regBody }), env, programs));
  assert.equal(first.crmForward, "sent");
  const second = await json(await handleRegister(req("/api/register", { method: "POST", body: regBody }), env, programs));
  assert.equal(second.reused, true);
  assert.equal(second.crmForward, "sent");
  assert.equal(calls, 1); // already-sent rows are never re-forwarded
  assert.equal((await rows(env, "crm_outbox")).length, 1);
  assert.equal((await rows(env, "registrations"))[0].crm_forward, "sent");
});

test("outbox: unconfigured registration stays not-connected + pending (no silent loss)", async () => {
  const env = makeEnv();
  const data = await json(await handleRegister(req("/api/register", { method: "POST", body: regBody }), env, programs));
  assert.equal(data.crmForward, "not-connected");
  const outbox = await rows(env, "crm_outbox");
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].status, "pending");
  assert.equal(outbox[0].kind, "registration");
  // Retry while still unconfigured: honest notConnected, attempts untouched.
  const retry = await handleCrmRetry(req("/api/admin/crm-retry", { method: "POST", body: {}, headers: adminHeaders() }), env);
  const counts = await json(retry);
  assert.equal(counts.notConnected, 1);
  assert.equal(counts.remaining.pending, 1);
  assert.equal((await rows(env, "crm_outbox"))[0].attempts, 0);
});
