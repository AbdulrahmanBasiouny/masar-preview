// admin.js — operator endpoints (reconcile, refund) share one secret.
//
// POST /api/admin/* requires:
//   Authorization: Bearer <ADMIN_SECRET>
// ADMIN_SECRET comes ONLY from env (wrangler secret). If it is unset the
// endpoints answer 503 admin_not_configured — there is intentionally no
// default, no fallback, and no trainee-session path to these endpoints:
// a trainee token must never be able to reconcile or refund an order.
// This is an OPERATOR secret, not a user credential: it is shared by the
// (small) ops team, rotated manually, and never shipped to the browser.
// Local dev: the harness sets ADMIN_SECRET="local-dev-only-admin-secret".

import { errorResponse } from "./util.js";
import { timingSafeCompare } from "./util.js";

/**
 * Returns null when the caller is an authorised operator, otherwise the
 * error Response to return (401 unauthorized / 503 admin_not_configured).
 */
export function requireAdmin(request, env) {
  const secret = env.ADMIN_SECRET;
  if (!secret) return errorResponse(503, "admin_not_configured", "ADMIN_SECRET is not configured");
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/.exec(header);
  if (!match) return errorResponse(401, "unauthorized");
  if (!timingSafeCompare(match[1].trim(), secret)) return errorResponse(401, "unauthorized");
  return null;
}
