# Better Auth merge prep (hosted tenant login)

Status: **foundation merged gated (v2.23.0), dependency not installed, not
deployed.** `src/auth-config.mjs` carries the fail-closed config validation,
role mapping and operator-bearer rejection, with tests. A Better Auth module
was also built and tested standalone on 2027-01-02 (586 lines, 6/6 tests on
Miniflare D1 with the real Better Auth handler); that handler + the
`better-auth`/`drizzle-orm` dependencies are not in this repo yet — adding
the first runtime dependency to a zero-dependency Worker is a reviewed
change with its own deploy approval.

## Verdict recap

- **Better Auth (MIT, $0 unlimited users/orgs)** primary; Clerk fallback.
  Clerk's org meter is the cliff (~$200/mo at 200 agency orgs vs $0).
- Self-hosted on the existing Worker + D1 via Drizzle `drizzle-orm/d1`.
- Identity only: `openid email profile` Google sign-in is a separate
  consent from the GBP `business.manage` connect flow. Never reuse the
  business grant as a login (see `multi-tenancy.md` invariants).

## Migration renumbering (do this first)

Live migrations run through `0011_payments.sql`. The tenancy draft was
renumbered to `migrations-draft/0012_tenancy_billing.sql` in v2.23.0.
Promotion:

| Draft | Promoted as | Contents |
|---|---|---|
| `migrations-draft/0012_tenancy_billing.sql` | `migrations/0012_tenancy_billing.sql` | orgs/users/memberships/invites, `gbp_clients.org_id` |
| Better Auth schema (new) | `migrations/0013_better_auth.sql` | Better Auth user/session/account/organization/member/invitation tables, prefixed to coexist in shared D1 |

Never edit an applied migration; tracking is by filename. Both new
migrations stay gated: code must fail closed (`migration_required` 503)
when tables are absent, matching the proposals/epoch pattern.

## Merge steps

1. Add dependencies `better-auth` + `drizzle-orm` (first runtime deps —
   record bundle-size delta in the PR; Worker free-plan size limit is
   the budget). Pin exact versions; no caret ranges on auth.
2. `src/auth.mjs`: `createAuth(env)` fail-closed — missing `DB`,
   `BETTER_AUTH_SECRET` < 32 chars, non-https `BETTER_AUTH_URL`, or
   half-configured Google vars ⇒ auth routes 503, operator lanes
   unaffected. Email/password min 10 chars; Google OAuth only when both
   `GOOGLE_AUTH_CLIENT_ID/SECRET` are set (distinct from the GBP OAuth
   client). 7-day sessions, org plugin enabled.
3. Routes: `/api/auth/*` handler, `/api/me`, onboarding org creation.
   Tenant routes keep the existing invariants: operator bearers get
   `403 operator_bearer_not_tenant`, cross-org ids 404, membership
   re-checked per request, cookie POSTs need CSRF header + same Origin.
4. Map Better Auth organization/member onto `gbp_orgs`/`gbp_memberships`
   roles (`owner/admin/approver/viewer`); Better Auth is identity,
   `src/tenancy.mjs` stays the authorization authority. Do not let
   Better Auth roles widen tenancy roles.
5. Tests: port the 6 standalone tests (fail-closed config, signup,
   org creation, cross-tenant 404, steal-bind 409, member bind/CSRF
   403) plus IDOR matrix against `tenant-api` routes. Full suite green
   before push; secret scan clean.

## Gates before public signup

- Transactional email for verification/reset (provider decision + SPF/
  DKIM on the sending domain); until then invite-only pilot.
- Turnstile on signup/login + WAF rate-limit rule (see
  `architecture.md` §5); DCR-style abuse caps apply to auth too.
- Google verification + GBP Basic API Access (see
  `google-verification-pack.md`) — tenant connect flow is useless while
  Testing-mode refresh tokens expire in 7 days.
- Legal: DPDP/GDPR duties for tenant PII (see
  `research/2027-01-02-legal.md`); privacy policy update naming Better
  Auth as processor-free self-hosted identity.

## Explicit non-goals

- No Clerk dependency in code (comparison only).
- No password storage outside Better Auth's hashed credential table.
- No merging operator bearers into tenant sessions, ever.
