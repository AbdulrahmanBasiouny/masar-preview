# Migration notes — existing WordPress enrolments

Status: **NOT DONE.** No WordPress data was migrated, read, or changed
by this Worker. This note records the known facts and the plan; executing
it is a separate step that needs the owner's entitlement decision and
approval.

## Known counts (UNRESOLVED)

From the Phase 0 / follow-up audit of the live WordPress site:

- **121 users**
- **131 enrolments**
- **96 enrolments with no order**
- **29 enrolments with an unpaid / cancelled / on-hold / draft order**

These counts are **unresolved**: they are audit findings, not a migration
decision. Do not treat them as migrated, and do not silently resolve them
in code. (Correction, 2026-12-08: order #5840 was re-checked and matches
a cancelled enrolment, so the figures are 96 + 29, not the earlier
97 + 28. The grant queue is prepared — 36 completed Risk Workshop
registrations + 6 payment-evidence cases — but nothing is activated
without the owner's batch approval after test results.)

## Entitlement decision (pending the owner)

The Worker denies study access by default (`isEntitled` is true only for
an `active` enrolment with source `payment`, `free` or `grant` in its
own D1).
Migrated enrolments would carry source `"migration"` — which
`isEntitled` currently **denies** — deliberately, until the owner decides:

- **Do not assume rights for the 96** enrolments with no order: there is
  no payment evidence for them. Assuming they paid would grant study
  access without proof.
- **Do not revoke proven rights for the 29** enrolments with an
  unpaid/cancelled/on-hold/draft order: an order in one of those states
  does not by itself prove the trainee did not pay (payment may have
  been made outside WooCommerce, e.g. by bank transfer, or the order
  record may be wrong). Revoking access on that basis alone would take
  away something a paying trainee may legitimately hold.

The owner must decide, per group (and per client where the evidence is
mixed), whether each enrolment is entitled or not. That decision is the
blocker for migration.

## Migration steps (outline only — not executed)

1. **Export** the WordPress enrolments (user, program, mode, enrolment
   date/status) and the WooCommerce orders (order id, user, program,
   amount, currency, status, payment method, transaction reference)
   into a read-only audit file. No writes to WordPress.
2. **Match** each enrolment to its order(s) by user + program + amount.
   Classify every enrolment: paid-and-matched / no order (96) /
   order-not-paid (29) / ambiguous.
3. **Owner decides** the 96 and the 29 (and any ambiguous cases),
   client by client where needed, and records the decision.
4. **Import** only the decided enrolments into the Worker's D1 as
   `enrolments` rows with `source: "migration"`, `status: "active"`
   for entitled ones, preserving the original enrolment date where
   known. Enrolments the owner decides are not entitled are **not**
   imported as active.
5. **Verify per client**: for each imported trainee, check that the
   trainee can log in, sees exactly the programs they are entitled to
   (and no others), and that the CRM record matches. Acceptance tests
   must pass per client before cutover.
6. Only after per-client verification: enable the `migration` source in
   `isEntitled` (a deliberate code change + test), or keep migrated
   enrolments on a separate allow-list — whichever the owner approves.

Until then: no WordPress enrolment grants access through this Worker.
