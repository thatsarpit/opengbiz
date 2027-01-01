// Per-link revocation + access audit for white-label client report links.
//
// Research: docs/research/2027-01-02-client-report-revoke-audit.md. A
// report link is a bearer capability, so the controls that make it
// defensible are: expiry (v2.29.0), one-click per-link revoke that takes
// effect on the NEXT request, an inventory the agency can see, and an
// access log that shows a link is still being opened — without turning
// the log into visitor tracking.
//
// Design, deliberately narrow:
// - Registry row per issued link, keyed by an opaque linkId that is also
//   inside the signed token. Only SHA-256(token) is stored; the token
//   itself is shown once at issue and never stored, listed or logged
//   (hash-at-rest tombstone: revoking destroys usefulness, the row stays
//   as audit evidence).
// - Access check looks the token hash up FIRST, so revoked/expired/
//   mis-bound presentations of a real link are auditable, then verifies
//   signature + full binding. Unknown tokens get the same uniform deny
//   and NO audit row (probe flooding must not fill the log or create an
//   oracle). Deny reasons are internal audit codes, never returned.
// - Audit minimisation: event type, reason code, timestamp, link/scope/
//   client ids only. No IP, no user-agent, no referrer, no token, no
//   free text anywhere (revoke reasons are an allowlist of codes).
// - Fail closed: if the audit write for a successful view fails, the
//   view is denied. A link we cannot audit is a link we do not serve.
// - GATED: schema is migrations-draft/0013 (not in migrations/, not
//   applied) and no route calls this yet. Real links still wait for
//   hosted tenancy + route wiring (docs/agency-white-label.md).
import { issueClientReportLink, verifyClientReportLink,
  CLIENT_REPORT_MAX_TTL_MS } from "./client-report.mjs";
import { sha256Hex } from "./oauth.mjs";

const iso = ms => new Date(ms).toISOString();
const b64url = bytes => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const REVOKE_REASONS = ["leaked", "client_request", "superseded",
  "offboarded", "other"];
const ACTOR = /^[a-z0-9][a-z0-9_-]{0,63}$/; // opaque user/scope slug, never email
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

function db(env) {
  if (!env?.DB?.prepare)
    throw Object.assign(new Error("client report link registry unavailable"),
      { code: "migration_required" });
  return env.DB;
}
async function query(env, fn) {
  try { return await fn(db(env)); }
  catch (e) {
    if (/no such table/i.test(String(e?.message || e)))
      throw Object.assign(new Error(
        "apply migrations-draft/0013_client_report_links.sql (draft, gated)"),
        { code: "migration_required" });
    throw e;
  }
}
// D1 batch is atomic; the sequential fallback (tests/self-host shims)
// keeps the same order: audit row before counter update.
async function runAll(env, stmts) {
  const d = db(env);
  if (typeof d.batch === "function") return d.batch(stmts);
  const out = [];
  for (const s of stmts) out.push(await s.run());
  return out;
}
const auditStmt = (d, row, event, reason, now) => d.prepare(
  `INSERT INTO gbp_client_report_link_events
     (link_id, scope_id, client_id, event, reason, created_at)
   VALUES(?,?,?,?,?,?)`)
  .bind(row.id, row.scope_id, row.client_id, event, reason, iso(now));

/**
 * Issue + register a link. Returns the token ONCE; only its hash is kept.
 * `issuedBy` is an opaque actor slug (tenant user id), never an email.
 */
export async function registerClientReportLink(env, rawKey, {
  scopeId, clientId, epoch, reportHash, brandingHash, issuedBy = null,
  now = Date.now(), ttlMs = CLIENT_REPORT_MAX_TTL_MS,
} = {}) {
  if (issuedBy !== null && !ACTOR.test(String(issuedBy)))
    throw Object.assign(new Error("issuedBy must be an opaque actor slug"),
      { code: "invalid_argument" });
  const linkId = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const token = await issueClientReportLink(rawKey, { scopeId, clientId,
    epoch, reportHash, brandingHash, linkId, now, ttlMs });
  const expiresAt = now + Math.min(Math.max(ttlMs, 60_000),
    CLIENT_REPORT_MAX_TTL_MS);
  const row = { id: linkId, scope_id: scopeId, client_id: clientId };
  const tokenHash = await sha256Hex(token);
  await query(env, d => runAll(env, [
    d.prepare(`INSERT INTO gbp_client_report_links
      (id, scope_id, client_id, epoch, report_hash, branding_hash,
       token_hash, issued_by, created_at, expires_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .bind(linkId, scopeId, clientId, epoch, reportHash, brandingHash,
        tokenHash, issuedBy, iso(now), iso(expiresAt)),
    auditStmt(d, row, "issued", null, now),
  ]));
  return { linkId, token, expiresAt: iso(expiresAt),
    note: "Shown once. Anyone with this link can view that one aggregate report until it expires or is revoked; never log or re-send it from stored data." };
}

/**
 * The serving-route gate (not wired yet). Uniform result: {ok:true, link}
 * or {ok:false} — the caller answers one 404 for every failure. Revoke
 * and expiry are re-checked against durable state on every call, so a
 * revoked link dies on the next request, cached page or not (the route
 * must also send Cache-Control: no-store).
 */
export async function checkClientReportAccess(env, rawKey, token,
  expected = {}, now = Date.now()) {
  if (typeof token !== "string" || !token || token.length > 4096)
    return { ok: false };
  let row;
  try {
    const tokenHash = await sha256Hex(token);
    row = await query(env, d => d.prepare(
      "SELECT * FROM gbp_client_report_links WHERE token_hash=?")
      .bind(tokenHash).first());
  } catch { return { ok: false }; } // registry down/missing: fail closed
  if (!row) return { ok: false }; // unknown/probe: no audit row, no oracle
  const deny = async reason => {
    try {
      await query(env, d => runAll(env, [
        auditStmt(d, row, "denied", reason, now),
        d.prepare(`UPDATE gbp_client_report_links
          SET denied_count=denied_count+1, last_denied_at=? WHERE id=?`)
          .bind(iso(now), row.id),
      ]));
    } catch { /* deny stands even if the audit write fails */ }
    return { ok: false };
  };
  if (row.revoked_at) return deny("revoked");
  if (Date.parse(row.expires_at) <= now) return deny("expired");
  // Full binding, from the registry row AND the caller's current state:
  // a stale report/branding/epoch must not be served under an old link.
  const binding = { scopeId: row.scope_id, clientId: row.client_id,
    epoch: row.epoch, reportHash: row.report_hash,
    brandingHash: row.branding_hash, linkId: row.id };
  for (const k of ["scopeId", "clientId", "epoch", "reportHash", "brandingHash"])
    if (expected[k] !== binding[k]) return deny("binding_mismatch");
  const payload = await verifyClientReportLink(rawKey, token, binding, now);
  if (!payload) return deny("signature_or_expiry");
  try {
    const res = await query(env, d => runAll(env, [
      // Conditional on still-live at write time: a revoke landing between
      // the row read and here must win, with no "viewed" event recorded.
      d.prepare(`INSERT INTO gbp_client_report_link_events
          (link_id, scope_id, client_id, event, reason, created_at)
        SELECT id, scope_id, client_id, 'viewed', NULL, ?
        FROM gbp_client_report_links
        WHERE id=? AND revoked_at IS NULL AND expires_at > ?`)
        .bind(iso(now), row.id, iso(now)),
      d.prepare(`UPDATE gbp_client_report_links
        SET view_count=view_count+1,
            first_viewed_at=COALESCE(first_viewed_at, ?),
            last_viewed_at=? WHERE id=? AND revoked_at IS NULL
            AND expires_at > ?`)
        .bind(iso(now), iso(now), row.id, iso(now)),
    ]));
    if (res?.[1]?.meta?.changes === 0) return { ok: false };
  } catch { return { ok: false }; } // unauditable view is not served
  return { ok: true, link: publicLink(row, now) };
}

const publicLink = (row, now = Date.now()) => ({
  linkId: row.id, scopeId: row.scope_id, clientId: row.client_id,
  status: row.revoked_at ? "revoked"
    : Date.parse(row.expires_at) <= now ? "expired" : "active",
  createdAt: row.created_at, expiresAt: row.expires_at,
  issuedBy: row.issued_by ?? null,
  viewCount: row.view_count ?? 0, deniedCount: row.denied_count ?? 0,
  firstViewedAt: row.first_viewed_at ?? null,
  lastViewedAt: row.last_viewed_at ?? null,
  lastDeniedAt: row.last_denied_at ?? null,
  revokedAt: row.revoked_at ?? null, revokeReason: row.revoke_reason ?? null,
  // token, token_hash, report/branding hashes deliberately absent.
});

/** Agency inventory: every link for a scope (optionally one client). */
export async function listClientReportLinks(env, { scopeId, clientId = null,
  limit = 100, now = Date.now() } = {}) {
  if (!SLUG.test(String(scopeId || "")) ||
      (clientId !== null && !SLUG.test(String(clientId))))
    throw Object.assign(new Error("scope/client slug required"),
      { code: "invalid_argument" });
  const lim = Math.min(Math.max(Math.trunc(limit) || 100, 1), 500);
  const { results } = await query(env, d => (clientId
    ? d.prepare(`SELECT * FROM gbp_client_report_links
        WHERE scope_id=? AND client_id=? ORDER BY created_at DESC, id DESC LIMIT ?`)
        .bind(scopeId, clientId, lim)
    : d.prepare(`SELECT * FROM gbp_client_report_links
        WHERE scope_id=? ORDER BY created_at DESC, id DESC LIMIT ?`)
        .bind(scopeId, lim)).all());
  return (results || []).map(r => publicLink(r, now));
}

/**
 * Revoke one link. Scope-checked: a cross-scope or unknown id returns
 * null, indistinguishable. Idempotent: re-revoking keeps the first
 * tombstone and writes no duplicate audit event.
 */
export async function revokeClientReportLink(env, { scopeId, linkId,
  revokedBy = null, reason = "other", now = Date.now() } = {}) {
  if (!SLUG.test(String(scopeId || "")) || !REVOKE_REASONS.includes(reason) ||
      (revokedBy !== null && !ACTOR.test(String(revokedBy))))
    throw Object.assign(new Error("revoke request invalid"),
      { code: "invalid_argument" });
  const row = await query(env, d => d.prepare(
    "SELECT * FROM gbp_client_report_links WHERE id=? AND scope_id=?")
    .bind(String(linkId || ""), scopeId).first());
  if (!row) return null;
  if (row.revoked_at) return { ...publicLink(row, now), alreadyRevoked: true };
  const res = await query(env, d => runAll(env, [
    d.prepare(`UPDATE gbp_client_report_links
      SET revoked_at=?, revoked_by=?, revoke_reason=?
      WHERE id=? AND scope_id=? AND revoked_at IS NULL`)
      .bind(iso(now), revokedBy, reason, row.id, scopeId),
    // Conditional audit: only the revoke that actually landed (this
    // timestamp on the tombstone) writes the event, so a concurrent
    // double-revoke cannot double-count in the log.
    d.prepare(`INSERT INTO gbp_client_report_link_events
        (link_id, scope_id, client_id, event, reason, created_at)
      SELECT id, scope_id, client_id, 'revoked', ?, ?
      FROM gbp_client_report_links WHERE id=? AND revoked_at=?`)
      .bind(reason, iso(now), row.id, iso(now)),
  ]));
  const changes = res?.[0]?.meta?.changes;
  return { ...publicLink({ ...row, revoked_at: iso(now),
    revoke_reason: reason }, now),
    alreadyRevoked: changes === 0 };
}

/** Offboarding / leak response: revoke every live link in a scope,
 *  optionally one client. Returns how many were newly revoked. */
export async function revokeAllClientReportLinks(env, { scopeId,
  clientId = null, revokedBy = null, reason = "offboarded",
  now = Date.now() } = {}) {
  if (!SLUG.test(String(scopeId || "")) ||
      (clientId !== null && !SLUG.test(String(clientId))))
    throw Object.assign(new Error("scope/client slug required"),
      { code: "invalid_argument" });
  // Query live links directly (501st row = truncation signal) so a long
  // revoked/expired history can never crowd active links out of the scan.
  const { results } = await query(env, d => (clientId
    ? d.prepare(`SELECT id FROM gbp_client_report_links
        WHERE scope_id=? AND client_id=? AND revoked_at IS NULL
          AND expires_at > ? ORDER BY created_at, id LIMIT 501`)
        .bind(scopeId, clientId, iso(now))
    : d.prepare(`SELECT id FROM gbp_client_report_links
        WHERE scope_id=? AND revoked_at IS NULL AND expires_at > ?
        ORDER BY created_at, id LIMIT 501`).bind(scopeId, iso(now))).all());
  const ids = (results || []).map(r => r.id);
  let revoked = 0;
  for (const linkId of ids.slice(0, 500)) {
    const r = await revokeClientReportLink(env,
      { scopeId, linkId, revokedBy, reason, now });
    if (r && !r.alreadyRevoked) revoked++;
  }
  return { revoked, scanned: Math.min(ids.length, 500),
    truncated: ids.length > 500 };
}

/** Access audit for one link: aggregates + recent events, scope-checked.
 *  Events carry type/reason/time only — no visitor identifiers exist. */
export async function clientReportAccessSummary(env, { scopeId, linkId,
  eventLimit = 50, now = Date.now() } = {}) {
  if (!SLUG.test(String(scopeId || "")))
    throw Object.assign(new Error("scope slug required"),
      { code: "invalid_argument" });
  const row = await query(env, d => d.prepare(
    "SELECT * FROM gbp_client_report_links WHERE id=? AND scope_id=?")
    .bind(String(linkId || ""), scopeId).first());
  if (!row) return null;
  const lim = Math.min(Math.max(Math.trunc(eventLimit) || 50, 1), 200);
  const { results } = await query(env, d => d.prepare(
    `SELECT event, reason, created_at FROM gbp_client_report_link_events
     WHERE link_id=? AND scope_id=? ORDER BY id DESC LIMIT ?`)
    .bind(row.id, scopeId, lim).all());
  return { link: publicLink(row, now),
    events: (results || []).map(e => ({ event: e.event,
      reason: e.reason ?? null, at: e.created_at })) };
}

/**
 * Retention: audit events and dead-link tombstones are evidence, not
 * forever-data. Deletes events older than the window and link rows that
 * expired or were revoked before it. Active links are never touched.
 * Default 180 days (aligns with common 6-month audit-log retention).
 */
export async function pruneClientReportLinkAudit(env, { now = Date.now(),
  retentionDays = 180 } = {}) {
  const days = Math.min(Math.max(Math.trunc(retentionDays) || 180, 30), 730);
  const cutoff = iso(now - days * 864e5);
  const res = await query(env, d => runAll(env, [
    d.prepare(`DELETE FROM gbp_client_report_link_events
      WHERE created_at < ?`).bind(cutoff),
    d.prepare(`DELETE FROM gbp_client_report_links
      WHERE (revoked_at IS NOT NULL AND revoked_at < ?)
         OR (revoked_at IS NULL AND expires_at < ?)`).bind(cutoff, cutoff),
  ]));
  return { cutoff, retentionDays: days,
    eventsDeleted: res?.[0]?.meta?.changes ?? null,
    linksDeleted: res?.[1]?.meta?.changes ?? null };
}
