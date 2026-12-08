-- D1 schema for the Masar Preview Worker (migrations/0001_init.sql).
-- Run with: wrangler d1 migrations apply masar-preview-db
-- Nothing here migrates WordPress data — see MIGRATION_NOTES.md.

CREATE TABLE IF NOT EXISTS trainees (
  id TEXT PRIMARY KEY,
  name TEXT,
  phone TEXT,
  email TEXT UNIQUE,
  password_hash TEXT,
  created_at TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  trainee_id TEXT,
  expires_at TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS reset_tokens (
  id TEXT PRIMARY KEY,
  trainee_id TEXT,
  token_hash TEXT,
  expires_at TEXT,
  used INTEGER DEFAULT 0,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS registrations (
  id TEXT PRIMARY KEY,
  reference TEXT UNIQUE,
  trainee_id TEXT,
  name TEXT,
  phone TEXT,
  email TEXT,
  program_slug TEXT,
  mode TEXT,
  marketer_id TEXT,
  amount_sar INTEGER,
  plan TEXT,
  status TEXT,
  crm_forward TEXT DEFAULT 'not-connected',
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_registrations_reference ON registrations(reference);
CREATE INDEX IF NOT EXISTS idx_registrations_trainee ON registrations(trainee_id);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  registration_id TEXT,
  program_slug TEXT,
  mode TEXT,
  plan TEXT,
  amount_sar INTEGER,
  currency TEXT DEFAULT 'SAR',
  fawaterk_invoice_id TEXT,
  fawaterk_invoice_key TEXT,
  payment_url TEXT,
  status TEXT,
  created_at TEXT,
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_orders_invoice ON orders(fawaterk_invoice_id);
CREATE INDEX IF NOT EXISTS idx_orders_registration ON orders(registration_id);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  order_id TEXT,
  fawaterk_transaction_id TEXT UNIQUE,
  method TEXT,
  amount_sar INTEGER,
  currency TEXT,
  status TEXT,
  raw_payload TEXT,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS enrolments (
  id TEXT PRIMARY KEY,
  trainee_id TEXT,
  program_slug TEXT,
  mode TEXT,
  source TEXT,
  status TEXT,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_enrolments_trainee_program ON enrolments(trainee_id, program_slug);

-- Leads: notification requests for TBD ("يحدد قبل الدفع") programs only.
-- No price is invented for these programs; a lead is only "tell me when
-- the price is set". See POST /api/lead.
CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  reference TEXT UNIQUE,
  name TEXT,
  phone TEXT,
  email TEXT,
  program_slug TEXT,
  notified INTEGER DEFAULT 0,
  created_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_leads_program ON leads(program_slug);

-- Webhook replay protection: one row per Fawaterk event id, written only
-- after a valid HMAC signature. A duplicate event id is rejected (409).
CREATE TABLE IF NOT EXISTS webhook_events (
  event_id TEXT PRIMARY KEY,
  order_id TEXT,
  received_at TEXT,
  status TEXT
);
