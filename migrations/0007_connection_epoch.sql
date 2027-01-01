-- M5: connection epoch. Apply after 0006 and BEFORE deploying epoch-aware
-- code: mint/consume/approve fail closed with migration_required while these
-- columns are absent, rather than silently minting unstamped approvals.
-- SQLite has no ADD COLUMN IF NOT EXISTS; run this migration exactly once
-- (tracked migrations / baseline procedure, same as 0003/0005). Additive
-- only: no table rebuilds, no data loss, safe to apply while old code runs
-- (old code never reads or writes the new columns).
--
-- Threat: an approval (15-min, hash-bound) or pending proposal minted under
-- one Google connection must not execute after that client disconnects and/or
-- reconnects -- possibly as a different Google account / different locations
-- under the same client_id. Reconnect-without-disconnect (OAuth callback
-- upsert) previously invalidated neither.
--
-- Design: gbp_clients.connection_epoch is a per-client counter starting at 1,
-- bumped on EVERY disconnect and EVERY (re)connect. Proposals and approvals
-- are stamped with the epoch current at mint time. Execution/approval is a
-- single atomic UPDATE that also requires the stamped epoch to still equal
-- the client's current epoch (and revoked=0), so there is no check-then-act
-- window for a disconnect/reconnect to slip through.
--
-- Existing rows: clients start at epoch 1. Pre-existing approvals/proposals
-- get NULL epoch/client_id and therefore FAIL CLOSED (approvals live 15
-- minutes anyway; pending proposals must be re-proposed). That is intended:
-- nothing minted before this migration can execute after it.
ALTER TABLE gbp_clients ADD COLUMN connection_epoch INTEGER NOT NULL DEFAULT 1;
ALTER TABLE gbp_approvals ADD COLUMN client_id TEXT;
ALTER TABLE gbp_approvals ADD COLUMN connection_epoch INTEGER;
ALTER TABLE gbp_proposals ADD COLUMN connection_epoch INTEGER;
CREATE INDEX IF NOT EXISTS idx_approvals_client_epoch ON gbp_approvals(client_id, connection_epoch);
CREATE INDEX IF NOT EXISTS idx_proposals_client_epoch ON gbp_proposals(client_id, connection_epoch, status);
