import test from "node:test";
import assert from "node:assert/strict";
import { isEntitled } from "../src/entitlements.js";
import { handlePayCreate } from "../src/pay.js";
import { handleRegister } from "../src/register.js";
import { handleAuthLogin, handleAuthRegister } from "../src/auth.js";
import { authHeaders, makeAuthedUser, makeEnv, programs, req, json } from "./helpers.js";

async function insertEnrolment(env, traineeId, programSlug, source, status = "active") {
  await env.DB.prepare(
    "INSERT INTO enrolments (id, trainee_id, program_slug, mode, source, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(`enr-${programSlug}-${source}`, traineeId, programSlug, "live", source, status, new Date().toISOString()).run();
}

test("entitlements: deny by default — unknown trainee, no row, wrong program", async () => {
  const env = makeEnv();
  assert.equal(await isEntitled(env.DB, "nobody", "pmp"), false);
  assert.equal(await isEntitled(env.DB, null, "pmp"), false);
  assert.equal(await isEntitled(env.DB, "t1", null), false);
  await insertEnrolment(env, "t1", "mba", "payment");
  assert.equal(await isEntitled(env.DB, "t1", "pmp"), false);
});

test("entitlements: allow after a paid enrolment; allow for a free enrolment", async () => {
  const env = makeEnv();
  await insertEnrolment(env, "t1", "pmp", "payment");
  assert.equal(await isEntitled(env.DB, "t1", "pmp"), true);
  await insertEnrolment(env, "t2", "risk-management-workshop", "free");
  assert.equal(await isEntitled(env.DB, "t2", "risk-management-workshop"), true);
});

test("entitlements: non-active status or other source is denied", async () => {
  const env = makeEnv();
  await insertEnrolment(env, "t1", "pmp", "payment", "revoked");
  assert.equal(await isEntitled(env.DB, "t1", "pmp"), false);
  await insertEnrolment(env, "t2", "pmp", "migration", "active");
  assert.equal(await isEntitled(env.DB, "t2", "pmp"), false, "migration source needs an explicit decision first (see MIGRATION_NOTES.md)");
});

test("entitlements: free-program REGISTER alone (no pay/create, no payment call) creates the active free enrolment", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "free-register@example.com" });
  assert.equal(await isEntitled(env.DB, trainee.id, "risk-management-workshop"), false, "denied before registering");
  const res = await handleRegister(
    req("/api/register", {
      method: "POST",
      body: { name: "Test User", phone: "+966501234567", email: "free-register@example.com", programSlug: "risk-management-workshop", mode: "live" },
      headers: authHeaders(token),
    }),
    env, programs,
  );
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.equal(data.status, "free");
  assert.equal(data.amountSar, 0);
  // No pay/create was called at all in this test — the register flow
  // alone must enrol the trainee (the approved Risk Workshop path).
  assert.equal(await isEntitled(env.DB, trainee.id, "risk-management-workshop"), true);
  const enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enr.results.length, 1);
  assert.equal(enr.results[0].source, "free");
  assert.equal(enr.results[0].status, "active");
  const orders = await env.DB.prepare("SELECT * FROM orders WHERE registration_id = ?").bind((await env.DB.prepare("SELECT * FROM registrations WHERE trainee_id = ?").bind(trainee.id).first()).id).all();
  assert.equal(orders.results.length, 0, "register alone creates no order and no payment of any kind");
});

test("entitlements: free-program pay/create creates an active free enrolment for an authed trainee", async () => {
  const env = makeEnv();
  env.FAWATERK_MOCK = "1";
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "free@example.com" });
  const res = await handlePayCreate(
    req("/api/pay/create", {
      method: "POST",
      body: { name: "Test User", phone: "+966501234567", email: "free@example.com", programSlug: "risk-management-workshop", mode: "live", traineeId: trainee.id },
      headers: authHeaders(token),
    }),
    env, programs,
  );
  assert.equal(res.status, 200);
  assert.equal(await isEntitled(env.DB, trainee.id, "risk-management-workshop"), true);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false);
});
