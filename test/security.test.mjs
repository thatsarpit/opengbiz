// Security regression tests (2027-01-01 audit). Dummy credentials only.
import { test } from "node:test"; import assert from "node:assert";
import worker, { callTool, enc, dec } from "../src/worker.mjs";
import { validateMedia } from "../src/onboarding.mjs";
import { validatePost, runScheduler } from "../src/scheduler.mjs";
import { dashboardHtml, docsHtml } from "../src/pages.mjs";
import { GbpError, makeClient } from "../src/gbp.mjs";
import { isPublicHttpsUrl, canonicalStringify, redactSecrets } from "../src/security.mjs";

function fakeDb() {
  const tables = { clients: [], approvals: [], audit: [], scheduled: [], voice: [], events: [], nonces: [] };
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      if (/SELECT connection_epoch, revoked FROM gbp_clients/.test(sql)) {
        const c = tables.clients.find(x => x.id === this.args[0]);
        return c ? { connection_epoch: c.connection_epoch ?? 1, revoked: c.revoked } : null; }
      if (/FROM gbp_clients WHERE id=\?/.test(sql))
        return tables.clients.find(c => c.id === this.args[0] &&
          (!/revoked=0/.test(sql) || !c.revoked)) || null;
      if (/FROM gbp_connect_nonces/.test(sql))
        return tables.nonces.find(n => n.nonce_hash === this.args[0] && n.client_id === this.args[1] &&
          !n.used && n.expires_at > this.args[2]) || null;
      if (/FROM gbp_client_voice/.test(sql)) return tables.voice.find(v => v.client_id === this.args[0]) || null;
      return null; },
    async all() {
      if (/FROM gbp_clients/.test(sql)) return { results: tables.clients };
      if (/FROM gbp_scheduled_posts\s+WHERE \(status='queued'/.test(sql))
        return { results: tables.scheduled.filter(s =>
          (s.status === "queued" && s.publish_at <= this.args[0]) ||
          (s.status === "publishing" && s.claimed_at && s.claimed_at < this.args[1])) };
      if (/FROM gbp_scheduled_posts/.test(sql))
        return { results: tables.scheduled.filter(s => s.client_id === this.args[0] && (!this.args[1] || s.status === this.args[1])) };
      return { results: [] }; },
    async run() {
      if (/INSERT INTO gbp_audit_log/.test(sql)) tables.audit.push(this.args);
      else if (/INSERT INTO gbp_approvals/.test(sql))
        tables.approvals.push({ id: this.args[0], payload_hash: this.args[1], expires_at: this.args[2], client_id: this.args[3] ?? null, connection_epoch: this.args[4] ?? null, used: 0 });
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
      else if (/INSERT INTO gbp_clients/.test(sql)) {
        tables.clients = tables.clients.filter(c => c.id !== this.args[0]);
        tables.clients.push({ id: this.args[0], label: this.args[1], refresh_token_enc: this.args[2], google_email: this.args[3] ?? null,
          revoked: 0, created_at: "2027-01-01 00:00:00" }); }
      else if (/INSERT INTO gbp_scheduled_posts/.test(sql))
        tables.scheduled.push({ id: this.args[0], client_id: this.args[1], account_location: this.args[2],
          post_json: this.args[3], publish_at: this.args[4], status: "queued", attempts: 0 });
      else if (/UPDATE gbp_scheduled_posts SET status='publishing'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[1] &&
          (s.status === "queued" || (s.status === "publishing" && s.claimed_at < this.args[2])));
        if (r) { r.status = "publishing"; r.claimed_at = this.args[0]; }
        return { meta: { changes: r ? 1 : 0 } }; }
      else if (/UPDATE gbp_scheduled_posts SET status='published'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[1] && s.status === "publishing");
        if (r) r.status = "published"; }
      else if (/UPDATE gbp_scheduled_posts SET status='queued'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[3] && s.status === "publishing");
        if (r) { r.status = "queued"; r.publish_at = this.args[0]; r.attempts = this.args[1]; } }
      else if (/UPDATE gbp_scheduled_posts SET status='failed'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[2] && s.status === "publishing");
        if (r) { r.status = "failed"; r.attempts = this.args[0]; } }
      else if (/UPDATE gbp_scheduled_posts SET status='cancelled'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[0] && s.client_id === this.args[1] && s.status === "queued");
        if (r) r.status = "cancelled"; return { meta: { changes: r ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_client_voice/.test(sql)) {
        tables.voice = tables.voice.filter(v => v.client_id !== this.args[0]);
        tables.voice.push({ client_id: this.args[0], tone: this.args[1], language: this.args[2],
          signoff: this.args[3], business_name: this.args[4] }); }
      else if (/INSERT INTO gbp_events/.test(sql)) tables.events.push(this.args);
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const MCP = "test-mcp-bearer-token-123", APPR = "test-approval-bearer-456";
const env = (over = {}) => ({ DB: fakeDb(), MCP_BEARER_TOKEN: MCP, APPROVAL_BEARER_TOKEN: APPR,
  GOOGLE_APP_STATUS: "testing", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ...over });
const post = (path, token, body, ip) => new Request(`https://x${path}`, { method: "POST",
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
    "content-type": "application/json", ...(ip ? { "cf-connecting-ip": ip } : {}) },
  body: typeof body === "string" ? body : JSON.stringify(body) });
const seedClient = e => e.DB.tables.clients.push(
  { id: "c1", label: "Client", created_at: "2027-01-01 00:00:00", revoked: 0, refresh_token_enc: "x" });

test("auth fails closed: unset/short secrets never match, incl. 'Bearer undefined'", async () => {
  for (const over of [{ MCP_BEARER_TOKEN: undefined }, { MCP_BEARER_TOKEN: "short" }]) {
    const r = await worker.fetch(post("/mcp", "undefined", { method: "tools/list" }), env(over));
    assert.equal(r.status, 503);
  }
  const r = await worker.fetch(post("/mcp", "wrong-token-value-1234", { method: "tools/list" }), env());
  assert.equal(r.status, 401);
});

test("approval separation: MCP bearer cannot mint approvals; approval bearer can", async () => {
  const e = env(); seedClient(e);
  const payload = { client_id: "c1", account_location: "accounts/1/locations/2",
    post: { summary: "Offer week" }, publish_at: new Date(Date.now() + 864e5).toISOString() };
  let r = await worker.fetch(post("/approvals", MCP, { tool: "gbp_schedule_post", payload }), e);
  assert.equal(r.status, 401, "agent-held MCP token must not approve its own write");
  r = await worker.fetch(post("/approvals", APPR, { tool: "gbp_list_reviews", payload }), e);
  assert.equal(r.status, 400, "read tools are not approvable");
  r = await worker.fetch(post("/approvals", APPR, { tool: "gbp_schedule_post", payload }), e);
  assert.equal(r.status, 200);
  // Same value for both secrets disables approvals entirely.
  r = await worker.fetch(post("/approvals", MCP, { tool: "gbp_schedule_post", payload }),
    env({ APPROVAL_BEARER_TOKEN: MCP }));
  assert.equal(r.status, 503);
});

test("approval: canonical hash (key order free), single-use, expiry, mismatch", async () => {
  const e = env(); seedClient(e);
  const payload = { client_id: "c1", account_location: "accounts/1/locations/2",
    post: { summary: "Offer week", topicType: "OFFER" }, publish_at: new Date(Date.now() + 864e5).toISOString() };
  const r = await worker.fetch(post("/approvals", APPR, { tool: "gbp_schedule_post", payload }), e);
  const { approval_id } = await r.json();
  // Reordered keys, same payload -> consumes.
  const reordered = { publish_at: payload.publish_at, post: { topicType: "OFFER", summary: "Offer week" },
    account_location: payload.account_location, client_id: "c1", approval_id };
  assert.equal((await callTool(e, "gbp_schedule_post", reordered)).status, "queued");
  await assert.rejects(() => callTool(e, "gbp_schedule_post", { ...payload, approval_id }), /approval/);
  // Tampered payload does not consume.
  const r2 = await worker.fetch(post("/approvals", APPR, { tool: "gbp_schedule_post", payload }), e);
  const { approval_id: id2 } = await r2.json();
  await assert.rejects(() => callTool(e, "gbp_schedule_post",
    { ...payload, post: { summary: "Different" }, approval_id: id2 }), /approval/);
  assert.equal((await callTool(e, "gbp_schedule_post", { ...payload, approval_id: id2 })).status, "queued");
  // Expired approval blocked.
  const r3 = await worker.fetch(post("/approvals", APPR, { tool: "gbp_schedule_post", payload }), e);
  const { approval_id: id3 } = await r3.json();
  e.DB.tables.approvals.find(x => x.id === id3).expires_at = new Date(Date.now() - 1000).toISOString();
  await assert.rejects(() => callTool(e, "gbp_schedule_post", { ...payload, approval_id: id3 }), /approval/);
  assert.equal(canonicalStringify({ b: 1, a: { d: 2, c: 3 } }), canonicalStringify({ a: { c: 3, d: 2 }, b: 1 }));
});

test("write validation runs before approval consumption (bad resource, ghost client, demo)", async () => {
  const e = env(); seedClient(e);
  const payload = { client_id: "c1", account_location: "accounts/1/locations/2", review_id: "../reply",
    comment: "Thanks!" };
  const r = await worker.fetch(post("/approvals", APPR, { tool: "gbp_reply_review", payload }), e);
  assert.equal(r.status, 400, "invalid payload rejected at approval mint");
  await assert.rejects(() => callTool(e, "gbp_reply_review", { ...payload, approval_id: "x" }), /review_id/);
  assert.equal(e.DB.tables.approvals.length, 0, "no approval minted/burned by invalid payload");
  await assert.rejects(() => callTool(e, "gbp_create_post",
    { client_id: "ghost", account_location: "accounts/1/locations/2", post: { summary: "Hi there" }, approval_id: "x" }),
    /unknown\/revoked/);
  await assert.rejects(() => callTool(e, "gbp_reply_review",
    { client_id: "demo", account_location: "accounts/demo/locations/demo-cafe", review_id: "d1", comment: "Thanks", approval_id: "x" }),
    /read-only/);
});

test("path injection into Google URLs blocked in client layer", async () => {
  let fetched = false;
  const c = makeClient("t", async () => { fetched = true; return { ok: true, text: async () => "{}" }; });
  for (const fn of [
    () => c.listReviews("../../accounts/1"),
    () => c.replyReview("accounts/1/locations/2", "r1/reply?x=1", "hi"),
    () => c.getLocation("locations/1/../../accounts/2"),
    () => c.deletePost("accounts/1/locations/2/localPosts/p1/extra"),
    () => c.performance("locations/1:fetchMultiDailyMetricsTimeSeries", [], "2027-01-01", "2027-01-02"),
  ]) assert.throws(fn, /invalid/);
  assert.equal(fetched, false);
});

test("media/post URL SSRF validation", () => {
  for (const bad of ["http://example.com/a.jpg", "https://localhost/a.jpg", "https://127.0.0.1/a.jpg",
      "https://10.0.0.5/a.jpg", "https://172.16.0.1/a.jpg", "https://192.168.1.1/a.jpg",
      "https://169.254.169.254/latest/meta-data", "https://[::1]/a.jpg", "https://[fe80::1]/a.jpg",
      "https://user:pass@example.com/a.jpg", "https://example.com:8443/a.jpg",
      "https://intranet/a.jpg", "https://foo.local/a.jpg", "javascript:alert(1)", "https://exa mple.com/a.jpg"])
    assert.equal(isPublicHttpsUrl(bad), false, bad);
  for (const good of ["https://example.com/a.jpg", "https://cdn.example.co.in/a.jpg?x=1",
      "https://8.8.8.8/a.jpg"])
    assert.equal(isPublicHttpsUrl(good), true, good);
  assert.ok(validateMedia({ sourceUrl: "https://169.254.169.254/x.jpg" }).errors.length);
  assert.ok(validatePost({ summary: "Hi there", callToAction: { actionType: "LEARN_MORE", url: "https://localhost/x" } }).length);
  assert.ok(validatePost({ summary: "Hi there", media: [{ sourceUrl: "http://example.com/x.jpg" }] }).length);
  assert.equal(validatePost({ summary: "Hi there", callToAction: { actionType: "SHOP", url: "https://example.com" } }).length, 0);
});

test("token encryption v2: round-trip, AAD binds client, tamper fails, legacy decrypts", async () => {
  const e = env();
  const stored = await enc(e, "c1", "refresh-token-value");
  assert.match(stored, /^v2:/);
  assert.equal(await dec(e, "c1", stored), "refresh-token-value");
  await assert.rejects(() => dec(e, "other-client", stored), /could not be decrypted/);
  const tampered = stored.slice(0, -4) + (stored.endsWith("AAAA") ? "BBBB" : "AAAA");
  await assert.rejects(() => dec(e, "c1", tampered), /could not be decrypted/);
  // Legacy format (raw master key, no AAD) still decrypts for existing clients.
  const key = await crypto.subtle.importKey("raw", Buffer.alloc(32, 7), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode("legacy-token"));
  const legacy = `${btoa(String.fromCharCode(...iv))}:${btoa(String.fromCharCode(...new Uint8Array(ct)))}`;
  assert.equal(await dec(e, "c1", legacy), "legacy-token");
  await assert.rejects(() => enc(env({ TOKEN_ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }), "c1", "x"),
    /exactly 32 bytes/);
});

test("connect link: signed, single-use, cannot retarget client, label not reflected as HTML", async () => {
  const e = env();
  // MCP bearer cannot mint connect links.
  let r = await worker.fetch(post("/connect-link", MCP, { client_id: "demo-client", label: "Demo Café" }), e);
  assert.equal(r.status, 401);
  r = await worker.fetch(post("/connect-link", APPR, { client_id: "demo-client", label: "<script>alert(1)</script>" }), e);
  assert.equal(r.status, 200);
  const { connect_url } = await r.json();
  const state = new URL(connect_url).searchParams.get("state");
  // Unsigned/forged state (old format) rejected.
  r = await worker.fetch(new Request(`https://x/connect?state=${btoa(JSON.stringify({ client_id: "demo-client" }))}`), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(new Request(connect_url), e);
  assert.equal(r.status, 302);
  assert.match(r.headers.get("location"), /accounts\.google\.com/);
  // Callback with stubbed Google token exchange.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ refresh_token: "rt-value" }) });
  try {
    const cb = `https://x/oauth/callback?code=abc&state=${encodeURIComponent(state)}`;
    r = await worker.fetch(new Request(cb), e);
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /text\/plain/);
    assert.equal(e.DB.tables.clients[0].id, "demo-client");
    assert.match(e.DB.tables.clients[0].refresh_token_enc, /^v2:/);
    assert.equal(await dec(e, "demo-client", e.DB.tables.clients[0].refresh_token_enc), "rt-value");
    // Replay of the same link cannot overwrite the stored token.
    r = await worker.fetch(new Request(cb), e);
    assert.equal(r.status, 400);
    // Tampered state cannot retarget to another client.
    const [payload, sig] = state.split(".");
    const forged = `${btoa(JSON.stringify({ client_id: "victim", label: "V", nonce: "n", exp: Date.now() + 9e9 }))
      .replace(/=+$/, "")}.${sig}`;
    r = await worker.fetch(new Request(`https://x/oauth/callback?code=abc&state=${encodeURIComponent(forged)}`), e);
    assert.equal(r.status, 400);
    assert.equal(e.DB.tables.clients.length, 1);
    void payload;
  } finally { globalThis.fetch = realFetch; }
});

test("pubsub: disabled without secret, wrong secret 401, right secret stores, bad body 400", async () => {
  const body = { message: { data: btoa(JSON.stringify({ review: 1 })) } };
  let r = await worker.fetch(post("/pubsub", null, body), env());
  assert.equal(r.status, 503);
  const e = env({ PUBSUB_SECRET: "pubsub-secret-value-123" });
  r = await worker.fetch(post("/pubsub", null, body), e);
  assert.equal(r.status, 401);
  r = await worker.fetch(new Request("https://x/pubsub?token=whatever",
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), e);
  assert.equal(r.status, 401); // query-string secret rejected even if correct
  r = await worker.fetch(new Request("https://x/pubsub",
    { method: "POST", headers: { "x-pubsub-secret": "pubsub-secret-value-123", "content-type": "application/json" }, body: JSON.stringify(body) }), e);
  assert.equal(r.status, 200);
  assert.equal(e.DB.tables.events.length, 1);
  r = await worker.fetch(new Request("https://x/pubsub", { method: "POST",
    headers: { "x-pubsub-secret": "pubsub-secret-value-123", "content-type": "application/json" },
    body: JSON.stringify({ message: { data: "!!!not-base64!!!" } }) }), e);
  assert.equal(r.status, 400);
});

test("body caps, malformed JSON, method restrictions, security headers", async () => {
  const e = env();
  let r = await worker.fetch(post("/approvals", APPR, "{not json"), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(post("/approvals", APPR, "x".repeat(70000)), e);
  assert.equal(r.status, 413);
  r = await worker.fetch(new Request("https://x/mcp"), e);
  assert.equal(r.status, 401, "unauthenticated GET /mcp is a discovery challenge");
  r = await worker.fetch(new Request("https://x/dashboard"), e);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  assert.match(r.headers.get("content-security-policy"), /default-src 'none'/);
  assert.equal(r.headers.get("cache-control"), "no-store");
});

test("XSS: dashboard/docs escape caller-shaped strings", () => {
  const evil = `<script>alert(1)</script><img src=x onerror=alert(2)>`;
  const dash = dashboardHtml({
    report: { summary: { averageRating: evil, total: 1, unreplied: 1, lowStarUnreplied: 0 },
      new_reviews: { count: 1 }, period_days: 7, text: evil },
    audit: { score: evil, grade: evil, missing: [{ id: evil, fix: evil }] },
    drafts: { count: 1, drafts: [{ stars: evil, reviewer: evil, language: evil, draft: evil }] } });
  assert.ok(!dash.includes("<script>alert"), "script tag escaped");
  assert.ok(!dash.includes("onerror=alert(2)>"), "img onerror escaped");
  const docs = docsHtml([{ name: evil, description: evil, inputSchema: { properties: { [evil]: {} } } }]);
  assert.ok(!docs.includes("<script>alert"));
});

test("error redaction: Google bodies and secrets never surface verbatim", () => {
  const e = new GbpError(400, { error: { status: "INVALID_ARGUMENT",
    message: "bad access_token=ya29.secretvalue123 refresh_token: 1//supersecretvalue" } });
  assert.ok(!e.message.includes("ya29.secretvalue123"));
  assert.ok(!e.message.includes("supersecretvalue"));
  assert.equal(e.body, undefined);
  assert.ok(!redactSecrets("Authorization: Bearer abcdefghijklmnop").includes("abcdefghijklmnop"));
});

test("scheduler: atomic claim prevents double-publish; demo rows blocked; transient requeues", async () => {
  const e = env();
  const due = new Date(Date.now() - 1000).toISOString();
  e.DB.tables.scheduled.push({ id: "s1", client_id: "c1", account_location: "accounts/1/locations/2",
    post_json: JSON.stringify({ summary: "Brunch" }), publish_at: due, status: "queued", attempts: 0 });
  let posts = 0;
  const slow = { clientFor: async () => ({ createPost: async () => {
    posts++; await new Promise(r => setTimeout(r, 30)); return { name: "p1" }; } }) };
  const [a, b] = await Promise.all([runScheduler(e, slow), runScheduler(e, slow)]);
  assert.equal(posts, 1, "overlapping cron runs publish once");
  assert.equal(e.DB.tables.scheduled[0].status, "published");
  void a; void b;
  // Demo row can never publish.
  const e2 = env();
  e2.DB.tables.scheduled.push({ id: "s2", client_id: "demo", account_location: "accounts/demo/locations/demo-cafe",
    post_json: JSON.stringify({ summary: "Brunch" }), publish_at: due, status: "queued", attempts: 0 });
  const out2 = await runScheduler(e2, { clientFor: async () => ({ createPost: async () => ({}) }) });
  assert.equal(out2.results[0].status, "failed");
  // Transient 429 requeues with attempts, then fails after max attempts.
  const e3 = env();
  e3.DB.tables.scheduled.push({ id: "s3", client_id: "c1", account_location: "accounts/1/locations/2",
    post_json: JSON.stringify({ summary: "Brunch" }), publish_at: due, status: "queued", attempts: 0 });
  const flaky = { clientFor: async () => ({ createPost: async () => {
    throw Object.assign(new Error("quota"), { status: 429 }); } }) };
  const out3 = await runScheduler(e3, flaky);
  assert.equal(out3.results[0].status, "requeued");
  assert.equal(e3.DB.tables.scheduled[0].attempts, 1);
});

test("rate limit: repeated failed auth from one IP gets 429", async () => {
  const e = env(); const ip = "203.0.113.99";
  let last;
  for (let i = 0; i < 35; i++)
    last = await worker.fetch(post("/mcp", "wrong-token-value-1234", { method: "tools/list" }, ip), e);
  assert.equal(last.status, 429);
});

test("onboarding for unconnected client returns checklist, not an exception", async () => {
  const out = await callTool(env(), "gbp_onboarding_status", { client_id: "newcafe" });
  assert.equal(out.ready, false);
  assert.match(out.next_step, /connect/i);
});

test("voice config: unknown client and invalid enums rejected", async () => {
  const e = env(); seedClient(e);
  await assert.rejects(() => callTool(e, "gbp_set_client_voice",
    { client_id: "ghost", voice: { tone: "warm" } }), /unknown client/);
  await assert.rejects(() => callTool(e, "gbp_set_client_voice",
    { client_id: "c1", voice: { tone: "rude" } }), /tone/);
  const ok = await callTool(e, "gbp_set_client_voice",
    { client_id: "c1", voice: { tone: "warm", language: "hinglish", signoff: "x".repeat(200) } });
  assert.equal(ok.voice.signoff.length, 80);
});

test("round2: SSRF trailing-dot and mapped-IPv6 bypasses blocked", () => {
  for (const u of ["https://localhost./x", "https://foo.localhost./x",
    "https://metadata.google.internal./x", "https://intranet./x",
    "https://[::ffff:127.0.0.1]/x", "https://[::ffff:a9fe:a9fe]/x",
    "https://192.0.0.1/x", "https://198.18.0.1/x", "https://192.0.2.1/x"])
    assert.equal(isPublicHttpsUrl(u), false, u);
  assert.equal(isPublicHttpsUrl("https://example.com/x.jpg"), true);
});

test("round2: canonicalStringify depth cap fails cleanly", () => {
  let deep = {}; let cur = deep;
  for (let i = 0; i < 100; i++) { cur.a = {}; cur = cur.a; }
  assert.throws(() => canonicalStringify(deep), /nested too deeply/);
});

test("round2: reserved demo slug cannot mint connect link; connected client needs reconnect:true", async () => {
  const e = env(); seedClient(e);
  let r = await worker.fetch(post("/connect-link", APPR, { client_id: "demo" }), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(post("/connect-link", APPR, { client_id: "c1" }), e);
  assert.equal(r.status, 409);
  r = await worker.fetch(post("/connect-link", APPR, { client_id: "c1", reconnect: true }), e);
  assert.equal(r.status, 400, "reconnect link must be bound to expected_email");
  r = await worker.fetch(post("/connect-link", APPR,
    { client_id: "c1", reconnect: true, expected_email: "owner@example.com" }), e);
  assert.equal(r.status, 200);
});

test("round2: approvals validate payload and echo target", async () => {
  const e = env(); seedClient(e);
  let r = await worker.fetch(post("/approvals", APPR,
    { tool: "gbp_reply_review", payload: { client_id: "ghost", account_location: "accounts/1/locations/2", review_id: "r1", comment: "Thanks" } }), e);
  assert.equal(r.status, 400);
  r = await worker.fetch(post("/approvals", APPR,
    { tool: "gbp_reply_review", payload: { client_id: "c1", account_location: "accounts/1/locations/2", review_id: "r1", comment: "Thanks" } }), e);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.client_id, "c1"); assert.match(j.summary, /intended business/);
});

test("round3: nested offer/attribute/location URLs validated", async () => {
  assert.ok(validatePost({ summary: "Sale now on", topicType: "OFFER",
    offer: { redeemOnlineUrl: "javascript:alert(1)" } }).length);
  assert.ok(validatePost({ summary: "Sale now on", topicType: "OFFER",
    offer: { redeemOnlineUrl: "http://169.254.169.254/latest" } }).length);
  assert.ok(validatePost({ summary: "Event soon", event: { title: "X", schedule: {} },
    callToAction: { actionType: "BOOK", url: "https://example.com/book" } }).length === 0);
  const e = env(); e.DB.tables.clients.push({ id: "c1", label: "C1", revoked: 0 });
  const appr = payload => worker.fetch(post("/approvals", APPR, payload), e);
  let r = await appr({ tool: "gbp_update_attributes", payload: { client_id: "c1", location: "locations/2",
    attributes: [{ name: "attributes/url_book", values: [{ url: "data:text/html,hi" }] }] } });
  assert.equal(r.status, 400);
  r = await appr({ tool: "gbp_update_location", payload: { client_id: "c1", location: "locations/2",
    update_mask: "websiteUri", patch: { websiteUri: "https://example.com", metadata: { mapsUri: "http://localhost/admin" } } } });
  assert.equal(r.status, 400);
});

test("round3: redaction covers query secrets, github/sk keys, generic secret=", () => {
  const out = redactSecrets("GET /pubsub?token=abc123secret&x=1 state=xyz789 code=authcode1 " +
    "pubsub_secret=hunter2value ghp_1234567890abcdefghij sk-1234567890abcdefgh");
  for (const leak of ["abc123secret", "xyz789", "authcode1", "hunter2value", "ghp_1234", "sk-1234"])
    assert.ok(!out.includes(leak), leak);
});

test("round3: approval preview shows exact content, redacted", async () => {
  const e = env(); e.DB.tables.clients.push({ id: "c1", label: "C1", revoked: 0 });
  const r = await worker.fetch(post("/approvals", APPR, { tool: "gbp_reply_review",
    payload: { client_id: "c1", account_location: "accounts/1/locations/2", review_id: "r1",
      comment: "Thank you for visiting us" } }), e);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.match(j.preview, /Thank you for visiting us/);
  assert.match(j.summary, /intended business/);
});

test("round3: connect link ttl capped 72h, expected_email binds account", async () => {
  const e = env();
  let r = await worker.fetch(post("/connect-link", APPR,
    { client_id: "c9", ttl_hours: 9999, expected_email: "Owner@Example.com" }), e);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.ok(Date.parse(j.expires_at) - Date.now() <= 72 * 36e5 + 60e3);
  assert.equal(j.expected_email, "owner@example.com");
  const state = new URL(j.connect_url).searchParams.get("state");
  r = await worker.fetch(new Request(j.connect_url), e);
  assert.equal(r.status, 302);
  assert.match(decodeURIComponent(r.headers.get("location")), /login_hint=owner@example\.com/);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => String(url).includes("userinfo")
    ? { ok: true, json: async () => ({ email: "someone-else@example.com", email_verified: true }) }
    : { ok: true, json: async () => ({ refresh_token: "rt", access_token: "at" }) };
  try {
    r = await worker.fetch(new Request(`https://x/oauth/callback?code=abc&state=${encodeURIComponent(state)}`), e);
    assert.equal(r.status, 403);
    assert.equal(e.DB.tables.clients.length, 0);
  } finally { globalThis.fetch = realFetch; }
  r = await worker.fetch(post("/connect-link", APPR, { client_id: "c10", expected_email: "not-an-email" }), e);
  assert.equal(r.status, 400);
});
