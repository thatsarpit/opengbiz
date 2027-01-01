// Wave 3: binding onboarding checklist + weekly report v2. Pure functions,
// dummy data only. Core invariant under test: unknown != fail.
import { test } from "node:test";
import assert from "node:assert/strict";
import { bindingChecklist, bindingMatches, checklistText,
  normalizeBinding, CHECKLIST_STEPS } from "../src/onboarding-checklist.mjs";
import { weeklyReport, weeklyReportV2, formatWeeklyReport, ratingDelta,
  unrepliedAging, postCadence, completenessChanges } from "../src/report.mjs";
import { locationCompleteness, profileAudit } from "../src/audit-profile.mjs";

const NOW = Date.parse("2027-01-08T12:00:00Z");
const AL = "accounts/111/locations/222";
const stepOf = (c, id) => c.steps.find(s => s.id === id);
const FULL_LOCATION = {
  title: "Acme Café", categories: { primaryCategory: { displayName: "Café" } },
  phoneNumbers: { primaryPhone: "+91 90000 00000" },
  websiteUri: "https://example.com",
  regularHours: { periods: [{ openDay: "MONDAY" }] },
  profile: { description: "d".repeat(200) },
  storefrontAddress: { locality: "Town" },
  metadata: { hasVoiceOfMerchant: true },
};
const READY = {
  client: { id: "acme", label: "Acme Café", revoked: 0 },
  binding: { mode: "bound", allowed: [AL] }, target: AL,
  location: FULL_LOCATION, photosCount: 12,
  firstReviewSync: { ok: true, at: new Date(NOW - 864e5).toISOString(), count: 42 },
  approvalTokenSet: true, approvalTokenDistinct: true, now: NOW,
};

test("checklist: fully evidenced client is ready, steps in contract order", () => {
  const c = bindingChecklist(READY);
  assert.deepEqual(c.steps.map(s => s.id), CHECKLIST_STEPS);
  assert.equal(c.status, "ready"); assert.equal(c.ready, true);
  assert.equal(c.stage, "ready"); assert.equal(c.progress, "6/6");
  assert.equal(c.percent_of_known, 100);
  assert.deepEqual(c.blockers, []); assert.deepEqual(c.unknowns, []);
  assert.match(c.next_step, /first weekly report/);
  assert.ok(c.steps.every(s => s.done && s.next === null));
});

test("checklist: nothing supplied is all-unknown, never a failure", () => {
  const c = bindingChecklist({ now: NOW });
  assert.equal(c.status, "unknown"); assert.equal(c.ready, false);
  assert.equal(c.counts.unknown, 6); assert.equal(c.counts.pending, 0);
  assert.equal(c.counts.blocked, 0);
  assert.equal(c.known_progress, null); assert.equal(c.percent_of_known, null);
  assert.match(checklistText(c), /6 unknown — not failures/);
  assert.match(checklistText(c), /\[\?\] Google account connected/);
});

test("checklist: unknowns excluded from known-progress denominator", () => {
  const c = bindingChecklist({ client: { id: "acme", revoked: 0 }, now: NOW });
  assert.equal(stepOf(c, "connected").state, "done");
  assert.equal(c.status, "in_progress"); assert.equal(c.stage, "location_bound");
  assert.equal(c.progress, "1/6"); assert.equal(c.known_progress, "1/1");
  assert.equal(c.percent_of_known, 100);
  assert.equal(c.unknowns.length, 5);
});

test("checklist: connected pending vs revoked blocked; token warning surfaces", () => {
  const none = bindingChecklist({ client: null, now: NOW });
  assert.equal(stepOf(none, "connected").state, "pending");
  assert.match(stepOf(none, "connected").next, /connect-link/);
  const revoked = bindingChecklist({ ...READY, client: { id: "acme", revoked: 1 } });
  assert.equal(stepOf(revoked, "connected").state, "blocked");
  assert.equal(revoked.status, "blocked"); assert.deepEqual(revoked.blockers, ["connected"]);
  const expiring = bindingChecklist({ ...READY,
    token: { token_warning: "reconnect_soon_testing_token_expiring" } });
  assert.equal(stepOf(expiring, "connected").state, "done");
  assert.match(stepOf(expiring, "connected").warning, /expiring soon/);
});

test("checklist: binding shapes — legacy, empty, corrupt, mismatch, account-wide", () => {
  const at = binding => stepOf(bindingChecklist({ ...READY, binding }), "location_bound");
  assert.equal(at(null).state, "pending"); // legacy unbound
  assert.match(at(null).detail, /Legacy unbound/);
  assert.match(at(null).next, /client-bindings/);
  assert.equal(at([]).state, "blocked"); // bound to nothing
  assert.equal(at("not-json").state, "blocked"); // corrupt fails closed
  assert.equal(at(["bogus"]).state, "blocked");
  assert.equal(at(["accounts/999/locations/888"]).state, "blocked"); // target mismatch
  assert.match(at(["accounts/999/locations/888"]).detail, /does not cover/);
  assert.equal(at(JSON.stringify([AL])).state, "done"); // raw DB JSON string
  assert.equal(at(["locations/222"]).state, "done"); // location under any account
  const wide = at(["accounts/111"]);
  assert.equal(wide.state, "done"); assert.match(wide.warning, /Account-wide/);
  // binding read off the client row when not passed separately
  const fromRow = bindingChecklist({ ...READY, binding: undefined,
    client: { id: "acme", revoked: 0, allowed_resources: [AL] } });
  assert.equal(stepOf(fromRow, "location_bound").state, "done");
  assert.equal(normalizeBinding(undefined).state, "unknown");
  assert.equal(normalizeBinding({ mode: "unknown_client", allowed: null }).state, "unknown");
  assert.ok(bindingMatches([AL], AL)); assert.ok(!bindingMatches([AL], "accounts/111/locations/333"));
  assert.ok(!bindingMatches(null, AL));
});

test("checklist: verified signals — explicit, metadata, pending, absent signal", () => {
  const at = extra => stepOf(bindingChecklist({ ...READY, ...extra }), "verified");
  assert.equal(at({ verified: true, location: undefined }).state, "done");
  assert.equal(at({ verified: false }).state, "pending");
  assert.equal(at({ location: undefined }).state, "unknown");
  assert.equal(at({ location: null }).state, "pending"); // fetched, none visible
  assert.equal(at({ location: { metadata: { hasPendingVerification: true } } }).state, "pending");
  assert.equal(at({ location: { locationState: { isVerified: true } } }).state, "done");
  assert.equal(at({ location: { locationState: { isVerified: false } } }).state, "pending");
  assert.equal(at({ location: { verificationState: "VERIFIED" } }).state, "done");
  const noSignal = at({ location: { title: "Acme" } });
  assert.equal(noSignal.state, "unknown"); // no signal in payload != unverified
  assert.match(noSignal.detail, /not a failure/);
});

test("checklist: completeness threshold, low coverage unknown, audit input", () => {
  const at = extra => stepOf(bindingChecklist({ ...READY, ...extra }), "completeness");
  assert.equal(at({}).state, "done"); // computed from location + photos
  const thin = at({ location: { title: "Acme", websiteUri: "" }, photosCount: null });
  assert.equal(thin.state, "unknown"); // too little judged to score
  assert.match(thin.detail, /Unknown fields are not missing/);
  const weak = at({ completeness: { score: 55, coverage: 100,
    missing_fields: ["website", "hours"], unknown_fields: [] } });
  assert.equal(weak.state, "pending"); assert.match(weak.next, /website, hours/);
  const audit = profileAudit({ location: FULL_LOCATION,
    media: Array.from({ length: 12 }, () => ({ mediaFormat: "PHOTO" })),
    posts: [], reviews: [] });
  assert.equal(at({ completeness: undefined, audit, location: undefined }).state, "done");
  const custom = bindingChecklist({ ...READY, completenessThreshold: 101 - 1,
    completeness: { score: 90, coverage: 100, missing_fields: [], unknown_fields: [] } });
  assert.equal(stepOf(custom, "completeness").state, "pending"); // threshold 100
});

test("checklist: first review sync — unknown, failed, stale, aliases, capped", () => {
  const at = extra => stepOf(bindingChecklist({ ...READY, ...extra }), "first_review_sync");
  assert.equal(at({ firstReviewSync: undefined }).state, "unknown");
  assert.equal(at({ firstReviewSync: false }).state, "pending");
  assert.equal(at({ firstReviewSync: { ok: false } }).state, "pending");
  assert.equal(at({ firstReviewSync: undefined, reviewsOk: true }).state, "done");
  assert.equal(at({ firstReviewSync: undefined, reviews: [] }).state, "done"); // synced, zero reviews
  const stale = at({ firstReviewSync: { ok: true,
    at: new Date(NOW - 40 * 864e5).toISOString(), count: 3, truncated: true } });
  assert.equal(stale.state, "done");
  assert.match(stale.warning, /40d ago/); assert.match(stale.detail, /scan capped/);
});

test("checklist: approval token — unknown, unset, non-distinct blocked, never echoed", () => {
  const at = extra => stepOf(bindingChecklist({ ...READY, ...extra }), "approval_token_set");
  assert.equal(at({ approvalTokenSet: undefined, approvalTokenDistinct: undefined }).state, "unknown");
  assert.equal(at({ approvalTokenSet: false }).state, "pending");
  const same = at({ approvalTokenDistinct: false });
  assert.equal(same.state, "blocked"); assert.match(same.detail, /not distinct/);
  const unknownDistinct = at({ approvalTokenDistinct: undefined });
  assert.equal(unknownDistinct.state, "done");
  assert.match(unknownDistinct.warning, /differs from MCP/);
  // A stray token string is treated as "set" and must never appear in output.
  const stray = bindingChecklist({ ...READY, approvalTokenSet: "super-secret-value" });
  assert.equal(stepOf(stray, "approval_token_set").state, "done");
  assert.doesNotMatch(JSON.stringify(stray) + checklistText(stray), /super-secret-value/);
});

test("checklist: stage/next_step follow first open step; blocked wins status", () => {
  const c = bindingChecklist({ client: { id: "acme", revoked: 0 },
    binding: null, approvalTokenSet: false, now: NOW });
  assert.equal(c.stage, "location_bound");
  assert.match(c.next_step, /client-bindings/);
  const blockedLater = bindingChecklist({ ...READY, approvalTokenDistinct: false });
  assert.equal(blockedLater.status, "blocked");
  assert.equal(blockedLater.stage, "approval_token_set");
  assert.match(checklistText(blockedLater), /\[!\] Approval token/);
});

// ---- weekly report v2 ----
const rev = (daysAgo, stars, extra = {}) => ({
  name: `accounts/111/locations/222/reviews/r${daysAgo}-${stars}-${Math.random()}`,
  starRating: stars, reviewer: { displayName: "Asha" },
  createTime: new Date(NOW - daysAgo * 864e5).toISOString(), ...extra });
const replied = { reviewReply: { comment: "Thanks!" } };

test("report v2: rating delta vs previous period, boundary + insufficient data", () => {
  const reviews = [rev(1, "FIVE", replied), rev(2, "FOUR", replied), // current avg 4.5
    rev(8, "THREE", replied), rev(10, "THREE", replied)]; // previous avg 3
  const d = ratingDelta(reviews, { days: 7, now: NOW });
  assert.equal(d.basis, "previous_period_reviews");
  assert.equal(d.current.average_rating, 4.5); assert.equal(d.previous.average_rating, 3);
  assert.equal(d.delta, 1.5); assert.equal(d.direction, "up"); assert.equal(d.count_delta, 0);
  const emptyPrev = ratingDelta([rev(1, "FIVE")], { days: 7, now: NOW });
  assert.equal(emptyPrev.delta, null); assert.equal(emptyPrev.direction, "unknown");
  assert.equal(emptyPrev.previous.average_rating, null); // never fake 0
  assert.match(emptyPrev.note, /not zero/);
  const snap = ratingDelta(reviews, { days: 7, now: NOW,
    previousSummary: { averageRating: 4.25, total: 100 } });
  assert.equal(snap.basis, "provided_snapshot");
  assert.equal(snap.current.average_rating, 3.75); assert.equal(snap.delta, -0.5);
  const capped = ratingDelta(reviews, { days: 7, now: NOW, sampleCapped: true });
  assert.equal(capped.sample_capped, true); assert.match(capped.note, /fetched reviews only/);
});

test("report v2: unreplied aging buckets, oldest, undated/future separated", () => {
  const reviews = [
    rev(1, "FIVE"), rev(5, "ONE"), rev(20, "TWO"), rev(45, "ONE"),
    rev(3, "FIVE", replied), // replied: excluded
    { starRating: "ONE", reviewer: { displayName: "NoDate" } },
    rev(-2, "ONE"), // future-dated
  ];
  const a = unrepliedAging(reviews, { now: NOW });
  assert.equal(a.total_unreplied, 6); assert.equal(a.low_star_unreplied, 5);
  assert.deepEqual(a.buckets.map(b => b.count), [1, 1, 1, 1]);
  assert.deepEqual(a.buckets.map(b => b.low_star), [0, 1, 1, 1]);
  assert.equal(a.unknown_date, 1); assert.equal(a.future_dated, 1);
  assert.equal(a.overdue_7d, 2); assert.equal(a.overdue_30d, 1);
  assert.equal(a.oldest.age_days, 45); assert.equal(a.oldest.stars, 1);
  assert.equal(a.oldest_unreplied[0].age_days, 45);
});

test("report v2: post cadence unknown vs none vs stale vs active", () => {
  assert.equal(postCadence(null, { now: NOW }).state, "unknown");
  assert.match(postCadence(undefined, { now: NOW }).note, /not counted as no posts/);
  assert.equal(postCadence([], { now: NOW }).state, "none");
  const post = d => ({ createTime: new Date(NOW - d * 864e5).toISOString() });
  const active = postCadence([post(1), post(3), post(9), post(-1), {}], { days: 7, now: NOW });
  assert.equal(active.state, "active"); assert.equal(active.in_period, 2);
  assert.equal(active.previous_period, 1); assert.equal(active.posts_per_week, 2);
  assert.equal(active.days_since_last_post, 1);
  assert.equal(active.future_dated, 1); assert.equal(active.unknown_date, 1);
  assert.equal(postCadence([post(10)], { days: 7, now: NOW }).state, "due");
  const stale = postCadence([post(60)], { days: 7, now: NOW });
  assert.equal(stale.state, "stale"); assert.equal(stale.days_since_last_post, 60);
});

test("report v2: completeness changes — newly missing vs newly known vs resolved", () => {
  const prev = { score: 70, coverage: 90, missing_fields: ["hours", "photos"],
    unknown_fields: ["website"] };
  const cur = { score: 78, coverage: 100, missing_fields: ["photos", "website", "phone"],
    unknown_fields: [] };
  const c = completenessChanges(cur, prev);
  assert.equal(c.state, "compared"); assert.equal(c.delta_score, 8);
  assert.deepEqual(c.newly_missing, ["phone"]); // website was unknown, not a regression
  assert.deepEqual(c.newly_known_missing, ["website"]);
  assert.deepEqual(c.resolved, ["hours"]); assert.deepEqual(c.still_missing, ["photos"]);
  assert.equal(completenessChanges(null, prev).state, "unknown");
  const base = completenessChanges(cur, null);
  assert.equal(base.state, "baseline"); assert.equal(base.delta_score, null);
  // accepts locationCompleteness() output directly
  const lc = locationCompleteness(FULL_LOCATION, { photosCount: 12 });
  assert.equal(completenessChanges(lc, null).current.score, 100);
  // unknown-now is not "resolved"
  const wentUnknown = completenessChanges(
    { score: 80, coverage: 60, missing_fields: [], unknown_fields: ["hours"] }, prev);
  assert.deepEqual(wentUnknown.resolved, ["photos"]);
});

test("report v2: full report sections, next actions, text, channels, no WhatsApp", () => {
  const reviews = [rev(1, "FIVE"), rev(12, "ONE"), rev(40, "ONE"),
    rev(9, "TWO", replied), rev(11, "TWO", replied)];
  const r = weeklyReport({ label: "Acme Café", reviews, days: 7, now: NOW,
    posts: [{ createTime: new Date(NOW - 45 * 864e5).toISOString() }],
    completeness: { score: 62, coverage: 100, missing_fields: ["website"], unknown_fields: [] },
    previousCompleteness: { score: 70, coverage: 100, missing_fields: [], unknown_fields: [] } });
  assert.equal(r.version, 2);
  assert.deepEqual(Object.keys(r.sections),
    ["rating_delta", "unreplied_aging", "response_time", "post_cadence", "completeness_changes", "next_actions"]);
  assert.equal(r.sections.post_cadence.state, "stale");
  assert.deepEqual(r.sections.completeness_changes.newly_missing, ["website"]);
  const ids = r.next_actions.map(a => a.id);
  assert.equal(ids[0], "reply_low_star");
  assert.ok(ids.includes("fix_newly_missing")); assert.ok(ids.includes("publish_post"));
  assert.ok(r.next_actions.length <= 5);
  assert.deepEqual(r.next_actions.map(a => a.priority),
    r.next_actions.map((_, i) => i + 1));
  assert.match(r.text, /^Acme Café — weekly Google profile report \(7 days\)/m);
  assert.match(r.text, /Unreplied aging: 3 unreplied/);
  assert.match(r.text, /oldest 40d/);
  assert.match(r.text, /Completeness: 62\/100 \(was 70, -8 points\); newly missing: website/);
  assert.match(r.text, /Next actions:\n1\. Reply to 2 low-star/);
  assert.equal(r.email_subject, "Acme Café — weekly Google profile report (7 days)");

  const email = formatWeeklyReport(r, "email");
  assert.equal(email.subject, r.email_subject); assert.equal(email.text, r.text);
  assert.equal(email.json.sections.post_cadence.state, "stale");
  for (const ch of ["dashboard", "mcp"]) {
    const f = formatWeeklyReport(r, ch);
    assert.equal(f.channel, ch); assert.equal(f.text, r.text);
    assert.equal(f.json.next_actions, r.next_actions);
  }
  assert.throws(() => formatWeeklyReport(r, "whatsapp"), /WhatsApp is not supported/);
  assert.throws(() => formatWeeklyReport(null, "email"), TypeError);
  assert.equal(weeklyReportV2, weeklyReport);
});

test("report v2: unfetched posts/completeness stay unknown; compact reviews work", () => {
  const compact = [
    { review_id: "a", stars: 5, reviewer: "Asha", replied: false,
      created_at: new Date(NOW - 864e5).toISOString() },
    { review_id: "b", stars: 1, reviewer: "Ben", replied: true,
      created_at: new Date(NOW - 9 * 864e5).toISOString() },
  ];
  const r = weeklyReport({ label: "Acme", reviews: compact, now: NOW });
  assert.equal(r.summary.total, 2); assert.equal(r.summary.averageRating, 3);
  assert.equal(r.summary.unreplied, 1); assert.equal(r.new_reviews.count, 1);
  assert.equal(r.needs_reply[0].review_id, "a");
  assert.equal(r.sections.post_cadence.state, "unknown");
  assert.equal(r.sections.completeness_changes.state, "unknown");
  assert.match(r.text, /Posts: not fetched — cadence unknown, not counted as no posts/);
  assert.match(r.text, /Completeness: not computed — unknown, not a failure/);
  const ids = r.next_actions.map(a => a.id);
  assert.ok(ids.includes("run_profile_audit")); assert.ok(ids.includes("fetch_posts"));
  assert.ok(!ids.includes("publish_post")); // unknown posts never demand a post
});

test("report v2: v1 behaviour preserved (lines, caps, clamps, empty)", () => {
  const r = weeklyReport({ label: "Demo", reviews: [rev(0, "FIVE")], days: 365, now: NOW });
  assert.equal(r.period_days, 90);
  assert.match(r.text, /Rating 5★ from 1 reviews · 1 unreplied \(0 low-star\)/);
  assert.equal(weeklyReport({ reviews: [], now: NOW }).summary.averageRating, 0);
  assert.equal(weeklyReport({ reviews: [], now: NOW }).sections.rating_delta.delta, null);
  const many = Array.from({ length: 15 }, (_, i) => rev(1, i % 2 ? "ONE" : "FIVE"));
  const capped = weeklyReport({ reviews: many, now: NOW,
    keywords: Array.from({ length: 15 }, (_, i) => ({ keyword: `k${i}`, impressions: i })) });
  assert.equal(capped.needs_reply.length, 10); assert.equal(capped.keywords.length, 10);
});
