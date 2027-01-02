-- ============================================================================
-- DRAFT — DO NOT APPLY without the operator pre-deploy gate in DEPLOY.md.
-- NOT in migrations/ on purpose: `wrangler d1 migrations apply` must not
-- pick this up until an operator deliberately promotes it in a reviewed
-- change. No live database has this schema; src/alert-sender.mjs is a
-- dry-run planner and sends nothing with or without these tables.
--
-- 0015 (draft): alert sender ledger — recipients (consent proof AND
-- verification/suppression in ONE canonical table, v2.37 merge: two
-- draft tables with the same name would have silently collided),
-- per-location routes, dedupe/delivery record (docs/alert-sender.md).
-- Canonical recipient scope = client_id exactly; consent (notice shown)
-- and verification (mailbox control) are separate proofs, both required
-- for email. Global suppression (hard_bounce/invalid/complaint/
-- unsubscribe, and unknown reasons) must be enforced across clients at
-- query time — the PK alone cannot.
--
-- Minimisation: recipient email is stored because a future sender needs
-- it; reviewer names/comments/reply text are NEVER stored here (payloads
-- are rebuilt from Google at plan time and redacted). Consent rows keep
-- who/when/notice-version/channel so consent can be proven and withdrawn;
-- withdrawal sets revoked_at and the planner suppresses immediately.
-- Retention: delete recipient+route+delivery rows with the client on
-- disconnect/offboarding; delivery rows older than the dedupe cooldown
-- (default 72h, keep 90 days for audit) may be pruned.
-- ============================================================================

CREATE TABLE IF NOT EXISTS gbp_alert_recipients(
  id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('email','dashboard','webhook')),
  email TEXT,                              -- email channel only, lowercased
  consent_status TEXT NOT NULL CHECK(consent_status IN ('granted','revoked')),
  consent_granted_at TEXT NOT NULL,        -- ISO-8601 UTC
  consent_notice_version TEXT NOT NULL,    -- exact notice shown to recipient
  consent_channels TEXT NOT NULL,          -- JSON array, subset of channels
  consent_revoked_at TEXT,                 -- withdrawal always wins
  -- Verification (src/alert-recipients.mjs): hash only, never plaintext.
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK(status IN ('pending','verified','suppressed')),
  epoch INTEGER CHECK(epoch IS NULL OR epoch > 0),
  token_hash TEXT,
  token_expires_at TEXT,
  verify_attempts INTEGER NOT NULL DEFAULT 0 CHECK(verify_attempts >= 0),
  resends_today INTEGER NOT NULL DEFAULT 0 CHECK(resends_today >= 0),
  last_sent_at TEXT,
  resend_window_start TEXT,
  verified_at TEXT,
  suppression_reason TEXT
    CHECK(suppression_reason IS NULL OR suppression_reason IN
      ('hard_bounce','invalid','complaint','unsubscribe','soft_exhausted','manual')),
  suppressed_at TEXT,
  created_at TEXT NOT NULL,
  CHECK(email IS NULL OR email = lower(email)),
  CHECK(status <> 'verified' OR verified_at IS NOT NULL),
  CHECK(status <> 'suppressed' OR suppression_reason IS NOT NULL),
  CHECK(status = 'pending' OR token_hash IS NULL),
  PRIMARY KEY (client_id, id));
CREATE INDEX IF NOT EXISTS idx_alert_recipients_client
  ON gbp_alert_recipients(client_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alert_recipients_client_email
  ON gbp_alert_recipients(client_id, email) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_alert_recipients_email_status
  ON gbp_alert_recipients(email, status);

CREATE TABLE IF NOT EXISTS gbp_alert_routes(
  client_id TEXT NOT NULL,
  account_location TEXT NOT NULL,          -- accounts/{id}/locations/{id}
  recipient_ids TEXT NOT NULL,             -- JSON array, max 20, no wildcards
  tiers TEXT NOT NULL,                     -- JSON array of urgent/prompt/digest
  updated_at TEXT NOT NULL,
  PRIMARY KEY (client_id, account_location));

-- One row per planned-then-sent delivery. The UNIQUE dedupe_key is the
-- idempotency barrier: insert-before-send (status 'claimed') inside the
-- same write as the claim, then mark 'sent'/'failed'. A crash between
-- claim and send leaves a visible 'claimed' row to reconcile, never a
-- silent duplicate on Pub/Sub redelivery.
CREATE TABLE IF NOT EXISTS gbp_alert_deliveries(
  dedupe_key TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  account_location TEXT NOT NULL,
  review_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  channel TEXT NOT NULL CHECK(channel IN ('email','dashboard','webhook')),
  tier TEXT NOT NULL CHECK(tier IN ('urgent','prompt','digest')),
  status TEXT NOT NULL CHECK(status IN ('claimed','sent','failed','suppressed')),
  suppress_reason TEXT,
  fingerprint TEXT,                        -- alert-delivery dedupe fingerprint
  serious_allegation INTEGER NOT NULL DEFAULT 0,
  seeded INTEGER NOT NULL DEFAULT 0,       -- historical-import seed, never sent
  provider_message_id TEXT,
  claimed_at TEXT NOT NULL,
  sent_at TEXT);
CREATE INDEX IF NOT EXISTS idx_alert_deliveries_client_loc
  ON gbp_alert_deliveries(client_id, account_location, claimed_at);
