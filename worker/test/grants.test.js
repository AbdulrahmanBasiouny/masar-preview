import test from "node:test";
import assert from "node:assert/strict";
import { handleGrant, handleRevoke } from "../src/grants.js";
import { handleAuthLogin, handleAuthRegister } from "../src/auth.js";
import { isEntitled } from "../src/entitlements.js";
import {
  adminHeaders, makeAuthedUser, makeEnv, programs, req, json,
} from "./helpers.js";

// Test trainees only — never a real client's name/email/phone.
async function makeTrainee(env, email) {
  const { trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email });
  return trainee;
}

async function grant(env, body, headers = adminHeaders()) {
  return handleGrant(req("/api/admin/grant", { method: "POST", body, headers }), env, programs);
}

async function revoke(env, body, headers = adminHeaders()) {
  return handleRevoke(req("/api/admin/revoke", { method: "POST", body, headers }), env);
}

test("grant: FULL grant to a paid programme flips isEntitled true and writes grants + audit rows", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-full@example.com");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false, "denied before the grant");
  const res = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "TEST-ORDER-2070" });
  assert.equal(res.status, 201, await res.clone().text());
  const data = await json(res);
  assert.equal(data.granted, true);
  assert.equal(data.terms, "full");
  assert.equal(data.amountDue, 0);
  assert.equal(data.amountDueCurrency, "SAR");
  assert.equal(data.totalAmount, 1150, "total comes from programs.json, not the caller");
  assert.equal(data.confirmedPriceSar, 1150);
  assert.equal(data.evidenceRef, "TEST-ORDER-2070");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true);
  const enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).first();
  assert.equal(enr.source, "grant");
  assert.equal(enr.status, "active");
  const grants = await env.DB.prepare("SELECT * FROM grants WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(grants.results.length, 1);
  assert.equal(grants.results[0].enrolment_id, enr.id);
  assert.equal(grants.results[0].evidence_ref, "TEST-ORDER-2070");
  assert.equal(grants.results[0].status, "active");
  const audit = await env.DB.prepare("SELECT * FROM audit_log WHERE action = ?").bind("grant.created").all();
  assert.equal(audit.results.length, 1);
  assert.equal(audit.results[0].actor, "admin-grant");
  const detail = JSON.parse(audit.results[0].detail);
  assert.equal(detail.terms, "full");
  assert.equal(detail.evidenceRef, "TEST-ORDER-2070");
});

test("grant: INSTALMENT grant records the amount still due (EGP evidence totals, as in cases 2-5)", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-install@example.com");
  // MBA evidence: total EGP 30,000, first payment EGP 7,100, remaining EGP 24,000.
  const res = await grant(env, {
    traineeId: trainee.id, programSlug: "mba", mode: "live", terms: "instalment",
    amountDue: 24000, amountDueCurrency: "EGP",
    totalAmount: 30000, totalCurrency: "EGP", evidenceRef: "TEST-ORDER-5788",
  });
  assert.equal(res.status, 201, await res.clone().text());
  const data = await json(res);
  assert.equal(data.granted, true);
  assert.equal(data.terms, "instalment");
  assert.equal(data.amountDue, 24000);
  assert.equal(data.amountDueCurrency, "EGP");
  assert.equal(data.totalAmount, 30000);
  assert.equal(data.totalCurrency, "EGP");
  assert.equal(data.confirmedPriceSar, 5000, "the Preview price (SAR 5,000) is recorded alongside — the EGP evidence total does NOT overwrite it");
  assert.equal(await isEntitled(env.DB, trainee.id, "mba"), true);
  const stored = await env.DB.prepare("SELECT * FROM grants WHERE trainee_id = ?").bind(trainee.id).first();
  assert.equal(stored.amount_due, 24000);
  assert.equal(stored.amount_due_currency, "EGP");
  assert.equal(stored.total_amount, 30000);
});

test("grant: instalment without amountDue -> 400; full with a non-zero amountDue -> 400", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-terms@example.com");
  const noDue = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "instalment", evidenceRef: "TEST-1" });
  assert.equal(noDue.status, 400);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false);
  const fullWithDue = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full", amountDue: 100, evidenceRef: "TEST-2" });
  assert.equal(fullWithDue.status, 400);
  assert.equal((await json(fullWithDue)).error, "amount_due_must_be_zero");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false);
});

test("grant: TBD programme without explicit terms -> 400; with an explicit recorded price -> 201 (price never invented)", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-tbd@example.com");
  // GRCP is TBD in programs.json (priceSar null, both modes).
  const bare = await grant(env, { traineeId: trainee.id, programSlug: "grcp", mode: "live", terms: "full", evidenceRef: "TEST-TBD" });
  assert.equal(bare.status, 400);
  assert.equal((await json(bare)).error, "price_not_determined");
  assert.equal(await isEntitled(env.DB, trainee.id, "grcp"), false);
  const withPrice = await grant(env, {
    traineeId: trainee.id, programSlug: "grcp", mode: "live", terms: "full",
    totalAmount: 4000, totalCurrency: "SAR", evidenceRef: "TEST-TBD-PRICED",
  });
  assert.equal(withPrice.status, 201, await withPrice.clone().text());
  const data = await json(withPrice);
  assert.equal(data.totalAmount, 4000, "the operator-supplied price is recorded as evidence");
  assert.equal(data.confirmedPriceSar, null, "programs.json still has no confirmed price for GRCP");
  assert.equal(await isEntitled(env.DB, trainee.id, "grcp"), true);
  // The same-currency remainder guard: due must not exceed the total.
  const trainee2 = await makeTrainee(env, "grant-tbd2@example.com");
  const overDue = await grant(env, {
    traineeId: trainee2.id, programSlug: "grcp", mode: "live", terms: "instalment",
    amountDue: 5000, totalAmount: 4000, totalCurrency: "SAR", evidenceRef: "TEST-TBD-OVER",
  });
  assert.equal(overDue.status, 400);
  assert.equal((await json(overDue)).error, "amount_due_exceeds_total");
});

test("grant: double grant for the same trainee+programme is idempotent — no duplicate enrolment or grant row", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-twice@example.com");
  const first = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "self", terms: "full", evidenceRef: "TEST-DUP-1" });
  assert.equal(first.status, 201);
  const firstData = await json(first);
  const second = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "self", terms: "full", evidenceRef: "TEST-DUP-2" });
  assert.equal(second.status, 200);
  const secondData = await json(second);
  assert.equal(secondData.granted, false);
  assert.equal(secondData.alreadyEntitled, true);
  assert.equal(secondData.enrolmentId, firstData.enrolmentId, "same enrolment returned");
  const enrolments = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enrolments.results.length, 1);
  const grants = await env.DB.prepare("SELECT * FROM grants WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(grants.results.length, 1, "no second grants row");
  const audit = await env.DB.prepare("SELECT * FROM audit_log WHERE action = ?").bind("grant.created").all();
  assert.equal(audit.results.length, 1, "no second audit row");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true);
});

test("grant: wrong/missing admin secret -> 401; unconfigured secret -> 503; unknown trainee -> 404; unknown programme -> 404", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-auth@example.com");
  const body = { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "TEST-AUTH" };
  assert.equal((await grant(env, body, {})).status, 401);
  assert.equal((await grant(env, body, adminHeaders("wrong-secret"))).status, 401);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false, "no grant landed from the unauthorised calls");
  const unconfigured = makeEnv();
  unconfigured.ADMIN_SECRET = "";
  const res503 = await handleGrant(req("/api/admin/grant", { method: "POST", body, headers: adminHeaders() }), unconfigured, programs);
  assert.equal(res503.status, 503);
  const noTrainee = await grant(env, { ...body, traineeId: "no-such-trainee" });
  assert.equal(noTrainee.status, 404);
  assert.equal((await json(noTrainee)).error, "trainee_not_found");
  const noProgram = await grant(env, { ...body, programSlug: "nope" });
  assert.equal(noProgram.status, 404);
  const badTerms = await grant(env, { ...body, terms: "forever" });
  assert.equal(badTerms.status, 400);
  const noEvidence = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full" });
  assert.equal(noEvidence.status, 400, "evidenceRef is required — a grant is never undocumented");
});

test("grant: no bulk mode — a list/array body is rejected, one grant per call only", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-bulk@example.com");
  const res = await handleGrant(
    req("/api/admin/grant", { method: "POST", body: [{ traineeId: trainee.id, programSlug: "pmp" }], headers: adminHeaders() }),
    env, programs,
  );
  assert.equal(res.status, 400);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false);
});

test("revoke: after a grant, revoke flips isEntitled false, marks the grant revoked, and audit-logs it", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "grant-revoke@example.com");
  const g = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "TEST-REV" });
  assert.equal(g.status, 201);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true);
  const res = await revoke(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", reason: "test revoke after grant" });
  assert.equal(res.status, 200, await res.clone().text());
  const data = await json(res);
  assert.equal(data.revoked, true);
  assert.equal(data.enrolmentSource, "grant");
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), false);
  const enr = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).first();
  assert.equal(enr.status, "revoked");
  const stored = await env.DB.prepare("SELECT * FROM grants WHERE trainee_id = ?").bind(trainee.id).first();
  assert.equal(stored.status, "revoked");
  assert.ok(stored.revoked_at);
  const audit = await env.DB.prepare("SELECT * FROM audit_log WHERE action = ?").bind("grant.revoked").all();
  assert.equal(audit.results.length, 1);
  // A re-grant after a revoke creates a FRESH active enrolment.
  const again = await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "TEST-REV-2" });
  assert.equal(again.status, 201);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true);
  const enrolments = await env.DB.prepare("SELECT * FROM enrolments WHERE trainee_id = ?").bind(trainee.id).all();
  assert.equal(enrolments.results.length, 2, "revoked row + fresh active row");
  assert.equal(enrolments.results.filter((e) => e.status === "active").length, 1);
});

test("revoke: nothing active -> 404; wrong/missing secret -> 401; unconfigured -> 503", async () => {
  const env = makeEnv();
  const trainee = await makeTrainee(env, "revoke-auth@example.com");
  const body = { traineeId: trainee.id, programSlug: "pmp", mode: "live" };
  assert.equal((await revoke(env, body)).status, 404);
  await grant(env, { traineeId: trainee.id, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "TEST-REV-AUTH" });
  assert.equal((await revoke(env, body, {})).status, 401);
  assert.equal((await revoke(env, body, adminHeaders("wrong-secret"))).status, 401);
  assert.equal(await isEntitled(env.DB, trainee.id, "pmp"), true, "unauthorised revoke did not land");
  const unconfigured = makeEnv();
  unconfigured.ADMIN_SECRET = "";
  const res503 = await handleRevoke(req("/api/admin/revoke", { method: "POST", body, headers: adminHeaders() }), unconfigured);
  assert.equal(res503.status, 503);
});
