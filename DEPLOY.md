# Deploying OpenGBiz

Operator runbook for deploying or upgrading the Worker. Names and placeholders
only — never paste a real secret value into this file, git, or chat.

Current code: **v2.13.1** (see `CHANGELOG.md`); `/health` reports `2.13.1`
once deployed. A code release is not a deployment — follow the gate below.

> **Pre-deploy gate — all four, every upgrade:**
> 1. Apply new migrations **before** deploying new code.
> 2. `GOOGLE_CLIENT_SECRET` is a Worker **Secret** binding, never a plain
>    variable — and rotate any secret that was ever exposed in plaintext.
> 3. `APPROVAL_BEARER_TOKEN` is set, ≥16 chars, and **different** from
>    `MCP_BEARER_TOKEN` (approvals fail closed otherwise).
> 4. You know the currently deployed version id, so you can roll back.

## 1. Preflight

- Node ≥18. Wrangler is **not** a package dependency; use `npx wrangler …`
  everywhere below (a bare `wrangler` only works with a global install).
- `npm test` — must be fully green on the exact tree you are about to deploy.
- Secret scan the tree (no `.dev.vars`, no `wrangler.toml`, no token-shaped
  strings outside test fixtures/redaction patterns) before any push.
- Record the live state you may need to return to:
  `npx wrangler versions list` and `GET /health` (note the version).
- Decide the final origin now (workers.dev vs custom domain). The OAuth
  redirect URI, connect links and MCP registration all embed the origin;
  changing it later means updating Google Cloud and every client link.

## 2. Configure

```sh
cp wrangler.example.toml wrangler.toml   # gitignored; fill in your values
```

`wrangler.example.toml` is the complete template: `name`, `main`,
`compatibility_date = "2026-12-31"`, `workers_dev`, an optional custom-domain
`routes` placeholder, the `*/15 * * * *` cron trigger (publishes due approved
scheduled posts — do not remove), `[vars] GOOGLE_APP_STATUS`, and the `DB`
D1 binding with `migrations_dir = "migrations"`. Only non-secret values belong
in `[vars]`; secrets are set in §5 and never written into this file.

## 3. Database (D1)

The code reads `env.DB` and touches **only `gbp_`-prefixed tables**
(`gbp_clients`, `gbp_approvals`, `gbp_events`, `gbp_audit_log`,
`gbp_scheduled_posts`, `gbp_client_voice`, `gbp_connect_nonces`, `gbp_proposals`).

### Fresh install

```sh
npx wrangler d1 create opengbiz                 # paste the id into wrangler.toml
npx wrangler d1 migrations apply opengbiz --remote
npx wrangler d1 migrations list opengbiz --remote   # expect: no pending
```

### Existing / shared database

If the Cloudflare account cannot create another D1 (plan database limit), or
you are upgrading a live deployment, point `database_name`/`database_id` in
`wrangler.toml` at the existing database instead. The `gbp_` tables coexist
with other apps' tables; nothing outside the `gbp_` prefix (plus Wrangler's
own `d1_migrations` tracking table) is created or altered.

Then work out which case you are in **before** applying anything:

```sh
npx wrangler d1 execute <db> --remote --command \
  "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'gbp_%' ORDER BY name"
npx wrangler d1 execute <db> --remote --command "PRAGMA table_info(gbp_scheduled_posts)"
npx wrangler d1 migrations list <db> --remote
```

- **No `gbp_` tables:** fresh — `migrations apply` as above.
- **`gbp_` tables + `d1_migrations` rows:** tracked — `migrations apply`
  runs only the pending files, in order. This is the normal upgrade path.
- **`gbp_` tables but no `d1_migrations` rows** (migrations were applied by
  hand with `d1 execute --file=…`): do **not** blindly run `migrations
  apply` — it would re-run the run-once `ALTER TABLE … ADD COLUMN`
  migrations (`0003_security.sql`, `0005_client_bindings.sql`,
  `0007_connection_epoch.sql`), which fail with "duplicate column"
  (SQLite has no `ADD COLUMN IF NOT EXISTS`). First verify the schema is
  complete (all 8 `gbp_` tables incl. `gbp_proposals`; `gbp_scheduled_posts` has `attempts` and
  `claimed_at`; `gbp_clients` has `allowed_resources` and `connection_epoch`),
  back up (§8), then baseline the tracking table once,
  recording only the files you have verified as applied:

  ```sh
  npx wrangler d1 execute <db> --remote --command "
    CREATE TABLE IF NOT EXISTS d1_migrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE,
      applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP NOT NULL);
    INSERT OR IGNORE INTO d1_migrations (name) VALUES
      ('0001_init.sql'), ('0002_features.sql'),
      ('0003_security.sql'), ('0004_indexes.sql');  -- add 0005/0006/0007 rows
      -- ONLY for files you have verified as already applied"
  npx wrangler d1 migrations list <db> --remote   # expect: no pending
  ```

### Migration inventory (apply in order, before the code that needs them)

| File | Adds | Re-runnable? |
|---|---|---|
| `0001_init.sql` | clients, approvals, events, audit log | Yes (`IF NOT EXISTS`) |
| `0002_features.sql` | scheduled posts + index, client voice | Yes |
| `0003_security.sql` | connect nonces, expiry indexes, `attempts`/`claimed_at` columns | **No — exactly once** (the two `ALTER TABLE`s) |
| `0004_indexes.sql` | housekeeping/list indexes | Yes |
| `0005_client_bindings.sql` | client location allowlist + Pub/Sub message dedupe | **No — exactly once** (`ALTER TABLE`s; code runs pre-migration in legacy mode) |
| `0006_proposals.sql` | approval-queue proposals store (`gbp_proposals`) | Yes (`IF NOT EXISTS`) |
| `0007_connection_epoch.sql` | connection epoch on clients/approvals/proposals (disconnect/reconnect invalidates prior approvals+proposals) | **No — exactly once** (`ALTER TABLE`s; apply BEFORE v2.10.0 code — mint/approve/consume/connect fail closed with `migration_required` 503 while absent) |
| `0008_oauth.sql` | OAuth 2.1 AS tables (clients/pending/codes/grants/tokens, hashed) | Yes (`IF NOT EXISTS`); required before enabling OAuth |
| `0009_scoped_tokens.sql` | per-client scoped MCP tokens (hashed) | Yes (`IF NOT EXISTS`) |
| `0010_epoch_pubsub_snapshots.sql` | scheduled-post epoch, Pub/Sub composite dedupe, report snapshots | **No — exactly once** (`ALTER TABLE`s; legacy queued posts fail closed and are cancelled by cron — re-queue after applying) |
| `0011_payments.sql` | payment entitlements + idempotent webhook events | Yes (`IF NOT EXISTS`) |

Apply migrations in filename order `0001` → `0010`;
`migrations-draft/0012_tenancy_billing.sql` is a reviewed-design draft for
commercial tenancy/billing: it is **not** applied by `migrations apply`,
must not be run by hand, and is promoted into `migrations/` only in the
change that enables tenancy (docs/multi-tenancy.md launch gates). `0003`, `0005`,
Apply migrations in filename order `0001` → `0011`; `0003`, `0005`,
`0007` and `0010` are run-once (tracked migrations handle this — never re-run them by
hand). Never edit or rename a migration that has been applied anywhere —
tracking is by file name. The Worker degrades honestly pre-`0006`: proposal
endpoints return `migration_required` (503) and the dashboard approvals view
says the queue is unavailable instead of inventing one. Pre-`0007` it fails
closed instead: approval/proposal mint, proposal approve, approval consume,
disconnect and OAuth connect return `migration_required` (503) rather than
minting unstamped approvals. Approvals/proposals minted before `0007` have
no epoch and can never execute after it — re-propose/re-approve (intended).

## 4. Google Cloud: OAuth + API access

Two separate Google gates; neither is instant (days to weeks):

1. **Basic API access.** Create a Google Cloud project and submit Google's
   "Application for Basic API Access" for the Business Profile APIs
   (project number + use case; a verified Business Profile with a live
   website, submitted by an owner/manager, is expected). Until approved the
   API quota is **0** and calls fail — a deployed Worker with failing Google
   calls usually means this gate, not your code.
2. **Enable the APIs this code calls:** My Business Account Management,
   My Business Business Information, Google My Business (legacy v4:
   reviews/posts/media), Business Profile Performance,
   My Business Notifications. (Plus Cloud Pub/Sub, only if using §6.)
3. **OAuth consent screen + web client.** Create an OAuth 2.0 **Web
   application** client with exactly one authorised redirect URI:

   ```
   https://<your-worker-origin>/oauth/callback
   ```

   The Worker derives the redirect URI from the request origin, so it must
   match the origin clients actually use (custom domain if you set one).
   Scope requested: `https://www.googleapis.com/auth/business.manage`
   (sensitive). Only when a connect link is bound to an expected email does
   the Worker additionally request `openid email` to verify the account.
4. **Testing vs production.** While the OAuth app is in **Testing**, only
   listed test users can connect and refresh tokens expire after **7 days**.
   For production, publish the app and pass Google verification for the
   sensitive scope (homepage, privacy policy — the Worker serves `/gbp` and
   `/gbp/privacy` — scope justification, demo video), then set
   `GOOGLE_APP_STATUS=production` and reconnect each client once.

## 5. Environment variables and secrets (exact names)

Set secrets with `npx wrangler secret put <NAME>` (prompts for the value), or
in the dashboard: Worker → Settings → Variables and Secrets → Add → type
**Secret**. Verify names only, never values: `npx wrangler secret list`.

| Name | Kind | Required | Purpose / rules |
|---|---|---|---|
| `GOOGLE_CLIENT_ID` | Secret | Yes | OAuth web client id from §4. (Not sensitive by itself; kept as a Secret binding so all Google credentials live in one place.) |
| `GOOGLE_CLIENT_SECRET` | Secret | Yes | OAuth web client secret. **Never a plain variable.** If it was ever shown in plaintext (dashboard variable, chat, screenshot), rotate it in Google Cloud first, then set the new value here; existing refresh tokens keep working, new connects use the new secret. |
| `MCP_BEARER_TOKEN` | Secret | Yes | Agent-held bearer for `POST /mcp`. ≥16 chars (code-enforced), use a long random value, e.g. `openssl rand -base64 32`. Whoever holds it can read every client — never give it to clients. |
| `APPROVAL_BEARER_TOKEN` | Secret | Yes | Human-held bearer for `POST /approvals` and `POST /connect-link`. ≥16 chars and **must differ from `MCP_BEARER_TOKEN`**; never give it to the agent. Unset/short/equal ⇒ approvals fail closed with 503. |
| `TOKEN_ENCRYPTION_KEY` | Secret | Yes | Base64 of **exactly 32 random bytes** (`openssl rand -base64 32`). Encrypts stored refresh tokens and signs connect links. Changing it bricks stored tokens and outstanding connect links — every client must reconnect. Back it up in a password manager; there is no recovery. |
| `PUBSUB_SECRET` | Secret | Optional | Enables `POST /pubsub` in shared-secret mode (503 until set, ≥16 chars). Header-only: `x-pubsub-secret`. Ignored when OIDC mode is configured (below). See §6. |
| `PUBSUB_OIDC_AUDIENCE` | Var/Secret | Optional, with next | Expected `aud` of Google's Pub/Sub push OIDC token (the audience configured on the push subscription, or the push endpoint URL). Setting it (or the next var) switches `/pubsub` to OIDC-required mode. |
| `PUBSUB_OIDC_SERVICE_ACCOUNT` | Var/Secret | Optional, with previous | Push subscription service-account email; the token's verified `email` claim must equal it. **Both or neither:** only one set ⇒ `/pubsub` fails closed (503 `pubsub_oidc_misconfigured`); both set ⇒ the shared secret is never accepted. |
| `CANONICAL_ORIGIN` | Var | Optional | Canonical https origin for OAuth redirect + connect links when an alias domain also serves the Worker. Unset = request origin. Invalid value fails connect paths closed. |
| `MCP_ALLOWED_ORIGINS` | Var | Optional | Comma-separated extra browser Origins allowed on `/mcp`. Same-origin always allowed; non-browser agents send no Origin. |
| `GOOGLE_APP_STATUS` | Var | Optional | `testing` (default) or `production`; token-expiry warnings only. The one value that belongs in `[vars]`. |
| `DASHBOARD_BEARER_TOKEN` | Secret | For `/app` | Human viewer login for the live read-only dashboard at `/app`. ≥16 chars, **must differ from MCP + approval bearers**; `/app` fails closed (503) until set. Exchanged once for an 8-hour HttpOnly session cookie. |
| `OAUTH_OPERATOR_TOKEN` | Secret | Optional | Enables the OAuth 2.1 AS for MCP clients (docs/oauth.md). ≥32 chars, distinct from MCP/approval/dashboard tokens, requires `CANONICAL_ORIGIN` + migration `0008`. Consent + admin credential; never give it to an agent. |
| `PUBSUB_EXPECTED_SUBSCRIPTION` | Var | Optional | When set, `/pubsub` ack-drops deliveries whose subscription differs. |
| `CRON_BEARER_TOKEN` | Secret | Optional | Enables `POST /internal/cron/run-scheduled` for external schedulers (no free Cloudflare cron slot). ≥32 chars, **distinct from MCP/approval/dashboard/OAuth-operator/PubSub tokens**; unset/short/reused ⇒ 503. Header-only (`Authorization: Bearer …`); a `?token=` value is rejected. It can only trigger due approved posts + housekeeping. `/health` reports `cron_configured`, `last_cron_run_at`, `cron_stale`. See docs/cron-scheduler.md. |
| `TENANCY_ENABLED` | Var | Optional | Exactly `true` enables the tenant API (docs/multi-tenancy.md). **Leave unset/false** until the draft migration in `migrations-draft/` is reviewed, promoted and applied and the launch gates there are met; tenant routes answer 503 otherwise. |
| `BILLING_WEBHOOKS_ENABLED` | Var | Optional | Exactly `true` (with tenancy) enables `POST /webhooks/paddle` + `POST /webhooks/razorpay` (docs/billing.md). No checkout or provider API keys are used by this Worker. |
| `PADDLE_WEBHOOK_SECRET` | Secret | For Paddle webhooks | Paddle notification-destination secret; must differ from every operator lane token or the receiver stays disabled (503). |
| `RAZORPAY_WEBHOOK_SECRET` | Secret | For Razorpay webhooks | Razorpay webhook secret (not the API key secret); must differ from every operator lane token or the receiver stays disabled (503). |
| `PADDLE_PRICE_PLAN_MAP` | Var | For Paddle webhooks | JSON mapping Paddle price ids to internal plan ids, e.g. `{"pri_...":"solo"}`. Unmapped prices grant nothing. |
| `RAZORPAY_PLAN_PLAN_MAP` | Var | For Razorpay webhooks | JSON mapping Razorpay plan ids to internal plan ids, e.g. `{"plan_...":"solo"}`. Unmapped plans grant nothing. |
| `RAZORPAY_KEY_ID` / `RAZORPAY_KEY_SECRET` / `RAZORPAY_WEBHOOK_SECRET` | Secret | Optional | India-INR checkout; unset ⇒ checkout 503. Plan ids `RAZORPAY_PLAN_<PLAN>_<ANNUAL\|MONTHLY>`. See docs/payments-regional-pricing.md. |
| `PADDLE_API_KEY` / `PADDLE_WEBHOOK_SECRET` | Secret | Optional | Merchant-of-record rail for international buyers (design in docs/payments-regional-pricing.md). |

Rotation notes: rotating `MCP_BEARER_TOKEN`/`APPROVAL_BEARER_TOKEN` is a
config change on the holder's side only. Rotating `PUBSUB_SECRET` means
updating whatever sends the header. Switching `/pubsub` between secret and
OIDC mode is a config change on both sides (Worker vars + subscription);
there is deliberately no mode that accepts either credential. Rotating `TOKEN_ENCRYPTION_KEY` or the
Google client secret is covered above. Scoped MCP tokens and OAuth grants add per-agent identity; approval remains
one human-held bearer.

Local dev mirrors these names in `.dev.vars` (copy `.dev.vars.example`;
gitignored, local values only).

## 6. Pub/Sub notifications (optional)

What the code does today: `POST /pubsub` stores the pushed event in
`gbp_events` (deduped on Pub/Sub `messageId`) and sends no alert. Auth is
one of two explicit modes — never either/or:

- **OIDC mode (preferred for direct Google push):** set BOTH
  `PUBSUB_OIDC_AUDIENCE` and `PUBSUB_OIDC_SERVICE_ACCOUNT`. The Worker then
  requires a Google-signed RS256 `Authorization: Bearer …` token (issuer
  `https://accounts.google.com`, exact audience, verified service-account
  email, expiry/lifetime checks, keys from Google's JWKS with an in-isolate
  cache) and never accepts `PUBSUB_SECRET`. Configure the push subscription
  with that service account + audience
  (`pushConfig.oidcToken.serviceAccountEmail` / `audience`) and point it
  straight at `https://<origin>/pubsub`. Not yet verified against a live
  Google push delivery — test with a real subscription before relying on it.
- **Shared-secret mode (relay):** neither OIDC var set. Requires the
  `x-pubsub-secret` header to equal `PUBSUB_SECRET`; a query-token value is
  rejected outright. A direct Google push subscription cannot set custom
  headers, so this mode needs a small relay you control that adds the header.

Setting only one OIDC var fails closed (503). Do not "fix" auth by putting
any secret in the URL.

Google-side setup:

1. In the **same Google Cloud project that owns the OAuth client**, create a
   Pub/Sub topic, e.g. `projects/<project>/topics/gbp-notifications`.
2. Grant `mybusiness-api-pubsub@system.gserviceaccount.com` the
   **Pub/Sub Publisher** role (`roles/pubsub.publisher`) on that topic.
3. Create a push subscription on the topic: either OIDC mode straight to
   `https://<origin>/pubsub` (service account + audience as above), or
   secret mode targeting your relay, which forwards the JSON envelope
   unchanged to `https://<origin>/pubsub` with the `x-pubsub-secret` header.
4. Point each Business Profile account at the topic with the
   approval-gated MCP tool `gbp_set_notifications`
   (`account: accounts/{id}`, `pubsub_topic: projects/<project>/topics/<topic>`;
   notification types default to `NEW_REVIEW`, `UPDATED_REVIEW`,
   `GOOGLE_UPDATE`). One topic per account; the topic must belong to the
   OAuth client's project.

## 7. Deploy

```sh
npm test                                              # green, exact tree
npx wrangler d1 migrations list <db> --remote         # nothing pending
npx wrangler secret list                              # names from §5 present
npx wrangler deploy
```

Then smoke-test the deployed origin (§8) before telling anyone it is live.
Register `https://<origin>/mcp` plus the MCP bearer in your MCP client, and
connect the first client by minting a signed link with the approval bearer:
`POST /connect-link {"client_id":"<slug>","label":"<Business>"}` (add
`expected_email` to bind it to one Google account). Unsigned
`/connect?client_id=…` links do not work.

## 8. Post-deploy smoke test

```sh
MCP_BEARER_TOKEN=... node scripts/smoke.mjs --base-url https://<origin> \
  --expect-version <deployed-version> --require-token
```

Checks: `/health` (ok + version), unauthenticated `/mcp` and `/approvals`
rejected with 401 (a 503 means the corresponding secret is unset/short/equal
— see §5), `/dashboard` carries its Demo mode / Sample data labelling,
`tools/list` over MCP, and `/app` (add `--expect-app` to require the
authenticated dashboard, shipped since v2.7.0). Exit 0 = pass,
1 = a required check failed, 2 = usage error. Tokens are read from the
environment and never printed.

Approval flow dry-run (creates an approval row only; executes nothing, no
Google write — the approval simply expires in 15 minutes):

```sh
APPROVAL_BEARER_TOKEN=... node scripts/smoke.mjs --base-url https://<origin> \
  --approval-dry-run --approval-client <connected-slug> \
  --approval-account-location accounts/{id}/locations/{id}
```

Manual spot-checks after a real deploy: `/demo` returns sample JSON,
`/dashboard` shows the demo label, and one read-only MCP call
(`gbp_health`, then `gbp_list_clients`) returns sane data.

## 9. Backup and rollback

Back up before migrations or any risky change:

```sh
npx wrangler d1 export <db> --remote --output opengbiz-backup-$(date +%F).sql
npx wrangler versions list        # note the known-good version id
```

The export contains encrypted refresh tokens — store it like a secret.

**Code rollback** to the previous known-good version (for the current live
deployment that is the v2.0.0-era Worker):

```sh
npx wrangler versions list
npx wrangler rollback [<version-id>]     # omit the id for the previous version
```

Then re-run the smoke script against the rolled-back origin (expect the old
version from `/health`). Rollback restores Worker code; it does **not** undo
D1 migrations, secret changes, or Google-side settings — re-check secret
names (§5) and the cron trigger after rolling back.

**Migration reversibility:** migrations 0001–0011 are additive only (new
tables, new indexes, columns with defaults). There are no down
migrations, and none are needed for rollback: the old Worker ignores the new
tables/columns, so leave the schema in place. Never drop `gbp_` tables to
"undo" an upgrade — that destroys connected clients' encrypted tokens.
D1 Time Travel (`npx wrangler d1 time-travel …`) is the last-resort restore
for data corruption; it rewrites the whole database (including other apps'
tables in a shared D1), so export first and treat it as an incident action,
not a rollback step.

## 10. Monitoring

- `GET /health` — unauthenticated liveness + deployed version; point any
  uptime checker at it and alert on non-200 or an unexpected version.
- `gbp_health` / `gbp_token_alerts` MCP tools — per-client token status;
  in Testing mode, act on `reconnect_soon…` warnings before the 7-day expiry.
- `npx wrangler tail` for live logs during a deploy or incident. The Worker
  redacts secret-shaped strings from audit details, but still treat logs as
  sensitive.
- Cloudflare dashboard: Worker metrics/errors and the cron trigger's last
  runs (scheduled posts publish on the `*/15` cron; a dead cron means queued
  posts silently stop).
- Known limits to watch, not surprises: rate limits are best-effort
  in-isolate (add a Cloudflare WAF rate-limiting rule for hard enforcement),
  `/pubsub` events are stored but not alerted on. Disconnect is built in
  since v2.8.0 (`gbp_disconnect_client`, approval-gated, or
  `POST /clients/{id}/disconnect` with the approval bearer).

## 11. Final accuracy checklist (before tagging a release)

- [ ] `package.json` version and `src/config.mjs` `VERSION` match, and
      `/health` on the deployed Worker reports that version.
- [ ] `CHANGELOG.md` entry describes only what actually shipped; unshipped
      work stays under Unreleased/planned, not in the release notes.
- [ ] README claims re-checked against code: tool count, endpoints, demo
      labelling, Pub/Sub auth mode (OIDC vs header secret), OAuth scopes, deploy steps.
      No one-click-deploy claim unless the button path is verified end to end.
- [ ] `wrangler.example.toml` + `.dev.vars.example` list every env name the
      code reads (grep `env\.` in `src/`) and no values.
- [ ] Migrations are contiguous from `0001`, applied in order on a fresh
      database in testing, and the existing-database path (§3) still holds.
- [ ] Full test suite green; smoke script passes against the deployed origin
      with `--require-token` and the expected version.
- [ ] Secret scan clean; no real client names, emails, or tokens in the tree.

## 12. Screenshots (real capture only)

`node scripts/preview.mjs && CHROME_BIN=/path/to/chrome node scripts/capture-screenshots.mjs`
writes demo-data dashboard PNGs to `assets/` (labelled demo in the UI itself).
Never fake a screenshot; if no browser is available, leave the PNG out.

## WhatsApp approval + Better Auth (optional, gated off)

Names only: `WHATSAPP_ENABLED`, `WHATSAPP_MODE`, `WHATSAPP_PROVIDER`, `WHATSAPP_DAILY_CAP_PER_APPROVER`, `WHATSAPP_ALLOWLIST_TENANTS`, `META_WA_ACCESS_TOKEN`, `META_WA_APP_SECRET`, `META_WA_VERIFY_TOKEN`, `YCLOUD_API_KEY`, `YCLOUD_WEBHOOK_SECRET` (docs/whatsapp-approval.md — decision transport only, reports never on WhatsApp), and `BETTER_AUTH_ENABLED`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `GOOGLE_AUTH_CLIENT_ID`, `GOOGLE_AUTH_CLIENT_SECRET` (docs/better-auth-merge.md — hosted tenant login, not merged yet; login Google client must differ from the GBP connect client). Leave all unset until their launch gates pass.

## Inbuilt AI drafts (optional, gated off)

Names only: `AI_DRAFT_ENABLED`, `AI_DRAFT_PROVIDER`, `AI_DRAFT_ALLOWED_PROVIDERS`, `AI_DRAFT_MODEL`, `AI_DRAFT_DAILY_CAP`, `AI_DRAFT_KILL_SWITCH`, `GEMINI_API_KEY`, `GEMINI_PAID_TIER_ACK`, `OPENROUTER_API_KEY`, `OPENROUTER_ZDR`, `BYOK_API_KEY`, `BYOK_BASE_URL`, `BYOK_MODEL`, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`. Workers AI needs `[ai] binding = "AI"`. See `docs/ai-draft.md`; human approval always.

## Alert sender (optional, gated off, dry-run planner only)

Names only: `ALERT_SENDER_ENABLED`, `ALERT_LEDGER_READY`,
`ALERT_EMAIL_PROVIDER_KEY`, and the Cloudflare Email Service `EMAIL`
binding. Leave all unset: v2.36.0 ships prefs wiring + a dry-run
planner (`src/alert-sender.mjs`), no send path. Launch gates and order
are in `docs/alert-sender.md`; draft ledger is
`migrations-draft/0015_alert_sender.sql` (do not apply from draft).
