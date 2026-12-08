-- D1 schema additions for workstream 3 (2026-12-08) — apply after 0001:
--   wrangler d1 migrations apply masar-preview-db
-- Nothing here migrates WordPress data.

-- Refunds: one row per refund (full or partial). A full refund is the
-- one that reverses the entitlement; partial refunds accumulate and
-- their sum must never exceed the order amount (enforced in code).
CREATE TABLE IF NOT EXISTS refunds (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  payment_id TEXT,
  amount_sar INTEGER,
  reason TEXT,
  status TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_refunds_order ON refunds(order_id);

-- Audit log: append-only. Reconciliations, refunds and entitlement
-- reversals write here. No endpoint deletes or edits these rows.
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor TEXT,
  action TEXT,
  order_id TEXT,
  registration_id TEXT,
  detail TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_order ON audit_log(order_id);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);

-- ONE REGISTRATION per trainee+program+mode (or per email+program+mode
-- while anonymous). The handlers check first (sequential case); these
-- indexes are the backstop for concurrent double-submits (the loser's
-- INSERT fails and the handler returns the winner's row).
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_one_per_trainee_program
  ON registrations(trainee_id, program_slug, mode) WHERE trainee_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_one_per_email_program
  ON registrations(email, program_slug, mode) WHERE trainee_id IS NULL;

-- At most ONE PENDING order per registration: a double-click / retry
-- reuses the pending order instead of creating a second Fawaterk charge.
-- (Failed / paid / refunded orders do not match, so a retry after a
-- failure can still create a fresh order.)
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_one_pending_per_registration
  ON orders(registration_id) WHERE status = 'pending';

-- At most ONE ACTIVE enrolment per trainee+program+mode: a duplicate
-- webhook / duplicate free-register can never double the entitlement.
-- (Revoked rows do not match, so a re-purchase after a full refund can
-- create a fresh active enrolment.)
CREATE UNIQUE INDEX IF NOT EXISTS idx_enrolments_one_active
  ON enrolments(trainee_id, program_slug, mode) WHERE status = 'active';
