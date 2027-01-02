# Changelog

All notable changes to OpenGBiz are documented here, in
[Keep a Changelog](https://keepachangelog.com/) format. This project uses
semantic versioning. A code release is not a deployment: upgrading a live
Worker additionally requires the pre-deploy gate in `DEPLOY.md` (migrations
first, secrets as Secret bindings, distinct approval token).

## [2.37.0] — 2027-01-02

### Added
- Alert recipient verification (`src/alert-recipients.mjs`, draft
  verification columns merged into draft `migrations-draft/0015_alert_sender.sql`): confirmed opt-in with
  hashed single-use 24h verification tokens (attempt-capped, resend
  cooldown/daily cap), scope+epoch binding so a token cannot verify a
  recipient for another client or after disconnect, global suppression
  for hard bounce/invalid/complaint/unsubscribe, scope-required
  eligibility (no backlog blast to newly verified recipients), and a
  sender-readiness checklist (SPF/DKIM/DMARC, verified recipient).
  Sender planner enforces verification when records are supplied
  (legacy consent-only plans are stamped not-sendable); corrupt/stale
  verified records and unknown-reason suppressions fail closed.
  Dashboard alert card shows the recipient registry is not stored yet;
  nothing sends. Research:
  `docs/research/2027-01-02-alert-recipients.md`.

## [2.36.0] — 2027-01-02

### Added
- Alert prefs wiring: dashboard Settings toggles (new reviews, low-star
  instant, 4–5★ digest) and quiet-hours start/end now shape the alert
  queue end to end — browser sends them per request, the server parses a
  strict allowlist (`alertPrefsFromQuery`), disabled tiers are suppressed
  and counted (never silently re-tiered), and a serious allegation still
  surfaces while any tier is enabled. Full mute wins over everything.
  Prefs ride the portable settings bundle like the rest.
- Gated alert sender design (`src/alert-sender.mjs`, `docs/alert-sender.md`,
  draft ledger `migrations-draft/0015_alert_sender.sql`): a dry-run
  delivery planner with explicit per-recipient consent records (granted
  at, notice version, channel scope, revocation, yearly re-confirmation),
  exact per-location routing (no wildcards, no default recipient),
  business-key dedupe with cooldown (tier escalation re-alerts), quiet
  hours, daily instant cap overflowing to a labelled digest, and a
  four-gate `senderGate()` that defaults off. Nothing sends; WhatsApp
  routes are rejected (not a feature); approval gate untouched.
  Research: `docs/research/2027-01-02-alert-sender-design.md` — Pub/Sub
  at-least-once dedupe, Cloudflare Email binding, CAN-SPAM/DPDP consent
  shape; no latency or deliverability claim.

### Fixed
- Dashboard `/app.js` syntax error: single-escaped backslashes inside
  the `APP_JS` template literal (settings-import guardrail regex,
  confirm-dialog newlines) were eaten at runtime, so the served client
  JS did not parse. Double-escaped; a parse regression test now guards it.

## [2.35.0] — 2027-01-02

### Added
- Alert delivery planner (`src/alert-delivery.mjs`): turns triage into a
  sender-ready plan — dedupe fingerprints (no comment text in state),
  re-alert only on tier escalation after a cooldown (serious allegation
  bypasses it), urgent/prompt instant vs daily digest (empty digest
  never scheduled), per-day instant cap with overflow rolled into the
  digest instead of dropped (serious allegations bypass the cap),
  historical-import seeding, pause/channel-off suppression with named
  reasons, and two-phase state (`commitAlertDelivery` records only
  provider-accepted deliveries, bounded with oldest-first pruning).
  Channels are email/dashboard only; WhatsApp is rejected by name.
  Dashboard alert card shows a payload-free delivery-plan preview
  labelled as having no dedupe state yet. Planning only: no alert is
  sent, and the UI says so. Research:
  `docs/research/2027-01-02-alert-delivery.md` — digest/rating routing
  is incumbent table stakes, historical-import suppression is documented
  practice, caps/quiet-hours/escalation are undocumented design choices,
  and no SMB evidence supports a magic alerts-per-day number.

## [2.34.0] — 2027-01-02

### Added
- Review alert triage (`src/review-alerts.mjs`): deterministic
  urgent/prompt/digest/none classification of unreplied reviews —
  1–2★ urgent, 3★ same-day, 4–5★ digest, serious allegation urgent at
  any rating, SLA-overdue escalation, quiet-hours deferral (urgent
  bypass opt-in), neutral "unusual review burst" flag, edited-review
  re-alert only on material worsening, and a PII-redacted payload
  contract for a future sender. Surfaced as an "Alert queue" card in
  the dashboard reviews view. Classification only: no alert is sent
  yet, and the UI says so. Research:
  `docs/research/2027-01-02-review-alert-triage.md` — rating-filtered
  instant-vs-digest is table stakes in paid tools and absent from
  Google's free alerts; keyword escalation is differentiating; no
  latency/revenue claim is evidenced.
- First-reply stamps (below, 2.33.0) ship in the same push; they were
  built and reviewed in the previous hourly run but the push was
  blocked overnight.

## [2.33.0] — 2027-01-02

### Added
- First-reply stamps (`src/reply-stamps.mjs`, draft schema
  `migrations-draft/0014_reply_stamps.sql`): when OpenGBiz posts a reply
  it records a write-once `first_reply_at`, because Google's
  `reviewReply` exposes only `updateTime` (last modified) — an edited
  reply previously inflated response-time stats to its latest edit.
  `responseStats` now prefers the stamp, falls back to Google's
  last-update time for replies posted outside OpenGBiz (never
  backfilled), reports the mix as `measured_by_source`, and ignores
  stamps inconsistent with Google's data. Deleting a reply through
  OpenGBiz clears its stamp. Stamping is best-effort and gated: while
  draft migration 0014 is unapplied, posts still succeed and reads keep
  the labelled Google fallback. Wired into `gbp_reply_review`,
  `gbp_delete_reply`, `gbp_list_reviews`, the weekly report and the
  dashboard reviews view. Research:
  `docs/research/2027-01-02-first-reply-stamp.md` — Google documents no
  reply createTime (v4/v1alpha); competitors report average response
  time without publicly defining edit handling; keep the stamp, no
  ranking claim.

## [2.32.0] — 2027-01-02

### Added
- Star-rating reply examples on `/try/` (`STAR_EXAMPLES` in
  `src/demo-draft.mjs`): one fictional review + reply per rating 5→1,
  rendered server-side (indexable, no JavaScript needed) with per-rating
  guidance. Replies are generated by the same guardrail-checked
  `demoDraft` engine as the interactive preview, so the page cannot show
  copy the guardrails would block; examples are labelled fictional and
  make no ranking or results claim, and each shows a Hinglish version
  beside the English reply (a Hinglish showcase global free tools
  miss; the engine itself mirrors the reviewer's language). FAQ structured data gains a star-rating question. Research:
  `docs/research/2027-01-02-star-rating-examples.md` — keep as worked
  examples, kill the static 60-template dump competitors flooded in
  late 2026; no traffic/revenue claim is evidenced.

## [2.31.0] — 2027-01-02

### Added
- Reply speed & ageing (`responseStats` in `src/insights.mjs`): median and
  p90 reply time, % answered within 24h/72h, unreplied ageing buckets
  (under a day / 1–3d / 3–7d / 7+ days / unknown age), low-star
  waiting 3+ days, and oldest unreplied — in the dashboard reviews view
  ("Reply speed & ageing" card) and as a `response_time` section + line in
  the weekly report. `compactReview` now carries `reply_updated_at`
  (Google's `reviewReply.updateTime`). Honesty rules: that timestamp is
  the reply's last update, so edited replies measure to their latest edit
  (stated in UI/report); missing/invalid/future timestamps are counted as
  unmeasured and excluded, never treated as instant; no measured replies
  renders "not measured", never a fake 0; capped scans are flagged.
  Research: `docs/research/2027-01-02-response-time.md` — 89% of consumers
  expect a reply and 81% within a week (BrightLocal 2026, US); response
  *rate* is table stakes but response-*time* analytics are enterprise/
  done-for-you territory (Birdeye reports; Reviewshake done-for-you), so
  median + ageing in the free dashboard is the wedge. No ranking claim:
  Google names review count/rating, not reply speed.

## [2.30.0] — 2027-01-02

### Added
- Per-link revocation + access audit for client report links
  (`src/client-report-links.mjs`, draft schema
  `migrations-draft/0013_client_report_links.sql` — deliberately outside
  `migrations/`, not applied, no route wired): registry keyed by an
  opaque linkId inside the signed token, SHA-256 token hash at rest
  (token shown once, never stored/listed/logged), uniform-deny access
  check that re-checks revocation/expiry/binding against durable state
  on every call and denies the view if the audit write fails,
  scope-checked idempotent revoke (tombstone, allowlisted reason codes,
  no free text) plus revoke-all for offboarding/leaks, agency inventory
  and per-link access summary with no usable secrets in the output, and
  180-day retention pruning that never touches active links. The audit
  log stores event/reason/timestamp only — no IP, user-agent, referrer
  or token — and unknown-token probes write no rows. Real per-client
  links remain gated on hosted tenancy + serving-route launch gates;
  the public `/client-report/` sample now says so accurately. Research:
  `docs/research/2027-01-02-client-report-revoke-audit.md` — a share
  link is a bearer capability, the recurring failure is invisibility,
  and tombstone-plus-hash reconciles audit evidence with destroying
  the credential.

## [2.29.0] — 2027-01-02

### Added
- White-label client report link foundation (`src/client-report.mjs`) +
  public sample at `/client-report/`: aggregate-only allowlist sanitiser
  (reviewer names/text and unknown keys dropped, contact/domain/token-
  shaped labels rejected, inconsistent counts fail closed, unmeasured sections
  render "not measured", never fake zero), signed expiring link token
  (max 30 days) bound to scope + client + connection epoch + exact
  report hash with uniform-null verification, and a branded, noindex,
  script-free report renderer (powered-by removal only via plan
  entitlement, never a caller flag). The public page is a fictional
  sample with an honest status note: real per-client links ship with
  hosted tenancy once per-link revocation and access audit land, because
  a share link is a bearer credential. In sitemap + robots; landing
  footer/FAQ link Client reports. Research:
  `docs/research/2027-01-02-client-report-link.md` — white-label
  reporting is table stakes but usually gated (contract minimums, logo
  add-ons, quote-only tiers) and portal-bound, so the wedge is packaging:
  no-login expiring link, white label included, aggregate proof-of-work.

## [2.28.0] — 2027-01-02

### Added
- Free paste-a-review demo (`/try/` + `POST /api/demo/draft`,
  `src/demo-draft.mjs`): paste a review, pick stars, get three
  guardrail-checked reply drafts (warm/professional/short) in
  English/Hinglish/Hindi, referencing what the reviewer mentioned.
  Deliberately deterministic — no public AI endpoint, so no
  denial-of-wallet surface; nothing stored or logged, PII redacted before
  drafting, serious-allegation warning, strict input validation,
  20/hour/IP fair-use rate limit, WhatsApp/start funnel after value.
  In sitemap + robots; landing footer links Try free. Script pages now
  send CSP `connect-src 'self'` so first-party fetches work.
  Research: `docs/research/2027-01-02-paste-a-review-demo.md` — incumbents
  offer no free tool, Gemini is the free baseline, 50% of consumers are
  put off by generic replies (BrightLocal 2026), so the demo sells
  guardrails and approval, not generation.

## [2.27.0] — 2027-01-02

### Added
- Competitor switcher importers (`src/switcher-import.mjs`): preview-first
  CSV import for operators leaving Birdeye, Podium, NiceJob, GatherUp or
  Grade.us — tolerant header-alias mapping shown in the preview, scored
  source detection, contacts normalised with blocked/opted-out rows kept
  suppressed, consent marked unconfirmed until a human confirms a lawful
  basis, review-archive summary across every star band (no gating filter),
  and guardrail-clean template candidates from the operator's own past
  replies, mergeable as a settings bundle with no invented rules.
  Local-only CLI (`scripts/switcher-import-preview.mjs`, `--summary`
  redacts PII) so customer data is never uploaded to evaluate switching;
  importing sends nothing and posts nothing, approval gate untouched.
  Fictional example exports in `examples/switcher-import/`.
- Switcher SEO pages: `/switch/` hub plus
  `/switch/from-{birdeye,podium,nicejob,gatherup,grade-us}/` with dated,
  sourced export steps, what moves / what stays on Google, and a
  not-affiliated disclaimer. In sitemap + robots; landing footer links
  Switch; public `GET /api/switcher/vendors` metadata. Research:
  `docs/research/2027-01-02-competitor-importers.md`.

## [2.26.0] — 2027-01-02

### Added
- One-click exit bundle (`src/exit-bundle.mjs`): the operator's own
  settings/templates/rules/workflow notes in one checksummed JSON file
  (the builder also carries a client list, ids/labels only, and aggregate
  report snapshots when a caller supplies them) —
  with a SHA-256 manifest, includes/excludes lists and a revoke/delete
  checklist. `verifyExitBundle` fails closed on checksum mismatch,
  secret-looking fields or a newer format; secrets and reviewer text are
  stripped by allowlist at build time. Dashboard Settings gains
  "Download exit bundle", and Import settings now also accepts an exit
  bundle. Research: `docs/research/2027-01-02-anti-contract.md` —
  cancellation/lock-in is a leading documented complaint against
  incumbent review suites, so "no lock-in" is now a verifiable file.

## [2.25.0] — 2027-01-02

### Added
- Starter template packs for agencies: café & restaurant, clinic & dental,
  salon & spa, and trades & home services (`src/template-packs.mjs`), each a
  portable `opengbiz-settings` bundle of guardrail-clean reply templates and
  auto-draft rules. Public `GET /api/template-packs` and
  `GET /api/template-packs/{id}`, dashboard Settings gallery with preview
  confirm and merge (operator brand/sign-off/settings always kept), example
  JSON in `examples/template-packs/`. Applying a pack never posts anything;
  exact-text human approval still gates every reply. Research:
  `docs/research/2027-01-02-template-packs.md`.

## [2.24.0] — 2027-01-02

### Added
- Portable settings bundle (no lock-in, proof not hero): versioned
  `opengbiz-settings` JSON export/import for preferences, reply templates,
  auto-draft rules and review workflow metadata
  (`exportSettingsBundle`/`importSettingsBundle` in
  `src/dashboard-prefs.mjs`, dashboard Settings export + import with a
  confirm summary). Import is strict — 512 KB cap, template/rule/meta caps,
  unknown keys dropped, `__proto__`-style keys rejected, rules pointing at
  missing templates dropped, guardrail-tripping templates warned, legacy
  pre-2.24 `{prefs,templates,rules}` exports recognised, merge mode in core
  logic. Importing never posts: rules only choose a draft, exact-text human
  approval still gates every write. Sample bundle:
  `examples/settings-bundle.example.json`.
- Research: `docs/research/2027-01-02-portability.md` — competitor export
  teardown (review/contact CSV is table stakes; no rival documents
  re-importable template/voice/rules export), switching-cost evidence,
  GDPR Art. 20 vs DPDP (no portability right) notes, keep-as-proof verdict.
  Landing cancel FAQ now states the portability fact plainly.

## [2.23.0] — 2027-01-02

### Added
- Benchmark SEO pages: `/benchmarks/` hub, flagship
  `/benchmarks/google-review-reply-rate/` (three cited 2026 studies side by
  side with Wilson CIs, never averaged, no guarantees), and
  `/benchmarks/methodology/` (definitions, refused data sources, publish
  gates). In sitemap + robots; programmatic publish gate in code
  (`src/benchmarks.mjs`).
- Agency white-label foundation, gated (`src/white-label.mjs`): strict
  branding validation (https logo, hex colours, unknown keys dropped),
  reserved tenant slugs, signed client approval links bound to
  tenant/client/proposal/epoch/payload-hash with expiry cap, decision
  quorum policy. Not wired into the Worker.
- Better Auth merge foundation, gated (`src/auth-config.mjs`): fail-closed
  config validation (secret length, https URL, half-configured Google
  rejected, GBP client reuse rejected), role mapping that only narrows,
  operator-bearer rejection. Dependency not installed; no auth routes yet.
  Tenancy draft renumbered `0011` → `migrations-draft/0012_tenancy_billing.sql`
  (0011 is live payments).
- MCP registry prep: `glama.json`, offline validator
  (`npm run validate:registry`) checking server.json/glama.json against
  registry rules + package version, self-hosted listing description, and
  `annotations.title` + explicit hints (bounded-account `openWorldHint`)
  on all 39 tools. Submission remains gated (`docs/mcp-registry.md`).
- Fixed deploy-readiness env coverage for the WhatsApp approval module
  (`WHATSAPP_*`/`META_WA_*`/`YCLOUD_*` in wrangler example + DEPLOY.md).

## [2.22.0] — 2027-01-02

### Added
- Review-request kit (dashboard-features P0): Google-issued
  `metadata.newReviewUri` link with `writereview?placeid=` fallback
  (hostile/junk metadata rejected, honest null + reason), same-ask
  en/Hinglish/Hindi message with anti-gating/incentive lint, WhatsApp/
  SMS/mail share links and QR payload. MCP `gbp_review_request_kit`
  (39 tools) + dashboard Review requests section with local-only share
  log. Prepares only — sends nothing. `docs/review-requests.md`.
- (Pricing/payments below landed in code at v2.20.0 and deployed with
  v2.21.0; first changelogged here.)
- Regional PPP pricing: four bands (A/B/C/D) with charm-rounded local
  price book (`src/pricing.mjs`), `GET /api/pricing` geo preview from
  Cloudflare `cf.country`, landing auto local-currency with manual switch
  (display-only; checkout re-derives band from billing country).
- Razorpay payments gated by env secrets: India-INR subscription checkout,
  HMAC webhook verification, idempotent payment events, webhook-only
  entitlements (migration 0011). Unconfigured = 503, funnel unchanged.
- `docs/payments-regional-pricing.md`: dual-rail verdict (Razorpay India +
  Paddle MoR international, Dodo backup, Stripe not now), fees, FEMA/GST
  notes, Paddle fallback design, go-live steps.

## [2.21.0] — 2027-01-02
- Legal research pack: Google GBP/OAuth incl. hosted-MCP restriction, FTC/Google review rules, DPDP/GDPR, GST/export/MoR, AI disclosure, WhatsApp; P0/P1 gates, not legal advice.
- Inbuilt AI draft engine gated off: Workers AI default, Gemini/OpenRouter/BYOK, PII redaction, guardrails, evals; human approval always.
- Mobile-first PWA: manifest, offline shell (never caches auth/API), install, bottom nav, gated push; TWA/Capacitor verdict.

## [2.20.0] — 2027-01-02
- Dashboard Posts operator: `GET /api/dashboard/clients/{id}/posts`
  (binding-enforced, audited) surfacing scheduled + published posts merged,
  with filter/topic/search/sort, counts, due/failed states and a
  grouped-by-date calendar list. Read-only; writes stay approval-gated.
- Approval queue status tabs (pending/approved/rejected/expired/all) and
  audit-log load-more + tool filter.
- Commercial tenancy/billing foundation, **gated off by default and not
  deployed**: org/user/membership/role/plan model with entitlement modes
  (full/grace/read-only/blocked), DB tenant sessions (operator bearers
  explicitly rejected as tenant credentials), org-scoped dashboard/
  approvals API delegating to the same proposal-decision path as the
  operator lane, and Paddle/Razorpay webhook receivers (raw-body signature
  verification, checkout-intent linkage, idempotent event ledger,
  out-of-order/terminal guards) applying entitlements. Schema is a draft
  in `migrations-draft/0011_tenancy_billing.sql`, deliberately outside
  `migrations/` so it cannot be applied by accident. No live keys, no
  checkout creation, no provider API calls. Design + launch gates:
  `docs/multi-tenancy.md`, `docs/billing.md`.

## [2.18.0] — 2027-01-02

### Added
- Google OAuth verification prep pack (`docs/google-verification-pack.md`):
  exact consent-screen values, copy-paste Basic API Access use case and
  `business.manage` scope justification, timed demo-video script, GBP quota
  notes (0 QPM before approval, 300 QPM default after), and the ordered
  pre-submission checklist.
- Real public legal pages at `/privacy` and `/terms` (Google user-data
  access/use/storage/sharing, Limited Use disclosure, disconnect/deletion,
  honest hosted-cohort terms — no invented checkout/refund promises), plus
  `/robots.txt`, `/sitemap.xml` and `/favicon.svg`. Legacy `/gbp` and
  `/gbp/privacy` redirect to `/` and `/privacy` so there is one canonical
  homepage/privacy URL. Placeholder `hello@example.com` contact removed;
  public contact is `hello@arpitbajpai.io`.

### Changed
- Landing polish: explicit "How connecting Google works" section for users
  and OAuth reviewers, privacy/terms/contact footer links matching the
  consent screen, FAQ structured data matching the visible FAQ, canonical/OG
  URLs derived from the serving origin (self-host correct), favicon,
  scrollable comparison table, accessible star rating, reduced-motion
  support, public caching for landing/legal pages, and honest copy (no
  unverified competitor price range; hosted copy says the slot is
  confirmed first, since checkout is not live).

## [2.17.0] — 2027-01-02

### Added
- Dashboard product wave: Settings section (theme/density/accent branding,
  default filter/sort, notification preferences, brand name/sign-off,
  preferences export) and Templates & voice section (tone/language, custom
  templates with `{name} {business} {stars}` variables).
- Reviews inbox bulk actions: select shown, bulk copy drafts, CSV/JSON
  export (formula-injection defended); per-review tags, assignee, internal
  notes and workflow status. Local-only in the operator's browser until
  tenant accounts ship — labelled in the UI.
- Auto-draft rules logic (`src/dashboard-prefs.mjs`): stars + keyword picks
  a template draft; never auto-posts, 1–3 star always human-approved.
- Report JSON export + print/PDF; command-palette export actions.
- `docs/dashboard-features.md`: full feature matrix vs competitors,
  honest shipped/local/planned/blocked status and priority roadmap.

## [2.16.0] — 2027-01-02

### Added
- Platform architecture + threat model (`docs/architecture.md`): identity
  lanes, multi-tenant isolation, onboarding, rate limiting/abuse, DR,
  queues, observability, billing entitlements, honest launch gates.
- Composite rate limiter (`src/rate-limit.mjs`): per-IP (IPv6 /64) +
  per-principal + per-tenant policies, all-or-nothing recording, optional
  Cloudflare Rate Limiting binding gate with per-lane fail modes.
- Hosted onboarding state machine (`src/onboarding-flow.mjs`):
  preview-first/pay-before-service funnel, resumable blocked/abandoned
  states, entitlements, drop-off nudges.

### Fixed
- `429` responses now carry an accurate computed `Retry-After` instead of
  a flat 60s (wrong for hourly/10-minute windows).

## [2.15.0] — 2027-01-02

### Added
- Landing v3: animated high-end marketing page, still one self-contained
  Worker response (inline spring/WAAPI motion, no CDN or external assets,
  CSP first-party, `prefers-reduced-motion` respected, readable with JS
  off). $0 self-host vs $12 hosted hero, interactive approval-queue demo
  (sample data, approve/edit/skip), scroll reveals, counters, honest
  feature marquee, currency (USD/INR) + billing (annual/monthly) pricing
  toggles, onboarding flow, MCP/agent section with copyable endpoint,
  branding mark shared with `/start`, which gained entrance motion and
  the same brand tokens.

## [2.14.0] — 2027-01-01

### Added
- Commercial landing v2: buyer-first hero, approval-queue preview (demo
  data), published hosted pricing ($12/$29/$79, India ₹499/₹1,199/₹3,499),
  honest comparison and limits, FAQ, WhatsApp funnel, SEO/schema, sticky
  mobile WhatsApp CTA. Hosted checkout is not live; cohorts confirmed
  before payment.
- Self-serve start page at `/start` (plan picker preselected by query,
  onboarding steps, WhatsApp handoff; stores nothing) and `/pricing`
  redirect. `docs/commercial-plan.md`: pricing, unit economics, payments,
  Google/legal gates, launch sequence.

## [2.13.1] — 2027-01-01

### Security
- OAuth operator token must now differ from cron/Pub/Sub/Google/encryption
  secrets too (lane reuse fails OAuth closed); expired DCR clients can no
  longer consent or exchange; refresh-token scope narrowing is sticky;
  loopback redirects with userinfo/fragment rejected; OAuth body size
  checked from Content-Length before reading.
- Cron token distinctness also checked against Google/encryption secrets.
- Consent page discloses refresh lifetime; `mcp:propose` no longer
  pre-checked.

### Fixed
- Landing approval copy matches the read-only dashboard + approval-token
  model; OG/Twitter/theme meta; demo labelled as sample data.
- README endpoint table covers landing, OAuth, scoped-token and cron
  routes; token-lane count corrected. Dashboard inputs use 16px text
  (no iOS focus zoom); stale demo/snapshot copy removed.

## [2.13.0] — 2027-01-01

### Added
- Public landing page at `/` (`/login`, `/launches` redirect to `/app`).
- External cron trigger `POST /internal/cron/run-scheduled` for accounts
  with no free Cloudflare cron slot (docs/cron-scheduler.md): dedicated
  `CRON_BEARER_TOKEN` (≥32 chars, distinct from every other lane token,
  fail closed 503 unset/short/reused, header-only, `?token=` rejected),
  no caller parameters honoured, counts-only response, audited runs.
  `scheduled()` and the endpoint share one `runCronJobs` body.
- `/health` gains `cron_configured`, `last_cron_run_at`, `cron_stale`
  (read from the audit trail; fails soft if D1 is unavailable).

### Security
- `Strict-Transport-Security` + `Permissions-Policy` on Worker, OAuth and
  dashboard responses.
- `POST /oauth/authorize` is rate-limited (was unlimited).
- `PUBSUB_SECRET` reusing another lane's token now disables `/pubsub`
  (503) instead of silently collapsing lanes.

### Fixed
- Docs accuracy: README/docs no longer claim migrations stop at `0007`,
  no `ping`/`notifications`, or no per-client scoping; report-snapshot
  tools listed (38/38); roadmap refreshed to v2.13.0; docs index complete.

## [2.12.0] — 2027-01-01

### Added
- OAuth 2.1 authorization server for MCP clients (off by default, fail
  closed): RFC 9728/8414 discovery, DCR public clients, PKCE S256, consent
  gated by a distinct `OAUTH_OPERATOR_TOKEN`, `mcp:read`/`mcp:propose`
  scopes with 403 step-up, rotating refresh tokens with reuse revocation,
  RFC 7009 revocation + admin endpoints. No OAuth scope can approve writes.
  Migration `0008_oauth.sql`. See `docs/oauth.md`.
- Per-client scoped MCP tokens (`ogb1.…`, migration `0009_scoped_tokens.sql`):
  issued/revoked with the global approval bearer, enforced per tool call,
  list surfaces filtered, disconnect always denied.
- Scheduled-post connection epoch (migration `0010…`): queued posts are
  epoch-stamped and cancelled by cron after disconnect/reconnect; legacy
  NULL-epoch rows fail closed.
- Pub/Sub composite dedupe: `(subscription, messageId)` identity, payload
  hash conflict detection (first write wins, acked), delivery counts,
  UTF-8-safe decode, optional `PUBSUB_EXPECTED_SUBSCRIPTION` allowlist.
- Weekly report snapshots (`gbp_save_report_snapshot`,
  `gbp_list_report_snapshots`; 38 MCP tools): PII-stripped persisted metrics,
  previous-period deltas gated on same connection epoch.
- Executor GBP Manager example with inverted `withApprovals` rule
  (`examples/executor-gbp-manager/`, prepared, not deployed).

### Changed
- `GET /mcp` unauthenticated now returns 401 discovery challenge
  (authenticated still 405). `/health` gains `oauth_configured`.

## [2.11.0] — 2027-01-01

### Added
- MCP Streamable HTTP conformance (legacy handshake era): protocol-version
  negotiation (`2025-03-26`/`2025-06-18`/`2025-11-25`), `notifications/*`
  → 202, `ping`, empty `resources/list`/`prompts/list`, JSON-RPC error
  codes (`-32700`/`-32600`/`-32601` 404/`-32602`), `Origin` validation
  (`MCP_ALLOWED_ORIGINS`), content-type/accept checks, `WWW-Authenticate`
  challenge, tool `annotations` + titles, `structuredContent` on object
  results, initialize `instructions` stating the approval gate.
- `CANONICAL_ORIGIN` var: OAuth redirect + connect links always use the
  canonical host when an alias domain also serves the Worker.
- Per-client MCP setup docs (Muse, Codex, Cursor, Claude Code,
  Executor mcpRouter) and `docs/cron-scheduler.md` (Workers Free cron-limit
  workarounds, external-trigger endpoint design).

### Fixed
- Smoke `--expect-app`: healthy `/app` is 401 + login page (was expecting
  200, could never pass); 503 now names the dashboard-token
  misconfiguration. Smoke also verifies the MCP handshake
  (initialize/notification 202/ping) when a token is provided.
- Bearer scheme matching is case-insensitive (RFC 9110).

## [2.10.0] — 2027-01-01

### Security
- Connection epoch (migration `0007_connection_epoch.sql`, run-once, apply
  before this code): approvals and proposals are stamped with the client's
  epoch at mint; disconnect and every (re)connect bump it in the same UPDATE,
  and approval consume / proposal approve check it atomically — nothing
  minted under a previous Google connection can execute after a
  disconnect/reconnect. Pre-0007 approvals/proposals fail closed;
  `migration_required` maps to 503, stale epoch to 409
  `connection_epoch_stale`.
- Pub/Sub OIDC (opt-in): setting both `PUBSUB_OIDC_AUDIENCE` and
  `PUBSUB_OIDC_SERVICE_ACCOUNT` requires a Google-signed RS256 push token
  (exact audience + verified service-account email, JWKS keys) on `/pubsub`
  and the shared secret is never accepted; partial config fails closed
  (503); neither set keeps the legacy `x-pubsub-secret` relay mode unchanged.
  Not yet verified against a live Google push delivery.

### Added
- `gbp_posts_operator` read tool: scheduled queue + published posts merged
  per location with filter/sort/search (36 MCP tools; unknown post state is
  never shown as live).
- `gbp_onboarding_status` now also returns the binding checklist
  (connected/bound/verified/completeness/first review sync/approval token;
  unknown is never counted as failure) plus a plain-text rendering.
- Weekly report v2 inputs wired in the worker (posts cadence, completeness
  baseline, sample-capped labelling; unfetched sections report unknown).

### Notes
- Per-client token scoping (`src/client-scope.mjs`) remains library-only and
  unenforced — no scoped token issuer exists yet.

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
