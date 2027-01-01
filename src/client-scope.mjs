// Per-client token scoping (wave 4): parse/validate the client allowlist
// carried by a token/session claim set, and assert access fail-closed.
//
// STATUS: library only — NOT wired into src/worker.mjs or src/dashboard-api.mjs.
// Today the MCP bearer, approval bearer and dashboard viewer session
// (scope:"viewer") are global: any of them can reach every client, with
// gbp_clients.allowed_resources (migration 0005) binding a client to its own
// Google locations but nothing binding a *caller* to a subset of clients.
// This module is the caller-side half; integration points are:
//   - minting: include client_ids:[...] in the signed session/token claims
//     (security.mjs signState payload for dashboard sessions, or whatever
//     scoped-token issuer replaces the single MCP bearer);
//   - enforcement: parseClientScope(claims) once per request, then
//     assertClientAccess(scope, args.client_id) before callTool / dashboard
//     client routes, and scopedClientFilter(scope, requested) for list
//     endpoints (clients list, proposals, audit) so rows are filtered in SQL
//     rather than leaked and trimmed afterwards;
//   - migration: existing global tokens carry no client_ids. They are
//     REJECTED by default here. Passing { allowUnscoped: true } reproduces
//     today's global access for a deliberate, time-boxed migration — it must
//     never become the silent default, and "*" is likewise rejected unless
//     { allowWildcard: true } is passed explicitly.
//
// Claims accepted: client_ids | clients (array, or space/comma separated
// string) | client_id (single string). If several are present they must
// agree exactly — an ambiguous claim set is rejected, never unioned.
// Pure + dependency-free, matching src/security.mjs.
import { isClientId } from "./security.mjs";

export const MAX_SCOPED_CLIENTS = 200;
export const DEFAULT_SCOPES = Object.freeze(["viewer", "operator", "approval", "mcp"]);

export class ClientScopeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "ClientScopeError";
    // client_scope_invalid | client_scope_expired | client_forbidden
    this.code = code;
  }
}
const invalid = m => new ClientScopeError("client_scope_invalid", m);

function claimClientIds(claims) {
  const present = [];
  for (const field of ["client_ids", "clients", "client_id"]) {
    const raw = claims[field];
    if (raw === undefined || raw === null) continue;
    let ids;
    if (typeof raw === "string") ids = raw.split(/[\s,]+/).filter(Boolean);
    else if (Array.isArray(raw)) ids = raw;
    else throw invalid(`${field} must be a string or an array of client ids`);
    present.push({ field, ids });
  }
  if (!present.length) return null;
  const [first, ...rest] = present;
  const key = ids => [...new Set(ids)].sort().join("\n");
  for (const other of rest)
    if (key(other.ids) !== key(first.ids))
      throw invalid("conflicting client allowlists in token claims");
  return first.ids;
}

/**
 * Validate token/session claims into a frozen scope:
 *   { clientIds: frozen string[], allClients: boolean, scope, subject }
 * Options: allowedScopes (default DEFAULT_SCOPES; pass null to accept any
 * non-empty scope string), requireScope (default false — but a scope that
 * IS present must be allowed), requireExp, now (ms epoch, matching
 * signState's exp convention), allowUnscoped, allowWildcard.
 * Throws ClientScopeError on anything malformed, empty, or expired.
 */
export function parseClientScope(claims, opts = {}) {
  if (!claims || typeof claims !== "object" || Array.isArray(claims))
    throw invalid("token claims are required");
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  if (claims.exp !== undefined || opts.requireExp) {
    if (!Number.isFinite(claims.exp)) throw invalid("exp claim must be a number (ms epoch)");
    if (claims.exp <= now)
      throw new ClientScopeError("client_scope_expired", "scoped token has expired");
  }
  let scope = null;
  if (claims.scope !== undefined && claims.scope !== null) {
    if (typeof claims.scope !== "string" || !claims.scope) throw invalid("scope must be a string");
    const allowed = opts.allowedScopes === undefined ? DEFAULT_SCOPES : opts.allowedScopes;
    if (allowed !== null && !allowed.includes(claims.scope))
      throw invalid(`scope "${claims.scope}" is not allowed here`);
    scope = claims.scope;
  } else if (opts.requireScope) throw invalid("scope claim is required");
  const subject = typeof claims.sub === "string" && claims.sub ? claims.sub : null;

  const rawIds = claimClientIds(claims);
  if (rawIds === null) {
    if (!opts.allowUnscoped)
      throw invalid("token carries no client allowlist (unscoped tokens are rejected)");
    return Object.freeze({ clientIds: Object.freeze([]), allClients: true, scope, subject });
  }
  if (rawIds.includes("*")) {
    if (!opts.allowWildcard || rawIds.length !== 1)
      throw invalid('wildcard client access ("*") is not allowed');
    return Object.freeze({ clientIds: Object.freeze([]), allClients: true, scope, subject });
  }
  if (!rawIds.length) throw invalid("client allowlist is empty");
  if (rawIds.length > MAX_SCOPED_CLIENTS)
    throw invalid(`client allowlist exceeds ${MAX_SCOPED_CLIENTS} entries`);
  for (const id of rawIds)
    if (!isClientId(id)) throw invalid(`invalid client id in allowlist: ${String(id).slice(0, 64)}`);
  const clientIds = Object.freeze([...new Set(rawIds)]);
  return Object.freeze({ clientIds, allClients: false, scope, subject });
}

const isScope = s => !!s && typeof s === "object" && Array.isArray(s.clientIds) &&
  typeof s.allClients === "boolean";

export function canAccessClient(scope, clientId) {
  if (!isScope(scope) || !isClientId(clientId)) return false;
  return scope.allClients || scope.clientIds.includes(clientId);
}
/** Throws client_forbidden unless the scope covers clientId. Returns it. */
export function assertClientAccess(scope, clientId) {
  if (!isClientId(clientId)) throw invalid("client_id must be a lowercase slug");
  if (!canAccessClient(scope, clientId))
    throw new ClientScopeError("client_forbidden",
      `token is not scoped to client ${clientId}`);
  return clientId;
}
/** Extract + assert args.client_id (MCP tool / dashboard route shape). */
export function assertScopedClientArg(scope, args) {
  return assertClientAccess(scope, args?.client_id);
}
export function filterClientIds(scope, clientIds) {
  if (!isScope(scope) || !Array.isArray(clientIds)) return [];
  return clientIds.filter(id => canAccessClient(scope, id));
}
/**
 * For list endpoints: resolve an optional requested client_id against the
 * scope into a SQL-ready filter. { mode:"all" } only for an explicitly
 * unscoped/wildcard scope; otherwise { mode:"list", clientIds } (possibly a
 * single requested id, after asserting access to it).
 */
export function scopedClientFilter(scope, requestedClientId = null) {
  if (!isScope(scope)) throw invalid("a parsed client scope is required");
  if (requestedClientId !== null && requestedClientId !== undefined)
    return { mode: "list", clientIds: [assertClientAccess(scope, requestedClientId)] };
  return scope.allClients ? { mode: "all", clientIds: null }
    : { mode: "list", clientIds: [...scope.clientIds] };
}
/** Narrow two scopes (e.g. token ∩ delegated sub-token). Never widens. */
export function intersectClientScopes(a, b) {
  if (!isScope(a) || !isScope(b)) throw invalid("parsed client scopes are required");
  if (a.allClients && b.allClients)
    return Object.freeze({ clientIds: Object.freeze([]), allClients: true,
      scope: b.scope ?? a.scope, subject: b.subject ?? a.subject });
  const ids = a.allClients ? [...b.clientIds]
    : b.allClients ? [...a.clientIds]
    : a.clientIds.filter(id => b.clientIds.includes(id));
  return Object.freeze({ clientIds: Object.freeze(ids), allClients: false,
    scope: b.scope ?? a.scope, subject: b.subject ?? a.subject });
}
