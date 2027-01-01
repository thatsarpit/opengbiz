-- 0009: per-client scoped MCP tokens (ogb1.<id>.<secret>, SHA-256 hashed).
-- Additive/idempotent. Global bearers unchanged; scoped tokens never fall
-- back to global access. Issuance requires the global approval bearer.
CREATE TABLE IF NOT EXISTS gbp_scoped_tokens(
  token_id TEXT PRIMARY KEY, secret_hash TEXT NOT NULL, lane TEXT NOT NULL,
  client_ids_json TEXT NOT NULL, label TEXT, expires_at TEXT NOT NULL,
  revoked_at TEXT, last_used_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_scoped_tokens_exp ON gbp_scoped_tokens(expires_at);
