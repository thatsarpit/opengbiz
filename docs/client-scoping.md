# Per-client scoped tokens

Global bearers can reach every connected client. Scoped tokens bind an agent
to a subset of clients:

- Format `ogb1.<token_id>.<secret>`, SHA-256 hashed at rest (migration
  `0009_scoped_tokens.sql`), 1–200 non-demo clients, expiry mandatory
  (default 30 d, max 90 d).
- Issue/list/revoke require the **global approval bearer**:
  `POST /scoped-tokens {client_ids, ttl_days?, label?}` (token shown once),
  `GET /scoped-tokens`, `POST /scoped-tokens/{token_id}/revoke`.
- Enforcement (MCP lane): every tool call is checked against the token's
  clients before validation/approval consumption; list/health/alerts/
  proposals are filtered; `gbp_disconnect_client` is always denied; a scoped
  token never falls back to global access. OAuth principals and global
  bearers are unchanged.
- Design-only (not enforced yet): scoped viewer/approval lanes and dashboard
  scoped sessions. Do not rely on them; the MCP lane above is the shipped
  surface.
