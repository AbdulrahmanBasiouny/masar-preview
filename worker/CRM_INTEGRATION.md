# CRM integration — Masar CRM & ERP handoff

Status: **BUILT + TESTED WITH FAKE DATA, PRODUCTION OFF.** The CRM-side
import exists (standalone `POST /import/website` + staging action
`importWebsiteEvent`: shared-secret hash compare, idempotent, price
validation, Lead-only for unconfirmed/corporate, payment default-deny).
`forwardToCRM(payload, env)` in `src/crm.js` is env-gated: without BOTH
`CRM_IMPORT_URL` and `CRM_SHARED_SECRET` (env secrets only) it returns
`{ ok: false, reason: "not-connected" }` and makes no network call.

Since 2026-12-13 forwarding IS wired into the live path through a
durable outbox (`src/crm-outbox.js`, migration `0006_crm_outbox.sql`):
every lead/contact/corporate inquiry, registration, and verified paid
webhook is retained in D1 first, queued in `crm_outbox`
(UNIQUE idempotency key), attempted once, and reported honestly as
`crmForward: 'sent' | 'failed' | 'not-connected'` — never as CRM success
on failure. Failed/pending rows keep `attempts` + `last_error` and are
retried by `POST /api/admin/crm-retry` (ADMIN_SECRET, oldest first,
limit ≤50). There is no automatic cron retry yet (no scheduled handler);
retry is an operator call until a cron trigger is approved at deploy.
Production stays off until the owner sets the shared secret on both
sides via secure entry, the CRM platform exposes a trusted HTTP header
adapter, the PMP self-study CRM row decision is made, and the owner
manual-tests + approves.

## Worker -> CRM contract (implemented Worker-side, 2026-12-13)

- `POST {CRM_IMPORT_URL}` — https only (http allowed for localhost dev).
- Headers: `Authorization: Bearer <CRM_SHARED_SECRET>`,
  `Idempotency-Key: reg:{reference}` (registration) or
  `pay:{orderId}:{paymentStatus}` (payment), `Content-Type: application/json`.
- Body: `{ "type": "registration"|"payment", "idempotencyKey": "...", "payload": { ... } }`
  with payload exactly as documented below.
- CRM side must: verify the shared secret timing-safe; validate program
  slug + amount against the CRM catalog (never trust payload amounts);
  dedupe on `idempotencyKey` (repeat delivery returns the same record);
  default-deny entitlement until a verified paid payment exists; answer
  2xx JSON `{ "ok": true, "crmId": ..., "duplicate": false }`.
- Worker failure handling: non-2xx -> `{ ok:false, reason:"crm_error", status }`;
  network error -> `{ ok:false, reason:"network_error" }`; never throws
  into registration/payment flows. The outbox records the outcome
  (`pending`/`failed`/`sent`, attempts, last_error) and
  `POST /api/admin/crm-retry` redelivers; CRM idempotency makes
  redelivery safe. Lead/contact/corporate payloads ride
  `type:"registration"` with `payload.kind` = `lead|contact|corporate`
  and key `reg:{LEAD-reference}` (the exact form the CRM import checks);
  the CRM keeps every non-registration kind Lead-only.

## Exact payloads the Worker prepares

### Registration — `formatRegistrationForCRM(registration)`

```json
{
  "name": "Ahmed Ali",
  "phone": "+966501234567",
  "email": "ahmed@example.com",
  "programSlug": "pmp",
  "mode": "live",
  "marketerId": "marketer-1",
  "amountSar": 1150,
  "plan": "install",
  "status": "pending",
  "reference": "REG-2026-ABC123",
  "source": "preview-worker",
  "createdAt": "2026-12-08T00:00:00.000Z"
}
```

Field notes: `amountSar` is the **total** program price (SAR, from
`programs.json`). `plan` is `"full"` (100% now) or `"install"` (20% now +
80% later). `marketerId` is null when no marketer was supplied.
`reference` is the Worker's registration reference (`REG-YYYY-XXXXXX`).

### Payment — `formatPaymentForCRM(order, payment)`

```json
{
  "orderId": "ord-1",
  "paymentStatus": "paid",
  "fawaterkInvoiceId": "INV-100",
  "method": "card",
  "amountSar": 230,
  "programSlug": "pmp",
  "mode": "live",
  "plan": "install",
  "source": "preview-worker",
  "createdAt": "2026-12-08T00:00:00.000Z"
}
```

Field notes: `amountSar` here is the amount **actually charged now**
(first instalment for `install`, full total for `full`) — it is the
approved `orders.amount_sar` that the webhook matched exactly.
`paymentStatus` is the verified webhook status (`paid` / `failed`).

## What the CRM side must create (per registration)

When the CRM write is built, one Worker registration must become, in the CRM:

1. **A client** (name, phone, email) — matched by email/phone to an
   existing client if one exists, otherwise created. No duplicate client
   for the same email.
2. **A registration** for that client: program (`programSlug`), mode
   (`live` / `self`), status, and the Worker `reference` stored on the
   CRM record so the two systems can be reconciled.
3. **An instalment plan** matching `plan`:
   - `install`: 20% due now (`firstPaymentSar` from `programs.json`),
     80% as a single future payment. The second instalment is **not**
     automatically charged (unconfirmed for Fawaterk) — it is collected
     by a payment link / manual follow-up unless Fawaterk confirms
     automatic charging.
   - `full`: a single 100% payment.
4. **A commission for the marketer** when `marketerId` is present,
   linked to the registration and the amount paid.
5. On a verified paid webhook: a **payment record** (invoice id,
   method, amount, status) and the **enrolment** (already created in
   the Worker's D1 by the webhook; the CRM must mirror it, not duplicate
   it — reconcile by `reference` / `orderId`).

## Endpoint / action the CRM needs

The CRM currently has **no** action the Worker can call. One of these
must be built on the CRM side, with owner approval:

- **Option A (preferred): a new read/write action in the CRM**
  (e.g. `importRegistration`) that accepts the registration payload
  above, creates/updates client + registration + instalment plan +
  commission, is idempotent on `reference` (a repeated delivery must
  not create a duplicate), and returns the CRM record id. A matching
  action for the payment payload (`recordPayment`) must be idempotent
  on `fawaterkInvoiceId` / transaction id.
- **Option B: a manual/semi-manual import** — the Worker exposes the
  payloads (e.g. an admin export), and a CRM operator imports them.
  Slower and error-prone; only as a stopgap.

Until one of these exists **and the owner approves it**, the CRM write
stays `not-connected`. The Worker must not be pointed at the CRM's
internal storage, and no CRM credentials belong in this repo.

## Approval required

Owner approval is required for: building the CRM action/import, the
commission rule for marketers, and going live with the Worker→CRM flow.
