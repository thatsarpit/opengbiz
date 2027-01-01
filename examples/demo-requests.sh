#!/bin/sh
# Demo smoke test: no Google account needed. /mcp still needs the MCP bearer.
# Usage:
#   WORKER=http://localhost:8787 MCP_BEARER_TOKEN=... sh examples/demo-requests.sh
set -eu
: "${WORKER:?set WORKER to your Worker URL}"
: "${MCP_BEARER_TOKEN:?agent-held MCP token}"

curl -s "$WORKER/health"; echo
curl -s "$WORKER/demo"; echo
curl -s "$WORKER/mcp" \
  -H "Authorization: Bearer $MCP_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"gbp_weekly_report","arguments":{"client_id":"demo"}}}'
echo
