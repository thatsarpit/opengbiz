-- v2.3 security audit fixes. Apply after 0002 and BEFORE deploying v2.3+ Worker code.
-- EXACTLY ONCE per database: the ALTER TABLE statements below are not re-runnable
-- (SQLite has no ADD COLUMN IF NOT EXISTS). Use tracked migrations
-- (wrangler d1 migrations apply) or the baseline procedure in DEPLOY.md section 3;
-- never re-run this file against a database that already has attempts/claimed_at.
-- Single-use nonces for signed OAuth connect links (hash only, never the nonce).
CREATE TABLE IF NOT EXISTS gbp_connect_nonces(
  nonce_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL,
  expires_at TEXT NOT NULL, used INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_connect_nonces_exp ON gbp_connect_nonces(expires_at);
CREATE INDEX IF NOT EXISTS idx_approvals_exp ON gbp_approvals(expires_at);
-- Scheduler atomic claim + bounded transient retries.
-- (SQLite has no ADD COLUMN IF NOT EXISTS; run this migration exactly once.)
ALTER TABLE gbp_scheduled_posts ADD COLUMN attempts INTEGER DEFAULT 0;
ALTER TABLE gbp_scheduled_posts ADD COLUMN claimed_at TEXT;
