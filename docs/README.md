# OpenGBiz docs

- [Deployment](deployment.md) — fresh deploy, upgrades, migrations, troubleshooting
- [Approval flow](approval-flow.md) — how exact-payload human approval works
- [MCP setup](mcp-setup.md) — connecting an agent, config examples, limits
- [Google approval](google-approval.md) — API access + OAuth verification, honestly
- [Google verification pack](google-verification-pack.md) — copy-paste submission kit: exact consent-screen values, scope justification, demo-video script, quota, checklist
- [OAuth 2.1 AS](oauth.md) — MCP OAuth for clients that require it (off by default)
- [Client scoping](client-scoping.md) — per-client scoped MCP tokens
- [Cron scheduler](cron-scheduler.md) — scheduled posts without a Cloudflare cron slot
- [Roadmap](roadmap.md) — honest feature status

Start with the [README](../README.md) for the 5-minute demo. Worked examples
(curl + MCP config) live in [`examples/`](../examples/).

- [Commercial plan](commercial-plan.md) — hosted pricing, funnel, payments, launch gates.
- [Architecture](architecture.md) — platform design, threat model, rate limiting, onboarding, launch gates.
- [Multi-tenancy](multi-tenancy.md) — org/user/role/plan design, tenant sessions, isolation invariants, launch gates (gated off, not deployed).
- [Billing](billing.md) — Paddle/Razorpay webhook + entitlement design, idempotency, reconciliation (no live keys, checkout not built).
- [Regional pricing + payments](payments-regional-pricing.md) — PPP bands, Razorpay/Paddle dual rail, geo pricing, entitlements.
- [Legal research 2027-01-02](research/2027-01-02-legal.md) — Google/FTC/DPDP/GDPR/tax/WhatsApp gates, not legal advice.
- [Portability research 2027-01-02](research/2027-01-02-portability.md) — competitor export teardown, switching-cost evidence, keep-as-proof verdict for settings portability.
- [Dashboard features](dashboard-features.md) — feature matrix and honest status.
- [WhatsApp approval](whatsapp-approval.md) — gated approval-surface design; reports never on WhatsApp.
- [Agency white-label](agency-white-label.md) — hosted white-label spec (gated).
- [MCP registry prep](mcp-registry.md) — registry submission prep and blockers.
- [Inbuilt AI drafts](ai-draft.md) — Workers AI default, BYOK/MCP, guardrails, cost/reply.
- [Review requests](review-requests.md) — compliant review link/QR/share kit, no gating or incentives.
- [Paste-a-review demo research 2027-01-02](research/2027-01-02-paste-a-review-demo.md) — free-tool wedge, Gemini baseline, generic-reply penalty, denial-of-wallet; keep-as-guardrail-demo verdict (live in code at `/try/`).
- [Benchmark SEO spec](research/2027-01-02-benchmark-seo-spec.md) — reply-rate pages, honest data tiers, publish gates (pages live in code at `/benchmarks/`).
- [Agency white-label](agency-white-label.md) — branding, client approval links, quorum (foundation gated).
- [Better Auth merge](better-auth-merge.md) — hosted tenant login plan + gated config foundation.
- [MCP registry](mcp-registry.md) — server.json/glama.json, validator, submission blockers.
- [App layout + PWA](app-layout.md) — mobile-first dashboard, installable PWA, TWA/Capacitor verdict.
