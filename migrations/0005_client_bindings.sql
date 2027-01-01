-- v2.7 security Wave A (M1/M2 + Pub/Sub dedupe). Apply BEFORE relying on
-- client bindings / event dedupe; the Worker also runs pre-migration
-- (legacy-unbound + no dedupe) so code-first deploys do not break.
-- SQLite has no ADD COLUMN IF NOT EXISTS; run this migration exactly once.
--
-- M2: per-client account/location allowlist. JSON array of resource names:
--   ["accounts/{id}/locations/{id}"]  exact location (preferred)
--   ["locations/{id}"]                that location under any account
--   ["accounts/{id}"]                 everything under the account (explicit)
-- NULL = legacy unbound (allowed, approval preview warns). '[]' = bound to
-- nothing (all targeted reads/writes refused). Set via POST /client-bindings
-- with the approval bearer after discovering accounts/locations at onboarding.
ALTER TABLE gbp_clients ADD COLUMN allowed_resources TEXT;
-- M3 (partial): Pub/Sub replay dedupe on message.messageId. NULLs (legacy /
-- messageId-less pushes) never collide under SQLite unique-index semantics.
ALTER TABLE gbp_events ADD COLUMN message_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_message_id ON gbp_events(message_id);
