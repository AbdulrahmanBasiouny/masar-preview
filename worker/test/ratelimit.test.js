import test from "node:test";
import assert from "node:assert/strict";
import { handleLead } from "../src/register.js";
import { handleAuthMe, handleAuthRegister } from "../src/auth.js";
import { checkLeadRateLimit, clientIp, leadRateLimitConfig } from "../src/ratelimit.js";
import { json, makeEnv, programs, req } from "./helpers.js";

function lead(env, { ip, email, slug = "grcp", source } = {}) {
  const body = { name: "Sara Ahmed", phone: "+966501234567", email, programSlug: slug };
  if (source) {
    body.source = source;
    body.notes = "رسالة استفسار";
  }
  const headers = ip ? { "cf-connecting-ip": ip } : {};
  return handleLead(req("/api/lead", { method: "POST", body, headers }), env, programs);
}

async function leadRows(env) {
  const res = await env.DB.prepare("SELECT * FROM leads").bind().all();
  return res.results.length;
}

test("ratelimit: normal customers under the limit are all accepted", async () => {
  const env = makeEnv();
  for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
    const res = await lead(env, { ip: "203.0.113.7", email });
    assert.equal(res.status, 201);
  }
  assert.equal(await leadRows(env), 3);
});

test("ratelimit: exceeding the IP limit -> 429 + Retry-After, no extra lead row", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_IP_MAX: "3" });
  for (const email of ["a@example.com", "b@example.com", "c@example.com"]) {
    assert.equal((await lead(env, { ip: "203.0.113.7", email })).status, 201);
  }
  const denied = await lead(env, { ip: "203.0.113.7", email: "d@example.com" });
  assert.equal(denied.status, 429);
  const data = await json(denied);
  assert.equal(data.error, "rate_limited");
  assert.match(data.detail, /too many requests/);
  const retryAfter = Number(denied.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 600);
  assert.equal(await leadRows(env), 3);
  // A different IP is a different bucket and still works.
  assert.equal((await lead(env, { ip: "203.0.113.8", email: "d@example.com" })).status, 201);
});

test("ratelimit: exceeding the email limit -> 429 even from different IPs", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_EMAIL_MAX: "2" });
  assert.equal((await lead(env, { ip: "203.0.113.1", email: "same@example.com" })).status, 201);
  assert.equal((await lead(env, { ip: "203.0.113.2", email: "same@example.com" })).status, 201);
  const denied = await lead(env, { ip: "203.0.113.3", email: "same@example.com" });
  assert.equal(denied.status, 429);
  assert.equal((await json(denied)).error, "rate_limited");
  assert.equal(await leadRows(env), 2);
});

test("ratelimit: window expiry resets the bucket (injected clock)", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_IP_MAX: "2", LEAD_RATE_LIMIT_IP_WINDOW_SEC: "60", LEAD_RATE_LIMIT_EMAIL_MAX: "100" });
  const t0 = 600_000_000; // nowSec 600000, aligned to the 60s window
  const args = { ip: "203.0.113.7", email: "a@example.com" };
  assert.equal((await checkLeadRateLimit(env, args, t0)).allowed, true);
  assert.equal((await checkLeadRateLimit(env, args, t0 + 1000)).allowed, true);
  const denied = await checkLeadRateLimit(env, args, t0 + 2000);
  assert.equal(denied.allowed, false);
  assert.equal(denied.limitedBy, "ip");
  assert.ok(denied.retryAfterSec > 0 && denied.retryAfterSec <= 60);
  // After the fixed window ends, the same bucket is allowed again.
  assert.equal((await checkLeadRateLimit(env, args, t0 + 61_000)).allowed, true);
});

test("ratelimit: concurrent requests — exactly the limit succeeds, rest 429", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_IP_MAX: "4", LEAD_RATE_LIMIT_EMAIL_MAX: "100" });
  const attempts = Array.from({ length: 10 }, (_, i) =>
    lead(env, { ip: "203.0.113.7", email: `user${i}@example.com` }),
  );
  const results = await Promise.all(attempts);
  const statuses = results.map((r) => r.status).sort();
  assert.deepEqual(statuses, [201, 201, 201, 201, 429, 429, 429, 429, 429, 429]);
  assert.equal(await leadRows(env), 4);
});

test("ratelimit: other routes are unaffected when the lead limit is hit", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_IP_MAX: "1" });
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "a@example.com" })).status, 201);
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "b@example.com" })).status, 429);
  const reg = await handleAuthRegister(
    req("/api/auth/register", {
      method: "POST",
      body: { name: "New Trainee", phone: "+966501234567", email: "new@example.com", password: "password-123" },
      headers: { "cf-connecting-ip": "203.0.113.7" },
    }),
    env,
  );
  assert.equal(reg.status, 201);
  const me = await handleAuthMe(req("/api/auth/me", { headers: { "cf-connecting-ip": "203.0.113.7" } }), env);
  assert.equal(me.status, 401);
});

test("ratelimit: validation failures do not consume quota", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_IP_MAX: "1", LEAD_RATE_LIMIT_EMAIL_MAX: "1" });
  for (let i = 0; i < 3; i++) {
    const bad = await handleLead(
      req("/api/lead", {
        method: "POST",
        body: { name: "Sara Ahmed", email: "a@example.com", programSlug: "grcp" }, // phone missing
        headers: { "cf-connecting-ip": "203.0.113.7" },
      }),
      env, programs,
    );
    assert.equal(bad.status, 400);
  }
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "a@example.com" })).status, 201);
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "a@example.com" })).status, 429);
});

test("ratelimit: TBD leads and contact inquiries share the same protection", async () => {
  const env = makeEnv({ LEAD_RATE_LIMIT_IP_MAX: "2", LEAD_RATE_LIMIT_EMAIL_MAX: "100" });
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "a@example.com", slug: "grcp" })).status, 201);
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "b@example.com", slug: "pmp", source: "contact" })).status, 201);
  assert.equal((await lead(env, { ip: "203.0.113.7", email: "c@example.com", slug: "pmp", source: "contact" })).status, 429);
});

test("ratelimit: config defaults, overrides, and invalid values fall back", () => {
  assert.deepEqual(leadRateLimitConfig({}), { ipMax: 10, ipWindowSec: 600, emailMax: 5, emailWindowSec: 3600 });
  assert.deepEqual(
    leadRateLimitConfig({ LEAD_RATE_LIMIT_IP_MAX: "3", LEAD_RATE_LIMIT_EMAIL_WINDOW_SEC: "120" }),
    { ipMax: 3, ipWindowSec: 600, emailMax: 5, emailWindowSec: 120 },
  );
  assert.deepEqual(
    leadRateLimitConfig({ LEAD_RATE_LIMIT_IP_MAX: "abc", LEAD_RATE_LIMIT_EMAIL_MAX: "0", LEAD_RATE_LIMIT_IP_WINDOW_SEC: "-5" }),
    { ipMax: 10, ipWindowSec: 600, emailMax: 5, emailWindowSec: 3600 },
  );
});

test("ratelimit: client IP precedence — cf-connecting-ip, then x-forwarded-for, then unknown", () => {
  const both = req("/api/lead", { method: "POST", headers: { "cf-connecting-ip": "203.0.113.7", "x-forwarded-for": "198.51.100.9, 10.0.0.1" } });
  assert.equal(clientIp(both), "203.0.113.7");
  const xffOnly = req("/api/lead", { method: "POST", headers: { "x-forwarded-for": "198.51.100.9, 10.0.0.1" } });
  assert.equal(clientIp(xffOnly), "198.51.100.9");
  assert.equal(clientIp(req("/api/lead", { method: "POST" })), "unknown");
});
