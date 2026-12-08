// grants.js — POST /api/admin/grant + POST /api/admin/revoke
// (operator only, ADMIN_SECRET — see src/admin.js).
//
// PURPOSE: execute ONE approved, individually-reviewed entitlement at a
// time. A grant creates the ACTIVE enrolment for one trainee + one
// programme + one mode, records its terms in the `grants` table, and
// writes an audit_log row (action "grant.created"). There is NO bulk
// mode: no list import, no "grant all", no sweep — each grant is a
// separate operator call with its own evidence reference, so the
// approved queue (see grant-queue-2026-12-08.md) is executed one client
// at a time, when that client's Preview account exists.
//
// TERMS (recorded, never invented):
// - terms "full": the trainee paid in full (or the programme is free).
//   amountDue must be 0 / omitted.
// - terms "instalment": access per the instalment plan. amountDue is
//   REQUIRED (> 0) with its currency (amountDueCurrency, default SAR):
//   the amount still owed, e.g. EGP 24,000 of an EGP 30,000 total.
//   The Worker never charges the remainder automatically — that needs
//   a gateway decision (see README "Instalments").
// - evidenceRef (required): the evidence behind the grant, e.g. the
//   WooCommerce order id ("2070", "5783") or "risk-workshop-free".
// - totalAmount / totalCurrency (optional for priced programmes): the
//   total as recorded in the evidence. For a priced programme the
//   Preview price comes from programs.json and is stored alongside as
//   confirmedPriceSar; a supplied total in another currency (e.g.
//   EGP 30,000 for MBA, whose Preview price is SAR 5,000) is recorded
//   as evidence, NOT as a new Preview price — the Worker never
//   overwrites programs.json prices from a grant.
// - TBD programmes: a grant is REFUSED (400 price_not_determined)
//   unless the operator explicitly supplies totalAmount (> 0) +
//   totalCurrency, i.e. the price/terms are recorded by a human, never
//   invented by the Worker.
//
// IDEMPOTENCY: if an ACTIVE enrolment already exists for that
// trainee+programme+mode (any source — payment, free or an earlier
// grant), the grant is a no-op returning { granted: false,
// alreadyEntitled: true, enrolmentId } — no second enrolment, no
// second grants row, no second audit row. The partial UNIQUE index in
// migration 0002 (one active enrolment per trainee+program+mode) is
// the backstop, as for webhooks.
//
// REVOKE: POST /api/admin/revoke { traineeId, programSlug, mode? }
// revokes the ACTIVE enrolment for that trainee+programme+mode (any
// source — the same effect a full refund has on a paid enrolment, but
// without any money movement) and marks the matching grants row
// revoked. Audit action "grant.revoked". No active enrolment -> 404.
// A revoked enrolment does not block a later re-grant: a fresh grant
// creates a fresh active enrolment (the UNIQUE index only covers
// active rows).
//
// ENTITLEMENT: enrolments created here have source "grant", which
// isEntitled() accepts alongside "payment" and "free". The migration
// source stays denied (see src/entitlements.js).

import { dbBatch, dbFirst, insertStatement, isUniqueViolation, updateStatement } from "./db.js";
import { auditStatement } from "./audit.js";
import { getPrice, getProgram, isTBD } from "./prices.js";
import { errorResponse, jsonResponse, nowIso, randomId } from "./util.js";
import { validateGrant, validateRevoke } from "./validation.js";
import { requireAdmin } from "./admin.js";

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function grantResponse(grant, enrolment, { granted, alreadyEntitled = false }) {
  return {
    granted,
    ...(alreadyEntitled ? { alreadyEntitled: true } : {}),
    enrolmentId: enrolment.id,
    traineeId: grant.trainee_id,
    programSlug: grant.program_slug,
    mode: grant.mode,
    terms: grant.terms,
    amountDue: grant.amount_due,
    amountDueCurrency: grant.amount_due_currency,
    totalAmount: grant.total_amount,
    totalCurrency: grant.total_currency,
    confirmedPriceSar: grant.confirmed_price_sar,
    evidenceRef: grant.evidence_ref,
  };
}

export async function handleGrant(request, env, programs) {
  const adminErr = requireAdmin(request, env);
  if (adminErr) return adminErr;
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateGrant(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);

  const mode = body.mode || "live";
  const traineeId = body.traineeId.trim();
  const program = getProgram(programs, body.programSlug);
  if (!program) return errorResponse(404, "program_not_found", `unknown program: ${body.programSlug}`);

  // The trainee account must exist in the Preview: a grant is executed
  // against a real account, never against a phantom id. (Approved
  // queue entries execute when the client's account is created.)
  const trainee = await dbFirst(env.DB, "SELECT * FROM trainees WHERE id = ?", [traineeId]);
  if (!trainee) return errorResponse(404, "trainee_not_found", "no Preview account with this traineeId — create the account first, then grant");

  const price = getPrice(programs, body.programSlug, mode);
  const confirmedPriceSar = price && price.priceSar !== null && price.priceSar !== undefined ? price.priceSar : null;
  const tbd = isTBD(programs, body.programSlug, mode);

  // TBD: refuse unless the operator explicitly records the price/terms.
  // The Worker never invents a price for a TBD programme.
  if (tbd && (body.totalAmount === undefined || body.totalAmount === null)) {
    return errorResponse(
      400,
      "price_not_determined",
      "this programme is TBD-priced: a grant must explicitly record totalAmount + totalCurrency (the price as agreed with the client), never an invented price",
    );
  }

  // Terms vs amount due.
  const terms = body.terms;
  const amountDueCurrency = (body.amountDueCurrency || "SAR").toUpperCase();
  let amountDue = 0;
  if (terms === "full") {
    if (body.amountDue !== undefined && body.amountDue !== null && body.amountDue !== 0) {
      return errorResponse(400, "amount_due_must_be_zero", "terms 'full' means nothing is still due — amountDue must be 0 or omitted");
    }
    amountDue = 0;
  } else {
    // instalment: amount still due is required and positive.
    amountDue = body.amountDue;
  }
  const totalAmount = body.totalAmount !== undefined && body.totalAmount !== null ? body.totalAmount : confirmedPriceSar;
  // Default currency is SAR (the Preview's currency). A supplied
  // totalCurrency (e.g. EGP for the WooCommerce evidence totals) is
  // recorded as supplied — it is evidence, not a Preview price.
  const totalCurrency = body.totalCurrency ? String(body.totalCurrency).toUpperCase() : "SAR";
  // Same-currency sanity: the remainder can never exceed the total.
  if (totalAmount !== null && totalCurrency === amountDueCurrency && amountDue > totalAmount) {
    return errorResponse(400, "amount_due_exceeds_total", `amount still due (${amountDue} ${amountDueCurrency}) exceeds the total (${totalAmount} ${totalCurrency})`);
  }

  // Idempotency: an active enrolment already entitles this trainee.
  const existing = await dbFirst(
    env.DB,
    "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
    [traineeId, body.programSlug, mode, "active"],
  );
  if (existing) {
    const existingGrant = await dbFirst(env.DB, "SELECT * FROM grants WHERE enrolment_id = ?", [existing.id]);
    return jsonResponse({
      granted: false,
      alreadyEntitled: true,
      enrolmentId: existing.id,
      traineeId,
      programSlug: body.programSlug,
      mode,
      terms: existingGrant ? existingGrant.terms : null,
      amountDue: existingGrant ? existingGrant.amount_due : null,
      amountDueCurrency: existingGrant ? existingGrant.amount_due_currency : null,
      totalAmount: existingGrant ? existingGrant.total_amount : null,
      totalCurrency: existingGrant ? existingGrant.total_currency : null,
      confirmedPriceSar,
      evidenceRef: existingGrant ? existingGrant.evidence_ref : null,
      enrolmentSource: existing.source,
    });
  }

  const now = nowIso();
  const enrolment = {
    id: randomId(),
    trainee_id: traineeId,
    program_slug: body.programSlug,
    mode,
    source: "grant",
    status: "active",
    created_at: now,
  };
  const grant = {
    id: randomId(),
    enrolment_id: enrolment.id,
    trainee_id: traineeId,
    program_slug: body.programSlug,
    mode,
    terms,
    amount_due: amountDue,
    amount_due_currency: amountDueCurrency,
    total_amount: totalAmount,
    total_currency: totalCurrency,
    confirmed_price_sar: confirmedPriceSar,
    evidence_ref: String(body.evidenceRef).trim().slice(0, 128),
    note: typeof body.note === "string" ? body.note.trim().slice(0, 500) : null,
    status: "active",
    created_at: now,
    revoked_at: null,
  };
  const statements = [
    insertStatement("enrolments", enrolment),
    insertStatement("grants", grant),
    auditStatement({
      actor: "admin-grant",
      action: "grant.created",
      orderId: null,
      registrationId: null,
      detail: {
        traineeId,
        programSlug: body.programSlug,
        mode,
        terms,
        amountDue,
        amountDueCurrency,
        totalAmount,
        totalCurrency,
        confirmedPriceSar,
        evidenceRef: grant.evidence_ref,
        enrolmentId: enrolment.id,
      },
    }),
  ];
  try {
    await dbBatch(env.DB, statements);
  } catch (e) {
    if (isUniqueViolation(e)) {
      // Concurrent double-grant: the other call's enrolment won.
      const winner = await dbFirst(
        env.DB,
        "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
        [traineeId, body.programSlug, mode, "active"],
      );
      if (winner) {
        return jsonResponse({ granted: false, alreadyEntitled: true, enrolmentId: winner.id, traineeId, programSlug: body.programSlug, mode, enrolmentSource: winner.source });
      }
    }
    throw e;
  }
  return jsonResponse(grantResponse(grant, enrolment, { granted: true }), 201);
}

export async function handleRevoke(request, env) {
  const adminErr = requireAdmin(request, env);
  if (adminErr) return adminErr;
  const body = await readJson(request);
  if (!body || typeof body !== "object") return errorResponse(400, "invalid_json");
  const errors = validateRevoke(body);
  if (errors.length) return jsonResponse({ error: "validation_failed", errors }, 400);

  const mode = body.mode || "live";
  const traineeId = body.traineeId.trim();
  const enrolment = await dbFirst(
    env.DB,
    "SELECT * FROM enrolments WHERE trainee_id = ? AND program_slug = ? AND mode = ? AND status = ?",
    [traineeId, body.programSlug, mode, "active"],
  );
  if (!enrolment) {
    return errorResponse(404, "enrolment_not_found", "no active enrolment for this trainee + programme + mode to revoke");
  }
  const now = nowIso();
  const grantRow = await dbFirst(env.DB, "SELECT * FROM grants WHERE enrolment_id = ? AND status = ?", [enrolment.id, "active"]);
  const statements = [
    updateStatement("enrolments", { status: "revoked" }, "id = ?", [enrolment.id]),
    auditStatement({
      actor: "admin-grant",
      action: "grant.revoked",
      orderId: null,
      registrationId: null,
      detail: {
        traineeId,
        programSlug: body.programSlug,
        mode,
        enrolmentId: enrolment.id,
        enrolmentSource: enrolment.source,
        evidenceRef: grantRow ? grantRow.evidence_ref : null,
        reason: typeof body.reason === "string" ? body.reason.slice(0, 500) : null,
      },
    }),
  ];
  if (grantRow) {
    statements.push(updateStatement("grants", { status: "revoked", revoked_at: now }, "id = ?", [grantRow.id]));
  }
  await dbBatch(env.DB, statements);
  return jsonResponse({
    revoked: true,
    enrolmentId: enrolment.id,
    traineeId,
    programSlug: body.programSlug,
    mode,
    enrolmentSource: enrolment.source,
  });
}
