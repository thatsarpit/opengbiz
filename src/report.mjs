// Weekly report generator — plain text + structured data.
// Returned as text + structured data via MCP/dashboard; no built-in
// email/WhatsApp sender — delivery is up to the operator.
import { summarizeReviews, compactReview } from "./gbp.mjs";
const pct = (a, b) => (b ? `${a >= b ? "+" : ""}${Math.round(((a - b) / b) * 100)}%` : "n/a");
export function weeklyReport({ label = "Business", reviews = [], performance = null, keywords = [], days = 7, now = Date.now() } = {}) {
  days = Number.isFinite(Number(days)) && Number(days) > 0
    ? Math.min(90, Math.max(1, Math.floor(Number(days)))) : 7;
  const since = now - days * 864e5;
  const fresh = reviews.filter(r => { const t = Date.parse(r.createTime || r.created_at || 0);
    return t >= since && t <= now; }); // future-dated reviews are not "new this period"
  const summary = summarizeReviews(reviews);
  const freshSummary = summarizeReviews(fresh);
  const needsReply = reviews.filter(r => !r.reviewReply).map(compactReview)
    .sort((a, b) => (a.stars ?? 9) - (b.stars ?? 9)).slice(0, 10);
  const m = performance?.metrics, p = performance?.previous_week;
  const lines = [
    `${label} — weekly Google profile report (${days} days)`,
    `Rating ${summary.averageRating}★ from ${summary.total} reviews · ${summary.unreplied} unreplied (${summary.lowStarUnreplied} low-star)`,
    `New this period: ${fresh.length} reviews${fresh.length ? `, avg ${freshSummary.averageRating}★` : ""}`,
  ];
  if (m) lines.push(`Impressions ${m.impressions}${p ? ` (${pct(m.impressions, p.impressions)})` : ""} · Calls ${m.call_clicks}${p ? ` (${pct(m.call_clicks, p.call_clicks)})` : ""} · Directions ${m.direction_requests}${p ? ` (${pct(m.direction_requests, p.direction_requests)})` : ""} · Website clicks ${m.website_clicks}${p ? ` (${pct(m.website_clicks, p.website_clicks)})` : ""}`);
  if (keywords.length) lines.push(`Top searches: ${keywords.slice(0, 5).map(k => `${k.keyword} (${k.impressions})`).join(", ")}`);
  if (needsReply.length) lines.push(`Needs reply first: ${needsReply.slice(0, 3).map(r => `${r.stars}★ ${r.reviewer || "customer"}`).join("; ")}`);
  return { label, period_days: days, generated_at: new Date(now).toISOString(), summary,
    new_reviews: { count: fresh.length, averageRating: freshSummary.averageRating, reviews: fresh.map(compactReview) },
    needs_reply: needsReply, performance: performance || null, keywords: keywords.slice(0, 10),
    text: lines.join("\n") };
}
