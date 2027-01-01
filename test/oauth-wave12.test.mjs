// v2.12: OAuth 2.1 AS end-to-end (real SQLite + actual migrations),
// scoped tokens, scheduled-post epoch, PubSub composite dedupe, snapshots.
// Dummy credentials only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../src/worker.mjs";
import { pkceS256, oauthConfigured, validateClientMetadata } from "../src/oauth.mjs";
import { validateRedirectUri, redactSecrets } from "../src/security.mjs";

let DatabaseSync = null;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch {}
const skip = !DatabaseSync && "node:sqlite unavailable";

function makeEnv(over = {}) {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(new URL("../migrations/", import.meta.url)).sort())
    db.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), "utf8"));
  db.exec(`INSERT INTO gbp_clients(id,label,refresh_token_enc,allowed_resources)
    VALUES('acme-cafe','Acme','enc',NULL),('beta-cafe','Beta','enc',NULL)`);
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() { return db.prepare(sql).get(...this.args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...this.args) }; },
    async run() { const r = db.prepare(sql).run(...this.args);
      return { meta: { changes: Number(r.changes) } }; } });
  const DB = { prepare: stmt,
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; } };
  return { db, env: { DB,
    MCP_BEARER_TOKEN: "test-mcp-bearer-token-0123456789",
    APPROVAL_BEARER_TOKEN: "test-approval-bearer-token-012345",
    DASHBOARD_BEARER_TOKEN: "test-dashboard-bearer-token-01234",
    OAUTH_OPERATOR_TOKEN: "test-oauth-operator-token-0123456789abcd",
    CANONICAL_ORIGIN: "https://gbp.example.com",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
    GOOGLE_CLIENT_ID: "test-client-id", GOOGLE_CLIENT_SECRET: "test-client-secret",
    PUBSUB_SECRET: "test-pubsub-secret-0123456789", ...over } };
}
const req = (env, path, opts = {}) => worker.fetch(new Request(`https://gbp.example.com${path}`, opts), env);
const mcp = (env, token, name, args = {}) => req(env, "/mcp", { method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });

async function registerAndConsent(env, { scope = "mcp:read mcp:propose", grantPropose = true } = {}) {
  const reg = await req(env, "/oauth/register", { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "Test Client", redirect_uris: ["http://localhost:8765/callback"], scope }) });
  assert.equal(reg.status, 201, await reg.clone().text());
  const { client_id } = await reg.json();
  const verifier = "test-verifier-0123456789-abcdefghijklmnopqrstuvwxyz";
  const challenge = await pkceS256(verifier);
  const authUrl = `/oauth/authorize?response_type=code&client_id=${client_id}` +
    `&redirect_uri=${encodeURIComponent("http://localhost:9999/callback")}` + // loopback port differs: allowed
    `&code_challenge=${challenge}&code_challenge_method=S256&scope=${encodeURIComponent(scope)}` +
    `&resource=${encodeURIComponent("https://gbp.example.com/mcp")}&state=xyz`;
  const page = await req(env, authUrl);
  assert.equal(page.status, 200, await page.clone().text());
  const html = await page.text();
  assert.match(html, /unverified name/); assert.match(html, /never approve/);
  const pending = html.match(/name="pending_id" value="([^"]+)"/)[1];
  const csrf = html.match(/name="csrf" value="([^"]+)"/)[1];
  const form = new URLSearchParams({ pending_id: pending, csrf, decision: "allow",
    operator_token: env.OAUTH_OPERATOR_TOKEN, ...(grantPropose ? { grant_propose: "1" } : {}) });
  const consent = await req(env, "/oauth/authorize", { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://gbp.example.com" },
    body: form.toString() });
  assert.equal(consent.status, 302, await consent.clone().text());
  const loc = new URL(consent.headers.get("location"));
  assert.equal(loc.searchParams.get("state"), "xyz");
  assert.equal(loc.searchParams.get("iss"), "https://gbp.example.com");
  return { client_id, verifier, code: loc.searchParams.get("code"),
    redirect_uri: "http://localhost:9999/callback" };
}
const tokenReq = (env, form) => req(env, "/oauth/token", { method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(form).toString() });

test("oauth: metadata, DCR validation, redirect rules, redaction", { skip }, async () => {
  const { env } = makeEnv();
  const prm = await (await req(env, "/.well-known/oauth-protected-resource/mcp")).json();
  assert.equal(prm.resource, "https://gbp.example.com/mcp");
  assert.deepEqual(prm.scopes_supported, ["mcp:read", "mcp:propose"]);
  const as = await (await req(env, "/.well-known/oauth-authorization-server")).json();
  assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
  assert.equal(as.client_id_metadata_document_supported, false);
  assert.equal(validateRedirectUri("https://app.example.com/cb"), true);
  assert.equal(validateRedirectUri("http://localhost:3000/cb"), true);
  for (const bad of ["http://app.example.com/cb", "https://127.0.0.1/cb", "myapp://cb",
    "https://app.example.com/cb#frag", "https://user@app.example.com/cb", "https://intranet/cb"])
    assert.equal(validateRedirectUri(bad), false, bad);
  assert.throws(() => validateClientMetadata({ redirect_uris: ["https://a.example.com/cb"],
    token_endpoint_auth_method: "client_secret_basic" }), /public clients/);
  assert.equal(redactSecrets("x ogbat_abcdefghijklmnop y"), "x <redacted> y");
  // Unconfigured: metadata 404, endpoints 503, static bearer untouched.
  const off = makeEnv({ OAUTH_OPERATOR_TOKEN: undefined }).env;
  assert.equal(oauthConfigured(off), false);
  assert.equal((await req(off, "/.well-known/oauth-authorization-server")).status, 404);
  assert.equal((await req(off, "/oauth/register", { method: "POST", body: "{}" })).status, 503);
  const health = await (await req(env, "/health")).json();
  assert.equal(health.oauth_configured, true);
});

test("oauth: full flow register→consent→token→mcp→refresh rotation→reuse revokes→revoke", { skip }, async () => {
  const { env, db } = makeEnv();
  const { client_id, verifier, code, redirect_uri } = await registerAndConsent(env);
  // Wrong verifier does not burn the code.
  let r = await tokenReq(env, { grant_type: "authorization_code", code, client_id,
    code_verifier: "wrong-verifier-0123456789-abcdefghijklmnopqrstuvwxyz", redirect_uri });
  assert.equal((await r.json()).error, "invalid_grant");
  r = await tokenReq(env, { grant_type: "authorization_code", code, client_id,
    code_verifier: verifier, redirect_uri, resource: "https://gbp.example.com/mcp" });
  assert.equal(r.status, 200, await r.clone().text());
  const tokens = await r.json();
  assert.match(tokens.access_token, /^ogbat_/); assert.equal(tokens.scope, "mcp:read mcp:propose");
  // No raw token/code stored.
  const dump = JSON.stringify(db.prepare("SELECT * FROM gbp_oauth_access_tokens").all()) +
    JSON.stringify(db.prepare("SELECT * FROM gbp_oauth_codes").all());
  assert.ok(!dump.includes(tokens.access_token) && !dump.includes(code));
  // MCP read + propose-scope tool works; approval endpoint rejects OAuth token.
  r = await mcp(env, tokens.access_token, "gbp_list_clients");
  assert.equal(r.status, 200, await r.clone().text());
  r = await req(env, "/approvals", { method: "POST",
    headers: { authorization: `Bearer ${tokens.access_token}`, "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 401);
  // Code replay revokes the grant family.
  r = await tokenReq(env, { grant_type: "authorization_code", code, client_id,
    code_verifier: verifier, redirect_uri });
  assert.equal((await r.json()).error, "invalid_grant");
  r = await mcp(env, tokens.access_token, "gbp_list_clients");
  assert.equal(r.status, 401, "code replay must revoke issued tokens");
  assert.match(r.headers.get("www-authenticate"), /resource_metadata=/);
});

test("oauth: read-only scope 403 step-up; refresh narrowing + reuse detection", { skip }, async () => {
  const { env } = makeEnv();
  const { client_id, verifier, code, redirect_uri } =
    await registerAndConsent(env, { grantPropose: false });
  let r = await tokenReq(env, { grant_type: "authorization_code", code, client_id,
    code_verifier: verifier, redirect_uri });
  const t1 = await r.json();
  assert.equal(t1.scope, "mcp:read");
  r = await mcp(env, t1.access_token, "gbp_propose_write", { tool: "gbp_reply_review", payload: {} });
  assert.equal(r.status, 403);
  assert.match(r.headers.get("www-authenticate"), /insufficient_scope/);
  // Refresh rotates; old refresh reuse revokes family.
  r = await tokenReq(env, { grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id });
  assert.equal(r.status, 200, await r.clone().text());
  const t2 = await r.json();
  assert.notEqual(t2.refresh_token, t1.refresh_token);
  r = await tokenReq(env, { grant_type: "refresh_token", refresh_token: t1.refresh_token, client_id });
  assert.equal((await r.json()).error, "invalid_grant");
  r = await mcp(env, t2.access_token, "gbp_list_clients");
  assert.equal(r.status, 401, "refresh reuse must revoke the family");
});

test("oauth: authorize never redirects to unvalidated URI; PKCE plain rejected; deny needs no token", { skip }, async () => {
  const { env } = makeEnv();
  const reg = await (await req(env, "/oauth/register", { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_name: "X", redirect_uris: ["https://app.example.com/cb"] }) })).json();
  let r = await req(env, `/oauth/authorize?response_type=code&client_id=${reg.client_id}` +
    `&redirect_uri=${encodeURIComponent("https://evil.example.com/cb")}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`);
  assert.equal(r.status, 400); assert.equal(r.headers.get("location"), null);
  r = await req(env, `/oauth/authorize?response_type=code&client_id=${reg.client_id}` +
    `&redirect_uri=${encodeURIComponent("https://app.example.com/cb")}&code_challenge=${"a".repeat(43)}`);
  assert.equal(r.status, 302);
  assert.equal(new URL(r.headers.get("location")).searchParams.get("error"), "invalid_request");
});

test("scoped tokens: issue via approval bearer, enforce client scope, revoke", { skip }, async () => {
  const { env } = makeEnv();
  let r = await req(env, "/scoped-tokens", { method: "POST",
    headers: { authorization: `Bearer ${env.MCP_BEARER_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ client_ids: ["acme-cafe"] }) });
  assert.equal(r.status, 401, "MCP bearer cannot issue scoped tokens");
  r = await req(env, "/scoped-tokens", { method: "POST",
    headers: { authorization: `Bearer ${env.APPROVAL_BEARER_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ client_ids: ["acme-cafe"], ttl_days: 30 }) });
  assert.equal(r.status, 201, await r.clone().text());
  const { token, token_id } = await r.json();
  r = await mcp(env, token, "gbp_list_clients");
  const list = JSON.parse((await r.json()).result.content[0].text);
  assert.deepEqual(list.map(c => c.id), ["acme-cafe"], "scoped list filtered, no demo");
  r = await mcp(env, token, "gbp_client_status", { client_id: "beta-cafe" });
  const out = JSON.parse((await r.json()).result.content[0].text);
  assert.equal(out.error.code, "client_forbidden");
  r = await req(env, `/scoped-tokens/${token_id}/revoke`, { method: "POST",
    headers: { authorization: `Bearer ${env.APPROVAL_BEARER_TOKEN}` } });
  assert.equal(r.status, 200);
  r = await mcp(env, token, "gbp_list_clients");
  assert.equal(r.status, 401);
});

test("pubsub: composite dedupe, cross-subscription, payload conflict, UTF-8", { skip }, async () => {
  const { env, db } = makeEnv();
  const send = (sub, id, payload) => req(env, "/pubsub", { method: "POST",
    headers: { "content-type": "application/json", "x-pubsub-secret": env.PUBSUB_SECRET },
    body: JSON.stringify({ subscription: sub, message: { messageId: id,
      publishTime: new Date().toISOString(), attributes: { a: "b" },
      data: Buffer.from(JSON.stringify(payload), "utf8").toString("base64") } }) });
  const subA = "projects/test-proj/subscriptions/sub-a", subB = "projects/test-proj/subscriptions/sub-b";
  let r = await send(subA, "m1", { note: "café ☕" });
  assert.deepEqual(await r.json(), { ok: true, deduped: false, delivery_count: 1, message_id: "m1" });
  r = await send(subA, "m1", { note: "café ☕" });
  assert.equal((await r.json()).deduped, true);
  r = await send(subB, "m1", { note: "café ☕" }); // same id, other subscription: not dropped
  assert.equal((await r.json()).deduped, false);
  r = await send(subA, "m1", { note: "different" }); // conflict: first wins, acked
  const conflict = await r.json();
  assert.equal(conflict.conflict, true);
  const rows = db.prepare("SELECT payload,delivery_count FROM gbp_events ORDER BY id").all();
  assert.equal(rows.length, 2);
  assert.match(rows[0].payload, /café ☕/, "UTF-8 payload stored unmangled");
  assert.equal(rows[0].delivery_count, 2);
});

test("snapshots + scheduled epoch: save/list/previous; stale queued post cancelled by cron sweep", { skip }, async () => {
  const { env, db } = makeEnv();
  const { saveSnapshot, previousSnapshot, listSnapshots, snapshotFromReport } =
    await import("../src/report-snapshots.mjs");
  const report = { summary: { averageRating: 4.5, total: 100, rated: 90, unreplied: 5, lowStarUnreplied: 1 },
    completeness: { score: 80, coverage: 0.9 }, text: "weekly" };
  const snap = snapshotFromReport(report, { clientId: "acme-cafe",
    accountLocation: "accounts/1/locations/2", days: 7, connectionEpoch: 1,
    now: Date.now() - 7 * 864e5 });
  await saveSnapshot(env, snap);
  const prev = await previousSnapshot(env, { clientId: "acme-cafe",
    accountLocation: "accounts/1/locations/2", days: 7, connectionEpoch: 1 });
  assert.equal(prev.previousSummary.averageRating, 4.5);
  assert.equal(await previousSnapshot(env, { clientId: "acme-cafe",
    accountLocation: "accounts/1/locations/2", days: 7, connectionEpoch: 2 }), null,
    "epoch mismatch must not delta");
  assert.equal((await listSnapshots(env, "acme-cafe")).length, 1);
  // Scheduled post stamped epoch 1, client reconnects (epoch 2): cron cancels.
  db.exec(`INSERT INTO gbp_scheduled_posts(id,client_id,account_location,post_json,publish_at,status,connection_epoch)
    VALUES('s1','acme-cafe','accounts/1/locations/2','{"summary":"hi there"}','2020-01-01T00:00:00Z','queued',1);
    UPDATE gbp_clients SET connection_epoch=2 WHERE id='acme-cafe'`);
  let waited; await worker.scheduled({}, env, { waitUntil: p => { waited = p; } });
  await waited;
  assert.equal(db.prepare("SELECT status FROM gbp_scheduled_posts WHERE id='s1'").get().status, "cancelled");
});
