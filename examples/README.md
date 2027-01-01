# OpenGBiz examples

Copy-paste ways to talk to a deployed OpenGBiz Worker. Replace
`https://your-worker.example.com` with your Worker's URL and
`<MCP_BEARER_TOKEN>` with the token you set as a Worker secret.
Never commit a real token.

## MCP over HTTP (JSON-RPC)

OpenGBiz speaks MCP (protocol `2025-03-26`) at `POST /mcp`, authenticated
with the `MCP_BEARER_TOKEN` bearer token. Supported methods: `initialize`,
`tools/list`, `tools/call`, `ping`, `notifications/*` (38 `gbp_*` tools).

List the tools:

```bash
curl -s https://your-worker.example.com/mcp \
  -H "Authorization: Bearer <MCP_BEARER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Health check and the built-in demo client (sample data, no Google account):

```bash
curl -s https://your-worker.example.com/mcp \
  -H "Authorization: Bearer <MCP_BEARER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"gbp_health","arguments":{}}}'

curl -s https://your-worker.example.com/mcp \
  -H "Authorization: Bearer <MCP_BEARER_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"gbp_weekly_report","arguments":{"client_id":"demo"}}}'
```

## Connect an MCP client

Any MCP client that supports Streamable HTTP servers with a custom header
can connect directly, for example:

```json
{
  "mcpServers": {
    "opengbiz": {
      "type": "http",
      "url": "https://your-worker.example.com/mcp",
      "headers": { "Authorization": "Bearer <MCP_BEARER_TOKEN>" }
    }
  }
}
```

Exact config keys vary by client; check your client's MCP docs.

## Approvals (human-held, separate token)

Google writes never publish straight from an agent call. The flow is:

1. The agent proposes an exact write (tool + payload) to the human.
2. The human mints a single-use approval for that exact payload with the
   separate `APPROVAL_BEARER_TOKEN` (never give this token to the agent):

```bash
curl -s https://your-worker.example.com/approvals   -H "Authorization: Bearer <APPROVAL_BEARER_TOKEN>"   -H "Content-Type: application/json"   -d '{"tool":"gbp_reply_review","payload":{"client_id":"acme-cafe","account_location":"accounts/111/locations/222","review_id":"<review id from gbp_list_reviews>","comment":"Thanks for visiting!"}}'
# (demo client is read-only and cannot mint approvals — use a connected client)
# -> {"approval_id":"...","expires_in_minutes":15,"preview":"...", ...}
```

3. The agent executes the same write tool with that `approval_id` added to
   the arguments. The approval is bound to the exact payload hash, is
   single-use, and expires after 15 minutes — change one character of the
   payload and it no longer matches.

## No-auth demo endpoints

```bash
curl -s https://your-worker.example.com/demo      # sample weekly report JSON
curl -s https://your-worker.example.com/health    # service health
# /dashboard in a browser: full dashboard UI on sample data
```
