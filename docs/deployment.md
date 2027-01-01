# Deployment

OpenGBiz is one Cloudflare Worker + one D1 database. There is no one-click
deploy button on purpose: the repo ships `wrangler.example.toml` only (your
real `wrangler.toml` is gitignored), and a button cannot create D1, run
migrations, or set secrets.

## Fresh deploy

Prerequisites: Node 18+, a Cloudflare account. Wrangler via `npx` — it is not
a dependency of this repo.

```sh
git clone https://github.com/thatsarpit/opengbiz.git && cd opengbiz
cp wrangler.example.toml wrangler.toml
npx wrangler d1 create opengbiz        # paste the returned id into wrangler.toml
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
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put MCP_BEARER_TOKEN        # agent-held, 16+ chars
npx wrangler secret put APPROVAL_BEARER_TOKEN   # DIFFERENT, human-held
npx wrangler secret put DASHBOARD_BEARER_TOKEN  # DIFFERENT again; enables /app
npx wrangler secret put TOKEN_ENCRYPTION_KEY    # openssl rand -base64 32
npx wrangler secret put PUBSUB_SECRET           # optional; /pubsub secret mode
# …or OIDC mode: PUBSUB_OIDC_AUDIENCE + PUBSUB_OIDC_SERVICE_ACCOUNT (both or neither)
npx wrangler deploy
curl -s https://<your-worker>/health
```

Expected: `{"ok":true,"service":"gbp-api","app":"OpenGBiz","version":"2.13.0",...}`.
Then open `/demo` and `/dashboard` (sample data) on your Worker URL, and
`/app` for the authenticated live dashboard.

`wrangler.example.toml` includes the `*/15 * * * *` cron trigger (publishes
due approved scheduled posts, plus housekeeping) and
`[vars] GOOGLE_APP_STATUS = "testing"`. Flip that var to `"production"` only
after Google verification passes; it controls token-expiry warnings, not
Google behaviour.

## Local development

```sh
cp wrangler.example.toml wrangler.toml
cp .dev.vars.example .dev.vars   # local-only random tokens, 16+ chars, different
npx wrangler dev
```

`/demo`, `/dashboard`, `/docs` and `/health` need no Google account. `/mcp`
needs `MCP_BEARER_TOKEN` from `.dev.vars`. If local D1 complains about the
placeholder `database_id`, create a real D1 (above) or apply the migrations
locally with `npx wrangler d1 execute opengbiz --local --file=...`.

## Upgrading

> Before deploying or upgrading: apply new migrations first; confirm
> `GOOGLE_CLIENT_SECRET` is a Worker **Secret** binding (never a plain
> variable) and rotate any secret ever exposed in plaintext; confirm
> `APPROVAL_BEARER_TOKEN` is set, 16+ chars, and different from
> `MCP_BEARER_TOKEN` — approvals fail closed (503) otherwise.

- Apply only migrations you have not applied yet, in order.
  `0003_security.sql` and `0005_client_bindings.sql` contain `ALTER TABLE`
  and must run exactly once; re-running them errors. `0004_indexes.sql`
  and `0006_proposals.sql` are idempotent.
- Rotating `TOKEN_ENCRYPTION_KEY` orphans stored refresh tokens — every
  client must reconnect. See [SECURITY.md](../SECURITY.md).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `POST /approvals` → 503 | Approval token unset, under 16 chars, or equal to the MCP token |
| `POST /mcp` → 401 | Missing/wrong `Authorization: Bearer <MCP_BEARER_TOKEN>` |
| Google calls fail, quota 0 | Business Profile API access not yet approved ([google-approval.md](google-approval.md)) |
| Clients disconnect after ~7 days | OAuth app still in Testing mode; publish + verify, then reconnect |
| `POST /connect-link` → 409 | Client already connected; pass `"reconnect": true` |
| `POST /pubsub` → 503 / 401 | `PUBSUB_SECRET` unset, or secret sent as `?token=` instead of the `x-pubsub-secret` header |
