import test from "node:test";
import assert from "node:assert/strict";
import {
  handleAuthChangePassword, handleAuthLogin, handleAuthLogout, handleAuthMe,
  handleAuthRegister, handleMeDashboard, handleMeEnrolments, handleMeOrders,
  handleMeRegistrations,
} from "../src/auth.js";
import { handlePayCreate, handlePayWebhook } from "../src/pay.js";
import { handleRegister } from "../src/register.js";
import { handleLead } from "../src/register.js";
import {
  authHeaders, createPaidOrder, makeAuthedUser, makeEnv, paidPayload,
  payBody, programs, req, json, signInvoice,
} from "./helpers.js";

async function userWithPaidOrder(env, email) {
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email });
  const { data, order } = await createPaidOrder(env, { traineeId: trainee.id, email }, authHeaders(token));
  const wh = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: paidPayload() }), env, programs);
  assert.equal(wh.status, 200);
  return { token, trainee, orderId: data.orderId, order };
}

/** A second mock Fawaterk that issues a DIFFERENT invoice (INV-200), so
 *  two users in one env never share an invoice id. */
function mockFawaterkFetch200() {
  return async (url) => {
    if (String(url).endsWith("/oauth/token")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "mock-access-token" }) };
    }
    if (String(url).includes("/api/v3/createTransaction")) {
      return {
        ok: true, status: 200,
        json: async () => ({ invoiceId: "INV-200", invoiceKey: "KEY-200", paymentUrl: "https://staging.fawaterk.com/pay/INV-200" }),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

test("security (IDOR): user A CANNOT see user B's orders/enrolments/registrations — with real data on both sides", async () => {
  const env = makeEnv();
  const a = await userWithPaidOrder(env, "a@example.com"); // PMP live, INV-100, paid
  // B: PMP self-study, INV-200, paid — a full parallel paid journey.
  const b = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "b@example.com" });
  env.__fetch = mockFawaterkFetch200();
  const bPay = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...payBody, email: "b@example.com", programSlug: "pmp", mode: "self", plan: "install", traineeId: b.trainee.id }, headers: authHeaders(b.token) }),
    env, programs,
  );
  assert.equal(bPay.status, 200);
  const bData = await json(bPay);
  assert.equal(bData.amountSar, 120, "PMP self install first payment");
  const bPayload = {
    InvoiceId: "INV-200", InvoiceKey: "KEY-200", PaymentMethod: "card",
    TransactionId: "TX-200", status: "paid", amount: 120,
  };
  bPayload.hashKey = signInvoice({ invoiceId: "INV-200", invoiceKey: "KEY-200", paymentMethod: "card" });
  const bWh = await handlePayWebhook(req("/api/pay/webhook", { method: "POST", body: bPayload }), env, programs);
  assert.equal(bWh.status, 200);
  // Both dashboards now hold a paid order + an active enrolment — each
  // must contain ONLY its own rows.
  const dashA = await json(await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(a.token) }), env));
  const dashB = await json(await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(b.token) }), env));
  assert.equal(dashA.trainee.email, "a@example.com");
  assert.equal(dashB.trainee.email, "b@example.com");
  assert.equal(dashA.orders.length, 1);
  assert.equal(dashA.orders[0].id, a.orderId);
  assert.equal(dashA.orders[0].status, "paid");
  assert.equal(dashB.orders.length, 1);
  assert.equal(dashB.orders[0].id, bData.orderId);
  assert.equal(dashB.orders[0].status, "paid");
  assert.ok(!dashA.orders.some((o) => o.id === bData.orderId), "A's dashboard must not contain B's order");
  assert.ok(!dashB.orders.some((o) => o.id === a.orderId), "B's dashboard must not contain A's order");
  assert.equal(dashA.enrolments.length, 1, "A has the paid enrolment");
  assert.equal(dashB.enrolments.length, 1, "B has the paid enrolment");
  assert.equal(dashA.enrolments[0].trainee_id, a.trainee.id);
  assert.equal(dashB.enrolments[0].trainee_id, b.trainee.id);
  assert.ok(!JSON.stringify(dashB).includes(a.orderId), "B's whole dashboard payload contains nothing of A's");
  assert.ok(!JSON.stringify(dashA).includes(bData.orderId), "A's whole dashboard payload contains nothing of B's");
  const regsA = await json(await handleMeRegistrations(req("/api/me/registrations", { headers: authHeaders(a.token) }), env));
  assert.equal(regsA.registrations.length, 1);
  assert.equal(regsA.registrations[0].email, "a@example.com");
  const ordersB = await json(await handleMeOrders(req("/api/me/orders", { headers: authHeaders(b.token) }), env));
  assert.equal(ordersB.orders.length, 1);
  assert.equal(ordersB.orders[0].id, bData.orderId);
  const enrA = await json(await handleMeEnrolments(req("/api/me/enrolments", { headers: authHeaders(a.token) }), env));
  assert.equal(enrA.enrolments.length, 1);
  assert.equal(enrA.enrolments[0].trainee_id, a.trainee.id);
});

test("security (session): logout revokes ONLY that session — other devices keep working; the token then 401s everywhere", async () => {
  const env = makeEnv();
  const { trainee, profile } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const login2 = await handleAuthLogin(req("/api/auth/login", { method: "POST", body: { email: profile.email, password: profile.password } }), env);
  const token2 = (await json(login2)).token;
  const { token: token1 } = await (async () => {
    const login1 = await handleAuthLogin(req("/api/auth/login", { method: "POST", body: { email: profile.email, password: profile.password } }), env);
    return { token: (await json(login1)).token };
  })();
  const out = await handleAuthLogout(req("/api/auth/logout", { method: "POST", headers: authHeaders(token1) }), env);
  assert.equal(out.status, 200);
  // token1 is dead on every endpoint...
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token1) }), env)).status, 401);
  assert.equal((await handleMeDashboard(req("/api/me/dashboard", { headers: authHeaders(token1) }), env)).status, 401);
  // ...a second logout with it is also 401 (nothing to revoke)...
  assert.equal((await handleAuthLogout(req("/api/auth/logout", { method: "POST", headers: authHeaders(token1) }), env)).status, 401);
  // ...but token2 (another device) still works.
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token2) }), env)).status, 200);
  void trainee;
});

test("security (session): logout without a token -> 401", async () => {
  const env = makeEnv();
  assert.equal((await handleAuthLogout(req("/api/auth/logout", { method: "POST" }), env)).status, 401);
});

test("security (session): change-password revokes ALL sessions and the old password stops working", async () => {
  const env = makeEnv();
  const { profile } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const login = async (password) => handleAuthLogin(req("/api/auth/login", { method: "POST", body: { email: profile.email, password } }), env);
  const t1 = (await json(await login(profile.password))).token;
  const t2 = (await json(await login(profile.password))).token;
  const changed = await handleAuthChangePassword(
    req("/api/auth/change-password", { method: "POST", body: { currentPassword: profile.password, newPassword: "brand-new-password-1" }, headers: authHeaders(t1) }),
    env,
  );
  assert.equal(changed.status, 200);
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(t1) }), env)).status, 401, "the session used for the change is revoked too");
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(t2) }), env)).status, 401, "other sessions are revoked too");
  assert.equal((await login(profile.password)).status, 401, "old password no longer works");
  const relogin = await login("brand-new-password-1");
  assert.equal(relogin.status, 200, "new password works");
});

test("security (session): change-password with a WRONG current password -> 401 and nothing changes", async () => {
  const env = makeEnv();
  const { token, profile } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const res = await handleAuthChangePassword(
    req("/api/auth/change-password", { method: "POST", body: { currentPassword: "wrong-password", newPassword: "brand-new-password-1" }, headers: authHeaders(token) }),
    env,
  );
  assert.equal(res.status, 401);
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token) }), env)).status, 200, "session survives a failed change");
  const login = await handleAuthLogin(req("/api/auth/login", { method: "POST", body: { email: profile.email, password: profile.password } }), env);
  assert.equal(login.status, 200, "old password still works");
});

test("security (session): change-password to the SAME password -> 400; without auth -> 401", async () => {
  const env = makeEnv();
  const { token, profile } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  const same = await handleAuthChangePassword(
    req("/api/auth/change-password", { method: "POST", body: { currentPassword: profile.password, newPassword: profile.password }, headers: authHeaders(token) }),
    env,
  );
  assert.equal(same.status, 400);
  const noAuth = await handleAuthChangePassword(
    req("/api/auth/change-password", { method: "POST", body: { currentPassword: profile.password, newPassword: "x".repeat(12) } }),
    env,
  );
  assert.equal(noAuth.status, 401);
});

test("security (session): a session persists across many calls until it expires", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin });
  for (let i = 0; i < 5; i++) {
    const me = await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token) }), env);
    assert.equal(me.status, 200);
    assert.equal((await json(me)).trainee.id, trainee.id);
  }
  // Still valid 1 second before expiry...
  const sessionId = Buffer.from(token.split(".")[0], "base64url").toString("utf8");
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?")
    .bind(new Date(Date.now() + 1000).toISOString(), sessionId).run();
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token) }), env)).status, 200);
  // ...and dead 1 second after.
  await env.DB.prepare("UPDATE sessions SET expires_at = ? WHERE id = ?")
    .bind(new Date(Date.now() - 1000).toISOString(), sessionId).run();
  assert.equal((await handleAuthMe(req("/api/auth/me", { headers: authHeaders(token) }), env)).status, 401);
});

test("security (validation): non-string / wrong-type fields are 400s, not crashes or coercions", async () => {
  const env = makeEnv();
  const cases = [
    [handleRegister, { name: 123, phone: "+966501234567", email: "a@example.com", programSlug: "pmp" }],
    [handleRegister, { name: "Ahmed", phone: "+966501234567", email: "a@example.com", programSlug: ["pmp"] }],
    [handleRegister, { name: "Ahmed", phone: "+966501234567", email: "a@example.com", programSlug: "pmp", mode: 7 }],
    [handleRegister, { name: "Ahmed", phone: "+966501234567", email: "a@example.com", programSlug: "pmp", plan: true }],
    [handleRegister, { name: "Ahmed", phone: "+966501234567", email: "a@example.com", programSlug: "pmp", marketerId: 42 }],
  ];
  for (const [handler, body] of cases) {
    const res = await handler(req("/api/register", { method: "POST", body }), env, programs);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    assert.equal((await json(res)).error, "validation_failed");
  }
  // Array body (not an object).
  const arrayRes = await handleRegister(
    new Request("https://worker.test/api/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([{ name: "x" }]) }),
    env, programs,
  );
  assert.equal(arrayRes.status, 400);
  // pay/create: non-string traineeId.
  const payBad = await handlePayCreate(req("/api/pay/create", { method: "POST", body: { ...payBody, traineeId: 123 } }), env, programs);
  assert.equal(payBad.status, 400);
  // lead: overlong email.
  const leadBad = await handleLead(req("/api/lead", { method: "POST", body: { name: "A B", phone: "+966501234567", email: `${"a".repeat(250)}@example.com`, programSlug: "grcp" } }), env, programs);
  assert.equal(leadBad.status, 400);
});

test("security (validation): overlong passwords are rejected (PBKDF2 DoS guard); unknown amount fields stay ignored", async () => {
  const env = makeEnv();
  const longPw = await handleAuthRegister(
    req("/api/auth/register", { method: "POST", body: { name: "Test User", phone: "+966501234567", email: "long@example.com", password: "x".repeat(129) } }),
    env,
  );
  assert.equal(longPw.status, 400);
  const longLogin = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: "a@example.com", password: "x".repeat(129) } }),
    env,
  );
  assert.equal(longLogin.status, 400);
  // Browser-supplied amounts are still IGNORED (not rejected): the
  // server-side amount is the contract (see pay.test.js).
  const { data } = await createPaidOrder(env, { amount: 1, amountSar: 999999 });
  assert.equal(data.amountSar, 230);
});

test("security (TBD): TBD pay/create is rejected even for an authenticated user", async () => {
  const env = makeEnv();
  const { token, trainee } = await makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, { email: "tbd@example.com" });
  const res = await handlePayCreate(
    req("/api/pay/create", { method: "POST", body: { ...payBody, programSlug: "grcp", traineeId: trainee.id }, headers: authHeaders(token) }),
    env, programs,
  );
  assert.equal(res.status, 400);
  assert.equal((await json(res)).error, "price_not_determined");
});
