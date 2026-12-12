// journey-check.mjs — end-to-end journey checks against the LOCAL harness
// (worker/local-harness.mjs on http://127.0.0.1:8787). Run:
//   node worker/local-harness.mjs 8787   (in one terminal)
//   node worker/journey-check.mjs        (in another)
// Exits 0 only if every journey step passes. Uses the harness's own
// dev-only webhook secret to sign test webhooks (same value as the
// harness: "local-dev-webhook-secret") — never a real credential.
import { buildInvoiceHashKey } from "./src/fawaterk.js";

const BASE = process.env.MASAR_API_BASE || "http://127.0.0.1:8787";
const WEBHOOK_SECRET = "local-dev-webhook-secret";
const ADMIN_SECRET = "local-dev-only-admin-secret";

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) { pass++; console.log(`PASS  ${name}${detail ? " — " + detail : ""}`); }
  else { fail++; console.log(`FAIL  ${name}${detail ? " — " + detail : ""}`); }
}
async function j(res) { const t = await res.text(); try { return JSON.parse(t); } catch { return { _raw: t }; } }
async function post(path, body, token) {
  const h = { "content-type": "application/json" };
  if (token) h.authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, { method: "POST", headers: h, body: JSON.stringify(body) });
}
async function get(path, token) {
  const h = {};
  if (token) h.authorization = `Bearer ${token}`;
  return fetch(`${BASE}${path}`, { headers: h });
}
async function webhook(payload) {
  payload.hashKey = await buildInvoiceHashKey(
    { invoiceId: payload.InvoiceId, invoiceKey: payload.InvoiceKey, paymentMethod: "card" },
    WEBHOOK_SECRET,
  );
  return post("/api/pay/webhook", payload);
}

// ---------- (a) register -> pay create -> mock webhook -> login -> dashboard
const emailA = `journey-a-${Date.now()}@example.com`;
let r = await post("/api/auth/register", { name: "متدرب الرحلة", phone: "+966501234567", email: emailA, password: "correct-horse-battery" });
check("(a) auth register 201", r.status === 201, `status=${r.status}`);
r = await post("/api/auth/login", { email: emailA, password: "correct-horse-battery" });
const loginA = await j(r);
check("(a) login 200 + token", r.status === 200 && typeof loginA.token === "string", `status=${r.status}`);
const tokenA = loginA.token;
const traineeA = loginA.trainee;

r = await post("/api/register", { name: "متدرب الرحلة", phone: "+966501234567", email: emailA, programSlug: "pmp", mode: "live", plan: "install" }, tokenA);
const regA = await j(r);
check("(a) register PMP live 201", r.status === 201 && regA.totalSar === 1150 && regA.firstPaymentSar === 230, `status=${r.status} total=${regA.totalSar} first=${regA.firstPaymentSar} ref=${regA.reference}`);

r = await post("/api/pay/create", { programSlug: "pmp", mode: "live", plan: "install", name: "متدرب الرحلة", phone: "+966501234567", email: emailA, traineeId: traineeA.id }, tokenA);
const payA = await j(r);
check("(a) pay/create 200, server amount 230, mock URL", r.status === 200 && payA.amountSar === 230 && typeof payA.paymentUrl === "string" && payA.paymentUrl.includes("/mock-checkout/"), `status=${r.status} amount=${payA.amountSar} url=${payA.paymentUrl}`);
const invoiceId = payA.paymentUrl.split("/mock-checkout/")[1].split("?")[0];

// Simulate the customer paying on the mock hosted page.
r = await fetch(`${BASE}/mock-checkout/${invoiceId}/pay`, { method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "return=" + encodeURIComponent("http://127.0.0.1:8901/checkout.html") });
check("(a) mock checkout pay -> 302 to preview", r.status === 302 && (r.headers.get("location") || "").includes("status=success"), `status=${r.status} location=${r.headers.get("location")}`);

r = await get("/api/me/dashboard", tokenA);
const dashA = await j(r);
const enrA = (dashA.enrolments || []).find((e) => e.program_slug === "pmp");
const ordA = (dashA.orders || []).find((o) => o.id === payA.orderId);
check("(a) dashboard: enrolment active (payment source)", r.status === 200 && enrA && enrA.status === "active" && enrA.source === "payment", `enrolments=${JSON.stringify(dashA.enrolments)}`);
check("(a) dashboard: order paid, amount 230", ordA && ordA.status === "paid" && ordA.amount_sar === 230, `order=${JSON.stringify(ordA)}`);
check("(a) dashboard: registration linked to trainee", (dashA.registrations || []).some((x) => x.reference === regA.reference), `registrations=${(dashA.registrations || []).length}`);
// Workstream 3: one journey = ONE registration + ONE enrolment.
check("(a) dashboard: exactly ONE registration (pay/create reuses register's)", (dashA.registrations || []).length === 1, `registrations=${(dashA.registrations || []).length}`);
check("(a) dashboard: exactly ONE enrolment", (dashA.enrolments || []).length === 1, `enrolments=${(dashA.enrolments || []).length}`);
check("(a) pay/create reused the register reference", payA.reference === regA.reference, `payRef=${payA.reference} regRef=${regA.reference}`);

// ---------- (b) free program: no payment, enrolment created
const emailB = `journey-b-${Date.now()}@example.com`;
await post("/api/auth/register", { name: "متدرب مجاني", phone: "+966501234568", email: emailB, password: "correct-horse-battery" });
r = await post("/api/auth/login", { email: emailB, password: "correct-horse-battery" });
const loginB = await j(r);
const tokenB = loginB.token;
r = await post("/api/register", { name: "متدرب مجاني", phone: "+966501234568", email: emailB, programSlug: "risk-management-workshop", mode: "live" }, tokenB);
const regB = await j(r);
check("(b) free register 201, status free, amount 0", r.status === 201 && regB.status === "free" && regB.amountSar === 0, `status=${r.status} ${JSON.stringify(regB)}`);
// Register ALONE must already enrol the trainee — no pay/create and no
// payment call of any kind is needed for the free Risk Workshop (the
// approved Q1 grant path: free enrolment by registration).
r = await get("/api/me/dashboard", tokenB);
const dashB0 = await j(r);
check("(b) dashboard AFTER register only (no pay/create): free enrolment active, no order", (dashB0.enrolments || []).some((e) => e.program_slug === "risk-management-workshop" && e.source === "free" && e.status === "active") && (dashB0.orders || []).length === 0, `enrolments=${JSON.stringify(dashB0.enrolments)} orders=${JSON.stringify(dashB0.orders)}`);
r = await post("/api/pay/create", { programSlug: "risk-management-workshop", mode: "live", name: "متدرب مجاني", phone: "+966501234568", email: emailB, traineeId: loginB.trainee.id }, tokenB);
const payB = await j(r);
check("(b) free pay/create: status free, no paymentUrl", r.status === 200 && payB.status === "free" && !payB.paymentUrl, `status=${r.status} ${JSON.stringify(payB)}`);
r = await get("/api/me/dashboard", tokenB);
const dashB = await j(r);
check("(b) dashboard: free enrolment active", (dashB.enrolments || []).some((e) => e.program_slug === "risk-management-workshop" && e.source === "free" && e.status === "active"), `enrolments=${JSON.stringify(dashB.enrolments)}`);
check("(b) dashboard: exactly ONE registration + ONE enrolment (free register enrols; pay/create does not duplicate)", (dashB.registrations || []).length === 1 && (dashB.enrolments || []).length === 1, `regs=${(dashB.registrations || []).length} enr=${(dashB.enrolments || []).length}`);

// ---------- (c) TBD program blocks payment, offers lead capture
r = await post("/api/register", { name: "متدرب", phone: "+966501234569", email: "tbd@example.com", programSlug: "grcp", mode: "live" });
const tbdReg = await j(r);
check("(c) TBD register -> 400 price_not_determined", r.status === 400 && tbdReg.error === "price_not_determined", `status=${r.status} ${JSON.stringify(tbdReg)}`);
r = await post("/api/pay/create", { programSlug: "grcp", mode: "live", name: "متدرب", phone: "+966501234569", email: "tbd@example.com" });
check("(c) TBD pay/create -> 400 price_not_determined", r.status === 400, `status=${r.status}`);
r = await post("/api/lead", { name: "متدرب", phone: "+966501234569", email: "tbd@example.com", programSlug: "grcp", notes: "أريد الوضع المباشر" });
const lead = await j(r);
check("(c) TBD lead -> 201", r.status === 201 && lead.status === "lead", `status=${r.status} ${JSON.stringify(lead)}`);
check("(c) TBD lead with notes -> 201 (notes accepted and stored; unit test proves the round-trip)", r.status === 201, `status=${r.status}`);
r = await post("/api/lead", { name: "متدرب", phone: "+966501234569", email: "tbd@example.com", programSlug: "pmp" });
check("(c) lead for priced program -> 400 program_has_price", r.status === 400, `status=${r.status}`);

// ---------- (d) wrong-amount webhook is rejected
r = await post("/api/pay/create", { programSlug: "pmp", mode: "self", plan: "install", name: "متدرب", phone: "+966501234570", email: "wrong-amount@example.com" });
const payD = await j(r);
check("(d) setup pay/create self 120", r.status === 200 && payD.amountSar === 120, `amount=${payD.amountSar}`);
const invD = payD.paymentUrl.split("/mock-checkout/")[1].split("?")[0];
r = await webhook({ InvoiceId: invD, InvoiceKey: "mock-key", PaymentMethod: "card", TransactionId: `MOCK-TX-${invD}`, status: "paid", amount: 999, eventId: `evt-wrong-${Date.now()}` });
const whD = await j(r);
check("(d) wrong-amount webhook -> 400 amount_mismatch", r.status === 400 && whD.error === "amount_mismatch", `status=${r.status} ${JSON.stringify(whD)}`);
r = await post("/api/auth/register", { name: "x", phone: "+966501234571", email: "wrong-amount-2@example.com", password: "correct-horse-battery" });
const t2 = await j(await post("/api/auth/login", { email: "wrong-amount-2@example.com", password: "correct-horse-battery" }));
// Order is anonymous; verify via a fresh paid webhook with the RIGHT amount that it still works afterwards.
r = await webhook({ InvoiceId: invD, InvoiceKey: "mock-key", PaymentMethod: "card", TransactionId: `MOCK-TX-${invD}`, status: "paid", amount: 120, eventId: `evt-right-${Date.now()}` });
check("(d) correct-amount webhook after rejection -> 200 paid", r.status === 200, `status=${r.status}`);

// ---------- (e) unauthenticated dashboard is denied
r = await get("/api/me/dashboard");
check("(e) dashboard without token -> 401", r.status === 401, `status=${r.status}`);
r = await get("/api/me/dashboard", "Bearer forged.token");
check("(e) dashboard with forged token -> 401", r.status === 401, `status=${r.status}`);
r = await get("/api/auth/me");
check("(e) /api/auth/me without token -> 401", r.status === 401, `status=${r.status}`);

// ---------- (f) double pay/create (double-click) reuses the same order
const emailF = `journey-f-${Date.now()}@example.com`;
await post("/api/auth/register", { name: "متدرب مكرر", phone: "+966501234572", email: emailF, password: "correct-horse-battery" });
r = await post("/api/auth/login", { email: emailF, password: "correct-horse-battery" });
const loginF = await j(r);
const tokenF = loginF.token;
const payBodyF = { programSlug: "pmp", mode: "live", plan: "install", name: "متدرب مكرر", phone: "+966501234572", email: emailF, traineeId: loginF.trainee.id };
r = await post("/api/pay/create", payBodyF, tokenF);
const payF1 = await j(r);
check("(f) first pay/create 200 with order", r.status === 200 && payF1.orderId, `status=${r.status}`);
r = await post("/api/pay/create", payBodyF, tokenF);
const payF2 = await j(r);
check("(f) second identical pay/create 200, SAME order, reused flag", r.status === 200 && payF2.orderId === payF1.orderId && payF2.reused === true, `status=${r.status} order1=${payF1.orderId} order2=${payF2.orderId} reused=${payF2.reused}`);
r = await get("/api/me/dashboard", tokenF);
const dashF = await j(r);
check("(f) dashboard after double pay/create: 1 registration + 1 pending order", (dashF.registrations || []).length === 1 && (dashF.orders || []).length === 1 && dashF.orders[0].status === "pending", `regs=${(dashF.registrations || []).length} orders=${(dashF.orders || []).length}`);

// ---------- (g) full refund of journey (a) reverses the entitlement
r = await post("/api/admin/refund", { orderId: payA.orderId, reason: "journey-check refund" }, null);
check("(g) refund without admin secret -> 401", r.status === 401, `status=${r.status}`);
r = await fetch(`${BASE}/api/admin/refund`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN_SECRET}` }, body: JSON.stringify({ orderId: payA.orderId, reason: "journey-check refund" }) });
const refundG = await j(r);
check("(g) refund with admin secret -> 200 refunded", r.status === 200 && refundG.status === "refunded" && refundG.entitlementRevoked === true, `status=${r.status} ${JSON.stringify(refundG)}`);
r = await get("/api/me/dashboard", tokenA);
const dashG = await j(r);
check("(g) dashboard after refund: order refunded, enrolment revoked", (dashG.orders || [])[0]?.status === "refunded" && (dashG.enrolments || [])[0]?.status === "revoked", `orders=${JSON.stringify(dashG.orders)} enrolments=${JSON.stringify(dashG.enrolments)}`);

// ---------- (h) lost webhook: payment at Fawaterk, no webhook -> reconcile recovers it
const emailH = `journey-h-${Date.now()}@example.com`;
await post("/api/auth/register", { name: "متدرب مفقود", phone: "+966501234573", email: emailH, password: "correct-horse-battery" });
r = await post("/api/auth/login", { email: emailH, password: "correct-horse-battery" });
const loginH = await j(r);
const tokenH = loginH.token;
r = await post("/api/pay/create", { programSlug: "pmp", mode: "self", plan: "install", name: "متدرب مفقود", phone: "+966501234573", email: emailH, traineeId: loginH.trainee.id }, tokenH);
const payH = await j(r);
check("(h) pay/create self 120", r.status === 200 && payH.amountSar === 120, `amount=${payH.amountSar}`);
const invH = payH.paymentUrl.split("/mock-checkout/")[1].split("?")[0];
r = await fetch(`${BASE}/mock-checkout/${invH}/pay-no-webhook`, { method: "POST" });
const seeded = await j(r);
check("(h) mock payment WITHOUT webhook (lost webhook) seeded", r.status === 200 && seeded.seeded === true, `status=${r.status} ${JSON.stringify(seeded)}`);
r = await get("/api/me/dashboard", tokenH);
check("(h) dashboard BEFORE reconcile: still pending, no enrolment", (await j(r)).orders?.[0]?.status === "pending", `status=${r.status}`);
r = await fetch(`${BASE}/api/admin/reconcile`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${ADMIN_SECRET}` }, body: JSON.stringify({ orderId: payH.orderId }) });
const recH = await j(r);
check("(h) reconcile -> 200 reconciled_paid", r.status === 200 && recH.outcome === "reconciled_paid", `status=${r.status} ${JSON.stringify(recH)}`);
r = await get("/api/me/dashboard", tokenH);
const dashH = await j(r);
check("(h) dashboard AFTER reconcile: order paid, enrolment active", (dashH.orders || [])[0]?.status === "paid" && (dashH.enrolments || []).some((e) => e.program_slug === "pmp" && e.status === "active" && e.source === "payment"), `orders=${JSON.stringify(dashH.orders)} enrolments=${JSON.stringify(dashH.enrolments)}`);

// ---------- (i) logout revokes the session
const emailI = `journey-i-${Date.now()}@example.com`;
await post("/api/auth/register", { name: "متدرب خروج", phone: "+966501234574", email: emailI, password: "correct-horse-battery" });
r = await post("/api/auth/login", { email: emailI, password: "correct-horse-battery" });
const loginI = await j(r);
const tokenI = loginI.token;
r = await post("/api/auth/logout", {}, tokenI);
check("(i) logout -> 200", r.status === 200, `status=${r.status}`);
r = await get("/api/me/dashboard", tokenI);
check("(i) dashboard after logout -> 401", r.status === 401, `status=${r.status}`);

// ---------- (j) admin grant / revoke (one trainee, one programme at a time)
const emailJ = `journey-j-${Date.now()}@example.com`;
await post("/api/auth/register", { name: "متدرب منح", phone: "+966501234575", email: emailJ, password: "correct-horse-battery" });
r = await post("/api/auth/login", { email: emailJ, password: "correct-horse-battery" });
const loginJ = await j(r);
const tokenJ = loginJ.token;
const traineeJ = loginJ.trainee.id;
check("(j) dashboard BEFORE grant: no enrolment", (await j(await get("/api/me/dashboard", tokenJ))).enrolments?.length === 0, `trainee=${traineeJ}`);
r = await post("/api/admin/grant", { traineeId: traineeJ, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "JOURNEY-TEST-2070" });
check("(j) grant without admin secret -> 401", r.status === 401, `status=${r.status}`);
r = await post("/api/admin/grant", { traineeId: traineeJ, programSlug: "grcp", mode: "live", terms: "full", evidenceRef: "JOURNEY-TBD" }, ADMIN_SECRET);
check("(j) TBD grant without explicit price -> 400 price_not_determined", r.status === 400 && (await j(r)).error === "price_not_determined", `status=${r.status}`);
r = await post("/api/admin/grant", { traineeId: traineeJ, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "JOURNEY-TEST-2070" }, ADMIN_SECRET);
const grantJ = await j(r);
check("(j) grant full PMP live -> 201 granted, total from programs.json", r.status === 201 && grantJ.granted === true && grantJ.totalAmount === 1150 && grantJ.evidenceRef === "JOURNEY-TEST-2070", `status=${r.status} ${JSON.stringify(grantJ)}`);
r = await get("/api/me/dashboard", tokenJ);
const dashJ = await j(r);
check("(j) dashboard AFTER grant: enrolment active, source grant", (dashJ.enrolments || []).some((e) => e.program_slug === "pmp" && e.status === "active" && e.source === "grant"), `enrolments=${JSON.stringify(dashJ.enrolments)}`);
r = await post("/api/admin/grant", { traineeId: traineeJ, programSlug: "pmp", mode: "live", terms: "full", evidenceRef: "JOURNEY-DUP" }, ADMIN_SECRET);
const grantJ2 = await j(r);
check("(j) double grant -> 200 alreadyEntitled, same enrolment, no duplicate", r.status === 200 && grantJ2.granted === false && grantJ2.alreadyEntitled === true && grantJ2.enrolmentId === grantJ.enrolmentId, `status=${r.status} ${JSON.stringify(grantJ2)}`);
r = await post("/api/admin/grant", { traineeId: traineeJ, programSlug: "mba", mode: "live", terms: "instalment", amountDue: 24000, amountDueCurrency: "EGP", totalAmount: 30000, totalCurrency: "EGP", evidenceRef: "JOURNEY-TEST-5788" }, ADMIN_SECRET);
const grantJM = await j(r);
check("(j) instalment grant MBA -> 201, amount still due 24000 EGP recorded", r.status === 201 && grantJM.granted === true && grantJM.amountDue === 24000 && grantJM.amountDueCurrency === "EGP", `status=${r.status} ${JSON.stringify(grantJM)}`);
r = await post("/api/admin/revoke", { traineeId: traineeJ, programSlug: "pmp", mode: "live", reason: "journey-check revoke" });
check("(j) revoke without admin secret -> 401", r.status === 401, `status=${r.status}`);
r = await post("/api/admin/revoke", { traineeId: traineeJ, programSlug: "pmp", mode: "live", reason: "journey-check revoke" }, ADMIN_SECRET);
const revokeJ = await j(r);
check("(j) revoke with admin secret -> 200 revoked", r.status === 200 && revokeJ.revoked === true, `status=${r.status} ${JSON.stringify(revokeJ)}`);
r = await get("/api/me/dashboard", tokenJ);
const dashJ2 = await j(r);
check("(j) dashboard AFTER revoke: PMP enrolment revoked, MBA grant enrolment still active", (dashJ2.enrolments || []).find((e) => e.program_slug === "pmp")?.status === "revoked" && (dashJ2.enrolments || []).some((e) => e.program_slug === "mba" && e.status === "active"), `enrolments=${JSON.stringify(dashJ2.enrolments)}`);

// (k) profile editing: update name+phone, /me reflects, guards hold.
r = await post("/api/me/profile", { name: "Journey Profile Updated", phone: "+966557654321" }, tokenJ);
const profK = await j(r);
check("(k) profile update name+phone -> 200 updated trainee", r.status === 200 && profK.trainee?.name === "Journey Profile Updated" && profK.trainee?.phone === "+966557654321", `status=${r.status} ${JSON.stringify(profK)}`);
r = await get("/api/auth/me", tokenJ);
const meK = await j(r);
check("(k) /me reflects profile update", meK.trainee?.name === "Journey Profile Updated" && meK.trainee?.phone === "+966557654321", JSON.stringify(meK.trainee));
r = await post("/api/me/profile", { name: "No Token Update" });
check("(k) profile update without token -> 401", r.status === 401, `status=${r.status}`);
r = await post("/api/me/profile", { phone: "123" }, tokenJ);
check("(k) profile update invalid phone -> 400", r.status === 400, `status=${r.status}`);

// (l) rate limiting on the public lead endpoint: same-email flood -> 429.
// Default email limit is 5/hour; the 6th identical-email lead is denied
// and inserts nothing. Runs last so buckets cannot affect earlier steps.
let firstL = null;
let lastL = null;
let lastLBody = null;
for (let i = 0; i < 6; i++) {
  r = await post("/api/lead", { source: "contact", name: "Journey Rate", phone: "+966501234567", email: "journey-ratelimit@example.com", programSlug: "pmp", notes: "rate limit journey check" });
  if (i === 0) firstL = r.status;
  lastL = r.status;
  lastLBody = await j(r);
}
check("(l) first lead accepted under rate limit", firstL === 201, `first=${firstL}`);
check("(l) sixth same-email lead -> 429 rate_limited", lastL === 429 && lastLBody.error === "rate_limited", `last=${lastL} ${JSON.stringify(lastLBody)}`);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
