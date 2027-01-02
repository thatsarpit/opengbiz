<p align="center">
  <img src="assets/banner.svg" alt="OpenGBiz — free, agent-first Google Business Profile management on Cloudflare. Agents draft, humans approve every write." width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT"></a>
  <a href="https://workers.cloudflare.com/"><img src="https://img.shields.io/badge/runs%20on-Cloudflare%20Workers%20%2B%20D1-orange.svg" alt="Runs on Cloudflare Workers and D1"></a>
  <img src="https://img.shields.io/badge/runtime%20dependencies-0-blue.svg" alt="Zero runtime dependencies">
</p>

**OpenGBiz is free, agent-first Google Business Profile management on Cloudflare.**
Reviews, posts and weekly reports for every client location — your AI agent does
the work over MCP, and a human approves every single write before it publishes.
No server, no Docker, no per-location fee in core.

Built for agencies and operators managing many client profiles who want agents
to do the reading and drafting, without ever letting an agent publish on its own.

> **OpenGBiz** = Open Growth Biz. Built by [Arpit Bajpai](https://github.com/thatsarpit).
> MIT-licensed open source. Not affiliated with Google.

**Contents:** [Quickstart](#quickstart-5-minutes-to-the-demo) ·
[How approval works](#how-approval-works) · [Connect your agent](#connect-your-agent-mcp) ·
[Features](#features) · [Dashboard](#dashboard) ·
[Architecture](#architecture) · [Deploy your own](#deploy-your-own-free-tier) ·
[Google approval, honestly](#google-approval-honestly) ·
[Known limits](#known-limits) · [Roadmap](#roadmap) · [FAQ](#faq)

## Quickstart (5 minutes to the demo)

Two clocks, stated plainly: the demo below takes about five minutes. Google's
own API-access approval and OAuth verification — required before real client
data works — take days to weeks and are [explained honestly](#google-approval-honestly)
further down. No tool can skip them for you.

### 1. See it working (no Google account, no Cloudflare account)

```sh
git clone https://github.com/thatsarpit/opengbiz.git
cd opengbiz
npm test            # 338 tests, zero dependencies, no network/secrets
```

Then open [`dashboard-preview.html`](dashboard-preview.html) in any browser —
the full dashboard UI on fictional sample data, no server required.

### 2. Run the Worker locally

```sh
cp wrangler.example.toml wrangler.toml
cp .dev.vars.example .dev.vars
# Edit .dev.vars: set MCP_BEARER_TOKEN to any random value of 16+ characters,
# and APPROVAL_BEARER_TOKEN to a DIFFERENT random value (human-held, below).
npx wrangler dev
```

Wrangler is deliberately not a dependency of this repo; `npx wrangler` fetches
it on first use. Then open:

| URL | What you get |
|---|---|
| `http://localhost:8787/health` | `{"ok":true,"service":"gbp-api","app":"OpenGBiz","version":"2.37.0",...}` |
| `http://localhost:8787/demo` | Sample weekly report JSON (fictional café) |
| `http://localhost:8787/dashboard` | Dashboard UI on sample data |
| `http://localhost:8787/docs` | Built-in tool/endpoint docs page |

`/mcp` needs the bearer token you just set — demo data, but the endpoint itself
is authenticated:

```sh
curl -s http://localhost:8787/mcp \
  -H "Authorization: Bearer $MCP_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"gbp_weekly_report","arguments":{"client_id":"demo"}}}'
```

Demo mode is read-only sample data: Google writes and `gbp_set_client_voice`
for the `demo` client are blocked in code.

## How approval works

The agent can read and draft freely. It cannot publish. Every Google write —
review replies (including 1–3★), posts, media, profile edits, notification
settings, and queueing a scheduled post — needs a single-use approval for the
exact payload:

1. The agent drafts the exact write arguments.
2. A human reviews them and creates the approval. The approval token never
   reaches the agent:

   ```sh
   curl -s https://<your-worker>/approvals \
     -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN" \
     -H "content-type: application/json" \
     -d '{"tool":"gbp_reply_review","payload":{
           "client_id":"acme-cafe",
           "account_location":"accounts/123/locations/456",
           "review_id":"accounts/123/locations/456/reviews/789",
           "comment":"Thank you for visiting — see you again soon!"}}'
   # → {"approval_id":"…","expires_in_minutes":15,"preview":"…","summary":"…"}
   ```

   Check `preview`/`summary`: right business, right text, right target.
3. The agent calls the tool with the same arguments plus `approval_id`, within
   15 minutes. The Worker hashes the canonical payload (SHA-256); any change,
   reuse, or expiry is rejected, and consumption is atomic. All validation and
   reply guardrails run *before* the approval is consumed, so a malformed
   payload never burns a human approval.

Scheduled posts are approved at queue time; the cron trigger publishes them later.

Treat `approval_id` as a capability: pass it only to the executing agent,
never log or share it. Full walkthrough: [`examples/approval-flow.sh`](examples/approval-flow.sh)
and [docs/approval-flow.md](docs/approval-flow.md).

## Connect your agent (MCP)

```text
Endpoint:  POST https://<your-worker>/mcp
Header:    Authorization: Bearer <MCP_BEARER_TOKEN>
```

Streamable-HTTP MCP (legacy handshake era): protocol-version negotiation
(`2025-03-26`/`2025-06-18`/`2025-11-25`), `initialize`, `tools/list`,
`tools/call`, `ping`, `notifications/*` → 202, empty `resources/list` /
`prompts/list`, tool annotations + `structuredContent` (no GET/SSE stream).
Any client that can send a Streamable-HTTP POST with a static bearer <redacted>
can connect, for example:

```json
{
  "mcpServers": {
    "opengbiz": {
      "url": "https://<your-worker>/mcp",
      "headers": { "Authorization": "Bearer <MCP_BEARER_TOKEN>" }
    }
  }
}
```

Give the agent **only** the MCP token. The approval token stays human-held —
that separation is what makes approval real. For multi-agent setups, issue
**per-client scoped tokens** (`POST /scoped-tokens`, approval bearer only;
see [docs/client-scoping.md](docs/client-scoping.md)) or enable the built-in
**OAuth 2.1 authorization server** for MCP clients that require OAuth
(off by default, `mcp:read`/`mcp:propose` scopes — no OAuth scope can
approve writes; see [docs/oauth.md](docs/oauth.md)). Per-client setup
configs (Muse, Codex, Cursor, Claude Code, Executor) are in
[docs/mcp-setup.md](docs/mcp-setup.md); they are config guidance, not yet a
verified end-to-end client matrix. See also
[`examples/mcp-config.json`](examples/mcp-config.json).

## Features

39 MCP tools, grouped by what they do. Writes are approval-gated; reads are not.

| Area | Tools | Notes |
|---|---|---|
| Clients & health (read) | `gbp_list_clients`, `gbp_client_status`, `gbp_health`, `gbp_token_alerts`, `gbp_onboarding_status` | Token status, expiry warnings, onboarding + binding checklist (connected/bound/verified/completeness/first sync/approval token; unknown ≠ fail) + next step |
| Discovery (read) | `gbp_list_accounts`, `gbp_list_locations` | Accounts and locations per connected client |
| Reviews (read/draft) | `gbp_list_reviews`, `gbp_draft_replies`, `gbp_reply_templates`, `gbp_review_request_kit` | Compliant review-request kit: Google-issued link, same-ask en/Hinglish/Hindi message, WhatsApp/SMS/mail share links, QR payload; prepares only, sends nothing, no gating/incentives.  Summary + pagination/filter/search/sort, unreplied count, rating trend over fetched reviews (labelled sample-capped); bulk drafts, low-star first, per-client voice/language (en/Hinglish/Hindi) |
| Insight (read) | `gbp_profile_audit` (incl. completeness score with honest unknown fields), `gbp_competitor_snapshot`, `gbp_performance`, `gbp_search_keywords`, `gbp_weekly_report` | Audit score 0–100 + fixes; weekly report v2 (rating delta, unreplied aging, post cadence, completeness baseline, next actions; unfetched sections report unknown); competitor data is public caller-supplied only, labelled — no scraping |
| Posts & media (read) | `gbp_list_posts`, `gbp_posts_operator`, `gbp_list_media`, `gbp_list_scheduled_posts` | Operator view merges scheduled queue + published posts per location (filter/sort/search; unknown state never shown as live) |
| Writes (approval-gated) | `gbp_reply_review`, `gbp_delete_reply`, `gbp_create_post`, `gbp_update_post`, `gbp_delete_post`, `gbp_schedule_post`, `gbp_upload_media`, `gbp_create_media`, `gbp_delete_media`, `gbp_update_location`, `gbp_update_attributes`, `gbp_set_notifications`, `gbp_disconnect_client` | Exact-payload approval, single-use, 15-minute expiry, stamped with the client's connection epoch (migration `0007`): disconnect/reconnect invalidates every prior approval/proposal atomically; disconnect revokes the grant, deletes the stored token, cancels queued posts/proposals |
| Internal config (bearer + audit) | `gbp_set_client_voice`, `gbp_cancel_scheduled_post`, `gbp_propose_write`, `gbp_list_proposals`, `gbp_save_report_snapshot`, `gbp_list_report_snapshots` | No Google write; still authenticated and audited. Proposals are pending drafts for human decision — never approvals. Report snapshots persist PII-stripped weekly metrics; deltas only within the same connection epoch |

Plus, outside MCP: signed single-use OAuth connect links per client, a public
demo dashboard, `/docs` and `/openapi.json`, Pub/Sub event storage, scheduled
post publishing via cron, encrypted refresh tokens (AES-256-GCM, bound to
client), audit logging, and reply guardrails. Switching in or out is
file-based: a checksummed exit bundle to leave, and preview-only competitor
CSV importers (`/switch/`, `scripts/switcher-import-preview.mjs`) to arrive —
opted-out contacts stay suppressed, consent is never inferred, and importing
sends and posts nothing. Try it with no sign-up at `/try/`: paste a review,
get three guardrail-checked reply drafts (English/Hinglish/Hindi) — the
preview is deterministic, stores nothing, and no AI provider sees the text.
Agencies get a white-label client report design at `/client-report/`:
one expiring, no-login, aggregate-only link per client under the agency
brand (fictional sample live; per-link revocation and access audit are
built and tested in the repo, real per-client links ship with hosted
tenancy once its launch gates pass).

Tool-schema note: several args are marked optional in the schema but required
in practice for real (non-demo) clients — `account_location`
(reviews/drafts/posts/media/report), `location`+`start`+`end`
(`gbp_performance`), `start_month`+`end_month` (`gbp_search_keywords`),
`you`+`competitors` (`gbp_competitor_snapshot`).

## Dashboard

<p align="center">
  <img src="assets/dashboard-demo-desktop.svg" alt="OpenGBiz dashboard in demo mode on fictional sample data: rating and unreplied-review KPIs, profile-completeness gaps, and a reviews inbox with draft replies awaiting human approval." width="100%">
</p>

Real screenshot of the committed demo UI (fictional café, labelled sample
data — regenerate with `node scripts/preview.mjs` +
`node scripts/capture-screenshots.mjs`).

Two surfaces, honestly labelled:

- **`GET /app` — live, authenticated, read-only.** Log in with the human-held
  `DASHBOARD_BEARER_TOKEN` (distinct from MCP + approval tokens; exchanged
  once for an 8-hour HttpOnly session cookie, CSRF/origin-checked). Real
  clients, reviews inbox, normalised performance/keywords, approval/audit
  counts and health — with skeleton, empty, error and stale states, dark/light,
  responsive and keyboard-accessible, plus a command palette (Ctrl/Cmd-K),
  toasts, sortable clients table, reviews sort + rating-trend sparkline and
  profile-completeness fields. The approvals view shows the real proposal
  queue (migration `0006`) read-only: it cannot approve or write to Google —
  decisions stay on the approval token (`POST /proposals/{id}/approve|reject`),
  so a stolen dashboard session cannot publish. `/app` fails closed (503)
  until its token is set.
- **`GET /dashboard` — public demo.** The same no-build-step UI on fictional
  sample data only, clearly labelled, zero secrets, no network calls. A
  standalone copy is committed as
  [`dashboard-preview.html`](dashboard-preview.html) (regenerate with
  `node scripts/preview.mjs`) so you can open it without deploying anything.

## Architecture

```mermaid
flowchart LR
  Agent[AI agent] -->|MCP JSON-RPC + MCP bearer| Worker[Cloudflare Worker]
  Human[Human approver] -->|separate approval bearer| Worker
  Client[Client business] -->|signed OAuth connect link| Worker
  Worker --> D1[(D1: encrypted tokens, approvals,<br/>audit, scheduled posts, events)]
  Worker --> Google[Google Business Profile APIs]
  PubSub[Google Pub/Sub push] -->|OIDC token or x-pubsub-secret header| Worker
  Cron[Cron every 15 min] -->|publish due approved posts| Worker
```

```mermaid
sequenceDiagram
  participant A as AI agent (MCP token)
  participant H as Human (approval token)
  participant W as Worker
  participant G as Google APIs
  A->>W: read reviews / draft reply
  A-->>H: exact payload to review
  H->>W: POST /approvals (exact payload)
  W-->>H: approval_id + preview (15 min, single-use)
  H-->>A: approval_id
  A->>W: tools/call gbp_reply_review + approval_id
  W->>W: validate, hash-check, consume approval atomically
  W->>G: publish reply
  W-->>A: result
```

Stateless Worker + D1. Cloudflare free-tier limits (checked Dec 2026, per
account, shared with your other Workers): Workers 100k requests/day, 10ms
CPU/request; D1 5M rows read/day, 100k rows written/day, 500MB/db. Dozens of
agency clients should fit — that is an estimate, not a load test.

### Security model in one paragraph

Separate bearer tokens per lane (MCP, approval, dashboard, plus optional OAuth-operator, cron and Pub/Sub secrets, and per-client scoped tokens): the agent-held `MCP_BEARER_TOKEN` can read, draft
and execute *approved* writes; the human-held `APPROVAL_BEARER_TOKEN` mints
approvals and client connect links. They must differ (16+ chars each) or
approvals fail closed with 503. Refresh tokens are stored AES-256-GCM
encrypted, bound to the client id. Connect links are signed, expiring and
single-use. `/pubsub` auth is one explicit mode, never either/or: set both
`PUBSUB_OIDC_AUDIENCE` + `PUBSUB_OIDC_SERVICE_ACCOUNT` to require a
Google-signed OIDC push token (shared secret then never accepted), or leave
both unset for the `x-pubsub-secret` header via your own relay. A secret in
the URL is rejected outright — secrets in URLs leak into logs.
Details and operator rules: [SECURITY.md](SECURITY.md).

### HTTP endpoints (not MCP tools)

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /`, `/health`, `/demo`, `/dashboard`, `/docs`, `/openapi.json`, `/privacy`, `/terms`, `/robots.txt`, `/sitemap.xml` | public | Landing, health, demo data/UI, docs, legal pages (exact OAuth consent-screen URLs; legacy `/gbp`, `/gbp/privacy` redirect to `/`, `/privacy`) |
| `GET /login`, `/launches` | public | Redirect to `/app` |
| `GET /.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `POST /oauth/register`, `GET/POST /oauth/authorize`, `POST /oauth/token`, `POST /oauth/revoke` | OAuth (off unless `OAUTH_OPERATOR_TOKEN` set) | OAuth 2.1 AS for MCP clients (docs/oauth.md) |
| `POST /scoped-tokens`, `POST /scoped-tokens/{id}/revoke` | approval bearer | Issue/revoke per-client scoped MCP tokens |
| `POST /internal/cron/run-scheduled` | cron bearer | External scheduler trigger (docs/cron-scheduler.md) |
| `GET /app`, `/api/dashboard/*` | dashboard session cookie | Live read-only dashboard (real data) |
| `GET /connect`, `GET /oauth/callback` | signed link | Client OAuth connection flow |
| `POST /mcp` | MCP bearer | JSON-RPC MCP (`initialize`, `tools/list`, `tools/call`) |
| `POST /proposals` | MCP bearer | Agent files a pending proposal (exact payload, validated) — NOT an approval; approval bearer rejected here |
| `POST /approvals`, `GET /proposals`, `POST /proposals/{id}/approve\|reject`, `POST /clients/{id}/disconnect`, `POST /connect-link`, `POST /client-bindings` | approval bearer | Mint approvals; decide proposals (approve mints the hash-bound single-use 15-min approval); disconnect clients; mint signed connect links; set location allowlists |
| `POST /pubsub` | OIDC bearer (both `PUBSUB_OIDC_*` set) **or** `x-pubsub-secret` header (neither set) | Stores pushed events in D1, deduped on messageId; sends no alert yet; disabled (503) until configured; partial OIDC config fails closed |

Any other path returns 401 without the MCP bearer, or an endpoint list with it.

## Deploy your own (free tier)

Prerequisites: Node 18+, a Cloudflare account. Wrangler via `npx` (not a
dependency of this repo). There is intentionally **no one-click deploy
button**: this repo ships `wrangler.example.toml` (your real `wrangler.toml` is
gitignored), and a button cannot create your D1 database, run migrations, or
set your secrets. The manual path below is short and is the tested shape.

> **Before deploying or upgrading:** apply new migrations first; confirm
> `GOOGLE_CLIENT_SECRET` is stored as a Worker **Secret** binding (never a
> plain variable) and rotate any secret that was ever exposed in plaintext;
> confirm `APPROVAL_BEARER_TOKEN` is set, 16+ chars, and different from
> `MCP_BEARER_TOKEN` — approvals fail closed (503) otherwise.

1. **Config.** `cp wrangler.example.toml wrangler.toml`. The example includes
   the `*/15 * * * *` cron trigger that publishes due approved scheduled
   posts, and `[vars] GOOGLE_APP_STATUS = "testing"` (flip to `"production"`
   only after Google verification passes; it controls token-expiry warnings,
   not Google behaviour).
2. **Database.** Create D1 and paste its id into `wrangler.toml`:
   ```sh
   npx wrangler d1 create opengbiz
   ```
   Then apply migrations **in order** (`0001` → `0010`, before deploying
   code that needs them). Fresh database: all ten. Upgrading: only the
   new ones — `0003`, `0005`, `0006`, `0007` and `0010` contain
   `ALTER TABLE` and must run exactly once; re-running them errors.
   Prefer tracked `npx wrangler d1 migrations apply opengbiz --remote`
   (see DEPLOY.md §3), which records what has run:
   ```sh
   npx wrangler d1 execute opengbiz --remote --file=migrations/0001_init.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0002_features.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0003_security.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0004_indexes.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0005_client_bindings.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0006_proposals.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0007_connection_epoch.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0008_oauth.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0009_scoped_tokens.sql
   npx wrangler d1 execute opengbiz --remote --file=migrations/0010_epoch_pubsub_snapshots.sql
   ```
3. **Secrets** (Secret bindings, never plain variables, never committed):
   ```sh
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put MCP_BEARER_TOKEN        # agent-held, 16+ chars
   npx wrangler secret put APPROVAL_BEARER_TOKEN   # DIFFERENT, human-held
   npx wrangler secret put DASHBOARD_BEARER_TOKEN  # DIFFERENT again; enables /app
   npx wrangler secret put TOKEN_ENCRYPTION_KEY    # openssl rand -base64 32
   npx wrangler secret put PUBSUB_SECRET           # optional; /pubsub secret mode
   npx wrangler secret put OAUTH_OPERATOR_TOKEN    # optional, 32+ chars, distinct; enables OAuth AS
   npx wrangler secret put CRON_BEARER_TOKEN       # optional, 32+ chars, distinct;
   # enables POST /internal/cron/run-scheduled for external schedulers
   # (accounts with no free Cloudflare cron slot; docs/cron-scheduler.md)
   # …or OIDC mode instead: PUBSUB_OIDC_AUDIENCE + PUBSUB_OIDC_SERVICE_ACCOUNT
   # (both or neither; see DEPLOY.md §6 — never either/or)
   ```
4. **Deploy and verify.**
   ```sh
   npx wrangler deploy
   curl -s https://<your-worker>/health   # expect {"ok":true,...,"version":"2.37.0"}
   ```
   Then open `/demo` and `/dashboard` on your Worker URL, and register
   `https://<your-worker>/mcp` with the bearer header in your MCP client.
5. **Connect a client.** Mint a link with the approval bearer and send the
   returned signed, single-use, expiring `connect_url` to the client:
   ```sh
   curl -s https://<your-worker>/connect-link \
     -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN" \
     -H "content-type: application/json" \
     -d '{"client_id":"acme-cafe","label":"Acme Café","expected_email":"owner@acme.example"}'
   ```
   Options: `expected_email` binds the link to one Google account (a different
   account is rejected; this also adds the conditional `openid email` OAuth
   scopes so the account can be checked), `ttl_hours` sets link lifetime
   (1–72, default 24), and `reconnect: true` is required if the client is
   already connected (otherwise 409). Slugs `demo`, `admin` and `system` are
   reserved. Old unsigned `/connect?client_id=...` links do not work.

Troubleshooting: approvals returning 503 → approval token unset, under 16
chars, or equal to the MCP token. 401 on `/mcp` → wrong/missing MCP bearer.
Google quota errors / quota 0 → Business Profile API access not yet approved.
Clients disconnecting after ~7 days → your OAuth app is still in Testing mode.
More: [docs/deployment.md](docs/deployment.md).

## Google approval, honestly

Google does not give Business Profile API access instantly, to anyone. Two
separate gates:

1. **API access approval.** Create a Google Cloud project and submit Google's
   "Application for Basic API Access" for the Business Profile APIs (project
   number + use case). Prerequisites Google checks: a verified Business
   Profile (60+ days old helps/is expected) with a live website listed,
   submitted by a profile owner/manager. Until approved, API quota is 0 and
   calls fail. Approval can take days to weeks.
2. **Enable the APIs this code calls:** My Business Account Management, My
   Business Business Information, Google My Business (legacy v4:
   reviews/posts/media), Business Profile Performance, My Business
   Notifications. Create an OAuth web client with redirect URI
   `https://<your-worker>/oauth/callback`. Scope requested:
   `https://www.googleapis.com/auth/business.manage` (sensitive) — plus
   `openid email` **only** when a connect link is bound to an
   `expected_email`, so declare those in Google Data Access too if you use
   that option.
3. While your OAuth app is in **Testing**, refresh tokens expire in **7 days**
   and only listed test users can connect. Fine for a pilot, not for paying
   clients.
4. For production: publish the app and pass Google verification (homepage,
   privacy policy, scope justification, demo video) for the sensitive
   `business.manage` scope, then set `GOOGLE_APP_STATUS=production` and
   reconnect each client once.
5. Each client connects with one Allow click via a signed single-use link
   minted by `POST /connect-link`. Manager-invite mode still needs one OAuth
   connection: the client invites your Google account as Manager on their
   profile, and you connect that account once (one grant, many locations).

We document this instead of hiding it. Longer guide:
[docs/google-approval.md](docs/google-approval.md).

## Why not the alternatives?

Qualitative comparison only — vendor pricing changes often and several tools
don't publish list prices, so check their sites for current numbers rather
than trusting a table here.

| | OpenGBiz | Hosted review platforms | Self-hosted open-source GBP tools |
|---|---|---|---|
| Price model | Free, MIT; Cloudflare free tier | Per-location subscription | Free code; you run a server |
| Deploy | Cloudflare Workers + D1, no server/Docker | SaaS only | Typically Docker + a database server |
| Agent access | 39 MCP tools, multi-client | AI reply features inside their UI | Varies; MCP support varies |
| Approval safety | Exact-payload hash, single-use, 15-min, separate human token | Approval usually optional/in-app | Approval inbox in some |
| Reports | Weekly text + structured data via MCP/dashboard | Built-in dashboards | Built-in dashboards |

## Known limits

Current as of v2.37.0 (2027-01-02). Verified locally with the test suite and
direct demo endpoint/tool exercise; not yet verified against a live public
deployment.

- **No email or WhatsApp report/alert sending.** `gbp_weekly_report` returns
  text + structured data via MCP and the dashboard; delivery is up to you.
- **Performance/keywords are normalised in reports/dashboard** (impressions
  desktop/mobile x maps/search, previous-period deltas, below-threshold
  keywords shown as such, never 0); the `gbp_performance` /
  `gbp_search_keywords` MCP tools still return raw Google JSON.
- **No new-review alert sending yet:** `/pubsub` stores pushed events in D1;
  triage (v2.34.0), a dedupe/digest/cap delivery planner (v2.35.0) and
  prefs wiring + a gated sender design (v2.36.0) and recipient
  verification (v2.37.0: confirmed opt-in, hashed single-use tokens,
  suppression, scope-bound eligibility; registry not stored yet) exist
  and preview in the dashboard, but nothing notifies anyone and there is no
  polling job (cron only publishes scheduled posts).
- **Approval = human-held token, not proven human:** the approval bearer is
  separate from the MCP bearer, but whoever holds it can approve; there is no
  per-user identity yet. Approvals show the full unclipped payload (exact +
  canonical + executed form) and unknown payload fields are rejected; clients
  can be bound to an account/location allowlist (`POST /client-bindings`,
  migration 0005) so one client's token cannot touch another's location.
  Unbound legacy clients are allowed with a warning in the approval response.
- **Global MCP bearer still exists:** the global agent token can read/write
  every client (agency-admin model) — do not hand it to clients. Prefer
  per-client scoped tokens (`POST /scoped-tokens`, migration `0009`,
  enforced per tool call) or the OAuth 2.1 AS (`mcp:read`/`mcp:propose`,
  migration `0008`) for narrower agents; neither can approve writes.
- **Rate limits are best-effort in-isolate** (auth failures, approvals,
  connect, pubsub, MCP). Add a Cloudflare WAF rate-limiting rule for hard
  enforcement.
- **`/pubsub` OIDC is opt-in and not yet live-verified:** with both
  `PUBSUB_OIDC_*` vars set, push tokens are verified as Google-signed
  (RS256/JWKS, exact audience + service account) and the shared secret is
  never accepted; this has only been exercised against test keys, not a
  live Google push delivery. Without them, the shared-secret header (via a
  relay you control) is the only check. Events are stored, never alerted.
- **Disconnect:** `POST /clients/{id}/disconnect` (approval bearer) or the
  approval-gated `gbp_disconnect_client` tool revokes the Google grant (best
  effort), deletes the stored token value, marks the client revoked and
  cancels queued posts/pending proposals and bumps the connection epoch, so
  approvals/proposals minted before a disconnect/reconnect can never execute
  after it (pre-`0007` approvals/proposals likewise fail closed).
- **No Q&A management:** Google's Business Profile Q&A API is not called by
  this code (no tool exists), so questions/answers cannot be listed or
  answered here — use the Google Maps/Business Profile UI. Adding it needs
  the Q&A API enabled + quota under the same Basic API Access approval; it is
  deliberately not faked with scraped or sample data.

## Roadmap

- [x] Authenticated real-data dashboard (`/app`, read-only; `/dashboard` stays public demo)
- [x] Per-client MCP scoping (scoped tokens + OAuth 2.1 AS, v2.12.0)
- [ ] Per-approver identity (approval is still one human-held bearer)
- [ ] New-review alert sender (Pub/Sub OIDC verification shipped opt-in in
      v2.10.0, pending live-delivery verification; triage + delivery planner
      shipped v2.34.0–v2.37.0 — sender execution and alerted-state/recipient
      storage still to do)
- [x] Normalised performance/keywords inside weekly reports + dashboard
- [x] Approval-queue proposals + revoke/disconnect tool
- [ ] Q&A via Google's Q&A API once enabled/quota-approved (see Known limits)
- [x] MCP Streamable-HTTP conformance (`ping`/`notifications`, v2.11.0)
- [ ] Verified third-party client matrix + GET/SSE stream
- [x] External cron trigger for accounts with no free cron slot (v2.14.0)

Not planned: fake/gated reviews, email/WhatsApp report sending in core,
per-location pricing in core.

## FAQ

**Is it really free?** Yes — MIT code, Cloudflare free tier, no per-location
fee in core. Your costs are your time and Google's approval process.

**Do I still need Google approval?** Yes. Google gates Business Profile API
access and sensitive-scope verification for every deployment; see
[Google approval, honestly](#google-approval-honestly).

**Can an AI publish without a human?** No. Every Google write needs a
single-use, exact-payload human approval, and the agent-held MCP token cannot
mint approvals — provided the approval token stays human-held.

**Does it send reports by email or WhatsApp?** No. Reports come back as text +
structured data over MCP (and demo data in the dashboard); delivery is yours
to wire up.

**Is the dashboard real client data?** `/app` is, behind its own human-held
login token, read-only. `/dashboard` is public demo mode on fictional sample
data. Neither can publish — writes still need human approval.

**Is this affiliated with Google?** No. OpenGBiz (Open Growth Biz) is an
independent open-source project for Google Business Profile management.

## Contributing

Issues and PRs welcome — see [CONTRIBUTING.md](CONTRIBUTING.md). Ground rules
that never bend: no secrets or client data in the repo, demo data stays
fictional, every Google write stays approval-gated, and no fake, gated or
suppressed reviews, ever. Security reports: [SECURITY.md](SECURITY.md).
Changes: [CHANGELOG.md](CHANGELOG.md). Docs index: [docs/](docs/README.md).

## License

MIT © 2027 Arpit Bajpai. See [LICENSE](LICENSE).
