# How approval works

The agent can read and draft freely. It cannot publish. Every Google write —
review replies (including 1–3 star), posts, media, profile edits, notification
settings, and queueing a scheduled post — needs a single-use approval for the
exact payload.

## The flow

1. The agent drafts the exact write arguments (e.g. for `gbp_reply_review`:
   `client_id`, `account_location`, `review_id`, `comment`).
2. A human reviews them and creates the approval with the human-held token.
   The approval token never reaches the agent:

   ```sh
   curl -s https://<your-worker>/approvals      -H "Authorization: Bearer $APPROVAL_BEARER_TOKEN"      -H "content-type: application/json"      -d '{"tool":"gbp_reply_review","payload":{
           "client_id":"acme-cafe",
           "account_location":"accounts/123/locations/456",
           "review_id":"accounts/123/locations/456/reviews/789",
           "comment":"Thank you for visiting — see you again soon!"}}'
   ```

   Response: `approval_id`, `expires_in_minutes: 15`, `preview`, `summary`.
   Check the preview/summary: right business, right text, right target.
3. The agent calls the tool over MCP with the same arguments plus
   `approval_id`, within 15 minutes.

## What the Worker guarantees

- The approval is bound to a SHA-256 hash of the canonical JSON of
  `{tool, payload}`. Any changed argument is a different payload and is
  rejected.
- Approvals are single-use; consumption is atomic, so two parallel calls
  cannot both spend one approval.
- Approvals expire after 15 minutes.
- All payload validation and reply guardrails run *before* the approval is
  consumed, so a malformed payload never burns a human approval.
- Scheduled posts are approved at queue time; the cron trigger publishes them
  later.
- Approvals fail closed: if `APPROVAL_BEARER_TOKEN` is unset, under 16 chars,
  or equal to `MCP_BEARER_TOKEN`, `POST /approvals` returns 503.

## Proposal queue (agent drafts, human decides)

Instead of the human re-typing the payload into `POST /approvals`, the agent
can file it as a pending proposal and the human decides on the exact stored
payload (migration `0006_proposals.sql`):

1. Agent (MCP token): `POST /proposals {"tool":"gbp_reply_review","payload":{...}}`
   or the `gbp_propose_write` MCP tool. Validation + guardrails run now;
   status is `pending` (default 7-day expiry). This grants nothing.
2. Human reviews the queue in `/app` (read-only viewer) or
   `GET /proposals?status=pending` (approval token).
3. Human decides with the approval token:
   `POST /proposals/{id}/approve` mints the standard hash-bound, single-use,
   15-minute approval for the identical payload (re-validated at decision
   time; hash mismatch or a since-disconnected client is refused), or
   `POST /proposals/{id}/reject {"note":"..."}`.
4. Agent executes with the returned `approval_id` as above.

The MCP token is rejected on approve/reject and the approval token is
rejected on proposal creation, so the agent cannot self-approve. Every step
writes an audit row (`proposal_created` / `proposal_approved` /
`proposal_rejected` / `approval_created`).

## What it does not guarantee (yet)

- Approval is a human-held token, not proven human identity. Whoever holds
  the approval token can approve; there is no per-approver identity yet.
- The dashboard (`/app`) approval queue is a read-only viewer of real
  proposals; it cannot approve — decisions need the approval token above.
  The public `/dashboard` queue remains a demo/local preview.
- Treat `approval_id` as a capability: pass it only to the executing agent,
  never log or share it.

Runnable example: [`examples/approval-flow.sh`](../examples/approval-flow.sh).
