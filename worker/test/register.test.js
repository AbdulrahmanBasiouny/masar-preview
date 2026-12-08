import test from "node:test";
import assert from "node:assert/strict";
import { handleRegister } from "../src/register.js";
import { makeEnv, programs, req, json } from "./helpers.js";

const valid = {
  name: "Ahmed Ali",
  phone: "+966501234567",
  email: "ahmed@example.com",
  programSlug: "pmp",
  mode: "live",
};

test("register: valid registration returns 201 with reference + amounts from programs.json", async () => {
  const env = makeEnv();
  const res = await handleRegister(req("/api/register", { method: "POST", body: valid }), env, programs);
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.match(data.reference, /^REG-\d{4}-[A-Z0-9]{6}$/);
  assert.equal(data.status, "pending");
  assert.equal(data.amountSar, 1150);
  assert.equal(data.firstPaymentSar, 230);
  assert.equal(data.remainingSar, 920);
  assert.equal(data.programSlug, "pmp");
  const stored = await env.DB.prepare("SELECT * FROM registrations WHERE reference = ?").bind(data.reference).first();
  assert.equal(stored.crm_forward, "not-connected");
  assert.equal(stored.amount_sar, 1150);
  assert.equal(stored.plan, "install");
});

test("register: full plan returns the full amount now", async () => {
  const env = makeEnv();
  const res = await handleRegister(req("/api/register", { method: "POST", body: { ...valid, plan: "full" } }), env, programs);
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.equal(data.firstPaymentSar, 1150);
  assert.equal(data.remainingSar, 0);
});

test("register: missing fields -> 400 with field errors", async () => {
  const env = makeEnv();
  const res = await handleRegister(req("/api/register", { method: "POST", body: { name: "A" } }), env, programs);
  assert.equal(res.status, 400);
  const data = await json(res);
  assert.equal(data.error, "validation_failed");
  assert.ok(data.errors.some((e) => e.field === "phone"));
  assert.ok(data.errors.some((e) => e.field === "email"));
  assert.ok(data.errors.some((e) => e.field === "programSlug"));
});

test("register: bad email / bad phone -> 400", async () => {
  const env = makeEnv();
  const res = await handleRegister(
    req("/api/register", { method: "POST", body: { ...valid, email: "not-an-email", phone: "12" } }),
    env, programs,
  );
  assert.equal(res.status, 400);
  const data = await json(res);
  assert.ok(data.errors.some((e) => e.field === "email"));
  assert.ok(data.errors.some((e) => e.field === "phone"));
});

test("register: invalid mode -> 400", async () => {
  const env = makeEnv();
  const res = await handleRegister(req("/api/register", { method: "POST", body: { ...valid, mode: "online" } }), env, programs);
  assert.equal(res.status, 400);
});

test("register: TBD program rejected with 400 price_not_determined", async () => {
  const env = makeEnv();
  const res = await handleRegister(req("/api/register", { method: "POST", body: { ...valid, programSlug: "grcp" } }), env, programs);
  assert.equal(res.status, 400);
  const data = await json(res);
  assert.equal(data.error, "price_not_determined");
  assert.match(data.detail, /determined before payment/);
  const rows = await env.DB.prepare("SELECT * FROM registrations").bind().all();
  assert.equal(rows.results.length, 0);
});

test("register: unknown program -> 404", async () => {
  const env = makeEnv();
  const res = await handleRegister(req("/api/register", { method: "POST", body: { ...valid, programSlug: "nope" } }), env, programs);
  assert.equal(res.status, 404);
});

test("register: free program -> amount 0, status free", async () => {
  const env = makeEnv();
  const res = await handleRegister(
    req("/api/register", { method: "POST", body: { ...valid, programSlug: "risk-management-workshop" } }),
    env, programs,
  );
  assert.equal(res.status, 201);
  const data = await json(res);
  assert.equal(data.status, "free");
  assert.equal(data.amountSar, 0);
  assert.equal(data.firstPaymentSar, 0);
});

test("register: marketer id is sanitised (letters/digits/space/-_. only, max 64)", async () => {
  const env = makeEnv();
  const res = await handleRegister(
    req("/api/register", { method: "POST", body: { ...valid, marketerId: "marketer-1<script>alert(1)</script>" } }),
    env, programs,
  );
  assert.equal(res.status, 201);
  const data = await json(res);
  const stored = await env.DB.prepare("SELECT * FROM registrations WHERE reference = ?").bind(data.reference).first();
  assert.equal(stored.marketer_id, "marketer-1scriptalert1script");
  assert.doesNotMatch(stored.marketer_id, /[<>]/);
});
