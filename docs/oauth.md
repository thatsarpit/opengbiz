# OAuth 2.1 for MCP clients

OpenGBiz can act as its own OAuth 2.1 authorization server so OAuth-only MCP
clients (claude.ai / ChatGPT custom connectors, Executor paste-a-URL import)
can connect without a static bearer. It is **off by default** and fail-closed.

## Enable

1. Apply migrations `0008_oauth.sql` (and later ones) before enabling.
2. Set `CANONICAL_ORIGIN=https://<your-worker>` (plain var; the one canonical
   https origin — issuer and resource are derived from it, never from the
   request host).
3. Set `OAUTH_OPERATOR_TOKEN` as a **Secret**: ≥32 chars, long random,
   distinct from the MCP, approval and dashboard tokens. This is the consent
   + admin credential. Store it in a password manager; never give it to an
   agent; only ever type it on this Worker's consent page on the canonical
   origin.
4. Check `GET /health` → `oauth_configured: true`.

Unconfigured ⇒ discovery metadata 404, OAuth endpoints 503, `/mcp` behaves
exactly as before (static bearer). Partial config is treated as unconfigured.

## Flow

- Discovery: `/.well-known/oauth-protected-resource/mcp` (RFC 9728) and
  `/.well-known/oauth-authorization-server` (RFC 8414). Unauthenticated
  `/mcp` returns 401 with `WWW-Authenticate: Bearer resource_metadata="…"`.
- Registration: dynamic client registration (RFC 7591), public clients only
  (`token_endpoint_auth_method=none`), or operator pre-registration via
  `POST /oauth/admin/clients`. Client ID Metadata Documents (CIMD) are not
  supported yet and are advertised as `false` honestly.
- Authorization: code flow with **PKCE S256 mandatory**, exact redirect-URI
  matching (loopback port exception per RFC 8252), RFC 8707 `resource`
  validated, RFC 9207 `iss` on responses. Consent requires the operator
  token typed each time (no session cookie); deny needs no token. Client
  names are shown labelled **unverified** — check the redirect host.
- Tokens: opaque, SHA-256 hashed at rest. Code 5 min single-use (replay
  revokes the issued grant), access 1 h, refresh 30 d rotating on every use
  (reuse revokes the whole family), grant absolute cap 90 d.
- Scopes: `mcp:read` (reads/drafts) and `mcp:propose` (propose writes,
  internal writes, and execute writes a human already approved). Consent can
  only downgrade; refresh can only narrow; insufficient scope returns 403
  `insufficient_scope` for step-up. **No scope can approve** — approval
  endpoints accept only the human-held approval bearer, and OAuth tokens get
  401 there.
- Revocation: `POST /oauth/revoke` (RFC 7009); admin list/disable/revoke at
  `/oauth/admin/*` with the operator bearer. If the operator token leaks:
  rotate it **and** `POST /oauth/admin/revoke-all`, then reconnect clients.

Static `MCP_BEARER_TOKEN` remains a full-scope legacy lane with no database
dependency. Per-client scoped tokens (`ogb1.…`) are separate — see
[client-scoping.md](client-scoping.md).
