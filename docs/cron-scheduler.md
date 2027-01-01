# Scheduled posts without a cron trigger

The Worker publishes due, human-approved scheduled posts from its
`scheduled()` handler (`*/15 * * * *` in `wrangler.example.toml`).
Cloudflare Workers Free allows **5 cron triggers per account**, so a busy
account may have no slot for OpenGBiz. Options, ranked (all free):

1. **Consolidate into an existing cron Worker (recommended for one
   account).** One dispatcher Worker owns a single `*/15` trigger and calls
   each job in turn; OpenGBiz exposes its cron body via a service-binding
   RPC entrypoint. No new secret, no public endpoint, no third party.
   Coupling risk: dispatcher failure stops every job — call jobs with
   `allSettled` and audit each.
2. **Durable Object alarm.** A singleton SQLite Durable Object (available
   on Workers Free) re-arms itself to the next quarter-hour and runs the
   same cron body. Self-contained, but adds a DO binding + migration to
   the self-host story and needs a bootstrap/watchdog so a broken alarm
   chain cannot silently stop publishing.
3. **External scheduler → authenticated endpoint** (implemented, below):
   cron-job.org (1-min minimum, custom headers, failure alerts) or GitHub
   Actions `schedule` on the public repo (5-min floor, runs can be delayed
   or dropped; use off-peak minutes like `7,22,37,52`). The atomic
   `queued -> publishing` claim makes double-firing safe, so two external
   triggers can run together. UptimeRobot Free is **not** suitable: no
   custom headers, so auth would need a secret in the URL.

## External-trigger endpoint (implemented in v2.13.0)

- `POST /internal/cron/run-scheduled` — POST-only, no caller parameters:
  it can only publish already-approved posts whose `publish_at` is due,
  plus the same housekeeping as `scheduled()`.
- Dedicated `CRON_BEARER_TOKEN` secret (>=32 chars, distinct from MCP /
  approval / dashboard tokens; fail closed 503 when unset/short/equal,
  401 on mismatch, header-only, `?token=` rejected). Never reuse an
  existing token externally: a leaked cron token can only trigger due
  posts early, nothing else.
- Shared `runCronJobs(env)` for `scheduled()` and the endpoint so
  behaviour cannot drift; response is counts only
  (`checked/published/requeued/failed`), audit each run, persist
  `last_cron_run_at` and surface staleness on `/health`.
- Remove `[triggers]` from the real `wrangler.toml` only after the
  external path is proven by a live run.

Setup: `npx wrangler secret put CRON_BEARER_TOKEN` (32+ random chars,
distinct from every other token), then point the external scheduler at
`POST https://<your-worker>/internal/cron/run-scheduled` every 15 minutes
with header `Authorization: Bearer <CRON_BEARER_TOKEN>` and no body.
Verify with `GET /health`: `cron_configured: true`, `last_cron_run_at`
advancing, `cron_stale: false`. Overlapping triggers are safe (atomic
claim); running both the Cloudflare cron and an external trigger together
is also safe.

Until a trigger is wired, scheduled posts queue safely and publish on
the next cron run — nothing is lost, publishing is just delayed.
