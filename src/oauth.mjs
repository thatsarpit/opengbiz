// OAuth 2.1 authorization server for MCP clients (RFC 9728 PRM, RFC 8414 AS
// metadata, PKCE S256 mandatory, RFC 7591 DCR public clients, RFC 8707
// resource/audience, RFC 7009 revocation, RFC 9207 iss). Opaque hashed
// tokens in D1; no JWT/JWKS/OIDC. Fail-closed: OAuth is OFF unless
// OAUTH_OPERATOR_TOKEN (>=32, distinct from every other lane token) AND a
// valid https CANONICAL_ORIGIN are set. Consent requires the operator token
// typed on the canonical origin — never the approval or dashboard token, so
// lane separation holds: no OAuth scope can approve a write.
import { timingSafeEqualStr, secretConfigured, validateRedirectUri,
  isLoopbackRedirect, isPublicHttpsUrl, redactSecrets } from "./security.mjs";
import { APP_NAME } from "./config.mjs";

export const OAUTH_SCOPES = ["mcp:read", "mcp:propose"];
export const ACCESS_TTL_S = 3600, CODE_TTL_S = 300, PENDING_TTL_S = 600;
export const REFRESH_TTL_S = 30 * 86400, GRANT_TTL_S = 90 * 86400;
const SEC = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "cache-control": "no-store", "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=()" };
const CORS = { "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-max-age": "86400" };
const json = (o, s = 200, h = {}) => new Response(JSON.stringify(o),
  { status: s, headers: { "content-type": "application/json", ...SEC, ...h } });
const oauthErr = (error, description, s = 400, h = {}) =>
  json({ error, error_description: description }, s, h);
const house503 = () => json({ error: { code: "server_misconfigured",
  message: "service unavailable", retryable: false } }, 503);
const migration503 = () => json({ error: { code: "migration_required",
  message: "apply migrations/0008_oauth.sql before enabling OAuth", retryable: false } }, 503);
const isMigrationError = e => /no such table|has no column|no such column/i.test(String(e?.message || e));
export class OAuthError extends Error {
  constructor(error, description, status = 400) { super(description); this.error = error; this.status = status; }
}

export function canonicalIssuer(env) {
  const raw = String(env.CANONICAL_ORIGIN || "").trim();
  if (!raw) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash || u.username || u.password) return null;
  return u.origin;
}
export const oauthConfigured = env =>
  secretConfigured(env.OAUTH_OPERATOR_TOKEN) &&
  String(env.OAUTH_OPERATOR_TOKEN).length >= 32 &&
  env.OAUTH_OPERATOR_TOKEN !== env.MCP_BEARER_TOKEN &&
  env.OAUTH_OPERATOR_TOKEN !== env.APPROVAL_BEARER_TOKEN &&
  env.OAUTH_OPERATOR_TOKEN !== env.DASHBOARD_BEARER_TOKEN &&
  env.OAUTH_OPERATOR_TOKEN !== env.CRON_BEARER_TOKEN &&
  env.OAUTH_OPERATOR_TOKEN !== env.PUBSUB_SECRET &&
  env.OAUTH_OPERATOR_TOKEN !== env.GOOGLE_CLIENT_SECRET &&
  env.OAUTH_OPERATOR_TOKEN !== env.TOKEN_ENCRYPTION_KEY &&
  canonicalIssuer(env) !== null;
export const mcpResource = env => `${canonicalIssuer(env)}/mcp`;

export function parseScopeParam(raw) {
  if (raw === undefined || raw === null || raw === "") return { scopes: new Set(), offlineAccess: false, present: false };
  if (typeof raw !== "string" || raw.length > 512) return null;
  const scopes = new Set(); let offlineAccess = false;
  for (const s of raw.split(/\s+/).filter(Boolean)) {
    if (s === "offline_access") offlineAccess = true;
    else if (OAUTH_SCOPES.includes(s)) scopes.add(s);
    else return null;
  }
  return { scopes, offlineAccess, present: true };
}
export const formatScopes = set => OAUTH_SCOPES.filter(s => set.has(s)).join(" ");
export const requiredScopeForTool = (name, { WRITE_TOOLS, INTERNAL_WRITE_TOOLS }) =>
  (WRITE_TOOLS.has(name) || INTERNAL_WRITE_TOOLS.has(name)) ? "mcp:propose" : "mcp:read";

export function redirectUriMatches(registered, presented) {
  if (registered === presented) return true;
  if (!isLoopbackRedirect(registered) || !isLoopbackRedirect(presented)) return false;
  try {
    const a = new URL(registered), b = new URL(presented);
    if (b.username || b.password || b.hash) return false;
    return a.protocol === b.protocol && a.hostname === b.hostname &&
      a.pathname === b.pathname && a.search === b.search; // any loopback port (RFC 8252)
  } catch { return false; }
}
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const randomToken = prefix => prefix + b64url(crypto.getRandomValues(new Uint8Array(32)));
export async function sha256Hex(s) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(s)));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export async function pkceS256(verifier) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(h));
}
const iso = ms => new Date(ms).toISOString();
const esc = s => String(s ?? "").replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export function validateClientMetadata(body) {
  const bad = (e, d) => { throw new OAuthError(e, d); };
  if (!body || typeof body !== "object" || Array.isArray(body)) bad("invalid_client_metadata", "JSON object required");
  for (const k of ["jwks", "jwks_uri", "software_statement", "sector_identifier_uri", "client_secret"])
    if (body[k] !== undefined) bad("invalid_client_metadata", `${k} is not supported`);
  const uris = body.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5)
    bad("invalid_redirect_uri", "redirect_uris must be an array of 1-5 URIs");
  for (const u of uris) if (!validateRedirectUri(u)) bad("invalid_redirect_uri", `invalid redirect_uri: ${String(u).slice(0, 120)}`);
  const grants = body.grant_types ?? ["authorization_code", "refresh_token"];
  if (!Array.isArray(grants) || !grants.includes("authorization_code") ||
      grants.some(g => !["authorization_code", "refresh_token"].includes(g)))
    bad("invalid_client_metadata", "grant_types must include authorization_code and only supported grants");
  const responses = body.response_types ?? ["code"];
  if (!Array.isArray(responses) || responses.some(r => r !== "code") || !responses.length)
    bad("invalid_client_metadata", "response_types must be [\"code\"]");
  if (body.token_endpoint_auth_method !== undefined && body.token_endpoint_auth_method !== "none")
    bad("invalid_client_metadata", "only public clients (token_endpoint_auth_method=none) are supported");
  let scope = null;
  if (body.scope !== undefined) {
    const p = parseScopeParam(body.scope);
    if (!p) bad("invalid_client_metadata", "scope must be a subset of mcp:read mcp:propose offline_access");
    scope = formatScopes(p.scopes) || null;
  }
  if (body.application_type !== undefined && !["web", "native"].includes(body.application_type))
    bad("invalid_client_metadata", "application_type must be web|native");
  const name = String(body.client_name || "Unnamed MCP client").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80)
    || "Unnamed MCP client";
  const uriField = k => body[k] === undefined ? null
    : isPublicHttpsUrl(body[k]) ? body[k] : bad("invalid_client_metadata", `${k} must be a public https URL`);
  return { client_name: name, redirect_uris: [...new Set(uris)], grant_types: grants,
    scope, application_type: body.application_type || null,
    client_uri: uriField("client_uri"), logo_uri: uriField("logo_uri") };
}

async function resolveClient(env, clientId) {
  if (typeof clientId !== "string" || !clientId || clientId.length > 512) return null;
  return env.DB.prepare("SELECT * FROM gbp_oauth_clients WHERE client_id=?").bind(clientId).first();
}
export const clientExpired = (client, now) =>
  !!client?.expires_at && !(Date.parse(client.expires_at) > now);
async function auditSafe(deps, tool, detail) {
  try { await deps.audit?.(null, tool, redactSecrets(detail).slice(0, 300)); } catch {}
}
export async function revokeGrantFamily(env, grantId, reason, now = Date.now()) {
  const t = iso(now);
  await env.DB.batch([
    env.DB.prepare("UPDATE gbp_oauth_grants SET revoked_at=COALESCE(revoked_at,?),revoke_reason=COALESCE(revoke_reason,?) WHERE id=?").bind(t, reason, grantId),
    env.DB.prepare("UPDATE gbp_oauth_access_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE grant_id=?").bind(t, grantId),
    env.DB.prepare("UPDATE gbp_oauth_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE grant_id=?").bind(t, grantId),
  ]);
}
async function readBody(req, max = 16384) {
  const declared = Number(req.headers.get("content-length") || 0);
  if (declared > max) throw new OAuthError("invalid_request", "body too large", 413);
  const raw = await req.text();
  if (raw.length > max) throw new OAuthError("invalid_request", "body too large", 413);
  return raw;
}
const clientResponse = (row, meta) => ({ client_id: row.client_id,
  client_id_issued_at: Math.floor(Date.parse(row.created_at?.replace(" ", "T") + (row.created_at?.includes("Z") ? "" : "Z")) / 1000) || undefined,
  client_name: meta.client_name, redirect_uris: meta.redirect_uris,
  grant_types: meta.grant_types, response_types: ["code"],
  token_endpoint_auth_method: "none", ...(meta.scope ? { scope: meta.scope } : {}),
  ...(meta.application_type ? { application_type: meta.application_type } : {}) });

async function registerClient(req, env, deps, source) {
  let body; try { body = JSON.parse(await readBody(req)); }
  catch (e) { if (e instanceof OAuthError) throw e; return oauthErr("invalid_client_metadata", "body must be JSON"); }
  let meta; try { meta = validateClientMetadata(body); }
  catch (e) { return oauthErr(e.error, e.message); }
  const now = deps.now();
  if (source === "dcr") {
    const { results } = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM gbp_oauth_clients WHERE source='dcr' AND disabled_at IS NULL").all();
    if ((results?.[0]?.n || 0) >= 500) return oauthErr("temporarily_unavailable", "client registration cap reached", 503);
  }
  const clientId = "ogb_client_" + b64url(crypto.getRandomValues(new Uint8Array(16)));
  const expires = source === "dcr" ? iso(now + 30 * 864e5) : null;
  await env.DB.prepare(`INSERT INTO gbp_oauth_clients(client_id,client_name,redirect_uris_json,
    grant_types_json,scope,application_type,source,client_uri,logo_uri,expires_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(clientId, meta.client_name, JSON.stringify(meta.redirect_uris),
    JSON.stringify(meta.grant_types), meta.scope, meta.application_type, source,
    meta.client_uri, meta.logo_uri, expires).run();
  await auditSafe(deps, "oauth_client_registered",
    `${source} ${clientId} hosts=${meta.redirect_uris.map(u => { try { return new URL(u).host; } catch { return "?"; } }).join(",")}`);
  const row = await resolveClient(env, clientId);
  return json(clientResponse(row, meta), 201, CORS);
}

function consentHtml({ env, client, redirectUri, scopes, pendingId, csrf, error }) {
  const issuer = canonicalIssuer(env), host = new URL(issuer).host;
  const rHost = (() => { try { return new URL(redirectUri).host; } catch { return "?"; } })();
  const loop = isLoopbackRedirect(redirectUri);
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect MCP client — ${esc(APP_NAME)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;line-height:1.5;color:#111}
.card{border:1px solid #ddd;border-radius:12px;padding:24px}.warn{background:#fff7e6;border:1px solid #e6c87a;padding:12px;border-radius:8px}
.err{background:#fdecec;border:1px solid #e6a3a3;padding:12px;border-radius:8px}input[type=password]{width:100%;padding:10px;box-sizing:border-box}
button{padding:10px 18px;border-radius:8px;border:1px solid #999;cursor:pointer}.allow{background:#111;color:#fff}</style></head>
<body><div class="card"><h1>Connect an MCP client to ${esc(APP_NAME)}</h1>
<p>Origin: <strong>${esc(issuer)}</strong></p>
<p>Client: <strong>${esc(client.client_name)}</strong> (unverified name)<br>
<small>${esc(client.client_id)} · ${client.source === "dcr" ? "dynamically registered" : "pre-registered"}</small></p>
<p>After approval you will be sent to <strong>${esc(rHost)}</strong><br><small>${esc(redirectUri)}</small></p>
${loop ? `<p class="warn">This sends the result to a program on this computer (localhost). Only continue if you just started connecting a local app.</p>` : ""}
${error ? `<p class="err">${esc(error)}</p>` : ""}
<form method="post" action="/oauth/authorize">
<input type="hidden" name="pending_id" value="${esc(pendingId)}">
<input type="hidden" name="csrf" value="${esc(csrf)}">
<p><label><input type="checkbox" checked disabled> <strong>mcp:read</strong> — Read your Google Business Profile data for every connected client: reviews, posts, media, performance, reports, proposal queue.</label></p>
${scopes.has("mcp:propose") ? `<p><label><input type="checkbox" name="grant_propose" value="1"> <strong>mcp:propose</strong> — File write proposals for your approval, save reply voice, cancel queued posts, and execute writes you have approved with the approval token. This does not let it approve or publish anything by itself.</label></p>` : ""}
<p>Access lasts 1 hour; a rotating refresh token can renew it for up to 90 days unless revoked.</p>
<p>It can never approve writes. Approval still needs your separate approval token, which you should never enter here or give to any agent.</p>
<p><label>Operator token (OAUTH_OPERATOR_TOKEN) — only on ${esc(host)}<br>
<input type="password" name="operator_token" autocomplete="off" autocapitalize="none" spellcheck="false"></label></p>
<p><button class="allow" name="decision" value="allow" type="submit">Allow</button>
<button name="decision" value="deny" type="submit">Deny</button></p>
</form></div></body></html>`, { headers: { "content-type": "text/html;charset=utf-8", ...SEC,
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https: http://localhost:* http://127.0.0.1:* http://[::1]:*; base-uri 'none'; frame-ancestors 'none'; img-src data:" } });
}
const errorPage = (msg, s = 400) => new Response(
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Authorization error</title></head><body><h1>Authorization error</h1><p>${esc(msg)}</p></body></html>`,
  { status: s, headers: { "content-type": "text/html;charset=utf-8", ...SEC,
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" } });
async function csrfFor(env, deps, pendingId) {
  const key = await deps.deriveBits(env, "gbp-oauth-csrf-v1");
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(pendingId));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}
function redirectWith(redirectUri, params, issuer) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
  u.searchParams.set("iss", issuer);
  return new Response(null, { status: 302, headers: { location: u.toString(), ...SEC } });
}

async function authorizeGet(req, env, deps, url) {
  const issuer = canonicalIssuer(env), q = url.searchParams;
  const client = await resolveClient(env, q.get("client_id") || "");
  const redirectUri = q.get("redirect_uri") || "";
  const registered = client ? JSON.parse(client.redirect_uris_json || "[]") : [];
  if (!client || client.disabled_at || clientExpired(client, deps.now()) || !registered.some(r => redirectUriMatches(r, redirectUri)))
    return errorPage("Unknown client or unregistered redirect URI. No redirect was made.");
  const state = q.get("state");
  if (state && state.length > 512) return errorPage("state too long");
  const fail = (error, description) => redirectWith(redirectUri, { error, error_description: description, state }, issuer);
  if (q.get("response_type") !== "code") return fail("unsupported_response_type", "only response_type=code is supported");
  const challenge = q.get("code_challenge") || "";
  if (q.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge))
    return fail("invalid_request", "PKCE S256 code_challenge is required");
  if (q.get("prompt") === "none") return fail("login_required", "interactive consent is required");
  const parsed = parseScopeParam(q.get("scope"));
  if (!parsed) return fail("invalid_scope", "unknown scope");
  const scopes = parsed.present ? parsed.scopes : new Set(["mcp:read"]);
  if (!scopes.has("mcp:read")) return fail("invalid_scope", "mcp:read is required");
  if (client.scope) {
    const ceiling = parseScopeParam(client.scope).scopes;
    for (const s of scopes) if (!ceiling.has(s)) return fail("invalid_scope", "scope exceeds client registration");
  }
  const resources = q.getAll("resource");
  if (new Set(resources).size > 1) return fail("invalid_target", "multiple resources");
  const resource = resources[0] || mcpResource(env);
  if (resource !== mcpResource(env)) return fail("invalid_target", "resource must be this MCP server");
  const pendingId = b64url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare(`INSERT INTO gbp_oauth_pending_auth(id_hash,client_id,redirect_uri,
    code_challenge,scope,resource,state,expires_at) VALUES(?,?,?,?,?,?,?,?)`)
    .bind(await sha256Hex(pendingId), client.client_id, redirectUri, challenge,
      formatScopes(scopes), resource, state, iso(deps.now() + PENDING_TTL_S * 1000)).run();
  return consentHtml({ env, client, redirectUri, scopes, pendingId,
    csrf: await csrfFor(env, deps, pendingId) });
}

async function authorizePost(req, env, deps) {
  const issuer = canonicalIssuer(env);
  if (req.headers.get("origin") !== issuer) return errorPage("Origin check failed", 403);
  const form = new URLSearchParams(await readBody(req));
  const pendingId = form.get("pending_id") || "";
  const row = await env.DB.prepare("SELECT * FROM gbp_oauth_pending_auth WHERE id_hash=?")
    .bind(await sha256Hex(pendingId)).first();
  if (!row || row.consumed_at || Date.parse(row.expires_at) <= deps.now())
    return errorPage("Authorization request expired. Restart from the client.");
  if (!timingSafeEqualStr(form.get("csrf") || "", await csrfFor(env, deps, pendingId)))
    return errorPage("CSRF check failed");
  const consume = async () => {
    const r = await env.DB.prepare(
      "UPDATE gbp_oauth_pending_auth SET consumed_at=? WHERE id_hash=? AND consumed_at IS NULL AND expires_at>?")
      .bind(iso(deps.now()), row.id_hash, iso(deps.now())).run();
    return (r.meta?.changes || 0) === 1;
  };
  if (form.get("decision") === "deny") {
    if (!await consume()) return errorPage("Authorization request expired. Restart from the client.");
    await auditSafe(deps, "oauth_consent_denied", row.client_id);
    return redirectWith(row.redirect_uri, { error: "access_denied", state: row.state }, issuer);
  }
  if (form.get("decision") !== "allow") return errorPage("decision required");
  if (!timingSafeEqualStr(form.get("operator_token") || "", env.OAUTH_OPERATOR_TOKEN)) {
    const r = await env.DB.prepare(
      "UPDATE gbp_oauth_pending_auth SET attempts=attempts+1 WHERE id_hash=? RETURNING attempts")
      .bind(row.id_hash).first().catch(() => null);
    deps.limiters?.authFail?.record(deps.clientIp(req));
    if ((r?.attempts || 0) >= 5) { await consume(); return errorPage("Too many failed attempts. Restart from the client."); }
    const client = await resolveClient(env, row.client_id);
    return consentHtml({ env, client, redirectUri: row.redirect_uri,
      scopes: parseScopeParam(row.scope).scopes, pendingId,
      csrf: await csrfFor(env, deps, pendingId), error: "Operator token incorrect." });
  }
  const requested = parseScopeParam(row.scope).scopes;
  const granted = new Set(["mcp:read"]);
  if (requested.has("mcp:propose") && form.get("grant_propose") === "1") granted.add("mcp:propose");
  if (!await consume()) return errorPage("Authorization request expired. Restart from the client.");
  const code = randomToken("ogbac_");
  await env.DB.prepare(`INSERT INTO gbp_oauth_codes(code_hash,client_id,redirect_uri,
    code_challenge,scope,resource,expires_at) VALUES(?,?,?,?,?,?,?)`)
    .bind(await sha256Hex(code), row.client_id, row.redirect_uri, row.code_challenge,
      formatScopes(granted), row.resource, iso(deps.now() + CODE_TTL_S * 1000)).run();
  await auditSafe(deps, "oauth_consent_granted", `${row.client_id} scope=${formatScopes(granted)}`);
  return redirectWith(row.redirect_uri, { code, state: row.state }, issuer);
}

async function issueTokens(env, deps, { grantId, clientId, scope, resource, grantExpires }) {
  const now = deps.now();
  const access = randomToken("ogbat_"), refresh = randomToken("ogbrt_");
  const refreshExp = Math.min(now + REFRESH_TTL_S * 1000, grantExpires);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO gbp_oauth_access_tokens(token_hash,grant_id,client_id,scope,resource,expires_at)
      VALUES(?,?,?,?,?,?)`).bind(await sha256Hex(access), grantId, clientId, scope, resource, iso(now + ACCESS_TTL_S * 1000)),
    env.DB.prepare(`INSERT INTO gbp_oauth_refresh_tokens(token_hash,grant_id,client_id,scope,resource,expires_at)
      VALUES(?,?,?,?,?,?)`).bind(await sha256Hex(refresh), grantId, clientId, scope, resource, iso(refreshExp)),
  ]);
  return { access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S,
    refresh_token: refresh, scope };
}

async function tokenPost(req, env, deps) {
  if ((req.headers.get("content-type") || "").split(";")[0].trim() !== "application/x-www-form-urlencoded")
    return oauthErr("invalid_request", "form-encoded body required", 415, CORS);
  if (req.headers.get("authorization")) return oauthErr("invalid_client", "public clients send no Authorization header", 401, CORS);
  const form = new URLSearchParams(await readBody(req));
  const grantType = form.get("grant_type"), clientId = form.get("client_id") || "";
  const client = await resolveClient(env, clientId);
  if (!client || client.disabled_at || clientExpired(client, deps.now())) return oauthErr("invalid_client", "unknown or disabled client", 400, CORS);
  const resource = form.get("resource");
  if (resource && resource !== mcpResource(env)) return oauthErr("invalid_target", "resource must be this MCP server", 400, CORS);
  const invalidGrant = () => { deps.limiters?.authFail?.record(deps.clientIp(req));
    return oauthErr("invalid_grant", "grant is invalid, expired or revoked", 400, CORS); };
  if (grantType === "authorization_code") {
    const code = form.get("code") || "", verifier = form.get("code_verifier") || "";
    if (!code || !/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return invalidGrant();
    const codeHash = await sha256Hex(code);
    const row = await env.DB.prepare("SELECT * FROM gbp_oauth_codes WHERE code_hash=?").bind(codeHash).first();
    if (!row || row.client_id !== clientId || Date.parse(row.expires_at) <= deps.now() ||
        (form.get("redirect_uri") && form.get("redirect_uri") !== row.redirect_uri) ||
        !timingSafeEqualStr(await pkceS256(verifier), row.code_challenge)) return invalidGrant();
    const claim = await env.DB.prepare(
      "UPDATE gbp_oauth_codes SET used_at=? WHERE code_hash=? AND used_at IS NULL AND expires_at>?")
      .bind(iso(deps.now()), codeHash, iso(deps.now())).run();
    if ((claim.meta?.changes || 0) !== 1) {
      const g = await env.DB.prepare("SELECT id FROM gbp_oauth_grants WHERE code_hash=?").bind(codeHash).first();
      if (g) await revokeGrantFamily(env, g.id, "code_replay", deps.now());
      await auditSafe(deps, "oauth_code_replay", clientId);
      return invalidGrant();
    }
    const grantId = crypto.randomUUID(), now = deps.now();
    const grantExpires = now + GRANT_TTL_S * 1000;
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO gbp_oauth_grants(id,client_id,scope,resource,code_hash,auth_time,expires_at)
        VALUES(?,?,?,?,?,?,?)`).bind(grantId, clientId, row.scope, row.resource, codeHash, iso(now), iso(grantExpires)),
      env.DB.prepare("UPDATE gbp_oauth_clients SET expires_at=NULL,last_used_at=? WHERE client_id=?").bind(iso(now), clientId),
    ]);
    return json(await issueTokens(env, deps, { grantId, clientId, scope: row.scope,
      resource: row.resource, grantExpires }), 200, { ...CORS, pragma: "no-cache" });
  }
  if (grantType === "refresh_token") {
    const presented = form.get("refresh_token") || "";
    if (!presented) return invalidGrant();
    const hash = await sha256Hex(presented);
    const row = await env.DB.prepare(`SELECT r.*,g.revoked_at AS grant_revoked_at,
      g.expires_at AS grant_expires_at,g.scope AS grant_scope FROM gbp_oauth_refresh_tokens r
      JOIN gbp_oauth_grants g ON g.id=r.grant_id WHERE r.token_hash=?`).bind(hash).first();
    if (!row || row.client_id !== clientId) return invalidGrant();
    if (row.used_at) { // reuse of a rotated refresh token: family revocation
      await revokeGrantFamily(env, row.grant_id, "reuse", deps.now());
      await auditSafe(deps, "oauth_refresh_reuse", clientId);
      return invalidGrant();
    }
    if (row.revoked_at || row.grant_revoked_at || Date.parse(row.expires_at) <= deps.now() ||
        Date.parse(row.grant_expires_at) <= deps.now()) return invalidGrant();
    let scope = row.scope;
    if (form.get("scope")) {
      const p = parseScopeParam(form.get("scope"));
      const ceiling = parseScopeParam(row.scope).scopes; // sticky narrowing
      if (!p || ![...p.scopes].every(s => ceiling.has(s)) || !p.scopes.has("mcp:read"))
        return oauthErr("invalid_scope", "refresh scope may only narrow and must keep mcp:read", 400, CORS);
      scope = formatScopes(p.scopes);
    }
    const successor = randomToken("ogbrt_");
    const claim = await env.DB.prepare(`UPDATE gbp_oauth_refresh_tokens
      SET used_at=?,replaced_by_hash=? WHERE token_hash=? AND used_at IS NULL
      AND revoked_at IS NULL AND expires_at>?`)
      .bind(iso(deps.now()), await sha256Hex(successor), hash, iso(deps.now())).run();
    if ((claim.meta?.changes || 0) !== 1) {
      await revokeGrantFamily(env, row.grant_id, "reuse", deps.now());
      return invalidGrant();
    }
    // Issue with the pre-generated successor so replaced_by_hash is accurate.
    const now = deps.now(), access = randomToken("ogbat_");
    await env.DB.batch([
      env.DB.prepare(`INSERT INTO gbp_oauth_access_tokens(token_hash,grant_id,client_id,scope,resource,expires_at)
        VALUES(?,?,?,?,?,?)`).bind(await sha256Hex(access), row.grant_id, clientId, scope, row.resource, iso(now + ACCESS_TTL_S * 1000)),
      env.DB.prepare(`INSERT INTO gbp_oauth_refresh_tokens(token_hash,grant_id,client_id,scope,resource,expires_at)
        VALUES(?,?,?,?,?,?)`).bind(await sha256Hex(successor), row.grant_id, clientId, scope, row.resource,
        iso(Math.min(now + REFRESH_TTL_S * 1000, Date.parse(row.grant_expires_at)))),
      env.DB.prepare("UPDATE gbp_oauth_grants SET last_used_at=? WHERE id=?").bind(iso(now), row.grant_id),
    ]);
    return json({ access_token: access, token_type: "Bearer", expires_in: ACCESS_TTL_S,
      refresh_token: successor, scope }, 200, { ...CORS, pragma: "no-cache" });
  }
  return oauthErr("unsupported_grant_type", "only authorization_code and refresh_token", 400, CORS);
}

async function revokePost(req, env, deps) {
  const form = new URLSearchParams(await readBody(req));
  const token = form.get("token") || "";
  if (!token) return oauthErr("invalid_request", "token required", 400, CORS);
  const hash = await sha256Hex(token), clientId = form.get("client_id");
  const access = await env.DB.prepare("SELECT * FROM gbp_oauth_access_tokens WHERE token_hash=?").bind(hash).first();
  const refresh = access ? null
    : await env.DB.prepare("SELECT * FROM gbp_oauth_refresh_tokens WHERE token_hash=?").bind(hash).first();
  const row = access || refresh;
  if (row && clientId && clientId !== row.client_id) {
    await auditSafe(deps, "oauth_revoke_client_mismatch", clientId);
  } else if (access) {
    await env.DB.prepare("UPDATE gbp_oauth_access_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE token_hash=?")
      .bind(iso(deps.now()), hash).run();
  } else if (refresh) await revokeGrantFamily(env, refresh.grant_id, "user", deps.now());
  return new Response(null, { status: 200, headers: { ...SEC, ...CORS } });
}

const prmDoc = env => ({ resource: mcpResource(env),
  authorization_servers: [canonicalIssuer(env)], scopes_supported: OAUTH_SCOPES,
  bearer_methods_supported: ["header"], resource_name: `${APP_NAME} MCP`,
  resource_documentation: `${canonicalIssuer(env)}/docs` });
const asDoc = env => { const i = canonicalIssuer(env); return {
  issuer: i, authorization_endpoint: `${i}/oauth/authorize`,
  token_endpoint: `${i}/oauth/token`, registration_endpoint: `${i}/oauth/register`,
  revocation_endpoint: `${i}/oauth/revoke`,
  scopes_supported: [...OAUTH_SCOPES, "offline_access"],
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  revocation_endpoint_auth_methods_supported: ["none"],
  authorization_response_iss_parameter_supported: true,
  client_id_metadata_document_supported: false,
  service_documentation: `${i}/docs` }; };

export async function handleOAuthRoute(req, env, deps) {
  const url = new URL(req.url), path = url.pathname;
  const ours = path.startsWith("/.well-known/oauth-") || path === "/oauth/register" ||
    path === "/oauth/authorize" || path === "/oauth/token" || path === "/oauth/revoke" ||
    path.startsWith("/oauth/admin/");
  if (!ours) return null;
  const metadata = path.startsWith("/.well-known/");
  if (!oauthConfigured(env)) return metadata
    ? json({ error: { code: "not_found", message: "not found", retryable: false } }, 404) : house503();
  const canonicalHost = new URL(canonicalIssuer(env)).host;
  if (!metadata && url.host !== canonicalHost)
    return json({ error: { code: "not_found", message: "not found", retryable: false } }, 404);
  try {
    if (req.method === "OPTIONS" && (metadata || ["/oauth/register", "/oauth/token", "/oauth/revoke"].includes(path)))
      return new Response(null, { status: 204, headers: { ...SEC, ...CORS } });
    if (metadata) {
      if (req.method !== "GET") return json({ error: { code: "method_not_allowed", message: "GET only", retryable: false } }, 405);
      const doc = path === "/.well-known/oauth-authorization-server" ? asDoc(env)
        : ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"].includes(path)
          ? prmDoc(env) : null;
      if (!doc) return json({ error: { code: "not_found", message: "not found", retryable: false } }, 404);
      return json(doc, 200, { ...CORS, "cache-control": "public, max-age=300" });
    }
    const ip = deps.clientIp(req);
    const limited = limiter => limiter && !limiter.check(ip)
      ? json({ error: { code: "rate_limited", message: "rate limit exceeded; retry later", retryable: true } }, 429, { "retry-after": "60" }) : null;
    if (path === "/oauth/register") {
      if (req.method !== "POST") return oauthErr("invalid_request", "POST only", 405, CORS);
      return limited(deps.limiters?.oauthRegister) || await registerClient(req, env, deps, "dcr");
    }
    if (path === "/oauth/authorize") {
      if (req.method === "GET") return limited(deps.limiters?.oauthAuthorize) || await authorizeGet(req, env, deps, url);
      if (req.method === "POST") return limited(deps.limiters?.oauthAuthorize) || await authorizePost(req, env, deps);
      return errorPage("GET or POST only", 405);
    }
    if (path === "/oauth/token") {
      if (req.method !== "POST") return oauthErr("invalid_request", "POST only", 405, CORS);
      return limited(deps.limiters?.oauthToken) || await tokenPost(req, env, deps);
    }
    if (path === "/oauth/revoke") {
      if (req.method !== "POST") return oauthErr("invalid_request", "POST only", 405, CORS);
      return limited(deps.limiters?.oauthToken) || await revokePost(req, env, deps);
    }
    // Admin: operator bearer only.
    const gate = limited(deps.limiters?.oauthAdmin);
    if (gate) return gate;
    const m = /^Bearer[ \t]+(.+)$/i.exec((req.headers.get("authorization") || "").trim());
    if (!m || !timingSafeEqualStr(m[1].trim(), env.OAUTH_OPERATOR_TOKEN)) {
      deps.limiters?.authFail?.record(ip);
      return json({ error: { code: "unauthorized", message: "operator bearer required", retryable: false } }, 401,
        { "www-authenticate": 'Bearer realm="OpenGBiz OAuth admin"' });
    }
    if (path === "/oauth/admin/clients" && req.method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT client_id,client_name,redirect_uris_json,scope,source,disabled_at,last_used_at,created_at FROM gbp_oauth_clients ORDER BY created_at DESC LIMIT 500").all();
      return json({ clients: (results || []).map(r => ({ ...r,
        redirect_hosts: JSON.parse(r.redirect_uris_json || "[]").map(u => { try { return new URL(u).host; } catch { return "?"; } }),
        redirect_uris_json: undefined })) });
    }
    if (path === "/oauth/admin/clients" && req.method === "POST")
      return await registerClient(req, env, deps, "preregistered");
    const disable = path.match(/^\/oauth\/admin\/clients\/([^/]+)\/disable$/);
    if (disable && req.method === "POST") {
      const id = decodeURIComponent(disable[1]);
      const r = await env.DB.prepare("UPDATE gbp_oauth_clients SET disabled_at=COALESCE(disabled_at,?) WHERE client_id=?")
        .bind(iso(deps.now()), id).run();
      if ((r.meta?.changes || 0) !== 1) return json({ error: { code: "unknown_client", message: "unknown client", retryable: false } }, 404);
      const { results } = await env.DB.prepare("SELECT id FROM gbp_oauth_grants WHERE client_id=? AND revoked_at IS NULL").bind(id).all();
      for (const g of results || []) await revokeGrantFamily(env, g.id, "client_disabled", deps.now());
      await auditSafe(deps, "oauth_client_disabled", id);
      return json({ client_id: id, disabled: true, grants_revoked: (results || []).length });
    }
    if (path === "/oauth/admin/grants" && req.method === "GET") {
      const { results } = await env.DB.prepare(
        "SELECT id,client_id,scope,resource,auth_time,expires_at,revoked_at,revoke_reason,last_used_at FROM gbp_oauth_grants ORDER BY created_at DESC LIMIT 500").all();
      return json({ grants: results || [] });
    }
    const revokeGrant = path.match(/^\/oauth\/admin\/grants\/([^/]+)\/revoke$/);
    if (revokeGrant && req.method === "POST") {
      await revokeGrantFamily(env, decodeURIComponent(revokeGrant[1]), "admin", deps.now());
      await auditSafe(deps, "oauth_grant_revoked", decodeURIComponent(revokeGrant[1]));
      return json({ revoked: true });
    }
    if (path === "/oauth/admin/revoke-all" && req.method === "POST") {
      const { results } = await env.DB.prepare("SELECT id FROM gbp_oauth_grants WHERE revoked_at IS NULL").all();
      for (const g of results || []) await revokeGrantFamily(env, g.id, "revoke_all", deps.now());
      await auditSafe(deps, "oauth_revoke_all", `${(results || []).length} grants`);
      return json({ revoked: (results || []).length });
    }
    return json({ error: { code: "not_found", message: "not found", retryable: false } }, 404);
  } catch (e) {
    if (isMigrationError(e)) return migration503();
    if (e instanceof OAuthError) return oauthErr(e.error, e.message, e.status, CORS);
    throw e;
  }
}

// Principal for POST /mcp. Static bearer first (no D1 hit, unchanged lane);
// ogbat_ tokens only when OAuth configured, audience-checked. Returns
// {type, scopes, clientId?} or {error: Response}.
export async function resolveMcpPrincipal(req, env, deps) {
  const h = (req.headers.get("authorization") || "").trim();
  const m = /^Bearer[ \t]+(.+)$/i.exec(h);
  const presented = m ? m[1].trim() : null;
  if (presented && secretConfigured(env.MCP_BEARER_TOKEN) &&
      timingSafeEqualStr(presented, env.MCP_BEARER_TOKEN))
    return { type: "static", scopes: new Set(OAUTH_SCOPES) };
  const challenge = (status, error, scope) => {
    const parts = ['Bearer realm="OpenGBiz"'];
    if (oauthConfigured(env)) {
      parts.push(`resource_metadata="${canonicalIssuer(env)}/.well-known/oauth-protected-resource/mcp"`);
      parts.push(`scope="${scope || "mcp:read mcp:propose"}"`);
    }
    if (error) parts.push(`error="${error}"`);
    return { error: json({ error: { code: status === 403 ? "insufficient_scope" : "unauthorized",
      message: status === 403 ? "insufficient scope; re-authorize with mcp:propose" : "bearer token required",
      retryable: false } }, status, { "www-authenticate": parts.join(", ") }) };
  };
  if (!presented) {
    if (!secretConfigured(env.MCP_BEARER_TOKEN) && !oauthConfigured(env)) return { error: house503() };
    return challenge(401, null);
  }
  if (deps.limiters?.authFail?.exceeded(deps.clientIp(req)))
    return { error: json({ error: { code: "rate_limited", message: "too many failed auth attempts; retry later", retryable: true } }, 429, { "retry-after": "60" }) };
  if (!secretConfigured(env.MCP_BEARER_TOKEN) && !oauthConfigured(env) && !presented.startsWith("ogb1."))
    return { error: house503() };
  if (presented.startsWith("ogb1.")) return { scopedToken: presented }; // handled by scoped-tokens
  if (!presented.startsWith("ogbat_")) {
    deps.limiters?.authFail?.record(deps.clientIp(req));
    return challenge(401, oauthConfigured(env) ? "invalid_token" : null);
  }
  if (!oauthConfigured(env)) return { error: house503() };
  if (new URL(req.url).host !== new URL(canonicalIssuer(env)).host) return challenge(401, "invalid_token");
  let row;
  try {
    row = await env.DB.prepare(`SELECT t.scope,t.resource,t.expires_at,t.revoked_at,t.grant_id,t.client_id,
      g.revoked_at AS grant_revoked_at,g.expires_at AS grant_expires_at,c.disabled_at
      FROM gbp_oauth_access_tokens t JOIN gbp_oauth_grants g ON g.id=t.grant_id
      JOIN gbp_oauth_clients c ON c.client_id=t.client_id WHERE t.token_hash=?`)
      .bind(await sha256Hex(presented)).first();
  } catch (e) { if (isMigrationError(e)) return { error: migration503() }; throw e; }
  const now = deps.now();
  if (!row || row.revoked_at || row.grant_revoked_at || row.disabled_at ||
      Date.parse(row.expires_at) <= now || Date.parse(row.grant_expires_at) <= now ||
      row.resource !== mcpResource(env)) {
    deps.limiters?.authFail?.record(deps.clientIp(req));
    return challenge(401, "invalid_token");
  }
  return { type: "oauth", clientId: row.client_id, grantId: row.grant_id,
    scopes: parseScopeParam(row.scope).scopes, challenge };
}
export const insufficientScope = principal =>
  principal.challenge ? principal.challenge(403, "insufficient_scope")
    : { error: json({ error: { code: "insufficient_scope", message: "insufficient scope", retryable: false } }, 403) };
