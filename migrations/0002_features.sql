-- Apply after 0001, before deploying code that uses scheduled posts / client voice.
-- Idempotent (IF NOT EXISTS). See DEPLOY.md section 3.
-- v2.2 features: scheduled posts queue + per-client reply voice/templates.
CREATE TABLE IF NOT EXISTS gbp_scheduled_posts(
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL, account_location TEXT NOT NULL,
  post_json TEXT NOT NULL, publish_at TEXT NOT NULL,
  status TEXT DEFAULT 'queued', result TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, published_at TEXT);
CREATE INDEX IF NOT EXISTS idx_sched_due ON gbp_scheduled_posts(status, publish_at);
CREATE TABLE IF NOT EXISTS gbp_client_voice(
  client_id TEXT PRIMARY KEY, tone TEXT DEFAULT 'warm', language TEXT DEFAULT 'auto',
  signoff TEXT DEFAULT '', business_name TEXT DEFAULT '',
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP);
