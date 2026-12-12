-- Lead source: contact.html / for-companies.html inquiries are captured
-- through POST /api/lead with source='contact' | 'corporate', alongside
-- the original TBD price-notification leads (source NULL). Nullable and
-- backward-compatible — existing lead rows keep source NULL.
ALTER TABLE leads ADD COLUMN source TEXT;
