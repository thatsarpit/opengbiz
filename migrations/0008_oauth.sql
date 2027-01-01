-- 0008: OAuth 2.1 authorization server for MCP clients. Apply after 0007,
-- BEFORE enabling OAuth (OAUTH_OPERATOR_TOKEN + CANONICAL_ORIGIN). Idempotent.
-- Only SHA-256 hashes of codes/tokens/pending ids are stored.
CREATE TABLE IF NOT EXISTS gbp_oauth_clients(
  client_id TEXT PRIMARY KEY, client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL, grant_types_json TEXT NOT NULL,
  scope TEXT, application_type TEXT, source TEXT NOT NULL DEFAULT 'dcr',
  client_uri TEXT, logo_uri TEXT, disabled_at TEXT, last_used_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, expires_at TEXT);
CREATE INDEX IF NOT EXISTS idx_oauth_clients_exp ON gbp_oauth_clients(expires_at);
CREATE TABLE IF NOT EXISTS gbp_oauth_pending_auth(
  id_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL, scope TEXT NOT NULL, resource TEXT NOT NULL,
  state TEXT, attempts INTEGER NOT NULL DEFAULT 0, consumed_at TEXT,
  expires_at TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_oauth_pending_exp ON gbp_oauth_pending_auth(expires_at);
CREATE TABLE IF NOT EXISTS gbp_oauth_codes(
  code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL, scope TEXT NOT NULL, resource TEXT NOT NULL,
  used_at TEXT, expires_at TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_oauth_codes_exp ON gbp_oauth_codes(expires_at);
CREATE TABLE IF NOT EXISTS gbp_oauth_grants(
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL, scope TEXT NOT NULL,
  resource TEXT NOT NULL, code_hash TEXT UNIQUE, auth_time TEXT NOT NULL,
  expires_at TEXT NOT NULL, revoked_at TEXT, revoke_reason TEXT,
  last_used_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_oauth_grants_client ON gbp_oauth_grants(client_id, revoked_at);
CREATE TABLE IF NOT EXISTS gbp_oauth_access_tokens(
  token_hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, client_id TEXT NOT NULL,
  scope TEXT NOT NULL, resource TEXT NOT NULL, revoked_at TEXT,
  expires_at TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_oauth_access_grant ON gbp_oauth_access_tokens(grant_id);
CREATE INDEX IF NOT EXISTS idx_oauth_access_exp ON gbp_oauth_access_tokens(expires_at);
CREATE TABLE IF NOT EXISTS gbp_oauth_refresh_tokens(
  token_hash TEXT PRIMARY KEY, grant_id TEXT NOT NULL, client_id TEXT NOT NULL,
  scope TEXT NOT NULL, resource TEXT NOT NULL, used_at TEXT,
  replaced_by_hash TEXT, revoked_at TEXT, expires_at TEXT NOT NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_grant ON gbp_oauth_refresh_tokens(grant_id);
CREATE INDEX IF NOT EXISTS idx_oauth_refresh_exp ON gbp_oauth_refresh_tokens(expires_at);
