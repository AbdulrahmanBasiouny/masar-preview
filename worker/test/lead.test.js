import test from "node:test";
import assert from "node:assert/strict";
import { handleLead } from "../src/register.js";
import { makeEnv, programs, req, json } from "./helpers.js";

const valid = { name: "Sara Ahmed", phone: "+966501234567", email: "sara@example.com", programSlug: "grcp" };

test("lead: valid lead for a TBD program returns 201", async () => {
  const env = makeEnv();
  const res = await handleLead(req("/api/lead", { method: "POST", body: valid }), env, programs);
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.match(data.reference, /^LEAD-\d{4}-[A-Z0-9]{6}$/);
  assert.equal(data.status, "lead");
  assert.equal(data.programSlug, "grcp");
  const stored = await env.DB.prepare("SELECT * FROM leads WHERE reference = ?").bind(data.reference).first();
  assert.equal(stored.notified, 0);
  assert.equal(stored.program_slug, "grcp");
});

test("lead: TBD-only enforcement — confirmed-price program rejected", async () => {
  const env = makeEnv();
  const res = await handleLead(req("/api/lead", { method: "POST", body: { ...valid, programSlug: "pmp" } }), env, programs);
  assert.equal(res.status, 400);
  const data = await json(res);
  assert.equal(data.error, "program_has_price");
  assert.match(data.detail, /register instead/);
});

test("lead: TBD-only enforcement — free program rejected", async () => {
  const env = makeEnv();
  const res = await handleLead(
    req("/api/lead", { method: "POST", body: { ...valid, programSlug: "risk-management-workshop" } }),
    env, programs,
  );
  assert.equal(res.status, 400);
  assert.equal((await json(res)).error, "program_has_price");
});

test("lead: missing fields / bad email -> 400", async () => {
  const env = makeEnv();
  const res = await handleLead(req("/api/lead", { method: "POST", body: { name: "Sara", email: "bad" } }), env, programs);
  assert.equal(res.status, 400);
  const data = await json(res);
  assert.ok(data.errors.some((e) => e.field === "phone"));
  assert.ok(data.errors.some((e) => e.field === "programSlug"));
});

test("lead: notes round-trip — a note sent with the lead is persisted verbatim", async () => {
  const env = makeEnv();
  const note = "أريد الوضع المباشر، اتصلوا بي مساءً";
  const res = await handleLead(
    req("/api/lead", { method: "POST", body: { ...valid, notes: note } }),
    env, programs,
  );
  assert.equal(res.status, 201);
  const data = await json(res);
  const stored = await env.DB.prepare("SELECT * FROM leads WHERE reference = ?").bind(data.reference).first();
  assert.equal(stored.notes, note);
});

test("lead: no notes sent -> notes stored as null (backward-compatible with old leads)", async () => {
  const env = makeEnv();
  const res = await handleLead(req("/api/lead", { method: "POST", body: valid }), env, programs);
  assert.equal(res.status, 201);
  const stored = await env.DB.prepare("SELECT * FROM leads WHERE reference = ?").bind((await json(res)).reference).first();
  assert.equal(stored.notes, null);
});

test("lead: non-string notes -> 400; overlong notes -> 400", async () => {
  const env = makeEnv();
  const badType = await handleLead(req("/api/lead", { method: "POST", body: { ...valid, notes: 123 } }), env, programs);
  assert.equal(badType.status, 400);
  const tooLong = await handleLead(req("/api/lead", { method: "POST", body: { ...valid, notes: "x".repeat(1001) } }), env, programs);
  assert.equal(tooLong.status, 400);
});

test("lead: unknown program -> 404", async () => {
  const env = makeEnv();
  const res = await handleLead(req("/api/lead", { method: "POST", body: { ...valid, programSlug: "nope" } }), env, programs);
  assert.equal(res.status, 404);
});
