// register.js — POST /api/register + POST /api/lead.
// Registration: validates, looks the program up in programs.json, rejects
// TBD programs (400, "price to be determined before payment"), handles the
// free program (amount 0, status "free"), otherwise stores a registration
// with the total amount from programs.json (plan defaults to "install").
// CRM forwarding goes through the durable outbox (crm-outbox.js): the
// registration/lead row is retained in D1 first, then queued + attempted
// once. Unconfigured = crm_forward 'not-connected' (queued, no network);
// failure = 'failed' (queued for /api/admin/crm-retry); the response
// reports crmForward honestly and never claims CRM success on failure.
//
// ONE REGISTRATION PER TRAINEE+PROGRAM+MODE: a second POST /api/register
// for the same trainee (or same email while anonymous) + program + mode
// returns the EXISTING registration (201, reused: true) instead of a
// second row — the same rule POST /api/pay/create uses, so one journey
// produces exactly one registration. (Front-end contract: register.html
// treats any non-201 as an error, so the reuse response is 201.)
//
// FREE PROGRAMS: a free registration creates the ACTIVE enrolment right
// here when the caller is logged in (previously only the free path of
// POST /api/pay/create did, so a register-only journey showed no
// enrolment). POST /api/pay/create's free path is idempotent against
// this — it reuses the registration and the enrolment.
//
// Lead (POST /api/lead): two kinds share the leads table.
// 1. TBD price-notification lead (no source): for the TBD programs only.
//    A lead is a request to be notified when the price is set — it
//    invents no price and blocks no payment. A program with a confirmed
//    price (or free) is rejected with an error directing the caller to
//    register instead.
// 2. Contact/corporate inquiry (source "contact" | "corporate", from
//    contact.html / for-companies.html): a general inquiry with a
//    required message (stored in notes). It may name any program —
//    priced, free, TBD — or none at all (program_slug NULL).

import { dbInsert, isUniqueViolation } from "./db.js";
import { computeAmount, getProgram, isFree, isTBD } from "./prices.js";
import { formatLeadForCRM, formatRegistrationForCRM } from "./crm.js";
import { enqueueCrmForward } from "./crm-outbox.js";
import { errorResponse, generateReference, jsonResponse, nowIso, randomId } from "./util.js";
import { sanitizeMarketerId, validateLead, validateRegistration } from "./validation.js";
import { checkLeadRateLimit, clientIp } from "./ratelimit.js";
import { sendLeadNotification } from "./email.js";
import { optionalAuthenticate } from "./auth.js";
import { buildRegistration, ensureEnrolment, findRegistration, linkRegistrationToTrainee } from "./registrations.js";

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function registrationResponse(registration, amount, reused = false, crmForward = "not-connected") {
  return {
    crmForward,
    reference: registration.reference,
    status: registration.status,
    amountSar: registration.amount_sar,
    totalSar: amount.total,
    firstPaymentSar: amount.now,
    remainingSar: amount.later,
    plan: registration.plan,
    programSlug: registration.program_slug,
    mode: registration.mode,
    ...(reused ? { reused: true } : {}),
  };
}

export async function handleRegister(request, env, programs) {
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateRegistration(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);

  // Optional auth: if a Bearer token is supplied it must be valid, and a
  // valid session links the registration to that trainee (dashboard).
  let trainee = null;
  try {
    trainee = await optionalAuthenticate(request, env);
  } catch (e) {
    return errorResponse(e.status || 401, "unauthorized");
  }

  const mode = body.mode || "live";
  const plan = body.plan || "install";
  const program = getProgram(programs, body.programSlug);
  if (!program) return errorResponse(404, "program_not_found", `unknown program: ${body.programSlug}`);
  if (isTBD(programs, body.programSlug, mode)) {
    return errorResponse(400, "price_not_determined", "price to be determined before payment");
  }
  let amount;
  try {
    amount = computeAmount(programs, body.programSlug, mode, plan);
  } catch (e) {
    if (e.code === "TBD") return errorResponse(400, "price_not_determined", "price to be determined before payment");
    return errorResponse(400, "invalid_plan");
  }

  const free = isFree(programs, body.programSlug, mode);
  const email = body.email.trim().toLowerCase();

  // ---- Reuse: one registration per trainee/email + program + mode.
  let registration = await findRegistration(env, {
    traineeId: trainee ? trainee.id : null,
    email,
    programSlug: body.programSlug,
    mode,
  });
  if (registration) {
    registration = await linkRegistrationToTrainee(env, registration, trainee ? trainee.id : null);
    // A free re-registration still grants the enrolment if it is missing
    // (e.g. the first call was anonymous and this one is logged in).
    if (free && trainee) {
      await ensureEnrolment(env, { traineeId: trainee.id, programSlug: body.programSlug, mode, source: "free" });
    }
    const crm = await enqueueCrmForward(env, formatRegistrationForCRM(registration));
    return jsonResponse(registrationResponse(registration, amount, true, crm.status), 201);
  }

  registration = buildRegistration({
    reference: generateReference("REG"),
    traineeId: trainee ? trainee.id : null,
    name: body.name,
    phone: body.phone,
    email,
    programSlug: body.programSlug,
    mode,
    marketerId: sanitizeMarketerId(body.marketerId),
    amountSar: amount.total,
    plan,
    status: free ? "free" : "pending",
  });
  try {
    await dbInsert(env.DB, "registrations", registration);
  } catch (e) {
    if (isUniqueViolation(e)) {
      // Concurrent double-submit: the other call won the insert.
      const existing = await findRegistration(env, {
        traineeId: trainee ? trainee.id : null,
        email,
        programSlug: body.programSlug,
        mode,
      });
      if (existing) {
        if (free && trainee) {
          await ensureEnrolment(env, { traineeId: trainee.id, programSlug: body.programSlug, mode, source: "free" });
        }
        const crm = await enqueueCrmForward(env, formatRegistrationForCRM(existing));
        return jsonResponse(registrationResponse(existing, amount, true, crm.status), 201);
      }
    }
    throw e;
  }

  // Free program: enrolment is created HERE (not only by pay/create).
  if (free && trainee) {
    await ensureEnrolment(env, { traineeId: trainee.id, programSlug: body.programSlug, mode, source: "free" });
  }

  // Durable CRM queue + one delivery attempt (never blocks/fails the
  // registration; failure stays visible in crm_outbox for retry).
  const crm = await enqueueCrmForward(env, formatRegistrationForCRM(registration));

  return jsonResponse(registrationResponse(registration, amount, false, crm.status), 201);
}

export async function handleLead(request, env, programs) {
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateLead(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);
  const source = body.source === "contact" || body.source === "corporate" ? body.source : null;
  const slug = typeof body.programSlug === "string" && body.programSlug.trim() !== "" ? body.programSlug.trim() : null;
  if (slug) {
    const program = getProgram(programs, slug);
    if (!program) return errorResponse(404, "program_not_found", `unknown program: ${slug}`);
    // Price-notification leads are ONLY for TBD programs. Confirmed-price
    // and free programs must go through registration instead. A lead has
    // no mode, so the program counts as TBD only when BOTH modes are TBD.
    // Contact/corporate inquiries skip this check: asking about a priced
    // program is a legitimate inquiry, not a price-notification lead.
    if (!source && (!isTBD(programs, slug, "live") || !isTBD(programs, slug, "self"))) {
      return errorResponse(
        400,
        "program_has_price",
        "this program already has a confirmed price — please register instead of leaving a lead",
      );
    }
  }
  // Spam guard (D1 fixed-window counters, migration 0005): counts only
  // would-be-accepted leads — validation/program failures above do not
  // consume quota, and a denied attempt inserts nothing (429 +
  // Retry-After). Limits configurable via LEAD_RATE_LIMIT_* env vars.
  const rate = await checkLeadRateLimit(env, { ip: clientIp(request), email: body.email });
  if (!rate.allowed) {
    return errorResponse(
      429,
      "rate_limited",
      "too many requests — please wait a little and try again, or contact us directly",
      { "retry-after": String(rate.retryAfterSec) },
    );
  }
  const lead = {
    id: randomId(),
    reference: generateReference("LEAD"),
    name: body.name.trim(),
    phone: body.phone.trim(),
    email: body.email.trim().toLowerCase(),
    program_slug: slug,
    // Free-text note from checkout/register, or the inquiry message from
    // contact/corporate (stored verbatim, may be null when the caller
    // sent none — the column is added in migration 0003 and is nullable,
    // so old rows stay valid). Source is migration 0004, also nullable.
    notes: typeof body.notes === "string" && body.notes.trim() !== "" ? body.notes.trim().slice(0, 1000) : null,
    source,
    notified: 0,
    created_at: nowIso(),
  };
  await dbInsert(env.DB, "leads", lead);
  // Team notification via Resend when configured (LEAD_NOTIFY_EMAIL);
  // honest no-op otherwise, never blocks or duplicates the lead.
  await sendLeadNotification(env, lead);
  // Durable CRM queue + one delivery attempt. The lead is already
  // retained in D1; crmForward reports the true forwarding state.
  const crm = await enqueueCrmForward(env, formatLeadForCRM(lead));
  return jsonResponse(
    { reference: lead.reference, status: "lead", programSlug: slug, crmForward: crm.status, ...(source ? { source } : {}) },
    201,
  );
}
