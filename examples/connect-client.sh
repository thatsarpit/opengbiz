#!/bin/sh
# Mint a signed, single-use, expiring OAuth connect link for one client.
# Send the returned connect_url to the client; they click Allow once.
# Usage:
#   WORKER=https://<your-worker> APPROVAL_BEARER_TOKEN=... sh examples/connect-client.sh
set -eu
: "${WORKER:?set WORKER to your Worker URL}"
: "${APPROVAL_BEARER_TOKEN:?human-held approval token}"

curl -s "$WORKER/connect-link" \
  -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN" \
  -H "content-type: application/json" \
  -d '{
    "client_id": "acme-cafe",
    "label": "Acme Cafe",
    "expected_email": "owner@acme.example",
    "ttl_hours": 24
  }'
echo
# Notes: expected_email binds the link to one Google account (optional);
# ttl_hours is 1-72 (default 24); add "reconnect": true if the client is
# already connected; slugs demo/admin/system are reserved.
