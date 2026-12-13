-- CRM outbox (2026-12-13): durable queue for Worker -> CRM forwards.
-- Every lead / registration / verified payment is written here FIRST
-- (status 'pending'), then a best-effort forward is attempted. A failed
-- or unconfigured forward NEVER loses the record: the row stays
-- 'pending'/'failed' with attempts + last_error until
-- POST /api/admin/crm-retry delivers it. idempotency_key is UNIQUE so
-- re-enqueueing the same event can never create a second queue row
-- (and the CRM dedupes on the same key, so redelivery is safe).
-- No secret is stored here — payloads only. Apply after 0005:
--   wrangler d1 migrations apply masar-preview-db
CREATE TABLE IF NOT EXISTS crm_outbox (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT UNIQUE,
  kind TEXT,
  reference TEXT,
  payload_json TEXT,
  status TEXT DEFAULT 'pending',
  attempts INTEGER DEFAULT 0,
  last_error TEXT,
  crm_id TEXT,
  created_at TEXT,
  updated_at TEXT,
  sent_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_crm_outbox_status ON crm_outbox(status);

-- Lead forward visibility, mirroring registrations.crm_forward
-- ('not-connected' | 'failed' | 'sent'). Nullable/backward-compatible:
-- existing lead rows keep NULL until (re)forwarded.
ALTER TABLE leads ADD COLUMN crm_forward TEXT;
