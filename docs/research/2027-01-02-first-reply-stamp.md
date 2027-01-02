# First-reply stamp — why OpenGBiz records its own reply time

Accessed 2027-01-02. Shipped in v2.33.0 (`src/reply-stamps.mjs`, draft
schema `migrations-draft/0014_reply_stamps.sql`, `measured_by_source` in
`responseStats`). Labels: **Verified** = stated in the cited source;
**Inferred** = OpenGBiz design judgement derived from those facts.

## What Google exposes

- **Verified:** In both the v4 resource and the newer v1alpha Reviews
  API, a `Review` has `createTime` and `updateTime`; its nested
  `ReviewReply` has `comment`, `updateTime`, `reviewReplyState` and
  optionally `policyViolation` (v1alpha adds the reply `name`).
  **Neither documents a `createTime` for the reply.**
  [Google v4 Review resource](https://developers.google.com/my-business/reference/rest/v4/accounts.locations.reviews);
  [Google v1alpha Review resource](https://developers.google.com/my-business/reference/reviews/rest/v1alpha/locations.reviews)
- **Verified:** `reviewReply.updateTime` is output-only and means "when
  the reply was last modified", not when it was first created (same
  sources).
- **Verified:** The same `updateReply` operation creates a reply if none
  exists and replaces/edits it if one does, returning the new comment
  and `updateTime` — so an edit moves the only reply timestamp Google
  exposes and the first-reply time is unrecoverable from Google
  afterwards.
  [Google Reviews API guide](https://developers.google.com/my-business/content/reviews-api)
- **Verified:** A submitted reply also has a moderation state
  (`PENDING`/`APPROVED`/`REJECTED`) read back separately, so submission
  and public approval can be different moments (same guide).
- **Verified:** `deleteReply` deletes the owner's reply; no deleted-reply
  history or original creation time is exposed (same sources).

**Implication:** `reviewReply.updateTime − review.createTime` is a true
first-response duration only if the reply was never edited. For a
pre-existing reply, nobody can tell from Google whether `updateTime` is
its creation or a later edit. That was the v2.31.0 caveat; v2.33.0
removes it for replies OpenGBiz itself posts.

## Competitor reporting and benchmarks

- **Verified:** Birdeye has a dedicated Response Time report (average
  response time over time, by employee, by location).
  [Birdeye Review Reports help](https://support.birdeye.com/en/articles/12653724-understanding-birdeye-reports-review-reports)
- **Verified:** Reviewshake markets location comparison using response
  times, and its done-for-you monthly report includes reply rate and
  reply time; the public pages checked do not define whether "response
  time" means first reply or latest edit, mean or median.
  [Reviewshake Insights & Reporting](https://reviewshake.com/platform/review-insights-reporting);
  [Reviewshake done-for-you](https://reviewshake.com/done-for-you)
- **Verified, documentation-limited:** Podium's help article lists four
  review reports (Average Review Rating, Total Reviews, Review Invites,
  Competitive Report) and documents no response-time report there. That
  proves only that the metric is undocumented on that page.
  [Podium review reports help](https://podium.my.site.com/knowledgebase/s/article/Reviews-Reports)
- **Verified:** BrightLocal Local Consumer Review Survey 2026 —
  representative panel of 1,002 US adult consumers (SurveyMonkey): 89%
  expect a response, 19% same day, 32% by the following day, 81% within
  a week. US expectations, not Indian-market or performance figures.
  [BrightLocal 2026](https://www.brightlocal.com/research/local-consumer-review-survey/)
- **Verified:** SOCi 2026 Local Visibility Index — across 2,751
  multi-location brands, 46.9% of Google reviews were answered with an
  average response time of 4.3 days. Multi-location benchmark, not a
  small-business or India figure.
  [SOCi SLA guide](https://www.soci.ai/blog/review-response-sla-guide-for-multi-location-brands/)
- **Verified, scope incomplete:** Birdeye reports brands responded to
  75.5% of reviews in 2025 and recommends replying within 24–48 hours;
  the public page does not disclose the sample scope, so treat 75.5% as
  a vendor-dataset figure, not comparable with SOCi's sample.
  [Birdeye guide](https://birdeye.com/blog/how-to-respond-to-google-reviews)

## Verdict: keep — stamp our own first-reply time

**Inferred:** Relying only on Google `updateTime` makes the metric
silently degrade on every edit. A write-once stamp is necessary for an
honest "time to first reply" and is a credible differentiator:
competitors emphasise average response time but generally do not explain
how edits or externally posted replies are handled publicly.

Shipped semantics (v2.33.0):

1. Stamp once on the first successful OpenGBiz reply post
   (`INSERT OR IGNORE`); edits never move it.
2. Never backfill replies posted outside OpenGBiz — they fall back to
   Google's last-update time, counted separately in
   `measured_by_source` so the mix is visible, never blended silently.
3. Deleting the reply through OpenGBiz clears the stamp; a repost
   stamps its own time.
4. Inconsistent stamps (before the review, future, or after Google's
   last update beyond 5-minute skew) are ignored in favour of the
   fallback. Known limitation, undetectable from Google's data: a reply
   deleted and reposted *outside* OpenGBiz leaves a stale stamp that
   still looks consistent (the repost moves Google's `updateTime`
   forward, past the stamp), so that row measures to the original first
   reply rather than the repost. The worker also pre-reads the review
   and stamps only when no reply existed, so editing an
   externally-posted reply never stamps the edit time as a first reply;
   a failed pre-read means no stamp.
5. Best-effort and gated: draft migration 0014 is not applied anywhere;
   while the table is absent, stamping reports
   `migration_required` and every read keeps the labelled Google
   fallback. A stamp failure never fails a posted reply.

Deferred, honestly: submission-vs-approval split
(`first_reply_approved_at` via `reviewReplyState` read-back) and
provenance columns — worth adding only once stamps are live and the
cohort is big enough to report. No ranking claim is made for reply
speed anywhere.

**Honest product claim:** "Time to first reply for replies posted
through OpenGBiz; externally posted or pre-existing replies are labelled
separately because Google does not provide their original creation
time."
