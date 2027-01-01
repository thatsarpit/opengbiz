# Research: white-label client report link (2027-01-02)

Question: is a white-label client report/portal link a wedge for agency
sales, and in what shape? Method: web research 2027-01-02; competitor
pricing below is largely secondary (rival comparison pages reading vendor
pages Oct–Dec 2026) because several vendors publish no prices. Exact
competitor figures are **not** landing-page material without a fresh
vendor-page check.

## Findings

**White-label reporting is table stakes; packaging is the gap.**
Vendasta (brandable client portal + snapshot reports; full white-label
from its Professional tier, cited at a $499/mo minimum with a 1-year
contract), Birdeye (reseller white/co-brand, quote-only, no public
pricing), GatherUp and Grade.us (white-labelled reports/dashboards;
dashboard logo as a cited $440/yr premium add-on, agency tier
quote-only), Merchynt/Paige (white-label included at a cited
$99/profile/mo), DashClicks (white-label dashboard, flat cited
$199/mo platform) all offer it. Podium is the outlier with no true
white-label found. Sources: vendor and comparison pages incl.
[Merchynt white-label](https://www.merchynt.com/white-label-ai-local-seo-software-for-agencies),
[Vendasta pricing breakdowns](https://webnewbiz.com/vendasta-pricing-for-agencies),
[Birdeye pricing analysis](https://localith.ai/blog/birdeye-pricing/),
[Grade.us pricing](https://reputemap.com/grade-us-pricing),
[DashClicks pricing](https://seodata.ai/blog/dashclicks-pricing-for-agencies).

**Reporting burden and retention.** Vendor-sponsored agency surveys
(AgencyAnalytics 2024/2026, via
[Vendasta's reporting roundup](https://www.vendasta.com/blog/automated-client-reporting/))
put manual reporting at roughly 2.5–5 hours per client report, monthly
as the norm (69%), and link perceived value to retention (32% cite
"lack of perceived value over time" as a top churn reason; CallRail
2026 correlation between reporting and client longevity). Directional,
not neutral — do not quote as independent fact. Practitioner guidance
converges on one page, three headline numbers, work done, next steps;
long data dumps get skimmed. Portal password friction pushing clients
back to WhatsApp/email is anecdotal, not surveyed.

**Share-link risk is real.** A report link is a bearer credential: it
leaks via forwarding, group chats, history and scanners, with no
identity or attribution
([anyone-with-the-link analysis](https://safeguard.sh/resources/blog/anyone-with-the-link-is-not-an-access-control),
[anyone-link exposure risk](https://reclaim.security/blog/the-anyone-with-the-link-risk/)).
Expiry bounds how long a leaked link is worth anything; it does not
prevent leakage. Minimum controls: high-entropy signed token, expiry
on by default, one-click revoke/rotate, single-client read-only scope,
`noindex` + `no-referrer`, rate limiting, access logging surfaced to
the agency, and an explicit "anyone with this link can view" warning.
Aggregate-only content removes the reviewer-PII dossier class entirely.

## Verdict: keep, as packaging wedge — implemented in v2.29.0 (gated)

Not feature novelty: 6 of 7 competitors have white-label reporting.
The differentiators are the combination they gate or omit: no-login
expiring link (vs forgotten portal passwords), white-label included on
Agency (vs contract minimums / logo add-ons / quote-only tiers — while
honestly noting Merchynt and DashClicks also include it), and
aggregate-only proof-of-work (rating trend, new reviews, replies sent,
approvals cleared) that is safe to forward.

Kill conditions, adopted as launch gates: if it becomes a full client
portal (login, per-reviewer data, settings) it loses the wedge; real
per-client links do not ship until per-link revocation and access audit
exist. v2.29.0 therefore ships the sanitiser, token binding, renderer
and a fictional public sample at `/client-report/`; issuing real links
waits for hosted tenancy + revoke/audit.

Attention hooks (honest forms only): "Your client never creates a
password. One expiring link, your brand, the month's proof." and
"White label included on Agency. No quote, no logo add-on." No
first/only claims; no competitor prices on the landing page.

Next ranked: (1) per-link revoke + access audit design alongside
tenancy; (2) /try/ examples by star rating; (3) MCP Registry submission
(gated on registry/account steps).
