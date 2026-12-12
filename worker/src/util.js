// util.js — small pure helpers shared by the Worker handlers.
// Worker-safe: uses only WebCrypto (globalThis.crypto) and Buffer, never
// `node:*` imports, so this file runs in Cloudflare Workers as-is.
// No secrets here. All secrets come from env at call time.

export function jsonResponse(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

export function errorResponse(status, error, detail, headers) {
  const body = { error };
  if (detail) body.detail = detail;
  return jsonResponse(body, status, headers);
}

function randomBytes(n) {
  const bytes = new Uint8Array(n);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

export function randomId() {
  return globalThis.crypto.randomUUID();
}

export function randomToken(bytes = 32) {
  return base64urlEncode(randomBytes(bytes));
}

/** Reference format REG-YYYY-XXXXXX (6 random uppercase alphanumerics). */
export function generateReference(prefix = "REG") {
  const year = new Date().getUTCFullYear();
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const bytes = randomBytes(6);
  let suffix = "";
  for (const b of bytes) suffix += chars[b % chars.length];
  return `${prefix}-${year}-${suffix}`;
}

export function base64urlEncode(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  return buf.toString("base64url");
}

export function base64urlDecode(str) {
  return Buffer.from(str, "base64url");
}

export function bytesToHex(bytes) {
  return Buffer.from(bytes).toString("hex");
}

export function hexToBytes(hex) {
  return Buffer.from(hex, "hex");
}

function toBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (Buffer.isBuffer(value)) return new Uint8Array(value);
  return new TextEncoder().encode(String(value));
}

/** Timing-safe comparison (constant-time XOR loop). False on length mismatch. */
export function timingSafeCompare(a, b) {
  const ab = toBytes(a);
  const bb = toBytes(b);
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

/** HMAC-SHA256 via WebCrypto. Returns a Buffer. */
export async function hmacSha256(key, message) {
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    "raw",
    toBytes(key),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await globalThis.crypto.subtle.sign("HMAC", cryptoKey, toBytes(message));
  return Buffer.from(sig);
}

export async function hmacSha256Hex(key, message) {
  return bytesToHex(await hmacSha256(key, message));
}

/** SHA-256 hex digest (used for reset-token hashes). */
export async function sha256Hex(message) {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", toBytes(message));
  return bytesToHex(digest);
}

/** Split "First Last …" into first_name / last_name for Fawaterk. */
export function splitName(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { first_name: "", last_name: "" };
  if (parts.length === 1) return { first_name: parts[0], last_name: parts[0] };
  return { first_name: parts[0], last_name: parts.slice(1).join(" ") };
}

export function nowIso() {
  return new Date().toISOString();
}

export function isoPlusMs(ms) {
  return new Date(Date.now() + ms).toISOString();
}
