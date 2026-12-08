# CRM integration — Masar CRM & ERP handoff

Status: **NOT CONNECTED.** The CRM has no public API. Nothing in this
Worker writes to the CRM, and `forwardToCRM()` in `src/crm.js` is a stub
that returns `{ ok: false, reason: "not-connected", detail: "CRM has no
public API; the write needs a CRM action + owner approval" }`. It is never
called in the live path; registrations record `crm_forward='not-connected'`.
Do **not** modify the CRM artifact as part of this Worker.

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
