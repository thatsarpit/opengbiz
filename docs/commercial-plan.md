# OpenGBiz commercial plan

Status: launch plan, 1 Jan 2027. Code is MIT open source; money is the hosted
service. Hosted checkout is **not live yet** — the funnel is landing → `/start`
→ WhatsApp, with slot and exact total confirmed before any payment. Nothing
here promises a feature that does not exist.

## Offer

For local businesses and small agencies anywhere: Google Business Profile
handled — review replies drafted in the business's voice, posts scheduled,
profile gaps flagged, weekly report — with a human approving every write.
Self-host free forever; hosted if you want it run for you.

Positioning: the affordable, approval-first alternative to per-location
reputation suites. Never claim "cheapest": AI-reply-only tools already exist
near $10/month. The bundle is GBP management + approval gate + WhatsApp-first
support + open-source exit.

## Pricing (published launch prices)

Annual billing, per month. Monthly at roughly +25%. Taxes may apply.

| Plan | USD | India (INR) | Locations |
| --- | ---: | ---: | ---: |
| Solo | $12 | ₹499 | 1 |
| Growth | $29 | ₹1,199 | up to 5 |
| Agency | $79 | ₹3,499 | up to 25 |
| Scale | $149 | ₹6,999 | up to 100 |
| Self-host | $0 | ₹0 | unlimited, your Cloudflare + Google approval |

Add-ons: done-for-you onboarding $49 / ₹2,499 one-time; extra locations
$4 / ₹199 each on annual plans. No lifetime deals at launch. Approval safety
is included on every plan, never paywalled. INR is PPP pricing gated by
billing country to prevent arbitrage.

Competitor anchors checked 1 Jan 2027: Reviewshake $29 Starter / $199 Agency
(published, reviewshake.com/pricing); NiceJob $95/$135 with AI replies on Pro
(published via trackers); GatherUp $99 one location annual, $60/location at
2–10; Podium $399 Core / $599 Pro (unit ambiguous on vendor page); Birdeye
does not publish prices, reported $299–$449/location — labelled reported,
never quoted as fact. India anchors: audit-only tools ₹650–₹1,250/location;
claimed ₹800–₹1,500/location GBP tools (self-reported, unverified). Re-verify
before any comparative advertising.

## Unit economics

Marginal cost per location is near zero: Cloudflare Workers Paid is $5/month
per account, D1 allowances are large, Google GBP API is free within quota
(300 QPM per API after approval), and a small-model reply draft costs roughly
$0.0002 per review. Modelled gross margin after payment fees, infra, AI,
tools and a support allocation: about 78–86% per location. Cash break-even
is roughly 4 Solo annual customers; including founder time, roughly 52 Solo
or 8 Agency accounts (assumptions, replace with real churn/support data
within 90 days).

What breaks margin, and the guardrails:

- WhatsApp sends: never unlimited included. India marketing templates are
  about ₹0.86/message plus GST; 200/month would eat 41% of a ₹499 plan.
  Bring-your-own WhatsApp number, or metered credits at cost + 25–30%.
- Sub-$10 transactions: fixed payment fees and merchant-of-record minimums.
  Annual billing first; no annual transaction under $99 / ₹4,999.
- Free onboarding: docs plus 15 minutes; deeper setup is the paid add-on.
- CAC caps: about $60 Solo, $500 Agency, ₹2,300 India Solo. Above that,
  walk away. Growth is open-source distribution and agency partners first.

## ICP

Primary: owner-operated and small-chain local businesses, 1–25 locations —
clinics, salons, cafés, restaurants, auto and home services, homestays — in
WhatsApp-first markets plus price-sensitive US/UK/AU solos who reject suite
contracts. Secondary, best economics: freelancers and agencies managing
5–100 client profiles; one Agency account is 25 locations with one support
relationship. Not ICP: enterprise listings syndication, phone/CRM suites,
anyone wanting fake or gated reviews.

## Funnel and onboarding

Landing (`/`) → demo (`/dashboard`) or self-serve start (`/start`) →
WhatsApp conversation → cohort slot + exact total confirmed → signed
single-use Google connect link → location picker binding (only chosen
locations) → approval settings (approval always on) → first sync (reviews,
profile health, first drafts) → dashboard.

`/start` stores nothing; it prepares a WhatsApp message locally. Full
multi-tenant self-serve signup (user/org/membership/plan tables, tenant-
scoped dashboard and approvals) now has a gated-off foundation in code
(`src/tenancy.mjs`, `src/tenant-api.mjs`, draft migration in
`migrations-draft/` — not applied, not deployed; see
[multi-tenancy.md](multi-tenancy.md)). Durable rate limits and the login
flow are not built. Public signup still waits for Google verification,
real privacy/terms/support contacts, and the launch gates there. A closed
allowlisted pilot can run before that. Current operator-bearer model must
never be exposed to tenants — tenant routes reject operator bearers
explicitly.

## Payments

- International: Paddle as merchant of record (about 5% + 50¢, handles
  VAT/sales tax; avoid sub-$10 transactions). Dodo Payments as backup —
  get the rate in writing.
- India: Razorpay for INR/UPI (about 2% domestic; subscriptions extra).
- Webhook/entitlement layer for both is implemented and gated off
  (`src/billing.mjs`, [billing.md](billing.md)): signature verification,
  checkout-intent linkage, idempotent event ledger, entitlement state
  machine. No live keys, no checkout creation, no provider API calls yet.
- Do not build on Lemon Squeezy: closed to new stores Nov 2026, processing
  stops Mar 2027. Stripe India is invite-only and not a merchant of record
  for an India seller.
- Tax: merchant-of-record remits buyer-side tax; Indian GST/export treatment
  of payouts still needs CA sign-off before first sale. Not tax advice.

## Gates before selling at scale

1. Google: GBP Basic API access approved for the hosted project (0 QPM =
   not approved) and OAuth verification for the sensitive
   `business.manage` scope, so refresh tokens stop expiring in 7 days.
   If approval is refused: self-host/support only, no scraping workaround.
2. Legal: real privacy policy, terms, refund/cancel terms, support contact
   (replace placeholders), data-retention and disconnect/delete behaviour
   matching Google policy. Verify Google content-storage rules in primary
   docs before long-term review storage.
3. Product safety: tenant isolation, per-client scoping enforced, abuse and
   rate controls, audit trail, backup/restore tested.
4. Support: WhatsApp + email, async-first, response-time promise only when
   staffed. No unstaffed chat widget.

## Launch sequence

1. Landing + `/start` + WhatsApp funnel live; demo as proof. (This change.)
2. Closed pilot: a handful of known businesses/agencies, manual onboarding,
   measure reply quality, approval time, support minutes, churn signals.
3. Google verification + payments (Paddle/Razorpay) + legal pages.
4. Tenant self-serve signup behind the gates above; cohort onboarding.
5. Agency partner push: white-label/bulk approval only when tenant model
   proves out. Open-source distribution throughout — GitHub stars are the
   top of funnel, hosted is the business.

## Risks

Google approval delay or refusal; policy violation killing API access
(therefore: no fake/gated reviews, no auto-replying without approval, ever);
support load at low prices; payment/tax mistakes across countries; WhatsApp
template category and pricing changes; commodity AI-reply tools at $10.
Mitigations are the guardrails above plus honest published pricing.
