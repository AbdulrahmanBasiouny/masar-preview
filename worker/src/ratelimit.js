// ratelimit.js — D1-backed fixed-window rate limiting for POST /api/lead.
//
// Why D1: limits must hold across requests AND Worker instances. In-memory
// counters reset per isolate and disagree between instances, so they are
// not used. Each bucket is one row in rate_limits (migration 0005),
// incremented with a single atomic upsert statement — correct under
// concurrent requests on real D1, and mirrored by MockD1 in tests.
//
// Two buckets per lead attempt:
//   lead:ip:<ip>       — primary spam guard (default 10 per 10 minutes)
//   lead:email:<email> — duplicate/abuse guard (default 5 per 60 minutes)
// Limits are configurable via env (see leadRateLimitConfig); invalid or
// missing values fall back to the defaults. Normal customers (1-2
// submissions) never approach these limits. A denied attempt inserts no
// lead row and does not extend the window (fixed window end).
//
// The IP bucket is checked first and short-circuits: an IP-blocked flood
// does not burn a victim email's quota. Client IP comes from
// cf-connecting-ip (set by Cloudflare in production); x-forwarded-for is
// only a local/proxy fallback and must not be trusted on its own in
// production. Cloudflare's native rate-limiting binding remains an
// alternative at deploy time; D1 keeps the same behaviour testable
// locally and instance-consistent without extra bindings.

import { dbFirst, dbRun } from "./db.js";

export const LEAD_RATE_LIMIT_DEFAULTS = {
  ipMax: 10,
  ipWindowSec: 600,
  emailMax: 5,
  emailWindowSec: 3600,
};

function parsePositiveInt(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

export function leadRateLimitConfig(env = {}) {
  const d = LEAD_RATE_LIMIT_DEFAULTS;
  return {
    ipMax: parsePositiveInt(env.LEAD_RATE_LIMIT_IP_MAX, d.ipMax),
    ipWindowSec: parsePositiveInt(env.LEAD_RATE_LIMIT_IP_WINDOW_SEC, d.ipWindowSec),
    emailMax: parsePositiveInt(env.LEAD_RATE_LIMIT_EMAIL_MAX, d.emailMax),
    emailWindowSec: parsePositiveInt(env.LEAD_RATE_LIMIT_EMAIL_WINDOW_SEC, d.emailWindowSec),
  };
}

export function clientIp(request) {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf && cf.trim() !== "") return cf.trim().slice(0, 64);
  const xff = request.headers.get("x-forwarded-for");
  if (xff && xff.trim() !== "") return xff.split(",")[0].trim().slice(0, 64) || "unknown";
  return "unknown";
}

const UPSERT_SQL =
  "INSERT INTO rate_limits (bucket_key, window_start, count) VALUES (?, ?, 1) " +
  "ON CONFLICT(bucket_key, window_start) DO UPDATE SET count = count + 1 RETURNING count";

async function hitBucket(env, bucketKey, max, windowSec, nowSec) {
  const windowStart = Math.floor(nowSec / windowSec) * windowSec;
  const row = await dbFirst(env.DB, UPSERT_SQL, [bucketKey, windowStart]);
  const count = row ? row.count : 1;
  return {
    allowed: count <= max,
    count,
    retryAfterSec: Math.max(1, windowStart + windowSec - nowSec),
  };
}

/**
 * Count one lead attempt against the IP and email buckets.
 * Returns { allowed, retryAfterSec, limitedBy } — limitedBy is "ip",
 * "email", or null. nowMs is injectable for window-expiry tests.
 */
export async function checkLeadRateLimit(env, { ip, email }, nowMs = Date.now()) {
  const cfg = leadRateLimitConfig(env);
  const nowSec = Math.floor(nowMs / 1000);

  const ipHit = await hitBucket(env, `lead:ip:${ip}`, cfg.ipMax, cfg.ipWindowSec, nowSec);
  if (!ipHit.allowed) {
    return { allowed: false, retryAfterSec: ipHit.retryAfterSec, limitedBy: "ip" };
  }

  const emailHit = await hitBucket(
    env,
    `lead:email:${String(email || "").trim().toLowerCase()}`,
    cfg.emailMax,
    cfg.emailWindowSec,
    nowSec,
  );
  if (!emailHit.allowed) {
    return { allowed: false, retryAfterSec: emailHit.retryAfterSec, limitedBy: "email" };
  }

  // Opportunistic cleanup of expired windows (housekeeping only; a race
  // here can only delete rows whose windows have already ended).
  const cutoff = nowSec - Math.max(cfg.ipWindowSec, cfg.emailWindowSec);
  await dbRun(env.DB, "DELETE FROM rate_limits WHERE window_start < ?", [cutoff]);

  return { allowed: true, retryAfterSec: 0, limitedBy: null };
}
