// Agency white-label foundation (spec: docs/agency-white-label.md).
// GATED: pure validation/policy logic only — nothing here is wired into the
// Worker, no tenant branding is served, and no approval link is issued until
// the hosted tenancy gates in docs/multi-tenancy.md pass. Branding strings
// are an XSS surface, so validation is strict and rendering always escapes.
import { isPublicHttpsUrl, signState, verifyState } from "./security.mjs";

export const escapeHtml = s => String(s ?? "").replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const HEX = /^#[0-9a-fA-F]{6}$/;
const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const SLUG = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/**
 * Validate per-tenant branding. Returns {ok, errors[], branding} where
 * branding is a normalized copy containing ONLY known fields — unknown keys
 * (script, html, css, …) are dropped, never passed through.
 */
export function validateBranding(input = {}) {
  const errors = [];
  const b = {};
  const name = typeof input.displayName === "string" ? input.displayName.trim() : "";
  if (!name || name.length > 80 || /[<>\u0000-\u001f]/.test(name)) errors.push("display_name_invalid");
  else b.displayName = name;
  if (input.logoUrl != null && input.logoUrl !== "") {
    // https-only public URL; content-type is re-checked at fetch/upload time.
    if (!isPublicHttpsUrl(input.logoUrl)) errors.push("logo_url_invalid");
    else b.logoUrl = input.logoUrl;
  }
  for (const [field, key] of [["primaryColor", "primaryColor"], ["accentColor", "accentColor"]]) {
    if (input[field] != null && input[field] !== "") {
      if (!HEX.test(String(input[field]))) errors.push(`${key}_invalid`);
      else b[key] = String(input[field]).toLowerCase();
    }
  }
  if (input.supportEmail != null && input.supportEmail !== "") {
    if (!EMAIL.test(String(input.supportEmail)) || String(input.supportEmail).length > 254)
      errors.push("support_email_invalid");
    else b.supportEmail = String(input.supportEmail).toLowerCase();
  }
  if (input.locale != null && input.locale !== "") {
    if (!/^[a-z]{2,3}(-[A-Z]{2})?$/.test(String(input.locale))) errors.push("locale_invalid");
    else b.locale = String(input.locale);
  }
  if (input.timezone != null && input.timezone !== "") {
    try { new Intl.DateTimeFormat("en", { timeZone: String(input.timezone) }); b.timezone = String(input.timezone); }
    catch { errors.push("timezone_invalid"); }
  }
  // "Powered by" removal is a paid-tier entitlement decided by billing, not
  // by tenant input; audit/legal footer is never removable.
  b.poweredByRemovable = input.plan === "agency" || input.plan === "scale";
  return { ok: errors.length === 0, errors, branding: errors.length ? null : Object.freeze(b) };
}

/** CSS custom properties from validated branding only (hex already checked). */
export function brandCssVars(branding) {
  if (!branding) return "";
  const parts = [];
  if (HEX.test(branding.primaryColor || "")) parts.push(`--brand-primary:${branding.primaryColor}`);
  if (HEX.test(branding.accentColor || "")) parts.push(`--brand-accent:${branding.accentColor}`);
  return parts.join(";");
}

/** Tenant slug for {slug} subdomains; reserved names never resolve. */
export const RESERVED_SLUGS = Object.freeze(new Set([
  "www", "api", "app", "admin", "dashboard", "docs", "login", "oauth", "mcp",
  "health", "privacy", "terms", "start", "benchmarks", "opengbiz", "gbp",
]));
export function isTenantSlug(slug) {
  return typeof slug === "string" && SLUG.test(slug) && !RESERVED_SLUGS.has(slug);
}

// --- Client approval links -------------------------------------------------
// Signed scoped capability: bound to tenant + client + proposal + connection
// epoch + exact payload hash, expiry capped at proposal expiry, single
// decision (enforced by the proposal claim at decide time), revocable via
// epoch bump. The token is a capability like approval_id: never log it.
export const APPROVAL_LINK_MAX_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export async function issueApprovalLink(rawKey, {
  tenantId, clientId, proposalId, epoch, payloadHash, proposalExpiresAt,
  now = Date.now(), ttlMs = APPROVAL_LINK_MAX_TTL_MS,
} = {}) {
  if (!tenantId || !clientId || !proposalId || !payloadHash ||
      !Number.isFinite(epoch) || !Number.isFinite(proposalExpiresAt))
    throw Object.assign(new Error("approval link binding incomplete"), { code: "invalid_argument" });
  const exp = Math.min(now + Math.min(ttlMs, APPROVAL_LINK_MAX_TTL_MS), proposalExpiresAt);
  if (exp <= now)
    throw Object.assign(new Error("proposal already expired"), { code: "invalid_argument" });
  return signState(rawKey, { v: 1, kind: "client_approval", tenantId, clientId,
    proposalId, epoch, payloadHash, exp });
}

/**
 * Verify an approval-link token against the CURRENT binding. Any mismatch —
 * tenant, client, proposal, epoch (disconnect/reconnect), payload hash
 * (edited proposal) — returns null so the route can answer a uniform 404.
 */
export async function verifyApprovalLink(rawKey, token, expected = {}, now = Date.now()) {
  const obj = await verifyState(rawKey, token, now);
  if (!obj || obj.kind !== "client_approval" || obj.v !== 1) return null;
  for (const k of ["tenantId", "clientId", "proposalId", "epoch", "payloadHash"])
    if (expected[k] !== undefined && obj[k] !== expected[k]) return null;
  return obj;
}

/**
 * Decision quorum policy. Default: client approval alone decides low-risk
 * proposals; high-risk tools always need agency + client (two distinct
 * principals), and a viewer can never decide.
 */
export function approvalQuorum({ riskTier = "low", policy = "client_only",
  decisions = [] } = {}) {
  const approvers = decisions.filter(d => d?.decision === "approve" &&
    ["owner", "admin", "approver", "client"].includes(d.role));
  const hasClient = approvers.some(d => d.role === "client");
  const hasAgency = approvers.some(d => d.role !== "client");
  if (decisions.some(d => d?.decision === "reject")) return { decided: true, outcome: "rejected" };
  const needBoth = riskTier === "high" || policy === "agency_and_client";
  if (needBoth) return hasClient && hasAgency
    ? { decided: true, outcome: "approved" }
    : { decided: false, outcome: "pending", waitingFor: hasClient ? "agency" : "client" };
  return hasClient || hasAgency
    ? { decided: true, outcome: "approved" }
    : { decided: false, outcome: "pending", waitingFor: "client" };
}
