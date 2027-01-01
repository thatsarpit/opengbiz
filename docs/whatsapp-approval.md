# WhatsApp approval surface (design + gated policy module)

Status: **design + pure policy module (`src/whatsapp-approval.mjs`),
gated OFF, not wired into the Worker, nothing sends.** Reports never go
on WhatsApp — enforced by a message-type allowlist with a test.

## Core decisions

1. WhatsApp is a decision transport, never the authority. Authority =
   bound approver identity + unguessable decision nonce + epoch/hash
   match + atomic claim. A WhatsApp "yes" text approves nothing.
2. Two lanes: **user-initiated pull** (approver sends `APPROVALS`, 24h
   window, free-form buttons — ship first, zero template risk) and
   **business-initiated utility digest** (recorded opt-in only, never
   marketing category; recategorised template auto-pauses to pull mode).
3. Exact payload before Approve exists: ≤~900 rendered chars shows full
   text with Approve/Edit/Skip; longer gets a signed PWA link only.
4. Edit creates proposal epoch+1 and fresh approval; Skip = snooze,
   Reject = terminal. High-risk tools (profile edits, bindings, media
   deletion) require dashboard step-up; WhatsApp only notifies.

## Identity, consent, integrity

- Approver created in dashboard, phone bound by one-time code sent from
  the phone (or auth-template OTP). Phone encrypted at rest, HMAC for
  lookup, re-verify 90 days, instant revoke bumps outstanding tokens.
- Separate opt-in per tenant brand + sender + purpose; capture record
  with text version/source/time; double opt-in `START`; STOP keywords
  suppress immediately and beat every queue.
- Decision token: button ID carries only an opaque 128-bit nonce
  (`ogb:v1:<nonce>`); server stores nonce hash bound to proposal, epoch,
  payload hash, approver, expiry. Atomic claim on
  `status='pending' AND epoch AND payload_hash AND not expired`;
  duplicates answer "already decided", never double-execute.
- Webhook: verify `X-Hub-Signature-256` over raw body, allowlist
  `phone_number_id`/WABA, sender must match bound approver, button
  `context.id` must equal our outbound `wamid`, idempotency on inbound
  `wamid`, rate limits, full audit without payload secrets.
- Digest defaults: 1/day/approver local time, ≤3 business-initiated/day,
  quiet hours 21:00–08:00, fallback PWA push + email after 12h, max 2
  reminders, then proposal expires.

## Cost and provider

Utility messages are negligible: India ₹0.115, Indonesia $0.0199, UAE
$0.0157, Brazil $0.0068 per delivered message (verify Meta's current
rate card before budgeting; rates change quarterly). BSP plan fees and
ops dominate. Provider abstraction with **Meta Cloud API direct as
default**; YCloud adapter only for agencies needing coexistence.
Never unofficial linked-device APIs. White-label agencies use their own
number/WABA so opt-in brand and quality rating are theirs.

## Gates (fail closed)

`WHATSAPP_ENABLED=false` default, `WHATSAPP_MODE=dry_run|pull_only|digest`,
provider secrets, `WHATSAPP_DAILY_CAP_PER_APPROVER=3`,
`WHATSAPP_ALLOWLIST_TENANTS` pilot gate. Gate hierarchy: global →
tenant → consent/binding → risk tier → caps/quiet hours. Missing secret,
unapproved template, missing consent or unknown WABA = refuse + fallback.

## Build plan

Modules: `src/whatsapp/{config,provider-meta,provider-ycloud,consent,
approvers,decision,digest,templates}.mjs`; migrations for approvers,
consents, decision tokens, messages (renumber after 0013); routes
`GET/POST /webhooks/whatsapp`, enrollment/opt-out. Must-pass tests:
integrity (edit invalidates nonce, duplicate executes once), spoofing
(bad signature, unbound number, free-text yes), policy (no consent →
no send, STOP suppresses, report type refused), cost guard counters.

Rollout: dry-run → pull-mode allowlist → utility digest pilot ≤5
agencies → white-label. Open decisions: Meta-direct vs YCloud pilot,
client-approval quorum default, fair-use allowance by region.
