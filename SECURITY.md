# Security Policy

OpenGBiz handles Google OAuth refresh tokens for client businesses.
Treat every credential as production-critical.

## Reporting a vulnerability
Do **not** open a public issue. Contact the repository owner privately via
GitHub (thatsarpit) with steps to reproduce. You will get an acknowledgement
before any public disclosure.

## Operator rules
- Secrets (`GOOGLE_CLIENT_SECRET`, `MCP_BEARER_TOKEN`,
  `APPROVAL_BEARER_TOKEN`, `TOKEN_ENCRYPTION_KEY`) live only as Cloudflare
  Worker **Secret** bindings — never plain variables, never in git or chat.
- `APPROVAL_BEARER_TOKEN` must differ from `MCP_BEARER_TOKEN` and must never
  be given to an AI agent; approvals fail closed otherwise.
- Rotate any secret that was ever displayed in plaintext, then reconnect
  affected clients.
- Connect links are signed, expiring, and single-use; mint a fresh link per
  client and never reuse one.
