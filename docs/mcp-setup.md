# Connect your agent (MCP)

OpenGBiz is a remote MCP server over **Streamable HTTP** (stateless, JSON
responses, no session). One endpoint, one agent-held bearer token:

```text
Endpoint:  POST https://<your-worker>/mcp
Header:    Authorization: Bearer <MCP_BEARER_TOKEN>
```

Give the agent **only** the MCP token. The approval token stays human-held —
that separation is what makes approval real
([approval-flow.md](approval-flow.md)). Google writes are approval-gated:
the agent proposes exact payloads (`gbp_propose_write`), a human approves,
then the agent executes with the minted `approval_id`.

## Per-client setup

### Muse

`~/.config/muse/settings.json` (or project `.mcp.json`):

```json
{
  "mcpServers": {
    "opengbiz": {
      "type": "streamable-http",
      "url": "https://<your-worker>/mcp",
      "headers": { "Authorization": "Bearer <MCP_BEARER_TOKEN>" }
    }
  }
}
```

Headers are literal — `${VAR}` is not expanded — so the token sits in the
file. Keep the file private and never commit it.

### Codex

`~/.codex/config.toml`, token from the environment (never in the file):

```toml
[mcp_servers.opengbiz]
url = "https://<your-worker>/mcp"
bearer_token_env_var = "OPENGBIZ_MCP_TOKEN"
```

```sh
export OPENGBIZ_MCP_TOKEN=<MCP_BEARER_TOKEN>
# or: codex mcp add opengbiz --url https://<your-worker>/mcp --bearer-token-env-var OPENGBIZ_MCP_TOKEN
```

Without the env var Codex connects unauthenticated and gets 401 — that is
the expected failure mode, not a server bug.

### Cursor

`~/.cursor/mcp.json` (or project `.cursor/mcp.json`); `${env:NAME}` expands
in headers:

```json
{
  "mcpServers": {
    "opengbiz": {
      "url": "https://<your-worker>/mcp",
      "headers": { "Authorization": "Bearer ${env:OPENGBIZ_MCP_TOKEN}" }
    }
  }
}
```

Restart Cursor after editing.

### Claude Code

```sh
claude mcp add --transport http --scope user opengbiz https://<your-worker>/mcp \
  --header "Authorization: Bearer <MCP_BEARER_TOKEN>"
```

### Executor (mcpRouter app)

Executor's paste-a-URL import only accepts OAuth/no-auth servers, so a
bearer-protected server needs an authored app with a provider account that
stores the token as a secret field:

```ts
import { mcpRouter, mcpHealth } from "apps/mcp";
// provider: apiKey secret field `token`, hosts: ["<your-worker>"]
mcpRouter({
  url: "https://<your-worker>/mcp",
  account: ctx.app.accounts.service,
  headers: (account) => ({ Authorization: `Bearer ${account.fields.token}` }),
  cache: ctx.cache, signal: ctx.signal,
})
```

Tool `annotations` (`readOnlyHint`/`destructiveHint`) are advertised on
every tool, so Executor approval wrapping can prompt only for writes.
Rotate `MCP_BEARER_TOKEN` at registration: set the new value in Cloudflare
(Secret type) and paste the same value into Executor's connect form in the
same session — the bearer then lives only in those two secret stores.

### Generic remote-MCP clients

Any client that accepts a remote URL with static headers works with
[`examples/mcp-config.json`](../examples/mcp-config.json). OAuth-only
clients (claude.ai / ChatGPT custom connectors) cannot connect yet — there
is no OAuth authorization server; that is roadmap, not a config problem.
We deliberately do not publish `/.well-known/oauth-protected-resource`
metadata pointing at a non-existent authorization server.

## Protocol surface

Legacy handshake era, stateless: `initialize` (negotiates
`2025-03-26` / `2025-06-18` / `2025-11-25`), `notifications/*` → 202,
`ping`, `tools/list` (36 tools with annotations), `tools/call`,
`resources/list` / `prompts/list` (empty). JSON-RPC error codes:
`-32700` parse, `-32600` invalid request, `-32601` method not found (404),
`-32602` unknown tool. `GET /mcp` → 405 (no SSE stream). Browser `Origin`
is validated (same-origin or `MCP_ALLOWED_ORIGINS`); unauthenticated
requests get 401 with a `WWW-Authenticate: Bearer` challenge.

## Smoke test (demo data)

```sh
curl -s https://<your-worker>/mcp \
  -H "Authorization: Bearer $MCP_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Or run the full post-deploy check: `node scripts/smoke.mjs --base-url
https://<your-worker> --expect-app` (checks health, auth rejection,
dashboard labelling, `/app` login, tools/list and the MCP handshake).

Demo mode is read-only sample data: Google writes for the `demo` client are
blocked in code.

## Alias domains

An extra custom domain (e.g. `opengbiz.example.com`) can serve the same
Worker for the dashboard/API. Set `CANONICAL_ORIGIN=https://gbp.example.com`
(the origin registered in Google Cloud) so OAuth redirect URIs and connect
links always use the canonical host regardless of which alias minted them.

## Notes for real clients

- Several args are optional in the tool schema but required in practice for
  real clients: `account_location` (reviews/drafts/posts/media/report),
  `location`+`start`+`end` (`gbp_performance`),
  `start_month`+`end_month` (`gbp_search_keywords`),
  `you`+`competitors` (`gbp_competitor_snapshot`).
- One global MCP bearer can read/write every client (agency-admin model).
  There is no per-client scoping yet — do not hand the MCP token to clients.
