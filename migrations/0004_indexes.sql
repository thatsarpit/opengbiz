-- Apply after 0003. See DEPLOY.md section 3.
-- v2.4 quality pass: query indexes for housekeeping/list paths. Idempotent.
CREATE INDEX IF NOT EXISTS idx_events_created ON gbp_events(created_at);
CREATE INDEX IF NOT EXISTS idx_audit_created ON gbp_audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_scheduled_client_status ON gbp_scheduled_posts(client_id,status,publish_at);
CREATE INDEX IF NOT EXISTS idx_nonces_client ON gbp_connect_nonces(client_id,used);
