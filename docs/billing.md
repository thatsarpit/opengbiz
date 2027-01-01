# Billing design: Paddle + Razorpay

Status: **webhook/entitlement layer implemented, gated OFF, no live keys,**
no checkout, no provider API calls.** Code: `src/billing.mjs` +
receivers in `src/tenant-api.mjs`; schema in
`migrations-draft/0012_tenancy_billing.sql`. Hosted checkout is not live;
the funnel remains landing → `/start` → WhatsApp
([commercial-plan.md](commercial-plan.md)).

## Split

- **International: Paddle** (merchant of record — VAT/sales tax handled).
- **India: Razorpay** (INR/UPI; INR pricing gated by billing country).
- One org has exactly one active billing provider/subscription at a time
  (`gbp_orgs.billing_*`); switching provider = cancel old, new checkout
  intent, webhook links the new subscription. Never two live subscriptions
  granting one org.

## What grants entitlement (and what never does)

Only a **signature-verified webhook** applied by `applyBillingEvent()`.
Browser checkout success, redirect parameters, and client-supplied
`custom_data`/`notes` never grant anything on their own: the org claim in
a webhook must link to a **server-created checkout intent**
(`gbp_checkout_intents`: org+plan+provider, expiring) or to an
already-linked customer/subscription, otherwise the event is quarantined
for operator review. A webhook can never create an org or grant an
unmapped price/plan.

## Checkout flow (design; not built)

1. Owner clicks upgrade → server checks role `billing` + plan limits,
   creates a checkout intent (30 min expiry), then creates the provider
   checkout **server-side** (Paddle transaction / Razorpay subscription)
   with `custom_data`/`notes = {org_id, checkout_intent_id}` set by the
   server, price/plan id chosen from server config — never from the
   browser. Provider API keys live only as Worker secrets when this is
   built; they are not needed by, and not present in, the webhook layer.
2. Buyer pays on the provider's hosted checkout. Success page says
   "confirming…" and polls entitlement; it does not grant.
3. Webhook arrives → verified → intent completed → org entitlement flips.
   If the webhook is delayed, the org stays on the old plan (safe side)
   and support can see the intent + event ledger.
4. Downgrade/cancel/pause go through the provider portal/API; the
   resulting webhook moves entitlement. Cancel-at-period-end keeps full
   access until `current_period_end` (see entitlement modes in
   [multi-tenancy.md](multi-tenancy.md)). Downgrading below current
   location/seat usage blocks *adding* more; existing clients keep
   working until the owner removes some — never delete customer data on
   a billing event.
5. Refunds/chargebacks: record + alert; entitlement change is an operator
   decision (suspend via org status), not an automatic webhook action,
   until a reviewed policy exists.

## Webhook receivers

`POST /webhooks/paddle`, `POST /webhooks/razorpay` — both answer 503
unless `TENANCY_ENABLED` and `BILLING_WEBHOOKS_ENABLED` are `"true"` and
the provider secret is configured and distinct from every operator lane
(reuse disables the receiver).

- **Paddle Billing**: `Paddle-Signature: ts=…;h1=…` (multiple `h1` during
  secret rotation), hex HMAC-SHA256 of `${ts}:${rawBody}` with the
  notification-destination secret; 300 s timestamp tolerance. Events:
  `subscription.created/updated/activated/canceled/paused/resumed/
  past_due/trialing` (status read from `data.status`); transaction events
  are acknowledged and ignored (payment evidence, not access). Plan from
  `data.items[0].price.id` via `PADDLE_PRICE_PLAN_MAP` env JSON.
- **Razorpay**: `x-razorpay-signature` = hex HMAC-SHA256 of the raw body
  with the **webhook** secret (not the API key secret);
  `x-razorpay-event-id` is the dedupe id. Events:
  `subscription.authenticated/activated/charged/pending/halted/paused/
  resumed/cancelled/completed`; `subscription.charged` is successful-
  charge evidence and extends access to `current_end`. Plan from
  `payload.subscription.entity.plan_id` via `RAZORPAY_PLAN_PLAN_MAP`.
- Verify against the **raw body bytes**; parse JSON only after the
  signature passes. Body cap 256 KB. Signature failure → 401.
  Verified-but-unprocessable (unmapped price, unlinked org, unknown
  status) → 200 `quarantined` (retry cannot fix it; alert instead).
  Apply failure → 500 so the provider retries.

## Idempotency and ordering

- `gbp_billing_events` PRIMARY KEY `(provider, event_id)` is claimed
  before applying. Same id + same payload hash → `duplicate`. Same id +
  different payload → `quarantined` conflict, never overwritten.
- A `failed` apply (or a claim abandoned >10 min) is re-driven by the
  provider's retry via an atomic status takeover — retries are safe and
  necessary, not swallowed.
- Out-of-order: an event older than the subscription's `last_event_at`
  is `ignored_stale`; a terminal (cancelled) subscription is not
  reactivated by a stale `active` event. A subscription already linked
  to another org quarantines instead of moving.
- The ledger stores payload **hash** + normalized fields only — no raw
  bodies, no card data, minimal PII. Provider dashboards are the replay
  source.

## Entitlement application

On a processed event: upsert `gbp_subscriptions`, then denormalize onto
`gbp_orgs` (plan, entitlement status, period end, 7-day `past_due` grace,
provider/customer/subscription linkage). Status mapping — Paddle:
`active/trialing/past_due/paused/canceled→cancelled`; Razorpay:
`created/authenticated→incomplete, active, pending/halted→past_due,
paused, cancelled/completed/expired→cancelled`. Unknown status
quarantines. Enforcement is `entitlementDecision()` per tenant action.

## Reconciliation and operations (required before charging)

- Daily job: list orgs whose `current_period_end` passed with no renewal
  event, `quarantined`/`failed` events, intents completed without a
  subscription, subscriptions whose org linkage disagrees. Alert a human;
  never auto-grant from reconciliation without a verified event or a
  provider API read in a reviewed runbook.
- Sandbox first: Paddle sandbox + Razorpay test mode end-to-end
  (checkout → webhook → entitlement → cancel → period-end read-only),
  including duplicate, out-of-order and tampered deliveries, before any
  live secret is set. Re-verify signature details, event names and
  retry behaviour against current provider docs at that time — this
  design was written from documentation, not a live integration.
- Secrets: webhook secrets and (later) API keys as Worker secrets only,
  distinct per provider and from every operator lane; rotation = add new
  `h1`/secret, verify, remove old. Price/plan maps are non-secret env
  JSON; changing a map never retroactively re-plans existing
  subscriptions (their stored `plan_id` stands until the next event).
- Tax/legal: merchant-of-record remits buyer-side tax for Paddle;
  Indian GST/export treatment of payouts and Razorpay GST invoicing need
  CA sign-off before the first sale. Not tax advice.
- Pricing guardrails from the commercial plan still apply: annual first,
  no sub-$99/₹4,999 annual transactions, INR gated by billing country,
  WhatsApp sends never unlimited-included.
