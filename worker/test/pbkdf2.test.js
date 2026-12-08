import test from "node:test";
import assert from "node:assert/strict";
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { handleAuthLogin, handleAuthRegister } from "../src/auth.js";
import { makeEnv, req, json } from "./helpers.js";

function legacyHash(password, iterations = 100000) {
  const salt = randomBytes(16);
  const hash = pbkdf2Sync(password, salt, iterations, 32, "sha256");
  return `pbkdf2$${iterations}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

test("pbkdf2: a NEW password hashes at 600,000 iterations", async () => {
  const env = makeEnv();
  const res = await handleAuthRegister(
    req("/api/auth/register", { method: "POST", body: { name: "Test User", phone: "+966501234567", email: "new@example.com", password: "correct-horse-battery" } }),
    env,
  );
  assert.equal(res.status, 201);
  const stored = await env.DB.prepare("SELECT * FROM trainees WHERE email = ?").bind("new@example.com").first();
  assert.match(stored.password_hash, /^pbkdf2\$600000\$/);
});

test("pbkdf2: an account hashed at 100,000 (legacy) still logs in — and is upgraded to 600,000 on login", async () => {
  const env = makeEnv();
  const password = "correct-horse-battery";
  // Insert the trainee directly with a 100k hash, exactly as the old
  // code stored it (no handler involved, so no new-hash path runs).
  await env.DB.prepare(
    "INSERT INTO trainees (id, name, phone, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind("legacy-1", "Legacy User", "+966501234567", "legacy@example.com", legacyHash(password, 100000), new Date().toISOString(), new Date().toISOString()).run();
  const storedBefore = await env.DB.prepare("SELECT * FROM trainees WHERE email = ?").bind("legacy@example.com").first();
  assert.match(storedBefore.password_hash, /^pbkdf2\$100000\$/);

  const login = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: "legacy@example.com", password } }),
    env,
  );
  assert.equal(login.status, 200, await login.clone().text());
  assert.ok((await json(login)).token);

  // Opportunistic upgrade: the stored hash is now 600k, and the new
  // hash still verifies (log in again with the same password).
  const storedAfter = await env.DB.prepare("SELECT * FROM trainees WHERE email = ?").bind("legacy@example.com").first();
  assert.match(storedAfter.password_hash, /^pbkdf2\$600000\$/);
  const again = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: "legacy@example.com", password } }),
    env,
  );
  assert.equal(again.status, 200);
});

test("pbkdf2: a legacy 100k hash with a WRONG password still fails (no upgrade, no login)", async () => {
  const env = makeEnv();
  await env.DB.prepare(
    "INSERT INTO trainees (id, name, phone, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind("legacy-2", "Legacy User", "+966501234567", "legacy2@example.com", legacyHash("correct-horse-battery", 100000), new Date().toISOString(), new Date().toISOString()).run();
  const login = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: "legacy2@example.com", password: "wrong-password" } }),
    env,
  );
  assert.equal(login.status, 401);
  const stored = await env.DB.prepare("SELECT * FROM trainees WHERE email = ?").bind("legacy2@example.com").first();
  assert.match(stored.password_hash, /^pbkdf2\$100000\$/, "a failed login must not rewrite the hash");
});
