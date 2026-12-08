// registrations.js — shared registration / enrolment helpers.
//
// ONE REGISTRATION PER TRAINEE+PROGRAM+MODE (and per email+program+mode
// while anonymous). POST /api/register and POST /api/pay/create BOTH use
// findRegistration() first and only insert when nothing matches, so a
// journey (register -> pay/create) produces exactly ONE registration row.
// The rule is enforced at two layers:
//   1. these lookups (sequential double-submit), and
//   2. partial UNIQUE indexes in migration 0002 (concurrent double-submit
//      — the second insert fails and the caller falls back to the row the
//      first insert created).
// Enrolments are likewise one ACTIVE row per trainee+program+mode
// (partial UNIQUE index in 0002 + the existence check here).

import { dbFirst, dbInsert, dbUpdate } from "./db.js";
import { nowIso, randomId } from "./util.js";

/**
 * Find the registration for this trainee (or, when anonymous, this email)
 * + program + mode. Trainee-linked rows win; an anonymous row with the
 * same email is the fallback.
 */
export async function findRegistration(env, { traineeId = null, email = null, programSlug, mode }) {
  if (traineeId) {
    const byTrainee = await dbFirst(
      env.DB,
      "SELECT * FROM registrations WHERE trainee_id = ? AND program_slug = ? AND mode = ?",
      [traineeId, programSlug, mode],
    );
    if (byTrainee) return byTrainee;
  }
  if (email) {
    const byEmail = await dbFirst(
      env.DB,
      "SELECT * FROM registrations WHERE email = ? AND program_slug = ? AND mode = ?",
      [String(email).trim().toLowerCase(), programSlug, mode],
    );
    if (byEmail) return byEmail;
  }
  return null;
}

/**
 * If an anonymous registration is now being used by a logged-in trainee,
 * link it (only when it has no trainee yet). Returns the (possibly
 * updated) row.
 */
export async function linkRegistrationToTrainee(env, registration, traineeId) {
  if (!registration || !traineeId || registration.trainee_id) return registration;
  await dbUpdate(env.DB, "registrations", { trainee_id: traineeId, updated_at: nowIso() }, "id = ?", [registration.id]);
  return { ...registration, trainee_id: traineeId };
}

/** Build a new registration row object (not yet inserted). */
export function buildRegistration({ reference, traineeId = null, name, phone, email, programSlug, mode, marketerId = null, amountSar, plan, status }) {
  const now = nowIso();
  return {
    id: randomId(),
    reference,
    trainee_id: traineeId,
    name: String(name).trim(),
    phone: String(phone).trim(),
    email: String(email).trim().toLowerCase(),
    program_slug: programSlug,
    mode,
    marketer_id: marketerId,
    amount_sar: amountSar,
    plan,
    status,
    crm_forward: "not-connected",
    created_at: now,
    updated_at: now,
  };
}

/**
 * Create the ACTIVE enrolment for a trainee+program+mode if none exists.
 * Returns { enrolment, created: true|false }. `source` is "free" or
 * "payment". The existence check + the partial UNIQUE index in 0002 make
 * this idempotent: a double webhook / double free-register can never
 * create a second active enrolment.
 */
export async function ensureEnrolment(env, { traineeId, programSlug, mode, source }) {
  const existing = await dbFirst(
    env.DB,
    "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
    [traineeId, programSlug, mode, "active"],
  );
  if (existing) return { enrolment: existing, created: false };
  const enrolment = {
    id: randomId(),
    trainee_id: traineeId,
    program_slug: programSlug,
    mode,
    source,
    status: "active",
    created_at: nowIso(),
  };
  await dbInsert(env.DB, "enrolments", enrolment);
  return { enrolment, created: true };
}
