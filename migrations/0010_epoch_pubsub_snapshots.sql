-- 0010: scheduled-post connection epoch + Pub/Sub composite dedupe +
-- weekly report snapshots. Apply after 0009, before deploying this code.
-- ALTERs are run-once (SQLite has no ADD COLUMN IF NOT EXISTS): tracked
-- migrations only, same as 0003/0005/0007. Legacy scheduled rows get NULL
-- epoch and FAIL CLOSED at publish (cancelled by cron sweep) — re-queue
-- anything still wanted after applying. Legacy events keep NULL dedupe_key.
ALTER TABLE gbp_scheduled_posts ADD COLUMN connection_epoch INTEGER;
CREATE INDEX IF NOT EXISTS idx_sched_client_epoch ON gbp_scheduled_posts(client_id, connection_epoch, status);
ALTER TABLE gbp_events ADD COLUMN dedupe_key TEXT;
ALTER TABLE gbp_events ADD COLUMN payload_sha256 TEXT;
ALTER TABLE gbp_events ADD COLUMN subscription TEXT;
ALTER TABLE gbp_events ADD COLUMN publish_time TEXT;
ALTER TABLE gbp_events ADD COLUMN attributes_json TEXT;
ALTER TABLE gbp_events ADD COLUMN delivery_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE gbp_events ADD COLUMN last_seen_at TEXT;
DROP INDEX IF EXISTS idx_events_message_id;
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_dedupe_key ON gbp_events(dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_events_payload_hash ON gbp_events(payload_sha256);
CREATE TABLE IF NOT EXISTS gbp_report_snapshots(
  id TEXT PRIMARY KEY, client_id TEXT NOT NULL, account_location TEXT NOT NULL,
  location TEXT, period_days INTEGER NOT NULL, period_start TEXT, period_end TEXT,
  captured_at TEXT NOT NULL, source TEXT NOT NULL, connection_epoch INTEGER,
  rating_avg REAL, total_reviews INTEGER, rated_reviews INTEGER,
  unreplied INTEGER, low_star_unreplied INTEGER,
  completeness_score INTEGER, completeness_coverage REAL, sample_capped INTEGER NOT NULL DEFAULT 0,
  metrics_json TEXT, completeness_json TEXT, report_text TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(client_id, account_location, period_days, period_end, source));
CREATE INDEX IF NOT EXISTS idx_snapshots_client_time ON gbp_report_snapshots(client_id, captured_at);
