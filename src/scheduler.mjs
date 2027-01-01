// Posts scheduler queue. A post is approval-gated AT QUEUE TIME (exact payload
// hash consumed then); the cron handler later publishes the already-approved
// payload. No unapproved post can enter the queue.
import { isPublicHttpsUrl, isAccountLocation, redactSecrets, findUnsafeUrls } from "./security.mjs";
export const POST_TYPES = ["STANDARD", "EVENT", "OFFER", "ALERT"];
const CTA_TYPES = ["BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP", "CALL"];
const POST_KEYS = new Set(["name","languageCode","summary","callToAction","media","topicType","alertType","event","offer"]);
const ALERT_TYPES = ["ALERT_TYPE_UNSPECIFIED", "COVID_19"];
export function validatePost(post) {
  const errors = [];
  if (!post || typeof post !== "object" || Array.isArray(post)) return ["post must be an object"];
  // Unknown/server-managed fields (createTime, searchUrl, ...) are rejected:
  // nothing may execute that the approval preview did not name.
  for (const k of Object.keys(post)) if (!POST_KEYS.has(k)) errors.push(`post.${k} is not an allowed field`);
  if (post.alertType !== undefined && !ALERT_TYPES.includes(post.alertType))
    errors.push(`alertType must be ${ALERT_TYPES.join("/")}`);
  if (post.languageCode !== undefined && !/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(String(post.languageCode)))
    errors.push("languageCode must be a BCP-47 language tag");
  if (JSON.stringify(post).length > 16384) errors.push("post payload over 16KB");
  if (!post.summary || String(post.summary).trim().length < 3) errors.push("summary required");
  if (String(post.summary || "").length > 1500) errors.push("summary over 1500 chars");
  if (post.topicType && !POST_TYPES.includes(post.topicType)) errors.push(`topicType must be ${POST_TYPES.join("/")}`);
  const cta = post.callToAction;
  if (cta !== undefined) {
    if (!cta || typeof cta !== "object") errors.push("callToAction must be an object");
    else {
      if (cta.actionType && !CTA_TYPES.includes(cta.actionType)) errors.push(`callToAction.actionType must be ${CTA_TYPES.join("/")}`);
      if (cta.url !== undefined && !isPublicHttpsUrl(cta.url)) errors.push("callToAction.url must be a public https URL");
    }
  }
  if (post.media !== undefined) {
    if (!Array.isArray(post.media) || post.media.length > 10) errors.push("media must be an array of at most 10 items");
    else for (const m of post.media) {
      if (!isPublicHttpsUrl(m?.sourceUrl)) errors.push("every media sourceUrl must be a public https URL");
      if (m?.mediaFormat !== undefined && m.mediaFormat !== "PHOTO") errors.push("post media mediaFormat must be PHOTO");
    }
  }
  // Nested offer/event/cta/media URLs: no javascript:/data:/http:/private targets.
  for (const p of findUnsafeUrls(post)) errors.push(`${p} must be a public https URL`);
  return [...new Set(errors)];
}
export function validateScheduledPost(post = {}, publishAt) {
  const errors = validatePost(post);
  const t = Date.parse(publishAt || "");
  if (!t) errors.push("publish_at must be ISO datetime");
  else if (t < Date.now() - 60e3) errors.push("publish_at is in the past");
  else if (t > Date.now() + 90 * 864e5) errors.push("publish_at over 90 days out");
  return errors;
}
export const duePosts = (rows, now = Date.now()) =>
  rows.filter(r => r.status === "queued" && Date.parse(r.publish_at) <= now);

const MAX_ATTEMPTS = 3;
// Runs from Worker scheduled() cron. deps injected for tests.
// Safety: each row is claimed atomically (queued -> publishing) before any
// Google call, so overlapping cron invocations cannot double-publish. A claim
// stuck >30 min (crashed isolate) becomes reclaimable. Transient Google
// failures (429/5xx/network) requeue up to MAX_ATTEMPTS; others fail closed.
export async function runScheduler(env, { clientFor, audit = async () => {}, checkBinding = null, checkEpoch = null } = {}) {
  // Epoch sweep (migration 0010): queued rows stamped under a previous
  // connection (or legacy NULL) are cancelled before due-selection so they
  // cannot starve the LIMIT and can never publish after reconnect.
  if (checkEpoch) {
    try {
      const { results: stale } = await env.DB.prepare(
        `SELECT s.id,s.client_id,s.connection_epoch,c.connection_epoch AS current_epoch,c.revoked
           FROM gbp_scheduled_posts s LEFT JOIN gbp_clients c ON c.id=s.client_id
          WHERE s.status='queued' LIMIT 200`).all();
      for (const r of stale || []) {
        if (r.connection_epoch === null || r.revoked || r.current_epoch === null ||
            r.connection_epoch !== r.current_epoch) {
          await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='cancelled',result=? WHERE id=? AND status='queued'")
            .bind("cancelled: connection epoch stale (disconnect/reconnect since queue time)", r.id).run();
          await audit(env, r.client_id, "scheduled_post_epoch_cancelled", String(r.id));
        }
      }
    } catch (e) { if (!/no such column|has no column/i.test(String(e?.message || e))) throw e; }
  }
  const nowIso = new Date().toISOString();
  const stuckBefore = new Date(Date.now() - 30 * 60e3).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT * FROM gbp_scheduled_posts
      WHERE (status='queued' AND publish_at<=?)
         OR (status='publishing' AND claimed_at IS NOT NULL AND claimed_at<?)
      ORDER BY publish_at LIMIT 20`)
    .bind(nowIso, stuckBefore).all();
  const out = [];
  for (const row of results || []) {
    const claimStamp = new Date().toISOString(); // claim token: final updates must match it
    const claim = await env.DB.prepare(
      `UPDATE gbp_scheduled_posts SET status='publishing',claimed_at=?
        WHERE id=? AND ((status='queued' AND publish_at<=?) OR (status='publishing' AND claimed_at<?))`)
      .bind(claimStamp, row.id, nowIso, stuckBefore).run();
    if ((claim.meta?.changes || 0) !== 1) { out.push({ id: row.id, status: "skipped_claimed_elsewhere" }); continue; }
    try {
      if (row.client_id === "demo") throw Object.assign(new Error("demo client is read-only sample data"), { code: "demo_read_only" });
      if (!isAccountLocation(row.account_location)) throw new Error("invalid account_location in queue");
      const post = JSON.parse(row.post_json);
      const errs = validatePost(post); // re-validate at publish time (defense in depth)
      if (errs.length) throw new Error(`queued post failed re-validation: ${errs.join("; ")}`);
      // Binding may have tightened since queue time: re-check before publishing.
      if (checkBinding) await checkBinding(row.client_id, row.account_location);
      // Final epoch re-check immediately before the Google call (terminal).
      if (checkEpoch && row.connection_epoch !== undefined) {
        const current = await checkEpoch(row.client_id);
        if (row.connection_epoch === null || current === null || row.connection_epoch !== current)
          throw Object.assign(new Error("connection epoch stale; post cancelled, re-queue after reconnect"),
            { code: "connection_epoch_stale" });
      }
      const c = await clientFor(env, row.client_id);
      const res = await c.createPost(row.account_location, post);
      await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='published',published_at=CURRENT_TIMESTAMP,result=? WHERE id=? AND status='publishing' AND claimed_at=?")
        .bind(redactSecrets(JSON.stringify(res)).slice(0, 500), row.id, claimStamp).run();
      out.push({ id: row.id, status: "published" });
    } catch (e) {
      const attempts = (row.attempts || 0) + 1;
      const transient = e.code !== "connection_epoch_stale" &&
        (e.status === 429 || e.status >= 500 || e.code === "network");
      const msg = redactSecrets(String(e.message || e)).slice(0, 500);
      if (transient && attempts < MAX_ATTEMPTS) {
        const retryAt = new Date(Date.now() + (15 + Math.floor(Math.random()*10)) * 60e3).toISOString();
        await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='queued',publish_at=?,attempts=?,result=? WHERE id=? AND status='publishing' AND claimed_at=?")
          .bind(retryAt, attempts, msg, row.id, claimStamp).run();
        out.push({ id: row.id, status: "requeued", attempts, error: msg.slice(0, 200) });
      } else {
        await env.DB.prepare(`UPDATE gbp_scheduled_posts SET status='${e.code === "connection_epoch_stale" ? "cancelled" : "failed"}',attempts=?,result=? WHERE id=? AND status='publishing' AND claimed_at=?`)
          .bind(attempts, msg, row.id, claimStamp).run();
        out.push({ id: row.id, status: "failed", error: msg.slice(0, 200) });
      }
    }
    await audit(env, row.client_id, "scheduled_post_publish", `${row.id} ${out[out.length - 1].status}`);
  }
  return { checked: (results || []).length, results: out };
}
