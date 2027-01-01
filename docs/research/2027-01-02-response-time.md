# Research: review response time / reply SLA — 2027-01-02

Accessed 2027-01-02. Verdict: **KEEP** — ageing buckets exact and
actionable; median response time valuable with a timestamp caveat.
Shipped in v2.31.0 (`responseStats`, dashboard card, weekly-report
`response_time` section).

## Consumer expectations (primary)
BrightLocal Local Consumer Review Survey 2026 (published 2026-02-11,
updated 2026-10-21; 1,002 US adults):
https://www.brightlocal.com/research/local-consumer-review-survey/
- 89% expect business owners to respond to reviews.
- 19% expect a same-day response (6% in 2025); 32% by the following
  day; 81% within a week.
- 80% likely to use a business that responds to all reviews; 42%
  unlikely to use one that never replies; 50% put off by generic replies.
Caveats: US stated-preference survey, not India/global behaviour.
Whether 19/32/81 are cumulative or buckets is unclear in the primary
wording — do NOT claim "51% within 24 hours". No 3-day figure exists in
the 2026 primary source; older secondary 3-day claims are unverifiable
and unused.

## Competitors (response-time analytics)
- Birdeye: explicit Response Time / Distribution / Rate report groups
  (primary, help centre:
  https://support.birdeye.com/en/articles/12654620-a-comprehensive-guide-to-birdeye-dashboards-in-reports);
  tier/pricing custom, unverifiable.
- Reviewshake: "reply rate and time" only in the Done-For-You monthly
  report ($249/location/mo vendor-stated; https://reviewshake.com/done-for-you);
  self-serve reporting is rating/funnel/sentiment/trends.
- GatherUp: response *rate* in Business Report, awaiting-reply tile
  (30 days); no median response-time/SLA ageing found (vendor changelog/help).
- Podium, NiceJob, Grade.us: no primary evidence of review
  response-time/SLA analytics found (absence = not found, not proof).
Read: response rate is table stakes; response-time distribution is
enterprise/done-for-you territory. Median + ageing in a free dashboard
is the wedge.

## Google API constraint (primary)
`reviewReply` has `comment`, `updateTime`, `reviewReplyState`,
`policyViolation` — no `createTime`
(https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews).
`updateTime` is when the reply was last modified, so historical
response time (`reviewReply.updateTime - review.createTime`) overstates
first response for edited replies: an upper bound, labelled as such in
UI/report. Unreplied ageing (`now - createTime`) is exact. Future work:
stamp our own `first_reply_at` when posting via OpenGBiz so the median
becomes exact for product-posted replies; treat PENDING-moderation
replies distinctly.

## Ranking claims — killed
Google (primary, https://support.google.com/business/answer/7091):
local ranking = relevance/distance/prominence; "more reviews and
positive ratings" help prominence; replies "help your business stand
out" — no ranking claim for replies or reply speed. Whitespark 2026
(expert opinion): owner responses rank 122/187 for Local Pack, 17th
for conversion. Speed is a customer-expectation/operations story, not
SEO. Landing may use the attributed BrightLocal figures above; never
"reply faster to rank higher", spend-lift, or ranking-weight claims.
