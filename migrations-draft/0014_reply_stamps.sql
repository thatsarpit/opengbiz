-- ============================================================================
-- DRAFT — DO NOT APPLY without the operator pre-deploy gate in DEPLOY.md.
-- NOT in migrations/ on purpose: `wrangler d1 migrations apply` must not
-- pick this up until an operator deliberately promotes it to
-- migrations/0014_reply_stamps.sql in a reviewed change. No live database
-- has this schema yet; src/reply-stamps.mjs is best-effort and every read
-- falls back to Google's reply updateTime while the table is absent.
--
-- 0014 (draft): write-once first-reply stamps (src/reply-stamps.mjs).
-- Google's reviewReply has no createTime, only updateTime (last modified),
-- so an edited reply moves the only reply timestamp Google exposes and
-- response-time stats overstate the wait. This table records when
-- OpenGBiz first posted a reply; edits never move it (INSERT OR IGNORE),
-- deleting the reply through OpenGBiz clears it, and replies posted
-- outside OpenGBiz are never backfilled.
--
-- Minimisation: ids + timestamp only — no reviewer, comment, reply text
-- or actor. Retention follows the client: rows are keyed by client_id and
-- should be deleted with the client on disconnect/offboarding.
-- ============================================================================

CREATE TABLE IF NOT EXISTS gbp_reply_stamps(
  client_id TEXT NOT NULL,
  account_location TEXT NOT NULL,    -- accounts/{id}/locations/{id}
  review_id TEXT NOT NULL,
  first_reply_at TEXT NOT NULL,      -- ISO-8601 UTC, write-once
  PRIMARY KEY (client_id, account_location, review_id));
CREATE INDEX IF NOT EXISTS idx_reply_stamps_client_loc
  ON gbp_reply_stamps(client_id, account_location);
