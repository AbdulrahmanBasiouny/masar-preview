import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  handleAuthForgot, handleAuthLogin, handleAuthMe, handleAuthRegister, handleAuthReset,
} from "../src/auth.js";
import { makeAuthedUser, makeEnv, req, json } from "./helpers.js";

const profile = { name: "Test User", phone: "+966501234567", email: "user@example.com", password: "correct-horse-battery" };

test("auth: register returns 201 with profile and never the hash", async () => {
  const env = makeEnv();
  const res = await handleAuthRegister(req("/api/auth/register", { method: "POST", body: profile }), env);
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.equal(data.trainee.email, "user@example.com");
  assert.equal(data.trainee.password_hash, undefined);
  const stored = await env.DB.prepare("SELECT * FROM trainees WHERE email = ?").bind("user@example.com").first();
  assert.match(stored.password_hash, /^pbkdf2\$600000\$/);
});

test("auth: duplicate email -> 409", async () => {
  const env = makeEnv();
  await handleAuthRegister(req("/api/auth/register", { method: "POST", body: profile }), env);
  const res = await handleAuthRegister(req("/api/auth/register", { method: "POST", body: profile }), env);
  assert.equal(res.status, 409);
});

test("auth: login success returns a signed token; me returns the profile without a hash", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  assert.ok(token.includes("."));
  const me = await handleAuthMe(req("/api/auth/me", { headers: { authorization: `Bearer ${token}` } }), env);
  assert.equal(me.status, 200);
  const data = await json(me);
  assert.equal(data.trainee.id, trainee.id);
  assert.equal(data.trainee.password_hash, undefined);
});

test("auth: wrong password -> 401; unknown email -> 401", async () => {
  const env = makeEnv();
  await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const wrong = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: profile.email, password: "wrong-password" } }), env);
  assert.equal(wrong.status, 401);
  const unknown = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: "nobody@example.com", password: "x".repeat(10) } }), env);
  assert.equal(unknown.status, 401);
});

test("auth: me with a bad / forged token -> 401", async () => {
  const env = makeEnv();
  const { token } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  // Tamper with the session id part: the HMAC will no longer match.
  const forged = `AAAA${token.slice(4)}`;
  const res = await handleAuthMe(req("/api/auth/me", { headers: { authorization: `Bearer ${forged}` } }), env);
  assert.equal(res.status, 401);
  const noToken = await handleAuthMe(req("/api/auth/me"), env);
  assert.equal(noToken.status, 401);
});

test("auth: forgot returns 200 generically for existing and unknown emails", async () => {
  const env = makeEnv();
  await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const existing = await handleAuthForgot(req("/api/auth/forgot", { method: "POST", body: { email: profile.email } }), env);
  assert.equal(existing.status, 200);
  const existingData = await json(existing);
  assert.match(existingData.message, /If an account exists/);
  const unknown = await handleAuthForgot(req("/api/auth/forgot", { method: "POST", body: { email: "nobody@example.com" } }), env);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await json(unknown), existingData);
  // A reset-token row was stored (hash only) for the existing user.
  const rows = await env.DB.prepare("SELECT * FROM reset_tokens").bind().all();
  assert.equal(rows.results.length, 1);
});

test("auth: reset with a valid token changes the password and invalidates old sessions", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  // Insert a reset token the test knows (hash of a known token string).
  const knownToken = "test-reset-token-123";
  const tokenHash = createHash("sha256").update(knownToken).digest("hex");
  await env.DB.prepare(
    "INSERT INTO reset_tokens (id, trainee_id, token_hash, expires_at, used, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind("rt-1", trainee.id, tokenHash, new Date(Date.now() + 3600_000).toISOString(), 0, new Date().toISOString()).run();
  const res = await handleAuthReset(
    req("/api/auth/reset", { method: "POST", body: { token: knownToken, newPassword: "new-strong-password" } }), env);
  assert.equal(res.status, 200);
  // Old session is now invalid (revoked by the reset).
  const me = await handleAuthMe(req("/api/auth/me", { headers: { authorization: `Bearer ${token}` } }), env);
  assert.equal(me.status, 401);
  // New password works.
  const login = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: profile.email, password: "new-strong-password" } }), env);
  assert.equal(login.status, 200);
  // Token is single-use.
  const again = await handleAuthReset(
    req("/api/auth/reset", { method: "POST", body: { token: knownToken, newPassword: "another-password-1" } }), env);
  assert.equal(again.status, 400);
});

test("auth: reset with a bad token fails", async () => {
  const env = makeEnv();
  await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const res = await handleAuthReset(
    req("/api/auth/reset", { method: "POST", body: { token: "no-such-token", newPassword: "new-strong-password" } }), env);
  assert.equal(res.status, 400);
});

test("auth: reset with an expired token fails", async () => {
  const env = makeEnv();
  const { trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const tokenHash = createHash("sha256").update("expired-token").digest("hex");
  await env.DB.prepare(
    "INSERT INTO reset_tokens (id, trainee_id, token_hash, expires_at, used, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).bind("rt-2", trainee.id, tokenHash, new Date(Date.now() - 1000).toISOString(), 0, new Date().toISOString()).run();
  const res = await handleAuthReset(
    req("/api/auth/reset", { method: "POST", body: { token: "expired-token", newPassword: "new-strong-password" } }), env);
  assert.equal(res.status, 400);
});

test("auth (Qwen e): expired session -> 401 on /api/auth/me", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  // Expire the session row directly.
  const sessionId = Buffer.from(token.split(".")[0], "base64url").toString("utf8");
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - 1000).toISOString(), sessionId).run();
  const me = await handleAuthMe(req("/api/auth/me", { headers: { authorization: `Bearer ${token}` } }), env);
  assert.equal(me.status, 401);
  void trainee;
});

test("auth (Qwen e): revoked session (deleted row) -> 401", async () => {
  const env = makeEnv();
  const { token } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const sessionId = Buffer.from(token.split(".")[0], "base64url").toString("utf8");
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(sessionId).run();
  const me = await handleAuthMe(req("/api/auth/me", { headers: { authorization: `Bearer ${token}` } }), env);
  assert.equal(me.status, 401);
});
