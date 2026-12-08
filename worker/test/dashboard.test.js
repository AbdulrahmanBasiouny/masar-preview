import test from "node:test";
import assert from "node:assert/strict";
import {
  handleAuthLogin, handleAuthRegister, handleMeDashboard, handleMeEnrolments, handleMeOrders, handleMeRegistrations,
} from "../src/auth.js";
import { handleRegister } from "../src/register.js";
import { authHeaders, makeAuthedUser, makeEnv, programs, req, json } from "./helpers.js";

async function userWithRegistration(env, email) {
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email });
  const res = await handleRegister(
    req("/api/register", {
      method: "POST",
      body: { name: "Test User", phone: "+966501234567", email, programSlug: "pmp", mode: "live" },
      headers: authHeaders(token),
    }),
    env, programs,
  );
  assert.equal(res.status, 201);
  return { token, trainee, reference: (await json(res)).reference };
}

test("dashboard: authenticated trainee sees only their own data", async () => {
  const env = makeEnv();
  const a = await userWithRegistration(env, "a@example.com");
  const res = await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(a.token) }), env);
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.trainee.email, "a@example.com");
  assert.equal(data.registrations.length, 1);
  assert.equal(data.registrations[0].reference, a.reference);
  assert.deepEqual(data.orders, []);
  assert.deepEqual(data.enrolments, []);
});

test("dashboard (Qwen c): user A cannot read user B's data — separate dashboards", async () => {
  const env = makeEnv();
  const a = await userWithRegistration(env, "a@example.com");
  const b = await userWithRegistration(env, "b@example.com");
  const dashA = await json(await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(a.token) }), env));
  const dashB = await json(await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(b.token) }), env));
  assert.equal(dashA.registrations.length, 1);
  assert.equal(dashB.registrations.length, 1);
  assert.notEqual(dashA.registrations[0].reference, dashB.registrations[0].reference);
  assert.equal(dashA.trainee.email, "a@example.com");
  assert.equal(dashB.trainee.email, "b@example.com");
  // No endpoint accepts a client-supplied trainee id, so there is no way
  // for A to ask for B's rows: the /api/me/* endpoints take no id at all.
  const regsA = await json(await handleMeRegistrations(req("/api/me/registrations", { headers: authHeaders(a.token) }), env));
  assert.equal(regsA.registrations.length, 1);
  assert.equal(regsA.registrations[0].email, "a@example.com");
  const ordersB = await json(await handleMeOrders(req("/api/me/orders", { headers: authHeaders(b.token) }), env));
  assert.deepEqual(ordersB.orders, []);
  const enrA = await json(await handleMeEnrolments(req("/api/me/enrolments", { headers: authHeaders(a.token) }), env));
  assert.deepEqual(enrA.enrolments, []);
});

test("dashboard (Qwen c+e): unauthenticated and expired sessions -> 401 on all /api/me/* endpoints", async () => {
  const env = makeEnv();
  const { token } = await userWithRegistration(env, "a@example.com");
  for (const handler of [handleMeDashboard, handleMeRegistrations, handleMeOrders, handleMeEnrolments]) {
    const res = await handler(req("/api/me/dashboard"), env);
    assert.equal(res.status, 401);
    const bad = await handler(req("/api/me/dashboard", { headers: authHeaders("bad.token") }), env);
    assert.equal(bad.status, 401);
  }
  // Expire the session, then the dashboard must reject it too.
  const sessionId = Buffer.from(token.split(".")[0], "base64url").toString("utf8");
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - 1000).toISOString(), sessionId).run();
  const res = await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(token) }), env);
  assert.equal(res.status, 401);
});
