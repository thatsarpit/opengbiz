// Reviews-inbox insights — pure functions over compact reviews
// ({stars, reviewer, comment, reply, replied, created_at}). No Google calls,
// no invented numbers: trends aggregate only the reviews actually fetched and
// carry an explicit sample-capped flag from the caller.

export const REVIEW_FILTERS = ["all", "unreplied", "low", "replied"];
export const REVIEW_SORTS = ["priority", "newest", "oldest", "stars_desc", "stars_asc"];

const time = r => { const t = Date.parse(r?.created_at || ""); return Number.isFinite(t) ? t : 0; };

/** Filter/search/sort a compact-review list. Unknown filter/sort values fall
 *  back to all/priority (callers validate and 400 on junk where appropriate).
 *  Search covers reviewer, comment and the existing reply text. */
export function filterReviews(rows = [], { filter = "all", q = "", minStars = null,
  maxStars = null, sort = "priority" } = {}) {
  let out = [...rows];
  if (filter === "unreplied") out = out.filter(r => !r.replied);
  else if (filter === "replied") out = out.filter(r => r.replied);
  else if (filter === "low") out = out.filter(r => !r.replied && (r.stars ?? 9) <= 3);
  const needle = String(q || "").trim().toLowerCase().slice(0, 120);
  if (needle) out = out.filter(r =>
    `${r.reviewer || ""} ${r.comment || ""} ${r.reply || ""}`.toLowerCase().includes(needle));
  if (Number.isFinite(minStars)) out = out.filter(r => (r.stars ?? 0) >= minStars);
  if (Number.isFinite(maxStars)) out = out.filter(r => (r.stars ?? 99) <= maxStars);
  const by = {
    // Low-star unreplied first: the inbox working order.
    priority: (a, b) => (a.replied - b.replied) || ((a.stars ?? 9) - (b.stars ?? 9)) || (time(b) - time(a)),
    newest: (a, b) => time(b) - time(a),
    oldest: (a, b) => time(a) - time(b),
    stars_desc: (a, b) => ((b.stars ?? 0) - (a.stars ?? 0)) || (time(b) - time(a)),
    stars_asc: (a, b) => ((a.stars ?? 9) - (b.stars ?? 9)) || (time(b) - time(a)),
  };
  return out.sort(by[sort] || by.priority);
}

/** Rating trend over fixed buckets ending now, oldest first. Buckets with no
 *  fetched reviews report count 0 and average_rating null — never a fake 0★.
 *  `sample_capped` mirrors the fetch truncation flag: when true the trend
 *  covers only the fetched sample, not the profile's full history. */
export function ratingTrend(rows = [], { bucketDays = 7, buckets = 8, now = Date.now(),
  sampleCapped = false } = {}) {
  const days = Math.min(90, Math.max(1, Math.trunc(bucketDays) || 7));
  const n = Math.min(26, Math.max(1, Math.trunc(buckets) || 8));
  const span = days * 864e5;
  const series = Array.from({ length: n }, (_, i) => {
    const end = now - (n - 1 - i) * span, start = end - span;
    return { start: new Date(start).toISOString(), end: new Date(end).toISOString(),
      count: 0, unreplied: 0, _stars: 0, _rated: 0 };
  });
  let outside = 0;
  for (const r of rows) {
    const t = time(r);
    if (!t || t > now || t <= now - n * span) { outside++; continue; }
    const idx = Math.min(n - 1, Math.floor((t - (now - n * span)) / span));
    const b = series[idx];
    b.count++; if (!r.replied) b.unreplied++;
    if (Number.isFinite(r.stars)) { b._stars += r.stars; b._rated++; }
  }
  return {
    bucket_days: days, sample_capped: !!sampleCapped,
    note: sampleCapped
      ? "Trend covers fetched reviews only (scan capped) — not the profile total."
      : "Trend covers all fetched reviews in the window.",
    reviews_outside_window: outside,
    buckets: series.map(({ _stars, _rated, ...b }) => ({ ...b,
      average_rating: _rated ? +(_stars / _rated).toFixed(2) : null })),
  };
}

const HOUR = 36e5;
const parseT = v => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
const round1 = n => n < 1 ? Math.round(n * 100) / 100 : Math.round(n * 10) / 10;

/** Reply response-time + unreplied ageing over compact reviews.
 *  Response time = review created_at -> first reply. Preferred source is
 *  `first_reply_at`, OpenGBiz's own write-once stamp taken when it posted
 *  the reply (src/reply-stamps.mjs): Google's reviewReply has no
 *  createTime, only updateTime (last modified), so an edited reply moves
 *  Google's timestamp and would overstate the wait. Rows without a stamp
 *  (replies posted outside OpenGBiz, or pre-migration) fall back to
 *  reply_updated_at and are counted in `measured_by_source` so the mix is
 *  never hidden. A stamp inconsistent with Google's data (before the
 *  review, in the future, or after the reply's last update beyond clock
 *  skew) is ignored in favour of the fallback. Rows with
 *  missing/invalid/future timestamps, or a reply dated before the review,
 *  are counted as unmeasured/unknown-age and excluded from every
 *  statistic — never treated as instant. No measured replies => null
 *  medians/percentages, never a fake 0. `sample_capped` mirrors the fetch
 *  truncation flag. */
export function responseStats(rows = [], { now = Date.now(), sampleCapped = false } = {}) {
  const durations = [];
  let replied = 0, unmeasuredReplied = 0;
  const bySource = { stamped_first_reply: 0, google_last_update: 0 };
  const ageing = { under_24h: 0, d1_3: 0, d3_7: 0, over_7d: 0, unknown_age: 0 };
  let unreplied = 0, lowStarOver72h = 0, oldestUnrepliedHours = null;
  for (const r of rows || []) {
    const created = parseT(r?.created_at);
    if (r?.replied) {
      replied++;
      const googleAt = parseT(r?.reply_updated_at);
      const stampAt = parseT(r?.first_reply_at);
      // Stamp wins only when consistent: not before the review, not in
      // the future, and not after Google's last-update time (5 min skew).
      const stampOk = stampAt !== null && created !== null &&
        stampAt >= created && stampAt <= now &&
        (googleAt === null || stampAt <= googleAt + 5 * 60e3);
      const repliedAt = stampOk ? stampAt : googleAt;
      if (created === null || repliedAt === null || repliedAt < created || repliedAt > now) {
        unmeasuredReplied++; continue;
      }
      bySource[stampOk ? "stamped_first_reply" : "google_last_update"]++;
      durations.push((repliedAt - created) / HOUR);
    } else {
      unreplied++;
      if (created === null || created > now) { ageing.unknown_age++; continue; }
      const ageH = (now - created) / HOUR;
      if (ageH < 24) ageing.under_24h++;
      else if (ageH < 72) ageing.d1_3++;
      else if (ageH < 168) ageing.d3_7++;
      else ageing.over_7d++;
      if (ageH >= 72 && (r?.stars ?? 9) <= 3) lowStarOver72h++;
      if (oldestUnrepliedHours === null || ageH > oldestUnrepliedHours)
        oldestUnrepliedHours = ageH;
    }
  }
  durations.sort((a, b) => a - b);
  const n = durations.length;
  const median = n ? (n % 2 ? durations[(n - 1) / 2]
    : (durations[n / 2 - 1] + durations[n / 2]) / 2) : null;
  // Nearest-rank p90: the value 90% of measured replies were at or under.
  const p90 = n ? durations[Math.max(0, Math.ceil(0.9 * n) - 1)] : null;
  // Clamp partial shares to 1-99: 199/200 must never read "100%".
  const within = h => { if (!n) return null;
    const k = durations.filter(d => d <= h).length;
    return k === 0 ? 0 : k === n ? 100
      : Math.min(99, Math.max(1, Math.round((k / n) * 100))); };
  return {
    sample_capped: !!sampleCapped,
    replied, measured_replies: n, unmeasured_replies: unmeasuredReplied,
    measured_by_source: bySource,
    median_response_hours: median === null ? null : round1(median),
    p90_response_hours: p90 === null ? null : round1(p90),
    replied_within_24h_pct: within(24),
    replied_within_72h_pct: within(72),
    unreplied, ageing,
    low_star_unreplied_over_72h: lowStarOver72h,
    oldest_unreplied_hours: oldestUnrepliedHours === null ? null : round1(oldestUnrepliedHours),
    note: "Across all fetched reviews (not just this period or filter). " +
      "Response time uses OpenGBiz's first-reply stamp where it posted " +
      "the reply (measured_by_source.stamped_first_reply); other replies " +
      "use Google's reply last-updated timestamp, so an edited reply " +
      "measures to its latest edit. Reviews with missing or " +
      "invalid timestamps are excluded and counted, never assumed instant." +
      (sampleCapped ? " Scan capped: figures cover fetched reviews only." : ""),
  };
}
