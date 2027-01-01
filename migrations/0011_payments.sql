-- Payments: entitlements granted only by verified provider webhooks;
-- payment events are the idempotency ledger (replays acknowledged once).
CREATE TABLE IF NOT EXISTS gbp_entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id TEXT, email TEXT, provider TEXT NOT NULL, subscription_id TEXT,
  plan TEXT, billing TEXT, band TEXT, currency TEXT, status TEXT NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(provider, subscription_id)
);
CREATE TABLE IF NOT EXISTS gbp_payment_events (
  event_id TEXT PRIMARY KEY, provider TEXT NOT NULL, type TEXT NOT NULL,
  subscription_id TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_gbp_entitlements_client ON gbp_entitlements(client_id, status);
