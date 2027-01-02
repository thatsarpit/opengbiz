# Alert sender design — research note

Accessed 2027-01-02. Shipped in v2.36.0: dashboard alert prefs wired
into the queue (tier toggles + quiet hours, strict query allowlist) and
a gated, dry-run sender planner (`src/alert-sender.mjs`, draft ledger
`migrations-draft/0015_alert_sender.sql`, design `docs/alert-sender.md`).
**Still no sender**: nothing is emailed/pushed, and the UI says so.
This note records the evidence for the gate design.

## Primary sources (labelled)

- **Google GBP Notifications API** — one Pub/Sub topic per account;
  `NEW_REVIEW` / `UPDATED_REVIEW` events carry review + location names,
  the app must fetch and classify itself. Last updated 2026-11-25:
  https://developers.google.com/my-business/reference/notifications/rest/v1/NotificationSetting
- **Google Cloud Pub/Sub exactly-once delivery** — exactly-once is
  pull-only and regional; push subscriptions do not support it, and
  redelivery after ack-deadline expiry is valid, expected behaviour.
  Consumers must track processed work to prevent duplicates. This is
  why the planner dedupes on a business key (client+location+review+
  recipient+tier), not on a Pub/Sub message id:
  https://docs.cloud.google.com/pubsub/docs/exactly-once-delivery
- **Cloudflare Email Service** (vendor docs, beta) — transactional
  email from Workers via an `EMAIL` binding, REST or SMTP; Email
  Sending on Workers Paid, domain onboarding adds SPF/DKIM/DMARC.
  Binding-first means no provider API key in the Worker for the common
  self-hosted case. Pricing/plan details are vendor claims to re-verify
  at launch, not relied on here:
  https://developers.cloudflare.com:2053/email-routing/
- **FTC CAN-SPAM compliance guide** (US regulator guidance) — commercial
  email needs truthful headers/subject, postal address and a working
  opt-out honoured promptly; transactional/relationship mail is exempt
  from most of it but never from truthful routing. A review alert to a
  consented operator is relationship mail; adding marketing content
  would change that, so alert payloads carry no promotion:
  https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business
- **India DPDP consent** (secondary summaries of the Act/Rules, checked
  2026-12-26 / 2026-09-28; main duties staged to 2027-05-13 per those
  summaries — re-verify against the official text before launch):
  consent must be free, specific, informed, unambiguous, preceded by an
  itemised notice, withdrawable as easily as given, with the burden of
  proving notice+consent on the fiduciary. Hence consent records store
  granted_at + notice_version + channel scope, and withdrawal suppresses
  immediately:
  https://www.dpdpaready.in/blog/posts/2026-12-26-dpdp-consent-form-what-it-must-contain-sample-wording/
  https://trustniq.com/resources/dpdp-consent-and-notice/
- **Competitor routing evidence** (from the v2.34.0 triage note, vendor
  help pages): GatherUp documents per-location notification settings
  with recipients by role; Birdeye filters alerts by star rating/site;
  ReviewTrackers routes by assigned locations/groups. Per-location
  routing is table stakes; a global broadcast default would be a
  cross-client privacy bug in an agency tool, so OpenGBiz has no
  wildcard route and no default recipient. Sources in
  `2027-01-02-review-alert-triage.md`.

## Verdicts

- **Keep — planner before provider.** Consent, routing, dedupe, caps
  and quiet hours are testable pure decisions today; deliverability
  (domain auth, bounces, complaints) is an operator launch step that
  must not be faked by code defaults.
- **Keep — consent as data, not a checkbox.** Status + timestamp +
  notice version + channel scope, yearly re-confirmation, revocation
  wins at plan time and must be re-checked at send time.
- **Keep — business-key dedupe with cooldown + escalation re-alert.**
  Matches at-least-once Pub/Sub and Google's NEW vs UPDATED split.
- **Keep — cap overflow to labelled digest**, never silent drop of a
  low-star alert; suppressed items always carry a named reason.
- **Kill** — WhatsApp alerts/reports (not a feature), marketing content
  in alerts (changes the legal category), "real-time" claims (Pub/Sub
  + fetch + quiet hours make latency a range, not a promise), and any
  sender enablement by default.
