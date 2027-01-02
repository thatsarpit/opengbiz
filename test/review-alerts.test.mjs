// v2.34.0: review alert triage (src/review-alerts.mjs) — classification
// only, no sender. Fixed clock: 2027-01-02T06:00:00Z = 11:30 IST (not quiet).
import test from "node:test";
import assert from "node:assert/strict";
import { classifyReviewAlert, alertQueue, alertPayload, validateAlertPrefs,
  quietDeferral, reviewBurst, editRealert, DEFAULT_ALERT_PREFS } from "../src/review-alerts.mjs";

const NOW = Date.parse("2027-01-02T06:00:00Z");
const ago = h => new Date(NOW - h * 3600e3).toISOString();
const rev = (stars, extra = {}) => ({ review_id: "r1", stars, comment: "ok",
  created_at: ago(1), replied: false, reviewer: "Priya Sharma", ...extra });

test("tiers: 1-2 urgent, 3 prompt, 4-5 digest, replied none", () => {
  assert.equal(classifyReviewAlert(rev(1), {}, NOW).tier, "urgent");
  assert.equal(classifyReviewAlert(rev(2), {}, NOW).tier, "urgent");
  assert.equal(classifyReviewAlert(rev(3), {}, NOW).tier, "prompt");
  assert.equal(classifyReviewAlert(rev(5), {}, NOW).tier, "digest");
  assert.equal(classifyReviewAlert(rev(1, { replied: true }), {}, NOW).tier, "none");
});

test("serious allegation escalates at any rating, even unknown stars", () => {
  const a = classifyReviewAlert(rev(5, { comment: "great but food poisoning after" }), {}, NOW);
  assert.equal(a.tier, "urgent"); assert.ok(a.reasons.includes("serious_allegation"));
  assert.equal(classifyReviewAlert(rev(null, { comment: "scam, police complaint" }), {}, NOW).tier, "urgent");
  assert.equal(classifyReviewAlert(rev(null), {}, NOW).tier, "none");
  assert.equal(classifyReviewAlert(rev(9), {}, NOW).tier, "none");
});

test("SLA overdue escalates one tier; urgent stays urgent and flags overdue", () => {
  const p = classifyReviewAlert(rev(3, { created_at: ago(30) }), {}, NOW);
  assert.equal(p.tier, "urgent"); assert.ok(p.reasons.includes("sla_overdue_escalated"));
  const d = classifyReviewAlert(rev(5, { created_at: ago(80) }), {}, NOW);
  assert.equal(d.tier, "prompt");
  const u = classifyReviewAlert(rev(1, { created_at: ago(10) }), {}, NOW);
  assert.equal(u.tier, "urgent"); assert.equal(u.overdue, true);
  assert.ok(u.sla_deadline);
});

test("quiet hours defer digest/prompt, urgent bypasses only if opted in", () => {
  const night = Date.parse("2027-01-02T18:30:00Z"); // 00:00 IST next day
  const d = classifyReviewAlert(rev(5, { created_at: ago(1) }), {}, night);
  assert.equal(d.quiet_hours, true); assert.ok(d.deferred_until); assert.equal(d.deliver_now, false);
  const u = classifyReviewAlert(rev(1), {}, night); // default: never wake
  assert.ok(u.deferred_until); assert.equal(u.deliver_now, false);
  const u2 = classifyReviewAlert(rev(1), { urgent_bypasses_quiet: true }, night);
  assert.equal(u2.deferred_until, null); assert.equal(u2.deliver_now, true);
  // deferral lands at 08:00 IST = 02:30Z
  assert.equal(d.deferred_until, "2027-01-03T02:30:00.000Z");
});

test("quiet window inside one day and disabled window", () => {
  const prefs = { ...DEFAULT_ALERT_PREFS, quiet_start_hour: 13, quiet_end_hour: 15, tz_offset_minutes: 0 };
  assert.equal(quietDeferral(Date.parse("2027-01-02T14:00:00Z"), prefs).quiet, true);
  assert.equal(quietDeferral(Date.parse("2027-01-02T16:00:00Z"), prefs).quiet, false);
  const off = { ...prefs, quiet_start_hour: 8, quiet_end_hour: 8 };
  assert.equal(quietDeferral(Date.parse("2027-01-02T08:00:00Z"), off).quiet, false);
});

test("prefs validation fails closed on unknown/out-of-range/cross-field", () => {
  assert.equal(validateAlertPrefs({}).ok, true);
  assert.equal(validateAlertPrefs({ nope: 1 }).ok, false);
  assert.equal(validateAlertPrefs({ urgent_max_stars: 9 }).ok, false);
  assert.equal(validateAlertPrefs({ prompt_max_stars: 2 }).ok, false); // must exceed urgent 2
  assert.equal(validateAlertPrefs({ urgent_sla_hours: 100 }).ok, false); // > prompt SLA
  assert.equal(validateAlertPrefs("x").ok, false);
  // invalid prefs in classify fall back to defaults, never crash
  assert.equal(classifyReviewAlert(rev(1), { urgent_max_stars: 99 }, NOW).tier, "urgent");
});

test("queue orders urgent>prompt>digest, oldest first, counts + cap honest", () => {
  const rows = [rev(5), rev(3), rev(1, { review_id: "new1", created_at: ago(1) }),
    rev(2, { review_id: "old2", created_at: ago(3) }), rev(1, { replied: true })];
  const q = alertQueue(rows, {}, { now: NOW });
  assert.deepEqual(q.counts, { urgent: 2, prompt: 1, digest: 1, none: 1, overdue: 0, deferred: 0, suppressed: 0 });
  assert.equal(q.queue[0].review_id, "old2");
  assert.equal(q.truncated, false);
  assert.equal(alertQueue(rows, {}, { now: NOW, cap: 2 }).truncated, true);
  assert.match(q.note, /no alert is sent/i);
});

test("payload redacts PII, first name only, allegation labelled as allegation", () => {
  const r = rev(1, { comment: "call me 9876543210 or a@b.com, total scam" });
  const p = alertPayload(r, classifyReviewAlert(r, {}, NOW), { businessLabel: "Demo Café!! https://x" });
  assert.ok(!/9876543210|a@b\.com/.test(p.excerpt));
  assert.equal(p.reviewer_first_name, "Priya");
  assert.match(p.headline, /Serious allegation/);
  assert.equal(p.auto_reply, false);
  assert.ok(!/https/.test(p.business_label));
});

test("burst: 3 low-star in 24h flags neutrally; serious raises severity", () => {
  const rows = [rev(1), rev(2), rev(1, { created_at: ago(5) }), rev(5)];
  const b = reviewBurst(rows, {}, { now: NOW });
  assert.equal(b.burst, true); assert.equal(b.label, "unusual review burst");
  assert.match(b.note, /does not prove/);
  assert.equal(reviewBurst(rows.slice(0, 2), {}, { now: NOW }).burst, false);
  const s = reviewBurst([...rows, rev(4, { comment: "food poisoning" })], {}, { now: NOW });
  assert.equal(s.severity, "urgent");
  assert.equal(reviewBurst([rev(1, { created_at: null }), rev(1), rev(1)], {}, { now: NOW }).excluded_no_time, 1);
});

test("edited review re-alerts only on material worsening", () => {
  assert.equal(editRealert(rev(5), rev(1), {}, NOW).realert, true);
  assert.equal(editRealert(rev(5), rev(5, { comment: "lovely, updated" }), {}, NOW).realert, false);
  assert.equal(editRealert(rev(2), rev(5), {}, NOW).realert, false);
  assert.equal(editRealert(rev(4), rev(4, { comment: "actually a scam" }), {}, NOW).realert, true);
});

test("malformed rows never throw", () => {
  for (const r of [null, undefined, {}, { stars: "5" }, { stars: 3, created_at: "junk" }])
    assert.ok(classifyReviewAlert(r, {}, NOW).tier);
  assert.equal(alertQueue(null, {}, { now: NOW }).total_reviews, 0);
});

test("review fixes: Hindi serious terms match; benign context does not fire", () => {
  assert.equal(classifyReviewAlert(rev(5, { comment: "bahut बीमार ho gaya" }), {}, NOW).tier, "urgent");
  assert.equal(classifyReviewAlert(rev(5, { comment: "खाने में ज़हर tha" }), {}, NOW).tier, "urgent");
  assert.equal(classifyReviewAlert(rev(5, { comment: "not a scam, allergy-friendly, near the hospital, died laughing" }), {}, NOW).tier, "digest");
});

test("review fixes: payload refuses none, phone-as-name dropped, handles stripped", () => {
  const r = rev(5, { replied: true });
  assert.equal(alertPayload(r, classifyReviewAlert(r, {}, NOW)), null);
  const r2 = rev(1, { reviewer: "9876543210 Evil", comment: "bad @someone example.com" });
  const p = alertPayload(r2, classifyReviewAlert(r2, {}, NOW));
  assert.equal(p.reviewer_first_name, null);
  assert.ok(!/@someone|example\.com/.test(p.excerpt));
});

test("review fixes: burst ignores replied/invalid stars; future counted separately", () => {
  const rows = [rev(1, { replied: true }), rev(0), rev(-3)];
  assert.equal(reviewBurst(rows, {}, { now: NOW }).burst, false);
  const f = reviewBurst([rev(1, { created_at: ago(-2) })], {}, { now: NOW });
  assert.equal(f.excluded_future, 1); assert.equal(f.excluded_no_time, 0);
});

test("review fixes: edit within urgent / none->digest does not re-alert; ancient digest escalates to urgent", () => {
  assert.equal(editRealert(rev(2), rev(1), {}, NOW).realert, false);
  assert.equal(editRealert(rev(5, { replied: true }), rev(5), {}, NOW).realert, false);
  const old = classifyReviewAlert(rev(5, { created_at: ago(1000) }), {}, NOW);
  assert.equal(old.tier, "urgent"); assert.equal(old.overdue, true);
  const q = alertQueue([rev(1)], { bogus: 1 }, { now: NOW, sampleCapped: true });
  assert.ok(q.prefs_error); assert.equal(q.sample_capped, true);
});
