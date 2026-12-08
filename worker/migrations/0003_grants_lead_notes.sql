-- D1 schema additions for the grant mechanism (2026-12-08) — apply
-- after 0002:
--   wrangler d1 migrations apply masar-preview-db
-- Nothing here migrates WordPress data, creates a client account, or
-- grants any real entitlement. Grants are executed one at a time by an
-- operator via POST /api/admin/grant (see src/grants.js).

-- Grants: one row per executed grant — the recorded terms behind an
-- enrolment with source "grant". The enrolment itself lives in the
-- `enrolments` table (source "grant", status "active"); this table is
-- the evidence/terms record, so the terms survive even after the
-- enrolment is revoked (status "revoked" + revoked_at here).
CREATE TABLE IF NOT EXISTS grants (
  id TEXT PRIMARY KEY,
  enrolment_id TEXT,
  trainee_id TEXT,
  program_slug TEXT,
  mode TEXT,
  terms TEXT,
  amount_due INTEGER,
  amount_due_currency TEXT,
  total_amount INTEGER,
  total_currency TEXT,
  confirmed_price_sar INTEGER,
  evidence_ref TEXT,
  note TEXT,
  status TEXT,
  created_at TEXT,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_grants_trainee ON grants(trainee_id);
CREATE INDEX IF NOT EXISTS idx_grants_enrolment ON grants(enrolment_id);
CREATE INDEX IF NOT EXISTS idx_grants_evidence ON grants(evidence_ref);

-- Lead notes: checkout.html / register.html already send a free-text
-- `notes` field with leads; the Worker previously ignored it. Nullable
-- and backward-compatible — existing lead rows keep notes NULL.
ALTER TABLE leads ADD COLUMN notes TEXT;
