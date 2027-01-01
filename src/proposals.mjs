// Approval-queue proposals store (Wave E). A proposal is an agent-drafted
// exact write payload awaiting a human decision — it is NOT an approval and
// grants nothing. Approval still happens only via the human-held approval
// bearer, which mints the existing hash-bound, single-use, 15-minute approval
// (gbp_approvals) for the identical canonical payload. Requires migration
// 0006_proposals.sql; callers surface a clear migration_required error when
// the table is absent instead of pretending the queue exists.
//
// M5 connection epoch (migration 0007): proposals and approvals are stamped
// with gbp_clients.connection_epoch at mint time. The counter is bumped on
// every disconnect and every (re)connect, and decision-claim / approval-
// consume are single atomic UPDATEs requiring the stamped epoch to still be
// the client's current epoch (revoked=0) — so nothing minted under a previous
// Google connection can execute after a disconnect/reconnect, with no
// check-then-act window. Missing/NULL epoch (pre-0007 rows, unstamped legacy
// callers) fails closed at approve/consume time; rejecting a stale proposal
// deliberately needs no epoch. New epoch arguments are optional for API
// compatibility, but when supplied they are strict, and a supplied epoch on
// a pre-0007 database throws migration_required instead of minting unstamped.
import { redactSecrets, clampInt, normalizeConnectionEpoch,
  connectionEpochMatches, connectionEpochStaleError } from "./security.mjs";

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
    // Not a secret: lets the approver/UI see a proposal predates the current
    // connection (null = minted before migration 0007, can never approve).
    connection_epoch: normalizeConnectionEpoch(row.connection_epoch),
    created_by: row.created_by || "agent",
    created_at: row.created_at || null, expires_at: row.expires_at,
    decided_at: row.decided_at || null,
    decision_note: row.decision_note ? redactSecrets(String(row.decision_note)).slice(0, 500) : null,
    // approval_id deliberately omitted: it is an execution capability,
    // returned only in the approve response to the human approver.
  };
}

const isMissingTable = e => /no such table|has no table/i.test(String(e?.message || e));
const isMissingColumn = e => /no such column|has no column/i.test(String(e?.message || e));
export function migrationRequiredError() {
  const e = new Error("proposals store unavailable: apply migrations/0006_proposals.sql first");
  e.code = "migration_required"; return e;
}
export function epochMigrationRequiredError() {
  const e = new Error("connection epoch unavailable: apply migrations/0007_connection_epoch.sql first");
  e.code = "migration_required"; return e;
}

// --- M5 connection epoch -----------------------------------------------------
/** Current epoch for a client: { epoch, revoked } or null when no such
 *  client. epoch is null when the stored value is missing/corrupt (callers
 *  must fail closed). Pre-0007 database throws migration_required. */
export async function getConnectionEpoch(env, clientId) {
  let row;
  try {
    row = await env.DB.prepare(
      "SELECT connection_epoch, revoked FROM gbp_clients WHERE id=?")
      .bind(clientId).first();
  } catch (e) { if (isMissingColumn(e) || isMissingTable(e)) throw epochMigrationRequiredError(); throw e; }
  if (!row) return null;
  return { epoch: normalizeConnectionEpoch(row.connection_epoch), revoked: !!row.revoked };
}

/** Atomically advance a client's epoch, invalidating every approval/proposal
 *  stamped before now. Call on disconnect AND on every (re)connect. Returns
 *  the new epoch, or null when no such client. (Worker paths that already
 *  UPDATE the client row — disconnect revoke, OAuth upsert — should bump in
 *  that same statement; see integration notes. This helper is for callers
 *  without such a statement.) */
export async function bumpConnectionEpoch(env, clientId) {
  let r;
  try {
    r = await env.DB.prepare(
      `UPDATE gbp_clients SET connection_epoch=COALESCE(connection_epoch,1)+1
       WHERE id=?`).bind(clientId).run();
  } catch (e) { if (isMissingColumn(e) || isMissingTable(e)) throw epochMigrationRequiredError(); throw e; }
  if ((r.meta?.changes || 0) !== 1) return null;
  return (await getConnectionEpoch(env, clientId))?.epoch ?? null;
}

/** Pre-flight for proposal approval, for a clear error before the atomic
 *  claim (which remains the authoritative check). Throws
 *  connection_epoch_stale on stale or missing epoch. */
export function assertProposalCurrentEpoch(row, currentEpoch) {
  if (!connectionEpochMatches(row?.connection_epoch, currentEpoch))
    throw connectionEpochStaleError(
      "proposal was created under a previous connection (client disconnected or reconnected since); reject it and re-propose under the current connection");
}

// Atomic epoch predicate shared by claim/consume: stamped epoch must still
// be the owning client's current epoch while connected. NULL on either side
// (pre-0007 row, revoked/missing client) makes the comparison NULL -> no row
// updated -> fail closed.
const PROPOSAL_EPOCH_CURRENT_SQL =
  `connection_epoch=(SELECT connection_epoch FROM gbp_clients
     WHERE id=gbp_proposals.client_id AND revoked=0)`;
const APPROVAL_EPOCH_CURRENT_SQL =
  `client_id=? AND connection_epoch=(SELECT connection_epoch FROM gbp_clients
     WHERE id=? AND revoked=0)`;

export async function insertProposal(env, { id, clientId, tool, payload, payloadHash, preview, ttlHours, connectionEpoch }) {
  const expiresAt = new Date(Date.now() + proposalTtlHours(ttlHours) * 36e5).toISOString();
  // Epoch supplied -> stamp it (strict: an invalid epoch never mints an
  // unstamped proposal). Omitted -> legacy unstamped row, which then fails
  // closed at approve time. Epoch bind stays last for SQL-shape stability.
  const stamped = connectionEpoch !== undefined;
  const epoch = stamped ? normalizeConnectionEpoch(connectionEpoch) : null;
  if (stamped && epoch === null) throw connectionEpochStaleError(
    "refusing to create a proposal without a valid current connection epoch");
  try {
    await env.DB.prepare(
      `INSERT INTO gbp_proposals(id,client_id,tool,payload_json,payload_hash,preview,status,created_by,expires_at${stamped ? ",connection_epoch" : ""})
       VALUES(?,?,?,?,?,?,'pending','agent',?${stamped ? ",?" : ""})`)
      .bind(id, clientId, tool, JSON.stringify(payload), payloadHash,
        redactSecrets(String(preview || "")).slice(0, 2000), expiresAt,
        ...(stamped ? [epoch] : [])).run();
  } catch (e) {
    if (isMissingTable(e)) throw migrationRequiredError();
    if (stamped && isMissingColumn(e)) throw epochMigrationRequiredError();
    throw e;
  }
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
 *  existing proposal; beyond the per-client pending cap creation is refused.
 *  With connectionEpoch, only a duplicate stamped with that same epoch counts:
 *  a stale-epoch twin can never be approved, so it must not block re-proposing
 *  the identical payload after a reconnect. (The pending cap still counts
 *  stale rows until they expire/are rejected — bounded, fail-safe.) */
export async function proposalFloodCheck(env, clientId, payloadHash, connectionEpoch) {
  const stamped = connectionEpoch !== undefined;
  const epoch = stamped ? normalizeConnectionEpoch(connectionEpoch) : null;
  if (stamped && epoch === null) throw connectionEpochStaleError(
    "refusing to check proposals without a valid current connection epoch");
  let dup, count;
  try {
    dup = await env.DB.prepare(
      `SELECT id,expires_at FROM gbp_proposals WHERE client_id=? AND payload_hash=?
       AND status='pending' AND expires_at>?${stamped ? " AND connection_epoch=?" : ""}
       ORDER BY created_at DESC LIMIT 1`)
      .bind(clientId, payloadHash, new Date().toISOString(),
        ...(stamped ? [epoch] : [])).first();
    count = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM gbp_proposals WHERE client_id=? AND status='pending' AND expires_at>?")
      .bind(clientId, new Date().toISOString()).first();
  } catch (e) {
    if (isMissingTable(e)) throw migrationRequiredError();
    if (stamped && isMissingColumn(e)) throw epochMigrationRequiredError();
    throw e;
  }
  return { duplicateId: dup?.id || null, duplicateExpiresAt: dup?.expires_at || null,
    pending: Number(count?.n || 0) };
}

/** Atomic decision claim: only a still-pending, unexpired proposal can be
 *  decided, exactly once. Returns true when this call won the claim.
 *  requireCurrentEpoch (approve path) additionally requires, in the same
 *  UPDATE, the proposal's stamped epoch to still be the client's current
 *  epoch while connected — a disconnect/reconnect landing between the
 *  caller's checks and this claim still cannot be approved. Reject path
 *  omits it: rejecting a stale proposal is always safe. */
export async function claimProposalDecision(env, id,
  { status, approvalId = null, note = null, requireCurrentEpoch = false }) {
  let r;
  try {
    r = await env.DB.prepare(
      `UPDATE gbp_proposals SET status=?, approval_id=?, decision_note=?,
         decided_at=CURRENT_TIMESTAMP
       WHERE id=? AND status='pending' AND expires_at>?
       ${requireCurrentEpoch ? `AND ${PROPOSAL_EPOCH_CURRENT_SQL}` : ""}`)
      .bind(status, approvalId, note ? String(note).slice(0, 500) : null,
        id, new Date().toISOString()).run();
  } catch (e) {
    if (isMissingTable(e)) throw migrationRequiredError();
    if (requireCurrentEpoch && isMissingColumn(e)) throw epochMigrationRequiredError();
    throw e;
  }
  return (r.meta?.changes || 0) === 1;
}

// --- Approval records (gbp_approvals) ----------------------------------------
// The mint/consume pair lives here so the epoch stamp and its atomic check
// cannot drift apart. Unlike proposals, these are strict with no legacy mode:
// an approval is an execution capability, so minting without a valid epoch
// or consuming a NULL-epoch (pre-0007) row fails closed, always.
/** Insert a hash-bound approval stamped with client + current epoch. */
export async function insertApprovalRecord(env,
  { id, payloadHash, expiresAt, clientId, connectionEpoch }) {
  const epoch = normalizeConnectionEpoch(connectionEpoch);
  if (!clientId || epoch === null) throw connectionEpochStaleError(
    "refusing to mint an approval without a client and a valid current connection epoch");
  try {
    await env.DB.prepare(
      `INSERT INTO gbp_approvals(id,payload_hash,expires_at,client_id,connection_epoch)
       VALUES(?,?,?,?,?)`)
      .bind(id, payloadHash, expiresAt, clientId, epoch).run();
  } catch (e) {
    if (isMissingColumn(e) || isMissingTable(e)) throw epochMigrationRequiredError();
    throw e;
  }
}

/** Atomically consume an approval exactly once: id + payload hash + expiry +
 *  client + stamped epoch still current (connected) all in one UPDATE, so a
 *  disconnect/reconnect racing execution wins. clientId comes from the
 *  hash-bound payload, so it cannot be swapped without breaking the hash.
 *  Returns true only when this call consumed it. */
export async function consumeApprovalRecord(env,
  { id, payloadHash, clientId, nowIso = new Date().toISOString() }) {
  if (!id || !payloadHash || !clientId) return false; // fail closed, no query
  let r;
  try {
    r = await env.DB.prepare(
      `UPDATE gbp_approvals SET used=1
       WHERE id=? AND used=0 AND payload_hash=? AND expires_at>?
       AND ${APPROVAL_EPOCH_CURRENT_SQL}`)
      .bind(id, payloadHash, nowIso, clientId, clientId).run();
  } catch (e) {
    if (isMissingColumn(e) || isMissingTable(e)) throw epochMigrationRequiredError();
    throw e;
  }
  return (r.meta?.changes || 0) === 1;
}
