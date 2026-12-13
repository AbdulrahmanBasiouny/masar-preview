// auth.js — trainee auth.
// Passwords: WebCrypto PBKDF2-SHA256, random 16-byte salt, 600,000
// iterations (OWASP recommendation; raised from 100,000 on 2026-12-08),
// 32-byte key. Stored as:
//   pbkdf2$<iterations>$<salt-b64>$<hash-b64>
// The format is VERSIONED: verifyPassword reads the iteration count from
// the stored hash, so accounts hashed at 100,000 keep logging in after
// the raise — only NEW passwords hash at 600,000. (Proven by
// test/pbkdf2.test.js.)
// Sessions: server-side rows in D1 (no KV required), 7-day expiry enforced
// on every use. The token is NOT the session id alone — it is
//   base64url(sessionId) + "." + base64url(HMAC-SHA256(sessionId, SESSION_SECRET))
// so a client cannot forge or tamper with a session id. SESSION_SECRET
// comes ONLY from env; it is never in code.
// No endpoint here grants any entitlement (see entitlements.js).

import { dbAll, dbDelete, dbFirst, dbInsert, dbUpdate } from "./db.js";
import {
  base64urlDecode,
  base64urlEncode,
  errorResponse,
  hmacSha256,
  isoPlusMs,
  jsonResponse,
  nowIso,
  randomId,
  randomToken,
  sha256Hex,
  timingSafeCompare,
} from "./util.js";
import { validateAuthRegister, validateChangePassword, validateEmail, validateLogin, validateName, validatePassword, validatePhone, validateProfileUpdate } from "./validation.js";
import { sendPasswordResetEmail } from "./email.js";

const PBKDF2_ITERATIONS = 600000; // new passwords; old hashes verify at their stored count
const PBKDF2_KEY_LEN = 32; // bytes
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour

function publicProfile(trainee) {
  if (!trainee) return null;
  return { id: trainee.id, name: trainee.name, email: trainee.email, phone: trainee.phone };
}

async function hashPassword(password) {
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
    keyMaterial,
    PBKDF2_KEY_LEN * 8,
  );
  const saltB64 = Buffer.from(salt).toString("base64");
  const hashB64 = Buffer.from(bits).toString("base64");
  return `pbkdf2$${PBKDF2_ITERATIONS}$${saltB64}$${hashB64}`;
}

async function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = parseInt(parts[1], 10);
  const salt = Buffer.from(parts[2], "base64");
  const expected = Buffer.from(parts[3], "base64");
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    expected.length * 8,
  );
  return timingSafeCompare(Buffer.from(bits), expected);
}

async function createSessionToken(env, traineeId) {
  const sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret) throw Object.assign(new Error("SESSION_SECRET is not configured"), { status: 500 });
  const sessionId = randomId();
  const now = nowIso();
  await dbInsert(env.DB, "sessions", {
    id: sessionId,
    trainee_id: traineeId,
    expires_at: isoPlusMs(SESSION_TTL_MS),
    created_at: now,
  });
  const sig = await hmacSha256(sessionSecret, sessionId);
  return `${base64urlEncode(sessionId)}.${base64urlEncode(sig)}`;
}

/**
 * Verify a Bearer token. Returns { trainee, sessionId }, or null if the
 * token is missing, malformed, forged, revoked, or expired. Expiry is
 * enforced here on every use.
 */
export async function authenticateSession(request, env) {
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/.exec(header);
  if (!match) return null;
  const token = match[1].trim();
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  let sessionId;
  try {
    sessionId = base64urlDecode(parts[0]).toString("utf8");
  } catch {
    return null;
  }
  const sessionSecret = env.SESSION_SECRET;
  if (!sessionSecret) return null;
  const expectedSig = await hmacSha256(sessionSecret, sessionId);
  let providedSig;
  try {
    providedSig = base64urlDecode(parts[1]);
  } catch {
    return null;
  }
  if (!timingSafeCompare(providedSig, expectedSig)) return null;
  const session = await dbFirst(env.DB, "SELECT * FROM sessions WHERE id = ?", [sessionId]);
  if (!session) return null; // revoked / never existed
  if (!session.expires_at || Date.parse(session.expires_at) <= Date.now()) return null; // expired
  const trainee = await dbFirst(env.DB, "SELECT * FROM trainees WHERE id = ?", [session.trainee_id]);
  if (!trainee) return null;
  return { trainee, sessionId };
}

/** Verify a Bearer token. Returns the trainee row, or null. */
export async function authenticate(request, env) {
  const session = await authenticateSession(request, env);
  return session ? session.trainee : null;
}

/** Optional auth: no header -> null; present-but-invalid header -> throws 401. */
export async function optionalAuthenticate(request, env) {
  const header = request.headers.get("authorization") || "";
  if (!header) return null;
  const trainee = await authenticate(request, env);
  if (!trainee) {
    const err = new Error("invalid or expired session");
    err.status = 401;
    throw err;
  }
  return trainee;
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export async function handleAuthRegister(request, env) {
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateAuthRegister(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);
  const email = body.email.trim().toLowerCase();
  const existing = await dbFirst(env.DB, "SELECT * FROM trainees WHERE email = ?", [email]);
  if (existing) return errorResponse(409, "email_exists", "an account with this email already exists");
  const now = nowIso();
  const trainee = {
    id: randomId(),
    name: body.name.trim(),
    phone: body.phone.trim(),
    email,
    password_hash: await hashPassword(body.password),
    created_at: now,
    updated_at: now,
  };
  await dbInsert(env.DB, "trainees", trainee);
  return jsonResponse({ trainee: publicProfile(trainee) }, 201);
}

export async function handleAuthLogin(request, env) {
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateLogin(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);
  const trainee = await dbFirst(env.DB, "SELECT * FROM trainees WHERE email = ?", [body.email.trim().toLowerCase()]);
  if (!trainee || !(await verifyPassword(body.password, trainee.password_hash))) {
    return errorResponse(401, "invalid_credentials");
  }
  // Opportunistic upgrade: a hash stored at fewer iterations than the
  // current 600,000 (e.g. the old 100,000) is re-hashed at 600,000 now
  // that the password is proven. A failure here must never break login.
  const storedIterations = parseInt(String(trainee.password_hash || "").split("$")[1] || "0", 10);
  if (storedIterations && storedIterations < PBKDF2_ITERATIONS) {
    try {
      await dbUpdate(env.DB, "trainees", { password_hash: await hashPassword(body.password), updated_at: nowIso() }, "id = ?", [trainee.id]);
    } catch {
      // Ignore: the login itself already succeeded.
    }
  }
  const token = await createSessionToken(env, trainee.id);
  return jsonResponse({ token, trainee: publicProfile(trainee) });
}

export async function handleAuthMe(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  return jsonResponse({ trainee: publicProfile(trainee) });
}

// POST /api/me/profile — update the signed-in trainee's name and/or phone.
// Identity comes from the session only: any id/email/password fields in
// the body are ignored, never applied. Email is the login identity and
// changes only through a verification flow (not built; email service is
// not connected), so it is deliberately not editable here.
export async function handleMeProfileUpdate(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateProfileUpdate(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);
  const set = { updated_at: nowIso() };
  if (body.name !== undefined) set.name = body.name.trim();
  if (body.phone !== undefined) set.phone = body.phone.trim();
  await dbUpdate(env.DB, "trainees", set, "id = ?", [trainee.id]);
  const updated = await dbFirst(env.DB, "SELECT * FROM trainees WHERE id = ?", [trainee.id]);
  return jsonResponse({ trainee: publicProfile(updated) });
}

/**
 * POST /api/auth/logout — revokes ONLY the caller's session (the token
 * used for this request). Other sessions on other devices keep working.
 * After this call the token returns 401 everywhere.
 */
export async function handleAuthLogout(request, env) {
  const session = await authenticateSession(request, env);
  if (!session) return errorResponse(401, "unauthorized");
  await dbDelete(env.DB, "sessions", "id = ?", [session.sessionId]);
  return jsonResponse({ message: "logged out" });
}

/**
 * POST /api/auth/change-password — { currentPassword, newPassword }.
 * Requires a valid session; verifies the current password, stores the new
 * hash (600k iterations), and revokes ALL sessions for the trainee —
 * including the one used for this call — so the client must log in again
 * with the new password. No schema change was needed: the sessions table
 * already supports revocation by delete (same mechanism as reset).
 */
export async function handleAuthChangePassword(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateChangePassword(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);
  if (!(await verifyPassword(body.currentPassword, trainee.password_hash))) {
    return errorResponse(401, "invalid_credentials", "current password is incorrect");
  }
  if (body.currentPassword === body.newPassword) {
    return jsonResponse({ error: "validation_failed", errors: [{ field: "newPassword", message: "new password must differ from the current password" }] }, 400);
  }
  await dbUpdate(env.DB, "trainees", { password_hash: await hashPassword(body.newPassword), updated_at: nowIso() }, "id = ?", [trainee.id]);
  await dbDelete(env.DB, "sessions", "trainee_id = ?", [trainee.id]);
  return jsonResponse({ message: "password changed; all sessions revoked, please log in again" });
}

export async function handleAuthForgot(request, env) {
  const body = await readJson(request);
  // Always 200 with a generic message — never reveal whether the email exists.
  const generic = { message: "If an account exists for this email, a password-reset link has been prepared." };
  if (!body || typeof body.email !== "string") return jsonResponse(generic);
  const trainee = await dbFirst(env.DB, "SELECT * FROM trainees WHERE email = ?", [body.email.trim().toLowerCase()]);
  if (!trainee) return jsonResponse(generic);
  const token = randomToken(32);
  const tokenHash = await sha256Hex(token);
  await dbInsert(env.DB, "reset_tokens", {
    id: randomId(),
    trainee_id: trainee.id,
    token_hash: tokenHash,
    expires_at: isoPlusMs(RESET_TTL_MS),
    used: 0,
    created_at: nowIso(),
  });
  // Resend (owner-approved 2026-12-12): sends only when RESEND_API_KEY +
  // EMAIL_FROM are configured; otherwise an honest no-op. The token is
  // never returned in the response, and the generic message is unchanged
  // either way (no account-existence leak).
  await sendPasswordResetEmail(env, trainee, token);
  return jsonResponse(generic);
}

export async function handleAuthReset(request, env) {
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = [];
  if (!body.token || typeof body.token !== "string") errors.push({ field: "token", message: "token is required" });
  const pwErr = validatePassword(body.newPassword);
  if (pwErr) errors.push({ field: "newPassword", message: pwErr.message });
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);
  const tokenHash = await sha256Hex(body.token);
  const row = await dbFirst(env.DB, "SELECT * FROM reset_tokens WHERE token_hash = ? AND used = ?", [tokenHash, 0]);
  if (!row) return errorResponse(400, "invalid_token");
  if (!row.expires_at || Date.parse(row.expires_at) <= Date.now()) return errorResponse(400, "invalid_token");
  const trainee = await dbFirst(env.DB, "SELECT * FROM trainees WHERE id = ?", [row.trainee_id]);
  if (!trainee) return errorResponse(400, "invalid_token");
  await dbUpdate(env.DB, "trainees", { password_hash: await hashPassword(body.newPassword), updated_at: nowIso() }, "id = ?", [trainee.id]);
  await dbUpdate(env.DB, "reset_tokens", { used: 1 }, "id = ?", [row.id]);
  // Invalidate all existing sessions for this trainee.
  await dbDelete(env.DB, "sessions", "trainee_id = ?", [trainee.id]);
  return jsonResponse({ message: "password has been reset" });
}

/** Dashboard + "my data" endpoints. Ownership: the trainee id comes ONLY
 *  from the verified session token — never from a client-supplied id. */
export async function handleMeDashboard(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  const registrations = await dbAll(env.DB, "SELECT * FROM registrations WHERE trainee_id = ?", [trainee.id]);
  const orders = [];
  for (const reg of registrations) {
    const rows = await dbAll(env.DB, "SELECT * FROM orders WHERE registration_id = ?", [reg.id]);
    orders.push(...rows);
  }
  // Orders created without a registration link (none in this Worker — every
  // order is created with a registration) are not reachable here by design.
  const enrolments = await dbAll(env.DB, "SELECT * FROM enrolments WHERE trainee_id = ?", [trainee.id]);
  return jsonResponse({
    trainee: publicProfile(trainee),
    registrations,
    orders,
    enrolments,
  });
}

export async function handleMeRegistrations(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  const registrations = await dbAll(env.DB, "SELECT * FROM registrations WHERE trainee_id = ?", [trainee.id]);
  return jsonResponse({ registrations });
}

export async function handleMeOrders(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  const registrations = await dbAll(env.DB, "SELECT * FROM registrations WHERE trainee_id = ?", [trainee.id]);
  const orders = [];
  for (const reg of registrations) {
    orders.push(...(await dbAll(env.DB, "SELECT * FROM orders WHERE registration_id = ?", [reg.id])));
  }
  return jsonResponse({ orders });
}

export async function handleMeEnrolments(request, env) {
  const trainee = await authenticate(request, env);
  if (!trainee) return errorResponse(401, "unauthorized");
  const enrolments = await dbAll(env.DB, "SELECT * FROM enrolments WHERE trainee_id = ?", [trainee.id]);
  return jsonResponse({ enrolments });
}
