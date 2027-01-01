# Regional pricing + payments

Status: built, gated off. No live charges until Arpit sets provider secrets
and approves go-live. Research checked 2 Jan 2027; fees change — re-verify
before signing. Not tax advice; CA sign-off before first sale.

## Verdict: dual rail, Razorpay first

Razorpay alone *can* take money from almost everywhere, but it is a payment
gateway, not a merchant of record: buyer-side VAT/sales tax stays the
seller's liability. At $12–$79 price points across many countries, that
liability is the product-killer, not the fee. So:

| Buyer | Rail | Why |
| --- | --- | --- |
| India (INR/UPI/cards) | **Razorpay** (~2% domestic + GST on fee; subscriptions extra ~0.9% cards) | UPI AutoPay, INR settlement, account likely already exists |
| Everywhere else | **Paddle MoR** (5% + 50¢, monthly payout >$100 via SWIFT/Payoneer) | Paddle is legal seller; registers/collects/remits VAT + sales tax |
| Backup MoR | Dodo Payments (4% + 40¢ +1.5% intl +0.5% subs ≈ 6% cross-border; $5 payout <$1,000; young company, mixed payout reports) | Faster onboarding, India-friendly; get rate in writing (terms page has shown 5%+50¢) |
| B2B export invoices | Razorpay international / payment links (up to ~3% + FX, 130+ currencies, INR settlement, e-FIRC) | Agency deals negotiated on WhatsApp; purpose code + LUT needed |
| Stripe | Not now | India invite-only, registered business, 3–4.3% intl +2% conversion, not MoR |

Razorpay international detail: foreign cards settle INR, e-FIRC per
remittance, FEMA realisation window applies, GST zero-rating for service
exports needs LUT filing — without it IGST may apply. All-in international
card cost is MDR + FX markup + 18% GST on the fee, roughly 3.5–6%.

## Regional price bands (annual, per month)

PPP bands vs USD base; charm-rounded local prices in `src/pricing.mjs`
(single price book — landing, `/api/pricing` and checkout all read it).

| Band | Solo | Growth | Agency | Example markets |
| --- | ---: | ---: | ---: | --- |
| A (1.0×) | $12 / €11 / £9 / AED 45 | $29 | $79 | US UK EU AU CA JP SG AE |
| B (0.7×) | $8 / R$39 / Mex$149 / R149 | $20 | $55 | BR MX PL TR ZA MY TH CN |
| C (0.5×) | ₹499 / ₱349 / Rp99k / KSh699 | ₹1,199 | ₹3,499 | IN PH ID VN KE |
| D (0.4×) | $5 / Rs1,499 PK / ৳699 / ₦7,499 | $12 | $32 | NG PK BD NP EG |

Monthly billing +25%. Annual-first because fixed fees punish sub-$10
transactions (Paddle bespoke pricing under $10; our Solo annual is $144).

## How geo pricing works

1. Landing calls `GET /api/pricing`; Worker reads Cloudflare `cf.country`
   (free, edge) and returns band/currency/prices. Local currency auto-shows;
   USD/INR/local manual switch is display-only.
2. Checkout re-derives band from **billing country** server-side
   (`assertCheckoutRegion`); mismatch = 409 reprice. Card-issuer country is
   the rail's tie-breaker. VPN changes preview, never the charge.
3. Unknown/Tor country = Band A USD. Entitlement row locks band/currency.

## Razorpay integration (built, gated)

Env secrets (Worker Secret bindings only): `RAZORPAY_KEY_ID`,
`RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`, plan ids
`RAZORPAY_PLAN_SOLO_ANNUAL|MONTHLY`, `..._GROWTH_...`, `..._AGENCY_...`.
Unset = checkout 503, landing funnel unchanged.

- `POST /api/checkout/razorpay` {plan, billing, email, clientId,
  billingCountry:"IN"} -> creates subscription, returns id + public key id
  for Razorpay Checkout. India-INR only by design.
- `POST /api/webhooks/razorpay`: HMAC-SHA256 over raw body vs
  `x-razorpay-signature`, idempotent by event id (`gbp_payment_events`),
  entitlement granted only here (`gbp_entitlements`, migration 0011).
  Events: activated/charged/resumed -> active; paused; halted/payment.failed
  -> past_due; cancelled/completed -> cancelled.
- Checkout callback signature (`payment_id|subscription_id`) verified
  server-side; it never grants access alone.

## Paddle fallback design (next build)

Paddle Billing: products/prices per band in Paddle dashboard, checkout
overlay with `customData {client_id, plan, band}`, webhook
`subscription.activated/updated/canceled` + `transaction.completed` with
Paddle signature verification into the same entitlement tables
(provider="paddle"). Env: `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`,
`PADDLE_PRICE_<PLAN>_<BAND>`. Dodo is drop-in equivalent if Paddle
onboarding stalls.

## Arpit-only go-live steps

1. Confirm Razorpay account + KYC, enable Subscriptions + UPI AutoPay,
   create 6 INR plans (Solo/Growth/Agency × annual/monthly totals).
2. Set the secrets above in Cloudflare (Secret type), webhook URL
   `https://opengbiz.arpitbajpai.io/api/webhooks/razorpay`.
3. Apply migration 0011, deploy, test-mode subscription end-to-end.
4. Paddle account + domain verification for international; CA sign-off on
   GST/LUT/FEMA before first export sale.

Sources: razorpay.com blog multi-currency + international gateway cost
guides; wise.com Razorpay international guide; Paddle pricing via
devmixa/stashq/stackfees checks Dec 2026; Dodo pricing via
paymentprocessingguide/goodpay/worklancio Dec 2026; Stripe India
invite-only via pocketsflow/incandout Dec 2026; PPP bands via
priceparity/tierwise/getcoherence regional pricing references.

Note: the multi-tenancy wave's `src/billing.mjs` + `/webhooks/{paddle,razorpay}`
is the org-level entitlement layer (gated by tenancy flags); this wave's
`/api/checkout/razorpay` + `/api/webhooks/razorpay` is the client-level
checkout creation layer. Converge on the org layer when tenancy ships;
until then both stay gated off by default.
