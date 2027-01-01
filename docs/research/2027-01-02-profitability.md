# OpenGBiz profitability research — 2027-01-02

Question: can OpenGBiz make money, cheap and international, open-source core
with a hosted service? Short answer: **yes, conditionally — as an
agency/partner-led business with a cheap solo tier, not as a paid-ads solo
volume business.** Infra is nearly free; churn, CAC and support minutes
decide everything.

Prices modelled: Solo $12/mo (₹499 India, PPP bands $5–12), Growth $29
(5 locations), Agency $79 (25 locations), self-host $0. Annual billing
default for Growth/Agency.

## 1. Unit economics

Gross margin is not the problem. Cloudflare Workers+D1 marginal cost is
~$0/customer until ~10,000 customers; Workers AI replies cost ~$0.000073
each (~45,000/mo free); Google Business Profile API is free but
approval/quota-gated (300 QPM/API). Real variable costs are payment fees
and WhatsApp messages:

- India ₹499 via Razorpay: ~3.42% with Subscriptions (2.36% own billing),
  WhatsApp utility alerts ~₹1/mo → variable ~₹18, ~96% margin before support.
  If ₹499 is GST-inclusive, net revenue is ₹423 — price ex-GST or raise.
- International $12 via Paddle (5% + $0.50): fee $1.10 = 9.2% effective.
  Annual billing cuts the fixed-fee drag roughly in half. Take USD payout
  to avoid Paddle's 2–3% FX margin.
- WhatsApp marketing review-requests are the one margin killer: ₹1.02/msg
  India. 100/mo eats 20% of a ₹499 plan. Cap included requests, meter
  overage, never sell unlimited.

Support is the hidden COGS: one human ticket ($8–35 benchmark) equals
2–3 months of Solo gross profit. Budget support at 8–9% of revenue,
async-only at Solo, deflection/docs mandatory, paid onboarding add-on.

## 2. Churn, conversion, LTV and CAC ceilings

Benchmarks (sources below): SMB self-serve <$50/mo churns 3–7%/mo;
ChartMogul/Baremetrics <$25 ARPA cohorts churn ~5.8–6.2%/mo; annual
contracts churn 0.5–1%/mo equivalent. Freemium→paid ~2.6–3% base;
no-card trial→paid ~8–10% base; cold visitor→paid ~0.35% free / ~1.2%
trial. Healthy LTV:CAC ≥3:1, SMB payback 8–12 months.

| Tier | Base churn | Gross LTV | Max CAC @3:1 |
|---|---:|---:|---:|
| Solo $12 | 5.5% | ~$175 | **~$58** |
| Solo ₹499 (net ₹423) | 6% | ~₹5,290 | **~₹1,760** |
| Growth $29 | 4.5% | ~$516 | **~$172** |
| Agency $79 | 3% | ~$2,107 | **~$702** |

Annual billing is the single biggest profit lever: it moves churn from
the 3–7% band toward 0.5–1%, roughly tripling LTV.

## 3. Channel CAC — what can actually work

| Channel | Solo CAC | Agency CAC | Verdict |
|---|---:|---:|---|
| Agency white-label partners | — | $100–500/partner, $5–50/end-location + 30–50% share | **#1 channel** |
| Personalised WhatsApp audit hook (agencies/warm) | ₹400–1,500 if sent→paid hits 0.5% | ₹2,000–6,000 | Test small, protect quality rating, opt-in law |
| SEO + free tools (audit, reply generator) | ₹200–800 at scale, ₹2,000–10,000 early | $20–150 at scale | Compounding, 3–12 mo |
| GitHub OSS → hosted | $30–150 early, <$20 if viral | same | 0.5–3% star→paid |
| MCP registry | $0–30 cash, time-heavy | $0–50 | Credibility, not a forecast channel |
| Product Hunt | $80–240 time-loaded | same | One-off spike + backlink |
| Click-to-WhatsApp ads India | ₹1,500–6,000 | ₹3,000–9,000 | Capped test only |
| Feet-on-street India | ₹800–4,500 | n/a | Only with annual/setup/retainer bundle |
| Google Ads | ₹700–5,000 India; $450–1,400 intl | ₹2,400–25,000; $450–1,400 | **No for Solo**; agency long-tail only |

Cold WhatsApp blasts to solo shops fail on economics and policy (opt-in
mandatory, block rate must stay <1%). The viable WhatsApp motion is
small researched batches to agencies with a personalised GBP audit hook.

## 4. Break-even

Cash fixed burn solo-operator: ~$9.50/mo lean, ~$74.50/mo realistic at
scale (Workers Paid, email, support tool, domain, workspace), plus
₹2,000–5,000/mo accounting/compliance once revenue is real.

- Cash break-even: **~7–14 customers** depending on tier/burn.
- Economic break-even including founder time/support valued at
  $400–600/mo: **~48 customers at $16 blended ARPU, 52 at $12 Solo,
  26 at $29 Growth, 9 at $79 Agency.**

Translation: a handful of agencies cover cash costs; ~50 mixed customers
cover a modest founder draw; Solo-only needs 100+ customers to matter.

## 5. Twelve-month scenarios

Model: customers evolve with monthly adds and churn; contribution =
revenue × gross margin − CAC spend − fixed (incl. founder-time value).
Illustrative, not a forecast.

| Scenario | Adds/mo | Churn | Blended ARPU | CAC | Month-12 customers | Month-12 MRR | Month-12 contribution | Cumulative 12-mo |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Conservative (solo-heavy, slow) | 9→20 | 7% | $9 | $45 | 128 | $1,148 | −$474/mo | −$7,502 |
| Base (agency mix, SEO+partners) | 18→51 | 5% | $16 | $55 | 334 | $5,342 | +$762/mo | −$5,811 |
| Stretch (partner-led, annual) | 40→150 | 3.5% | $22 | $60 | 986 | $21,699 | +$7,793/mo | +$16,607 |

Read: even base case is cash-negative in year one if founder time is
valued and CAC is paid upfront — monthly contribution turns positive
around month 10. Stretch turns monthly-positive ~month 6. Conservative
never does: at $9 ARPU and 7% churn, growth spending destroys value.
Annual prepay improves every scenario's cash timing materially.

Managed-service upsell (done-for-you GBP setup, reply handling, profile
rebuild at ₹4,999–14,999 / $99–299 one-time or retainer) is the bridge:
it monetises founder/agency time while SaaS MRR compounds, and feet-on-
street/WhatsApp sales only work bundled with it.

## 6. Verdict and conditions

**Profitable: yes, if all five hold.**

1. Agency/partner-led acquisition; Solo is organic/SEO/OSS-fed, never
   paid-ads-fed. CAC ceilings enforced: Solo <$58 / <₹1,760, Agency <$702.
2. Annual billing default on Growth/Agency; monthly priced +25%.
3. Support async + deflected; human tickets capped at Solo; paid onboarding.
4. WhatsApp marketing volume capped/metered; utility alerts only included.
5. Google verification + GBP API approval landed; compliant model
   (self-host BYO-project MCP + hosted manual-login dashboard/managed
   service) until Google clarifies hosted multi-tenant MCP in writing.

If instead it's solo-only, monthly-billed, paid-acquired, support-heavy:
**not profitable** at $12/₹499. The price is fine; that motion is not.

## 7. Kill criteria

Stop or pivot the hosted push if, after honest tests:

- Personalised WhatsApp audit batches (≥1,000 sends to agencies/warm
  leads) yield sent→paid <0.2% or block rate ≥1%.
- Agency outreach (≥100 qualified agencies) yields <2 signed partners
  or partners won't accept 30–50% share economics.
- Solo monthly churn >8% sustained, or annual uptake <20% on Growth/Agency.
- Support exceeds 0.3 human tickets/customer/mo at Solo despite deflection.
- Google verification/API approval denied or hosted model ruled non-compliant
  with no compliant workaround customers will pay for.
- CAC payback >12 months on the blended mix for two consecutive quarters.

## 8. Next experiments, ranked by cost

1. **Agency audit-hook WhatsApp/email batch** (₹2–5k): 200 agencies,
   personalised unanswered-review audit. Measure reply, demo, close.
2. **Annual-default pricing test** (₹0): default annual, monthly +25%,
   measure uptake and churn delta.
3. **Free GBP audit / reply-generator tool** (time only): SEO + lead
   magnet, measure visitor→signup vs 1.2% trial benchmark.
4. **MCP registry + GitHub launch** (time only): measure installs,
   stars, star→paid vs 0.5–3%.
5. **Managed-service bundle offer** (₹0): setup + first month replies,
   measure attach rate and willingness vs SaaS-only.
6. **CTWA capped test India** (₹10–20k): kill if Solo CAC >₹1,500.
7. **Product Hunt** once waitlist/audience exists; forecast zero revenue.

## Sources (checked 2027-01-02)

- Churn/conversion/margin benchmarks: ChartMogul, Baremetrics, First Page
  Sage, Unbounce, Aleph×Benchmarkit, SaaS Capital — via
  https://www.optimetricshub.com/guides/churn-rate-by-segment ,
  https://baremetrics.com/blog/saas-financial-benchmarks-by-baremetrics ,
  https://pathmonk.com/what-is-the-average-free-to-paid-conversion-rate-saas/ ,
  https://www.clickminded.com/landing-page-conversion-benchmark/ ,
  https://www.getaleph.com/answers/saas-gross-margin-2026
- Channel CAC: WhatsApp pricing/policy, SEO/MCP registry/GitHub/PH/Google
  Ads benchmarks — https://lakecipher.com/guides/whatsapp-business-api-pricing-india/ ,
  https://sbl.so/whatsapp/whatsapp-cold-outreach-reply-rates/ ,
  https://www.hedwigai.com/blog/mcp-registries ,
  https://tulvo.io/blog/product-hunt-launch-statistics ,
  https://www.adsforb2bsaas.com/benchmarks/b2b-saas-google-ads-benchmarks-2026/
- Costs: https://developers.cloudflare.com/d1/platform/pricing ,
  https://developers.cloudflare.com/workers-ai/platform/pricing/ ,
  https://developers.google.com/my-business/content/pricing ,
  https://razorpay.com/blog/razorpay-payment-gateway-pricing-explained/ ,
  https://goodpay.dev/articles/paddle-review/
- Competitor pricing: Reviewshake $29, NiceJob/GatherUp $95–99,
  Podium $399–599, Birdeye reported $299–449/location.

India SMB willingness/churn sources are syntheses, lowest confidence;
validate with the experiments above before scaling spend.
