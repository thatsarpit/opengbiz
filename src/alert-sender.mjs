// Alert sender DESIGN, gated and dry-run only (v2.36.0).
//
// This module plans deliveries; it never sends. There is no provider call,
// no fetch, no env secret read beyond boolean presence checks in
// senderGate(), and no WhatsApp channel (WhatsApp report/alert sending is
// explicitly not an OpenGBiz feature — a route asking for it is rejected,
// not silently rerouted). A future sender may only execute a plan when
// every gate in docs/alert-sender.md is green: operator opt-in flag,
// provider configured, per-recipient consent on record, per-location
// routing, dedupe ledger applied, caps respected.
//
// Why plan-first: Pub/Sub delivery is at-least-once, so duplicates are
// normal; consent can be withdrawn between queueing and sending; and an
// agency operator must never receive another client's reviews because a
// route defaulted to "everyone". Every rule below fails closed: unknown
// recipient, missing consent, unrouted location, stale consent proof or a
// duplicate dedupe key all suppress with a named reason instead of sending.
import { classifyReviewAlert, alertPayload, validateAlertPrefs } from "./review-alerts.mjs";
import { eligibleRecipients, normalizeEmail } from "./alert-recipients.mjs";

export const ALERT_CHANNELS = ["email", "dashboard", "webhook"];
export const SENDER_DEFAULTS = Object.freeze({
  max_per_recipient_per_day: 20,   // instant (urgent+prompt) cap
  max_digest_items: 50,            // per digest delivery
  dedupe_cooldown_hours: 72,       // same review+tier+recipient window
  consent_max_age_days: 365,       // re-confirm consent yearly
});

const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const cleanId = v => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(v) ? v : null;
// Same strict normaliser as recipient verification — one definition of a
// sendable address. IDN/unicode addresses are consistently unsupported.
const cleanEmail = v => normalizeEmail(v);
const parseMs = v => {
  const ms = typeof v === "number" ? v : Date.parse(v ?? "");
  return Number.isFinite(ms) ? ms : null;
};
const TIER_RANK = { urgent: 0, prompt: 1, digest: 2, none: 3 };

/**
 * Validate one recipient + its consent record. Consent must be explicit:
 * status "granted", a granted_at timestamp, the notice version shown, and
 * the channels/tiers it covers. "Implied", missing or revoked consent is
 * not consent. Withdrawal (revoked_at) always wins over grant.
 */
export function validateRecipient(input = {}, { now = Date.now() } = {}) {
  const errors = [];
  if (!isObj(input)) return { ok: false, errors: ["recipient must be an object"] };
  const id = cleanId(input.id);
  if (!id) errors.push("recipient id invalid");
  const channel = ALERT_CHANNELS.includes(input.channel) ? input.channel : null;
  if (!channel) errors.push(input.channel === "whatsapp"
    ? "channel whatsapp is not an OpenGBiz alert channel"
    : "channel must be email|dashboard|webhook");
  const email = channel === "email" ? cleanEmail(input.email) : null;
  if (channel === "email" && !email) errors.push("email recipient needs a valid email");
  const c = isObj(input.consent) ? input.consent : {};
  const grantedMs = parseMs(c.granted_at);
  const revokedMs = parseMs(c.revoked_at);
  if (c.status !== "granted") errors.push("consent not granted");
  if (grantedMs === null) errors.push("consent granted_at missing/invalid");
  if (typeof c.notice_version !== "string" || !c.notice_version.trim())
    errors.push("consent notice_version missing (proof of what was shown)");
  if (revokedMs !== null) errors.push("consent revoked");
  const nowMs = parseMs(now) ?? Date.now();
  if (grantedMs !== null && grantedMs > nowMs) errors.push("consent granted_at in future");
  const consentChannels = Array.isArray(c.channels) && c.channels.length
    ? c.channels.filter(x => ALERT_CHANNELS.includes(x)) : [];
  if (!consentChannels.length) errors.push("consent channels missing (explicit scope required)");
  else if (channel && !consentChannels.includes(channel))
    errors.push("consent does not cover this channel");
  if (errors.length) return { ok: false, errors, id };
  return { ok: true, errors: [], recipient: {
    id, channel, email,
    consent: { status: "granted", granted_at: new Date(grantedMs).toISOString(),
      notice_version: c.notice_version.trim().slice(0, 40),
      channels: consentChannels },
  } };
}

/**
 * Validate one per-location route. Routing is explicit and scoped:
 * a route names exactly one client + account_location, the recipient ids
 * for that location, and the tiers they get. There is no wildcard
 * location and no default recipient — unrouted means unsent.
 */
export function validateRoute(input = {}) {
  const errors = [];
  if (!isObj(input)) return { ok: false, errors: ["route must be an object"] };
  const clientId = cleanId(input.client_id);
  if (!clientId) errors.push("route client_id invalid");
  const loc = typeof input.account_location === "string" &&
    /^accounts\/[A-Za-z0-9_-]+\/locations\/[A-Za-z0-9_-]+$/.test(input.account_location)
    ? input.account_location : null;
  if (!loc) errors.push("route account_location must be accounts/{id}/locations/{id} (no wildcards)");
  const recipientIds = Array.isArray(input.recipient_ids)
    ? [...new Set(input.recipient_ids.map(cleanId).filter(Boolean))] : [];
  if (!recipientIds.length) errors.push("route needs at least one recipient_id");
  if (recipientIds.length > 20) errors.push("route recipient cap is 20");
  const tiers = Array.isArray(input.tiers) && input.tiers.length
    ? [...new Set(input.tiers.filter(t => ["urgent", "prompt", "digest"].includes(t)))]
    : ["urgent", "prompt", "digest"];
  if (!tiers.length) errors.push("route tiers empty/invalid");
  if (errors.length) return { ok: false, errors };
  return { ok: true, errors: [], route: {
    client_id: clientId, account_location: loc,
    recipient_ids: recipientIds.slice(0, 20), tiers } };
}

/**
 * Deterministic dedupe key for one planned delivery. Same client +
 * location + review + recipient + tier inside the cooldown = duplicate,
 * however many times Pub/Sub redelivers or the queue is replanned. A tier
 * escalation produces a new key (material worsening re-alerts, matching
 * editRealert); a cosmetic edit keeps the key and stays quiet.
 */
export function dedupeKey({ clientId, accountLocation, reviewId, recipientId, tier }) {
  const parts = [clientId, accountLocation, reviewId, recipientId, tier]
    .map(v => String(v ?? "").replace(/[^A-Za-z0-9._/-]/g, "_").slice(0, 120));
  return `alert:${parts.join(":")}`;
}

/**
 * Sender gate: the single place a future executor checks before touching
 * a provider. Default is OFF. Enabling requires the explicit flag AND a
 * configured provider binding/secret (presence only — values are never
 * returned or logged) AND the dedupe ledger migration applied. This
 * function cannot enable anything by itself; it only reports.
 */
export function senderGate(env = {}) {
  const reasons = [];
  if (String(env.ALERT_SENDER_ENABLED ?? "").toLowerCase() !== "true")
    reasons.push("ALERT_SENDER_ENABLED is not true (default off)");
  const provider = env.EMAIL && typeof env.EMAIL.send === "function" ? "cloudflare-email-binding"
    : typeof env.ALERT_EMAIL_PROVIDER_KEY === "string" && env.ALERT_EMAIL_PROVIDER_KEY.length >= 16
      ? "provider-key" : null;
  if (!provider) reasons.push("no email provider configured (EMAIL binding or provider key)");
  if (String(env.ALERT_LEDGER_READY ?? "").toLowerCase() !== "true")
    reasons.push("dedupe/consent ledger migration not confirmed applied");
  return { enabled: reasons.length === 0, provider, reasons,
    note: "Gate report only. Planning is always dry-run; execution needs every reason cleared plus a reviewed sender change." };
}

/**
 * Plan deliveries for one location's reviews. Pure and dry-run: returns
 * would-send / deferred / suppressed decisions with reasons, grouped
 * digest batches, and the dedupe keys a ledger must record atomically
 * with any future send. Inputs:
 *   reviews     compact reviews (gbp.mjs shape)
 *   clientId, accountLocation, businessLabel
 *   recipients  raw recipient+consent records (validated here)
 *   routes      raw routes (only the exact client+location route applies)
 *   ledger      prior deliveries [{ dedupe_key, sent_at, tier }]
 *   prefs       alert prefs (validated; invalid -> defaults + error named)
 *   caps        overrides within SENDER_DEFAULTS bounds
 *   sentToday   { recipientId: count } instant sends already done today
 */
export function planAlertDeliveries({
  reviews = [], clientId, accountLocation, businessLabel = "",
  recipients = [], routes = [], ledger = [], prefs: prefsInput = {},
  caps = {}, sentToday = {}, now = Date.now(),
  // Verification records (alert-recipients.mjs). Consent proves what was
  // shown; verification proves mailbox control — neither substitutes.
  // null = legacy consent-only planning (stamped on the plan, NOT
  // sendable); an array (even []) enforces verified+unsuppressed for
  // the email channel, scope = clientId exactly.
  recipientRecords = null, recipientEpoch = null,
} = {}) {
  const nowMs = parseMs(now) ?? Date.now();
  const prefsCheck = validateAlertPrefs(prefsInput);
  const prefs = prefsCheck.ok ? prefsCheck.prefs : validateAlertPrefs({}).prefs;
  const capDay = intIn(caps.max_per_recipient_per_day, 1, 200, SENDER_DEFAULTS.max_per_recipient_per_day);
  const capDigest = intIn(caps.max_digest_items, 1, 200, SENDER_DEFAULTS.max_digest_items);
  const cooldownMs = intIn(caps.dedupe_cooldown_hours, 1, 720, SENDER_DEFAULTS.dedupe_cooldown_hours) * 3600e3;
  const consentMaxMs = intIn(caps.consent_max_age_days, 30, 1095, SENDER_DEFAULTS.consent_max_age_days) * 86400e3;

  const suppressed = [], deferred = [], instant = [], digestItems = new Map();
  const suppress = (reviewId, recipientId, reason, tier = null) =>
    suppressed.push({ review_id: reviewId ?? null, recipient_id: recipientId ?? null, tier, reason });

  const verificationGate = recipientRecords === null
    ? "not_supplied_consent_only" : "enforced";
  const verifiedEmails = recipientRecords === null ? null
    : new Set(eligibleRecipients(
        Array.isArray(recipientRecords) ? recipientRecords : [],
        { scope: clientId, epoch: recipientEpoch, now }).eligible);
  // Recipients: invalid/consentless records are named, never used.
  const validRecipients = new Map();
  const seenEmails = new Set();
  for (const raw of Array.isArray(recipients) ? recipients : []) {
    const v = validateRecipient(raw, { now: nowMs });
    if (!v.ok) { suppress(null, v.id ?? null, `recipient_invalid: ${v.errors.join("; ")}`); continue; }
    if (validRecipients.has(v.recipient.id)) {
      suppress(null, v.recipient.id, "duplicate_recipient_id"); continue;
    }
    if (nowMs - Date.parse(v.recipient.consent.granted_at) > consentMaxMs) {
      suppress(null, v.recipient.id, "consent_stale_reconfirm_required"); continue;
    }
    if (v.recipient.channel === "email") {
      if (seenEmails.has(v.recipient.email)) {
        suppress(null, v.recipient.id, "duplicate_recipient_email"); continue;
      }
      seenEmails.add(v.recipient.email);
      if (verifiedEmails && !verifiedEmails.has(v.recipient.email)) {
        suppress(null, v.recipient.id, "recipient_not_verified_or_suppressed");
        continue;
      }
    }
    validRecipients.set(v.recipient.id, v.recipient);
  }

  // Route: exactly one route may match this client+location.
  const matching = (Array.isArray(routes) ? routes : [])
    .map(validateRoute).filter(v => v.ok)
    .map(v => v.route)
    .filter(r => r.client_id === clientId && r.account_location === accountLocation);
  if (!matching.length) {
    return plan({ instant, deferred, suppressed, digestItems, nowMs, prefsCheck,
      routeError: "no_route_for_location", verificationGate });
  }
  if (matching.length > 1) {
    return plan({ instant, deferred, suppressed, digestItems, nowMs, prefsCheck,
      routeError: "ambiguous_multiple_routes_for_location", verificationGate });
  }
  const route = matching[0];
  const routed = route.recipient_ids
    .map(id => validRecipients.get(id)).filter(Boolean);
  for (const id of route.recipient_ids)
    if (!validRecipients.has(id)) suppress(null, id, "routed_recipient_missing_or_no_consent");
  if (!routed.length)
    return plan({ instant, deferred, suppressed, digestItems, nowMs, prefsCheck,
      routeError: "no_consented_recipients_on_route", verificationGate });

  const ledgerByKey = new Map();
  for (const e of Array.isArray(ledger) ? ledger : []) {
    if (isObj(e) && typeof e.dedupe_key === "string") {
      const at = parseMs(e.sent_at);
      if (at !== null) ledgerByKey.set(e.dedupe_key, Math.max(at, ledgerByKey.get(e.dedupe_key) ?? 0));
    }
  }
  const plannedKeys = new Set();
  const instantCount = new Map(routed.map(r => [r.id,
    intIn(sentToday?.[r.id], 0, 10000, 0)]));

  const rows = (Array.isArray(reviews) ? reviews : [])
    .map(review => ({ review, alert: classifyReviewAlert(review, prefs, nowMs) }))
    .filter(({ alert }) => alert.tier !== "none")
    .sort((a, b) => TIER_RANK[a.alert.tier] - TIER_RANK[b.alert.tier]);

  for (const { review, alert } of rows) {
    const reviewId = typeof review?.review_id === "string" ? review.review_id : null;
    if (!reviewId) { suppress(null, null, "review_missing_id_cannot_dedupe", alert.tier); continue; }
    if (!route.tiers.includes(alert.tier) && !alert.serious_allegation) {
      suppress(reviewId, null, "tier_not_routed_for_location", alert.tier); continue;
    }
    for (const recipient of routed) {
      const key = dedupeKey({ clientId, accountLocation, reviewId,
        recipientId: recipient.id, tier: alert.tier });
      const last = ledgerByKey.get(key);
      if (plannedKeys.has(key) || (last !== undefined && nowMs - last < cooldownMs)) {
        suppress(reviewId, recipient.id, "duplicate_dedupe_key", alert.tier); continue;
      }
      const payload = alertPayload(review, alert, { businessLabel });
      if (!payload) { suppress(reviewId, recipient.id, "payload_refused", alert.tier); continue; }
      const item = { dedupe_key: key, review_id: reviewId,
        recipient_id: recipient.id, channel: recipient.channel,
        tier: alert.tier, payload,
        deliver_after: alert.deferred_until ?? null };
      if (alert.tier === "digest") {
        const list = digestItems.get(recipient.id) ?? [];
        if (list.length >= capDigest) {
          suppress(reviewId, recipient.id, "digest_cap_reached", alert.tier); continue;
        }
        list.push(item); digestItems.set(recipient.id, list);
      } else if (alert.deferred_until) {
        deferred.push(item);
      } else if ((instantCount.get(recipient.id) ?? 0) >= capDay) {
        // Cap overflow defers to digest rather than dropping a low-star
        // alert on the floor — but it is labelled, never silent.
        const list = digestItems.get(recipient.id) ?? [];
        if (list.length >= capDigest) {
          suppress(reviewId, recipient.id, "daily_cap_and_digest_cap_reached", alert.tier); continue;
        }
        list.push({ ...item, capped_from_instant: true });
        digestItems.set(recipient.id, list);
      } else {
        instantCount.set(recipient.id, (instantCount.get(recipient.id) ?? 0) + 1);
        instant.push(item);
      }
      plannedKeys.add(key);
    }
  }
  return plan({ instant, deferred, suppressed, digestItems, nowMs, prefsCheck, route, verificationGate });
}

const intIn = (v, lo, hi, fb) =>
  Number.isInteger(v) && v >= lo && v <= hi ? v : fb;

function plan({ instant, deferred, suppressed, digestItems, nowMs, prefsCheck, route = null, routeError = null, verificationGate = "not_supplied_consent_only" }) {
  const digests = [...digestItems.entries()].map(([recipientId, items]) => ({
    recipient_id: recipientId,
    channel: items[0]?.channel ?? null,
    item_count: items.length,
    capped_from_instant: items.filter(i => i.capped_from_instant).length,
    items,
  }));
  return {
    dry_run: true,
    sent: 0,
    verification_gate: verificationGate,
    planned_at: new Date(nowMs).toISOString(),
    route_error: routeError,
    route: route ? { client_id: route.client_id,
      account_location: route.account_location, tiers: route.tiers } : null,
    instant, deferred, digests, suppressed,
    counts: { instant: instant.length, deferred: deferred.length,
      digest_deliveries: digests.length,
      digest_items: digests.reduce((n, d) => n + d.item_count, 0),
      suppressed: suppressed.length },
    prefs_error: prefsCheck.ok ? null : prefsCheck.errors,
    note: "Dry-run plan only — nothing was sent. A sender may execute only when senderGate() is enabled, consent is re-checked at send time, and each dedupe_key is recorded atomically with the send. WhatsApp is not an alert channel.",
  };
}
