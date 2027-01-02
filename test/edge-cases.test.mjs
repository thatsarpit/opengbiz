// Edge-case expansion: approvals, guardrails, pagination, demo read-only,
// scheduler, audit boundaries, report period math, voice/language, error
// shapes, auth failures. All credentials below are dummy test values.
import { test } from "node:test"; import assert from "node:assert";
import { makeClient, refreshAccessToken, summarizeReviews, compactReview, replyGuardrails, GbpError } from "../src/gbp.mjs";
import { draftReply, bulkDrafts, detectLanguage } from "../src/templates.mjs";
import { profileAudit } from "../src/audit-profile.mjs";
import { weeklyReport } from "../src/report.mjs";
import { validateScheduledPost, duePosts, runScheduler } from "../src/scheduler.mjs";
import { onboardingStatus, tokenAlerts, validateMedia } from "../src/onboarding.mjs";
import { competitorSnapshot } from "../src/competitor.mjs";
import { dashboardHtml, docsHtml, openApiJson } from "../src/pages.mjs";
import worker, { TOOLS, callTool } from "../src/worker.mjs";

// In-memory D1 stub honouring the SQL semantics the worker relies on
// (revoked filter, conditional approval consume, cancel-only-queued, LIMIT).
function fakeDb() {
  const tables = { clients: [], approvals: [], audit: [], scheduled: [], voice: [], events: [], nonces: [] };
  const stmt = (sql) => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      if (/SELECT connection_epoch, revoked FROM gbp_clients/.test(sql)) {
        const c = tables.clients.find(x => x.id === this.args[0]);
        return c ? { connection_epoch: c.connection_epoch ?? 1, revoked: c.revoked } : null; }
      if (/FROM gbp_clients WHERE id=\? AND revoked=0/.test(sql)) return tables.clients.find(c => c.id === this.args[0] && !c.revoked) || null;
      if (/FROM gbp_clients WHERE id=\?/.test(sql)) return tables.clients.find(c => c.id === this.args[0]) || null;
      if (/FROM gbp_approvals/.test(sql)) return tables.approvals.find(x => x.id === this.args[0]) || null;
      if (/FROM gbp_connect_nonces/.test(sql))
        return tables.nonces.find(n => n.nonce_hash === this.args[0] && n.client_id === this.args[1] &&
          !n.used && n.expires_at > this.args[2]) || null;
      if (/FROM gbp_client_voice/.test(sql)) return tables.voice.find(v => v.client_id === this.args[0]) || null;
      return null; },
    async all() {
      if (/FROM gbp_clients/.test(sql))
        return { results: /revoked=0/.test(sql) ? tables.clients.filter(c => !c.revoked) : tables.clients };
      if (/FROM gbp_scheduled_posts/.test(sql) && /status='publishing'/.test(sql)) {
        let rows = tables.scheduled.filter(s => (s.status === "queued" && s.publish_at <= this.args[0]) ||
            (s.status === "publishing" && s.claimed_at && s.claimed_at < this.args[1]))
          .sort((a, b) => a.publish_at.localeCompare(b.publish_at));
        if (/LIMIT 20/.test(sql)) rows = rows.slice(0, 20);
        return { results: rows }; }
      if (/FROM gbp_scheduled_posts/.test(sql))
        return { results: tables.scheduled.filter(s => s.client_id === this.args[0] && (!this.args[1] || s.status === this.args[1])) };
      return { results: [] }; },
    async run() {
      if (/INSERT INTO gbp_audit_log/.test(sql)) tables.audit.push(this.args);
      else if (/INSERT INTO gbp_approvals/.test(sql)) tables.approvals.push({ id: this.args[0], payload_hash: this.args[1], expires_at: this.args[2], client_id: this.args[3] ?? null, connection_epoch: this.args[4] ?? null, used: 0 });
      else if (/UPDATE gbp_approvals SET used=1/.test(sql)) {
        const r = tables.approvals.find(x => x.id === this.args[0] && !x.used &&
          x.payload_hash === this.args[1] && x.expires_at > this.args[2]);
        if (r) r.used = 1; return { meta: { changes: r ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_connect_nonces/.test(sql))
        tables.nonces.push({ nonce_hash: this.args[0], client_id: this.args[1], expires_at: this.args[2], used: 0 });
      else if (/UPDATE gbp_connect_nonces SET used=1 WHERE client_id/.test(sql)) {
        let n=0; for (const x of tables.nonces) if (x.client_id===this.args[0] && !x.used){x.used=1;n++;}
        return { meta:{changes:n} }; }
      else if (/UPDATE gbp_connect_nonces SET used=1/.test(sql)) {
        const r = tables.nonces.find(x => x.nonce_hash === this.args[0] && x.client_id === this.args[1] &&
          !x.used && x.expires_at > this.args[2]);
        if (r) r.used = 1; return { meta: { changes: r ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_scheduled_posts/.test(sql))
        tables.scheduled.push({ id: this.args[0], client_id: this.args[1], account_location: this.args[2], post_json: this.args[3], publish_at: this.args[4], status: "queued" });
      else if (/UPDATE gbp_scheduled_posts SET status='cancelled'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[0] && s.client_id === this.args[1] && s.status === "queued");
        if (r) r.status = "cancelled"; return { meta: { changes: r ? 1 : 0 } }; }
      else if (/UPDATE gbp_scheduled_posts SET status='publishing'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[1] &&
          (s.status === "queued" || (s.status === "publishing" && s.claimed_at < this.args[2])));
        if (r) { r.status = "publishing"; r.claimed_at = this.args[0]; }
        return { meta: { changes: r ? 1 : 0 } }; }
      else if (/UPDATE gbp_scheduled_posts SET status='published'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[1]); if (r) r.status = "published"; }
      else if (/UPDATE gbp_scheduled_posts SET status='queued'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[3]);
        if (r) { r.status = "queued"; r.publish_at = this.args[0]; r.attempts = this.args[1]; } }
      else if (/UPDATE gbp_scheduled_posts SET status='failed'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[2]);
        if (r) { r.status = "failed"; r.attempts = this.args[0]; } }
      else if (/INSERT INTO gbp_client_voice/.test(sql)) {
        const v = { client_id: this.args[0], tone: this.args[1], language: this.args[2], signoff: this.args[3], business_name: this.args[4] };
        tables.voice = tables.voice.filter(x => x.client_id !== v.client_id); tables.voice.push(v); }
      else if (/INSERT INTO gbp_clients/.test(sql)) {
        tables.clients = tables.clients.filter(c => c.id !== this.args[0]);
        tables.clients.push({ id: this.args[0], label: this.args[1], refresh_token_enc: this.args[2], google_email: this.args[3] ?? null, revoked: 0,
          created_at: new Date().toISOString().slice(0, 19).replace("T", " ") }); }
      else if (/INSERT INTO gbp_events/.test(sql)) tables.events.push(this.args);
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const env = (over = {}) => ({ DB: fakeDb(), MCP_BEARER_TOKEN: "test-mcp-bearer-token",
  APPROVAL_BEARER_TOKEN: "test-approval-bearer-token", PUBSUB_SECRET: "test-pubsub-secret-value",
  GOOGLE_APP_STATUS: "testing",
  GOOGLE_CLIENT_ID: "test-client-id", GOOGLE_CLIENT_SECRET: "test-client-secret",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ...over });
const AUTH = { authorization: "Bearer test-mcp-bearer-token", "content-type": "application/json" };
const APPROVAL_AUTH = { authorization: "Bearer test-approval-bearer-token", "content-type": "application/json" };
let ipSeq = 0;
const freshIp = () => ({ "cf-connecting-ip": `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` });
async function approve(e, tool, payload) {
  const r = await worker.fetch(new Request("https://x/approvals", { method: "POST",
    headers: { ...APPROVAL_AUTH, ...freshIp() },
    body: JSON.stringify({ tool, payload }) }), e);
  assert.equal(r.status, 200, `approval create for ${tool}`);
  return (await r.json()).approval_id;
}
async function rejectsCode(fn, code) {
  try { await fn(); } catch (err) { assert.equal(err.code, code, `expected code ${code}, got ${err.code}: ${err.message}`); return err; }
  assert.fail(`expected rejection with code ${code}`);
}
// Seed a real (non-demo) client through the signed connect-link + OAuth
// callback flow with stubbed Google.
async function connectState(e, id = "c1") {
  const r = await worker.fetch(new Request("https://x/connect-link", { method: "POST",
    headers: { ...APPROVAL_AUTH, ...freshIp() },
    body: JSON.stringify({ client_id: id, label: "Client One", reconnect: true, expected_email: "owner@example.com" }) }), e);
  assert.equal(r.status, 200);
  return new URL((await r.json()).connect_url).searchParams.get("state");
}
async function seedClient(e, id = "c1") {
  const state = await connectState(e, id);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u) => String(u).includes("userinfo") ? { ok: true, status: 200, json: async () => ({ email: "owner@example.com", email_verified: true }) } : { ok: true, status: 200, json: async () => ({ refresh_token: "test-refresh-token", access_token: "at" }) };
  try {
    const r = await worker.fetch(new Request(`https://x/oauth/callback?code=test-code&state=${encodeURIComponent(state)}`), e);
    assert.equal(r.status, 200);
    assert.doesNotMatch(await r.text(), /test-refresh-token/); // token never echoed
  } finally { globalThis.fetch = realFetch; }
  assert.ok(e.DB.tables.clients.find(c => c.id === id).refresh_token_enc);
  assert.doesNotMatch(e.DB.tables.clients.find(c => c.id === id).refresh_token_enc, /test-refresh-token/); // stored encrypted
}
// Stub Google token refresh + one API handler; returns captured API calls.
function stubGoogle(handler) {
  const realFetch = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, opt = {}) => {
    if (String(url).includes("oauth2.googleapis.com"))
      return { ok: true, status: 200, json: async () => ({ access_token: "test-access-token" }) };
    calls.push({ url: String(url), method: opt.method, body: opt.body });
    const out = handler(String(url), opt);
    return { ok: out.status < 400, status: out.status, text: async () => JSON.stringify(out.body) };
  };
  return { calls, restore: () => { globalThis.fetch = realFetch; } };
}
const REPLY = { client_id: "c1", account_location: "accounts/1/locations/2", review_id: "r1", comment: "Thank you!" };

// ---------- guardrails ----------
test("guardrails: link variants blocked, plain text clean", () => {
  for (const s of ["see https://example.com", "see http://x.co/a", "visit www.example.com",
      "visit example.com today", "go to bit.ly/abc123", "mail us at hi@example.com", "HTTPS://EXAMPLE.COM"])
    assert.ok(replyGuardrails(s).length, s);
  assert.deepEqual(replyGuardrails("Thank you! Come again soon. We open at nine."), []);
  assert.deepEqual(replyGuardrails(""), []); assert.deepEqual(replyGuardrails(), []);
});
test("guardrails: phone variants blocked, dates/times not flagged", () => {
  for (const s of ["call 9876543210", "call 98765 43210", "call +91 98765 43210",
      "call +91-98765-43210", "call (98765) 43210", "ring 080-4112-3456"])
    assert.ok(replyGuardrails(s).includes("phone"), s);
  assert.ok(!replyGuardrails("We reopen on 2027-01-01, see you then").includes("phone"));
  assert.deepEqual(replyGuardrails("Waited 25 minutes, sorry about that"), []);
});
test("guardrails: offer/hashtag variants blocked", () => {
  for (const s of ["50% off today", "50 % off today", "get % off", "50%off", "big discount",
      "discounts for everyone", "use this coupon", "coupons inside", "free offer inside", "DISCOUNT"])
    assert.ok(replyGuardrails(s).includes("offer"), s);
  assert.ok(replyGuardrails("#bestcafe in town").includes("hashtag"));
  assert.deepEqual(replyGuardrails("Free parking outside, see you soon"), []); // 'free' alone is not an offer
});

// ---------- approval lifecycle ----------
test("approval: happy path consumes once, reuse blocked, one Google write", async () => {
  const e = env(); await seedClient(e);
  const approval_id = await approve(e, "gbp_reply_review", REPLY);
  const g = stubGoogle((url, opt) => opt.method === "GET"
    ? { status: 200, body: { name: "accounts/1/locations/2/reviews/r1" } }
    : { status: 200, body: { comment: "Thank you!" } });
  try {
    const out = await callTool(e, "gbp_reply_review", { ...REPLY, approval_id });
    assert.equal(out.comment, "Thank you!");
    // One best-effort pre-read (first-reply stamp gate) + exactly one write.
    assert.deepEqual(g.calls.map(c => c.method), ["GET", "PUT"]);
    // Draft migration 0014 unapplied here: stamp reports migration_required
    // and the posted reply still succeeds — stamping never blocks a post.
    assert.equal(out.first_reply_stamp.stamped, false);
    assert.ok(["migration_required", "unavailable"]
      .includes(out.first_reply_stamp.reason));
    assert.equal(e.DB.tables.approvals[0].used, 1);
    await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, approval_id }), "approval_invalid");
    assert.equal(g.calls.length, 2); // reuse never reached Google
  } finally { g.restore(); }
});
test("approval: tampered payload blocked and approval stays usable for exact payload", async () => {
  const e = env(); await seedClient(e);
  const approval_id = await approve(e, "gbp_reply_review", REPLY);
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, comment: "Different text", approval_id }), "approval_invalid");
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, review_id: "r2", approval_id }), "approval_invalid");
  assert.equal(e.DB.tables.approvals[0].used, 0);
  const g = stubGoogle(() => ({ status: 200, body: { comment: "Thank you!" } }));
  try { await callTool(e, "gbp_reply_review", { ...REPLY, approval_id }); } finally { g.restore(); }
});
test("approval: payload key order does not matter, tool mismatch does", async () => {
  const e = env(); await seedClient(e);
  const reordered = { comment: REPLY.comment, review_id: REPLY.review_id, account_location: REPLY.account_location, client_id: REPLY.client_id };
  const approval_id = await approve(e, "gbp_reply_review", REPLY);
  const g = stubGoogle(() => ({ status: 200, body: { comment: "Thank you!" } }));
  try { await callTool(e, "gbp_reply_review", { ...reordered, approval_id }); } finally { g.restore(); }
  const other = await approve(e, "gbp_create_post", { client_id: "c1", account_location: REPLY.account_location, post: { summary: "Hi there" } });
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, approval_id: other }), "approval_invalid");
});
test("approval: expired, pre-used, unknown and missing approvals blocked with codes", async () => {
  const e = env(); await seedClient(e);
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY }), "approval_required");
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, approval_id: "nope" }), "approval_invalid");
  const expired = await approve(e, "gbp_reply_review", REPLY);
  e.DB.tables.approvals.find(a => a.id === expired).expires_at = new Date(Date.now() - 1000).toISOString();
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, approval_id: expired }), "approval_invalid");
  const used = await approve(e, "gbp_reply_review", REPLY);
  e.DB.tables.approvals.find(a => a.id === used).used = 1;
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...REPLY, approval_id: used }), "approval_invalid");
});
test("approval: guardrail/demo/invalid-schedule rejected at mint and at execution", async () => {
  const e = env(); await seedClient(e);
  const mint = async (tool, payload) => (await worker.fetch(new Request("https://x/approvals",
    { method: "POST", headers: { ...APPROVAL_AUTH, ...freshIp() }, body: JSON.stringify({ tool, payload }) }), e)).status;
  const bad = { ...REPLY, comment: "see www.example.com" };
  assert.equal(await mint("gbp_reply_review", bad), 400, "guardrail payload cannot mint");
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...bad, approval_id: "x" }), "guardrail_block");
  const demoPayload = { ...REPLY, client_id: "demo" };
  assert.equal(await mint("gbp_reply_review", demoPayload), 400, "demo/ghost payload cannot mint");
  await rejectsCode(() => callTool(e, "gbp_reply_review", { ...demoPayload, approval_id: "x" }), "demo_read_only");
  const sched = { client_id: "c1", account_location: REPLY.account_location, post: { summary: "Hi there" },
    publish_at: new Date(Date.now() - 864e5).toISOString() };
  assert.equal(await mint("gbp_schedule_post", sched), 400);
  await rejectsCode(() => callTool(e, "gbp_schedule_post", { ...sched, approval_id: "x" }), "invalid_scheduled_post");
  assert.equal(e.DB.tables.approvals.length, 0, "no approval minted for invalid payloads");
});
test("approval creation: validates tool/payload, sets ~15min expiry", async () => {
  const e = env(); await seedClient(e);
  for (const body of [{}, { tool: "gbp_reply_review" }, { payload: {} },
      { tool: "gbp_list_reviews", payload: {} }, { tool: "nope", payload: {} },
      { tool: "gbp_reply_review", payload: "text" }]) {
    const r = await worker.fetch(new Request("https://x/approvals", { method: "POST", headers: APPROVAL_AUTH, body: JSON.stringify(body) }), e);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal((await r.json()).error.code, "invalid_argument");
  }
  const before = Date.now();
  await approve(e, "gbp_reply_review", REPLY);
  const exp = Date.parse(e.DB.tables.approvals[0].expires_at);
  assert.ok(exp >= before + 14 * 60e3 && exp <= Date.now() + 16 * 60e3);
});

// ---------- auth + error shapes ----------
test("auth: missing/wrong/malformed bearer rejected on /mcp and /approvals", async () => {
  const e = env();
  for (const headers of [{}, { authorization: "Bearer wrong-token-value" }, { authorization: "test-mcp-bearer-token" },
      { authorization: "Bearer" }]) {
    for (const path of ["/mcp", "/approvals", "/unknown-path"]) {
      const r = await worker.fetch(new Request(`https://x${path}`, { method: "POST", headers, body: "{}" }), e);
      assert.equal(r.status, 401, `${path} ${JSON.stringify(headers)}`);
      const j = await r.json();
      assert.deepEqual(Object.keys(j.error).sort(), ["code", "message", "retryable"]);
      assert.equal(j.error.code, "unauthorized"); assert.equal(j.error.retryable, false);
    }
  }
});
test("auth: unset/short bearer secret fails closed (503), tokens are not interchangeable", async () => {
  for (const over of [{ MCP_BEARER_TOKEN: undefined }, { MCP_BEARER_TOKEN: "short" }]) {
    const r = await worker.fetch(new Request("https://x/mcp", { method: "POST",
      headers: { authorization: "Bearer undefined" }, body: "{}" }), env(over));
    assert.equal(r.status, 503);
    assert.equal((await r.json()).error.code, "server_misconfigured");
  }
  const e = env();
  // MCP bearer cannot mint approvals; approval bearer cannot call MCP.
  let r = await worker.fetch(new Request("https://x/approvals", { method: "POST", headers: AUTH,
    body: JSON.stringify({ tool: "gbp_reply_review", payload: REPLY }) }), e);
  assert.equal(r.status, 401);
  r = await worker.fetch(new Request("https://x/mcp", { method: "POST", headers: APPROVAL_AUTH, body: "{}" }), e);
  assert.equal(r.status, 401);
  assert.equal(e.DB.tables.approvals.length, 0);
});
test("auth: public pages open, authed unknown path lists endpoints", async () => {
  const e = env();
  for (const path of ["/health", "/demo", "/dashboard", "/docs", "/openapi.json", "/privacy", "/terms", "/robots.txt", "/sitemap.xml"]) {
    const r = await worker.fetch(new Request(`https://x${path}`), e);
    assert.equal(r.status, 200, path);
  }
  const demo = await (await worker.fetch(new Request("https://x/demo"), e)).json();
  assert.equal(demo.demo, true); assert.doesNotMatch(JSON.stringify(demo), /whatsapp/i);
  const r = await worker.fetch(new Request("https://x/whatever", { headers: AUTH }), e);
  assert.equal(r.status, 200); assert.ok((await r.json()).endpoints.includes("/mcp"));
});
const mcp = async (e, body, headers = AUTH) => {
  const r = await worker.fetch(new Request("https://x/mcp", { method: "POST", headers,
    body: typeof body === "string" ? body : JSON.stringify(body) }), e);
  return { status: r.status, json: await r.json() };
};
test("mcp: initialize/tools-list/unknown-method/parse-error shapes", async () => {
  const e = env();
  const init = await mcp(e, { jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(init.json.result.serverInfo.name, "OpenGBiz");
  const list = await mcp(e, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.equal(list.json.result.tools.length, TOOLS.length);
  for (const t of list.json.result.tools) {
    assert.ok(t.name && t.description && t.inputSchema.type === "object", t.name);
    assert.ok(!("page_token" in t.inputSchema.properties), `${t.name} must not advertise unimplemented page_token`);
  }
  const unknown = await mcp(e, { jsonrpc: "2.0", id: 3, method: "nope" });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.json.error.code, -32601);
  const parse = await mcp(e, "{not json");
  assert.equal(parse.status, 400);
  assert.equal(parse.json.error.code, -32700);
  const noParams = await mcp(e, { jsonrpc: "2.0", id: 4, method: "tools/call" });
  assert.equal(noParams.json.error.code, -32602);
  const badTool = await mcp(e, { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } });
  assert.equal(badTool.json.error.code, -32602);
});
test("mcp: tool success + structured tool errors (code/message/retryable)", async () => {
  const e = env();
  e.DB.tables.clients.push({ id: "c1", label: "Client", revoked: 0 });
  const ok = await mcp(e, { jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "gbp_list_reviews", arguments: { client_id: "demo", summary_only: true } } });
  assert.equal(ok.json.result.isError, undefined);
  assert.equal(JSON.parse(ok.json.result.content[0].text).summary.total, 7);
  const bad = await mcp(e, { jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "gbp_reply_review", arguments: { client_id: "c1", account_location: "accounts/1/locations/2", review_id: "r1", comment: "call 9876543210" } } });
  assert.equal(bad.json.result.isError, true);
  assert.deepEqual(Object.keys(bad.json.result.structuredContent.error).sort(), ["code", "message", "retryable"]);
  assert.equal(bad.json.result.structuredContent.error.code, "guardrail_block");
  assert.equal(bad.json.result.structuredContent.error.retryable, false);
});
test("mcp: Google 429/500 map to retryable google_<status>, 403 not retryable", async () => {
  for (const [status, retryable] of [[429, true], [500, true], [403, false]]) {
    const e = env(); await seedClient(e);
    const g = stubGoogle(() => ({ status, body: { error: { message: "boom" } } }));
    try {
      const r = await mcp(e, { jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "gbp_list_accounts", arguments: { client_id: "c1" } } });
      assert.equal(r.json.result.structuredContent.error.code, `google_${status}`);
      assert.equal(r.json.result.structuredContent.error.retryable, retryable);
    } finally { g.restore(); }
  }
});
test("worker: malformed bodies on /approvals, /pubsub, oauth callback are 400 not throws", async () => {
  const e = env();
  let r = await worker.fetch(new Request("https://x/approvals", { method: "POST", headers: APPROVAL_AUTH, body: "{bad" }), e);
  assert.equal(r.status, 400); assert.equal((await r.json()).error.code, "invalid_json");
  const PS = { "x-pubsub-secret": "test-pubsub-secret-value" };
  r = await worker.fetch(new Request("https://x/pubsub", { method: "POST", headers: PS, body: "{bad" }), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(new Request("https://x/pubsub", { method: "POST", headers: PS,
    body: JSON.stringify({ message: { data: "!!!not-base64!!!" } }) }), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(new Request("https://x/pubsub", { method: "POST",
    body: JSON.stringify({ message: { data: btoa('{"review":"new"}') } }) }), e);
  assert.equal(r.status, 401); // no pubsub secret
  r = await worker.fetch(new Request("https://x/pubsub", { method: "POST", headers: PS,
    body: JSON.stringify({ message: { data: btoa('{"review":"new"}') } }) }), e);
  assert.equal(r.status, 200); assert.equal(e.DB.tables.events.length, 1);
  r = await worker.fetch(new Request("https://x/oauth/callback"), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(new Request("https://x/connect?client_id=c1&label=X"), e);
  assert.equal(r.status, 400); // unsigned connect links are rejected
});
test("oauth: signed connect redirect carries scope/offline/consent; replay + no-refresh-token are 400", async () => {
  const e = env();
  const state = await connectState(e, "c9");
  const r = await worker.fetch(new Request(`https://x/connect?state=${encodeURIComponent(state)}`), e);
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get("location"));
  assert.equal(loc.searchParams.get("scope"), "https://www.googleapis.com/auth/business.manage openid email"); // email-bound link
  assert.equal(loc.searchParams.get("access_type"), "offline");
  assert.equal(loc.searchParams.get("prompt"), "consent");
  assert.equal(loc.searchParams.get("state"), state);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) });
  try {
    const cb = await worker.fetch(new Request(`https://x/oauth/callback?code=x&state=${encodeURIComponent(state)}`), e);
    assert.equal(cb.status, 400);
    assert.equal((await cb.json()).error.code, "oauth_exchange_failed");
    assert.equal(e.DB.tables.clients.length, 0);
  } finally { globalThis.fetch = realFetch; }
  // Successful connect consumes the nonce: replaying the same state fails.
  await seedClient(e, "c9"); // fresh link for c9
  const state2 = await connectState(e, "c9");
  globalThis.fetch = async (u) => String(u).includes("userinfo") ? { ok: true, status: 200, json: async () => ({ email: "owner@example.com", email_verified: true }) } : { ok: true, status: 200, json: async () => ({ refresh_token: "test-refresh-token", access_token: "at" }) };
  try {
    const first = await worker.fetch(new Request(`https://x/oauth/callback?code=x&state=${encodeURIComponent(state2)}`), e);
    assert.equal(first.status, 200);
    const replay = await worker.fetch(new Request(`https://x/oauth/callback?code=x&state=${encodeURIComponent(state2)}`), e);
    assert.equal(replay.status, 400);
    assert.match(await replay.text(), /already used/);
  } finally { globalThis.fetch = realFetch; }
});

// ---------- demo read-only + client status ----------
test("demo: every write/internal-mutation tool blocked, reads work", async () => {
  const e = env();
  const writes = [
    ["gbp_reply_review", { account_location: "x", review_id: "r", comment: "Thanks!" }],
    ["gbp_create_post", { account_location: "x", post: { summary: "Hi there" } }],
    ["gbp_schedule_post", { account_location: "x", post: { summary: "Hi there" }, publish_at: new Date(Date.now() + 864e5).toISOString() }],
    ["gbp_upload_media", { account_location: "x", media: { sourceUrl: "https://example.com/y.jpg" } }],
    ["gbp_create_media", { account_location: "x", media: { sourceUrl: "https://example.com/y.jpg" } }],
    ["gbp_update_location", { location: "locations/x", patch: {}, update_mask: "title" }],
    ["gbp_set_notifications", { account: "accounts/x", pubsub_topic: "projects/p/topics/t" }],
    ["gbp_set_client_voice", { voice: { tone: "warm" } }],
    ["gbp_cancel_scheduled_post", { scheduled_id: "s1" }],
  ];
  for (const [name, args] of writes)
    await rejectsCode(() => callTool(e, name, { client_id: "demo", ...args }), "demo_read_only");
  assert.equal(e.DB.tables.scheduled.length, 0);
  for (const [name, args] of [["gbp_list_accounts", {}], ["gbp_list_posts", {}], ["gbp_list_media", {}],
      ["gbp_client_status", {}], ["gbp_weekly_report", {}], ["gbp_list_scheduled_posts", {}]])
    assert.ok(await callTool(e, name, { client_id: "demo", ...args }), name);
});
test("clients: unknown/revoked errors, list excludes revoked, health flags revoked", async () => {
  const e = env();
  e.DB.tables.clients.push(
    { id: "live", label: "Live", google_email: "a@example.com", created_at: "2027-01-01 00:00:00", revoked: 0 },
    { id: "gone", label: "Gone", created_at: "2027-01-01 00:00:00", revoked: 1 });
  await rejectsCode(() => callTool(e, "gbp_list_accounts", { client_id: "ghost" }), "unknown_client");
  await rejectsCode(() => callTool(e, "gbp_list_accounts", { client_id: "gone" }), "unknown_client");
  await rejectsCode(() => callTool(e, "gbp_client_status", { client_id: "ghost" }), "unknown_client");
  const list = await callTool(e, "gbp_list_clients", {});
  assert.equal(list[0].id, "demo");
  assert.deepEqual(list.map(c => c.id), ["demo", "live"]);
  const health = await callTool(e, "gbp_health", {});
  assert.equal(health.clients.find(c => c.id === "gone").revoked, true);
});
test("token status: testing expiry windows, production no warning, alerts", async () => {
  const fmt = ms => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
  const e = env();
  e.DB.tables.clients.push(
    { id: "fresh", label: "Fresh", created_at: fmt(Date.now() - 864e5), revoked: 0 },
    { id: "soon", label: "Soon", created_at: fmt(Date.now() - 6 * 864e5), revoked: 0 },
    { id: "dead", label: "Dead", created_at: fmt(Date.now() - 8 * 864e5), revoked: 0 });
  assert.equal((await callTool(e, "gbp_client_status", { client_id: "fresh" })).token_warning,
    "testing_token_expires_7d_after_connect");
  assert.match((await callTool(e, "gbp_client_status", { client_id: "soon" })).token_warning, /reconnect_soon/);
  assert.ok((await callTool(e, "gbp_client_status", { client_id: "dead" })).hours_until_expiry < 0);
  const alerts = await callTool(e, "gbp_token_alerts", {});
  assert.equal(alerts.alerts.length, 3);
  assert.match(alerts.alerts.find(a => a.client_id === "soon").action, /Reconnect now/);
  const prod = env({ GOOGLE_APP_STATUS: "production" });
  prod.DB.tables.clients.push({ id: "fresh", label: "Fresh", created_at: fmt(Date.now() - 30 * 864e5), revoked: 0 });
  const st = await callTool(prod, "gbp_client_status", { client_id: "fresh" });
  assert.equal(st.token_warning, null); assert.equal(st.token_expires_at_approx, null);
});
test("unknown tool rejected before client lookup; audit log written ok+error", async () => {
  const e = env();
  await rejectsCode(() => callTool(e, "gbp_frobnicate", { client_id: "demo" }), "unknown_tool");
  await rejectsCode(() => callTool(e, "nope", {}), "unknown_tool");
  await callTool(e, "gbp_list_accounts", { client_id: "demo" });
  assert.ok(e.DB.tables.audit.some(a => a[1] === "gbp_list_accounts" && /^ok/.test(a[2])));
  assert.ok(e.DB.tables.audit.some(a => a[1] === "nope" && /^error unknown_tool/.test(a[2])));
});

// ---------- pagination ----------
const pageFetch = (pages, seen = []) => async (url) => {
  seen.push(String(url));
  const page = pages[Math.min(seen.length - 1, pages.length - 1)];
  return { ok: true, status: 200, text: async () => JSON.stringify(page) };
};
test("pagination: follows nextPageToken, stops at maxPages, missing key = empty", async () => {
  const seen = [];
  const pages = [{ reviews: [{ starRating: "FIVE" }], nextPageToken: "t2" },
    { reviews: [{ starRating: "FOUR" }], nextPageToken: "t3" }, { reviews: [{ starRating: "ONE" }] }];
  const all = await makeClient("t", pageFetch(pages, seen)).listReviews("accounts/1/locations/2");
  assert.equal(all.length, 3);
  assert.match(seen[1], /pageToken=t2/); assert.match(seen[2], /pageToken=t3/);
  const capped = await makeClient("t", pageFetch(pages)).listReviews("accounts/1/locations/2", { maxPages: 2 });
  assert.equal(capped.length, 2); assert.equal(capped.truncated, true); // capped scan is flagged
  const loop = await makeClient("t", pageFetch([{ reviews: [{}], nextPageToken: "same" }]))
    .listReviews("accounts/1/locations/2", { maxPages: 3 });
  assert.equal(loop.length, 3);
  const emptyPage = await makeClient("t", pageFetch([{}])).listReviews("accounts/1/locations/2");
  assert.equal(emptyPage.length, 0); assert.equal(emptyPage.truncated, false);
});
test("pagination: pageSize clamped 1..50 on reviews endpoints", async () => {
  for (const [input, want] of [[999, 50], [50, 50], [20, 20], [0, 1], [-5, 1]]) {
    const seen = [];
    await makeClient("t", pageFetch([{ reviews: [] }], seen)).listReviews("accounts/1/locations/2", { pageSize: input });
    assert.match(seen[0], new RegExp(`pageSize=${want}(&|$)`), `listReviews ${input}`);
    const seen2 = [];
    await makeClient("t", pageFetch([{ reviews: [] }], seen2)).listReviewsPage("accounts/1/locations/2", { pageSize: input, pageToken: "tok" });
    assert.match(seen2[0], new RegExp(`pageSize=${want}(&|$)`), `listReviewsPage ${input}`);
    assert.match(seen2[0], /pageToken=tok/);
  }
});
test("gbp client: query building for performance/keywords, auth header, empty body", async () => {
  const seen = [];
  const fake = async (url, opt) => { seen.push({ url: String(url), opt });
    return { ok: true, status: 200, text: async () => "{}" }; };
  const c = makeClient("tok123", fake);
  await c.performance("locations/9", ["CALL_CLICKS", "WEBSITE_CLICKS"], "2027-01-01", "2027-01-07");
  assert.match(seen[0].url, /dailyMetrics=CALL_CLICKS&dailyMetrics=WEBSITE_CLICKS/);
  assert.match(seen[0].url, /dailyRange\.startDate\.year=2027/);
  assert.equal(seen[0].opt.headers.authorization, "Bearer tok123");
  await c.searchKeywords("locations/9", "2026-12", "2027-01");
  assert.match(seen[1].url, /monthlyRange\.startMonth\.month=12/);
  const empty = makeClient("t", async () => ({ ok: true, status: 200, text: async () => "" }));
  assert.deepEqual(await empty.deleteReply("accounts/1/locations/2", "r1"), {});
});
test("gbp client: non-JSON/error bodies become GbpError with status; refresh failures too", async () => {
  const htmlErr = makeClient("t", async () => ({ ok: false, status: 502, text: async () => "<html>bad gateway</html>" }));
  await assert.rejects(() => htmlErr.listAccounts(), err => err instanceof GbpError && err.status === 502);
  const jsonErr = makeClient("t", async () => ({ ok: false, status: 403, text: async () => '{"error":{"message":"denied"}}' }));
  await assert.rejects(() => jsonErr.listAccounts(), err => err.status === 403 && /denied/.test(err.message));
  await assert.rejects(() => refreshAccessToken({ clientId: "a", clientSecret: "b", refreshToken: "c" },
    async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) })),
    err => err.code === "reconnect_required" && err.status === 400);
  await assert.rejects(() => refreshAccessToken({ clientId: "a", clientSecret: "b", refreshToken: "c" },
    async () => ({ ok: true, status: 200, json: async () => ({}) })),
    err => err instanceof GbpError && err.status === 200);
  assert.equal(await refreshAccessToken({ clientId: "a", clientSecret: "b", refreshToken: "c" },
    async () => ({ ok: true, status: 200, json: async () => ({ access_token: "at" }) })), "at");
});
test("worker list_reviews: offset/limit clamping, next_offset, unreplied, summary_only", async () => {
  const e = env();
  const page1 = await callTool(e, "gbp_list_reviews", { client_id: "demo", limit: 3, offset: 0 });
  assert.equal(page1.reviews.length, 3); assert.equal(page1.next_offset, 3); assert.equal(page1.total_matching, 7);
  const last = await callTool(e, "gbp_list_reviews", { client_id: "demo", limit: 3, offset: 6 });
  assert.equal(last.reviews.length, 1); assert.equal(last.next_offset, null);
  const beyond = await callTool(e, "gbp_list_reviews", { client_id: "demo", limit: 3, offset: 99 });
  assert.deepEqual(beyond.reviews, []); assert.equal(beyond.next_offset, null);
  const clamped = await callTool(e, "gbp_list_reviews", { client_id: "demo", limit: 9999, offset: -4 });
  assert.equal(clamped.limit, 50); assert.equal(clamped.offset, 0);
  const junk = await callTool(e, "gbp_list_reviews", { client_id: "demo", limit: "abc", offset: "xyz" });
  assert.equal(junk.limit, 20); assert.equal(junk.offset, 0); assert.equal(junk.reviews.length, 7);
  const frac = await callTool(e, "gbp_list_reviews", { client_id: "demo", limit: 2.9, offset: 1.9 });
  assert.equal(frac.limit, 2); assert.equal(frac.offset, 1); assert.equal(frac.next_offset, 3);
  const unreplied = await callTool(e, "gbp_list_reviews", { client_id: "demo", unreplied_only: true });
  assert.equal(unreplied.total_matching, 5); assert.ok(unreplied.reviews.every(r => !r.replied));
  const summary = await callTool(e, "gbp_list_reviews", { client_id: "demo", summary_only: true });
  assert.deepEqual(Object.keys(summary), ["summary", "truncated", "unreplied_count", "trend"]); assert.equal(summary.truncated, false);
});
test("summarize/compact: empty, invalid stars, rounding, truncation", () => {
  assert.deepEqual(summarizeReviews([]), { total: 0, averageRating: 0, unreplied: 0, lowStarUnreplied: 0 });
  const s = summarizeReviews([{ starRating: "FIVE" }, { starRating: "FIVE" }, { starRating: "FOUR" },
    { starRating: "BOGUS" }, { starRating: "ONE", reviewReply: { comment: "sorry" } }]);
  assert.equal(s.total, 5); assert.equal(s.averageRating, 3.75); assert.equal(s.lowStarUnreplied, 0);
  const c = compactReview({ starRating: "THREE", comment: "x".repeat(900) });
  assert.equal(c.comment.length, 500); assert.equal(c.review_id, ""); assert.equal(c.reviewer, null);
  assert.equal(compactReview({}).stars, null);
});

// ---------- scheduler ----------
test("scheduler validation matrix: summary/type/publish window boundaries", () => {
  const soon = new Date(Date.now() + 36e5).toISOString();
  assert.deepEqual(validateScheduledPost({ summary: "Hello world" }, soon), []);
  assert.ok(validateScheduledPost({ summary: "ab" }, soon).length);
  assert.ok(validateScheduledPost({ summary: "   " }, soon).length);
  assert.deepEqual(validateScheduledPost({ summary: "x".repeat(1500) }, soon), []);
  assert.ok(validateScheduledPost({ summary: "x".repeat(1501) }, soon).some(e => /1500/.test(e)));
  for (const t of ["STANDARD", "EVENT", "OFFER", "ALERT"])
    assert.deepEqual(validateScheduledPost({ summary: "Hello", topicType: t }, soon), [], t);
  assert.ok(validateScheduledPost({ summary: "Hello", topicType: "offer" }, soon).length);
  assert.ok(validateScheduledPost({ summary: "Hello" }, "not-a-date").length);
  assert.ok(validateScheduledPost({ summary: "Hello" }, undefined).length);
  assert.ok(validateScheduledPost({ summary: "Hello" }, new Date(Date.now() - 3600e3).toISOString()).some(e => /past/.test(e)));
  assert.deepEqual(validateScheduledPost({ summary: "Hello" }, new Date(Date.now() - 30e3).toISOString()), []); // 60s grace
  assert.ok(validateScheduledPost({ summary: "Hello" }, new Date(Date.now() + 91 * 864e5).toISOString()).some(e => /90 days/.test(e)));
  assert.deepEqual(validateScheduledPost({ summary: "Hello" }, new Date(Date.now() + 89 * 864e5).toISOString()), []);
});
test("scheduler duePosts: only queued+due, invalid dates excluded", () => {
  const now = Date.now();
  const rows = [
    { id: "due", status: "queued", publish_at: new Date(now - 1000).toISOString() },
    { id: "future", status: "queued", publish_at: new Date(now + 36e5).toISOString() },
    { id: "cancelled", status: "cancelled", publish_at: new Date(now - 1000).toISOString() },
    { id: "published", status: "published", publish_at: new Date(now - 1000).toISOString() },
    { id: "failed", status: "failed", publish_at: new Date(now - 1000).toISOString() },
    { id: "broken", status: "queued", publish_at: "garbage" },
  ];
  assert.deepEqual(duePosts(rows, now).map(r => r.id), ["due"]);
});
test("cron: publishes due, failure marks failed and continues, audit per row, LIMIT 20", async () => {
  const e = env();
  const past = new Date(Date.now() - 1000).toISOString();
  e.DB.tables.scheduled.push(
    { id: "ok1", client_id: "c1", account_location: "accounts/1/locations/2", post_json: '{"summary":"One"}', publish_at: past, status: "queued" },
    { id: "bad", client_id: "c1", account_location: "accounts/1/locations/2", post_json: '{"summary":"Boom"}', publish_at: past, status: "queued" },
    { id: "ok2", client_id: "c1", account_location: "accounts/1/locations/2", post_json: '{"summary":"Two"}', publish_at: past, status: "queued" },
    { id: "future", client_id: "c1", account_location: "accounts/1/locations/2", post_json: '{"summary":"Later"}',
      publish_at: new Date(Date.now() + 864e5).toISOString(), status: "queued" });
  const audited = [];
  const out = await runScheduler(e, {
    clientFor: async () => ({ createPost: async (al, p) => { if (p.summary === "Boom") throw new Error("google said no"); return { name: "p" }; } }),
    audit: async (env2, client, tool, detail) => audited.push(detail) });
  assert.deepEqual(out.results.map(r => r.status), ["published", "failed", "published"]);
  assert.equal(e.DB.tables.scheduled.find(s => s.id === "future").status, "queued");
  assert.equal(audited.length, 3);
  const e2 = env();
  for (let i = 0; i < 25; i++)
    e2.DB.tables.scheduled.push({ id: `s${i}`, client_id: "c1", account_location: "accounts/1/locations/2",
      post_json: '{"summary":"x"}', publish_at: past, status: "queued" });
  const capped = await runScheduler(e2, { clientFor: async () => ({ createPost: async () => ({}) }) });
  assert.equal(capped.checked, 20);
  assert.equal(e2.DB.tables.scheduled.filter(s => s.status === "queued").length, 5);
});
test("cron: unknown/revoked client at publish time marks failed, not crash", async () => {
  const e = env();
  e.DB.tables.scheduled.push({ id: "s1", client_id: "ghost", account_location: "accounts/1/locations/2",
    post_json: '{"summary":"Hello"}', publish_at: new Date(Date.now() - 1000).toISOString(), status: "queued" });
  const out = await runScheduler(e, { clientFor: async () => { throw Object.assign(new Error("unknown/revoked client ghost"), { code: "unknown_client" }); } });
  assert.equal(out.results[0].status, "failed");
  assert.equal(e.DB.tables.scheduled[0].status, "failed");
});
test("schedule/cancel/list via tools: timezone normalisation, cancel matrix, status filter", async () => {
  const e = env();
  e.DB.tables.clients.push({ id: "c1", label: "Client", revoked: 0 });
  const payload = { client_id: "c1", account_location: "accounts/1/locations/2",
    post: { summary: "Brunch Sunday" }, publish_at: "2027-01-03T10:00:00+05:30" };
  // publish_at may be past relative to test clock only if clock > that; use relative instead:
  payload.publish_at = new Date(Date.now() + 864e5).toISOString().replace("Z", "+00:00");
  const approval_id = await approve(e, "gbp_schedule_post", payload);
  const queued = await callTool(e, "gbp_schedule_post", { ...payload, approval_id });
  assert.match(queued.publish_at, /Z$/);
  assert.equal((await callTool(e, "gbp_list_scheduled_posts", { client_id: "c1", status: "queued" })).posts.length, 1);
  assert.equal((await callTool(e, "gbp_list_scheduled_posts", { client_id: "c1", status: "published" })).posts.length, 0);
  assert.equal((await callTool(e, "gbp_list_scheduled_posts", { client_id: "other" })).posts.length, 0);
  assert.equal((await callTool(e, "gbp_cancel_scheduled_post", { client_id: "other", scheduled_id: queued.scheduled_id })).cancelled, false);
  assert.equal((await callTool(e, "gbp_cancel_scheduled_post", { client_id: "c1", scheduled_id: "missing" })).cancelled, false);
  assert.equal((await callTool(e, "gbp_cancel_scheduled_post", { client_id: "c1", scheduled_id: queued.scheduled_id })).cancelled, true);
  assert.equal((await callTool(e, "gbp_cancel_scheduled_post", { client_id: "c1", scheduled_id: queued.scheduled_id })).cancelled, false); // already cancelled
});

// ---------- audit boundaries ----------
const FULL = { location: { title: "Shop", categories: { primaryCategory: { displayName: "Café" } },
    storefrontAddress: { locality: "Town" }, phoneNumbers: { primaryPhone: "+91 90000 00000" },
    websiteUri: "https://example.com", regularHours: { periods: [{}] },
    profile: { description: "x".repeat(150) } },
  media: [...Array(10)].map((_, i) => ({ mediaFormat: "PHOTO",
    locationAssociation: { category: i === 0 ? "LOGO" : i === 1 ? "COVER" : "EXTERIOR" } })),
  posts: [{ createTime: new Date(Date.now() - 864e5).toISOString() }],
  reviews: [{ starRating: "FIVE", reviewReply: { comment: "thanks" } }] };
test("audit: full profile = 100 strong, empty = 0 critical, weights sum 100", () => {
  const full = profileAudit(FULL);
  assert.equal(full.score, 100); assert.equal(full.grade, "strong"); assert.deepEqual(full.missing, []);
  const empty = profileAudit({});
  assert.equal(empty.score, 0); assert.equal(empty.grade, "critical");
  assert.equal(empty.checks.reduce((s, c) => s + c.weight, 0), 100);
  assert.equal(empty.missing.length, empty.checks.length);
  assert.ok(empty.missing.every(m => m.fix));
});
test("audit: grade boundaries 85/80/60/55/40/35", () => {
  const noPhotos = profileAudit({ ...FULL, media: FULL.media.slice(0, 2) }); // logo+cover, only 2 photos
  assert.equal(noPhotos.score, 85); assert.equal(noPhotos.grade, "strong");
  const noPhotosNoLogo = profileAudit({ ...FULL, media: [{ mediaFormat: "PHOTO" }, { mediaFormat: "PHOTO" }] });
  assert.equal(noPhotosNoLogo.score, 80); assert.equal(noPhotosNoLogo.grade, "ok");
  const base = { title: "Shop", categories: { primaryCategory: {} }, storefrontAddress: {},
    phoneNumbers: { primaryPhone: "1" }, websiteUri: "https://example.com", regularHours: { periods: [{}] } };
  const sixty = profileAudit({ location: base, posts: FULL.posts });
  assert.equal(sixty.score, 60); assert.equal(sixty.grade, "ok");
  const fiftyFive = profileAudit({ location: base });
  assert.equal(fiftyFive.score, 55); assert.equal(fiftyFive.grade, "weak");
  const forty = profileAudit({ location: { categories: { primaryCategory: {} }, storefrontAddress: {},
    phoneNumbers: { primaryPhone: "1" }, websiteUri: "https://example.com" } });
  assert.equal(forty.score, 40); assert.equal(forty.grade, "weak");
  const thirtyFive = profileAudit({ location: { title: "Shop", categories: { primaryCategory: {} },
    storefrontAddress: {}, phoneNumbers: { primaryPhone: "1" } } });
  assert.equal(thirtyFive.score, 35); assert.equal(thirtyFive.grade, "critical");
});
test("audit: description 99/100, photos 9/10, video not counted, logo AND cover required", () => {
  const desc = n => profileAudit({ location: { profile: { description: "x".repeat(n) } } })
    .checks.find(c => c.id === "description").ok;
  assert.equal(desc(99), false); assert.equal(desc(100), true);
  const photos = media => profileAudit({ media }).checks.find(c => c.id === "photos");
  assert.equal(photos([...Array(9)].map(() => ({ mediaFormat: "PHOTO" }))).ok, false);
  assert.equal(photos([...Array(10)].map(() => ({ mediaFormat: "PHOTO" }))).ok, true);
  assert.equal(photos([...Array(10)].map(() => ({ mediaFormat: "VIDEO" }))).ok, false);
  assert.equal(profileAudit({ media: [...Array(3)].map(() => ({})) }).photos_found, 3); // missing format defaults PHOTO
  const logoCover = media => profileAudit({ media }).checks.find(c => c.id === "logo_cover").ok;
  assert.equal(logoCover([{ locationAssociation: { category: "LOGO" } }]), false);
  assert.equal(logoCover([{ locationAssociation: { category: "COVER" } }]), false);
  assert.equal(logoCover([{ locationAssociation: { category: "LOGO" } },
    { locationAssociation: { category: "COVER" } }]), true);
});
test("audit: post recency 29d/31d/future, replies all-or-nothing, shape variants", () => {
  const postOk = daysAgo => profileAudit({ posts: [{ createTime: new Date(Date.now() - daysAgo * 864e5).toISOString() }] })
    .checks.find(c => c.id === "posts").ok;
  assert.equal(postOk(29), true); assert.equal(postOk(31), false); assert.equal(postOk(-2), false);
  const replies = reviews => profileAudit({ reviews }).checks.find(c => c.id === "replies").ok;
  assert.equal(replies([]), false);
  assert.equal(replies([{ reviewReply: { comment: "x" } }]), true);
  assert.equal(replies([{ reviewReply: { comment: "x" } }, {}]), false);
  assert.equal(profileAudit({ reviews: [{ replied: true }] }).unreplied_reviews, 0);
  const shapes = profileAudit({ location: { categories: [{ displayName: "Café" }], serviceArea: {},
    phone: "123", hours: "9-9", description: "x".repeat(120) } });
  for (const id of ["categories", "address", "phone", "hours", "description"])
    assert.equal(shapes.checks.find(c => c.id === id).ok, true, id);
});

// ---------- report period math ----------
const NOW = Date.parse("2027-01-08T12:00:00Z");
const rev = (daysAgo, stars = "FIVE", extra = {}) => ({ name: `a/l/reviews/r${daysAgo}-${stars}`,
  starRating: stars, reviewer: { displayName: "A" },
  createTime: new Date(NOW - daysAgo * 864e5).toISOString(), ...extra });
test("report: period boundary inclusive, future excluded, days clamped", () => {
  const reviews = [rev(7), rev(7.0001), rev(0), rev(-1), rev(30)];
  const r = weeklyReport({ reviews, days: 7, now: NOW });
  assert.equal(r.new_reviews.count, 2); // exactly-7d and today; future + older excluded
  assert.equal(r.period_days, 7);
  assert.equal(weeklyReport({ reviews, days: 365, now: NOW }).period_days, 90);
  assert.equal(weeklyReport({ reviews, days: 0, now: NOW }).period_days, 7);
  assert.equal(weeklyReport({ reviews, days: -3, now: NOW }).period_days, 7);
  assert.equal(weeklyReport({ reviews, days: "abc", now: NOW }).period_days, 7);
  assert.equal(weeklyReport({ reviews, days: 7.9, now: NOW }).period_days, 7);
  assert.equal(weeklyReport({ reviews: [], days: 7, now: NOW }).summary.averageRating, 0);
});
test("report: pct math incl. zero previous, decline, equal; caps on keywords/needs-reply", () => {
  const perf = (m, p) => ({ metrics: { impressions: m, call_clicks: m, direction_requests: m, website_clicks: m },
    previous_week: { impressions: p, call_clicks: p, direction_requests: p, website_clicks: p } });
  assert.match(weeklyReport({ performance: perf(150, 100), now: NOW }).text, /Impressions 150 \(\+50%\)/);
  assert.match(weeklyReport({ performance: perf(50, 100), now: NOW }).text, /Impressions 50 \(-50%\)/);
  assert.match(weeklyReport({ performance: perf(100, 100), now: NOW }).text, /\(\+0%\)/);
  assert.match(weeklyReport({ performance: perf(10, 0), now: NOW }).text, /\(n\/a\)/);
  assert.doesNotMatch(weeklyReport({ performance: { metrics: perf(10, 0).metrics }, now: NOW }).text, /%/);
  const many = [...Array(15)].map((_, i) => rev(1, i % 2 ? "ONE" : "FIVE"));
  const r = weeklyReport({ reviews: many, keywords: [...Array(15)].map((_, i) => ({ keyword: `k${i}`, impressions: i })), now: NOW });
  assert.equal(r.needs_reply.length, 10); assert.equal(r.needs_reply[0].stars, 1);
  assert.equal(r.keywords.length, 10);
  assert.match(r.text, /Top searches: k0 \(0\), k1 \(1\), k2 \(2\), k3 \(3\), k4 \(4\)$/m);
});

// ---------- voice / language ----------
test("language detection: hi/hinglish/en, word boundaries, empty", () => {
  assert.equal(detectLanguage("बहुत अच्छा खाना"), "hi");
  assert.equal(detectLanguage("Great food, बहुत अच्छा"), "hi"); // any Devanagari wins
  for (const s of ["Khana bahut accha tha", "acchi service thi", "service acchi thi", "theek tha",
      "nahi aaya order", "mast jagah hai", "BAHUT badhiya", "shukriya bhai"])
    assert.equal(detectLanguage(s), "hinglish", s);
  for (const s of ["Great place", "masterclass in coffee", "", "Lovely staff, will return"])
    assert.equal(detectLanguage(s), "en", s);
  assert.equal(detectLanguage(), "en");
});
test("draftReply: star bands, low-star flag, first name, signoff precedence", () => {
  const mk = stars => ({ review_id: `r${stars}`, stars, reviewer: "Priya Sharma", comment: "Great" });
  for (const [stars, low] of [[5, false], [4, false], [3, true], [2, true], [1, true]]) {
    const d = draftReply(mk(stars));
    assert.equal(d.low_star, low, `stars ${stars}`);
    assert.match(d.draft, /Priya/); assert.doesNotMatch(d.draft, /Sharma/);
    assert.equal(d.needs_human_approval, true); assert.deepEqual(d.guardrail_blocks, []);
  }
  assert.match(draftReply(mk(1)).draft, /sorry/i);
  assert.doesNotMatch(draftReply({ review_id: "x", stars: 5, reviewer: "", comment: "Great" }).draft, / {2}/);
  assert.match(draftReply(mk(5), { signoff: "Team Demo Café", business_name: "Ignored" }).draft, /— Team Demo Café$/);
  assert.match(draftReply(mk(5), { business_name: "Demo Café" }).draft, /— Team Demo Café$/);
  const pro = draftReply(mk(5), { tone: "professional" });
  assert.doesNotMatch(pro.draft, /!/);
});
test("draftReply: invalid voice language falls back to detected, signoff guardrails surfaced", () => {
  const d = draftReply({ review_id: "r1", stars: 5, reviewer: "A", comment: "Khana bahut accha" }, { language: "fr" });
  assert.equal(d.language, "hinglish");
  const forced = draftReply({ review_id: "r1", stars: 5, reviewer: "A", comment: "Great" }, { language: "hi" });
  assert.equal(forced.language, "hi"); assert.match(forced.draft, /धन्यवाद/);
  const risky = draftReply({ review_id: "r1", stars: 5, reviewer: "A", comment: "Great" },
    { signoff: "Call 9876543210" });
  assert.ok(risky.guardrail_blocks.includes("phone"));
  const a = draftReply({ review_id: "same", stars: 5, reviewer: "A", comment: "Great" });
  const b = draftReply({ review_id: "same", stars: 5, reviewer: "A", comment: "Great" });
  assert.equal(a.draft, b.draft); // deterministic per review
});
test("bulkDrafts: limit clamping, unreplied filter, null stars last", () => {
  const rows = [...Array(60)].map((_, i) => ({ review_id: `r${i}`, stars: (i % 5) + 1, reviewer: "A", comment: "x", replied: false }));
  assert.equal(bulkDrafts(rows).count, 20);
  assert.equal(bulkDrafts(rows, {}, { limit: 999 }).count, 50);
  assert.equal(bulkDrafts(rows, {}, { limit: 0 }).count, 1);
  assert.equal(bulkDrafts(rows, {}, { limit: "abc" }).count, 20);
  const mixed = [
    { review_id: "a", stars: 5, reviewer: "A", comment: "x", replied: false },
    { review_id: "b", stars: null, reviewer: "B", comment: "x", replied: false },
    { review_id: "c", stars: 1, reviewer: "C", comment: "x", replied: true },
    { review_id: "d", stars: 2, reviewer: "D", comment: "x", replied: false }];
  const unreplied = bulkDrafts(mixed);
  assert.deepEqual(unreplied.drafts.map(d => d.review_id), ["d", "a", "b"]);
  assert.equal(unreplied.total_unreplied, 3);
  assert.equal(bulkDrafts(mixed, {}, { unrepliedOnly: false }).count, 4);
});
test("voice save/read round-trip for real client; templates catalog shape", async () => {
  const e = env();
  e.DB.tables.clients.push({ id: "c1", label: "Client", revoked: 0 });
  await callTool(e, "gbp_set_client_voice", { client_id: "c1", voice: { tone: "professional", language: "hinglish", signoff: "Team Shop" } });
  const t = await callTool(e, "gbp_reply_templates", { client_id: "c1" });
  assert.equal(t.voice.tone, "professional"); assert.equal(t.voice.language, "hinglish");
  assert.deepEqual(Object.keys(t.catalog).sort(), ["en", "hi", "hinglish"]);
  const drafts = await callTool(e, "gbp_draft_replies", { client_id: "demo", limit: 2 });
  assert.equal(drafts.count, 2); assert.equal(drafts.drafts[0].stars, 2);
});

// ---------- onboarding / media / competitor / pages ----------
test("onboarding: each incomplete step, revoked, testing-token guidance", () => {
  const none = onboardingStatus({});
  assert.equal(none.progress, "0/5"); assert.equal(none.ready, false);
  assert.match(none.next_step, /connect-link/);
  const revoked = onboardingStatus({ client: { id: "c", revoked: 1 }, token: { token_warning: null },
    accounts: [{}], locations: [{}], reviewsOk: true });
  assert.equal(revoked.steps[0].done, false); assert.equal(revoked.ready, false);
  const expiring = onboardingStatus({ client: { id: "c" },
    token: { app_status: "testing", token_warning: "reconnect_soon_testing_token_expiring" },
    accounts: [{}], locations: [{}], reviewsOk: true });
  assert.equal(expiring.steps[1].done, false); assert.match(expiring.next_step, /7 days/);
  const noReviews = onboardingStatus({ client: { id: "c" }, token: { token_warning: null },
    accounts: [{}], locations: [{}], reviewsOk: false });
  assert.equal(noReviews.progress, "4/5"); assert.match(noReviews.next_step, /API access/);
  assert.deepEqual(tokenAlerts([{ id: "a", token_warning: null }, { id: "b" }]), []);
  assert.match(tokenAlerts([{ id: "a", label: "A", token_warning: "testing_token_expires_7d_after_connect" }])[0].action, /Plan reconnect/);
});
test("media validation: https only, category/format, description cap, defaults", () => {
  assert.ok(validateMedia({}).errors.length);
  assert.ok(validateMedia({ sourceUrl: "http://example.com/y.jpg" }).errors.length);
  assert.ok(validateMedia({ sourceUrl: "https://example.com/y.jpg", mediaFormat: "VIDEO" }).errors.length);
  assert.ok(validateMedia({ sourceUrl: "https://example.com/y.jpg", category: "cover" }).errors.length);
  const ok = validateMedia({ sourceUrl: "HTTPS://example.com/y.jpg", description: "d".repeat(900) });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.normalized.locationAssociation.category, "ADDITIONAL");
  assert.equal(ok.normalized.description.length, 500);
  assert.equal(validateMedia({ source_url: "https://example.com/y.jpg", locationAssociation: { category: "LOGO" } })
    .normalized.locationAssociation.category, "LOGO");
});
test("competitor: sorting ties, nulls not invented, gaps only when known", async () => {
  const s = competitorSnapshot({ you: { name: "You", rating: 4.5, reviews: 10, photos: null },
    competitors: [
      { name: "TieMore", rating: 4.5, reviews: 99, photos: 50, website: "https://x.example" },
      { name: "NoRating", reviews: 5 },
      { name: "Low", rating: 3.0, reviews: 1, photos: 1 }] });
  assert.equal(s.rows[0].name, "TieMore"); // tie on rating -> more reviews first
  assert.equal(s.rows.at(-1).name, "NoRating");
  assert.equal(s.your_rank_by_rating, 2);
  assert.ok(!s.gaps.some(g => /photos/.test(g) && /your 0/.test(g)), "unknown photo count must not become 0");
  assert.ok(s.gaps.some(g => /website/.test(g)));
  const e = env();
  const viaTool = await callTool(e, "gbp_competitor_snapshot",
    { client_id: "ghost", you: { name: "You", rating: 4 }, competitors: [{ name: "R", rating: 5, source: "Maps check" }] });
  assert.equal(viaTool.rows[0].name, "R"); // pure caller-data tool needs no Google client
  await rejectsCode(() => callTool(e, "gbp_competitor_snapshot", { client_id: "ghost" }), "missing_competitors");
});
test("pages: HTML escaping, openapi shape, no whatsapp anywhere", () => {
  const html = dashboardHtml({
    report: { summary: { averageRating: 4, total: 1, unreplied: 1, lowStarUnreplied: 0 },
      new_reviews: { count: 1 }, period_days: 7, text: "<script>alert(1)</script>" },
    audit: { score: 50, grade: "weak", missing: [{ id: "<b>x</b>", fix: "fix & go" }] },
    drafts: { count: 1, drafts: [{ stars: 1, reviewer: "<img src=x>", language: "en", draft: "<script>x</script>" }] } });
  assert.doesNotMatch(html, /<script>alert/); assert.match(html, /&lt;script&gt;/);
  assert.doesNotMatch(html, /<img src=x>/);
  const docs = docsHtml(TOOLS);
  assert.match(docs, /gbp_reply_review/); assert.doesNotMatch(docs, /whatsapp/i);
  const spec = openApiJson(TOOLS);
  assert.equal(spec.openapi, "3.1.0");
  assert.equal(spec["x-mcp-tools"].length, TOOLS.length);
  assert.equal(spec.components.securitySchemes.bearer.type, "http");
});
