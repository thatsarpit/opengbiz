# OpenGBiz benchmark pages — SEO spec (P0)

Date: 2027-01-02. Positioning on every page: approval-first agent layer —
"AI drafts, a human approves the exact text. $0 self-host (MIT), hosted
from $12/month. Nothing posts without approval." No fake/gated/suppressed
reviews, no rating/ranking guarantees, ever.

**Two blockers before building CTAs:** (1) landing copy advertising
hosted MCP access conflicts with the legal finding that hosted
multi-tenant MCP via our Google project is likely prohibited — hosted
copy must say dashboard + approvals until Google answers in writing;
(2) there is no lawful data source for city×industry reply-rate pages at
scale (GBP API = authorised listings only, ≤30-day storage, no
aggregation; Places API ≤5 reviews, no owner-reply field, no caching;
Maps scraping prohibited). Benchmark v1 = cited studies + small manual
public sample + methodology transparency.

## Honest data sources

| Tier | Source | Limits |
|---|---|---|
| A | Cited external studies (BrightLocal LCRS 2026 n=1,002; ReputeMap Dec 2026, 11,833 restaurant listings, 34.3% reply rate, 53.0% replied to none; Bloom 111,889 reviews, 27.2%; Reputo 9,802 reviews/737 EU venues, 29.5%) | Quote with sample/date/geography/link; never average into one "industry rate", never present as OpenGBiz or India data |
| B | Manual public observation (human opens public Maps listing, counts only) | No scraping, no reviewer PII stored, record date + Place ID + observer |
| C | Licensed dataset | Only if licence expressly permits publishing derived aggregates |
| D | Own connected-client GBP API data | Internal only, never public benchmarks absent written Google clarification + client consent |

## Definitions (identical everywhere, linked to methodology)

Reply rate = reviews with public owner reply ÷ reviews examined, always
with denominator/window ("latest 20" or "last 90 days"). Zero-reply
share reported alongside. Star bands only where band n ≥ 30. Every
figure shows n, dates, geography, source tier, Wilson 95% CI. No figure
without n.

## Page set (P0 = 5 pages, not 500)

`/benchmarks/` hub, `/benchmarks/google-review-reply-rate/` flagship
cited synthesis, `/benchmarks/methodology/`, industry spokes only where
gates pass (restaurants, dentists/clinics, salons first),
`/tools/reply-gap-audit/` lead magnet (reports tokenised + noindex).
City×industry is P1, per-cell through gates. No keyword-reservation pages.

## Programmatic publish gates (all must pass)

- ≥50 businesses AND ≥500 reviews per cell; star band n ≥ 30 or suppressed
- Headline CI width ≤15pp else "directional, small sample" + noindex
- Data ≤180 days; stale banner at 180, noindex at 270 if unrefreshed
- ≥60% unique measured by 5-word shingle overlap vs nearest sibling
  (boilerplate stripped); ≥300 words cell-specific human analysis +
  ≥1 cell-specific chart/table; numbers alone cannot satisfy uniqueness
- Human editor sign-off recorded; every stat traceable to source id or
  build fails; no named-and-shamed competitor without dated public source

This is the scaled-content-abuse line: pages whose primary purpose is
ranking with little unique value are spam regardless of authorship.

## Template, schema, linking

H1 "<Industry> Google review reply rate — <year> benchmark", ≤60-word
answer box, star-band chart with CI, cell-specific analysis, comparison
table with methods caveat, approval-first playbook (4★ rescue, same-ask
requests, PHI/PII warnings), audit CTA, methodology + sources +
corrections. BreadcrumbList + Organization/WebSite; Article on flagship;
Dataset markup is documentation, not a ranking play; **no
aggregateRating until genuine visible reviews exist**. Canonical on
`opengbiz.arpitbajpai.io` (fix sitemap/robots emitting `gbp.` host);
sitemap lists only gate-passing pages; hub→spokes, ≤3 sibling links by
data similarity, descriptive anchors, server-rendered tables, no-JS works.

## Lead magnet: competitor reply-gap audit

"Your last 20 Google reviews vs 3 competitors you name." User-supplied
Maps URLs, manual Tier-B observation, reply rate/star-band gaps/theme
summaries without reviewer PII, dated sources, approval-first fix,
honest turnaround, tokenised noindex report, data deleted after 90 days,
one follow-up then stop. No bought lists, no GBP-API competitor data,
no gating/incentive advice, rating improvement is a goal never a guarantee.

## Governance

Quarterly Tier-B refresh, public corrections log, counts-only dataset
versioned in repo, monthly Search Console review, prune/noindex cells
with no impressions after 2 quarters instead of multiplying pages.
