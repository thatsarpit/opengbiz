// Benchmark SEO pages (spec: docs/research/2027-01-02-benchmark-seo-spec.md).
// Honesty rules enforced here: every figure carries n + source + geography,
// studies are never averaged into one "industry rate", nothing is presented
// as OpenGBiz or India data, and no rating/ranking outcome is promised.
// Tier-A cited studies only in v1 — there is no lawful source for
// city x industry reply-rate pages at scale (GBP API = authorised listings
// only, Places API has no owner-reply field, Maps scraping is prohibited).
import { APP_NAME, VERSION, waLink } from "./config.mjs";
import { siteOrigin } from "./legal.mjs";

export const BENCHMARK_UPDATED = "2 January 2027";

// Tier-A cited synthesis. `rate` = share of examined reviews/listings with a
// public owner reply, exactly as each study reported it; definitions differ
// per study, which is why they are shown side by side, never merged.
export const BENCHMARK_STUDIES = Object.freeze([
  Object.freeze({ id: "reputemap-2026", source: "ReputeMap", date: "December 2026",
    geography: "Restaurant listings (study sample)", n: 11833, unit: "listings",
    rate: 0.343, zeroReplyShare: 0.53,
    note: "53.0% of listings replied to none of their visible reviews." }),
  Object.freeze({ id: "bloom-2026", source: "Bloom", date: "2026",
    geography: "Reviews (study sample)", n: 111889, unit: "reviews",
    rate: 0.272, zeroReplyShare: null,
    note: "Owner replies on 27.2% of examined reviews." }),
  Object.freeze({ id: "reputo-2026", source: "Reputo", date: "2026",
    geography: "EU venues (737 venues)", n: 9802, unit: "reviews",
    rate: 0.295, zeroReplyShare: null,
    note: "Owner replies on 29.5% of examined reviews across 737 EU venues." }),
]);

/** Wilson score interval for a proportion. Returns null for invalid input. */
export function wilsonCi(rate, n, z = 1.96) {
  if (!Number.isFinite(rate) || rate < 0 || rate > 1 ||
      !Number.isFinite(n) || n <= 0) return null;
  const d = 1 + (z * z) / n;
  const centre = (rate + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((rate * (1 - rate)) / n + (z * z) / (4 * n * n))) / d;
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half),
    widthPp: (Math.min(1, centre + half) - Math.max(0, centre - half)) * 100 };
}

const pct = r => `${(r * 100).toFixed(1)}%`;

/**
 * Programmatic publish gate for any future benchmark cell (spec P0).
 * All must pass or the cell is not published (or ships noindex/directional).
 */
export function benchmarkPublishGate(cell = {}) {
  const reasons = [];
  if (!(cell.businesses >= 50)) reasons.push("businesses_below_50");
  if (!(cell.reviews >= 500)) reasons.push("reviews_below_500");
  const ci = wilsonCi(cell.rate, cell.reviews);
  if (!ci) reasons.push("rate_or_n_missing");
  else if (ci.widthPp > 15) reasons.push("ci_too_wide_directional_only");
  if (!(cell.dataAgeDays <= 180)) reasons.push("data_stale_over_180_days");
  if (!(cell.uniqueShare >= 0.6)) reasons.push("unique_content_below_60pct");
  if (!(cell.analysisWords >= 300)) reasons.push("analysis_below_300_words");
  if (!cell.editorSignOff) reasons.push("no_editor_sign_off");
  if (!cell.sourceId) reasons.push("no_traceable_source");
  return { publish: reasons.length === 0, reasons,
    noindex: reasons.includes("ci_too_wide_directional_only") ||
      (cell.dataAgeDays > 270) };
}

const esc = s => String(s).replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function shell({ title, description, path, origin, body, jsonLd }) {
  const base = siteOrigin(origin);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — ${APP_NAME}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${base}${path}">
<meta name="robots" content="index,follow">
<meta property="og:title" content="${esc(title)} — ${APP_NAME}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="article"><meta property="og:url" content="${base}${path}">
<meta name="theme-color" content="#09090b">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#09090b;--muted:#52525b;--card:#fff;--border:#e4e4e7;--soft:#f4f4f5}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#111113;--border:#27272a;--soft:#18181b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.65;-webkit-font-smoothing:antialiased}
a{color:inherit;text-underline-offset:3px}.wrap{max-width:820px;margin:0 auto;padding:0 20px}
header{border-bottom:1px solid var(--border)}.bar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 0;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:10px;font-weight:750;letter-spacing:-.02em;text-decoration:none;font-size:18px}
.mark{width:32px;height:32px;border-radius:9px;background:var(--fg);color:var(--bg);display:grid;place-items:center;font-weight:800}
nav{display:flex;gap:16px;font-size:14.5px}nav a{color:var(--muted);text-decoration:none;padding:8px 2px}nav a:hover{color:var(--fg)}
main{padding:44px 0 20px}h1{font-size:clamp(30px,5vw,42px);letter-spacing:-.032em;line-height:1.1;margin:0 0 10px}
.updated{color:var(--muted);margin:0 0 28px}h2{font-size:20px;letter-spacing:-.018em;margin:34px 0 8px}
p,li{color:var(--muted)}p{margin:0 0 12px}ul{margin:0 0 14px;padding-left:22px;display:grid;gap:6px}
strong{color:var(--fg)}.answer{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px 20px;margin:20px 0}
.answer p:last-child{margin-bottom:0}
table{width:100%;border-collapse:collapse;margin:16px 0;font-size:14.5px}
th,td{text-align:left;padding:10px;border-bottom:1px solid var(--border);vertical-align:top}
th{color:var(--fg)}td{color:var(--muted)}td strong{color:var(--fg)}
.bar-row{display:grid;grid-template-columns:130px 1fr 64px;gap:10px;align-items:center;margin:8px 0;font-size:14px;color:var(--muted)}
.track{background:var(--soft);border:1px solid var(--border);border-radius:999px;height:14px;overflow:hidden}
.fill{background:var(--fg);height:100%}
.cta{display:inline-block;background:var(--fg);color:var(--bg);padding:12px 18px;border-radius:12px;text-decoration:none;font-weight:650;margin:8px 8px 8px 0}
.cta.alt{background:transparent;color:var(--fg);border:1px solid var(--border)}
footer{border-top:1px solid var(--border);margin-top:44px;padding:26px 0 48px;color:var(--muted);font-size:14px}
:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}
@media(max-width:640px){nav{gap:12px;font-size:14px}main{padding-top:32px}.bar-row{grid-template-columns:96px 1fr 56px}}
</style></head><body>
<header><div class="wrap bar"><a class="logo" href="/"><span class="mark" aria-hidden="true">G</span>${APP_NAME}</a>
<nav aria-label="Primary"><a href="/">Home</a><a href="/benchmarks/">Benchmarks</a><a href="/#pricing">Pricing</a><a href="/dashboard">Demo</a><a href="/docs">Docs</a></nav></div></header>
<main class="wrap">
${body}
</main>
<footer><div class="wrap">${APP_NAME} v${VERSION} · Approval-first Google Business Profile management. AI drafts, a human approves the exact text. $0 self-host (MIT), hosted from $12/month. Nothing posts without approval. Not affiliated with Google.
<br><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/benchmarks/methodology/">Methodology</a> · <a href="https://github.com/thatsarpit/opengbiz">GitHub</a></div></footer>
</body></html>`;
}

const crumbs = (base, items) => ({ "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem",
    position: i + 1, name, item: `${base}${path}` })) });

const cta = `<p><a class="cta" href="${waLink("Hi, I want a free reply-gap check for my Google profile.")}">Get a free reply-gap check</a><a class="cta alt" href="/start">Start with ${APP_NAME}</a></p>
<p>Free check: your last 20 Google reviews vs up to 3 competitors you name, counted manually from public listings, dated, no reviewer data stored. Rating improvement is a goal, never a guarantee.</p>`;

export function benchmarksHubHtml(origin) {
  const base = siteOrigin(origin);
  return shell({ origin, path: "/benchmarks/",
    title: "Google review reply-rate benchmarks",
    description: "How often businesses actually reply to Google reviews — cited studies with sample sizes, methodology, and an approval-first fix. No fake or gated reviews.",
    jsonLd: crumbs(base, [["Home", "/"], ["Benchmarks", "/benchmarks/"]]),
    body: `<h1>Google review reply-rate benchmarks</h1>
<p class="updated">Updated ${BENCHMARK_UPDATED} · Cited studies only, every figure with its sample size</p>
<div class="answer"><p><strong>Short answer:</strong> across three independent 2026 studies, only about <strong>27–34%</strong> of examined Google reviews or listings had a public owner reply — and in the restaurant sample, <strong>53.0%</strong> of listings replied to none at all. Replying consistently already puts a business ahead of most of its market.</p></div>
<h2>Pages</h2>
<ul>
<li><a href="/benchmarks/google-review-reply-rate/"><strong>Google review reply rate — 2027 benchmark</strong></a>: the three studies side by side, with confidence intervals and what to do about the gap.</li>
<li><a href="/benchmarks/methodology/"><strong>Methodology</strong></a>: definitions, data sources we will and will not use, and the publish gates every future page must pass.</li>
</ul>
<h2>Why this exists</h2>
<p>Most local businesses do not have a review problem; they have a reply problem. Reviews keep arriving, nobody owns the queue, and the profile quietly looks abandoned. ${APP_NAME} is built for exactly that queue: AI drafts the reply, a human approves the exact text, nothing posts without approval. Self-hosting is $0 (MIT); hosted starts at $12/month.</p>
${cta}` });
}

export function replyRateBenchmarkHtml(origin) {
  const base = siteOrigin(origin);
  const rows = BENCHMARK_STUDIES.map(s => {
    const ci = wilsonCi(s.rate, s.n);
    return `<tr><td><strong>${esc(s.source)}</strong><br>${esc(s.date)}</td>
<td>${esc(s.geography)}</td><td>${s.n.toLocaleString("en-US")} ${esc(s.unit)}</td>
<td><strong>${pct(s.rate)}</strong><br>95% CI ${pct(ci.low)}–${pct(ci.high)}</td>
<td>${esc(s.note)}</td></tr>`;
  }).join("\n");
  const bars = BENCHMARK_STUDIES.map(s =>
    `<div class="bar-row"><span>${esc(s.source)}</span><span class="track"><span class="fill" style="display:block;width:${(s.rate * 100).toFixed(1)}%"></span></span><span>${pct(s.rate)}</span></div>`).join("\n");
  return shell({ origin, path: "/benchmarks/google-review-reply-rate/",
    title: "Google review reply rate — 2027 benchmark",
    description: "Only 27–34% of examined Google reviews/listings had an owner reply across three 2026 studies (n=11,833 to 111,889). Cited data, confidence intervals, methodology.",
    jsonLd: { "@context": "https://schema.org", "@graph": [
      crumbs(base, [["Home", "/"], ["Benchmarks", "/benchmarks/"],
        ["Google review reply rate", "/benchmarks/google-review-reply-rate/"]]),
      { "@type": "Article", headline: "Google review reply rate — 2027 benchmark",
        dateModified: "2027-01-02", author: { "@type": "Organization", name: APP_NAME } }] },
    body: `<h1>Google review reply rate — 2027 benchmark</h1>
<p class="updated">Updated ${BENCHMARK_UPDATED} · Three cited studies, shown side by side — never averaged</p>
<div class="answer"><p><strong>Answer:</strong> owner replies are the exception, not the norm. ReputeMap found replies on <strong>34.3%</strong> of 11,833 restaurant listings (53.0% replied to none); Bloom found <strong>27.2%</strong> of 111,889 reviews answered; Reputo found <strong>29.5%</strong> across 9,802 reviews at 737 EU venues. Definitions differ per study, so there is no single "industry rate" — the honest range is roughly one in three, or fewer.</p></div>
<h2>The studies</h2>
${bars}
<table><thead><tr><th>Source</th><th>Sample</th><th>n</th><th>Reply rate</th><th>Notes</th></tr></thead>
<tbody>${rows}</tbody></table>
<p>Confidence intervals are Wilson 95% intervals computed from each study's reported rate and n. These are external studies with their own geographies and definitions — not ${APP_NAME} data, and not India data. See <a href="/benchmarks/methodology/">methodology</a> for definitions and limits.</p>
<h2>What the gap means for a local business</h2>
<ul>
<li><strong>The queue is the product.</strong> If most competitors reply to nothing, a profile where every review gets a considered reply within days looks alive by comparison — no tricks needed.</li>
<li><strong>4-star reviews are the rescue queue.</strong> Happy-but-not-delighted customers are the most ignored and the most recoverable; a specific, human reply is often the difference between a repeat visit and a shrug.</li>
<li><strong>Same ask for everyone.</strong> Ask every customer for an honest review the same way. No star-gating, no incentives, no filtering unhappy customers away from Google — that breaks Google and FTC rules and we will not build it.</li>
<li><strong>Approval before posting.</strong> AI can draft at scale; a human approves the exact text. That is the whole ${APP_NAME} model: $0 self-host (MIT), hosted from $12/month, nothing posts without approval.</li>
</ul>
<h2>Check your own gap</h2>
${cta}` });
}

export function benchmarkMethodologyHtml(origin) {
  const base = siteOrigin(origin);
  return shell({ origin, path: "/benchmarks/methodology/",
    title: "Benchmark methodology",
    description: "How OpenGBiz defines reply rate, which data sources are allowed, and the publish gates every benchmark page must pass. No scraping, no invented figures.",
    jsonLd: crumbs(base, [["Home", "/"], ["Benchmarks", "/benchmarks/"],
      ["Methodology", "/benchmarks/methodology/"]]),
    body: `<h1>Benchmark methodology</h1>
<p class="updated">Updated ${BENCHMARK_UPDATED}</p>
<h2>Definitions</h2>
<p><strong>Reply rate</strong> = reviews with a public owner reply ÷ reviews examined, always shown with its denominator and window (for example "latest 20" or "last 90 days"). <strong>Zero-reply share</strong> — listings that replied to none of the examined reviews — is reported alongside where a source provides it. Star-band breakdowns are only published where the band has n ≥ 30. Every figure shows n, dates, geography and a Wilson 95% confidence interval. No figure without n.</p>
<h2>Data sources: allowed and refused</h2>
<ul>
<li><strong>Cited external studies</strong> — quoted with sample, date and geography, never averaged into one rate, never presented as our data.</li>
<li><strong>Manual public observation</strong> — a human opens a public listing and counts. No scraping, no reviewer personal data stored, date and Place ID recorded.</li>
<li><strong>Licensed datasets</strong> — only where the licence expressly permits publishing derived aggregates.</li>
<li><strong>Refused:</strong> Google Business Profile API data from connected clients is never used for public benchmarks; Places API data (no owner-reply field, caching restricted) and Maps scraping are not lawful sources for this.</li>
</ul>
<h2>Publish gates for future pages</h2>
<p>Industry or city pages are only published when a cell has at least 50 businesses and 500 reviews, a headline confidence interval no wider than 15 percentage points, data under 180 days old, at least 60% unique content with 300+ words of cell-specific human analysis, a traceable source for every statistic, and recorded human editor sign-off. Pages that stop earning impressions are pruned, not multiplied.</p>
<h2>Corrections</h2>
<p>Found an error in a figure or citation? Email us via the <a href="/start">start page</a> and we will correct it with a dated note. Rating improvement is a goal, never a guarantee; we do not sell fake, gated or suppressed reviews.</p>
${cta}` });
}

export const BENCHMARK_PATHS = Object.freeze([
  "/benchmarks/", "/benchmarks/google-review-reply-rate/", "/benchmarks/methodology/",
]);

export function benchmarkHtml(path, origin) {
  if (path === "/benchmarks/") return benchmarksHubHtml(origin);
  if (path === "/benchmarks/google-review-reply-rate/") return replyRateBenchmarkHtml(origin);
  if (path === "/benchmarks/methodology/") return benchmarkMethodologyHtml(origin);
  return null;
}
