-- 0001: core tables (clients, approvals, events, audit). Apply first, before any Worker deploy.
-- Idempotent (IF NOT EXISTS). See DEPLOY.md section 3.
CREATE TABLE IF NOT EXISTS gbp_clients(
  id TEXT PRIMARY KEY, label TEXT, google_email TEXT,
  refresh_token_enc TEXT NOT NULL, revoked INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS gbp_approvals(
  id TEXT PRIMARY KEY, payload_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL, used INTEGER DEFAULT 0,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS gbp_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS gbp_audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT, tool TEXT,
  detail TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
