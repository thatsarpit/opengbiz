# OpenGBiz

[![CI](https://github.com/thatsarpit/opengbiz/actions/workflows/ci.yml/badge.svg)](https://github.com/thatsarpit/opengbiz/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Cloudflare Workers](https://img.shields.io/badge/runs%20on-Cloudflare%20Workers%20%2B%20D1-orange.svg)](https://workers.cloudflare.com/)

**Free, agent-first Google Business Profile management on Cloudflare.**
Reviews, posts and reports for every client — approval-gated, no per-location fee.

> **OpenGBiz** = Open Growth Biz. Built by [Arpit Bajpai](https://github.com/thatsarpit).
> MIT-licensed open source. Not affiliated with Google.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/thatsarpit/opengbiz)

## Why
Birdeye/Grade.us tax every location (reported $60–449/loc/mo across the two; see table).
OpenGMB is MIT but needs a Docker + Postgres server. OpenGBiz runs on
Cloudflare Workers + D1 free tier: no server, no Docker, no per-location pricing in core.
Core GBP actions are MCP tools for AI agents, and every Google write requires an
exact-payload approval (below) before it can publish.

| | OpenGBiz | OpenGMB | Localith | Birdeye |
|---|---|---|---|---|
| Price | Free, MIT open source | $10/account hosted, MIT self-host | $9/mo ≤2 loc, then $6.60/loc + AI credits | reported $299–449/loc, no public price |
| Deploy | Cloudflare Workers+D1 free tier, one-click deploy button | Docker + Postgres server | SaaS only | SaaS only |
| MCP / agent tools | 32 tools, multi-client (minimal JSON-RPC MCP, below) | Full | Read-only (6 tools, per research) | AI replies, approval optional |
| Approval safety | Exact-payload hash, single-use, 15-min, reply guardrails | Approval inbox | Basic | Optional |
| Reports | Weekly text+structured via MCP/dashboard (no built-in email/WhatsApp sender) | Dashboard | Dashboard | Dashboard |

Competitor prices from research checked Oct–Dec 2026;
several are reported/tracker figures, not public list prices. They change often — re-verify before quoting.

## Try the demo (no Google account needed)
Public, no auth (on a deployed Worker, or locally via `wrangler dev`):
```
GET /demo        # sample weekly report JSON, fictional café
GET /dashboard   # full dashboard UI on sample data (see below)
```
Via MCP (needs the Worker's bearer token — demo data, but `/mcp` itself is authenticated):
```
POST /mcp  Authorization: Bearer <MCP_BEARER_TOKEN>
{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"gbp_weekly_report","arguments":{"client_id":"demo"}}}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"gbp_list_reviews","arguments":{"client_id":"demo","account_location":"accounts/demo/locations/demo-cafe"}}}
```
## Dashboard
`GET /dashboard` is a no-build-step product UI served by the Worker itself (inline
CSS/JS, system fonts, light/dark, responsive, accessible): overview (rating,
unreplied, audit score, rating distribution), reviews inbox with editable draft
replies + filters/search, approval queue, clients list, weekly report view
(metrics, deltas, top searches, copyable report text) and onboarding checklist.
The public page runs in **demo mode on sample data only** — zero secrets, no
network calls from the page, and queue Approve/Reject buttons change local demo
state only. Real approvals still require the human-held approval token via
`POST /approvals`; real client data stays behind bearer-authenticated MCP tools.
A standalone screenshot-ready copy is committed as `dashboard-preview.html`
(regenerate with `node scripts/preview.mjs`).

Demo is read-only sample data: Google writes and `gbp_set_client_voice` for `demo` are
blocked in code. Verified locally 2027-01-01 (`node --test` 89/89 on v2.6.0 code;
demo endpoints/tools exercised directly). Not yet verified against a live public
deployment.

## Architecture
```mermaid
flowchart LR
  Agent[AI agent] -->|MCP JSON-RPC + bearer| Worker[Cloudflare Worker]
  Client[Client] -->|signed OAuth connect link| Worker
  Worker --> D1[(D1: encrypted tokens, approvals, audit)]
  Worker --> Google[Google Business Profile APIs]
  Human[Human approver] -->|separate approval token| Worker
```
```
AI agent ──MCP JSON-RPC (bearer)──▶ Cloudflare Worker ──▶ Google Business Profile APIs
Client ──OAuth connect link──▶ Worker ──▶ D1 (encrypted refresh tokens, approvals, audit,
                                            scheduled posts, client voice, Pub/Sub events)
Google Pub/Sub ──push──▶ Worker /pubsub   (events are stored in D1; no alert is sent yet)
```
Stateless Worker + D1. Cloudflare free-tier limits (checked Dec 2026, per account, shared
with your other Workers): Workers 100k req/day, 10ms CPU/req; D1 5M rows read/day,
100k rows written/day, 500MB/db. Dozens of agency clients should fit — that is an
estimate, not a load test.
Approval-gated writes: every Google write (all replies incl. 1–3★, posts, media, profile
edits, notification settings, scheduled-post queueing) needs an approval created via
`POST /approvals` for the exact payload: canonical-JSON SHA-256 hash, single-use (atomic
consume), 15-min expiry. Reply guardrails and all payload validation run before the
approval is consumed, so a malformed payload never burns a human's approval.
**Approval auth is separate (v2.3.0):** `/approvals` and `/connect-link` require
`APPROVAL_BEARER_TOKEN`, which must differ from `MCP_BEARER_TOKEN` and must never be
given to the calling agent — the agent-held MCP token cannot mint its own approvals.
If the approval secret is unset, short (<16 chars), or equal to the MCP token,
approvals fail closed with 503. Human approval is real only while the approval token
stays human-held (or behind an approval UI such as Executor's).

## MCP tools (32)
Read: `gbp_list_clients`, `gbp_client_status`, `gbp_health`, `gbp_token_alerts`,
`gbp_onboarding_status` (checklist + next step), `gbp_list_accounts`, `gbp_list_locations`,
`gbp_list_reviews` (summary/pagination), `gbp_draft_replies` (bulk drafts, low-star first,
per-client voice/language en/Hinglish/Hindi), `gbp_reply_templates`, `gbp_profile_audit`
(completeness 0-100 + fixes), `gbp_competitor_snapshot` (public caller-supplied data only,
labelled — no scraping), `gbp_performance`, `gbp_search_keywords`, `gbp_list_posts`,
`gbp_list_media`, `gbp_list_scheduled_posts`, `gbp_weekly_report`.
Write (approval-gated): `gbp_reply_review`, `gbp_delete_reply`, `gbp_create_post`,
`gbp_update_post`, `gbp_delete_post`, `gbp_schedule_post`
(approved at queue time, cron publishes), `gbp_upload_media`/`gbp_create_media`
(public-https photo + category, SSRF-checked), `gbp_delete_media`, `gbp_update_location`,
`gbp_update_attributes`, `gbp_set_notifications`.
Internal config (bearer+audit): `gbp_set_client_voice`, `gbp_cancel_scheduled_post`.
Not tools (HTTP endpoints): public `GET /health`, `/demo`, `/dashboard` (read-only demo),
`/docs`, `/openapi.json`, `/gbp`, `/gbp/privacy`; OAuth `GET /connect`, `GET /oauth/callback`;
`POST /pubsub` (stores events, sends no alert yet; disabled until `PUBSUB_SECRET` is set,
then requires `?token=` or `x-pubsub-secret` header); MCP-bearer `POST /mcp`;
approval-bearer `POST /approvals` and `POST /connect-link` (mints a signed, expiring,
single-use OAuth connect link for a client — unsigned/retargeted/replayed links are
rejected). Any other path returns 401 without the MCP bearer, or an endpoint list with it.
MCP surface is minimal JSON-RPC: `initialize`, `tools/list`, `tools/call` only (no
`ping`, no `notifications/initialized`, no GET/SSE stream) — some MCP clients may need
those; Executor/Claude/Codex end-to-end connection is not yet verified.
Tool-schema note: several args are marked optional in the schema but required in practice
for real (non-demo) clients — `account_location` (reviews/drafts/posts/media/report),
`location`+`start`+`end` (`gbp_performance`), `start_month`+`end_month`
(`gbp_search_keywords`), `you`+`competitors` (`gbp_competitor_snapshot`).

## Deploy your own (free)
Prerequisites: Node 18+, a Cloudflare account, and Wrangler (`npm i -g wrangler` or use
`npx wrangler` — Wrangler is not a dependency in package.json). No public repo or
steps below; or use the Deploy to Cloudflare button above.
1. `cp wrangler.example.toml wrangler.toml` and fill in your own values. The example includes the `*/15 * * * *` cron
   trigger that publishes due approved scheduled posts.
2. Create D1: `wrangler d1 create opengbiz`, paste its id into `wrangler.toml`, then
   run ALL migrations against the remote DB (0003+0004 before deploying v2.6.0 code):
   `wrangler d1 execute opengbiz --remote --file=migrations/0001_init.sql`
   `wrangler d1 execute opengbiz --remote --file=migrations/0002_features.sql`
   `wrangler d1 execute opengbiz --remote --file=migrations/0003_security.sql`
   `wrangler d1 execute opengbiz --remote --file=migrations/0004_indexes.sql`
3. Secrets (never commit): `wrangler secret put GOOGLE_CLIENT_ID`,
   `GOOGLE_CLIENT_SECRET`, `MCP_BEARER_TOKEN` (long random value, >=16 chars),
   `APPROVAL_BEARER_TOKEN` (a DIFFERENT long random value, human-held only),
   `TOKEN_ENCRYPTION_KEY` (base64 of exactly 32 random bytes, e.g. `openssl rand -base64 32`),
   and optionally `PUBSUB_SECRET` (enables `/pubsub`).
   Optional var `GOOGLE_APP_STATUS`: leave unset/`testing` until Google verification
   passes, then set `production` (add a `[vars]` section or set it in the dashboard;
   it only controls token-expiry warnings, not Google behaviour).
4. `wrangler deploy`, open `https://<your-worker>/demo` and `/health` to verify, then
   register `https://<your-worker>/mcp` with the bearer header in your MCP client.
5. Connect a client: mint a link with the approval bearer —
   `POST /connect-link {"client_id":"<slug>","label":"<Business>"}` — and send the
   returned signed, single-use `connect_url` to the client. Old unsigned
   `/connect?client_id=...` links no longer work.

## Honest Google approval steps (read this)
Google does not give Business Profile API access instantly, to anyone. Two separate gates:
1. **API access approval:** create a Google Cloud project and submit Google's
   "Application for Basic API Access" for the Business Profile APIs (project number +
   use case). Prerequisites Google checks: a verified Business Profile (60+ days old
   helps/is expected) with a live website listed, submitted by a profile owner/manager.
   Until approved, API quota is 0 and calls fail. Approval can take days to weeks.
2. **Enable the APIs this code calls:** My Business Account Management, My Business
   Business Information, Google My Business (legacy v4: reviews/posts/media),
   Business Profile Performance, My Business Notifications. Create an OAuth web client
   with redirect URI `https://<your-worker>/oauth/callback`. Only scope requested:
   `https://www.googleapis.com/auth/business.manage` (sensitive).
3. While your OAuth app is in **Testing**, refresh tokens expire in **7 days** and only
   listed test users can connect. Fine for a pilot, not for paying clients.
4. For production: publish the app and pass Google verification (homepage, privacy policy,
   scope justification, demo video) for the sensitive `business.manage` scope, then set
   `GOOGLE_APP_STATUS=production` and reconnect each client once.
5. Each client connects with one Allow click via a signed single-use link minted by
   `POST /connect-link` (approval bearer); unsigned `/connect?client_id=...` links are rejected.
   Manager-invite mode still needs one OAuth connection: the client invites your Google
   account as Manager on their profile, and you connect that account once (one grant,
   many locations).
We document this instead of hiding it.

## Known limits (v2.6.0 code, 2027-01-01)
- **No email or WhatsApp report/alert sending.** `gbp_weekly_report` returns text +
  structured data via MCP; `/dashboard` shows demo data only. Delivery is up to you.
- **Weekly report for real clients is reviews-first:** performance/keyword sections only
  populate from demo-shaped data today; real Google performance responses are returned
  raw by `gbp_performance` and are not yet normalised into the report text.
- **No new-review alerts yet:** `/pubsub` stores pushed events in D1; nothing notifies
  anyone, and there is no polling job (cron only publishes scheduled posts).
- **Approval = human-held token, not proven human:** the approval bearer is separate
  from the MCP bearer (v2.3.0), but whoever holds it can approve; there is no per-user
  identity yet, and the dashboard approval queue is a demo/local preview — it cannot
  create real approvals (that stays `POST /approvals` with the approval token).
- **Single global MCP bearer:** one agent token can read/write every client (agency-admin
  model). No per-client scoping yet — do not hand the MCP token to clients.
- **Rate limits are best-effort in-isolate** (auth failures, approvals, connect, pubsub,
  MCP). Add a Cloudflare WAF rate-limiting rule for hard enforcement.
- **`/pubsub` events are stored, not verified as Google-signed:** the shared-secret check
  stops casual forgery; OIDC verification of Google's push JWT is not implemented.
- **No revoke/disconnect tool:** revocation is manual (set `revoked=1`/delete the row in
  D1, and/or revoke in Google Account permissions). `google_email` is not populated yet.

## Develop
```
node --test        # no network/secrets needed; security regressions in test/security.test.mjs
wrangler dev       # local worker (needs Wrangler + wrangler.toml); /demo + /dashboard
                   # work without Google; /mcp still needs MCP_BEARER_TOKEN set
                   # (see .dev.vars.example)
```
## Roadmap
- Per-client MCP scoping, approval identity, and an authenticated (real-data) dashboard
- Google Pub/Sub OIDC verification + new-review alerts
- Normalised performance/keywords in weekly reports
- Revoke/disconnect tool

## FAQ
**Is it really free?** Yes — MIT code, Cloudflare free tier, no per-location fee in core.
**Do I still need Google approval?** Yes. Google gates Business Profile API access and
sensitive-scope verification for every deployment; see the honest steps above.
**Can an AI publish without a human?** No. Every Google write needs a single-use,
exact-payload human approval; the agent token cannot mint approvals.
**Is this affiliated with Google?** No. OpenGBiz (Open Growth Biz) is an independent
open-source project for Google Business Profile management.

## License
MIT © 2027 Arpit Bajpai. See [LICENSE](LICENSE).
