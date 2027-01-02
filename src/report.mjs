// Weekly report generator v2 — plain text + structured data.
// Returned as text + JSON for email/dashboard/MCP; there is deliberately
// NO WhatsApp format/sender — delivery is up to the operator.
// Pure functions over caller-fetched data. Honesty rules: a section whose
// input was not fetched (posts/completeness = null) reports state
// "unknown", never a failure; empty rating windows report null averages,
// never a fake 0★; sample_capped is carried through when the review scan
// was truncated so deltas are not read as profile totals.
import { compactReview } from "./gbp.mjs";
import { responseStats } from "./insights.mjs";
import { normalizeCompleteness } from "./onboarding-checklist.mjs";

const pct = (a, b) => (b ? `${a >= b ? "+" : ""}${Math.round(((a - b) / b) * 100)}%` : "n/a");
const DAY = 864e5;
const STARS = { ONE: 1, TWO: 2, THREE: 3, FOUR: 4, FIVE: 5 };
const round2 = n => Math.round(n * 100) / 100;

// Reviews may be raw GBP ({starRating, reviewReply, createTime}) or compact
// ({stars, replied, created_at}) as produced by compactReview/insights.
const starOf = r => STARS[r?.starRating]
  ?? (Number.isFinite(r?.stars) && r.stars >= 1 && r.stars <= 5 ? r.stars : null);
const timeOf = r => {
  const t = Date.parse(r?.createTime || r?.created_at || "");
  return Number.isFinite(t) ? t : null;
};
const repliedOf = r => !!(r?.reviewReply || r?.replied);
const toCompact = r => (r && ("starRating" in r || "reviewReply" in r
  || (r.reviewer && typeof r.reviewer === "object")))
  ? { ...compactReview(r), first_reply_at: r?.first_reply_at || null }
  : { review_id: r?.review_id ?? null, name: r?.name ?? null, stars: starOf(r),
      reviewer: r?.reviewer || null, comment: String(r?.comment || "").slice(0, 500),
      created_at: r?.created_at || r?.createTime || null,
      replied: repliedOf(r), reply: r?.reply || null,
      reply_updated_at: r?.reply_updated_at || r?.reviewReply?.updateTime || null,
      first_reply_at: r?.first_reply_at || null };

function summaryOf(reviews) {
  const rated = reviews.map(starOf).filter(s => s !== null);
  return {
    total: reviews.length,
    averageRating: rated.length ? round2(rated.reduce((a, b) => a + b, 0) / rated.length) : 0,
    unreplied: reviews.filter(r => !repliedOf(r)).length,
    lowStarUnreplied: reviews.filter(r => !repliedOf(r) && (starOf(r) ?? 9) <= 3).length,
  };
}
const windowStats = rows => {
  const rated = rows.map(starOf).filter(s => s !== null);
  return { count: rows.length, rated: rated.length,
    average_rating: rated.length ? round2(rated.reduce((a, b) => a + b, 0) / rated.length) : null };
};

/** Rating delta: this period vs the immediately preceding equal-length
 *  period, from review timestamps. If previousSummary ({averageRating,
 *  total}) is supplied (a stored snapshot), the overall current average is
 *  compared against it instead and basis says so. Either side with no rated
 *  reviews => delta null, direction "unknown" — never invented. */
export function ratingDelta(reviews = [], { days = 7, now = Date.now(),
  previousSummary = null, sampleCapped = false } = {}) {
  const since = now - days * DAY;
  let current, previous, basis;
  if (previousSummary && Number.isFinite(previousSummary.averageRating)) {
    basis = "provided_snapshot";
    current = windowStats(reviews.filter(r => { const t = timeOf(r); return t === null || t <= now; }));
    previous = { count: previousSummary.total ?? previousSummary.count ?? null,
      rated: previousSummary.rated ?? previousSummary.total ?? null,
      average_rating: previousSummary.averageRating };
  } else {
    basis = "previous_period_reviews";
    current = windowStats(reviews.filter(r => { const t = timeOf(r);
      return t !== null && t >= since && t <= now; }));
    previous = windowStats(reviews.filter(r => { const t = timeOf(r);
      return t !== null && t >= since - days * DAY && t < since; }));
  }
  const both = current.average_rating !== null && previous.average_rating !== null;
  const delta = both ? round2(current.average_rating - previous.average_rating) : null;
  return {
    basis, period_days: days, current, previous,
    delta,
    count_delta: Number.isFinite(previous.count) ? current.count - previous.count : null,
    direction: delta === null ? "unknown" : Math.abs(delta) < 0.05 ? "flat" : delta > 0 ? "up" : "down",
    sample_capped: !!sampleCapped,
    note: !both
      ? `Insufficient rated reviews to compare (${current.rated} this period, ${previous.rated ?? 0} previous) — delta unknown, not zero.`
      : sampleCapped
        ? "Delta covers fetched reviews only (scan capped) — not the profile total."
        : basis === "provided_snapshot"
          ? "Overall average vs supplied previous snapshot."
          : `Average of reviews in the last ${days}d vs the ${days}d before that.`,
  };
}

/** Aging of unreplied reviews. Ages are whole days (floor). Future-dated
 *  and undated reviews are counted separately, never given a fake age. */
export function unrepliedAging(reviews = [], { now = Date.now() } = {}) {
  const buckets = [
    { id: "0_2d", label: "0-2 days", max: 2, count: 0, low_star: 0 },
    { id: "3_7d", label: "3-7 days", max: 7, count: 0, low_star: 0 },
    { id: "8_30d", label: "8-30 days", max: 30, count: 0, low_star: 0 },
    { id: "31d_plus", label: "31+ days", max: Infinity, count: 0, low_star: 0 },
  ];
  const unreplied = reviews.filter(r => !repliedOf(r));
  let unknownDate = 0, futureDated = 0;
  const aged = [];
  for (const r of unreplied) {
    const t = timeOf(r);
    if (t === null) { unknownDate++; continue; }
    if (t > now) { futureDated++; continue; }
    const age = Math.floor((now - t) / DAY);
    const b = buckets.find(x => age <= x.max);
    b.count++; if ((starOf(r) ?? 9) <= 3) b.low_star++;
    aged.push({ ...toCompact(r), age_days: age });
  }
  aged.sort((a, b) => b.age_days - a.age_days || (a.stars ?? 9) - (b.stars ?? 9));
  return {
    total_unreplied: unreplied.length,
    low_star_unreplied: unreplied.filter(r => (starOf(r) ?? 9) <= 3).length,
    buckets: buckets.map(({ max, ...b }) => b),
    unknown_date: unknownDate, future_dated: futureDated,
    overdue_7d: aged.filter(r => r.age_days > 7).length,
    overdue_30d: aged.filter(r => r.age_days > 30).length,
    oldest: aged[0] || null,
    oldest_unreplied: aged.slice(0, 5),
  };
}

/** Post cadence. posts=null/undefined means "not fetched" => state
 *  "unknown" (not "no posts"). posts=[] means fetched, none exist. */
export function postCadence(posts = null, { days = 7, now = Date.now() } = {}) {
  if (!Array.isArray(posts)) return {
    state: "unknown", period_days: days, in_period: null, previous_period: null,
    last_30d: null, last_post_at: null, days_since_last_post: null,
    posts_per_week: null, future_dated: null, unknown_date: null,
    note: "Posts not fetched — cadence unknown, not counted as no posts.",
  };
  const since = now - days * DAY;
  let inPeriod = 0, prevPeriod = 0, last30 = 0, future = 0, undated = 0, last = null;
  for (const p of posts) {
    const t = Date.parse(p?.createTime || p?.created_at || p?.publishedAt || p?.publish_at || "");
    if (!Number.isFinite(t)) { undated++; continue; }
    if (t > now) { future++; continue; }
    if (last === null || t > last) last = t;
    if (t >= since) inPeriod++;
    else if (t >= since - days * DAY) prevPeriod++;
    if (t >= now - 30 * DAY) last30++;
  }
  const daysSince = last === null ? null : Math.floor((now - last) / DAY);
  const state = inPeriod > 0 ? "active"
    : last === null ? "none" : daysSince <= 30 ? "due" : "stale";
  return {
    state, period_days: days, in_period: inPeriod, previous_period: prevPeriod,
    last_30d: last30,
    last_post_at: last === null ? null : new Date(last).toISOString(),
    days_since_last_post: daysSince,
    posts_per_week: round2(inPeriod / (days / 7)),
    future_dated: future, unknown_date: undated,
    note: state === "none" ? "Posts fetched; none found."
      : state === "stale" ? `No post in ${daysSince} days — profile looks inactive.`
      : state === "due" ? `Last post ${daysSince}d ago; none this period.`
      : "Posting within this period.",
  };
}

/** Completeness change between two locationCompleteness()/profileAudit()
 *  results. A field unknown last time and missing now is "newly known
 *  missing", not claimed as a regression; unknown now is never "resolved". */
export function completenessChanges(current = null, previous = null) {
  const cur = normalizeCompleteness(current);
  const prev = normalizeCompleteness(previous);
  if (!cur) return { state: "unknown", current: null, previous: prev,
    delta_score: null, newly_missing: [], newly_known_missing: [],
    resolved: [], still_missing: [],
    note: "Completeness not computed — unknown, not a failure." };
  if (!prev) return { state: "baseline", current: cur, previous: null,
    delta_score: null, newly_missing: [], newly_known_missing: [],
    resolved: [], still_missing: [...cur.missing_fields],
    note: "First completeness snapshot — baseline only, no delta yet." };
  const inPrevMissing = f => prev.missing_fields.includes(f);
  const inPrevUnknown = f => prev.unknown_fields.includes(f);
  return {
    state: "compared", current: cur, previous: prev,
    delta_score: cur.score !== null && prev.score !== null ? cur.score - prev.score : null,
    delta_coverage: cur.coverage !== null && prev.coverage !== null
      ? cur.coverage - prev.coverage : null,
    newly_missing: cur.missing_fields.filter(f => !inPrevMissing(f) && !inPrevUnknown(f)),
    newly_known_missing: cur.missing_fields.filter(f => inPrevUnknown(f)),
    resolved: prev.missing_fields.filter(f =>
      !cur.missing_fields.includes(f) && !cur.unknown_fields.includes(f)),
    still_missing: cur.missing_fields.filter(inPrevMissing),
    note: cur.unknown_fields.length
      ? `Unknown now (not fetched, not counted missing or resolved): ${cur.unknown_fields.join(", ")}.`
      : "All fields judged in both snapshots.",
  };
}

/** Deterministic, prioritised next actions from the v2 sections.
 *  Unknown data produces a "fetch/check" action, never a failure claim. */
export function weeklyNextActions({ summary, rating_delta, unreplied_aging,
  post_cadence, completeness_changes } = {}) {
  const cand = []; // [rank, id, action, reason]
  const aging = unreplied_aging || {}, posts = post_cadence || {},
    comp = completeness_changes || {}, delta = rating_delta || {};
  if ((summary?.lowStarUnreplied || 0) > 0)
    cand.push([10, "reply_low_star",
      `Reply to ${summary.lowStarUnreplied} low-star unreplied review(s) first (approval-gated drafts).`,
      aging.oldest && (aging.oldest.stars ?? 9) <= 3
        ? `Oldest unreplied is ${aging.oldest.age_days}d old.` : "Low-star silence hurts rating and trust."]);
  if ((aging.overdue_7d || 0) > 0 && !(summary?.lowStarUnreplied > 0))
    cand.push([20, "reply_overdue",
      `Clear ${aging.overdue_7d} unreplied review(s) older than 7 days.`,
      `Oldest is ${aging.oldest?.age_days ?? "?"}d old.`]);
  else if ((summary?.unreplied || 0) > 0 && !(summary?.lowStarUnreplied > 0))
    cand.push([40, "reply_unreplied",
      `Reply to ${summary.unreplied} unreplied review(s).`, "Every review answered within days."]);
  if (delta.direction === "down" && delta.delta <= -0.3 && (delta.current?.rated || 0) >= 3)
    cand.push([25, "investigate_rating_drop",
      "Read this period's low reviews for a repeat cause and fix it at source.",
      `Period average fell ${Math.abs(delta.delta)}★ vs previous period.`]);
  if (comp.newly_missing?.length)
    cand.push([30, "fix_newly_missing",
      `Restore newly missing profile field(s): ${comp.newly_missing.slice(0, 3).join(", ")}.`,
      "These were present in the previous snapshot."]);
  else if (comp.current?.missing_fields?.length)
    cand.push([45, "fix_profile_fields",
      `Complete missing profile field(s): ${comp.current.missing_fields.slice(0, 3).join(", ")}.`,
      `Completeness ${comp.current.score ?? "?"}/100.`]);
  if (posts.state === "stale" || posts.state === "none")
    cand.push([35, "publish_post",
      "Publish a Google post (offer/update/photo) this week.",
      posts.state === "none" ? "No posts found on the profile."
        : `No post in ${posts.days_since_last_post} days.`]);
  else if (posts.state === "due")
    cand.push([50, "publish_post", "Publish this period's Google post.",
      `Last post ${posts.days_since_last_post}d ago.`]);
  if (comp.state === "unknown")
    cand.push([60, "run_profile_audit",
      "Run a profile audit so completeness can be tracked week to week.",
      "Completeness is currently unknown, not failing."]);
  if (posts.state === "unknown")
    cand.push([65, "fetch_posts",
      "Fetch posts so cadence can be tracked week to week.",
      "Post cadence is currently unknown, not failing."]);
  if (!cand.length)
    cand.push([90, "maintain",
      "Maintain: reply to new reviews within 48h and keep the weekly post going.",
      "No gaps found in fetched data."]);
  return cand.sort((a, b) => a[0] - b[0]).slice(0, 5)
    .map(([, id, action, reason], i) => ({ priority: i + 1, id, action, reason }));
}

const fmtAvg = v => v === null || v === undefined ? "n/a" : `${v.toFixed(2)}★`;
const fmtDelta = d => d === null ? "unknown" : `${d >= 0 ? "+" : ""}${d.toFixed(2)}★`;

/** Weekly report v2. Back-compatible with v1 callers: same leading text
 *  lines and fields, plus `version: 2`, `sections`, `next_actions`,
 *  `email_subject`. New optional inputs: posts (null = not fetched),
 *  completeness/previousCompleteness (or audit/previousAudit),
 *  previousSummary (snapshot), sampleCapped. */
export function weeklyReport({ label = "Business", reviews = [], performance = null,
  keywords = [], days = 7, now = Date.now(), posts = null,
  completeness = null, previousCompleteness = null, audit = null,
  previousAudit = null, previousSummary = null, sampleCapped = false } = {}) {
  days = Number.isFinite(Number(days)) && Number(days) > 0
    ? Math.min(90, Math.max(1, Math.floor(Number(days)))) : 7;
  reviews = Array.isArray(reviews) ? reviews : [];
  keywords = Array.isArray(keywords) ? keywords : [];
  const since = now - days * DAY;
  const fresh = reviews.filter(r => { const t = timeOf(r);
    return t !== null && t >= since && t <= now; }); // future-dated are not "new"
  const summary = summaryOf(reviews);
  const freshSummary = summaryOf(fresh);
  const needsReply = reviews.filter(r => !repliedOf(r)).map(toCompact)
    .sort((a, b) => (a.stars ?? 9) - (b.stars ?? 9)).slice(0, 10);
  const sections = {
    rating_delta: ratingDelta(reviews, { days, now, previousSummary, sampleCapped }),
    unreplied_aging: unrepliedAging(reviews, { now }),
    response_time: responseStats(reviews.map(toCompact), { now, sampleCapped }),
    post_cadence: postCadence(posts, { days, now }),
    completeness_changes: completenessChanges(
      completeness ?? audit, previousCompleteness ?? previousAudit),
  };
  sections.next_actions = weeklyNextActions({ summary, ...sections });

  const m = performance?.metrics, p = performance?.previous_week;
  const lines = [
    `${label} — weekly Google profile report (${days} days)`,
    `Rating ${summary.averageRating}★ from ${summary.total} reviews · ${summary.unreplied} unreplied (${summary.lowStarUnreplied} low-star)`,
    `New this period: ${fresh.length} reviews${fresh.length ? `, avg ${freshSummary.averageRating}★` : ""}`,
  ];
  if (m) lines.push(`Impressions ${m.impressions}${p ? ` (${pct(m.impressions, p.impressions)})` : ""} · Calls ${m.call_clicks}${p ? ` (${pct(m.call_clicks, p.call_clicks)})` : ""} · Directions ${m.direction_requests}${p ? ` (${pct(m.direction_requests, p.direction_requests)})` : ""} · Website clicks ${m.website_clicks}${p ? ` (${pct(m.website_clicks, p.website_clicks)})` : ""}`);
  if (keywords.length) lines.push(`Top searches: ${keywords.slice(0, 5).map(k => `${k.keyword} (${k.impressions})`).join(", ")}`);
  if (needsReply.length) lines.push(`Needs reply first: ${needsReply.slice(0, 3).map(r => `${r.stars}★ ${r.reviewer || "customer"}`).join("; ")}`);

  const d = sections.rating_delta, aging = sections.unreplied_aging,
    cad = sections.post_cadence, comp = sections.completeness_changes;
  lines.push(d.delta === null
    ? `Rating delta: unknown — ${d.note}`
    : `Rating delta: ${fmtAvg(d.current.average_rating)} vs ${fmtAvg(d.previous.average_rating)} previous (${fmtDelta(d.delta)}, ${d.current.count} vs ${d.previous.count ?? "?"} reviews)${d.sample_capped ? " [fetched sample only]" : ""}`);
  lines.push(`Unreplied aging: ${aging.total_unreplied} unreplied — `
    + aging.buckets.map(b => `${b.label}: ${b.count}`).join(", ")
    + (aging.unknown_date ? `, undated: ${aging.unknown_date}` : "")
    + (aging.oldest ? `; oldest ${aging.oldest.age_days}d (${aging.oldest.stars ?? "?"}★ ${aging.oldest.reviewer || "customer"})` : ""));
  const resp = sections.response_time;
  lines.push(resp.measured_replies
    ? `Reply speed (all fetched reviews): median ${resp.median_response_hours}h, 90% within ${resp.p90_response_hours}h, ${resp.replied_within_24h_pct}% answered in 24h (${resp.measured_replies} measured replies${resp.unmeasured_replies ? `, ${resp.unmeasured_replies} unmeasured` : ""}; edited replies measure to latest edit)${resp.sample_capped ? " [fetched sample only]" : ""}.`
    : "Reply speed: not measured — no replies with usable timestamps in fetched reviews.");
  lines.push(cad.state === "unknown"
    ? "Posts: not fetched — cadence unknown, not counted as no posts."
    : cad.state === "none" ? "Posts: none found on the profile."
    : `Posts: ${cad.in_period} this period (${cad.posts_per_week}/week), last post ${cad.days_since_last_post}d ago — ${cad.state}.`);
  lines.push(comp.state === "unknown"
    ? "Completeness: not computed — unknown, not a failure."
    : comp.state === "baseline"
      ? `Completeness: ${comp.current.score ?? "?"}/100 (baseline, no previous snapshot)`
        + (comp.still_missing.length ? `; missing: ${comp.still_missing.join(", ")}` : "")
      : `Completeness: ${comp.current.score ?? "?"}/100 (was ${comp.previous.score ?? "?"}, `
        + `${comp.delta_score === null ? "delta unknown" : `${comp.delta_score >= 0 ? "+" : ""}${comp.delta_score} points`})`
        + (comp.newly_missing.length ? `; newly missing: ${comp.newly_missing.join(", ")}` : "")
        + (comp.resolved.length ? `; resolved: ${comp.resolved.join(", ")}` : "")
        + (comp.still_missing.length ? `; still missing: ${comp.still_missing.join(", ")}` : ""));
  lines.push("Next actions:");
  for (const a of sections.next_actions) lines.push(`${a.priority}. ${a.action}`);

  return { label, version: 2, period_days: days,
    generated_at: new Date(now).toISOString(), summary,
    new_reviews: { count: fresh.length, averageRating: freshSummary.averageRating,
      reviews: fresh.map(toCompact) },
    needs_reply: needsReply, performance: performance || null,
    keywords: keywords.slice(0, 10), sample_capped: !!sampleCapped,
    sections, next_actions: sections.next_actions,
    email_subject: lines[0], text: lines.join("\n") };
}
export const weeklyReportV2 = weeklyReport;

/** Channel rendering: email (subject+text), dashboard (text+JSON),
 *  mcp (text+JSON). WhatsApp is intentionally unsupported. */
export function formatWeeklyReport(report, channel = "mcp") {
  if (!report || typeof report !== "object" || typeof report.text !== "string")
    throw new TypeError("formatWeeklyReport needs a weeklyReport() result");
  const json = { label: report.label, version: report.version ?? 2,
    period_days: report.period_days, generated_at: report.generated_at,
    summary: report.summary, new_reviews: report.new_reviews,
    needs_reply: report.needs_reply, performance: report.performance,
    keywords: report.keywords, sample_capped: !!report.sample_capped,
    sections: report.sections, next_actions: report.next_actions };
  if (channel === "email")
    return { channel, subject: report.email_subject || report.text.split("\n")[0],
      text: report.text, json };
  if (channel === "dashboard" || channel === "mcp")
    return { channel, text: report.text, json };
  throw new RangeError(
    `unsupported channel "${channel}": use email, dashboard or mcp (WhatsApp is not supported)`);
}
