// Review alert triage: which new/unreplied reviews deserve an instant
// alert, which can wait for a digest, and which must never wake anyone.
//
// Honest scope: this is classification only. OpenGBiz stores Pub/Sub
// events (see /pubsub in worker.mjs) but has no alert sender in core yet,
// so nothing here sends email/WhatsApp/push. The dashboard surfaces the
// queue so an operator sees the same ordering a future sender would use,
// and the payload builder is the contract that sender must honour
// (PII-redacted, truncated, no reviewer contact details — Google does not
// give us any, and we never invent a route back to the reviewer).
//
// Rules (defaults, all operator-tunable within validated bounds):
//   urgent  — 1-2 stars, or a serious allegation at any rating, or any
//             unreplied review escalated past its tier SLA.
//   prompt  — 3 stars: same-day attention, not a 3am wake-up.
//   digest  — 4-5 stars: batched, never instant.
//   none    — already replied, or invalid stars (fail quiet, never guess
//             a rating to justify an alert).
// Quiet hours defer non-urgent alerts to the end of the quiet window;
// urgent alerts bypass quiet hours only when the operator opted in.
import { redactPII } from "./ai-draft.mjs";

export const ALERT_TIERS = ["urgent", "prompt", "digest", "none"];

// Same serious-allegation lexicon family as the /try/ demo guardrail
// (src/demo-draft.mjs): safety/legal/discrimination terms escalate at any
// star rating, because a 5-star review can still describe harm.
const SERIOUS = /\b(food poisoning|poison\w*|hospitali[sz]ed|injur\w*|allergic reaction|scam|fraud|stole|stolen|theft|police complaint|legal action|lawyer|discriminat\w*|harass\w*|assault\w*|abus\w*|vomit\w*|cockroach|expired medicine|wrong medicine|died|death|racist|molest\w*|zeher|bimar)\b|बीमार|ज़हर/i;
// Context guards: keyword triage is negation-blind, so strip the common
// benign phrases first ("not a scam", "allergy-friendly", "near the
// hospital", "died laughing"). False positives remain possible — the UI
// label is "serious allegation", a human confirms before acting.
const BENIGN = /\b(not a scam|no scam|allergy[- ]friendly|near (the )?(hospital|police station)|died laughing|legal (parking|tender))\b/gi;
const hasSerious = text => SERIOUS.test(String(text ?? "").replace(BENIGN, " "));

export const DEFAULT_ALERT_PREFS = Object.freeze({
  urgent_max_stars: 2,        // stars <= this are urgent
  prompt_max_stars: 3,        // stars <= this (and > urgent) are prompt
  urgent_sla_hours: 4,        // reply target for urgent
  prompt_sla_hours: 24,       // reply target for prompt
  digest_sla_hours: 72,       // reply target for digest
  quiet_start_hour: 22,       // local hour quiet hours begin (inclusive)
  quiet_end_hour: 8,          // local hour quiet hours end (exclusive)
  tz_offset_minutes: 330,     // operator local offset from UTC (IST default)
  urgent_bypasses_quiet: false, // opt-in: default never wakes anyone
  enabled_tiers: ["urgent", "prompt", "digest"], // operator tier switches
});

const PREF_RULES = {
  urgent_max_stars: v => Number.isInteger(v) && v >= 1 && v <= 4,
  prompt_max_stars: v => Number.isInteger(v) && v >= 1 && v <= 5,
  urgent_sla_hours: v => Number.isFinite(v) && v >= 0.25 && v <= 168,
  prompt_sla_hours: v => Number.isFinite(v) && v >= 1 && v <= 336,
  digest_sla_hours: v => Number.isFinite(v) && v >= 1 && v <= 720,
  quiet_start_hour: v => Number.isInteger(v) && v >= 0 && v <= 23,
  quiet_end_hour: v => Number.isInteger(v) && v >= 0 && v <= 23,
  tz_offset_minutes: v => Number.isInteger(v) && v >= -720 && v <= 840,
  urgent_bypasses_quiet: v => typeof v === "boolean",
  enabled_tiers: v => Array.isArray(v) && v.length <= 3 &&
    v.every(t => ["urgent", "prompt", "digest"].includes(t)) &&
    new Set(v).size === v.length,
};

/** Strict prefs validation: unknown keys and out-of-range values fail
 *  closed with named errors; a partial prefs object merges over defaults
 *  only after every supplied key validates. Cross-field: prompt band must
 *  sit above the urgent band, SLAs must not shrink as tier urgency falls. */
export function validateAlertPrefs(input = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, errors: ["prefs must be an object"] };
  const errors = [];
  for (const [k, v] of Object.entries(input)) {
    if (!(k in PREF_RULES)) errors.push(`unknown pref: ${k}`);
    else if (!PREF_RULES[k](v)) errors.push(`invalid pref: ${k}`);
  }
  if (errors.length) return { ok: false, errors };
  const prefs = { ...DEFAULT_ALERT_PREFS, ...input };
  if (prefs.prompt_max_stars <= prefs.urgent_max_stars)
    errors.push("prompt_max_stars must exceed urgent_max_stars");
  if (!(prefs.urgent_sla_hours <= prefs.prompt_sla_hours &&
        prefs.prompt_sla_hours <= prefs.digest_sla_hours))
    errors.push("SLA hours must not shrink as urgency falls");
  return errors.length ? { ok: false, errors } : { ok: true, prefs };
}

const HOUR = 3600e3;
const parseMs = v => {
  const ms = typeof v === "number" ? v : Date.parse(v ?? "");
  return Number.isFinite(ms) ? ms : null;
};

/** Local-hour quiet check + deferral instant. Quiet window may wrap
 *  midnight (22->8 default) or sit inside one day (13->15); start==end
 *  means no quiet hours. Returns ms timestamp to deliver at/after. */
export function quietDeferral(nowMs, prefs) {
  const { quiet_start_hour: start, quiet_end_hour: end, tz_offset_minutes: off } = prefs;
  if (start === end) return { quiet: false, deliver_after_ms: nowMs };
  const local = new Date(nowMs + off * 60e3);
  const h = local.getUTCHours();
  const quiet = start < end ? (h >= start && h < end) : (h >= start || h < end);
  if (!quiet) return { quiet: false, deliver_after_ms: nowMs };
  // Next local quiet-end: today if still ahead in local time, else tomorrow.
  const endLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(),
    local.getUTCDate(), end, 0, 0, 0);
  const localNow = nowMs + off * 60e3;
  const targetLocal = endLocal > localNow ? endLocal : endLocal + 24 * HOUR;
  return { quiet: true, deliver_after_ms: targetLocal - off * 60e3 };
}

const TIER_RANK = { urgent: 0, prompt: 1, digest: 2, none: 3 };
const escalate = tier =>
  tier === "digest" ? "prompt" : tier === "prompt" ? "urgent" : tier;

/**
 * Classify one compact review (shape from compactReview in gbp.mjs).
 * Returns tier, machine-readable reasons, SLA deadline, age, overdue and
 * quiet-hours deferral. Never throws on malformed rows: unknown stars or
 * a missing timestamp degrade to digest/none with the reason named,
 * because a triage bug must not become a 3am false alarm or a lost
 * serious allegation (serious text still escalates without stars).
 */
export function classifyReviewAlert(review = {}, prefsInput = {}, now = Date.now()) {
  const checked = validateAlertPrefs(prefsInput);
  const prefs = checked.ok ? checked.prefs : DEFAULT_ALERT_PREFS;
  const nowMs = parseMs(now) ?? Date.now();
  const stars = Number.isInteger(review?.stars) && review.stars >= 1 && review.stars <= 5
    ? review.stars : null;
  const comment = typeof review?.comment === "string" ? review.comment : "";
  const serious = hasSerious(comment);
  const createdMs = parseMs(review?.created_at);
  const ageHours = createdMs !== null && createdMs <= nowMs
    ? (nowMs - createdMs) / HOUR : null;

  if (review?.replied)
    return result("none", ["already_replied"], prefs, { stars, serious, ageHours, nowMs, createdMs });
  if (stars === null && !serious)
    return result("none", ["unknown_stars"], prefs, { stars, serious, ageHours, nowMs, createdMs });

  const reasons = [];
  let tier;
  if (serious) { tier = "urgent"; reasons.push("serious_allegation"); }
  else if (stars <= prefs.urgent_max_stars) { tier = "urgent"; reasons.push("low_stars"); }
  else if (stars <= prefs.prompt_max_stars) { tier = "prompt"; reasons.push("mid_stars"); }
  else { tier = "digest"; reasons.push("high_stars"); }

  // Past SLA escalates one tier; waiting over a week is urgent at any
  // rating (a 5-star review at 1000h must not sit at prompt forever).
  // Final sla_deadline may be in the past — that is the overdue signal.
  let overdue = ageHours !== null && ageHours > slaFor(tier, prefs);
  if (overdue && tier !== "urgent") {
    tier = ageHours > 168 ? "urgent" : escalate(tier);
    reasons.push("sla_overdue_escalated");
    overdue = ageHours > slaFor(tier, prefs);
  } else if (overdue) {
    reasons.push("sla_overdue");
  }
  // Operator tier switches (dashboard prefs wiring): a disabled tier is
  // suppressed to none, never silently re-tiered. Serious allegations are
  // the one exception to a *partial* switch-off: if any tier is enabled a
  // serious allegation still surfaces as urgent, because turning off
  // low-star instant alerts must not hide a safety/legal claim. Turning
  // every tier off (enabled_tiers: []) is a full mute and wins.
  if (!prefs.enabled_tiers.includes(tier) &&
      !(serious && prefs.enabled_tiers.length > 0)) {
    const r = result("none", [...reasons, "tier_disabled_by_prefs"], prefs,
      { stars, serious, ageHours, nowMs, createdMs, overdue });
    return { ...r, suppressed_tier: tier };
  }
  if (serious && !prefs.enabled_tiers.includes("urgent"))
    reasons.push("serious_overrides_tier_prefs");
  return result(tier, reasons, prefs, { stars, serious, ageHours, nowMs, createdMs, overdue });
}

const slaFor = (tier, prefs) =>
  tier === "urgent" ? prefs.urgent_sla_hours
  : tier === "prompt" ? prefs.prompt_sla_hours
  : tier === "digest" ? prefs.digest_sla_hours : null;

function result(tier, reasons, prefs, { stars, serious, ageHours, nowMs, createdMs, overdue = false }) {
  const slaHours = slaFor(tier, prefs);
  const { quiet, deliver_after_ms } = tier === "none"
    ? { quiet: false, deliver_after_ms: nowMs }
    : quietDeferral(nowMs, prefs);
  const deferred = quiet && !(tier === "urgent" && prefs.urgent_bypasses_quiet);
  return {
    tier, reasons, stars, serious_allegation: serious,
    age_hours: ageHours === null ? null : Math.round(ageHours * 10) / 10,
    sla_hours: slaHours,
    sla_deadline: slaHours !== null && createdMs !== null
      ? new Date(createdMs + slaHours * HOUR).toISOString() : null,
    overdue: Boolean(overdue),
    quiet_hours: quiet,
    deferred_until: deferred ? new Date(deliver_after_ms).toISOString() : null,
    deliver_now: tier !== "none" && !deferred,
  };
}

/**
 * Ordered alert queue over compact reviews: urgent first, then prompt,
 * then digest; within a tier oldest first (longest waiting = most at
 * risk), unknown-age last. `none` rows are counted, not queued. The cap
 * is explicit and truncation is reported, never silent.
 */
export function alertQueue(reviews = [], prefsInput = {}, { now = Date.now(), cap = 50, sampleCapped = false } = {}) {
  const prefsCheck = validateAlertPrefs(prefsInput);
  const rows = Array.isArray(reviews) ? reviews : [];
  const limit = Number.isInteger(cap) && cap >= 1 && cap <= 500 ? cap : 50;
  const classified = rows.map(r => ({ review: r, alert: classifyReviewAlert(r, prefsInput, now) }));
  const counts = { urgent: 0, prompt: 0, digest: 0, none: 0, overdue: 0, deferred: 0, suppressed: 0 };
  for (const { alert } of classified) {
    counts[alert.tier] += 1;
    if (alert.overdue && alert.tier !== "none") counts.overdue += 1;
    if (alert.deferred_until) counts.deferred += 1;
    if (alert.suppressed_tier) counts.suppressed += 1;
  }
  const queued = classified
    .filter(({ alert }) => alert.tier !== "none")
    .sort((a, b) =>
      TIER_RANK[a.alert.tier] - TIER_RANK[b.alert.tier] ||
      (b.alert.age_hours ?? -1) - (a.alert.age_hours ?? -1));
  return {
    counts,
    burst: reviewBurst(rows, prefsInput, { now }),
    total_reviews: rows.length,
    truncated: queued.length > limit,
    queue: queued.slice(0, limit).map(({ review, alert }) => ({
      review_id: typeof review?.review_id === "string" ? review.review_id : null,
      ...alert,
    })),
    sample_capped: Boolean(sampleCapped),
    prefs_applied: prefsCheck.ok ? prefsCheck.prefs : null,
    prefs_error: prefsCheck.ok ? null : prefsCheck.errors,
    note: "Classification only — no alert is sent by OpenGBiz core yet; this is the queue a sender would deliver. No dedupe/alerted-state yet: a sender must track what it already sent." +
      (sampleCapped ? " Counts cover fetched reviews only (scan capped), not totals." : ""),
  };
}

/**
 * Payload contract for a future sender (email/push/webhook). Comment text
 * is PII-redacted and truncated; reviewer display name is first-name only;
 * no links, no contact route, no reply text. A serious allegation is
 * labelled as an allegation, never restated as fact.
 */
export function alertPayload(review = {}, alert, { businessLabel = "" } = {}) {
  if (!alert || alert.tier === "none" || !ALERT_TIERS.includes(alert.tier)) return null;
  const label = String(businessLabel ?? "").replace(/\S+:\/\/\S+/g, " ").replace(/[^\p{L}\p{M}\p{N} &'’.-]+/gu, " ")
    .replace(/\s+/g, " ").trim().slice(0, 60).trim();
  const { text } = redactPII(typeof review?.comment === "string" ? review.comment : "");
  const excerpt = text.replace(/@[\w.]+/g, "[handle]").replace(/\b[\w-]+\.(com|in|net|org|io|co|me|ly|site|shop|online|info|biz|app|link|xyz)\b/gi, "[link]").replace(/\s+/g, " ").trim().slice(0, 280);
  const rawFirst = String(review?.reviewer ?? "").trim().split(/\s+/)[0]?.slice(0, 40) || "";
  const firstName = rawFirst && !/[\d@]|:\/\//.test(rawFirst) && redactPII(rawFirst).text === rawFirst
    ? rawFirst : null;
  const stars = alert?.stars ?? null;
  const headline = alert?.serious_allegation
    ? `Serious allegation in a ${stars ? `${stars}-star ` : ""}review${label ? ` for ${label}` : ""} — read it yourself before replying`
    : `${stars ? `${stars}-star ` : ""}review needs a reply${label ? ` for ${label}` : ""}`;
  return {
    kind: "review_alert",
    tier: alert?.tier ?? "none",
    reasons: Array.isArray(alert?.reasons) ? [...alert.reasons] : [],
    headline,
    business_label: label || null,
    reviewer_first_name: firstName,
    stars,
    excerpt: excerpt || null,
    sla_deadline: alert?.sla_deadline ?? null,
    deferred_until: alert?.deferred_until ?? null,
    auto_reply: false,
    note: "Alert only. Nothing has been posted; a human approves the exact reply text.",
  };
}

/**
 * Unusual-burst flag over compact reviews: >=3 low-star (<= urgent band)
 * reviews created inside a rolling 24h window ending at `now`. Labelled
 * neutrally — a burst can be a genuinely bad day; this classifier cannot
 * prove coordination or inauthenticity, so it never says "fake attack".
 * Serious allegations inside the burst raise severity. Future-dated and
 * timestamp-less rows are excluded and counted, never assumed recent.
 */
export function reviewBurst(reviews = [], prefsInput = {}, { now = Date.now(), windowHours = 24, threshold = 3 } = {}) {
  const checked = validateAlertPrefs(prefsInput);
  const prefs = checked.ok ? checked.prefs : DEFAULT_ALERT_PREFS;
  const nowMs = parseMs(now) ?? Date.now();
  const win = Number.isFinite(windowHours) && windowHours >= 1 && windowHours <= 168 ? windowHours : 24;
  const min = Number.isInteger(threshold) && threshold >= 2 && threshold <= 50 ? threshold : 3;
  const rows = Array.isArray(reviews) ? reviews : [];
  let lowInWindow = 0, seriousInWindow = 0, excludedNoTime = 0, excludedFuture = 0;
  for (const r of rows) {
    const createdMs = parseMs(r?.created_at);
    if (createdMs === null) { excludedNoTime += 1; continue; }
    if (createdMs > nowMs) { excludedFuture += 1; continue; }
    if (r?.replied) continue; // already handled: not an alerting burst
    if (nowMs - createdMs > win * HOUR) continue;
    const stars = Number.isInteger(r?.stars) && r.stars >= 1 && r.stars <= 5 ? r.stars : null;
    const serious = hasSerious(typeof r?.comment === "string" ? r.comment : "");
    if (stars !== null && stars <= prefs.urgent_max_stars) lowInWindow += 1;
    if (serious) seriousInWindow += 1;
  }
  const burst = lowInWindow >= min;
  return {
    burst,
    severity: !burst ? "none" : seriousInWindow ? "urgent" : "prompt",
    low_star_in_window: lowInWindow,
    serious_in_window: seriousInWindow,
    window_hours: win,
    threshold: min,
    excluded_no_time: excludedNoTime,
    excluded_future: excludedFuture,
    label: burst ? "unusual review burst" : null,
    note: burst
      ? "Human review advised. A burst alone does not prove reviews are fake or coordinated."
      : null,
  };
}

/**
 * Edited-review re-alert decision (Google distinguishes NEW_REVIEW from
 * UPDATED_REVIEW): re-alert only when the edit materially worsens —
 * rating drops into a more urgent tier, or a serious allegation appears
 * that was not there before. Cosmetic edits and improvements stay quiet,
 * so operators are not re-woken for every typo fix.
 */
export function editRealert(before = {}, after = {}, prefsInput = {}, now = Date.now()) {
  const a = classifyReviewAlert(before, prefsInput, now);
  const b = classifyReviewAlert(after, prefsInput, now);
  const reasons = [];
  if (a.tier !== "none" && TIER_RANK[b.tier] < TIER_RANK[a.tier]) reasons.push("tier_escalated");
  if (a.tier === "none" && (b.tier === "urgent" || b.tier === "prompt")) reasons.push("became_actionable");
  if (b.serious_allegation && !a.serious_allegation) reasons.push("serious_allegation_added");
  if (Number.isInteger(before?.stars) && Number.isInteger(after?.stars) &&
      after.stars < before.stars && b.tier === "urgent" && a.tier !== "urgent") reasons.push("stars_dropped_to_urgent");
  return { realert: reasons.length > 0 && b.tier !== "none", reasons,
    before_tier: a.tier, after_tier: b.tier, alert: b };
}

/**
 * Parse alert prefs from dashboard query params (the browser holds prefs
 * local-only until tenant accounts ship, so it sends them per request;
 * the server never trusts them beyond this strict allowlist). Unknown
 * params are ignored, malformed values fail closed with named errors and
 * the caller falls back to defaults — a hand-edited URL cannot widen
 * alerting beyond validated bounds or enable a sender.
 * Params: alert_tiers=urgent,prompt,digest|none, alert_quiet_start,
 * alert_quiet_end, alert_tz_offset, alert_urgent_bypass=1|0.
 */
export function alertPrefsFromQuery(searchParams) {
  const get = k => {
    try { return typeof searchParams?.get === "function"
      ? searchParams.get(k) : searchParams?.[k] ?? null; }
    catch { return null; }
  };
  const input = {}, errors = [];
  const tiers = get("alert_tiers");
  if (tiers !== null && tiers !== undefined && tiers !== "") {
    const list = String(tiers).split(",").map(t => t.trim().toLowerCase()).filter(Boolean);
    input.enabled_tiers = list.length === 1 && list[0] === "none" ? [] : list;
  }
  const intParam = (param, key) => {
    const v = get(param);
    if (v === null || v === undefined || v === "") return;
    if (!/^-?\d+$/.test(String(v).trim())) { errors.push(`invalid pref: ${key}`); return; }
    input[key] = Number(v);
  };
  intParam("alert_quiet_start", "quiet_start_hour");
  intParam("alert_quiet_end", "quiet_end_hour");
  intParam("alert_tz_offset", "tz_offset_minutes");
  const bypass = get("alert_urgent_bypass");
  if (bypass !== null && bypass !== undefined && bypass !== "") {
    if (["1", "true"].includes(String(bypass).toLowerCase())) input.urgent_bypasses_quiet = true;
    else if (["0", "false"].includes(String(bypass).toLowerCase())) input.urgent_bypasses_quiet = false;
    else errors.push("invalid pref: urgent_bypasses_quiet");
  }
  if (errors.length) return { ok: false, errors, prefs: { ...DEFAULT_ALERT_PREFS } };
  const checked = validateAlertPrefs(input);
  return checked.ok
    ? { ok: true, errors: [], prefs: checked.prefs, input }
    : { ok: false, errors: checked.errors, prefs: { ...DEFAULT_ALERT_PREFS } };
}
