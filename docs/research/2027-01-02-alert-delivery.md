# Alert delivery planner — research note

Accessed 2027-01-02. Shipped in v2.35.0 (`src/alert-delivery.mjs`):
planning only, no sender. Vendor help pages are primary evidence for
their own features; competitor comparisons/pricing are secondary and are
not used in public claims.

## What incumbents document

- **Birdeye** — review emails instant / daily digest / weekly digest
  with chosen delivery time, filterable by star rating and site
  (help page updated 2026-11-13):
  https://support.birdeye.com/en/articles/12653547-not-receiving-email-alerts-here-s-how-to-fix-it
- **Podium** — mobile new-review notifications filterable by 1–5 stars,
  manual Do Not Disturb toggle; no scheduled quiet hours or digest
  documented on the page checked:
  https://podium.my.site.com/knowledgebase/s/article/Customizing-Your-Podium-Mobile-App-Settings
- **BrightLocal** — alerts after every report update or only when new
  reviews are found; daily/weekly/monthly schedules; up to five alert
  addresses:
  https://help.brightlocal.com/hc/en-us/articles/41824873959314-How-do-I-change-my-Review-Tracker-settings-New-Platform
- **ReviewTrackers** — alerts configurable by recipient, type, source,
  location, cadence; explicitly no alerts for historical reviews found
  at onboarding (import flood):
  https://support.reviewtrackers.com/hc/en-us/articles/218232328-Managing-Alerts-Create-Edit-and-Delete
  and https://support.reviewtrackers.com/hc/en-us/articles/217464317-Why-am-I-not-receiving-email-alerts
- **Reviewshake** — imports every 12–24 hours by source, email alerts
  for new/negative reviews, optional Slack/webhook. Latency honesty
  matters: do not claim "instant" beyond actual polling/webhook speed:
  https://reviewshake.com/platform/review-monitor-respond
- **Google Business Profile (free)** — Customer activity toggle for new
  reviews/photos via email/Search/Maps; no digest, star filter, cap,
  quiet hours or escalation documented. Never claim Google does not
  alert owners:
  https://support.google.com/business/answer/7198436

Not documented by any tool checked: internal dedupe keys / exactly-once
semantics, per-day caps, scheduled quiet hours, escalation re-alert
rules. Absence of public evidence is not proof of absence — but it means
these are design choices to defend on merits, not table stakes to copy.

## Notification fatigue

- Randomised field experiment, 237 participants in India: batching
  smartphone notifications three times a day improved reported
  attention, mood, productivity and perceived control vs normal
  delivery; hourly batching had few benefits; none increased anxiety.
  General notifications, not SMB review alerts (Fitz et al., *Computers
  in Human Behavior*, 2019): https://psycnet.apa.org/record/2019-56597-011
- Reuters Institute 2025: 43% of people without news alerts had
  actively disabled them (too many / not useful). Consumer news, not
  SMB: https://reutersinstitute.politics.ox.ac.uk/digital-news-report/2025/walking-notification-tightrope-how-engage-audiences-while-avoiding
- No credible SMB study sets a safe alerts/day number. Any cap is a
  product-safety decision, never marketed as research-proven.

## Transactional email to the owner (sender prerequisites)

- FTC CAN-SPAM: classification by primary purpose; a purely
  transactional alert is exempt from most provisions but routing must
  not be false/misleading; adding promotional content can reclassify
  it. Keep alerts functional; marketing goes separately:
  https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business
- Google sender guidelines: SPF or DKIM for all senders to personal
  Gmail, valid DNS, TLS, RFC 5322, spam rate under 0.3%; ~5,000+/day
  additionally needs SPF+DKIM+DMARC, alignment, one-click unsubscribe
  for marketing/subscribed mail:
  https://support.google.com/mail/answer/81126
- Baseline before any sender ships: authenticate the alert subdomain
  (SPF/DKIM/DMARC), verify the owner's alert address, suppress hard
  bounces/complaints, separate alert mail from marketing, never alert
  an address scraped from a public listing. Pause/digest/recipient
  controls ship regardless of jurisdiction. Not legal advice.

## Kill / keep verdicts

- **Digest batching — KEEP.** Instant for urgent, daily digest for
  routine, only-when-new (empty digest never sent), historical import
  seeded silently. Directly matches Birdeye/BrightLocal/ReviewTrackers
  patterns and the batching evidence.
- **Per-day caps — KEEP as ceiling, KILL as cutoff.** Cap instant
  messages; overflow rolls into the digest flagged
  `capped_and_batched`, never dropped. Serious allegations bypass the
  cap. Configurable; no magic number claimed.
- **Re-alert only on escalation — KEEP.** Fingerprint = review id +
  stars + tier + serious flag (no comment text in state). Same
  fingerprint never re-alerts; escalation re-alerts after a cooldown;
  a new serious allegation bypasses the cooldown.
- **Two-phase mark-alerted — KEEP, strongly.** Plan → provider accepts
  → commit. Marking before send loses alerts on crash/rejection;
  at-least-once with a stable dedupe key is the honest guarantee,
  not exactly-once email.
- **WhatsApp alert channel — KILL.** Alerts/reports are not WhatsApp
  features in OpenGBiz; the planner rejects the channel by name.

## Shipped semantics (v2.35.0)

`planAlertDelivery` returns send_now / digest (with next digest
instant, null when empty) / deferred (quiet hours) / suppressed with
named reasons (paused, channel_off, missing_review_id,
duplicate_in_batch, historical_seed, already_alerted,
already_alerted_no_escalation, realert_cooldown) plus seed keys.
`commitAlertDelivery` records accepted deliveries into bounded state
(oldest pruned). Dashboard shows a payload-free preview labelled as
having no dedupe state yet. Still missing before sending: alerted-state
storage (D1), recipient verification, provider + SPF/DKIM/DMARC,
bounce/complaint suppression, retry/backoff worker.
