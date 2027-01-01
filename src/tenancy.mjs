// Multi-tenancy foundation (commercial hosted mode). GATED OFF by default:
// nothing here is reachable unless TENANCY_ENABLED === "true" AND the draft
// migration (migrations-draft/0012_tenancy_billing.sql) has been reviewed and
// applied. Self-host / operator mode is unchanged.
//
// Invariants (docs/multi-tenancy.md):
// - A tenant principal is a human user + one org + one membership role,
//   resolved from a DB-backed session token (hash at rest). Operator bearers
//   (MCP / approval / dashboard / OAuth-operator / cron / Pub/Sub) are NEVER
//   tenant principals and are rejected explicitly, not by omission.
// - Every tenant query carries an org_id predicate in SQL. A client row with
//   org_id NULL is a legacy operator client: invisible to every tenant
//   (fail closed), never "unassigned therefore shared".
// - Unknown plan / status / role, suspended org, revoked membership or
//   session, expired session: fail closed. Approval safety is never
//   paywalled, but a lapsed entitlement still stops new writes (read/export
//   stays available so a customer is never locked out of their own data).
import { timingSafeEqualStr, secretConfigured } from "./security.mjs";
import { sha256Hex } from "./oauth.mjs";
import { PLANS } from "./config.mjs";

export const tenancyEnabled = env => env?.TENANCY_ENABLED === "true";

export const TENANT_ROLES = ["owner", "admin", "approver", "viewer"];
// Permission matrix. "approve" = decide proposals (mint the existing
// hash-bound approval); it never bypasses exact-payload approval itself.
export const ROLE_PERMISSIONS = Object.freeze({
  owner: ["read", "approve", "propose", "connect_client", "manage_members", "billing", "manage_org"],
  admin: ["read", "approve", "propose", "connect_client", "manage_members"],
  approver: ["read", "approve"],
  viewer: ["read"],
});
export const roleCan = (role, permission) =>
  Array.isArray(ROLE_PERMISSIONS[role]) && ROLE_PERMISSIONS[role].includes(permission);

// Plan catalog: location limits derive from config.mjs PLANS (the one
// pricing source of truth, docs/architecture.md §10); seats are the
// entitlement-only dimension. Scale is in the commercial plan but not on
// the landing pricing cards yet, so its limit is stated here until PLANS
// carries it. Provider price/plan ids map to these ids via env JSON
// (billing.mjs), never hardcoded. self_host is not sold via billing.
const planLocations = id => PLANS.find(p => p.id === id)?.locations;
export const PLAN_CATALOG = Object.freeze({
  solo: { locations: planLocations("solo"), seats: 2 },
  growth: { locations: planLocations("growth"), seats: 5 },
  agency: { locations: planLocations("agency"), seats: 15 },
  scale: { locations: 100, seats: 50 },
  self_host: { locations: Infinity, seats: Infinity },
});
export const isPlanId = id => typeof id === "string" &&
  Object.prototype.hasOwnProperty.call(PLAN_CATALOG, id);

export const ENTITLEMENT_STATUSES = ["trialing", "active", "past_due",
  "paused", "cancelled", "incomplete", "suspended", "none"];

/** Entitlement decision for one action. org: {status, plan_id,
 *  entitlement_status, current_period_end, grace_ends_at}.
 *  Modes: full | grace (past_due inside grace: read/propose, publishing paused) |
 *  read_only (lapsed/cancelled past period end: read/export only) | blocked.
 *  Anything unknown fails closed to blocked (except plain read of a known
 *  org, so support/export is never bricked by a billing typo). */
export function entitlementDecision(org, action = "read", now = Date.now()) {
  const deny = (mode, reason) => ({ allowed: false, mode, reason });
  if (!org || typeof org !== "object") return deny("blocked", "unknown_org");
  if (org.status !== "active") return deny("blocked", `org_${org.status || "unknown"}`);
  if (!isPlanId(org.plan_id)) return deny("blocked", "unknown_plan");
  const status = org.entitlement_status;
  if (!ENTITLEMENT_STATUSES.includes(status)) return deny("blocked", "unknown_entitlement_status");
  const periodEnd = Date.parse(org.current_period_end || "");
  const graceEnd = Date.parse(org.grace_ends_at || "");
  const inPeriod = Number.isFinite(periodEnd) && periodEnd > now;
  const inGrace = Number.isFinite(graceEnd) && graceEnd > now;
  const readOnly = reason => action === "read"
    ? { allowed: true, mode: "read_only", reason } : deny("read_only", reason);
  switch (status) {
    case "trialing":
    case "active":
      // A paid period that has already ended with no renewal event yet is
      // read-only, not silently full access forever.
      if (org.current_period_end && !inPeriod && !inGrace)
        return readOnly("period_ended_awaiting_renewal");
      return { allowed: true, mode: "full", reason: status };
    case "past_due":
      if (inGrace || inPeriod) {
        // Drafts stay viewable and new drafts may be proposed, but
        // publishing is paused (approve denied) and growth stops until
        // payment recovers (docs/architecture.md §10).
        if (["read", "propose", "billing"].includes(action))
          return { allowed: true, mode: "grace", reason: "past_due_grace" };
        return deny("grace", "past_due_grace_no_growth");
      }
      return readOnly("past_due_grace_expired");
    case "cancelled":
      // Cancel-at-period-end keeps full access until the paid period ends.
      if (inPeriod) return { allowed: true, mode: "full", reason: "cancelled_until_period_end" };
      return readOnly("cancelled_period_ended");
    case "paused":
    case "incomplete":
    case "none":
      return readOnly(`entitlement_${status}`);
    case "suspended":
      return deny("blocked", "entitlement_suspended");
    default:
      return deny("blocked", "unknown_entitlement_status");
  }
}

/** Location/seat limit check against the plan catalog. Counts are the
 *  caller's current usage; adding one more must stay within the limit.
 *  Unknown plan fails closed. Approval safety is never a limit. */
export function withinPlanLimit(planId, kind, currentCount) {
  const plan = PLAN_CATALOG[planId];
  if (!plan || !(kind in plan) || !Number.isFinite(plan[kind]) && plan[kind] !== Infinity)
    return false;
  const n = Number(currentCount);
  return Number.isFinite(n) && n >= 0 && n + 1 <= plan[kind];
}

export class TenantError extends Error {
  constructor(code, message, status = 403) {
    super(message); this.code = code; this.status = status;
  }
}
const forbidden = (code, message) => new TenantError(code, message, 403);

// Operator lane secrets. A presented credential equal to any of these is an
// operator bearer, never a tenant — even if it somehow also matched a
// session row (defense in depth against provisioning mistakes).
const OPERATOR_SECRET_KEYS = ["MCP_BEARER_TOKEN", "APPROVAL_BEARER_TOKEN",
  "DASHBOARD_BEARER_TOKEN", "OAUTH_OPERATOR_TOKEN", "CRON_BEARER_TOKEN",
  "PUBSUB_SECRET", "GOOGLE_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY"];
export function isOperatorCredential(env, presented) {
  if (!presented || typeof presented !== "string") return false;
  return OPERATOR_SECRET_KEYS.some(k =>
    secretConfigured(env?.[k]) && timingSafeEqualStr(presented, String(env[k])));
}

// Tenant session token: ogbt1.<session_id>.<secret>, SHA-256 hash at rest,
// bound to exactly one (user, org) pair. Org switching mints a new session,
// so a session can never be retargeted at another org by a request param.
const b64url = bytes => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const TENANT_SESSION_COOKIE = "opengbiz_tenant_session";
export const isTenantSessionToken = t => typeof t === "string" &&
  /^ogbt1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t);

/** Mint a session row. Called ONLY by a future identity-proofing login flow
 *  (magic link / OIDC — docs/multi-tenancy.md); there is deliberately no
 *  HTTP route that calls this yet, and no password column anywhere. */
export async function issueTenantSession(env, { userId, orgId, ttlHours = 12, now = Date.now() } = {}) {
  if (!userId || !orgId) throw forbidden("tenant_session_invalid", "userId and orgId required");
  let membership;
  try {
    membership = await env.DB.prepare(
      `SELECT role FROM gbp_memberships
        WHERE org_id=? AND user_id=? AND status='active'`)
      .bind(orgId, userId).first();
  } catch (e) {
    if (isMissingTableOrColumn(e)) throw tenancyMigrationError();
    throw e;
  }
  if (!membership || !TENANT_ROLES.includes(membership.role))
    throw forbidden("tenant_session_invalid",
      "no active membership for this user and organization");
  const hours = Math.min(24 * 7, Math.max(1, Math.trunc(Number(ttlHours)) || 12));
  const sessionId = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = new Date(now + hours * 36e5).toISOString();
  await env.DB.prepare(
    `INSERT INTO gbp_tenant_sessions(id,user_id,org_id,secret_hash,expires_at)
     VALUES(?,?,?,?,?)`)
    .bind(sessionId, userId, orgId, await sha256Hex(secret), expiresAt).run();
  return { token: `ogbt1.${sessionId}.${secret}`, session_id: sessionId, expires_at: expiresAt };
}

const isMissingTableOrColumn = e =>
  /no such (table|column)|has no (table|column)/i.test(String(e?.message || e));
export function tenancyMigrationError() {
  const e = new TenantError("migration_required",
    "tenancy tables unavailable: review and apply migrations-draft/0012_tenancy_billing.sql first", 503);
  return e;
}

/** Resolve a presented tenant session token to a tenant context, or null.
 *  Every check fails closed: unknown/revoked/expired session, disabled user,
 *  non-active membership/org, unknown role. Returns
 *  {type:"tenant", userId, email, orgId, orgSlug, role, org:{...}} where
 *  org carries the entitlement fields for entitlementDecision(). */
export async function resolveTenantSession(env, presented, now = Date.now()) {
  const m = /^ogbt1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(presented || "");
  if (!m) return null;
  if (isOperatorCredential(env, presented))
    throw forbidden("operator_bearer_not_tenant",
      "operator bearers are never tenant credentials");
  let row;
  try {
    row = await env.DB.prepare(
      `SELECT s.id AS session_id, s.secret_hash, s.expires_at, s.revoked_at, s.last_seen_at,
              u.id AS user_id, u.email, u.status AS user_status,
              o.id AS org_id, o.slug AS org_slug, o.name AS org_name,
              o.status AS org_status, o.plan_id, o.entitlement_status,
              o.current_period_end, o.grace_ends_at,
              mb.role, mb.status AS membership_status
         FROM gbp_tenant_sessions s
         JOIN gbp_users u ON u.id = s.user_id
         JOIN gbp_orgs o ON o.id = s.org_id
         JOIN gbp_memberships mb ON mb.org_id = s.org_id AND mb.user_id = s.user_id
        WHERE s.id = ?`).bind(m[1]).first();
  } catch (e) {
    if (isMissingTableOrColumn(e)) throw tenancyMigrationError();
    throw e;
  }
  if (!row || row.revoked_at) return null;
  if (!(Date.parse(row.expires_at) > now)) return null;
  if (!timingSafeEqualStr(await sha256Hex(m[2]), row.secret_hash)) return null;
  if (row.user_status !== "active") return null;
  if (row.membership_status !== "active") return null;
  if (!TENANT_ROLES.includes(row.role)) return null;
  // Org status/plan/entitlement are NOT filtered here: entitlementDecision
  // decides per action (read/export vs write) with an explicit reason.
  if (!(Date.parse(row.last_seen_at || "") > now - 5 * 60e3)) {
    try {
      await env.DB.prepare(
        "UPDATE gbp_tenant_sessions SET last_seen_at=? WHERE id=?")
        .bind(new Date(now).toISOString(), row.session_id).run();
    } catch { /* last-seen is bookkeeping, never an auth input */ }
  }
  return {
    type: "tenant", sessionId: row.session_id,
    userId: row.user_id, email: row.email,
    orgId: row.org_id, orgSlug: row.org_slug, orgName: row.org_name,
    role: row.role,
    org: { id: row.org_id, slug: row.org_slug, name: row.org_name,
      status: row.org_status, plan_id: row.plan_id,
      entitlement_status: row.entitlement_status,
      current_period_end: row.current_period_end,
      grace_ends_at: row.grace_ends_at },
  };
}

/** Gate one tenant action: role permission + entitlement, both required. */
export function assertTenantAction(ctx, action, now = Date.now()) {
  if (!ctx || ctx.type !== "tenant")
    throw forbidden("tenant_required", "a tenant session is required");
  if (!roleCan(ctx.role, action))
    throw forbidden("tenant_role_forbidden",
      `role ${ctx.role} cannot perform ${action}`);
  const decision = entitlementDecision(ctx.org, action, now);
  if (!decision.allowed)
    throw new TenantError("entitlement_blocked",
      `entitlement ${decision.mode}: ${decision.reason}`, 402);
  return decision;
}

/** A client row belongs to a tenant only when org_id matches exactly.
 *  NULL org_id = legacy operator client = invisible to tenants. */
export function assertTenantOwnsClient(ctx, clientRow) {
  if (!ctx || ctx.type !== "tenant")
    throw forbidden("tenant_required", "a tenant session is required");
  if (!clientRow || !clientRow.org_id || clientRow.org_id !== ctx.orgId)
    throw forbidden("tenant_client_forbidden",
      "client is not part of this organization");
  return clientRow;
}

// --- Org-scoped queries: the org predicate is in the SQL, always. ---------
async function tenantQuery(fn) {
  try { return await fn(); }
  catch (e) {
    if (isMissingTableOrColumn(e)) throw tenancyMigrationError();
    throw e;
  }
}

export async function listOrgClients(env, orgId) {
  const { results } = await tenantQuery(() => env.DB.prepare(
    `SELECT id,label,created_at,revoked,org_id FROM gbp_clients
      WHERE org_id=? ORDER BY label,id`).bind(orgId).all());
  return results || [];
}

export async function getOrgClient(env, orgId, clientId) {
  return tenantQuery(() => env.DB.prepare(
    `SELECT id,label,created_at,revoked,org_id FROM gbp_clients
      WHERE org_id=? AND id=?`).bind(orgId, clientId).first());
}

/** Proposals visible to an org: joined through the owning client so a
 *  proposal whose client was moved/unassigned can never leak across orgs,
 *  even if a denormalized proposals.org_id were stale. */
export async function listOrgProposals(env, orgId, { status = null, limit = 100 } = {}) {
  const lim = Math.min(200, Math.max(1, Math.trunc(Number(limit)) || 100));
  const nowIso = new Date().toISOString();
  const where = status === "pending" ? "p.status='pending' AND p.expires_at>?"
    : status === "expired" ? "(p.status='expired' OR (p.status='pending' AND p.expires_at<=?))"
    : status ? "p.status=?" : "1=1";
  const binds = status === "pending" || status === "expired" ? [nowIso]
    : status ? [status] : [];
  const { results } = await tenantQuery(() => env.DB.prepare(
    `SELECT p.* FROM gbp_proposals p
       JOIN gbp_clients c ON c.id = p.client_id AND c.org_id = ?
      WHERE ${where}
      ORDER BY p.created_at DESC, p.id DESC LIMIT ?`)
    .bind(orgId, ...binds, lim).all());
  return results || [];
}

export async function getOrgProposal(env, orgId, proposalId) {
  return tenantQuery(() => env.DB.prepare(
    `SELECT p.* FROM gbp_proposals p
       JOIN gbp_clients c ON c.id = p.client_id AND c.org_id = ?
      WHERE p.id = ?`).bind(orgId, proposalId).first());
}
