# Alert sender — gated design (dry-run only)

Status as of v2.37.0: **designed and planned, not sending.** OpenGBiz
classifies reviews into an alert queue (v2.34.0), dashboard Settings now
shape that queue (tier toggles + quiet hours, v2.36.0), and
`src/alert-sender.mjs` plans deliveries deterministically. No provider is
called, no email leaves the Worker, and the dashboard still says alerts
are not sent. WhatsApp is not an alert/report channel and a route asking
for it is rejected, not rerouted.

## The five gates (all must be green before any send)

1. **Operator gate** — `ALERT_SENDER_ENABLED=true` set deliberately by the
   operator. Default off; `senderGate(env)` reports reasons, never values.
2. **Provider gate** — a configured sender: Cloudflare Email Service
   `EMAIL` binding (preferred, no API key in the Worker) or a provider
   key as a Secret binding. Domain onboarding + SPF/DKIM/DMARC are
   operator steps in the Cloudflare dashboard, never code defaults.
3. **Ledger gate** — draft migration `0015_alert_sender.sql` reviewed,
   promoted to `migrations/` and applied, so consent proof, routes and
   dedupe keys persist. `ALERT_LEDGER_READY=true` only after that.
4. **Consent + routing gate (per delivery)** — every planned item already
   passed: explicit recipient consent on record (granted_at, notice
   version, channel scope, not revoked, re-confirmed within 365 days),
   an exact per-location route (one client + one
   `accounts/{id}/locations/{id}`, no wildcards, no default recipient),
   tier routed for that location, quiet-hours deferral, daily instant
   cap (overflow goes to a labelled digest, never dropped silently), and
   a dedupe key not seen inside the 72h cooldown.

5. **Verification gate (per email delivery, v2.37.0)** — consent proves
   what was shown; verification proves mailbox control. Email items may
   only plan for recipients verified and unsuppressed in
   `src/alert-recipients.mjs` (canonical scope = client_id). The planner
   enforces this when `recipientRecords` is supplied and stamps the plan
   `verification_gate: "enforced"`; a plan stamped
   `"not_supplied_consent_only"` is legacy preview and must never be
   executed. A global per-email verification-send cap and POST-only
   confirmation are launch requirements, as is one generic error from
   the verify endpoint (no enumeration oracle).

A future executor must re-check consent and verification at send time (withdrawal between
plan and send wins), claim each `dedupe_key` in the ledger in the same
write that claims the send (insert-before-send), and mark sent/failed —
a crash leaves a visible `claimed` row to reconcile instead of a
duplicate on Pub/Sub redelivery. Pub/Sub is at-least-once; duplicates
are normal operation, not an error path.

## Semantics worth knowing

- Tier switches: muting low-star instant alerts (`notify_low_star` off)
  suppresses urgent/prompt, but a serious allegation still surfaces
  while any tier is enabled. Muting everything (`notify_new_review`
  off, `enabled_tiers: []`) is a full mute and wins over serious too.
- Serious allegations also override a route's tier list (a digest-only
  route still gets the urgent serious item); consent and routing to a
  named recipient are never overridden.
- A tier escalation (edit worsens a review) produces a new dedupe key
  and may re-alert; a cosmetic edit keeps the key and stays quiet.
- Payloads are the v2.34.0 contract: PII-redacted excerpt, reviewer
  first name only, no links, no contact route, `auto_reply: false`.
  An alert never posts a reply; exact-text human approval still gates
  every reply (unchanged).
- Digest items batch per recipient (cap 50); instant cap defaults to
  20/recipient/day. Caps are planner inputs within validated bounds.

## Launch checklist (operator, in order)

1. Review + promote `migrations-draft/0015_alert_sender.sql`; apply to D1.
2. Onboard the sending domain in Cloudflare Email Service; verify
   SPF/DKIM/DMARC; send one test to your own verified address.
3. Record recipient consent with the exact notice version shown
   (see `examples/alert-routes.example.json` for the shape).
4. Create per-location routes; run the planner dry-run against live
   reviews and eyeball suppressed reasons.
5. Set `ALERT_LEDGER_READY=true`, then `ALERT_SENDER_ENABLED=true`.
6. Watch bounce/complaint events; any complaint revokes that recipient.

Until step 5, `senderGate()` stays red and nothing sends — by design.
Research behind these choices:
`docs/research/2027-01-02-alert-sender-design.md`.
