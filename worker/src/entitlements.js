// entitlements.js — study access. Default DENY.
// isEntitled is true ONLY if D1 has an enrolment row for that
// trainee+program with status "active" and source "payment", "free"
// or "grant" (an individually-approved operator grant — see
// src/grants.js; one trainee + one programme at a time, with recorded
// terms and an audit row, never bulk). Everything else — unknown
// trainee, no row, any other status/source (including "migration",
// which needs its own decision first) — is false.

import { dbFirst } from "./db.js";

export async function isEntitled(db, traineeId, programSlug) {
  if (!traineeId || !programSlug) return false;
  const row = await dbFirst(
    db,
    "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND status = ?",
    [traineeId, programSlug, "active"],
  );
  if (!row) return false;
  return row.source === "payment" || row.source === "free" || row.source === "grant";
}
