// Shared test helpers. Test-only placeholder secrets: the strings below
// (e.g. "test-secret") are clearly-labelled test-only values used ONLY in
// tests, never in Worker code, and never a real credential.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { createHmac } from "node:crypto";
import { MockD1 } from "./mock-d1.js";
import { handlePayCreate } from "../src/pay.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const programs = JSON.parse(
  readFileSync(path.join(here, "..", "..", "assets", "data", "programs.json"), "utf8"),
);

export function makeEnv(overrides = {}) {
  return {
    DB: new MockD1(),
    SESSION_SECRET: "test-secret",
    ADMIN_SECRET: "test-admin-secret",
    FAWATERK_BASE_URL: "https://staging.fawaterk.com",
    FAWATERK_MOCK: "0",
    FAWATERK_CLIENT_ID: "test-client",
    FAWATERK_CLIENT_SECRET: "test-client-secret",
    FAWATERK_WEBHOOK_SECRET: "test-webhook-secret",
    ...overrides,
  };
}

export function req(pathname, { method = "GET", body, headers = {} } = {}) {
  return new Request(`https://worker.test${pathname}`, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export async function json(res) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { _raw: text };
  }
}

/** Create a trainee via the real handler and log in; returns { trainee, token, env }. */
export async function makeAuthedUser(env, { handleAuthRegister, handleAuthLogin }, overrides = {}) {
  const profile = {
    name: "Test User",
    phone: "+966501234567",
    email: overrides.email || "user@example.com",
    password: overrides.password || "correct-horse-battery",
  };
  const reg = await handleAuthRegister(req("/api/auth/register", { method: "POST", body: profile }), env);
  if (reg.status !== 201) throw new Error(`setup register failed: ${reg.status} ${await reg.text()}`);
  const login = await handleAuthLogin(
    req("/api/auth/login", { method: "POST", body: { email: profile.email, password: profile.password } }),
    env,
  );
  if (login.status !== 200) throw new Error(`setup login failed: ${login.status} ${await login.text()}`);
  const data = await json(login);
  return { trainee: data.trainee, token: data.token, profile };
}

export function authHeaders(token) {
  return { authorization: `Bearer ${token}` };
}

export function adminHeaders(secret = "test-admin-secret") {
  return { authorization: `Bearer ${secret}` };
}

export const WEBHOOK_SECRET = "test-webhook-secret";

/** HMAC for the documented invoice-form webhook canonical string. */
export function signInvoice({ invoiceId, invoiceKey, paymentMethod }, secret = WEBHOOK_SECRET) {
  return createHmac("sha256", secret)
    .update(`InvoiceId=${invoiceId}&InvoiceKey=${invoiceKey}&PaymentMethod=${paymentMethod}`)
    .digest("hex");
}

/** Mock fetch for the Fawaterk API: token + createTransaction (INV-100). */
export function mockFawaterkFetch() {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init });
    if (String(url).endsWith("/oauth/token")) {
      return { ok: true, status: 200, json: async () => ({ access_token: "mock-access-token" }) };
    }
    if (String(url).includes("/api/v3/createTransaction")) {
      return {
        ok: true, status: 200,
        json: async () => ({ invoiceId: "INV-100", invoiceKey: "KEY-100", paymentUrl: "https://staging.fawaterk.com/pay/INV-100" }),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  fetchFn.calls = calls;
  return fetchFn;
}

export const payBody = {
  name: "Ahmed Ali", phone: "+966501234567", email: "ahmed@example.com",
  programSlug: "pmp", mode: "live", plan: "install",
};

/** Create a paid (pending) order via the real handler; returns { data, order, fetchFn }. */
export async function createPaidOrder(env, extraBody = {}, headers = {}) {
  const fetchFn = mockFawaterkFetch();
  env.__fetch = fetchFn;
  const res = await handlePayCreate(req("/api/pay/create", { method: "POST", body: { ...payBody, ...extraBody }, headers }), env, programs);
  assertEqual200(res);
  const data = await json(res);
  const order = await env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(data.orderId).first();
  return { data, order, fetchFn };
}

async function assertEqual200(res) {
  if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${await res.clone().text().catch(() => "")}`);
}

/** A valid signed paid webhook payload for invoice INV-100 (amount 230). */
export function paidPayload(overrides = {}) {
  const base = {
    InvoiceId: "INV-100", InvoiceKey: "KEY-100", PaymentMethod: "card",
    TransactionId: "TX-100", status: "paid", amount: 230,
  };
  const payload = { ...base, ...overrides };
  payload.hashKey = signInvoice({ invoiceId: payload.InvoiceId, invoiceKey: payload.InvoiceKey, paymentMethod: payload.PaymentMethod });
  return payload;
}
