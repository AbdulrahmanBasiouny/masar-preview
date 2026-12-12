import test from "node:test";
import assert from "node:assert/strict";
import { handleAuthLogin, handleAuthMe, handleAuthRegister, handleMeProfileUpdate } from "../src/auth.js";
import { authHeaders, json, makeAuthedUser, makeEnv, req } from "./helpers.js";

async function setup(email = "profile@example.com") {
  const env = makeEnv();
  const { trainee, token } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email });
  return { env, trainee, token };
}

function update(env, token, body) {
  return handleMeProfileUpdate(
    req("/api/me/profile", { method: "POST", body, headers: token ? authHeaders(token) : {} }),
    env,
  );
}

test("profile: valid name+phone update persists and /me reflects it", async () => {
  const { env, trainee, token } = await setup();
  const res = await update(env, token, { name: "Sara Ahmed Updated", phone: "+966557654321" });
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.trainee.id, trainee.id);
  assert.equal(data.trainee.name, "Sara Ahmed Updated");
  assert.equal(data.trainee.phone, "+966557654321");
  assert.equal(data.trainee.email, "profile@example.com");
  const stored = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(trainee.id).first();
  assert.equal(stored.name, "Sara Ahmed Updated");
  assert.equal(stored.phone, "+966557654321");
  const me = await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token) }), env);
  assert.equal((await json(me)).trainee.name, "Sara Ahmed Updated");
});

test("profile: partial name-only update leaves phone unchanged", async () => {
  const { env, trainee, token } = await setup();
  const res = await update(env, token, { name: "Only Name Changed" });
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.trainee.name, "Only Name Changed");
  assert.equal(data.trainee.phone, "+966501234567");
});

test("profile: partial phone-only update leaves name unchanged", async () => {
  const { env, trainee, token } = await setup();
  const res = await update(env, token, { phone: "0557654321" });
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.trainee.name, "Test User");
  assert.equal(data.trainee.phone, "0557654321");
});

test("profile: no token -> 401, nothing changes", async () => {
  const { env, trainee } = await setup();
  const res = await update(env, null, { name: "Should Not Save" });
  assert.equal(res.status, 401);
  const stored = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(trainee.id).first();
  assert.equal(stored.name, "Test User");
});

test("profile: forged token -> 401", async () => {
  const { env } = await setup();
  const res = await update(env, "forged.token.value", { name: "Should Not Save" });
  assert.equal(res.status, 401);
});

test("profile: invalid name -> 400 (too short and non-string)", async () => {
  const { env, token } = await setup();
  const short = await update(env, token, { name: "S" });
  assert.equal(short.status, 400);
  assert.ok((await json(short)).errors.some((e) => e.field === "name"));
  const wrongType = await update(env, token, { name: 12345 });
  assert.equal(wrongType.status, 400);
  assert.ok((await json(wrongType)).errors.some((e) => e.field === "name"));
});

test("profile: invalid phone -> 400 (too few digits and non-string)", async () => {
  const { env, token } = await setup();
  const short = await update(env, token, { phone: "12345" });
  assert.equal(short.status, 400);
  assert.ok((await json(short)).errors.some((e) => e.field === "phone"));
  const wrongType = await update(env, token, { phone: 966501234567 });
  assert.equal(wrongType.status, 400);
  assert.ok((await json(wrongType)).errors.some((e) => e.field === "phone"));
});

test("profile: empty body -> 400 nothing to update", async () => {
  const { env, token } = await setup();
  const res = await update(env, token, {});
  assert.equal(res.status, 400);
  assert.ok((await json(res)).errors.some((e) => e.field === "body"));
});

test("profile: email in body is ignored — login identity never changes here", async () => {
  const { env, trainee, token } = await setup();
  const res = await update(env, token, { name: "Name Still Updates", email: "attacker@example.com" });
  assert.equal(res.status, 200);
  const data = await json(res);
  assert.equal(data.trainee.name, "Name Still Updates");
  assert.equal(data.trainee.email, "profile@example.com");
  const stored = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(trainee.id).first();
  assert.equal(stored.email, "profile@example.com");
});

test("profile: IDOR — body id of another trainee is ignored, other record untouched", async () => {
  const env = makeEnv();
  const a = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "a@example.com" });
  const b = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "b@example.com" });
  const res = await update(env, a.token, { id: b.trainee.id, name: "A Updated Only" });
  assert.equal(res.status, 200);
  assert.equal((await json(res)).trainee.id, a.trainee.id);
  const storedB = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(b.trainee.id).first();
  assert.equal(storedB.name, "Test User");
  const storedA = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(a.trainee.id).first();
  assert.equal(storedA.name, "A Updated Only");
});

test("profile: password field in body is ignored — hash unchanged", async () => {
  const { env, trainee, token } = await setup();
  const before = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(trainee.id).first();
  const res = await update(env, token, { name: "Name Updates", password: "brand-new-password" });
  assert.equal(res.status, 200);
  const after = await env.DB.prepare("SELECT * FROM trainees WHERE id = ?").bind(trainee.id).first();
  assert.equal(after.password_hash, before.password_hash);
});
