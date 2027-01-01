# OpenGBiz platform architecture

How the hosted product is built so it stays cheap, safe, and easy to join.
Self-hosted installs run the same Worker with operator bearers; the hosted
product adds tenants, Better Auth accounts, and billing on top — never a
fork. Code references are to this repo.

## 1. Shape

```
Browser / agent / Google
        │  HTTPS only, HSTS, strict CSP, no external resources
Cloudflare edge ── WAF + rate-limiting rules + Bot Fight (config, §5)
        │
Worker (src/worker.mjs) ── one deployable, lanes separated by token type
  ├─ public:  / landing · /start · /pricing · /dashboard (demo, labelled)
  ├─ tenant:  /app dashboard (session) · onboarding · billing
  ├─ agent:   /mcp (bearer / scoped token / OAuth 2.1, src/oauth.mjs)
  ├─ human:   /approvals · /proposals approve/reject (approval lane only)
  └─ machine: /pubsub (OIDC or secret) · /internal/cron · webhooks
        │
D1 (gbp_* tables) ── clients, approvals, proposals, audit, OAuth, snapshots
Google Business Profile APIs ── per-client OAuth refresh token, AES-GCM
                                encrypted at rest, epoch-bound (§3)
```

Principles: one Worker, no servers to babysit; every write to Google is
approval-gated by a human; every lane token is distinct and reuse fails
closed; unknown ≠ fail in status reporting; honest limits over fake polish.

## 2. Identity lanes (never merge them)

| Lane | Holder | Can | Cannot |
|---|---|---|---|
| Tenant session (Better Auth) | customer | own org only: dashboard, connect, approve own drafts, billing | other tenants, operator actions |
| Approval bearer | human operator | mint/consume approvals, scoped tokens | read via MCP |
| MCP bearer | agent | read + propose | approve, publish |
| Scoped token `ogb1.…` | agent, per-client | named clients only, lane-scoped | anything outside its client list |
| OAuth 2.1 (`mcp:read`/`mcp:propose`) | agent client | scoped MCP | approve — no scope can |
| Dashboard bearer | operator viewer | read-only `/app` | write |
| Cron / PubSub tokens | machines | their one endpoint | everything else |

Operator bearers must never reach tenants. Hosted tenants get roles
(owner/admin/approver/viewer) inside their org; the approval *gate* stays,
the shared approval *token* does not.

## 3. Multi-tenant isolation

- Every tenant-owned row carries `org_id`; every query filters by it.
  Location bindings are exact `accounts/{id}/locations/{id}` — never
  account-wide — and a location binds to exactly one org (duplicate =
  blocked state, no leak of the other org's identity).
- Google refresh tokens: AES-GCM encrypted, per client, revocable;
  disconnect bumps the connection epoch so approvals/proposals/scheduled
  posts minted under the old connection die atomically.
- Cross-tenant tests are release blockers: tenant A token/session against
  tenant B ids must 404 (not 403 — existence is information).
- Secrets: Cloudflare Secret bindings only, distinct per lane, rotation
  runbook in `DEPLOY.md`. `TOKEN_ENCRYPTION_KEY` rotation = every client
  reconnects; treat as break-glass.

## 4. Onboarding (value before payment, payment before publishing)

State machine: `src/onboarding-flow.mjs`. Signup is Google one-tap or
magic link (Better Auth, identity only) — GBP `business.manage` is a
separate incremental consent, never bundled into signup. Then: connect
Google → pick exact locations → preview (audit + 3 real drafts, free) →
checkout (Paddle international / Razorpay India) → first drafts approved
→ activated. No open free trial: at $12 it invites quota farming; the
preview + 14-day money-back guarantee removes the trust friction instead.
Every state is resumable cross-device via server-side state + signed deep
link; blocked reasons each carry one concrete next action. Entitlements
derive from billing + connection status, never from onboarding state.
Webhooks are the source of truth for payment — the checkout redirect
proves nothing. North star: % signups reaching first approved draft
posted within 24h.

## 5. Rate limiting & abuse

Three layers (`src/rate-limit.mjs`):

1. **Cloudflare WAF rate-limiting rules** (edge config, custom domain
   only): hard wall for credential stuffing and floods. Free plan has one
   rule — spend it as a coarse flood cap (~50 req/10s/IP on `/mcp`,
   `/oauth/*`, `/pubsub`, login). Blocked requests never consume Worker
   quota. Bot Fight Mode on; route fail-closed (fail-open bypasses the
   Worker entirely). Turnstile on signup/login if abused.
2. **Workers Rate Limiting bindings** (primary, per-colo, approximate):
   `bindingGate`, weighted `delta` for expensive tools. No D1/KV quota.
3. **In-isolate composite limiter** (always on, self-host fallback):
   per-IP **and** per-principal **and** per-tenant (`RATE_POLICIES`).
   IP-only punishes NATs — offices and carriers are our customers — and
   ignores a stolen key used from many IPs; principal-only ignores
   stuffing. IPv6 keys truncate to /64 (`ipKey`). Rejections record
   nothing, return `429` + accurate `Retry-After`.
4. **D1 durable counters** for low-frequency security events only
   (auth failures, DCR, login, magic link): atomic upsert on
   `(lane, key_hash, window_start)`, cron-pruned. Never per MCP read —
   free D1 writes are 100k/day and audit inserts already draw on them.
   KV is rejected for counters (1k writes/day, ~60s consistency);
   Durable Objects only if billing-grade exact quotas arrive.

Valid credentials always bypass auth-fail counters (every lane, incl.
OAuth/scoped) so failure caps cannot become a lockout-DoS. DCR is the
cheapest DoS: tighten to 3/hr/IP, 20/day global, 100 ungranted cap,
7-day ungranted expiry, redirect-host dedupe. Order per request: cheap
IP gate → verify credential → principal/tenant gate → weighted cost.

Auth lanes fail closed on limiter-infra error; read lanes fail open.
Failed-auth attempts are counted separately and never lock out a valid
token holder. Dynamic client registration is capped per IP/hour and DCR
clients expire. Webhooks: signature first, then limit, then idempotency
key dedupe — never process unsigned bodies. Body-size caps are checked
from `Content-Length` before reading; streaming caps are queued work.

## 6. Threat model (top risks)

| Threat | Mitigation in code | Residual / queued |
|---|---|---|
| Agent publishes without human | approval gate, exact-payload hash, single-use, 15-min expiry, epoch binding | — |
| Stolen MCP/scoped token | per-principal+tenant limits, scoped client lists, revocation, audit | anomaly alerts on read volume |
| Credential stuffing / magic-link spam | composite limits, auth-fail counter, WAF rules, hashed principal keys | Turnstile on signup if abused |
| Cross-tenant data leak | org_id filters, exact bindings, 404 semantics | tenant-isolation test suite (release blocker) |
| OAuth/DCR abuse | PKCE S256 mandatory, redirect validation, DCR cap+expiry, scope narrowing sticky | per-client OAuth grants scoping |
| Webhook forgery/replay | signature verify, event-id dedupe, amount/plan/org match | — |
| SSRF via profile/media URLs | public-HTTPS validation, deep URL scan (`security.mjs`) | — |
| Google token theft from DB | AES-GCM at rest, key as Secret binding | KMS envelope encryption at scale |
| Quota exhaustion (Google/AI) | preview caps (3 drafts), per-tenant limits, proposal flood caps | per-plan AI budget meters |
| Insider/operator error | lane separation, audit log 90d, rollback versions | two-person rule for secret rotation |
| Cross-tenant leak via new tenant surface | org/roles + org_id SQL predicates + 404 semantics in code, gated OFF, migration draft unapplied (docs/multi-tenancy.md) | **P0 before enabling**: apply draft, IDOR test matrix vs staging, mandatory binding (NULL = deny hosted) |
| Master key compromise | AES-GCM, HKDF subkeys, AAD=client_id | **P0**: envelope encryption per tenant, key versioning/rotation |
| Duplicate Google post on ambiguous timeout | atomic claims, dedupe | reconcile-by-listing; approval consumed after write or re-issuable |
| Noisy tenant burns shared Google quota | per-tenant limits, proposal caps | Queues + per-tenant concurrency + quota budgeter |
| Audit tampering / weak attribution | audit log, 90d retention | actor/tenant/request-id stamps, append-only export, hash chain |

## 7. Data, backups, DR

D1 is the only store. Pre-migration private export before every schema
change (contains encrypted tokens — treat as secret, chmod 600, never
share). Migrations are ordered, tracked, run-once ones flagged; code
degrades honestly pre-migration (`migration_required` 503). Retention:
audit/events 90 days, snapshots 2 years, abandoned unpaid orgs deleted
after 90 days (preview data + tokens). Restore = re-import export +
redeploy previous Worker version; RTO target < 1h, RPO = last export —
tighten to scheduled exports before charging at scale.

## 8. Async work

Cron (or external trigger where the account has no cron slot) publishes
due *approved* scheduled posts and runs housekeeping; one shared
`runCronJobs` body so paths cannot drift. Jobs are idempotent: claim
with epoch + attempts, retry only 429/5xx/network, fail closed otherwise.
Queues (Cloudflare Queues) are the next step when sync/report volume
outgrows cron batches — producers must carry idempotency keys from day
one. Pub/Sub dedupe is composite (message + subscription + payload hash).

## 9. Observability

`/health` reports version, cron freshness, OAuth configured — no secrets,
no tenant data. Audit log records lane actions (who/what/when, never
token values). Funnel metrics per onboarding state + blocked reason;
webhook lag p95; preview→paid conversion; refund rate. Alert on:
auth-fail spikes, cron stale, Google quota errors, payment webhook
failures. Logs must never contain bearer tokens, refresh tokens, or
review text beyond ids.

## 10. Billing entitlements

Plans in one source of truth (`src/config.mjs` PLANS; entitlement limits
derive from it in `src/tenancy.mjs`). Webhook/entitlement layer is
implemented gated-off in `src/billing.mjs` — see [billing.md](billing.md)
for signature, checkout-intent linkage, idempotency and reconciliation.
Paddle is merchant
of record internationally (tax handled); Razorpay for India INR/UPI.
INR pricing locked to India billing country at checkout (PPP
anti-arbitrage). Past-due: 7-day grace, publishing paused, drafts
viewable. Cancelled: read-only 30 days, then export/delete. Location
overage is explicit ($4/₹199 per extra), never silent.

## 11. Launch gates (honest)

Before charging strangers: Google OAuth verification + GBP API quota
(Testing-mode refresh tokens expire ~7 days), tenant-isolation tests,
privacy/terms/support live, scheduled D1 exports, WAF rules applied,
CA sign-off on GST/export. Until then: cohorts confirmed before payment,
landing says so plainly.
