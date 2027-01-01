#!/bin/sh
# Approval flow: the HUMAN creates an approval for the exact payload, then the
# AGENT executes the write with the approval_id. Two different tokens.
# Usage:
#   WORKER=https://<your-worker> APPROVAL_BEARER_TOKEN=... MCP_BEARER_TOKEN=... sh examples/approval-flow.sh
set -eu
: "${WORKER:?set WORKER to your Worker URL}"
: "${APPROVAL_BEARER_TOKEN:?human-held approval token}"
: "${MCP_BEARER_TOKEN:?agent-held MCP token}"

PAYLOAD='{"client_id":"acme-cafe","account_location":"accounts/123/locations/456","review_id":"accounts/123/locations/456/reviews/789","comment":"Thank you for visiting — see you again soon!"}'

echo "1) Human: create approval (check preview/summary in the response)"
curl -s "$WORKER/approvals" \
  -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d "{\"tool\":\"gbp_reply_review\",\"payload\":$PAYLOAD}"
echo
echo "2) Agent: execute within 15 minutes, same arguments + approval_id"
echo "   (paste the approval_id from step 1)"
cat <<EOF
curl -s "$WORKER/mcp" \
  -H "Authorization: Bearer \$MCP_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"gbp_reply_review","arguments":{...same payload...,"approval_id":"<approval_id>"}}}'
EOF

echo
echo "Alternative — proposal queue: agent files the exact payload, human decides."
cat <<'EOS'
# Agent (MCP token): create pending proposal (grants nothing)
curl -s "$WORKER/proposals" -H "Authorization: Bearer $MCP_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{"tool":"gbp_reply_review","payload":{...same payload...}}'
# Human (approval token): approve -> returns approval_id (15 min, single-use)
curl -s -X POST "$WORKER/proposals/<proposal_id>/approve" \
  -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN"
# ...or reject:
curl -s -X POST "$WORKER/proposals/<proposal_id>/reject" \
  -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN" \
  -H "content-type: application/json" -d '{"note":"tone off"}'
EOS
