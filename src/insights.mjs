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
