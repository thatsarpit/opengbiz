// v2.31.0: reply response-time + unreplied ageing (src/insights.mjs),
// wired into dashboard reviews API/UI and the weekly report section.
import test from "node:test";
import assert from "node:assert/strict";
import { responseStats } from "../src/insights.mjs";
import { compactReview } from "../src/gbp.mjs";
import { weeklyReport } from "../src/report.mjs";

const NOW = Date.parse("2027-01-08T00:00:00Z");
const iso = h => new Date(NOW - h * 36e5).toISOString();
const repliedIn = (createdH, replyH, stars = 5) => ({ replied: true, stars,
  created_at: iso(createdH), reply_updated_at: iso(replyH) });
const waiting = (ageH, stars = 5) => ({ replied: false, stars, created_at: iso(ageH) });

test("responseStats: median, p90, within-24/72h over measured replies only", () => {
  const r = responseStats([repliedIn(100, 99), repliedIn(100, 88),
    repliedIn(100, 76), repliedIn(200, 100), repliedIn(500, 100)], { now: NOW });
  // durations: 1, 12, 24, 100, 400 hours
  assert.equal(r.measured_replies, 5);
  assert.equal(r.median_response_hours, 24);
  assert.equal(r.p90_response_hours, 400);
  assert.equal(r.replied_within_24h_pct, 60);
  assert.equal(r.replied_within_72h_pct, 60);
  assert.equal(r.unmeasured_replies, 0);
});

test("responseStats: bad timestamps are unmeasured, never instant; empty => nulls", () => {
  const r = responseStats([
    { replied: true, created_at: iso(10), reply_updated_at: null },
    { replied: true, created_at: "junk", reply_updated_at: iso(1) },
    { replied: true, created_at: iso(10), reply_updated_at: iso(20) }, // reply before review
    { replied: true, created_at: iso(10), reply_updated_at: new Date(NOW + 36e5).toISOString() },
  ], { now: NOW });
  assert.equal(r.replied, 4);
  assert.equal(r.measured_replies, 0);
  assert.equal(r.unmeasured_replies, 4);
  assert.equal(r.median_response_hours, null);
  assert.equal(r.replied_within_24h_pct, null);
  const empty = responseStats([], { now: NOW });
  assert.equal(empty.median_response_hours, null);
  assert.equal(empty.oldest_unreplied_hours, null);
});

test("responseStats: ageing buckets, low-star overdue, oldest, unknown age", () => {
  const r = responseStats([waiting(5), waiting(48), waiting(100, 2),
    waiting(300, 1), waiting(200), { replied: false, stars: 3, created_at: null },
    { replied: false, stars: 5, created_at: new Date(NOW + 864e5).toISOString() }],
    { now: NOW, sampleCapped: true });
  assert.deepEqual(r.ageing, { under_24h: 1, d1_3: 1, d3_7: 1, over_7d: 2, unknown_age: 2 });
  assert.equal(r.low_star_unreplied_over_72h, 2);
  assert.equal(r.oldest_unreplied_hours, 300);
  assert.equal(r.sample_capped, true);
  assert.match(r.note, /last-updated/);
  assert.match(r.note, /Scan capped/);
});

test("compactReview carries reply_updated_at; weekly report has response_time section", () => {
  const c = compactReview({ name: "accounts/1/locations/2/reviews/r1", starRating: "FIVE",
    createTime: iso(30), reviewReply: { comment: "Thanks!", updateTime: iso(6) } });
  assert.equal(c.reply_updated_at, iso(6));
  const rep = weeklyReport({ label: "Demo", now: NOW, reviews: [
    { starRating: "FIVE", createTime: iso(30), reviewReply: { comment: "Thanks!", updateTime: iso(6) } },
    { starRating: "ONE", createTime: iso(200) }] });
  assert.equal(rep.sections.response_time.median_response_hours, 24);
  assert.equal(rep.sections.response_time.low_star_unreplied_over_72h, 1);
  assert.match(rep.text, /Reply speed \(all fetched reviews\): median 24h/);
  const none = weeklyReport({ label: "Demo", now: NOW, reviews: [] });
  assert.match(none.text, /Reply speed: not measured/);
});

test("responseStats: partial percentages never round to 100/0; sub-hour median not 0", () => {
  const many = Array.from({ length: 199 }, () => repliedIn(100, 99));
  many.push(repliedIn(500, 100));
  assert.equal(responseStats(many, { now: NOW }).replied_within_24h_pct, 99);
  const few = [repliedIn(100, 99),
    ...Array.from({ length: 249 }, () => repliedIn(500, 100))];
  assert.equal(responseStats(few, { now: NOW }).replied_within_24h_pct, 1);
  const fast = responseStats([repliedIn(10, 10 - 0.04)], { now: NOW });
  assert.equal(fast.median_response_hours, 0.04);
});

test("responseStats: even median + exact ageing boundaries 24/72/168h", () => {
  assert.equal(responseStats([repliedIn(100, 90), repliedIn(100, 80)],
    { now: NOW }).median_response_hours, 15);
  const r = responseStats([waiting(24), waiting(72), waiting(168)], { now: NOW });
  assert.deepEqual(r.ageing, { under_24h: 0, d1_3: 1, d3_7: 1, over_7d: 1, unknown_age: 0 });
  assert.match(r.note, /all fetched reviews/);
});
