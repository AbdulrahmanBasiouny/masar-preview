-- Rate limiting for the public POST /api/lead endpoint (spam/DoS guard).
-- Fixed-window counters in D1 so limits hold across Worker instances —
-- never in-memory counters, which reset per isolate and do not agree
-- between instances. One row per (bucket_key, window_start); expired
-- windows are deleted opportunistically by worker/src/ratelimit.js.
-- bucket_key examples: 'lead:ip:203.0.113.7', 'lead:email:a@example.com'.
-- window_start is epoch seconds floored to the bucket's window size.
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket_key, window_start)
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_window ON rate_limits(window_start);
