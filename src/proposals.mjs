// Approval-queue proposals store (Wave E). A proposal is an agent-drafted
// exact write payload awaiting a human decision — it is NOT an approval and
// grants nothing. Approval still happens only via the human-held approval
// bearer, which mints the existing hash-bound, single-use, 15-minute approval
// (gbp_approvals) for the identical canonical payload. Requires migration
// 0006_proposals.sql; callers surface a clear migration_required error when
// the table is absent instead of pretending the queue exists.
import { redactSecrets, clampInt } from "./security.mjs";

export const PROPOSAL_STATUSES = ["pending", "approved", "rejected", "expired"];
export const DEFAULT_PROPOSAL_TTL_HOURS = 24 * 7; // a week to decide, then it lapses

export const proposalTtlHours = v => clampInt(v, DEFAULT_PROPOSAL_TTL_HOURS, 1, 24 * 30);

/** Effective status: a pending proposal past expiry is expired, whatever the
 *  stored row says (housekeeping also prunes, but reads must never show a
 *  lapsed proposal as decidable). */
export function proposalStatus(row, now = Date.now()) {
  if (!row) return null;
  if (row.status === "pending" && Date.parse(row.expires_at || "") <= now) return "expired";
  return PROPOSAL_STATUSES.includes(row.status) ? row.status : "pending";
}

/** Public shape for dashboard/API. Payload is the exact proposed write (the
 *  approver must see it); preview/note are secret-redacted. No token fields
 *  exist on a proposal, so none can leak. Corrupt payload_json fails closed
 *  to payload:null + flag rather than throwing into a list view. */
export function publicProposal(row, now = Date.now()) {
  let payload = null, payloadCorrupt = false;
  try { payload = JSON.parse(row.payload_json); } catch { payloadCorrupt = true; }
  return {
    id: row.id, client_id: row.client_id, tool: row.tool,
    status: proposalStatus(row, now),
    preview: redactSecrets(String(row.preview || "")).slice(0, 2000),
    payload, ...(payloadCorrupt ? { payload_corrupt: true } : {}),
    payload_hash: row.payload_hash,
    created_by: row.created_by || "agent",
    created_at: row.created_at || null, expires_at: row.expires_at,
    decided_at: row.decided_at || null,
    decision_note: row.decision_note ? redactSecrets(String(row.decision_note)).slice(0, 500) : null,
    // approval_id deliberately omitted: it is an execution capability,
    // returned only in the approve response to the human approver.
  };
}

const isMissingTable = e => /no such table|has no table/i.test(String(e?.message || e));
export function migrationRequiredError() {
  const e = new Error("proposals store unavailable: apply migrations/0006_proposals.sql first");
  e.code = "migration_required"; return e;
}

export async function insertProposal(env, { id, clientId, tool, payload, payloadHash, preview, ttlHours }) {
  const expiresAt = new Date(Date.now() + proposalTtlHours(ttlHours) * 36e5).toISOString();
  try {
    await env.DB.prepare(
      `INSERT INTO gbp_proposals(id,client_id,tool,payload_json,payload_hash,preview,status,created_by,expires_at)
       VALUES(?,?,?,?,?,?,'pending','agent',?)`)
      .bind(id, clientId, tool, JSON.stringify(payload), payloadHash,
        redactSecrets(String(preview || "")).slice(0, 2000), expiresAt).run();
  } catch (e) { if (isMissingTable(e)) throw migrationRequiredError(); throw e; }
  return expiresAt;
}

export async function getProposal(env, id) {
  try {
    return await env.DB.prepare("SELECT * FROM gbp_proposals WHERE id=?").bind(id).first();
  } catch (e) { if (isMissingTable(e)) throw migrationRequiredError(); throw e; }
}

/** Recent proposals, newest first. Status filtering is done on the effective
 *  status (expiry-aware) in JS over a bounded scan, so 'expired' works even
 *  before housekeeping prunes. Returns null when the table is missing so
 *  read-only dashboard views can say so honestly instead of erroring. */
export async function listProposals(env, { status = null, clientId = null, limit = 50 } = {}) {
  const lim = clampInt(limit, 50, 1, 200);
  const nowIso = new Date().toISOString();
  // Status/expiry filtered in SQL (idx_proposals_status_exp): flooding the
  // queue with newer decided rows can never hide older pending proposals.
  const where = status === "pending" ? "status='pending' AND expires_at>?"
    : status === "expired" ? "(status='expired' OR (status='pending' AND expires_at<=?))"
    : status ? "status=?" : "1=1";
  const binds = status === "pending" || status === "expired" ? [nowIso]
    : status ? [status] : [];
  let results;
  try {
    ({ results } = await env.DB.prepare(
      `SELECT * FROM gbp_proposals WHERE ${where} AND (? IS NULL OR client_id=?)
       ORDER BY created_at DESC, id DESC LIMIT ?`)
      .bind(...binds, clientId, clientId, lim).all());
  } catch (e) { if (isMissingTable(e)) return null; throw e; }
  const now = Date.now();
  return (results || []).map(r => publicProposal(r, now));
}

export async function pendingProposalCount(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM gbp_proposals WHERE status='pending' AND expires_at>?")
      .bind(new Date().toISOString()).first();
    return Number(row?.n || 0);
  } catch (e) { if (isMissingTable(e)) return null; throw e; }
}

export const MAX_PENDING_PER_CLIENT = 50;
/** Anti-flood guard run before insert: identical pending payload returns the
 *  existing proposal; beyond the per-client pending cap creation is refused. */
export async function proposalFloodCheck(env, clientId, payloadHash) {
  let dup, count;
  try {
    dup = await env.DB.prepare(
      `SELECT id,expires_at FROM gbp_proposals WHERE client_id=? AND payload_hash=?
       AND status='pending' AND expires_at>? ORDER BY created_at DESC LIMIT 1`)
      .bind(clientId, payloadHash, new Date().toISOString()).first();
    count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM gbp_proposals WHERE client_id=? AND status='pending' AND expires_at>?")
      .bind(clientId, new Date().toISOString()).first();
  } catch (e) { if (isMissingTable(e)) throw migrationRequiredError(); throw e; }
  return { duplicateId: dup?.id || null, duplicateExpiresAt: dup?.expires_at || null,
    pending: Number(count?.n || 0) };
}

/** Atomic decision claim: only a still-pending, unexpired proposal can be
 *  decided, exactly once. Returns true when this call won the claim. */
export async function claimProposalDecision(env, id, { status, approvalId = null, note = null }) {
  let r;
  try {
    r = await env.DB.prepare(
      `UPDATE gbp_proposals SET status=?, approval_id=?, decision_note=?,
         decided_at=CURRENT_TIMESTAMP
       WHERE id=? AND status='pending' AND expires_at>?`)
      .bind(status, approvalId, note ? String(note).slice(0, 500) : null,
        id, new Date().toISOString()).run();
  } catch (e) { if (isMissingTable(e)) throw migrationRequiredError(); throw e; }
  return (r.meta?.changes || 0) === 1;
}
