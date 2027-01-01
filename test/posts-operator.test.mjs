// Posts operator surface: pure draft normalisation, unified scheduled +
// published listing, proposal payload builders. No Google/DB calls anywhere:
// the builders only shape the exact payload a human later approves.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizePostDraft, compactScheduledPost, compactPublishedPost,
  listPostsOperator, buildPostProposal, buildUpdatePostProposal,
  buildDeletePostProposal, previewPostProposal, POST_LIST_FILTERS,
  POST_LIST_SORTS } from "../src/posts-operator.mjs";
import { validatePost, validateScheduledPost } from "../src/scheduler.mjs";

const NOW = Date.parse("2027-01-01T00:00:00Z");
const AL = "accounts/111/locations/222";
const codes = r => r.errors.map(e => e.code);
const warnCodes = r => r.warnings.map(w => w.code);

// ---------- normalizePostDraft: happy paths ----------

test("draft: minimal draft defaults STANDARD, trims summary, passes worker validation", () => {
  const r = normalizePostDraft({ summary: "  Weekend brunch is on.  " }, { now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(r.post, { topicType: "STANDARD", summary: "Weekend brunch is on." });
  assert.equal(r.publish_at, null);
  assert.equal(r.topic_type, "STANDARD");
  assert.ok(warnCodes(r).includes("topic_type_defaulted"));
  assert.equal(r.summary_chars, 21);
  assert.equal(r.summary_remaining, 1500 - 21);
  assert.deepEqual(validatePost(r.post), []);
});

test("draft: aliases + enum casing normalise to canonical Google shape", () => {
  const r = normalizePostDraft({
    type: "offer", text: "20% off thalis this week", language: "en-in",
    cta: { type: "learn more", href: "https://example.com/offer" },
    imageUrl: "https://cdn.example.com/thali.jpg",
    offer: { couponCode: " THALI20 ", redeemOnlineUrl: "https://example.com/redeem" },
  }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.post, {
    topicType: "OFFER", summary: "20% off thalis this week", languageCode: "en-IN",
    callToAction: { actionType: "LEARN_MORE", url: "https://example.com/offer" },
    media: [{ mediaFormat: "PHOTO", sourceUrl: "https://cdn.example.com/thali.jpg" }],
    offer: { couponCode: "THALI20", redeemOnlineUrl: "https://example.com/redeem" },
  });
  assert.deepEqual(validatePost(r.post), []);
});

test("draft: update/whats_new alias to STANDARD; CRLF and blank runs collapse", () => {
  const r = normalizePostDraft({ topicType: "What's new",
    summary: "Line one\r\n\r\n\r\n\r\nLine two" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.post.topicType, "STANDARD");
  assert.equal(r.post.summary, "Line one\n\nLine two");
});

test("draft: identical canonical + alias values are fine, disagreeing ones error", () => {
  const ok = normalizePostDraft({ summary: "Hello there", text: "Hello there" }, { now: NOW });
  assert.equal(ok.ok, true);
  const bad = normalizePostDraft({ summary: "Hello there", text: "Different text" }, { now: NOW });
  assert.equal(bad.ok, false);
  assert.ok(codes(bad).includes("ambiguous_field"));
  assert.equal(bad.post, null); // never a half-valid submittable post
});

test("draft: input object is not mutated", () => {
  const draft = { type: "standard", summary: "  Hi there  ",
    media: ["https://example.com/a.jpg"] };
  const before = JSON.stringify(draft);
  normalizePostDraft(draft, { now: NOW });
  assert.equal(JSON.stringify(draft), before);
});

// ---------- normalizePostDraft: summary / type / unknown fields ----------

test("draft: summary boundaries 2/3/1500/1501, non-string, missing", () => {
  assert.ok(codes(normalizePostDraft({ summary: "ab" }, { now: NOW })).includes("summary_too_short"));
  assert.equal(normalizePostDraft({ summary: "abc" }, { now: NOW }).ok, true);
  assert.equal(normalizePostDraft({ summary: "x".repeat(1500) }, { now: NOW }).ok, true);
  const over = normalizePostDraft({ summary: "x".repeat(1501) }, { now: NOW });
  assert.ok(codes(over).includes("summary_too_long"));
  assert.equal(over.summary_remaining, -1);
  assert.ok(codes(normalizePostDraft({ summary: 42 }, { now: NOW })).includes("summary_required"));
  assert.ok(codes(normalizePostDraft({}, { now: NOW })).includes("summary_required"));
  assert.ok(codes(normalizePostDraft({ summary: "   " }, { now: NOW })).includes("summary_too_short"));
});

test("draft: unknown and server-managed fields fail closed", () => {
  const r = normalizePostDraft({ summary: "Hello there", name: `${AL}/localPosts/p1`,
    state: "LIVE", searchUrl: "https://example.com", surprise: true }, { now: NOW });
  assert.equal(r.ok, false);
  assert.equal(codes(r).filter(c => c === "server_managed_field").length, 3);
  assert.ok(codes(r).includes("unknown_field"));
  assert.ok(codes(normalizePostDraft(null)).includes("draft_not_object"));
  assert.ok(codes(normalizePostDraft([{ summary: "Hi there" }])).includes("draft_not_object"));
});

test("draft: invalid topic type and language rejected", () => {
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", topicType: "PROMO" },
    { now: NOW })).includes("topic_type_invalid"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", languageCode: "en_US!" },
    { now: NOW })).includes("language_invalid"));
  assert.equal(normalizePostDraft({ summary: "Hello there", languageCode: "hi" },
    { now: NOW }).post.languageCode, "hi");
});

// ---------- CTA ----------

test("cta: every action type accepted with https url; CALL needs no url", () => {
  for (const t of ["BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP"])
    assert.equal(normalizePostDraft({ summary: "Hello there",
      callToAction: { actionType: t, url: "https://example.com/x" } }, { now: NOW }).ok, true, t);
  const call = normalizePostDraft({ summary: "Call us today",
    callToAction: { actionType: "call" } }, { now: NOW });
  assert.equal(call.ok, true);
  assert.deepEqual(call.post.callToAction, { actionType: "CALL" });
});

test("cta: non-CALL without url, bad type, missing type, unknown key", () => {
  assert.ok(codes(normalizePostDraft({ summary: "Hello there",
    cta: { type: "SHOP" } }, { now: NOW })).includes("cta_url_required"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there",
    cta: { type: "WHATSAPP", url: "https://example.com" } }, { now: NOW })).includes("cta_type_invalid"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there",
    cta: { url: "https://example.com" } }, { now: NOW })).includes("cta_type_required"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there",
    cta: { type: "SHOP", url: "https://example.com", label: "Buy" } }, { now: NOW }))
    .includes("unknown_field"));
});

test("cta: url must be public https (http/private/javascript/credentials rejected)", () => {
  for (const url of ["http://example.com/x", "https://localhost/x", "https://127.0.0.1/x",
      "https://169.254.169.254/latest", "javascript:alert(1)",
      "https://user:pass@example.com/x", "https://example.com:8443/x"])
    assert.ok(codes(normalizePostDraft({ summary: "Hello there",
      cta: { type: "SHOP", url } }, { now: NOW })).includes("cta_url_not_public_https"), url);
});

test("cta: CALL with url kept exactly, with an explicit warning", () => {
  const r = normalizePostDraft({ summary: "Call us today",
    cta: { type: "CALL", url: "https://example.com/call" } }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.post.callToAction.url, "https://example.com/call");
  assert.ok(warnCodes(r).includes("cta_call_url_kept"));
});

// ---------- media ----------

test("media: string, string array, objects, dedupe, empty omission", () => {
  const r = normalizePostDraft({ summary: "Hello there",
    media: ["https://example.com/a.jpg", "https://example.com/a.jpg",
      { url: "https://example.com/b.jpg", mediaFormat: "photo" }] }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.post.media, [
    { mediaFormat: "PHOTO", sourceUrl: "https://example.com/a.jpg" },
    { mediaFormat: "PHOTO", sourceUrl: "https://example.com/b.jpg" }]);
  assert.ok(warnCodes(r).includes("media_duplicate_dropped"));
  const empty = normalizePostDraft({ summary: "Hello there", media: [] }, { now: NOW });
  assert.equal(empty.ok, true);
  assert.equal("media" in empty.post, false);
  assert.ok(warnCodes(empty).includes("media_empty_omitted"));
});

test("media: >10, http/private urls, VIDEO, unknown keys rejected", () => {
  const many = Array.from({ length: 11 }, (_, i) => `https://example.com/${i}.jpg`);
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", media: many }, { now: NOW }))
    .includes("media_too_many"));
  for (const u of ["http://example.com/a.jpg", "https://10.0.0.5/a.jpg", "data:image/png;base64,x"])
    assert.ok(codes(normalizePostDraft({ summary: "Hello there", media: [u] }, { now: NOW }))
      .includes("media_url_not_public_https"), u);
  assert.ok(codes(normalizePostDraft({ summary: "Hello there",
    media: [{ sourceUrl: "https://example.com/v.mp4", mediaFormat: "VIDEO" }] }, { now: NOW }))
    .includes("media_format_invalid"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there",
    media: [{ sourceUrl: "https://example.com/a.jpg", name: "x" }] }, { now: NOW }))
    .includes("unknown_field"));
});

// ---------- event / offer / alert ----------

const EVENT = { title: "Live music night",
  schedule: { startDate: { year: 2027, month: 1, day: 9 },
    startTime: { hours: 19, minutes: 30 },
    endDate: { year: 2027, month: 1, day: 9 }, endTime: { hours: 22 } } };

test("event: valid EVENT post normalises and passes worker validation", () => {
  const r = normalizePostDraft({ topicType: "EVENT", summary: "Join us Saturday",
    event: EVENT }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.deepEqual(r.post.event.schedule.endTime, { hours: 22, minutes: 0 });
  assert.deepEqual(validatePost(r.post), []);
});

test("event: missing block/title/schedule, fake dates, end before start, stray keys", () => {
  const base = { topicType: "EVENT", summary: "Join us Saturday" };
  assert.ok(codes(normalizePostDraft(base, { now: NOW })).includes("event_required"));
  assert.ok(codes(normalizePostDraft({ ...base, event: { schedule: EVENT.schedule } },
    { now: NOW })).includes("event_title_required"));
  assert.ok(codes(normalizePostDraft({ ...base, event: { title: "X" } },
    { now: NOW })).includes("event_schedule_required"));
  assert.ok(codes(normalizePostDraft({ ...base, event: { title: "X",
    schedule: { startDate: { year: 2027, month: 2, day: 30 } } } }, { now: NOW }))
    .includes("event_start_invalid"));
  assert.ok(codes(normalizePostDraft({ ...base, event: { title: "X", schedule: {
    startDate: { year: 2027, month: 1, day: 9 }, endDate: { year: 2027, month: 1, day: 8 } } } },
    { now: NOW })).includes("event_end_before_start"));
  assert.ok(codes(normalizePostDraft({ ...base, event: { title: "X", schedule: {
    startDate: { year: 2027, month: 1, day: 9, tz: "IST" } } } }, { now: NOW }))
    .includes("unknown_field"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", event: EVENT }, { now: NOW }))
    .includes("event_type_mismatch"));
});

test("offer/alert: block required, type mismatch, empty offer, unsafe redeem url", () => {
  assert.ok(codes(normalizePostDraft({ topicType: "OFFER", summary: "Sale is on" },
    { now: NOW })).includes("offer_required"));
  assert.ok(codes(normalizePostDraft({ topicType: "OFFER", summary: "Sale is on", offer: {} },
    { now: NOW })).includes("offer_empty"));
  assert.ok(codes(normalizePostDraft({ topicType: "OFFER", summary: "Sale is on",
    offer: { redeemOnlineUrl: "http://169.254.169.254/x" } }, { now: NOW }))
    .includes("offer_url_not_public_https"));
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", offer: { couponCode: "X" } },
    { now: NOW })).includes("offer_type_mismatch"));
  assert.ok(codes(normalizePostDraft({ topicType: "ALERT", summary: "Closed today" },
    { now: NOW })).includes("alert_type_required"));
  const alert = normalizePostDraft({ topicType: "ALERT", summary: "Closed today",
    alertType: "covid-19" }, { now: NOW });
  assert.equal(alert.ok, true);
  assert.equal(alert.post.alertType, "COVID_19");
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", alertType: "COVID_19" },
    { now: NOW })).includes("alert_type_mismatch"));
});

// ---------- schedule time ----------

test("publish_at: offset converts to UTC ISO and passes scheduler validation", () => {
  const r = normalizePostDraft({ summary: "Hello there",
    publishAt: "2027-01-03T10:00:00+05:30" }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.publish_at, "2027-01-03T04:30:00.000Z");
  // Scheduler uses real Date.now; use a near-future real time for its check.
  const soon = new Date(Date.now() + 36e5).toISOString();
  assert.deepEqual(validateScheduledPost(r.post, soon), []);
});

test("publish_at: naive local time, date-only and garbage rejected", () => {
  for (const [v, code] of [["2027-01-03T10:00:00", "publish_at_timezone_required"],
      ["2027-01-03", "publish_at_invalid"], ["next friday", "publish_at_invalid"],
      [12345, "publish_at_invalid"]])
    assert.ok(codes(normalizePostDraft({ summary: "Hello there", publish_at: v },
      { now: NOW })).includes(code), String(v));
});

test("publish_at: past, 60s grace, imminent warning, 90-day cap", () => {
  const at = ms => new Date(NOW + ms).toISOString();
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", publish_at: at(-3600e3) },
    { now: NOW })).includes("publish_at_in_past"));
  assert.equal(normalizePostDraft({ summary: "Hello there", publish_at: at(-30e3) },
    { now: NOW }).ok, true); // mirrors scheduler grace
  const imminent = normalizePostDraft({ summary: "Hello there", publish_at: at(60e3) },
    { now: NOW });
  assert.equal(imminent.ok, true);
  assert.ok(warnCodes(imminent).includes("publish_at_soon"));
  assert.equal(normalizePostDraft({ summary: "Hello there", publish_at: at(89 * 864e5) },
    { now: NOW }).ok, true);
  assert.ok(codes(normalizePostDraft({ summary: "Hello there", publish_at: at(91 * 864e5) },
    { now: NOW })).includes("publish_at_too_far"));
});

// ---------- compact rows ----------

const SCHED = [
  { id: "s-due", client_id: "acme", account_location: AL, status: "queued",
    publish_at: "2026-12-31T23:00:00Z", created_at: "2026-12-30T00:00:00Z",
    post_json: JSON.stringify({ topicType: "STANDARD", summary: "Due post",
      media: [{ mediaFormat: "PHOTO", sourceUrl: "https://example.com/a.jpg" }] }) },
  { id: "s-future", client_id: "acme", account_location: AL, status: "queued",
    publish_at: "2027-01-05T00:00:00Z", created_at: "2026-12-30T00:00:00Z",
    post: { topicType: "OFFER", summary: "Future offer", offer: { couponCode: "X" },
      callToAction: { actionType: "SHOP", url: "https://example.com/shop" } } },
  { id: "s-failed", client_id: "acme", account_location: AL, status: "failed",
    publish_at: "2026-12-29T00:00:00Z", created_at: "2026-12-28T00:00:00Z", attempts: 3,
    result: "GBP API 403 token=supersecretvalue",
    post_json: JSON.stringify({ topicType: "STANDARD", summary: "Failed post" }) },
  { id: "s-corrupt", client_id: "other", account_location: "accounts/9/locations/9",
    status: "queued", publish_at: "2027-01-06T00:00:00Z", post_json: "{not json" },
  { id: "s-weird", client_id: "acme", account_location: AL, status: "mystery",
    publish_at: "garbage", post_json: JSON.stringify({ summary: "Weird status" }) },
];
const PUB = [
  { name: `${AL}/localPosts/p1`, topicType: "STANDARD", summary: "Live brunch post",
    state: "LIVE", createTime: "2026-12-27T00:00:00Z", updateTime: "2026-12-27T01:00:00Z",
    searchUrl: "https://www.google.com/maps?cid=1" },
  { name: `${AL}/localPosts/p2`, topicType: "EVENT", summary: "Rejected event",
    state: "REJECTED", createTime: "2026-12-26T00:00:00Z" },
  { name: `${AL}/localPosts/p3`, summary: "No state from Google",
    createTime: "2026-12-25T00:00:00Z", searchUrl: "http://insecure.example.com" },
];

test("compactScheduledPost: due flag, corrupt JSON, unknown status, redacted result", () => {
  const due = compactScheduledPost(SCHED[0], { now: NOW });
  assert.equal(due.due, true);
  assert.equal(due.media_count, 1);
  assert.equal(due.source, "scheduled");
  const corrupt = compactScheduledPost(SCHED[3], { now: NOW });
  assert.equal(corrupt.post_corrupt, true);
  assert.equal(corrupt.summary, null);
  const weird = compactScheduledPost(SCHED[4], { now: NOW });
  assert.equal(weird.status, "unknown");
  assert.equal(weird.raw_status, "mystery");
  assert.equal(weird.publish_at, null);
  assert.equal(weird.due, false);
  const failed = compactScheduledPost(SCHED[2], { now: NOW });
  assert.equal(failed.attempts, 3);
  assert.ok(!failed.result_preview.includes("supersecretvalue"));
  assert.ok(failed.result_preview.includes("<redacted>"));
});

test("compactPublishedPost: state mapping is honest, location derived, unsafe searchUrl dropped", () => {
  const live = compactPublishedPost(PUB[0]);
  assert.equal(live.status, "live");
  assert.equal(live.id, "p1");
  assert.equal(live.account_location, AL);
  assert.equal(live.search_url, "https://www.google.com/maps?cid=1");
  assert.equal(compactPublishedPost(PUB[1]).status, "rejected");
  assert.equal(compactPublishedPost(PUB[0],
    { accountLocation: "accounts/9/locations/9" }).account_location, AL);
  const unknown = compactPublishedPost(PUB[2]);
  assert.equal(unknown.status, "unknown"); // never upgraded to live
  assert.equal(unknown.state, null);
  assert.equal(unknown.search_url, null);
});

// ---------- listPostsOperator ----------

test("list: operator sort = due, upcoming, failed, live, history last; counts over all rows", () => {
  const r = listPostsOperator({ scheduled: SCHED, published: PUB, now: NOW, limit: 50 });
  assert.equal(r.counts.total, 8);
  assert.equal(r.counts.scheduled, 5);
  assert.equal(r.counts.published, 3);
  assert.equal(r.counts.due, 1);
  assert.equal(r.counts.by_status.queued, 3);
  assert.equal(r.counts.by_topic_type.OFFER, 1);
  // History (rejected/unknown) newest-first, undated unknown-status row last.
  assert.deepEqual(r.posts.map(p => p.id),
    ["s-due", "s-future", "s-corrupt", "s-failed", "p1", "p2", "p3", "s-weird"]);
  assert.equal(r.total_matching, 8);
  assert.equal(r.next_offset, null);
});

test("list: filters by source/status/due/topic/search/client/location/date range", () => {
  const ids = opts => listPostsOperator({ scheduled: SCHED, published: PUB, now: NOW, ...opts })
    .posts.map(p => p.id);
  assert.deepEqual(ids({ filter: "due" }), ["s-due"]);
  assert.deepEqual(ids({ filter: "live" }), ["p1"]);
  assert.deepEqual(ids({ filter: "published" }).sort(), ["p1", "p2", "p3"]);
  assert.deepEqual(ids({ status: "failed" }), ["s-failed"]);
  assert.deepEqual(ids({ topicType: "offer" }), ["s-future"]);
  assert.deepEqual(ids({ q: "brunch" }), ["p1"]);
  assert.deepEqual(ids({ q: "example.com/shop" }), ["s-future"]);
  // Fail closed: other client's row and unknown-client rows never leak in.
  assert.ok(!ids({ clientId: "acme" }).includes("s-corrupt"));
  assert.deepEqual(ids({ accountLocation: "accounts/9/locations/9" }), ["s-corrupt"]);
  assert.deepEqual(ids({ from: "2027-01-04T00:00:00Z" }).sort(), ["s-corrupt", "s-future"]);
  assert.deepEqual(ids({ filter: "bogus", sort: "bogus" }).length, 8); // documented fallback
  assert.ok(POST_LIST_FILTERS.includes("due") && POST_LIST_SORTS.includes("operator"));
});

test("list: sorts and pagination with clamped limit/offset", () => {
  const asc = listPostsOperator({ scheduled: SCHED, published: PUB, now: NOW,
    sort: "publish_asc", limit: 3 });
  assert.equal(asc.posts.length, 3);
  assert.equal(asc.next_offset, 3);
  const page2 = listPostsOperator({ scheduled: SCHED, published: PUB, now: NOW,
    sort: "publish_asc", limit: 3, offset: asc.next_offset });
  assert.ok(!page2.posts.some(p => asc.posts.map(x => x.id).includes(p.id)));
  const desc = listPostsOperator({ scheduled: SCHED, published: PUB, now: NOW,
    sort: "publish_desc" });
  assert.equal(desc.posts[0].id, "s-corrupt"); // latest effective time first
  const newest = listPostsOperator({ scheduled: SCHED, published: [], now: NOW, sort: "newest" });
  assert.equal(newest.posts[0].created_at, "2026-12-30T00:00:00.000Z");
  assert.equal(listPostsOperator({ scheduled: SCHED, limit: 9999 }).limit, 200);
  assert.equal(listPostsOperator({ scheduled: SCHED, limit: 0 }).limit, 1);
});

test("list: sample_capped is labelled, empty input is an honest empty list", () => {
  const capped = listPostsOperator({ scheduled: SCHED, sampleCapped: true, now: NOW });
  assert.equal(capped.sample_capped, true);
  assert.match(capped.note, /fetched rows only/);
  const empty = listPostsOperator({});
  assert.deepEqual(empty.posts, []);
  assert.equal(empty.counts.total, 0);
  assert.equal(empty.total_matching, 0);
});

// ---------- proposal builders ----------

test("proposal: create-now payload has exactly the worker's write keys", () => {
  const r = buildPostProposal({ client_id: "acme-cafe", account_location: AL,
    draft: { summary: "Weekend brunch is on" } }, { now: NOW });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.proposal.tool, "gbp_create_post");
  assert.deepEqual(Object.keys(r.proposal.payload).sort(),
    ["account_location", "client_id", "post"]);
  assert.equal(r.proposal.ttl_hours, 168);
  assert.match(r.preview, /create post on accounts\/111\/locations\/222/);
  assert.match(r.preview, /Weekend brunch is on/);
  assert.match(r.note, /NOT an approval/);
  assert.deepEqual(validatePost(r.proposal.payload.post), []);
});

test("proposal: publish_at selects gbp_schedule_post with UTC publish_at", () => {
  const r = buildPostProposal({ clientId: "acme-cafe", accountLocation: AL,
    post: { summary: "Scheduled hello" }, publishAt: "2027-01-03T10:00:00+05:30",
    ttlHours: 9999 }, { now: NOW });
  assert.equal(r.ok, true);
  assert.equal(r.proposal.tool, "gbp_schedule_post");
  assert.deepEqual(Object.keys(r.proposal.payload).sort(),
    ["account_location", "client_id", "post", "publish_at"]);
  assert.equal(r.proposal.payload.publish_at, "2027-01-03T04:30:00.000Z");
  assert.equal(r.proposal.ttl_hours, 720); // clamped to proposals.mjs cap
  assert.match(r.preview, /schedule post .* at 2027-01-03T04:30:00\.000Z/);
});

test("proposal: draft vs builder publish_at conflict, approval_id, bad ids rejected", () => {
  const conflict = buildPostProposal({ client_id: "acme", account_location: AL,
    draft: { summary: "Hello there", publish_at: "2027-01-03T00:00:00Z" },
    publish_at: "2027-01-04T00:00:00Z" }, { now: NOW });
  assert.ok(codes(conflict).includes("ambiguous_field"));
  assert.equal(conflict.proposal, null);
  const sneaky = buildPostProposal({ client_id: "acme", account_location: AL,
    draft: { summary: "Hello there" }, approval_id: "x" }, { now: NOW });
  assert.ok(codes(sneaky).includes("approval_id_not_allowed"));
  assert.ok(codes(buildPostProposal({ client_id: "Bad Slug", account_location: AL,
    draft: { summary: "Hello there" } }, { now: NOW })).includes("client_id_invalid"));
  assert.ok(codes(buildPostProposal({ client_id: "acme", account_location: "locations/2",
    draft: { summary: "Hello there" } }, { now: NOW })).includes("account_location_invalid"));
  // Draft errors surface unchanged through the builder.
  assert.ok(codes(buildPostProposal({ client_id: "acme", account_location: AL,
    draft: { summary: "no" } }, { now: NOW })).includes("summary_too_short"));
});

test("proposal: canonical payload is key-order stable and matches worker hashing input", () => {
  const a = buildPostProposal({ client_id: "acme", account_location: AL,
    draft: { summary: "Hello there", topicType: "STANDARD" } }, { now: NOW });
  const b = buildPostProposal({ account_location: AL, client_id: "acme",
    draft: { topicType: "STANDARD", summary: "Hello there" } }, { now: NOW });
  assert.equal(a.canonical_payload, b.canonical_payload);
  assert.equal(a.canonical_payload,
    '{"payload":{"account_location":"accounts/111/locations/222","client_id":"acme",' +
    '"post":{"summary":"Hello there","topicType":"STANDARD"}},"tool":"gbp_create_post"}');
});

test("proposal: preview redacts secrets riding in summary text", () => {
  const r = buildPostProposal({ client_id: "acme", account_location: AL,
    draft: { summary: "Deal token=supersecretvalue today" } }, { now: NOW });
  assert.equal(r.ok, true);
  assert.ok(!r.preview.includes("supersecretvalue"));
  assert.equal(previewPostProposal("gbp_delete_post",
    { post_name: `${AL}/localPosts/p1` }), `delete post ${AL}/localPosts/p1`);
});

test("update proposal: mask derived from present fields; explicit mask rules enforced", () => {
  const postName = `${AL}/localPosts/p1`;
  const derived = buildUpdatePostProposal({ client_id: "acme", post_name: postName,
    draft: { summary: "Updated summary", cta: { type: "CALL" } } }, { now: NOW });
  assert.equal(derived.ok, true, JSON.stringify(derived.errors));
  assert.equal(derived.proposal.tool, "gbp_update_post");
  assert.deepEqual(Object.keys(derived.proposal.payload).sort(),
    ["client_id", "post", "post_name", "update_mask"]);
  assert.equal(derived.proposal.payload.update_mask, "summary,callToAction,topicType");
  assert.match(derived.preview, /update post .* fields summary,callToAction,topicType/);

  const partial = buildUpdatePostProposal({ client_id: "acme", post_name: postName,
    draft: { summary: "Updated summary", cta: { type: "CALL" } },
    update_mask: "summary" }, { now: NOW });
  assert.equal(partial.ok, true);
  assert.ok(warnCodes(partial).includes("fields_not_in_mask"));

  // Mask naming an absent field could clear live content: refused.
  assert.ok(codes(buildUpdatePostProposal({ client_id: "acme", post_name: postName,
    draft: { summary: "Updated summary" }, update_mask: "summary,media" }, { now: NOW }))
    .includes("mask_field_missing_in_post"));
  assert.ok(codes(buildUpdatePostProposal({ client_id: "acme", post_name: postName,
    draft: { summary: "Updated summary" }, update_mask: "summary,state" }, { now: NOW }))
    .includes("update_mask_invalid"));
  assert.ok(codes(buildUpdatePostProposal({ client_id: "acme", post_name: "localPosts/p1",
    draft: { summary: "Updated summary" } }, { now: NOW })).includes("post_name_invalid"));
  assert.ok(codes(buildUpdatePostProposal({ client_id: "acme", post_name: postName,
    draft: { summary: "Updated summary", publish_at: "2027-01-03T00:00:00Z" } }, { now: NOW }))
    .includes("publish_at_not_applicable"));
});

test("delete proposal: exact payload, invalid name and approval_id rejected", () => {
  const postName = `${AL}/localPosts/p1`;
  const r = buildDeletePostProposal({ client_id: "acme", post_name: postName });
  assert.equal(r.ok, true);
  assert.equal(r.proposal.tool, "gbp_delete_post");
  assert.deepEqual(r.proposal.payload, { client_id: "acme", post_name: postName });
  assert.ok(codes(buildDeletePostProposal({ client_id: "acme",
    post_name: `${postName}/extra` })).includes("post_name_invalid"));
  assert.ok(codes(buildDeletePostProposal({ client_id: "acme", post_name: postName,
    approval_id: "x" })).includes("approval_id_not_allowed"));
});
