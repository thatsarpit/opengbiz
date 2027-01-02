// v2.36.0: alert prefs wiring + gated sender design (dry-run planner).
// Nothing here sends: planAlertDeliveries only decides, senderGate only
// reports, WhatsApp is rejected as a channel, approval gate untouched.
import test from "node:test";
import assert from "node:assert/strict";
import { classifyReviewAlert, alertQueue, alertPrefsFromQuery }
  from "../src/review-alerts.mjs";
import { validatePrefs, alertPrefsFromDashboardPrefs }
  from "../src/dashboard-prefs.mjs";
import { validateRecipient, validateRoute, dedupeKey, senderGate,
  planAlertDeliveries } from "../src/alert-sender.mjs";
import { APP_JS } from "../src/dashboard-api.mjs";

const NOW = Date.parse("2027-01-02T06:00:00Z"); // 11:30 IST, not quiet
const ago = h => new Date(NOW - h * 3600e3).toISOString();
const rev = (stars, extra = {}) => ({ review_id: `r${stars}-${Math.random()}`,
  stars, comment: "ok", created_at: ago(1), replied: false,
  reviewer: "Priya Sharma", ...extra });
const LOC = "accounts/111/locations/222";
const consent = (extra = {}) => ({ status: "granted",
  granted_at: "2026-12-01T00:00:00Z", notice_version: "alerts-v1",
  channels: ["email"], ...extra });
const recipient = (extra = {}) => ({ id: "owner", channel: "email",
  email: "Owner@Example.com", consent: consent(), ...extra });
const route = (extra = {}) => ({ client_id: "kona", account_location: LOC,
  recipient_ids: ["owner"], tiers: ["urgent", "prompt", "digest"], ...extra });
const plan = (extra = {}) => planAlertDeliveries({
  reviews: [rev(1, { review_id: "a" }), rev(5, { review_id: "b" })],
  clientId: "kona", accountLocation: LOC, businessLabel: "Demo Café",
  recipients: [recipient()], routes: [route()], now: NOW, ...extra });

// --- prefs wiring -----------------------------------------------------------
test("prefs wiring: dashboard toggles map to enabled tiers", () => {
  assert.deepEqual(alertPrefsFromDashboardPrefs({}).prefs.enabled_tiers,
    ["urgent", "prompt", "digest"]);
  assert.deepEqual(alertPrefsFromDashboardPrefs({ notify_low_star: false })
    .prefs.enabled_tiers, ["digest"]);
  assert.deepEqual(alertPrefsFromDashboardPrefs({ notify_new_review: false })
    .prefs.enabled_tiers, []);
  assert.deepEqual(alertPrefsFromDashboardPrefs({ alert_digest: false })
    .prefs.enabled_tiers, ["urgent", "prompt"]);
  const q = alertPrefsFromDashboardPrefs({ alert_quiet_start_hour: 23,
    alert_urgent_bypasses_quiet: true });
  assert.equal(q.prefs.quiet_start_hour, 23);
  assert.equal(q.prefs.urgent_bypasses_quiet, true);
  // invalid dashboard values fall back, never widen
  assert.equal(validatePrefs({ alert_quiet_start_hour: 99 }).alert_quiet_start_hour, 22);
  assert.equal(validatePrefs({ alert_tz_offset_minutes: 9999 }).alert_tz_offset_minutes, 330);
});

test("prefs wiring: disabled tier suppressed+counted, serious overrides partial mute only", () => {
  const low = rev(1, { review_id: "x" });
  const a = classifyReviewAlert(low, { enabled_tiers: ["digest"] }, NOW);
  assert.equal(a.tier, "none"); assert.equal(a.suppressed_tier, "urgent");
  const serious = rev(5, { review_id: "y", comment: "food poisoning, hospitalised" });
  const b = classifyReviewAlert(serious, { enabled_tiers: ["digest"] }, NOW);
  assert.equal(b.tier, "urgent");
  assert.ok(b.reasons.includes("serious_overrides_tier_prefs"));
  const muted = classifyReviewAlert(serious, { enabled_tiers: [] }, NOW);
  assert.equal(muted.tier, "none"); // full mute wins even over serious
  const q = alertQueue([low, rev(5, { review_id: "z" })],
    { enabled_tiers: ["digest"] }, { now: NOW });
  assert.equal(q.counts.suppressed, 1); assert.equal(q.counts.digest, 1);
  assert.deepEqual(q.prefs_applied.enabled_tiers, ["digest"]);
});

test("prefs wiring: query parser strict allowlist, malformed fails to defaults", () => {
  const ok = alertPrefsFromQuery(new URLSearchParams(
    "alert_tiers=urgent,prompt&alert_quiet_start=23&alert_urgent_bypass=1&evil=1"));
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.prefs.enabled_tiers, ["urgent", "prompt"]);
  assert.equal(ok.prefs.quiet_start_hour, 23);
  assert.equal(alertPrefsFromQuery(new URLSearchParams("alert_tiers=none"))
    .prefs.enabled_tiers.length, 0);
  for (const bad of ["alert_tiers=whatsapp", "alert_quiet_start=99",
      "alert_quiet_start=1x", "alert_urgent_bypass=yes", "alert_tz_offset=9999"]) {
    const r = alertPrefsFromQuery(new URLSearchParams(bad));
    assert.equal(r.ok, false, bad);
    assert.deepEqual(r.prefs.enabled_tiers, ["urgent", "prompt", "digest"]);
  }
});

test("prefs wiring: dashboard JS sends alert prefs and labels the toggles", () => {
  assert.match(APP_JS, /alert_tiers=/);
  assert.match(APP_JS, /alert_quiet_start=/);
  assert.match(APP_JS, /serious allegations still surface/);
  assert.match(APP_JS, /muted by your alert settings/);
  assert.doesNotMatch(APP_JS, /innerHTML|eval\(/);
  // Regression: single-escaped backslashes inside the APP_JS template
  // literal were eaten at runtime, leaving /app.js with a syntax error.
  assert.doesNotThrow(() => new Function(APP_JS));
});

// --- consent / routing validation ------------------------------------------
test("sender: consent must be explicit, proven, unrevoked; WhatsApp rejected", () => {
  assert.equal(validateRecipient(recipient(), { now: NOW }).ok, true);
  assert.equal(validateRecipient(recipient(), { now: NOW }).recipient.email,
    "owner@example.com");
  for (const bad of [
    recipient({ channel: "whatsapp", email: undefined }),
    recipient({ consent: consent({ status: "implied" }) }),
    recipient({ consent: consent({ notice_version: "" }) }),
    recipient({ consent: consent({ granted_at: null }) }),
    recipient({ consent: consent({ revoked_at: "2026-12-20T00:00:00Z" }) }),
    recipient({ consent: consent({ channels: ["dashboard"] }) }),
    recipient({ email: "not-an-email" }),
    recipient({ email: "a@b.com\r\nBcc: x@y.com" }),
  ]) assert.equal(validateRecipient(bad, { now: NOW }).ok, false);
});

test("sender: routes are per-location, no wildcards, capped", () => {
  assert.equal(validateRoute(route()).ok, true);
  for (const bad of [route({ account_location: "accounts/*/locations/*" }),
    route({ account_location: "locations/222" }),
    route({ recipient_ids: [] }), route({ tiers: ["none"] }),
    route({ client_id: "../etc" })])
    assert.equal(validateRoute(bad).ok, false);
});

test("sender: gate defaults off, needs flag+provider+ledger, leaks no values", () => {
  assert.equal(senderGate({}).enabled, false);
  assert.equal(senderGate({ ALERT_SENDER_ENABLED: "true" }).enabled, false);
  const on = senderGate({ ALERT_SENDER_ENABLED: "true",
    EMAIL: { send: async () => {} }, ALERT_LEDGER_READY: "true" });
  assert.equal(on.enabled, true); assert.equal(on.provider, "cloudflare-email-binding");
  const keyed = senderGate({ ALERT_SENDER_ENABLED: "true",
    ALERT_EMAIL_PROVIDER_KEY: "x".repeat(32), ALERT_LEDGER_READY: "true" });
  assert.equal(keyed.enabled, true);
  assert.ok(!JSON.stringify(keyed).includes("x".repeat(32)));
});

// --- planner ----------------------------------------------------------------
test("planner: instant urgent + digest batch, dry-run, payload redacted", () => {
  const p = plan({ reviews: [
    rev(1, { review_id: "a", comment: "call 9876543210, scam" }),
    rev(5, { review_id: "b" }), rev(4, { review_id: "c" }),
    rev(1, { review_id: "d", replied: true })] });
  assert.equal(p.dry_run, true); assert.equal(p.sent, 0);
  assert.equal(p.counts.instant, 1);
  assert.equal(p.counts.digest_deliveries, 1);
  assert.equal(p.counts.digest_items, 2);
  assert.ok(!/9876543210/.test(p.instant[0].payload.excerpt));
  assert.equal(p.instant[0].payload.auto_reply, false);
  assert.match(p.note, /nothing was sent/i);
});

test("planner: unrouted location / wrong client / ambiguous routes send nothing", () => {
  assert.equal(plan({ routes: [] }).route_error, "no_route_for_location");
  assert.equal(plan({ routes: [route({ account_location: "accounts/111/locations/999" })] })
    .route_error, "no_route_for_location");
  assert.equal(plan({ routes: [route(), route()] }).route_error,
    "ambiguous_multiple_routes_for_location");
  for (const p of [plan({ routes: [] }), plan({ recipients: [] })])
    assert.equal(p.counts.instant + p.counts.digest_items, 0);
});

test("planner: no consent, revoked, stale consent all suppress with reasons", () => {
  const noConsent = plan({ recipients: [recipient({ consent: consent({ status: "pending" }) })] });
  assert.equal(noConsent.route_error, "no_consented_recipients_on_route");
  assert.ok(noConsent.suppressed.some(s => /recipient_invalid/.test(s.reason)));
  const stale = plan({ recipients: [recipient({
    consent: consent({ granted_at: "2024-01-01T00:00:00Z" }) })] });
  assert.ok(stale.suppressed.some(s => s.reason === "consent_stale_reconfirm_required"));
});

test("planner: dedupe ledger + in-plan duplicates suppressed; escalation new key", () => {
  const key = dedupeKey({ clientId: "kona", accountLocation: LOC,
    reviewId: "a", recipientId: "owner", tier: "urgent" });
  const p = plan({ ledger: [{ dedupe_key: key, sent_at: ago(2) }] });
  assert.equal(p.counts.instant, 0);
  assert.ok(p.suppressed.some(s => s.reason === "duplicate_dedupe_key"));
  // after cooldown it may plan again
  const later = plan({ ledger: [{ dedupe_key: key, sent_at: ago(100) }] });
  assert.equal(later.counts.instant, 1);
  // same review twice in one batch plans once
  const dup = plan({ reviews: [rev(1, { review_id: "a" }), rev(1, { review_id: "a" })] });
  assert.equal(dup.counts.instant, 1);
  assert.notEqual(key, dedupeKey({ clientId: "kona", accountLocation: LOC,
    reviewId: "a", recipientId: "owner", tier: "prompt" }));
});

test("planner: quiet hours defer, daily cap overflows to labelled digest", () => {
  const night = Date.parse("2027-01-02T18:30:00Z"); // 00:00 IST
  const p = plan({ now: night, reviews: [rev(1, { review_id: "a" })] });
  assert.equal(p.counts.deferred, 1); assert.equal(p.counts.instant, 0);
  assert.ok(p.deferred[0].deliver_after);
  const capped = plan({ sentToday: { owner: 20 },
    reviews: [rev(1, { review_id: "a" }), rev(2, { review_id: "e" })] });
  assert.equal(capped.counts.instant, 0);
  assert.equal(capped.digests[0].capped_from_instant, 2);
});

test("planner: tier not routed suppressed, serious still routed, missing id suppressed", () => {
  const p = plan({ routes: [route({ tiers: ["digest"] })], reviews: [
    rev(1, { review_id: "a" }),
    rev(5, { review_id: "s", comment: "food poisoning" }),
    rev(1, { review_id: null })] });
  assert.ok(p.suppressed.some(s => s.reason === "tier_not_routed_for_location"));
  assert.ok(p.suppressed.some(s => s.reason === "review_missing_id_cannot_dedupe"));
  assert.equal(p.counts.instant, 1); // the serious allegation
});

test("planner: malformed inputs never throw and never plan a send", () => {
  for (const bad of [{}, { reviews: null, recipients: "x", routes: 1 },
      { reviews: [null, {}], recipients: [null], routes: [null] }]) {
    const p = planAlertDeliveries({ ...bad, now: NOW });
    assert.equal(p.sent, 0);
    assert.equal(p.counts.instant, 0);
  }
});

test("verification gate: enforced records block unverified email, dashboard exempt, duplicate email suppressed", () => {
  const verifiedRec = { email: "owner@example.com", scope: "kona",
    status: "verified", verified_at: ago(24), suppression_reason: null, epoch: null };
  // Legacy consent-only planning is stamped, not silently sendable.
  assert.equal(plan().verification_gate, "not_supplied_consent_only");
  // Empty records: email recipient blocked despite valid consent.
  const blocked = plan({ recipientRecords: [] });
  assert.equal(blocked.verification_gate, "enforced");
  assert.equal(blocked.counts.instant, 0);
  assert.ok(blocked.suppressed.some(x =>
    x.reason === "recipient_not_verified_or_suppressed"));
  // Verified record (scope = clientId) passes.
  const okPlan = plan({ recipientRecords: [verifiedRec] });
  assert.ok(okPlan.counts.instant > 0);
  // Suppressed record blocks even with valid consent.
  const sup = plan({ recipientRecords: [{ ...verifiedRec, status: "suppressed",
    suppression_reason: "complaint" }] });
  assert.equal(sup.counts.instant, 0);
  // Dashboard channel exempt from email verification.
  const dash = planAlertDeliveries({
    reviews: [rev(1, { review_id: "a" })], clientId: "kona",
    accountLocation: LOC, now: NOW, recipientRecords: [],
    recipients: [{ id: "dash", channel: "dashboard",
      consent: consent({ channels: ["dashboard"] }) }],
    routes: [route({ recipient_ids: ["dash"] })] });
  assert.equal(dash.counts.instant, 1);
  // Two ids, same mailbox: second suppressed, no double-send.
  const dup = plan({ recipients: [recipient(),
      recipient({ id: "owner2" })],
    routes: [route({ recipient_ids: ["owner", "owner2"] })],
    recipientRecords: [verifiedRec] });
  assert.ok(dup.suppressed.some(x => x.reason === "duplicate_recipient_email"));
});
