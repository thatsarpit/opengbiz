# Security Policy

OpenGBiz handles Google OAuth refresh tokens for client businesses.
Treat every credential as production-critical.

## Supported versions

Only the latest release on the default branch is supported with security
fixes. Operators run their own Worker — updating means deploying the new code
to your own Cloudflare account (apply new migrations first).

## Reporting a vulnerability

Do **not** open a public issue. Report privately via GitHub Security
Advisories for this repository ("Report a vulnerability" under the Security
tab), or contact the repository owner privately via GitHub (thatsarpit) with
steps to reproduce. You will get an acknowledgement within 72 hours, and a
fix or mitigation plan before any public disclosure. Please do not include
real client data or live tokens in a report — redact them.

## Operator rules

- Secrets (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MCP_BEARER_TOKEN`,
  `APPROVAL_BEARER_TOKEN`, `TOKEN_ENCRYPTION_KEY`, `PUBSUB_SECRET`) live only
  as Cloudflare Worker **Secret** bindings — never plain variables, never in
  git or chat. Locally they live in `.dev.vars`, which is gitignored.
- `APPROVAL_BEARER_TOKEN` (16+ chars) must differ from `MCP_BEARER_TOKEN` and
  must never be given to an AI agent; approvals fail closed (503) otherwise.
  Approval is real only while the approval token stays human-held.
- Approvals/proposals are stamped with the client's connection epoch
  (migration `0007`); disconnect/reconnect bumps it, so nothing minted under
  a previous connection can execute after it.
- Rotate any secret that was ever displayed in plaintext, then reconnect
  affected clients.
- Rotating `TOKEN_ENCRYPTION_KEY` orphans stored refresh tokens — every
  client must reconnect afterwards. Plan for that before rotating.
- Connect links are signed, expiring, and single-use; mint a fresh link per
  client and never reuse one. Bind links to `expected_email` where possible.
- `/pubsub` auth is one explicit mode, never either/or: both
  `PUBSUB_OIDC_AUDIENCE` + `PUBSUB_OIDC_SERVICE_ACCOUNT` set ⇒ Google-signed
  OIDC push token required (exact audience + service account; shared secret
  never accepted; not yet verified against a live Google delivery); neither
  set ⇒ `x-pubsub-secret` header only via your relay. A query-string secret
  is rejected. Partial OIDC config fails closed (503). Events are stored,
  not alerted.
- Rate limits in the Worker are best-effort in-isolate. Add a Cloudflare WAF
  rate-limiting rule for hard enforcement on a public deployment.
