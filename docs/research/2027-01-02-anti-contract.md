# Anti-contract wedge — research slice (2027-01-02)

Question: what actually makes local businesses and agencies switch review
tools — features, or escaping the contract?

## Pricing reality (accessed 2027-01-02)

- Published mid-market, read from vendor pricing pages 31 Dec 2026:
  NiceJob Starter $95/mo, Pro $135/mo (AI replies Pro-only), no contract;
  GatherUp and Grade.us $99/mo for one location, $60/location for 2–10;
  BrightLocal Grow $49/mo annual for one location.
  Source: https://promptworkhq.com/blog/review-management-software-pricing-december-2026-gatherup-grade-us-nicejob-brightlocal-birdeye-podium/
  NiceJob's own page confirms $95/$135 and no long-term contract:
  https://get.nicejob.com/pricing
- Localo prices by profile band, not per location: Single Business $39/mo,
  Pro 10 $69/mo for 2–10 profiles (read 28 Dec 2026).
  Source: https://reviewtactic.com/resources/review-software-pricing/
- ReviewTrackers: $89/location/mo for 1–9 locations, falling with volume,
  paid annually (read Nov–Dec 2026).
  Source: https://reputemap.com/reviewtrackers-pricing
- Birdeye/Podium do not publish prices; secondary comparisons report
  roughly $299–449 and $399–599 per location/month with annual contracts
  and paid add-ons. **Reported, not vendor-published — never quote these
  as list prices.**
  Sources: https://runonbackbone.com/playbooks/birdeye-vs-podium/ ·
  https://softwarepriceledger.com/articles/podium-vs-birdeye/

At $60–99/location, ten agency clients cost $600–990/mo before add-ons.
Band pricing (Localo) exists precisely because per-location multiplication
kills agency margin. OpenGBiz already prices by band with regional PPP
bands (`src/pricing.mjs`); keep it that way.

## Pain is contract, not features

- G2's Podium summary (Nov 2026, 2,159 reviews): high/opaque pricing,
  surprise add-on billing, difficult cancellation, auto-renewals, support
  drop after onboarding. https://www.g2.com/products/podium/reviews
- Birdeye: G2 4.7/5 vs Trustpilot 3.1/5 (pulled 6 Nov 2026) — the split is
  product versus billing/cancellation; AI replies called repetitive.
  Source: https://tradeadwatch.com/compare/podium-vs-birdeye
- Demand side, BrightLocal Local Consumer Review Survey 2026 (1,002 US
  adults, published 11 Feb 2026, via secondary summary): 89% expect owners
  to respond to reviews, 50% are put off by generic/templated replies,
  19% expect a same-day reply.
  Source: https://sidekickdigital.com/blog/what-brightlocals-2026-local-consumer-review-survey-means-for-your-business
- Google Gemini now drafts replies free inside Business Profile (since
  10 June 2026) — but only for owners/managers of one verified profile.
  Agencies and multi-location operators are the excluded segment.
  Source: https://reputemap.com/gemini-google-business-profile
- Approval-gated AI replies are **not unique**: NiceJob Pro, GatherUp,
  SEOmatic and Sprites all ship approval queues. Never claim first/only.
  Sources: https://get.nicejob.com/product/ai-review-replies ·
  https://seomatic.ai/mcp/google-business-profile

## Verdict: keep anti-contract, make exit provable

Kill: "first/only approval-gated AI" claims, per-location agency pricing,
single-location AI-reply hero (Gemini does it free), AI-visibility
guarantees, Product Hunt-first launch.

Keep: published band pricing, no contract, cancel any time — and now a
**one-click exit bundle** (v2.26.0) so "no lock-in" is a file the customer
can download, checksum-verify and re-import, not a slogan. That answers
a leading documented complaint (cancellation/lock-in) with an artefact
none of the incumbents above document in the pages checked: settings + templates + rules + workflow notes
+ client list + aggregate snapshots, SHA-256 manifest, secret fields
refused on verify, revoke/delete checklist inside the file.

Next ranked: (1) white-label client approval/report link for agencies;
(2) free paste-a-review draft demo feeding the WhatsApp lead funnel;
(3) MCP Registry → Glama distribution, Show HN before Product Hunt.
Unverified and not to publish as fact: Birdeye/Podium exact prices and
contract terms, Reddit anecdotes, any AI-search ranking weight for replies.
