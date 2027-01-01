# Multi-tenancy design (commercial hosted mode)

Status: **foundation implemented, gated OFF, not deployed.** Platform
context: [architecture.md](architecture.md) §2–3 (identity lanes,
isolation), §5 (rate limiting), §10 (billing entitlements). Code:
`src/tenancy.mjs` + `src/tenant-api.mjs`; schema draft:
`migrations-draft/0012_tenancy_billing.sql` (deliberately outside
`migrations/` so `wrangler d1 migrations apply` cannot pick it up).
Self-host/operator mode is unchanged and remains the only live mode.
Public signup stays gated (see Launch gates).

## Model

- **Org** (`gbp_orgs`) is the tenant: slug, status, plan, entitlement state,
  billing linkage. One org = one paying customer (a business or an agency).
- **User** (`gbp_users`) is a human. No password column, ever (below).
- **Membership** (`gbp_memberships`) joins user↔org with a role:
  `owner` (billing, members, org), `admin` (members, clients, approve),
  `approver` (read + decide proposals), `viewer` (read only).
- **Client** (`gbp_clients.org_id`) is a connected Google Business Profile
  account. `org_id NULL` = legacy operator client, **invisible to every
  tenant** (fail closed — never "unassigned therefore shared").
- **Plan** (`PLAN_CATALOG` in `src/tenancy.mjs`): solo 1 location/2 seats,
  growth 5/5, agency 25/15, scale 100/50, self_host unlimited (not sold).
  Approval safety is included on every plan and is never a limit.

## Invariants

1. **Operator bearers are never tenants.** MCP / approval / dashboard /
   OAuth-operator / cron / Pub/Sub credentials presented to a tenant route
   get an explicit `403 operator_bearer_not_tenant`. The reverse also holds:
   a tenant session is not accepted on any operator lane.
2. **Org predicate in SQL, always.** Tenant queries
   (`listOrgClients`, `getOrgClient`, `listOrgProposals`, `getOrgProposal`)
   filter/join on `org_id` in the statement; proposal reads JOIN through
   the owning client so a stale denormalized `proposals.org_id` cannot
   leak. Cross-org ids answer the same 404 as unknown ids (no oracle).
3. **Fail closed.** Unknown plan/status/role, suspended org, revoked or
   expired session/membership, missing tables (draft not applied) → deny
   with a specific code. Nothing falls back to operator scope.
4. **Same approval semantics.** Tenant approve/reject delegates to the same
   `decideProposal()` as the operator approval lane (exact-payload hash,
   connection epoch, atomic claim, single-use 15-minute approval), after
   role + entitlement + org-ownership checks. The audit trail names the
   tenant user/org. A tenant approver still cannot make an agent publish
   anything that was not proposed as an exact payload.
5. **Entitlement modes** (`entitlementDecision`): `full` (trialing/active,
   cancelled-until-period-end), `grace` (past_due inside 7-day grace:
   drafts viewable/proposable, **publishing paused** — approve denied, no
   growth), `read_only` (lapsed/paused/incomplete: read/export only; the
   30-day post-cancel export/delete window is a retention job, not an
   entitlement flip that would block export), `blocked`
   (suspended/unknown). A paid period that ended with no renewal event is
   read-only, not silently full access.

## Sessions and identity (login not built yet)

Tenant session token: `ogbt1.<session_id>.<secret>`, SHA-256 hash at rest,
bound to exactly one (user, org) pair, ≤7 days, revocable; membership is
re-checked on every request, so revoking a membership kills live sessions.
Cookie (`opengbiz_tenant_session`, HttpOnly/Secure/SameSite=Strict) or
Bearer; cookie POSTs additionally require the CSRF header + same Origin.

There is deliberately **no login route yet** and no password storage.
`issueTenantSession()` exists for the future login handler only. Identity
proofing design, in order of preference:

1. **Magic link** (email, single-use, 15 min, hash at rest — same pattern
   as connect-link nonces) for the closed pilot: no new vendor, no
   passwords to breach. [architecture.md](architecture.md) names Better
   Auth as the hosted identity layer; adopting it (a runtime dependency in
   a zero-dependency Worker) vs. this provider-agnostic session table is
   an explicit decision for the login build, not assumed here.
2. **Google OIDC sign-in** (`openid email profile` only — a *separate*
   consent from the GBP `business.manage` connect flow; never reuse the
   business grant as a login) once public signup opens.
3. Invites (`gbp_org_invites`): owner/admin invites by email, hash-only
   single-use token, role capped below owner, email-bound acceptance.

Do not hand-mint sessions in production outside a documented pilot
runbook; do not add passwords without a separate reviewed design
(hashing, reset, breach screening, MFA).

## Implemented surface (all gated by `TENANCY_ENABLED="true"`)

| Route | Who | What |
|---|---|---|
| `GET /api/tenant/me` | any role | user, org, role, plan, entitlement mode |
| `GET /api/tenant/clients[/{id}]` | read | org clients only, no email/tokens |
| `GET /api/tenant/approvals` | read | org proposal queue (public shape, no approval_id) |
| `POST /api/tenant/proposals/{id}/approve\|reject` | approver+ | shared `decideProposal()` |
| `POST /api/tenant/logout` | any role | revoke session + clear cookie |

Not yet built (do not promise): tenant dashboard UI, tenant client
connect/binding self-serve, member management UI, tenant-issued scoped
MCP tokens / OAuth grants (schema columns drafted; both surfaces stay
operator-only until grant→org binding is enforced and tested), durable
rate-limit counters (tenant/webhook lanes use the composite in-isolate
limiter in `src/rate-limit.mjs`; WAF + Workers Rate Limiting bindings
are the hard layers per architecture.md §5), per-tenant Google quota
fairness, data export/delete self-serve.

## Client assignment runbook (after draft is promoted + applied)

Per client, in order: set `gbp_clients.org_id`; backfill
proposals/approvals/scheduled/audit `org_id` from the client; set a
location binding (`POST /client-bindings`, migration 0005) so the client
can only touch its own locations; verify with a tenant session that the
client appears in exactly one org and its queue is correct; only then
invite that org's users. Moving a client between orgs = same steps plus
revoking that client's pending proposals/approvals and scoped tokens
(connection-epoch bump via disconnect/reconnect is the blunt, safe way).

## Launch gates (all required before `TENANCY_ENABLED` in production)

1. Google GBP API access + OAuth verification for the hosted project.
2. Real privacy/terms/refund/support contacts; data-retention and
   disconnect/delete behaviour matching Google policy.
3. Draft migration reviewed, promoted to `migrations/0011_…`, applied to a
   staging D1, backup/restore drilled.
4. Tenant-isolation tests green (this suite) + a manual cross-org probe
   against staging with two real orgs.
5. Login flow (magic link) built and reviewed; invite flow; session
   revocation on membership change verified.
6. Billing gates in [billing.md](billing.md) if charging from day one;
   a closed allowlisted pilot may run on manual entitlement instead.
7. WAF rate-limit rules; alerting on `quarantined` billing events and
   tenant auth-failure spikes.
8. Client report links, if issued: draft 0013 promoted/applied with the
   tenancy schema, serving route behind `checkClientReportAccess()`
   (uniform 404, `Cache-Control: no-store`, rate-limited), revoke +
   access-audit surfaced in the tenant UI before the first real link.
