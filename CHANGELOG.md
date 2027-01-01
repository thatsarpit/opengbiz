# Changelog

All notable changes to OpenGBiz are documented here, in
[Keep a Changelog](https://keepachangelog.com/) format. This project uses
semantic versioning. A code release is not a deployment: upgrading a live
Worker additionally requires the pre-deploy gate in `DEPLOY.md` (migrations
first, secrets as Secret bindings, distinct approval token).

## [2.9.0] — 2027-01-01

### Security
- Final review pass (0 Critical/High): dashboard sessions now die when
  `DASHBOARD_BEARER_TOKEN` rotates; `approval_id` is no longer exposed via
  proposal lists/dashboard (approver-only); proposal queue filters in SQL
  with per-client pending cap + identical-payload dedupe (anti-flood);
  reconnect connect links require `expected_email` and cap at 24h;
  dashboard reviews endpoint enforces client location binding + audit,
  exactly like MCP targeted reads. Verified Google email is stored on
  connect.

### Added
- Real dashboard screenshots (desktop/dark/mobile, demo data labelled) in
  `assets/` and the README; mobile horizontal-overflow fix; accessibility
  fixes (focus-ring and error-toast contrast, command-palette Tab trap,
  single live-announcement channel, 44px coarse-pointer targets).

### Fixed
- Docs accuracy: migrations 0001-0006 + `DASHBOARD_BEARER_TOKEN` in deploy
  steps, endpoint table, disconnect/smoke/DEPLOY stale claims, examples
  approval flow (demo client cannot mint approvals).

## [2.8.0] — 2027-01-01

### Added
- Feature completeness: approval-queue proposals store (migration
  `0006_proposals.sql`; agent `POST /proposals` / `gbp_propose_write` creates
  a pending proposal only, human approval token approves/rejects, approval
  mints the existing hash-bound single-use 15-min approval; dashboard queue
  is a read-only viewer), reviews filter/search/sort + rating trend
  (sample-capped labelling) + read-only templates/voice in the dashboard,
  profile completeness score with honest unknown fields, approval-gated
  client disconnect (`POST /clients/{id}/disconnect`,
  `gbp_disconnect_client`: revoke grant, delete stored token, cancel queued
  posts/proposals), and dashboard command palette/toasts/sortable
  tables/sparkline. MCP tools 32 -> 35. Q&A remains unimplemented (no Google
  Q&A API tool/quota) and is documented as such, not faked.

## [2.7.0] — 2027-01-01

### Added
- Authenticated live dashboard at `/app` + `/api/dashboard/*`: real clients,
  reviews, normalised performance/keywords, approval/audit counts, health;
  `DASHBOARD_BEARER_TOKEN` login → HttpOnly session cookie, CSRF/origin,
  CSP, dark/light, skeleton/empty/error/stale states. Read-only; public
  `/dashboard` demo stays labelled sample data.
- Approval transparency: full unclipped preview + exact/canonical/executed
  payload in `POST /approvals`; unknown payload fields rejected.
- Client → account/location binding (`POST /client-bindings`, migration
  `0005_client_bindings.sql`, run once): bound clients enforced on approval
  mint, execution, targeted reads and scheduled publish; legacy unbound
  clients allowed with a warning. Pub/Sub message-id dedupe.
- README/docs overhaul: banner/logo, honest quickstart, feature table,
  architecture diagrams, `docs/`, `examples/`, issue/PR templates. Removed
  one-click deploy claim and CI badge (workflow not yet on main — GitHub App
  lacks workflows permission; badge returns when CI actually runs).

### Added
- `DEPLOY.md` operator runbook: preflight, fresh vs existing/shared D1
  (including baselining `d1_migrations` for hand-migrated databases),
  exact env/secret checklist, Google OAuth + Basic API access steps,
  Pub/Sub setup and its current header limitation, backup/rollback, and
  monitoring.
- `scripts/smoke.mjs` post-deploy smoke test (Node, zero dependencies):
  `/health` + version, unauthenticated 401 checks, demo-labelled
  `/dashboard`, MCP `tools/list`, `/app` login check (`--expect-app` once
  the authenticated dashboard lands), and an approval dry-run that creates
  an approval without executing it. Exit codes 0/1/2.
- This changelog.

### Changed
- `wrangler.example.toml` is now complete: `workers_dev`, custom-domain
  route placeholder, `[vars] GOOGLE_APP_STATUS`, D1 `migrations_dir`, and
  the full secret-name list (including `DASHBOARD_BEARER_TOKEN`).
- Deploy docs now use tracked migrations (`wrangler d1 migrations apply`)
  instead of "run all migration files", which could re-run the exactly-once
  `0003_security.sql` on an existing database.

### Fixed
- Documentation drift: `/pubsub` is header-only (`x-pubsub-secret`); a
  `?token=` query value is rejected. README and `.dev.vars.example`
  previously suggested the query form worked.

### Planned
- Pub/Sub OIDC verification so direct Google push subscriptions can
  authenticate without a relay; new-review alerts on stored events.
- CI workflow on main (blocked on GitHub App workflows permission) and a
  real dashboard screenshot in the README.

## [2.6.0] — 2027-01-01

### Added
- Public demo dashboard at `/dashboard` (sample data only, clearly
  labelled) and a standalone `dashboard-preview.html`.
- Security hardening: fail-closed auth, separate human-held approval
  bearer, signed single-use OAuth connect links, header-only Pub/Sub
  secret, rate limits, secret redaction in audit logs.

### Notes
- Migrations `0001`–`0004` must be applied before deploying this code;
  `0003_security.sql` runs exactly once. See `DEPLOY.md` §3.
