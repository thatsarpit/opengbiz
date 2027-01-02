// Alert delivery planner: turns the triage queue (review-alerts.mjs) into
// a delivery plan a future sender can execute — without sending anything.
//
// Honest scope: planning only. No email/push/webhook leaves OpenGBiz core
// yet. The planner exists so the sender, when it lands, inherits dedupe,
// caps and quiet-hours behaviour that is already tested instead of
// inventing it under pressure.
//
// Rules (research: docs/research/2027-01-02-alert-delivery.md):
//   - Alert once per material review event, per recipient channel set.
//     Same fingerprint = no re-alert; re-alert only on tier escalation
//     (or a serious allegation appearing) after a cooldown.
//   - Urgent/prompt go instant, digest tier batches to a daily digest
//     time. An empty digest is never scheduled ("only when new").
//   - Instant volume is capped per day, but overflow is rolled into the
//     digest (capped_and_batched), never dropped. Serious allegations
//     bypass the cap — a safety signal must not queue behind a burst.
//   - Historical reviews at first sync are seeded as known, not alerted
//     (import floods are the classic alert-fatigue failure).
//   - Two-phase state: planAlertDelivery never marks anything alerted.
//     Only commitAlertDelivery, called after a provider accepts a send,
//     records it. A crash between plan and send therefore re-plans the
//     alert instead of losing it (at-least-once, dedupe-keyed).
//   - Deferred (quiet-hours) instant alerts consume the same daily cap;
//     a sender must re-plan at deliver_after rather than executing a
//     stale plan, because state may have changed overnight.
//   - Channels are email/dashboard only. WhatsApp is rejected by name:
//     reports and alerts are not WhatsApp features in OpenGBiz.
import { alertQueue, alertPayload, validateAlertPrefs, quietDeferral } from "./review-alerts.mjs";

export const DELIVERY_CHANNELS = ["email", "dashboard"];
const TIER_RANK = { urgent: 0, prompt: 1, digest: 2, none: 3 };
const HOUR = 3600e3;

export const DEFAULT_DELIVERY_PREFS = Object.freeze({
  paused: false,                 // manual do-not-disturb for all alerts
  urgent_channels: ["email", "dashboard"],
  prompt_channels: ["email", "dashboard"],
  digest_channels: ["email", "dashboard"],
  digest_hour: 9,                // local hour the daily digest is due
  max_instant_per_day: 20,       // instant cap; overflow batches, not drops
  realert_cooldown_hours: 24,    // min gap before an escalation re-alert
});

const channelList = v => Array.isArray(v) && v.length <= DELIVERY_CHANNELS.length &&
  v.every(c => DELIVERY_CHANNELS.includes(c)) && new Set(v).size === v.length;
const PREF_RULES = {
  paused: v => typeof v === "boolean",
  urgent_channels: channelList,
  prompt_channels: channelList,
  digest_channels: channelList,
  digest_hour: v => Number.isInteger(v) && v >= 0 && v <= 23,
  max_instant_per_day: v => Number.isInteger(v) && v >= 1 && v <= 500,
  realert_cooldown_hours: v => Number.isFinite(v) && v >= 1 && v <= 720,
};

/** Strict validation, same contract as validateAlertPrefs: unknown keys
 *  (including a whatsapp channel smuggled in as a pref) fail closed. */
export function validateDeliveryPrefs(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, errors: ["prefs must be an object"] };
  const errors = [];
  for (const [k, v] of Object.entries(input)) {
    if (!(k in PREF_RULES)) errors.push(`unknown pref: ${k}`);
    else if (!PREF_RULES[k](v)) errors.push(`invalid pref: ${k}`);
  }
  return errors.length ? { ok: false, errors }
    : { ok: true, prefs: { ...DEFAULT_DELIVERY_PREFS, ...input } };
}

/** Stable fingerprint of the material alert event. Deliberately excludes
 *  comment text: state must never become a second copy of review content.
 *  Stars/tier/serious-flag changes (an edit that worsens) change it. */
export function alertFingerprint(review = {}, alert = {}) {
  const basis = [review?.review_id ?? "", alert?.stars ?? review?.stars ?? "",
    alert?.tier ?? "", alert?.serious_allegation ? "serious" : ""].join("|");
  let hash = 0x811c9dc5;
  for (let i = 0; i < basis.length; i++) {
    hash ^= basis.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

const parseMs = v => {
  const ms = typeof v === "number" ? v : Date.parse(v ?? "");
  return Number.isFinite(ms) ? ms : null;
};

/** Next local digest instant strictly after `nowMs`. */
export function nextDigestAt(nowMs, { digestHour = 9, tzOffsetMinutes = 330 } = {}) {
  const local = new Date(nowMs + tzOffsetMinutes * 60e3);
  let targetLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(),
    local.getUTCDate(), digestHour, 0, 0, 0);
  if (targetLocal < nowMs + tzOffsetMinutes * 60e3) targetLocal += 24 * HOUR;
  return new Date(targetLocal - tzOffsetMinutes * 60e3).toISOString();
}

const channelsFor = (tier, prefs) =>
  tier === "urgent" ? prefs.urgent_channels
  : tier === "prompt" ? prefs.prompt_channels
  : prefs.digest_channels;

/**
 * Plan delivery for compact reviews. `alertedState` maps review_id ->
 * { fingerprint, tier, alerted_at } as recorded by commitAlertDelivery.
 * `seedBeforeMs`: reviews created at/before this instant that were never
 * alerted are historical import — seeded, not alerted. `sentToday` is the
 * count of instant alerts already accepted today (cap accounting).
 * Returns send_now / digest / deferred / suppressed with named reasons.
 * Nothing is marked alerted here; see commitAlertDelivery.
 */
export function planAlertDelivery(reviews = [], {
  alertPrefs = {}, deliveryPrefs = {}, alertedState = {},
  now = Date.now(), sentToday = 0, seedBeforeMs = null, businessLabel = "",
  sampleCapped = false,
} = {}) {
  const nowMs = parseMs(now) ?? Date.now();
  const dCheck = validateDeliveryPrefs(deliveryPrefs);
  const prefs = dCheck.ok ? dCheck.prefs : { ...DEFAULT_DELIVERY_PREFS, paused: true };
  const aCheck = validateAlertPrefs(alertPrefs);
  const tz = (aCheck.ok ? aCheck.prefs : { tz_offset_minutes: 330 }).tz_offset_minutes;
  const rows = Array.isArray(reviews) ? reviews : [];
  const state = alertedState && typeof alertedState === "object" && !Array.isArray(alertedState)
    ? alertedState : {};
  const byId = new Map(); const uniqueRows = []; let duplicateRows = 0;
  for (const r of rows) {
    const id = typeof r?.review_id === "string" && r.review_id ? r.review_id : null;
    if (id && byId.has(id)) { duplicateRows += 1; continue; }
    if (id) byId.set(id, r);
    uniqueRows.push(r);
  }
  const queue = alertQueue(uniqueRows, alertPrefs, { now: nowMs, cap: 500, sampleCapped });

  const sendNow = [], digestItems = [], deferred = [], suppressed = [], seedKeys = [];
  const seen = new Set();
  let instantBudget = Number.isInteger(sentToday) && sentToday >= 0
    ? Math.max(0, prefs.max_instant_per_day - sentToday) : 0;

  for (const item of queue.queue) {
    const id = item.review_id;
    const suppress = reason => suppressed.push({ review_id: id, tier: item.tier, reason });
    if (!id) { suppress("missing_review_id"); continue; }
    if (seen.has(id)) { suppress("duplicate_in_batch"); continue; }
    seen.add(id);
    const review = byId.get(id) || {};
    const fingerprint = alertFingerprint(review, item);
    const prior = state[id];
    const createdMs = parseMs(review.created_at);
    if (!prior && seedBeforeMs !== null && createdMs !== null && createdMs <= seedBeforeMs) {
      seedKeys.push({ review_id: id, fingerprint, tier: item.tier,
        serious_allegation: Boolean(item.serious_allegation), seeded: true });
      suppress("historical_seed"); continue;
    }
    if (prefs.paused) { suppress("paused"); continue; }
    let realert = false;
    if (prior && typeof prior === "object") {
      if (prior.fingerprint === fingerprint) { suppress("already_alerted"); continue; }
      const escalated = TIER_RANK[item.tier] < (TIER_RANK[prior.tier] ?? 3);
      const seriousAdded = item.serious_allegation && !prior.serious_allegation;
      if (prior.seeded && !seriousAdded) { suppress("already_alerted_no_escalation"); continue; }
      if (!escalated && !seriousAdded) { suppress("already_alerted_no_escalation"); continue; }
      const lastMs = parseMs(prior.alerted_at);
      if (!item.serious_allegation && lastMs !== null &&
          nowMs - lastMs < prefs.realert_cooldown_hours * HOUR) {
        suppress("realert_cooldown"); continue;
      }
      realert = true;
    }
    const channels = channelsFor(item.tier, prefs);
    if (!channels.length) { suppress("channel_off"); continue; }
    const entry = {
      review_id: id, tier: item.tier, channels: [...channels],
      dedupe_key: `${id}:${fingerprint}`, fingerprint, realert,
      serious_allegation: Boolean(item.serious_allegation),
      payload: alertPayload(review, item, { businessLabel }),
    };
    if (item.tier === "digest") { digestItems.push(entry); continue; }
    if (instantBudget > 0 || item.serious_allegation) {
      if (instantBudget > 0) instantBudget -= 1;
      if (item.deferred_until) deferred.push({ ...entry, deliver_after: item.deferred_until });
      else sendNow.push(entry);
    } else if (prefs.digest_channels.length) {
      digestItems.push({ ...entry, channels: [...prefs.digest_channels],
        capped_and_batched: true });
    } else {
      suppress("capped_digest_off");
    }
  }
  for (let i = 0; i < duplicateRows; i++)
    suppressed.push({ review_id: null, tier: null, reason: "duplicate_in_batch" });
  // Digest must not land inside quiet hours: clamp to quiet-end.
  let digestAt = digestItems.length
    ? nextDigestAt(nowMs, { digestHour: prefs.digest_hour, tzOffsetMinutes: tz }) : null;
  if (digestAt && aCheck.ok) {
    const q = quietDeferral(Date.parse(digestAt), aCheck.prefs);
    if (q.quiet) digestAt = new Date(q.deliver_after_ms).toISOString();
  }
  const noneCount = queue.counts.none;
  return {
    send_now: sendNow,
    digest: {
      items: digestItems,
      next_digest_at: digestAt,
      note: digestItems.length ? null : "Empty digest is never sent.",
    },
    deferred,
    suppressed,
    seed_keys: seedKeys,
    counts: {
      send_now: sendNow.length, digest: digestItems.length,
      deferred: deferred.length, suppressed: suppressed.length,
      capped_and_batched: digestItems.filter(i => i.capped_and_batched).length,
      none: noneCount, total_reviews: rows.length,
    },
    burst: queue.burst,
    queue_truncated: queue.truncated,
    prefs_error: [...(dCheck.ok ? [] : dCheck.errors), ...(aCheck.ok ? [] : aCheck.errors)],
    sample_capped: Boolean(sampleCapped),
    note: "Delivery plan only — no alert is sent by OpenGBiz core yet, and " +
      "nothing is marked alerted until a sender commits after provider acceptance." +
      (sampleCapped ? " Counts cover fetched reviews only (scan capped)." : ""),
  };
}

/** Compact, payload-free summary for dashboard/API responses. */
export function deliverySummary(plan) {
  const reasons = {};
  for (const s of plan?.suppressed || []) reasons[s.reason] = (reasons[s.reason] || 0) + 1;
  return {
    counts: plan?.counts ?? null,
    next_digest_at: plan?.digest?.next_digest_at ?? null,
    suppressed_reasons: reasons,
    prefs_error: plan?.prefs_error ?? [],
    queue_truncated: Boolean(plan?.queue_truncated),
    sample_capped: Boolean(plan?.sample_capped),
    note: plan?.note ?? null,
  };
}

/**
 * Phase two: record deliveries a provider actually accepted (or seed keys
 * from a plan). Returns a NEW state object; the input is not mutated.
 * Bounded: oldest entries prune past `cap`, so state cannot grow forever.
 * Malformed entries are skipped, never guessed into state.
 */
export function commitAlertDelivery(alertedState = {}, delivered = [], { now = Date.now(), cap = 5000 } = {}) {
  const nowMs = parseMs(now) ?? Date.now();
  const limit = Number.isInteger(cap) && cap >= 1 && cap <= 50000 ? cap : 5000;
  const next = {};
  if (alertedState && typeof alertedState === "object" && !Array.isArray(alertedState))
    for (const [k, v] of Object.entries(alertedState))
      if (!DANGEROUS_KEYS.has(k) && v && typeof v === "object" &&
          typeof v.fingerprint === "string")
        next[k] = sanitiseStateEntry(v);
  let committed = 0;
  for (const e of Array.isArray(delivered) ? delivered : []) {
    if (!e || typeof e.review_id !== "string" || !e.review_id ||
        DANGEROUS_KEYS.has(e.review_id) ||
        typeof e.fingerprint !== "string" || !e.fingerprint) continue;
    next[e.review_id] = {
      fingerprint: e.fingerprint,
      tier: ALERT_TIER_SET.has(e.tier) ? e.tier : "digest",
      serious_allegation: Boolean(e.serious_allegation),
      ...(e.seeded ? { seeded: true } : {}),
      alerted_at: new Date(nowMs).toISOString(),
    };
    committed += 1;
  }
  const keys = Object.keys(next);
  if (keys.length > limit) {
    keys.sort((a, b) => (parseMs(next[a].alerted_at) ?? 0) - (parseMs(next[b].alerted_at) ?? 0));
    for (const k of keys.slice(0, keys.length - limit)) delete next[k];
  }
  return { state: next, committed, pruned: Math.max(0, keys.length - limit) };
}
const ALERT_TIER_SET = new Set(["urgent", "prompt", "digest", "none"]);
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const sanitiseStateEntry = v => ({
  fingerprint: v.fingerprint,
  tier: ALERT_TIER_SET.has(v.tier) ? v.tier : "digest",
  serious_allegation: Boolean(v.serious_allegation),
  ...(v.seeded ? { seeded: true } : {}),
  alerted_at: typeof v.alerted_at === "string" ? v.alerted_at : null,
});
