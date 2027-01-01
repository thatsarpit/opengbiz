-- ============================================================================
-- DRAFT — DO NOT APPLY. NOT in migrations/ on purpose: `wrangler d1
-- migrations apply` must not pick this up until the tenancy launch gates in
-- docs/multi-tenancy.md are met (Google verification, legal pages, tenant
-- isolation review, backup/restore drill) and an operator deliberately
-- promotes it to migrations/0012_tenancy_billing.sql in a reviewed change.
--
-- 0012 (draft, renumbered 2027-01-02; 0011 is live payments): multi-tenancy (orgs/users/memberships/sessions/invites) +
-- billing (checkout intents, provider subscriptions, webhook event ledger).
--
-- Safety properties:
-- - Additive only. Existing rows keep working in operator mode: every new
--   org_id on existing tables is NULL, and NULL means "legacy operator
--   client, invisible to tenants" (fail closed, never shared).
-- - No passwords anywhere: identity is magic-link/OIDC (docs/multi-tenancy.md);
--   sessions/invites store SHA-256 hashes only.
-- - No card/payment data: provider ids + entitlement state only. Webhook
--   ledger stores payload HASH + normalized fields, never the raw body.
-- - ALTER TABLEs are run-once (SQLite has no ADD COLUMN IF NOT EXISTS):
--   tracked migrations only, same as 0003/0005/0007/0010.
-- - Assignment runbook (per client, after apply): set gbp_clients.org_id,
--   then backfill proposals/approvals/audit org_id from the client, set a
--   location binding (0005), and verify with a tenant session that the
--   client appears in exactly one org before inviting that org's users.
-- ============================================================================

-- --- Tenancy core -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS gbp_orgs(
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','suspended','deleted')),
  plan_id TEXT NOT NULL DEFAULT 'solo'
    CHECK(plan_id IN ('solo','growth','agency','scale','self_host')),
  entitlement_status TEXT NOT NULL DEFAULT 'none'
    CHECK(entitlement_status IN ('trialing','active','past_due','paused',
      'cancelled','incomplete','suspended','none')),
  current_period_end TEXT,
  grace_ends_at TEXT,
  billing_provider TEXT CHECK(billing_provider IN ('paddle','razorpay')),
  billing_customer_id TEXT,
  billing_subscription_id TEXT,
  last_billing_event_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_orgs_billing_customer
  ON gbp_orgs(billing_provider, billing_customer_id);

CREATE TABLE IF NOT EXISTS gbp_users(
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE, -- stored lowercased by the login flow
  display_name TEXT,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('active','disabled','deleted')),
  email_verified_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP);

CREATE TABLE IF NOT EXISTS gbp_memberships(
  org_id TEXT NOT NULL REFERENCES gbp_orgs(id),
  user_id TEXT NOT NULL REFERENCES gbp_users(id),
  role TEXT NOT NULL CHECK(role IN ('owner','admin','approver','viewer')),
  status TEXT NOT NULL DEFAULT 'active'
    CHECK(status IN ('invited','active','revoked')),
  invited_by_user_id TEXT REFERENCES gbp_users(id),
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(org_id, user_id));
CREATE INDEX IF NOT EXISTS idx_memberships_user
  ON gbp_memberships(user_id, status);

-- Invite capability links: hash only, single-use, expiring, email-bound.
CREATE TABLE IF NOT EXISTS gbp_org_invites(
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES gbp_orgs(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','approver','viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  invited_by_user_id TEXT REFERENCES gbp_users(id),
  expires_at TEXT NOT NULL,
  accepted_at TEXT,
  revoked_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_org_invites_org
  ON gbp_org_invites(org_id, expires_at);

-- Tenant sessions: opaque ogbt1.<id>.<secret>, hash at rest, bound to ONE
-- (user, org) pair. Revoking a membership must revoke its sessions in the
-- same change (resolveTenantSession also re-checks membership every call).
CREATE TABLE IF NOT EXISTS gbp_tenant_sessions(
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES gbp_users(id),
  org_id TEXT NOT NULL REFERENCES gbp_orgs(id),
  secret_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  last_seen_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_tenant_sessions_user_org
  ON gbp_tenant_sessions(user_id, org_id, expires_at);
CREATE INDEX IF NOT EXISTS idx_tenant_sessions_exp
  ON gbp_tenant_sessions(expires_at);

-- --- Billing ----------------------------------------------------------------
-- Server-created checkout intent: binds org+plan+provider BEFORE the buyer
-- reaches the provider. Webhook custom_data/notes must reference a live
-- intent (or an already-linked customer/subscription) to grant anything.
CREATE TABLE IF NOT EXISTS gbp_checkout_intents(
  id TEXT PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES gbp_orgs(id),
  provider TEXT NOT NULL CHECK(provider IN ('paddle','razorpay')),
  plan_id TEXT NOT NULL
    CHECK(plan_id IN ('solo','growth','agency','scale')),
  status TEXT NOT NULL DEFAULT 'created'
    CHECK(status IN ('created','completed','expired','abandoned')),
  created_by_user_id TEXT REFERENCES gbp_users(id),
  expires_at TEXT NOT NULL,
  completed_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX IF NOT EXISTS idx_checkout_intents_org
  ON gbp_checkout_intents(org_id, status, expires_at);

CREATE TABLE IF NOT EXISTS gbp_subscriptions(
  id TEXT PRIMARY KEY, -- '<provider>:<provider_subscription_id>'
  org_id TEXT NOT NULL REFERENCES gbp_orgs(id),
  provider TEXT NOT NULL CHECK(provider IN ('paddle','razorpay')),
  provider_customer_id TEXT,
  provider_subscription_id TEXT NOT NULL,
  plan_id TEXT NOT NULL
    CHECK(plan_id IN ('solo','growth','agency','scale')),
  status TEXT NOT NULL
    CHECK(status IN ('trialing','active','past_due','paused','cancelled',
      'incomplete')),
  current_period_end TEXT,
  cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
  last_event_id TEXT,
  last_event_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(provider, provider_subscription_id));
CREATE INDEX IF NOT EXISTS idx_subscriptions_org
  ON gbp_subscriptions(org_id, status);

-- Webhook ledger / idempotency: UNIQUE(provider,event_id) is the dedupe
-- claim. Payload hash detects same-id-different-payload conflicts. Raw
-- bodies are NOT stored (PII minimisation; provider dashboard is the
-- source for replay). status: received -> processed|ignored|quarantined|
-- failed (failed/stale-received rows may be re-driven by provider retry).
CREATE TABLE IF NOT EXISTS gbp_billing_events(
  provider TEXT NOT NULL CHECK(provider IN ('paddle','razorpay')),
  event_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  event_type TEXT NOT NULL,
  org_id TEXT,
  subscription_id TEXT,
  status TEXT NOT NULL DEFAULT 'received'
    CHECK(status IN ('received','processed','ignored','quarantined','failed')),
  error TEXT,
  occurred_at TEXT,
  received_at TEXT NOT NULL,
  processed_at TEXT,
  PRIMARY KEY(provider, event_id));
CREATE INDEX IF NOT EXISTS idx_billing_events_status
  ON gbp_billing_events(status, received_at);
CREATE INDEX IF NOT EXISTS idx_billing_events_org
  ON gbp_billing_events(org_id, received_at);

-- --- Org ownership on existing tables (NULL = legacy operator, fail closed) -
ALTER TABLE gbp_clients ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
CREATE INDEX IF NOT EXISTS idx_clients_org ON gbp_clients(org_id, revoked);

-- Denormalized org for tenant queue/audit queries. Source of truth stays
-- gbp_clients.org_id; tenant proposal reads JOIN through the client so a
-- stale denormalized value can never leak across orgs.
ALTER TABLE gbp_proposals ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
ALTER TABLE gbp_proposals ADD COLUMN decided_by_user_id TEXT REFERENCES gbp_users(id);
CREATE INDEX IF NOT EXISTS idx_proposals_org_status
  ON gbp_proposals(org_id, status, expires_at);

ALTER TABLE gbp_approvals ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
ALTER TABLE gbp_approvals ADD COLUMN decided_by_user_id TEXT REFERENCES gbp_users(id);
CREATE INDEX IF NOT EXISTS idx_approvals_org ON gbp_approvals(org_id, expires_at);

ALTER TABLE gbp_audit_log ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
ALTER TABLE gbp_audit_log ADD COLUMN actor_user_id TEXT REFERENCES gbp_users(id);
CREATE INDEX IF NOT EXISTS idx_audit_org ON gbp_audit_log(org_id, id);

ALTER TABLE gbp_scheduled_posts ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
CREATE INDEX IF NOT EXISTS idx_scheduled_org
  ON gbp_scheduled_posts(org_id, status, publish_at);

-- Tenant-issued agent tokens / OAuth grants bind to an org (and user).
-- NULL = legacy operator-issued; tenant mode must require non-NULL before
-- either surface is exposed to tenants (docs/multi-tenancy.md gates).
ALTER TABLE gbp_scoped_tokens ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
ALTER TABLE gbp_oauth_grants ADD COLUMN org_id TEXT REFERENCES gbp_orgs(id);
ALTER TABLE gbp_oauth_grants ADD COLUMN user_id TEXT REFERENCES gbp_users(id);

-- Backfill denormalized org from the owning client where already assigned
-- (no-op on first apply: all clients are still legacy NULL until the
-- assignment runbook runs).
UPDATE gbp_proposals SET org_id =
  (SELECT org_id FROM gbp_clients WHERE id = gbp_proposals.client_id)
  WHERE org_id IS NULL;
UPDATE gbp_approvals SET org_id =
  (SELECT org_id FROM gbp_clients WHERE id = gbp_approvals.client_id)
  WHERE org_id IS NULL;
UPDATE gbp_scheduled_posts SET org_id =
  (SELECT org_id FROM gbp_clients WHERE id = gbp_scheduled_posts.client_id)
  WHERE org_id IS NULL;
