// Posts scheduler queue. A post is approval-gated AT QUEUE TIME (exact payload
// hash consumed then); the cron handler later publishes the already-approved
// payload. No unapproved post can enter the queue.
import { isPublicHttpsUrl, isAccountLocation, redactSecrets, findUnsafeUrls } from "./security.mjs";
export const POST_TYPES = ["STANDARD", "EVENT", "OFFER", "ALERT"];
const CTA_TYPES = ["BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP", "CALL"];
export function validatePost(post) {
  const errors = [];
  if (!post || typeof post !== "object" || Array.isArray(post)) return ["post must be an object"];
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
    else for (const m of post.media)
      if (!isPublicHttpsUrl(m?.sourceUrl)) errors.push("every media sourceUrl must be a public https URL");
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
export async function runScheduler(env, { clientFor, audit = async () => {} } = {}) {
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
      const c = await clientFor(env, row.client_id);
      const res = await c.createPost(row.account_location, post);
      await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='published',published_at=CURRENT_TIMESTAMP,result=? WHERE id=? AND status='publishing' AND claimed_at=?")
        .bind(redactSecrets(JSON.stringify(res)).slice(0, 500), row.id, claimStamp).run();
      out.push({ id: row.id, status: "published" });
    } catch (e) {
      const attempts = (row.attempts || 0) + 1;
      const transient = e.status === 429 || e.status >= 500 || e.code === "network";
      const msg = redactSecrets(String(e.message || e)).slice(0, 500);
      if (transient && attempts < MAX_ATTEMPTS) {
        const retryAt = new Date(Date.now() + (15 + Math.floor(Math.random()*10)) * 60e3).toISOString();
        await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='queued',publish_at=?,attempts=?,result=? WHERE id=? AND status='publishing' AND claimed_at=?")
          .bind(retryAt, attempts, msg, row.id, claimStamp).run();
        out.push({ id: row.id, status: "requeued", attempts, error: msg.slice(0, 200) });
      } else {
        await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='failed',attempts=?,result=? WHERE id=? AND status='publishing' AND claimed_at=?")
          .bind(attempts, msg, row.id, claimStamp).run();
        out.push({ id: row.id, status: "failed", error: msg.slice(0, 200) });
      }
    }
    await audit(env, row.client_id, "scheduled_post_publish", `${row.id} ${out[out.length - 1].status}`);
  }
  return { checked: (results || []).length, results: out };
}
