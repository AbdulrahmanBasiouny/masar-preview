# Masar Preview — Cloudflare Worker backend

Local, tested code only. **Not deployed; no live site / DB / payment
gateway touched.** Development happens on the `dev/safe-fixes` branch
(push held pending owner approval). The static preview pages are
connected to these APIs locally via `assets/api.v1.js` (registration,
checkout lead panel, contact/corporate inquiries, dashboard, profile);
nothing is published live.

## What it is

A Cloudflare Worker (D1 database) that turns the preview's simulated flows
into real, tested server-side APIs — registration, trainee auth, Fawaterk
payment (API v3), leads for TBD programs, contact/corporate inquiries,
profile editing, D1-backed rate limiting on the public lead endpoint, an
ownership-enforced dashboard, and single, individually-approved admin
grants of study access. It does **not** write to the CRM, and does **not**
send email. Those are separate, blocked steps (see "What is blocked"
below).

Prices come from one source of truth: `assets/data/programs.json`.
No price is duplicated in code. Price logic lives in one pure module,
`src/prices.js`. A TBD program (`priceSar: null`) can never be registered
or paid for; it can only become a lead (`POST /api/lead`).

## Run the tests

```bash
cd worker && npm test
# equivalent: node --test test/*.test.js
# (Note: `node --test test/` does not work on the Node 24.22.1 build in
# this VM — it tries to load the directory as a module — so the script
# uses the explicit glob above.)
```

No dependencies, no network, no secrets. Tests use an in-memory MockD1
(`test/mock-d1.js`), a mock `fetch` for Fawaterk, and clearly-labelled
test-only placeholder strings such as `"test-secret"` **inside test files
only** — never in Worker code, and never a real credential.

## Structure

```
worker/
  wrangler.toml          Worker config: D1 binding DB; vars FAWATERK_BASE_URL, FAWATERK_MOCK
  package.json           type: module; "test": "node --test test/"; no dependencies
  src/index.js           fetch entry + router (all /api/* routes; 404 for unknown)
  src/prices.js          pure price logic (takes programs.json data as a parameter)
  src/validation.js      name / phone / email / password validation; marketer-id sanitising
  src/db.js              thin D1 wrapper (prepare/bind/run/all/first)
  src/register.js        POST /api/register, POST /api/lead (TBD leads + contact/corporate inquiries)
  src/ratelimit.js       D1 fixed-window rate limiting for POST /api/lead (IP + email buckets)
  src/email.js           Resend sending (reset + lead notification); honest no-op until configured
  src/auth.js            auth handlers + PBKDF2 + sessions + /api/me/* dashboard + profile update
  src/pay.js             POST /api/pay/create, POST /api/pay/webhook
  src/fawaterk.js        Fawaterk API v3 client + webhook HMAC verify + mock mode
  src/reconcile.js       POST /api/admin/reconcile (lost-webhook recovery)
  src/refunds.js         POST /api/admin/refund (operator refunds)
  src/admin.js           ADMIN_SECRET gate for /api/admin/* endpoints
  src/grants.js          POST /api/admin/grant + /api/admin/revoke (one trainee + one programme, recorded terms, audit-logged; no bulk mode)
  src/audit.js           append-only audit_log writer
  src/registrations.js   one-registration / one-enrolment reuse helpers
  src/crm.js             CRM payload formatters + env-gated forward client
  src/crm-outbox.js      durable CRM queue + POST /api/admin/crm-retry (migration 0006)
  src/entitlements.js    isEntitled — deny by default
  src/util.js            JSON responses, ids/references, HMAC, base64url, timing-safe compare
  migrations/0001_init.sql   D1 schema
  migrations/0002_refunds_audit.sql   refunds + audit_log + uniqueness indexes
  migrations/0003_grants_lead_notes.sql   grants table + leads.notes column
  migrations/0004_lead_source.sql   leads.source column (contact/corporate inquiries)
  migrations/0005_rate_limits.sql   rate_limits fixed-window counters
  test/                  one test file per area (Node built-in runner)
```

## Route map

| Method | Route | Auth | Notes |
|---|---|---|---|
| GET | `/api/health` | — | `{ok:true}` |
| POST | `/api/register` | optional | `{name, phone, email, programSlug, mode, marketerId?, plan?}` → 201 `{reference, status, amountSar, totalSar, firstPaymentSar, remainingSar, plan, programSlug, mode}`. TBD → 400 `price_not_determined`. Unknown program → 404. Free → status `free`, amount 0. **Reuses** the existing registration for the same trainee/email + program + mode (201, `reused: true`) — never a second row. A free registration creates the ACTIVE enrolment immediately when logged in. |
| POST | `/api/lead` | — | Two kinds share the `leads` table. **TBD lead** (no `source`): TBD programs **only**, `{name, phone, email, programSlug, notes?}` → 201 `{reference, status:"lead", programSlug}`; confirmed/free program → 400 `program_has_price`. **Contact/corporate inquiry** (`source:"contact"\|"corporate"`, from contact.html / for-companies.html): message required (`notes`, ≤1000 chars), `programSlug` optional (any known program or none), priced programs accepted → 201 with `source`. Rate-limited (see "Rate limiting"): over limit → 429 `rate_limited` + `Retry-After`, nothing inserted. |
| POST | `/api/auth/register` | — | `{name, phone, email, password}` → 201 trainee profile (never the hash). Duplicate email → 409. |
| POST | `/api/auth/login` | — | `{email, password}` → `{token, trainee}`. Wrong password → 401. A hash stored at fewer than 600,000 PBKDF2 iterations is upgraded to 600,000 on successful login. |
| POST | `/api/auth/logout` | Bearer | Revokes ONLY the session used for this call. Afterwards the token → 401 everywhere. |
| POST | `/api/auth/change-password` | Bearer | `{currentPassword, newPassword}` → verifies the current password, stores the new hash, and revokes ALL sessions for the trainee (re-login required). Wrong current password → 401, nothing changes. |
| GET | `/api/auth/me` | Bearer | Returns the trainee profile. Invalid/expired → 401. |
| POST | `/api/auth/forgot` | — | Always 200 generic (never reveals whether the email exists). Stores a SHA-256-hashed reset token, 1-hour expiry. Email is **not sent** (stub). |
| POST | `/api/auth/reset` | — | `{token, newPassword}` → validates hash + expiry + unused, sets the new hash, marks the token used, invalidates all sessions. |
| GET | `/api/me/dashboard` | Bearer | `{trainee, registrations, orders, enrolments}` for the authenticated trainee only. |
| POST | `/api/me/profile` | Bearer | `{name?, phone?}` partial update of the signed-in trainee (at least one required, validated server-side) → 200 `{trainee}`. Identity from the session only: `id`/`email`/`password` body fields are ignored, never applied — email is the login identity and is not editable here. Invalid → 400, no token → 401. |
| GET | `/api/me/registrations` | Bearer | Own registrations only. |
| GET | `/api/me/orders` | Bearer | Own orders only. |
| GET | `/api/me/enrolments` | Bearer | Own enrolments only. |
| POST | `/api/pay/create` | optional* | `{programSlug, mode, plan, traineeId?, name, phone, email, marketerId?}` → paid: `{paymentUrl, orderId, amountSar, totalSar, ...}`; free: `{status:"free", amountSar:0}`. TBD → 400. **Reuses** the registration and the pending order (same plan+mode) — a double-click returns the SAME order (`reused: true`) with no second Fawaterk call. Paid order → 409 `already_paid`; pending order with a different plan/mode → 409 `pending_order_exists`. |
| POST | `/api/pay/webhook` | HMAC | Fawaterk webhook. See "Payment rules" below. |
| POST | `/api/admin/reconcile` | ADMIN_SECRET | `{orderId}` / `{invoiceId}` / `{pending:true}` — query Fawaterk for the invoice and reconcile the order (lost-webhook recovery). See "Reconciliation" below. |
| POST | `/api/admin/refund` | ADMIN_SECRET | `{orderId, amountSar?, reason?}` — record a refund. Full refund reverses the entitlement; partial keeps it. See "Refunds" below. |
| POST | `/api/admin/grant` | ADMIN_SECRET | `{traineeId, programSlug, mode?, terms, evidenceRef, amountDue?, amountDueCurrency?, totalAmount?, totalCurrency?, note?}` — grant ONE trainee access to ONE programme. `terms`: `"full"` (nothing still due) or `"instalment"` (amountDue required — the amount still owed). Writes a `grants` row + `audit_log` (`grant.created`) and creates an ACTIVE enrolment with source `"grant"`. Idempotent: a second grant for the same trainee+programme+mode returns `{granted:false, alreadyEntitled:true}` with no duplicate. TBD programme → 400 unless the operator explicitly records `totalAmount` + `totalCurrency`. No bulk mode — no list import, no "grant all". See "Grants" below. |
| POST | `/api/admin/revoke` | ADMIN_SECRET | `{traineeId, programSlug, mode?, reason?}` — revoke the ACTIVE enrolment for that trainee+programme+mode (any source) and mark its grants row revoked (`grant.revoked` in the audit log). No active enrolment → 404. A later re-grant creates a fresh active enrolment. |

\* `POST /api/pay/create`: if `traineeId` is supplied it must match the
authenticated session's trainee id (403 otherwise; 401 if unauthenticated).
Without auth the order is tied to the registration reference/email, not to
an existing trainee account.

## Payment rules

- **Server-side amount only.** `POST /api/pay/create` computes the amount
  from `programs.json` and ignores any browser-supplied amount.
  `amountSar` in the response and `orders.amount_sar` in D1 is the amount
  **due now**: first instalment (20%) for plan `install`, full total for
  plan `full`. `registrations.amount_sar` is the **total** program price.
- **Amount integrity.** The webhook must match the payment amount
  **exactly** against the approved `orders.amount_sar` stored in D1.
  A mismatch is rejected (400 `amount_mismatch`): the order is unchanged
  and no enrolment is created.
- **Webhook hardening.** The HMAC signature is verified **strictly before**
  any DB write or processing (invalid/missing → 401, nothing changes).
  If the payload/headers carry a timestamp, it must be within 5 minutes of
  server time (stale → 401). Replays are rejected: Fawaterk event IDs are
  stored in `webhook_events` and a duplicate event ID → 409. A duplicate
  paid transaction (same transaction id, no event id) is idempotent
  (200 `duplicate`, no second payment/enrolment).
- **Exact v3 webhook string — staging verification required.** The
  verification implements the documented scheme
  `HMAC-SHA256("InvoiceId={id}&InvoiceKey={key}&PaymentMethod={method}")`
  (Vendor Key as secret) plus the v3 `transactionHashKey` form
  (`TransactionId/TransactionKey/PaymentMethod`). The exact canonical
  string and the exact timestamp field **must be verified against
  Fawaterk's official webhook docs in staging before live use** — see the
  header comment in `src/fawaterk.js`.
- **Never trust payment status from the browser.** Only a verified
  webhook marks an order paid and creates an enrolment.
- **One registration, one pending order.** `pay/create` reuses the
  registration for the same trainee/email + program + mode and reuses
  the pending order for it (same plan+mode). A concurrent double-submit
  is caught by the partial UNIQUE indexes in migration 0002 (one
  registration per trainee/email+program+mode; one pending order per
  registration) — the loser's insert fails and the handler returns the
  winner's row.
- **Atomic writes.** The paid webhook writes order + payment +
  enrolment + webhook_event in ONE `db.batch()` (real D1: one implicit
  transaction, all-or-nothing), as do the refund and the free-order
  paths. `MockD1` enforces the same all-or-nothing contract in tests.
  A double webhook delivery (same transaction, or same event id, even
  concurrently) lands exactly ONE payment and ONE enrolment.
- **Mock mode.** `FAWATERK_MOCK=1` returns a fake payment URL with no
  network call. Local-dev only, never in production.
- **Instalments.** The second (80%) instalment is **not** automatically
  charged by this Worker — that is unconfirmed for Fawaterk and needs a
  separate check with Fawaterk support. The plan is recorded (20/80) so
  the CRM / follow-up can collect the remainder by link.

## Reconciliation (lost webhook)

If Fawaterk took the money but the webhook never arrived, the order
sits at `pending` with no enrolment. `POST /api/admin/reconcile`
(operator only, `ADMIN_SECRET`) asks Fawaterk directly —
`GET /api/v2/getInvoiceData/{invoiceId}` (official Fawaterk API
reference) — and applies the answer with the same guards as the
webhook: exact-amount match, idempotent payment/enrolment. Outcomes:
`reconciled_paid`, `amount_mismatch` (untouched), `not_found`
(untouched), `still_pending` (untouched), `marked_failed`,
`already_paid`. `{pending:true}` sweeps the oldest 20 pending orders.
Every decision is written to `audit_log`.
⚠️ **Not verified for live use:** the query path is proven ONLY
against the mock client (`FAWATERK_MOCK=1`). No staging credentials
exist here, so the real query — and whether the v2 endpoint reflects
v3-created invoices — is still unconfirmed in staging (see "What is
blocked").

## Refunds

`POST /api/admin/refund` (operator only, `ADMIN_SECRET`) records a
refund in our books: `{orderId, amountSar?, reason?}`. Default amount
is the full order amount; the sum of refunds for an order can never
exceed the order amount. A FULL refund reverses the entitlement (the
active enrolment becomes `revoked`, so `isEntitled()` denies again);
a PARTIAL refund keeps it. Refund + order/payment updates + enrolment
revocation + audit rows land in ONE batch. This records the refund
only — it does NOT call Fawaterk's refund API; the operator refunds
in Fawaterk's dashboard and records it here (the `reason` should name
the Fawaterk refund reference when there is one).

## Auth & ownership rules (IDOR)

- Passwords: PBKDF2-SHA256, random 16-byte salt, 600,000 iterations,
  32-byte key, stored as `pbkdf2$<iterations>$<salt-b64>$<hash-b64>`.
  The format is versioned, so accounts hashed at the old 100,000 keep
  logging in; a successful login upgrades a legacy hash to 600,000.
- Sessions: server-side D1 rows, 7-day expiry enforced on every use.
  The token is `base64url(sessionId).base64url(HMAC-SHA256(sessionId,
  SESSION_SECRET))` — a client cannot forge or tamper with a session id.
  Sessions are revoked by `POST /api/auth/logout` (that session only),
  by `POST /api/auth/change-password` (all sessions), and by
  `POST /api/auth/reset` (all sessions).
- **Ownership:** every "my data" endpoint (`/api/me/*`) is authenticated
  and uses the trainee id from the **verified session token only** — never
  a client-supplied id. There is no endpoint that accepts another
  trainee's id. A user can only read their own registrations, orders,
  enrolments and dashboard.
- **Entitlements:** `isEntitled` is true only for an `active` enrolment
  with source `payment`, `free` or `grant` (a single, individually
  approved operator grant — see "Grants"). Default is deny. No bulk
  grant, no migration source, no endpoint that grants study access
  without a recorded evidence reference.

## Grants

`POST /api/admin/grant` (operator only, `ADMIN_SECRET`) executes ONE
approved entitlement at a time — the mechanism for the approved queue
in `grant-queue-2026-12-08.md`. Each grant is a separate operator call
against an existing Preview trainee account, with its own evidence
reference (e.g. the WooCommerce order id). The grant records its terms
in the `grants` table (`terms`, `amount_due` + currency, `total_amount`
+ currency, the Preview `confirmed_price_sar` from `programs.json`,
`evidence_ref`) and writes `grant.created` to `audit_log`.

- **Full** (`terms: "full"`): the trainee paid in full. `amountDue`
  must be 0 / omitted.
- **Instalment** (`terms: "instalment"`): access per the instalment
  plan. `amountDue` (> 0, with `amountDueCurrency`, default SAR) is
  the amount still owed — e.g. EGP 24,000 of an EGP 30,000 total.
  The Worker never charges the remainder automatically.
- **TBD programmes** are refused (400 `price_not_determined`) unless
  the operator explicitly supplies `totalAmount` + `totalCurrency` —
  the price as agreed with the client, recorded by a human, never
  invented by the Worker. A supplied total in another currency (e.g.
  EGP 30,000 for MBA, whose Preview price is SAR 5,000) is recorded
  as evidence and does **not** change the Preview price.
- **No bulk:** there is no list import and no "grant all" mode. A
  double grant for the same trainee+programme+mode is idempotent
  (200, `alreadyEntitled: true`, no second enrolment / grants row /
  audit row).
- **Revoke:** `POST /api/admin/revoke` revokes the active enrolment
  (any source) for one trainee+programme+mode — the same entitlement
  reversal a full refund performs, without any money movement.

## Rate limiting

`POST /api/lead` is the only public write endpoint, so it is guarded by
D1-backed fixed-window counters (`rate_limits` table, migration 0005;
`src/ratelimit.js`). D1 — never in-memory counters — so limits hold
across requests and Worker instances. Each attempt increments two
buckets with a single atomic upsert: `lead:ip:<ip>` (default 10 per
10 minutes) and `lead:email:<email>` (default 5 per 60 minutes). The
IP bucket is checked first and short-circuits, so an IP-blocked flood
does not burn a victim email's quota. Only would-be-accepted leads
count: validation/program failures do not consume quota. Over limit →
429 `rate_limited` with a `Retry-After` header; no lead row is
inserted and the fixed window end does not move. Client IP comes from
`cf-connecting-ip` (set by Cloudflare in production); `x-forwarded-for`
is a local/proxy fallback only. Limits are configurable via
`LEAD_RATE_LIMIT_IP_MAX`, `LEAD_RATE_LIMIT_IP_WINDOW_SEC`,
`LEAD_RATE_LIMIT_EMAIL_MAX`, `LEAD_RATE_LIMIT_EMAIL_WINDOW_SEC`
(invalid values fall back to the defaults). Expired windows are
deleted opportunistically. Cloudflare's native rate-limiting binding
remains an alternative at deploy time.

## Environment variables (NAMES only — never values)

Set secrets only via `wrangler secret put <NAME>` (or the Cloudflare
dashboard). Never put them in `wrangler.toml`, code, tests, or Git.

| Variable | Purpose |
|---|---|
| `FAWATERK_CLIENT_ID` | Fawaterk OAuth client id (secret) |
| `FAWATERK_CLIENT_SECRET` | Fawaterk OAuth client secret (secret) |
| `FAWATERK_WEBHOOK_SECRET` | Fawaterk webhook Vendor Key, for HMAC verification (secret) |
| `SESSION_SECRET` | Secret used to HMAC-sign session tokens (secret) |
| `ADMIN_SECRET` | Operator secret for `POST /api/admin/*` (reconcile, refund, grant, revoke), sent as `Bearer <secret>`. If unset, those endpoints answer 503. No default, no trainee-session path. |
| `FAWATERK_BASE_URL` | `https://staging.fawaterk.com` (default) or `https://app.fawaterk.com` — a var in `wrangler.toml`, not a secret |
| `FAWATERK_MOCK` | `0` (default) or `1` (local-dev fake payment URL, no network) — a var, not a secret |
| `LEAD_RATE_LIMIT_IP_MAX` / `LEAD_RATE_LIMIT_IP_WINDOW_SEC` / `LEAD_RATE_LIMIT_EMAIL_MAX` / `LEAD_RATE_LIMIT_EMAIL_WINDOW_SEC` | Optional `POST /api/lead` rate-limit tuning (defaults 10/600s per IP, 5/3600s per email) — vars, not secrets |
| `RESEND_API_KEY` | Resend API key (secret). Email sending is an honest no-op until this AND `EMAIL_FROM` are set |
| `EMAIL_FROM` | Verified-domain sender, e.g. `Masar Academy <noreply@masar-academy.org>` (after SPF/DKIM/DMARC DNS) |
| `LEAD_NOTIFY_EMAIL` | Optional team inbox notified on each new lead/inquiry |
| `SITE_BASE_URL` | Public site base for reset links, e.g. `https://masar-academy.org` |
| `EMAIL_MOCK` | `1` forces email mock mode (local dev only) |
| `CRM_IMPORT_URL` | CRM import endpoint (https; http localhost dev only). Unset = forwards queue `not-connected` |
| `CRM_SHARED_SECRET` | Shared secret matching the CRM `website_import_secret` setting (secret; secure entry both sides) |

## Configure wrangler.toml bindings

- D1: `[[d1_databases]] binding = "DB"`, `database_name = "masar-preview-db"`.
  Create the database first (`wrangler d1 create masar-preview-db`), paste
  its `database_id` into `wrangler.toml` (currently a placeholder), then
  `wrangler d1 migrations apply masar-preview-db`.
- KV: **not required** — sessions live in D1. The `SESSIONS` KV binding in
  `wrangler.toml` is commented out and unused.
- No secrets in the file: only the two non-secret vars above.

## What is blocked, and why

| Blocked item | Exact blocker |
|---|---|
| Deployment (`wrangler deploy`) | Needs a Cloudflare account + owner approval. No login was performed; `wrangler` is not installed. |
| Fawaterk live use | Needs staging verification of the exact v3 webhook canonical string + timestamp field, and the owner's **live** Fawaterk credentials (entered by the owner via `wrangler secret`, never in chat). |
| Fawaterk query/reconcile + Fawaterk-side refunds (live) | Needs **staging credentials** (client id/secret for `staging.fawaterk.com`) to confirm (a) `GET /api/v2/getInvoiceData/{invoiceId}` reflects v3-created invoices and its exact `paid`/status values, (b) the webhook timestamp field, and (c) the refund API/endpoint. The query path is built and tested ONLY against the mock client — do not trust reconcile for live orders until staging confirms it. The refund endpoint records refunds in our books; returning money through Fawaterk itself is a separate, unverified step. |
| CRM write (production) | Built + fake-data tested end-to-end (outbox `src/crm-outbox.js` + migration 0006 + `POST /api/admin/crm-retry`; CRM import on standalone/staging). Production off: needs shared secret via secure entry on both sides + trusted HTTP header adapter on the CRM platform + PMP self-study CRM row decision + owner manual test/approval. Until then forwards queue as `not-connected` in D1 — retained, never lost, never reported as sent. See `CRM_INTEGRATION.md`. |
| Email sending (reset emails, lead notifications, marketer emails) | Resend approved by owner 2026-12-12; `src/email.js` implemented + tested (reset link + lead notification, honest no-op until configured). Remaining: Resend account/API key (owner, via secret), SPF/DKIM/DMARC DNS on the sending domain, `EMAIL_FROM`/`LEAD_NOTIFY_EMAIL`/`SITE_BASE_URL` values, and reset landing-page token UI. Marketer emails still need the CRM connection. |
| Migration of existing WordPress enrolments | Needs the owner's entitlement batch approvals for the 96 enrolments with no order and the 29 with an unpaid/cancelled/on-hold/draft order (corrected figures, 2026-12-08; grant queue prepared: 36 completed Risk Workshop registrations + 6 payment-evidence cases, nothing activated). See `MIGRATION_NOTES.md`. Nothing was migrated. |
