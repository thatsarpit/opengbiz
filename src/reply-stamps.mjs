// First-reply stamps: OpenGBiz's own write-once record of when it first
// posted a reply to a review.
//
// Why: Google's reviewReply exposes only updateTime ("when the reply was
// last modified") — there is no reply createTime in the v4 or v1alpha
// resource, and updateReply both creates and edits, so an edited reply
// moves the only timestamp Google gives us. Measuring response time from
// updateTime therefore overstates the wait after any edit, and the true
// first-reply time is unrecoverable from Google afterwards. Research:
// docs/research/2027-01-02-first-reply-stamp.md.
//
// Semantics, deliberately narrow:
// - Stamped once, on the first successful OpenGBiz reply post for a
//   (client, account_location, review) triple. INSERT OR IGNORE: edits
//   posted later through OpenGBiz never move the stamp.
// - Replies posted outside OpenGBiz (Google UI, another tool) are NEVER
//   backfilled: no stamp means responseStats falls back to Google's
//   last-update timestamp and labels the source as such.
// - Deleting the reply through OpenGBiz clears the stamp, so a later
//   repost stamps its own first-reply time instead of inheriting the
//   deleted reply's. Known limitation, undetectable from Google's data:
//   a reply deleted AND reposted outside OpenGBiz leaves a stale stamp
//   that still looks consistent (the repost moves Google's updateTime
//   forward, past the stamp), so that row measures to the original
//   first reply. The consistency check in responseStats catches stamps
//   after Google's last update, not this case — do not claim otherwise.
// - The worker pre-reads the review before posting and stamps only when
//   no reply existed, so editing an externally-posted reply never
//   stamps the edit time as a first reply. If the pre-read fails, no
//   stamp is taken (conservative: labelled Google fallback).
// - Minimisation: ids + timestamp only. No reviewer, comment, reply text
//   or actor is stored.
// - GATED + best-effort: schema is migrations-draft/0014 (not in
//   migrations/, not applied). Every function here swallows a missing
//   table / missing DB and reports { stamped: false } / [] instead of
//   throwing — a stamp failure must never fail or roll back a reply that
//   Google already accepted, and reads must keep working pre-migration.
import { isAccountLocation, isReviewId, isClientId } from "./security.mjs";

const validKey = ({ clientId, accountLocation, reviewId } = {}) =>
  isClientId(clientId) && isAccountLocation(accountLocation) &&
  isReviewId(reviewId);

const missingTable = e => /no such table/i.test(String(e?.message || e));

/** Record the first-reply time. `at` is the timestamp Google returned for
 *  the posted reply when available, else the caller's clock. Returns
 *  { stamped, first_reply_at } — stamped:false (never a throw) when the
 *  draft table is absent, the key is invalid, or the write fails. An
 *  existing stamp is kept and returned (write-once). */
export async function stampFirstReply(env, { clientId, accountLocation,
  reviewId, at } = {}) {
  const when = Number.isFinite(Date.parse(at || ""))
    ? new Date(Date.parse(at)).toISOString() : new Date().toISOString();
  if (!validKey({ clientId, accountLocation, reviewId }) || !env?.DB?.prepare)
    return { stamped: false, first_reply_at: null, reason: "unavailable" };
  try {
    await env.DB.prepare(
      `INSERT OR IGNORE INTO gbp_reply_stamps
         (client_id, account_location, review_id, first_reply_at)
       VALUES (?, ?, ?, ?)`)
      .bind(clientId, accountLocation, reviewId, when).run();
    const row = await env.DB.prepare(
      `SELECT first_reply_at FROM gbp_reply_stamps
        WHERE client_id=? AND account_location=? AND review_id=?`)
      .bind(clientId, accountLocation, reviewId).first();
    return row?.first_reply_at
      ? { stamped: true, first_reply_at: row.first_reply_at }
      : { stamped: false, first_reply_at: null, reason: "unavailable" };
  } catch (e) {
    return { stamped: false, first_reply_at: null,
      reason: missingTable(e) ? "migration_required" : "unavailable" };
  }
}

/** Clear a stamp after OpenGBiz deletes the reply. Best-effort. */
export async function clearReplyStamp(env, { clientId, accountLocation,
  reviewId } = {}) {
  if (!validKey({ clientId, accountLocation, reviewId }) || !env?.DB?.prepare)
    return { cleared: false };
  try {
    await env.DB.prepare(
      `DELETE FROM gbp_reply_stamps
        WHERE client_id=? AND account_location=? AND review_id=?`)
      .bind(clientId, accountLocation, reviewId).run();
    return { cleared: true };
  } catch { return { cleared: false }; }
}

/** Stamps for one client+location as a Map review_id -> first_reply_at.
 *  Empty map pre-migration or on any read failure (fallback labelling in
 *  responseStats keeps the numbers honest). Capped: a location's fetched
 *  review scan is itself capped, so 2000 stamp rows is ample headroom. */
export async function listReplyStamps(env, { clientId, accountLocation } = {}) {
  const out = new Map();
  if (!isClientId(clientId) || !isAccountLocation(accountLocation) ||
      !env?.DB?.prepare) return out;
  try {
    const { results } = await env.DB.prepare(
      `SELECT review_id, first_reply_at FROM gbp_reply_stamps
        WHERE client_id=? AND account_location=?
        ORDER BY first_reply_at DESC LIMIT 2000`)
      .bind(clientId, accountLocation).all();
    for (const r of results || [])
      if (isReviewId(r.review_id) &&
          Number.isFinite(Date.parse(r.first_reply_at || "")))
        out.set(r.review_id, r.first_reply_at);
  } catch { /* pre-migration: no stamps, Google fallback applies */ }
  return out;
}

/** Pure merge: attach first_reply_at to compact rows that have a stamp.
 *  Rows without a stamp keep first_reply_at:null — never invented. */
export function mergeFirstReply(rows = [], stamps = new Map()) {
  return (rows || []).map(r => ({ ...r,
    // Never attach a (stale) stamp to a currently-unreplied row.
    first_reply_at: r?.replied
      ? (stamps.get(r?.review_id) || r?.first_reply_at || null) : null }));
}

/** Delete every stamp for a client (disconnect/offboarding). Best-effort:
 *  safe pre-migration. A reconnected client_id must not inherit stamps
 *  from the previous connection. */
export async function clearClientReplyStamps(env, clientId) {
  if (!isClientId(clientId) || !env?.DB?.prepare) return { cleared: false };
  try {
    await env.DB.prepare("DELETE FROM gbp_reply_stamps WHERE client_id=?")
      .bind(clientId).run();
    return { cleared: true };
  } catch { return { cleared: false }; }
}
