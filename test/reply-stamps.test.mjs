// v2.33.0: first-reply stamps (src/reply-stamps.mjs) + responseStats
// source preference. Google exposes only reviewReply.updateTime (last
// modified), so OpenGBiz stamps its own write-once first-reply time.
import test from "node:test";
import assert from "node:assert/strict";
import { stampFirstReply, clearReplyStamp, clearClientReplyStamps, listReplyStamps,
  mergeFirstReply } from "../src/reply-stamps.mjs";
import { responseStats } from "../src/insights.mjs";
import { weeklyReport } from "../src/report.mjs";

const AL = "accounts/123/locations/456";
const KEY = { clientId: "demo-cafe", accountLocation: AL, reviewId: "rev-1" };

// Minimal D1 shim over a Map, keyed like the draft table's primary key.
function fakeDb({ missing = false } = {}) {
  const rows = new Map();
  const k = (c, al, r) => `${c}|${al}|${r}`;
  return { rows, prepare(sql) {
    if (missing) throw new Error("no such table: gbp_reply_stamps");
    return { bind: (...args) => ({
      async run() {
        if (sql.startsWith("INSERT OR IGNORE")) {
          const key = k(args[0], args[1], args[2]);
          if (!rows.has(key)) rows.set(key, args[3]);
        } else if (sql.startsWith("DELETE")) {
          if (args.length === 1) { for (const key of [...rows.keys()])
            if (key.startsWith(`${args[0]}|`)) rows.delete(key); }
          else rows.delete(k(...args)); }
        return { success: true };
      },
      async first() {
        const v = rows.get(k(...args));
        return v ? { first_reply_at: v } : null;
      },
      async all() {
        return { results: [...rows.entries()]
          .filter(([key]) => key.startsWith(`${args[0]}|${args[1]}|`))
          .map(([key, v]) => ({ review_id: key.split("|")[2],
            first_reply_at: v })) };
      },
    }) };
  } };
}

test("stamp is write-once: edits never move first_reply_at", async () => {
  const env = { DB: fakeDb() };
  const first = await stampFirstReply(env,
    { ...KEY, at: "2027-01-02T10:00:00Z" });
  assert.deepEqual(first,
    { stamped: true, first_reply_at: "2027-01-02T10:00:00.000Z" });
  const edit = await stampFirstReply(env,
    { ...KEY, at: "2027-01-05T10:00:00Z" });
  assert.equal(edit.first_reply_at, "2027-01-02T10:00:00.000Z");
});

test("stamp is best-effort: missing draft table never throws", async () => {
  const env = { DB: fakeDb({ missing: true }) };
  assert.deepEqual(await stampFirstReply(env, { ...KEY, at: "2027-01-02T10:00:00Z" }),
    { stamped: false, first_reply_at: null, reason: "migration_required" });
  assert.equal((await listReplyStamps(env, KEY)).size, 0);
  assert.deepEqual(await clearReplyStamp(env, KEY), { cleared: false });
  assert.deepEqual(await stampFirstReply({}, KEY),
    { stamped: false, first_reply_at: null, reason: "unavailable" });
});

test("invalid keys are refused without touching the DB", async () => {
  const env = { DB: fakeDb() };
  for (const bad of [{ ...KEY, clientId: "../x" },
    { ...KEY, accountLocation: "accounts/1" },
    { ...KEY, reviewId: "a/b" }])
    assert.equal((await stampFirstReply(env, bad)).stamped, false);
  assert.equal(env.DB.rows.size, 0);
});

test("delete clears the stamp so a repost stamps its own time", async () => {
  const env = { DB: fakeDb() };
  await stampFirstReply(env, { ...KEY, at: "2027-01-02T10:00:00Z" });
  assert.deepEqual(await clearReplyStamp(env, KEY), { cleared: true });
  const repost = await stampFirstReply(env,
    { ...KEY, at: "2027-01-03T10:00:00Z" });
  assert.equal(repost.first_reply_at, "2027-01-03T10:00:00.000Z");
});

test("list + merge: scoped to client+location, unstamped stays null", async () => {
  const env = { DB: fakeDb() };
  await stampFirstReply(env, { ...KEY, at: "2027-01-02T10:00:00Z" });
  await stampFirstReply(env, { ...KEY, clientId: "other-client",
    at: "2027-01-02T11:00:00Z" });
  const stamps = await listReplyStamps(env, KEY);
  assert.equal(stamps.size, 1);
  const merged = mergeFirstReply(
    [{ review_id: "rev-1", replied: true }, { review_id: "rev-2", replied: true },
     { review_id: "rev-1", replied: false }], stamps);
  assert.equal(merged[0].first_reply_at, "2027-01-02T10:00:00.000Z");
  assert.equal(merged[1].first_reply_at, null);
  // A stale stamp is never attached to a currently-unreplied row.
  assert.equal(merged[2].first_reply_at, null);
});

const NOW = Date.parse("2027-01-10T00:00:00Z");
const isoH = h => new Date(NOW - h * 36e5).toISOString();

test("responseStats prefers the stamp over an edited reply's updateTime", () => {
  // Review 100h ago, first reply 2h later, edited 1h ago: Google alone
  // would report 99h; the stamp reports the true 2h wait.
  const r = responseStats([{ replied: true, stars: 5,
    created_at: isoH(100), first_reply_at: isoH(98),
    reply_updated_at: isoH(1) }], { now: NOW });
  assert.equal(r.median_response_hours, 2);
  assert.deepEqual(r.measured_by_source,
    { stamped_first_reply: 1, google_last_update: 0 });
  assert.equal(r.replied_within_24h_pct, 100);
});

test("responseStats falls back to Google time and labels the source", () => {
  const r = responseStats([
    { replied: true, created_at: isoH(100), reply_updated_at: isoH(90) },
    // Inconsistent stamp (after Google's last update): ignored, fallback.
    { replied: true, created_at: isoH(100), first_reply_at: isoH(10),
      reply_updated_at: isoH(90) },
    // Stamp before the review existed: ignored, fallback.
    { replied: true, created_at: isoH(100), first_reply_at: isoH(200),
      reply_updated_at: isoH(90) },
  ], { now: NOW });
  assert.equal(r.median_response_hours, 10);
  assert.deepEqual(r.measured_by_source,
    { stamped_first_reply: 0, google_last_update: 3 });
});

test("weekly report carries first_reply_at into response_time", () => {
  const report = weeklyReport({ label: "Demo", now: NOW, reviews: [{
    name: `${AL}/reviews/rev-1`, starRating: "FIVE",
    createTime: isoH(100), first_reply_at: isoH(98),
    reviewReply: { comment: "Thanks!", updateTime: isoH(1) } }] });
  const rt = report.sections?.response_time || report.response_time;
  assert.equal(rt.median_response_hours, 2);
  assert.equal(rt.measured_by_source.stamped_first_reply, 1);
});

test("disconnect cleanup deletes only that client's stamps", async () => {
  const env = { DB: fakeDb() };
  await stampFirstReply(env, { ...KEY, at: "2027-01-02T10:00:00Z" });
  await stampFirstReply(env, { ...KEY, clientId: "other-client",
    at: "2027-01-02T11:00:00Z" });
  assert.deepEqual(await clearClientReplyStamps(env, KEY.clientId),
    { cleared: true });
  assert.equal((await listReplyStamps(env, KEY)).size, 0);
  assert.equal((await listReplyStamps(env,
    { ...KEY, clientId: "other-client" })).size, 1);
  assert.deepEqual(await clearClientReplyStamps(
    { DB: fakeDb({ missing: true }) }, KEY.clientId), { cleared: false });
});

test("known limitation pinned: external delete+repost keeps stale stamp", () => {
  // Undetectable from Google's data (documented in the research doc):
  // stamp day 1, external delete + repost moves updateTime to day 30,
  // so the row measures to the original first reply. This test pins the
  // behaviour so the limitation is never silently re-claimed as fixed.
  const r = responseStats([{ replied: true, created_at: isoH(1000),
    first_reply_at: isoH(990), reply_updated_at: isoH(10) }], { now: NOW });
  assert.equal(r.median_response_hours, 10);
  assert.equal(r.measured_by_source.stamped_first_reply, 1);
});
