# Research: per-link revocation + access audit (2027-01-02)

Question: what makes a no-login client report link (v2.29.0) safe enough
to issue for real, and what is the smallest honest control set? Method:
web research 2027-01-02, building on
`2027-01-02-client-report-link.md` (which set revoke + audit as launch
gates). Sources are practitioner/vendor guidance, not standards; design
choices below are labelled where they are ours.

## Findings

**A share link is a bearer capability.** Whoever presents it gets the
access, with no identity involved; it is copied by design, travels
through channels the issuer does not control, and cannot be attributed
to a person ([anyone-with-the-link analysis](https://safeguard.sh/resources/blog/anyone-with-the-link-is-not-an-access-control)).
Expiry bounds the window; it does not prevent leakage, and revocation
only stops future requests — copies already downloaded/screenshot stay
downloaded ([shared links are credentials](https://mediafire-files.com/shared-links-are-credentials/)).

**The recurring failure is invisibility, not sharing.** Guidance
converges on three views: per item (who/what has access, including
links), per workspace (every active link, creator, created, last
access), and per person on departure (what they shared). Log accesses
even when anonymous — when, which link — and surface last-accessed time,
the cheapest signal that an old link is still being read (same source).
Google Drive's model is the familiar reference: "anyone with the link"
vs restricted, closing a link stops future opening only, and admin
audit logs record sharing changes for a bounded retention (6 months in
Drive log events, per secondary summaries of Google Workspace docs —
verify against Google before quoting).

**Revocation must be real, reachable and checked per request.**
Re-checking revocation/expiry against durable state on every request —
revocation first and unconditionally — is the pattern in
[Record Store's sharing security design](https://docs.record-store.io/security/sharing-security/),
along with hash-at-rest lookup digests so listings/logs structurally
cannot leak the token, and rate-limited unknown-token probes.
[Revocation-semantics research](https://zylos.ai/research/2026-07-25-credential-revocation-tombstones-hash-at-rest/)
lands on tombstone-plus-hash: keep the row as audit evidence, destroy
the secret's usefulness; hard delete loses the evidence, flag-flip with
plaintext keeps a live credential. A fast SHA-256 is defensible for a
high-entropy token (NIST SP 800-63B look-up-secret logic, extrapolated —
our token is additionally HMAC-signed and bound to scope/client/epoch/
report/branding hashes).

**Audit without visitor tracking (our choice).** Access logs commonly
record IP/user-agent; for an aggregate-only client report that turns a
proof-of-work link into client surveillance and creates PII we then
must protect. We store event type, allowlisted reason code and
timestamp only. The agency still sees issued/viewed/denied/revoked,
view counts and first/last viewed — enough to spot a leaked link being
opened — with no visitor identifiers to leak. Unknown-token probes
write no audit rows (log-flooding / oracle), while presentations of a
real link (revoked, expired, mis-bound) do, via token-hash lookup.

## Verdict: build the registry now, keep issuing gated — v2.30.0

Implemented `src/client-report-links.mjs` + draft schema
`migrations-draft/0013_client_report_links.sql` (not in `migrations/`,
not applied, no route wired): register (hash-only, token shown once),
uniform-deny access check (revoke/expiry re-checked per call, audit
write failure denies the view), scope-checked idempotent revoke with
allowlisted reason codes, revoke-all for offboarding/leaks, agency
inventory + per-link access summary with no usable secrets in the
output, and 180-day retention pruning that never touches active links.

Remaining launch gates before a real link is issued: hosted tenancy
(0012) promoted/applied, serving route with `Cache-Control: no-store`
+ rate limiting + uniform 404, branding loaded by scope matching the
link's branding hash, and the "anyone with this link can view" warning
in the issuing UI. Kill condition unchanged: if this grows into a
client portal (login, per-reviewer data, settings) it loses the wedge.

Next ranked: (1) /try/ worked examples by star rating; (2) tenancy
login flow (magic link) design/build; (3) MCP Registry submission
(gated on registry/account steps).
