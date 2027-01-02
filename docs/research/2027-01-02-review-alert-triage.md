# Review alert triage — research note

Accessed 2027-01-02. Shipped in v2.34.0 (`src/review-alerts.mjs`):
deterministic alert classification (urgent / prompt / digest / none),
quiet-hours deferral, SLA escalation, unusual-burst flag, edited-review
re-alert decision, and a PII-redacted payload contract. **No sender**:
OpenGBiz stores Pub/Sub events but sends no alert yet, and the dashboard
says so. This note records why classification-first is the right slice.

## What competitors actually document (vendor sources, labelled)

- **Birdeye** — review emails instant/daily/weekly with chosen digest
  time, filtered by star rating and site, per account; SMS alerts exist.
  Vendor help centre, updated 2026-11-13:
  https://support.birdeye.com/en/articles/12653547-not-receiving-email-alerts-here-s-how-to-fix-it
- **ReviewTrackers** — email/SMS alerts by rating, source, assigned
  locations/groups; immediate or daily/weekly/monthly; immediate
  **keyword alerts** (the clearest keyword-escalation evidence found).
  Vendor page, appears older — feature evidence, not current-plan proof:
  https://www.reviewtrackers.com/blog/keyword-alerts/
- **GatherUp** — per-location notification settings; positive (4–5★) /
  negative (1–3★) triggers; recipients by role; suggested-reply emails
  on receipt/daily/weekly. Vendor help, undated:
  https://help.gatherup.com/s/article/notification-settings
- **Grade.us** — alert emails to multiple addresses, configurable rating
  threshold; no primary evidence of keyword/quiet-hours. Vendor help:
  https://help.grade.us/s/article/My-Reviews
- **Podium** — new-review toggle + temporary Do Not Disturb mute in
  mobile settings; "instant" is a marketing claim, not documented
  star/keyword routing:
  https://podium.my.site.com/knowledgebase/s/article/Customizing-Your-Podium-Mobile-App-Settings
- **BrightLocal** — marketing claims real-time negative alerts; its own
  help docs qualify this (alerts tied to report completion / newly found
  reviews, daily scans, add-on for daily all-site monitoring). Treat
  latency claims as unproven:
  https://help.brightlocal.com/hc/en-us/articles/204373347-Can-I-receive-email-alerts-for-new-reviews
- **Google GBP** — owner/manager "customer activity" alerts for new
  reviews/photos; no documented star thresholds, keyword rules, digests,
  quiet hours or team routing:
  https://support.google.com/business/answer/7198436
- **Google GBP API** — one Pub/Sub topic per account, `NEW_REVIEW` /
  `UPDATED_REVIEW` events; the app must still fetch and classify:
  https://developers.google.com/my-business/reference/notifications/rest/v1/NotificationSetting

## Independent-ish evidence (with limits)

BrightLocal Local Consumer Review Survey 2026 (published 2026-02-11,
1,002 US adults, vendor-published, self-reported): 89% expect a response,
19% same-day, 81% within a week. Useful for prioritising low-star
reviews; it does **not** prove instant alerts cause revenue, faster
replies or better ratings, and no credible study isolating alert latency
was found. OpenGBiz therefore makes no latency or revenue claim.
https://www.brightlocal.com/research/local-consumer-review-survey/

## Verdicts

- **Keep — classification before sender.** Rating-filtered instant vs
  digest is table stakes in paid tools and absent from Google's free
  alerts; a pure classifier improves dashboard ordering and SLA tracking
  today without deliverability/consent/spam risk.
- **Keep — serious-allegation override at any rating.** Keyword
  escalation is differentiating (only ReviewTrackers documents it
  clearly). Labelled an allegation, human reads first, never auto-reply.
- **Keep — quiet hours as classification, not marketing.** Scheduled
  quiet hours are poorly evidenced in competitors (Podium has a mute);
  we compute `deferred_until` but claim no parity.
- **Keep — neutral burst label.** "Unusual review burst", never "fake
  attack": the classifier cannot prove coordination.
- **Keep — edited-review re-alert only on material worsening** (tier
  escalation / new serious allegation), matching Google's NEW vs UPDATED
  distinction without re-waking operators for typo fixes.
- **Kill for now** — AI sentiment scoring, "real-time" claims, any
  sender (email/WhatsApp/push) until consent, routing per location and
  deliverability are designed; WhatsApp report sending stays not-a-feature.

## Shipped semantics (v2.34.0)

1–2★ urgent (4h SLA), 3★ prompt (24h), 4–5★ digest (72h), serious
allegation urgent at any rating (even unknown stars), replied/unknown
quiet, overdue escalates one tier, quiet hours 22:00–08:00 local
(IST default offset, configurable) defer non-urgent, urgent bypasses
only if opted in. Prefs strictly validated; invalid prefs fall back to
defaults in classification and fail closed in validation. Payload:
PII-redacted excerpt, first name only, no links/contact route.
