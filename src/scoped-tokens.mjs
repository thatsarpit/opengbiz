// Per-client scoped MCP tokens: ogb1.<token_id>.<secret>, SHA-256 hashed at
// rest (migration 0009). Issued/revoked only with the GLOBAL approval bearer.
// A scoped principal can reach only its client_ids, can never disconnect a
// client, and never falls back to global access. Global bearers and OAuth
// principals are unchanged. Viewer/approval lanes remain design-only
// (docs/client-scoping.md) — only the MCP lane is enforced here.
import { parseClientScope, ClientScopeError } from "./client-scope.mjs";
import { isClientId, timingSafeEqualStr } from "./security.mjs";
import { sha256Hex } from "./oauth.mjs";

const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const iso = ms => new Date(ms).toISOString();
export const isScopedToken = t => typeof t === "string" && /^ogb1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(t);

export function validateScopedTokenRequest(body, now = Date.now()) {
  const ids = body?.client_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200 ||
      ids.some(id => !isClientId(id) || id === "demo"))
    throw Object.assign(new Error("client_ids must be 1-200 non-demo client slugs"), { code: "invalid_argument" });
  const days = body?.ttl_days === undefined ? 30 : Number(body.ttl_days);
  if (!Number.isFinite(days) || days < 1 || days > 90)
    throw Object.assign(new Error("ttl_days must be 1-90"), { code: "invalid_argument" });
  return { clientIds: [...new Set(ids)], label: String(body?.label || "").slice(0, 80) || null,
    expiresAt: iso(now + Math.trunc(days) * 864e5) };
}

export async function issueScopedToken(env, body, now = Date.now()) {
  const { clientIds, label, expiresAt } = validateScopedTokenRequest(body, now);
  const tokenId = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare(`INSERT INTO gbp_scoped_tokens(token_id,secret_hash,lane,client_ids_json,label,expires_at)
    VALUES(?,?,'mcp',?,?,?)`).bind(tokenId, await sha256Hex(secret),
    JSON.stringify(clientIds), label, expiresAt).run();
  return { token: `ogb1.${tokenId}.${secret}`, token_id: tokenId,
    client_ids: clientIds, expires_at: expiresAt,
    note: "Shown once. Store it in the agent's secret manager; never in chat or git." };
}

// -> principal {type:"scoped", scopes, clientIds:Set} | null (invalid)
export async function resolveScopedPrincipal(env, presented, now = Date.now()) {
  const m = /^ogb1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(presented || "");
  if (!m) return null;
  let row;
  try {
    row = await env.DB.prepare("SELECT * FROM gbp_scoped_tokens WHERE token_id=?").bind(m[1]).first();
  } catch (e) {
    if (/no such table/i.test(String(e?.message || e)))
      throw Object.assign(new Error("apply migrations/0009_scoped_tokens.sql"), { code: "migration_required" });
    throw e;
  }
  if (!row || row.revoked_at || row.lane !== "mcp" || Date.parse(row.expires_at) <= now) return null;
  if (!timingSafeEqualStr(await sha256Hex(m[2]), row.secret_hash)) return null;
  let scope;
  try {
    scope = parseClientScope(
      { client_ids: JSON.parse(row.client_ids_json), scope: "mcp", exp: Date.parse(row.expires_at) },
      { requireScope: true, requireExp: true, now });
  } catch (e) { if (e instanceof ClientScopeError) return null; throw e; }
  try { await env.DB.prepare("UPDATE gbp_scoped_tokens SET last_used_at=? WHERE token_id=?")
    .bind(iso(now), row.token_id).run(); } catch {}
  return { type: "scoped", tokenId: row.token_id,
    scopes: new Set(["mcp:read", "mcp:propose"]), clientIds: new Set(scope.clientIds) };
}

// Enforce before callTool: scoped principals only touch their clients;
// global list tools are filtered by the caller via principal.clientIds.
export function assertPrincipalClient(principal, name, args) {
  if (!principal || principal.type !== "scoped") return;
  if (name === "gbp_disconnect_client")
    throw Object.assign(new Error("scoped tokens cannot disconnect clients"), { code: "client_forbidden" });
  const target = name === "gbp_propose_write" ? args?.payload?.client_id : args?.client_id;
  if (target === undefined || target === null) {
    // Client-less tools (health/list/alerts/proposals list) are filtered, not denied.
    if (["gbp_health", "gbp_list_clients", "gbp_token_alerts", "gbp_list_proposals"].includes(name)) return;
    throw Object.assign(new Error("client_id required for scoped token"), { code: "client_forbidden" });
  }
  if (!principal.clientIds.has(target))
    throw Object.assign(new Error(`client ${target} is outside this token's scope`), { code: "client_forbidden" });
}
export const filterScopedClients = (principal, rows, idOf = r => r.id) =>
  principal?.type === "scoped" ? rows.filter(r => principal.clientIds.has(idOf(r))) : rows;
