-- ============================================================================
-- DRAFT — DO NOT APPLY. NOT in migrations/ on purpose: `wrangler d1
-- migrations apply` must not pick this up until the client-report launch
-- gates in docs/agency-white-label.md are met (hosted tenancy 0012
-- promoted/applied, serving route wired with Cache-Control: no-store,
-- rate limiting, tenant-isolation review) and an operator deliberately
-- promotes it to migrations/0013_client_report_links.sql in a reviewed
-- change. No live database has this schema.
--
-- 0013 (draft): per-link revocation + access audit registry for white-label
-- client report links (src/client-report-links.mjs).
--
-- Safety properties:
-- - Hash at rest only: token_hash is SHA-256 of the signed link token.
--   The token itself is shown once at issue and stored nowhere; a leaked
--   database does not yield usable links, and listings/logs structurally
--   cannot leak one.
-- - Tombstone revocation: revoked rows stay (revoked_at/by/reason) as
--   audit evidence; there is no un-revoke. Rotate = issue a new link.
-- - Audit minimisation: events carry link/scope/client ids, an event
--   type, an allowlisted reason code and a timestamp. No IP, user-agent,
--   referrer, token or free text is stored.
-- - scope_id is the tenant/org slug (or operator scope in self-host);
--   every registry query predicates on it, cross-scope ids answer the
--   same as unknown ids. No FK to gbp_orgs: that table is itself draft
--   (0012) and operator scope has no org row.
-- - Retention is a job, not a trigger: pruneClientReportLinkAudit()
--   deletes events/tombstones past the window (default 180 days) and
--   never touches an active link.
-- ============================================================================

CREATE TABLE IF NOT EXISTS gbp_client_report_links(
  id TEXT PRIMARY KEY,               -- opaque linkId, also inside the token
  scope_id TEXT NOT NULL,            -- tenant/org slug or operator scope
  client_id TEXT NOT NULL,           -- opaque client slug
  epoch INTEGER NOT NULL,            -- connection epoch at issue
  report_hash TEXT NOT NULL,         -- SHA-256 of the exact aggregate report
  branding_hash TEXT NOT NULL,       -- SHA-256 of validated branding
  token_hash TEXT NOT NULL UNIQUE,   -- SHA-256(token); token never stored
  issued_by TEXT,                    -- opaque actor slug, never an email
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,          -- <= created_at + 30 days, enforced in code
  revoked_at TEXT,
  revoked_by TEXT,                   -- opaque actor slug
  revoke_reason TEXT CHECK(revoke_reason IS NULL OR revoke_reason IN
    ('leaked','client_request','superseded','offboarded','other')),
  view_count INTEGER NOT NULL DEFAULT 0,
  denied_count INTEGER NOT NULL DEFAULT 0,
  first_viewed_at TEXT,
  last_viewed_at TEXT,
  last_denied_at TEXT);
CREATE INDEX IF NOT EXISTS idx_crl_scope_client
  ON gbp_client_report_links(scope_id, client_id, created_at);
CREATE INDEX IF NOT EXISTS idx_crl_expires
  ON gbp_client_report_links(expires_at, revoked_at);

CREATE TABLE IF NOT EXISTS gbp_client_report_link_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  event TEXT NOT NULL CHECK(event IN ('issued','viewed','denied','revoked')),
  reason TEXT CHECK(reason IS NULL OR reason IN
    ('leaked','client_request','superseded','offboarded','other',
     'revoked','expired','binding_mismatch','signature_or_expiry')),
  created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS idx_crle_link
  ON gbp_client_report_link_events(link_id, id);
CREATE INDEX IF NOT EXISTS idx_crle_scope_time
  ON gbp_client_report_link_events(scope_id, created_at);
