# Connect your agent (MCP)

```text
Endpoint:  POST https://<your-worker>/mcp
Header:    Authorization: Bearer <MCP_BEARER_TOKEN>
```

## Config example

For MCP clients that accept a remote server URL with static headers:

```json
{
  "mcpServers": {
    "opengbiz": {
      "url": "https://<your-worker>/mcp",
      "headers": { "Authorization": "Bearer <MCP_BEARER_TOKEN>" }
    }
  }
}
```

See [`examples/mcp-config.json`](../examples/mcp-config.json). Give the agent
**only** the MCP token. The approval token stays human-held — that separation
is what makes approval real ([approval-flow.md](approval-flow.md)).

## Protocol surface (minimal, stated plainly)

Implemented JSON-RPC methods: `initialize`, `tools/list`, `tools/call`.
Not implemented: `ping`, `notifications/initialized`, GET/SSE stream. Some
MCP clients may require those; specific third-party clients are not yet
verified end-to-end, and tested clients will be listed with dates as they
pass.

## Smoke test (demo data)

```sh
curl -s https://<your-worker>/mcp   -H "Authorization: Bearer $MCP_BEARER_TOKEN"   -H "content-type: application/json"   -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'

curl -s https://<your-worker>/mcp   -H "Authorization: Bearer $MCP_BEARER_TOKEN"   -H "content-type: application/json"   -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"gbp_weekly_report","arguments":{"client_id":"demo"}}}'
```

Demo mode is read-only sample data: Google writes for the `demo` client are
blocked in code.

## Notes for real clients

- Several args are optional in the tool schema but required in practice for
  real clients: `account_location` (reviews/drafts/posts/media/report),
  `location`+`start`+`end` (`gbp_performance`),
  `start_month`+`end_month` (`gbp_search_keywords`),
  `you`+`competitors` (`gbp_competitor_snapshot`).
- One global MCP bearer can read/write every client (agency-admin model).
  There is no per-client scoping yet — do not hand the MCP token to clients.
