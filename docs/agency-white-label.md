# Agency white-label spec

Status: **foundation built gated (v2.23.0), not wired in.** `src/white-label.mjs`
implements branding validation, tenant slugs, signed client approval links
and quorum policy with tests; nothing is served until hosted tenancy gates
pass. Self-hosted MIT core stays free; white-label + hosted WhatsApp
approval + custom domain are the paid layer. Custom domains remain build.
Client report links (v2.29.0, `src/client-report.mjs`): aggregate-only
allowlist sanitiser, signed expiring token bound to scope/client/epoch/
report hash, branded noindex renderer, fictional public sample at
`/client-report/`. Per-link revocation + access audit landed in v2.30.0
as a gated registry foundation (`src/client-report-links.mjs`, draft
schema `migrations-draft/0013_client_report_links.sql`, not applied, no
route wired): hash-only token storage, uniform-deny access check with
revoke/expiry re-checked per request, scope-checked idempotent revoke,
agency inventory/access summary, 180-day retention pruning, and an audit
log with no visitor identifiers (no IP/user-agent/referrer/token).
Real per-client links still gate on hosted tenancy, the serving route
with `Cache-Control: no-store` (never the public cache the fictional
sample uses) + rate limiting + uniform 404, opaque scope/client IDs
(the signed payload is readable by the link holder), branding loaded by
scope matching the link's branding hash, and an "anyone with this link
can view" warning at issue — see
`docs/research/2027-01-02-client-report-link.md` and
`docs/research/2027-01-02-client-report-revoke-audit.md`.

## Branding

Per-tenant display name, logo (https-only, content-type checked),
primary/accent colours (hex-validated), support email, legal footer,
locale/timezone. Applied to dashboard, per-host PWA manifest, approval
pages, email, WhatsApp template brand variable. All strings escaped —
branding is an XSS surface, test it. "Powered by OpenGBiz" removable
only on paid white-label tier; audit/legal footer never removable.

## Client approval links

Signed scoped link per proposal/client queue: hashed token bound to
tenant + client + proposal + epoch + payload hash, expiry ≤ proposal
expiry, single-decision, revocable, uniform 404, rate-limited, audited,
`noindex`, strict referrer policy. Page shows exact payload with
Approve / Request edit / Reject, no account needed. Tenant policy:
client approval alone, or agency + client quorum for high-risk tools.
Client edit requests create comment/new epoch, never direct mutation
unless tenant enables it. Links are capabilities like `approval_id`:
never logged, delivered via agency channel or bound-approver digest.

## Isolation and domains

`tenant_id` on every tenant table with composite indexes; tenant-scoped
query helper only; D1 has no RLS so adversarial tests are mandatory
(cross-tenant read/approve/token/hostname/session all fail closed).
Per-tenant envelope encryption for Google tokens/approver phones;
per-tenant hashed credentials; hostname resolves tenant before auth
from a verified table only — spoofed Host resolves to nothing.
Default `{slug}` subdomain; custom domain via Cloudflare for SaaS
custom hostnames with TXT verification and automatic SSL, fallback to
subdomain on failure. PWA manifest/cache per host.

## Pricing channel

Wholesale flat per location/month, no per-seat/per-approval metering,
fair-use WhatsApp utility allowance included (message cost is paise;
see `whatsapp-approval.md`), overage pass-through or soft-cap to
pull-mode, never surprise bills. Indicative: Agency $29/mo ≤10
locations, $79/mo ≤50, custom above; India INR + GST invoicing. Agency
sets client price, keeps margin, no revenue-share tracking in v1.
Downgrade removes branding/domain, never deletes data or blocks export.
