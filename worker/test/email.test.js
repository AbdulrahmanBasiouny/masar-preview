import test from "node:test";
import assert from "node:assert/strict";
import { handleAuthForgot, handleAuthRegister } from "../src/auth.js";
import { handleLead } from "../src/register.js";
import { emailConfigured, sendEmail } from "../src/email.js";
import { json, makeEnv, programs, req } from "./helpers.js";

function captureFetch(response = { ok: true, status: 200, json: async () => ({ id: "email_1" }) }) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) });
    return response;
  };
  fn.calls = calls;
  return fn;
}

const CONFIGURED = {
  RESEND_API_KEY: "test-resend-key",
  EMAIL_FROM: "Masar Academy <noreply@masar-academy.org>",
  SITE_BASE_URL: "https://masar-academy.org",
};

test("email: not configured is an honest no-op, never a send", async () => {
  assert.equal(emailConfigured({}), false);
  assert.equal(emailConfigured({ RESEND_API_KEY: "x" }), false);
  const fetchFn = captureFetch();
  const res = await sendEmail({}, { to: "a@example.com", subject: "s", text: "t" }, fetchFn);
  assert.deepEqual(res, { sent: false, reason: "not_configured" });
  assert.equal(fetchFn.calls.length, 0);
  const mock = await sendEmail({ ...CONFIGURED, EMAIL_MOCK: "1" }, { to: "a@example.com", subject: "s", text: "t" }, fetchFn);
  assert.deepEqual(mock, { sent: false, mock: true });
  assert.equal(fetchFn.calls.length, 0);
});

test("email: configured send posts to Resend with bearer key and sender", async () => {
  const fetchFn = captureFetch();
  const res = await sendEmail(CONFIGURED, { to: "a@example.com", subject: "مرحبًا", text: "نص" }, fetchFn);
  assert.deepEqual(res, { sent: true, id: "email_1" });
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].url, "https://api.resend.com/emails");
  assert.equal(fetchFn.calls[0].opts.headers.authorization, "Bearer test-resend-key");
  assert.equal(fetchFn.calls[0].body.from, CONFIGURED.EMAIL_FROM);
  assert.equal(fetchFn.calls[0].body.to, "a@example.com");
});

test("email: provider/network failure returns a result, never throws", async () => {
  const bad = captureFetch({ ok: false, status: 422, json: async () => ({}) });
  assert.deepEqual(
    await sendEmail(CONFIGURED, { to: "a@example.com", subject: "s", text: "t" }, bad),
    { sent: false, reason: "provider_error", status: 422 },
  );
  const boom = async () => { throw new Error("network down"); };
  assert.deepEqual(
    await sendEmail(CONFIGURED, { to: "a@example.com", subject: "s", text: "t" }, boom),
    { sent: false, reason: "network_error" },
  );
});

test("email: forgot-password sends reset link when configured, generic either way", async () => {
  const env = makeEnv(CONFIGURED);
  await handleAuthRegister(req("/api/auth/register", {
    method: "POST",
    body: { name: "Sara Ahmed", phone: "+966501234567", email: "sara@example.com", password: "password-123" },
  }), env);
  const fetchFn = captureFetch();
  env.__fetch = fetchFn;
  const res = await handleAuthForgot(req("/api/auth/forgot", {
    method: "POST", body: { email: "sara@example.com" },
  }), env);
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.match(data.message, /If an account exists/);
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].body.to, "sara@example.com");
  assert.match(fetchFn.calls[0].body.text, /forgot-password\.html\?token=/);
  // Unknown email: same generic response, no email sent (no existence leak).
  const res2 = await handleAuthForgot(req("/api/auth/forgot", {
    method: "POST", body: { email: "nobody@example.com" },
  }), env);
  assert.equal(res2.status, 200);
  assert.deepEqual(await json(res2), data);
  assert.equal(fetchFn.calls.length, 1);
});

test("email: forgot-password unconfigured still 200 generic, nothing sent", async () => {
  const env = makeEnv();
  await handleAuthRegister(req("/api/auth/register", {
    method: "POST",
    body: { name: "Sara Ahmed", phone: "+966501234567", email: "sara@example.com", password: "password-123" },
  }), env);
  const fetchFn = captureFetch();
  env.__fetch = fetchFn;
  const res = await handleAuthForgot(req("/api/auth/forgot", {
    method: "POST", body: { email: "sara@example.com" },
  }), env);
  assert.equal(res.status, 200);
  assert.equal(fetchFn.calls.length, 0);
});

test("email: lead notification sent to team when configured; lead still created once", async () => {
  const env = makeEnv({ ...CONFIGURED, LEAD_NOTIFY_EMAIL: "team@example.com" });
  const fetchFn = captureFetch();
  env.__fetch = fetchFn;
  const res = await handleLead(req("/api/lead", {
    method: "POST",
    body: {
      source: "contact", name: "Sara Ahmed", phone: "+966501234567",
      email: "sara@example.com", programSlug: "pmp", notes: "استفسار عن PMP",
    },
    headers: { "cf-connecting-ip": "203.0.113.7" },
  }), env, programs);
  assert.equal(res.status, 201);
  assert.equal(fetchFn.calls.length, 1);
  assert.equal(fetchFn.calls[0].body.to, "team@example.com");
  assert.match(fetchFn.calls[0].body.subject, /استفسار تواصل جديد/);
  const rows = await env.DB.prepare("SELECT * FROM leads").bind().all();
  assert.equal(rows.results.length, 1);
});

test("email: lead without notification config still 201, nothing sent", async () => {
  const env = makeEnv(CONFIGURED); // no LEAD_NOTIFY_EMAIL
  const fetchFn = captureFetch();
  env.__fetch = fetchFn;
  const res = await handleLead(req("/api/lead", {
    method: "POST",
    body: { name: "Sara Ahmed", phone: "+966501234567", email: "sara@example.com", programSlug: "grcp" },
    headers: { "cf-connecting-ip": "203.0.113.7" },
  }), env, programs);
  assert.equal(res.status, 201);
  assert.equal(fetchFn.calls.length, 0);
});
