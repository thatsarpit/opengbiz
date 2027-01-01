-- Wave E: approval-queue proposals store. Apply after 0005, before deploying
-- code that uses POST/GET /proposals. Idempotent (IF NOT EXISTS only).
--
-- A proposal is an agent-drafted, exact write payload waiting for a human
-- decision. It is NOT an approval: creating one (MCP bearer) grants nothing.
-- Only the human-held approval bearer can approve (which mints the existing
-- hash-bound, single-use, 15-minute approval in gbp_approvals) or reject.
-- payload_hash is SHA-256 of canonical JSON {tool,payload}, same binding as
-- gbp_approvals, so what the human saw is what can execute.
CREATE TABLE IF NOT EXISTS gbp_proposals(
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  tool TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  preview TEXT,
  status TEXT DEFAULT 'pending',
  created_by TEXT DEFAULT 'agent',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  decision_note TEXT,
  approval_id TEXT);
CREATE INDEX IF NOT EXISTS idx_proposals_status_exp ON gbp_proposals(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_proposals_client_status ON gbp_proposals(client_id, status, created_at);
