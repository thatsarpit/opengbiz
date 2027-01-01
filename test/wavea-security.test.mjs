// Wave A security (M1 approval preview, M2 client binding, M3/M4 subsets).
// Dummy credentials/data only; no network (fetch stubbed where needed).
import { test } from "node:test"; import assert from "node:assert";
import worker, { callTool, enc, parseAllowedResources, resourceMatches } from "../src/worker.mjs";
import { runScheduler } from "../src/scheduler.mjs";
import { canonicalStringify } from "../src/security.mjs";

function fakeDb({ noBindingColumn = false } = {}) {
  const tables = { clients: [], approvals: [], audit: [], scheduled: [], voice: [], events: [], nonces: [] };
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      if (/allowed_resources/.test(sql) && noBindingColumn) throw new Error("no such column: allowed_resources");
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
      else if (/UPDATE gbp_clients SET allowed_resources/.test(sql)) {
        if (noBindingColumn) throw new Error("no such column: allowed_resources");
        const c = tables.clients.find(x => x.id === this.args[1]);
        if (c) c.allowed_resources = this.args[0];
        return { meta: { changes: c ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_connect_nonces/.test(sql))
        tables.nonces.push({ nonce_hash: this.args[0], client_id: this.args[1], expires_at: this.args[2], used: 0 });
      else if (/UPDATE gbp_connect_nonces SET used=1 WHERE client_id/.test(sql)) {
        let n = 0; for (const x of tables.nonces) if (x.client_id === this.args[0] && !x.used) { x.used = 1; n++; }
        return { meta: { changes: n } }; }
      else if (/UPDATE gbp_connect_nonces SET used=1/.test(sql)) {
        const r = tables.nonces.find(x => x.nonce_hash === this.args[0] && x.client_id === this.args[1] &&
          !x.used && x.expires_at > this.args[2]);
        if (r) r.used = 1; return { meta: { changes: r ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_clients/.test(sql)) {
        tables.clients = tables.clients.filter(c => c.id !== this.args[0]);
        tables.clients.push({ id: this.args[0], label: this.args[1], refresh_token_enc: this.args[2], google_email: this.args[3] ?? null,
          revoked: 0, created_at: "2027-01-01 00:00:00", allowed_resources: null }); }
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
      else if (/UPDATE gbp_scheduled_posts SET status='failed'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[2] && s.status === "publishing");
        if (r) { r.status = "failed"; r.attempts = this.args[0]; } }
      else if (/INSERT INTO gbp_events\(payload,message_id\)/.test(sql)) {
        if (this.args[1] && tables.events.some(x => x.message_id === this.args[1]))
          throw new Error("UNIQUE constraint failed: gbp_events.message_id");
        tables.events.push({ payload: this.args[0], message_id: this.args[1] }); }
      else if (/INSERT INTO gbp_events/.test(sql)) tables.events.push({ payload: this.args[0], message_id: null });
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const MCP = "test-mcp-bearer-token-123", APPR = "test-approval-bearer-456";
const env = (over = {}, dbOpts) => ({ DB: fakeDb(dbOpts), MCP_BEARER_TOKEN: MCP, APPROVAL_BEARER_TOKEN: APPR,
  GOOGLE_APP_STATUS: "testing", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ...over });
let ipSeq = 0;
const post = (path, token, body, ip) => new Request(`https://x${path}`, { method: "POST",
  headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
    "content-type": "application/json", "cf-connecting-ip": ip || `198.51.100.${++ipSeq % 250}` },
  body: typeof body === "string" ? body : JSON.stringify(body) });
const seed = (e, id, label, allowed = null) => e.DB.tables.clients.push(
  { id, label, created_at: "2027-01-01 00:00:00", revoked: 0, refresh_token_enc: "x",
    allowed_resources: allowed === null ? null : JSON.stringify(allowed) });
const mint = async (e, tool, payload) => {
  const r = await worker.fetch(post("/approvals", APPR, { tool, payload }), e);
  return { status: r.status, body: await r.json() };
};

// ---------- M1: full payload preview ----------
test("M1: media description, post media/event/offer, attribute values, long patch all visible verbatim", async () => {
  const e = env(); seed(e, "c1", "Cafe One");
  const desc = "front counter " + "warm light ".repeat(35) + "TAIL-MARKER-DESC";
  let { status, body } = await mint(e, "gbp_upload_media", { client_id: "c1",
    account_location: "accounts/1/locations/2",
    media: { sourceUrl: "https://example.com/front.jpg", description: desc } });
  assert.equal(status, 200);
  assert.ok(body.preview.includes(desc), "full media description in preview");
  assert.equal(body.payload.media.description, desc);
  assert.equal(body.executed_payload.media.description, desc);
  assert.equal(body.executed_payload.media.locationAssociation.category, "ADDITIONAL", "default category shown as executed");
  assert.equal(body.canonical_payload, canonicalStringify({ tool: "gbp_upload_media", payload: body.payload }));

  const offerPost = { summary: "Festive offer week at the cafe", topicType: "OFFER", languageCode: "en-IN",
    callToAction: { actionType: "SHOP", url: "https://example.com/shop-now" },
    media: [{ mediaFormat: "PHOTO", sourceUrl: "https://example.com/offer-photo.jpg" }],
    offer: { couponCode: "FEST50XYZ", redeemOnlineUrl: "https://example.com/redeem-here",
      termsConditions: "One per table. " + "terms ".repeat(60) + "TAIL-MARKER-TERMS" } };
  ({ status, body } = await mint(e, "gbp_create_post",
    { client_id: "c1", account_location: "accounts/1/locations/2", post: offerPost }));
  assert.equal(status, 200);
  for (const needle of ["https://example.com/offer-photo.jpg", "FEST50XYZ", "https://example.com/redeem-here",
      "TAIL-MARKER-TERMS", "en-IN", "https://example.com/shop-now"])
    assert.ok(body.preview.includes(needle), `preview shows ${needle}`);
  assert.deepEqual(body.payload.post, offerPost);

  const eventPost = { summary: "Live music night", topicType: "EVENT", alertType: "COVID_19",
    event: { title: "Acoustic Friday XYZ", schedule: { startDate: { year: 2027, month: 1, day: 8 } } } };
  ({ status, body } = await mint(e, "gbp_create_post",
    { client_id: "c1", account_location: "accounts/1/locations/2", post: eventPost }));
  assert.equal(status, 200);
  assert.ok(body.preview.includes("Acoustic Friday XYZ") && body.preview.includes("COVID_19"));

  ({ status, body } = await mint(e, "gbp_update_attributes", { client_id: "c1", location: "locations/2",
    attributes: [{ name: "attributes/url_book", uriValues: [{ uri: "https://example.com/book-now-xyz" }] },
                 { name: "attributes/has_wifi", values: [true] }] }));
  assert.equal(status, 200);
  assert.ok(body.preview.includes("https://example.com/book-now-xyz"), "attribute uri value visible");
  assert.ok(body.preview.includes("has_wifi") && body.preview.includes("true"), "attribute values visible");

  const patch = { profile: { description: "Neighbourhood cafe. " + "fresh bakes ".repeat(40) + "TAIL-MARKER-PATCH" },
    openInfo: { status: "CLOSED_PERMANENTLY" }, latlng: { latitude: 21.123456, longitude: 79.654321 } };
  ({ status, body } = await mint(e, "gbp_update_location", { client_id: "c1", location: "locations/2",
    update_mask: "profile.description,openInfo,latlng", patch }));
  assert.equal(status, 200);
  assert.ok(body.preview.length > 600 && body.preview.includes("TAIL-MARKER-PATCH"), "no 280-char clip");
  assert.ok(body.preview.includes("CLOSED_PERMANENTLY") && body.preview.includes("21.123456"));

  const comment = "Thank you for the kind words. " + "We loved hosting you. ".repeat(25) + "TAIL-MARKER-REPLY";
  ({ status, body } = await mint(e, "gbp_reply_review", { client_id: "c1",
    account_location: "accounts/1/locations/2", review_id: "r1", comment }));
  assert.equal(status, 200);
  assert.ok(body.preview.includes(comment), "full reply comment in preview");
});

test("M1: update_post default mask preview matches execution (summary, not all)", async () => {
  const e = env(); seed(e, "c1", "Cafe One");
  const { status, body } = await mint(e, "gbp_update_post", { client_id: "c1",
    post_name: "accounts/1/locations/2/localPosts/p1",
    post: { summary: "Updated summary", topicType: "STANDARD" } });
  assert.equal(status, 200);
  assert.match(body.preview, /summary \(default/);
  assert.ok(!/fields all/.test(body.preview));
  assert.equal(body.executed_payload.update_mask, "summary");
});

test("M1: unknown keys rejected at mint and execution; body-name mismatch and bad enums rejected", async () => {
  const e = env(); seed(e, "c1", "Cafe One");
  const cases = [
    ["gbp_create_post", { client_id: "c1", account_location: "accounts/1/locations/2",
      post: { summary: "Hi there" }, sneaky: "x" }],
    ["gbp_create_post", { client_id: "c1", account_location: "accounts/1/locations/2",
      post: { summary: "Hi there" }, approval_id: "pre-baked" }],
    ["gbp_create_post", { client_id: "c1", account_location: "accounts/1/locations/2",
      post: { summary: "Hi there", searchUrl: "https://example.com/x" } }],
    ["gbp_create_post", { client_id: "c1", account_location: "accounts/1/locations/2",
      post: { summary: "Hi there", alertType: "BOGUS" } }],
    ["gbp_create_post", { client_id: "c1", account_location: "accounts/1/locations/2",
      post: { summary: "Hi there", media: [{ mediaFormat: "VIDEO", sourceUrl: "https://example.com/v.mp4" }] } }],
    ["gbp_update_post", { client_id: "c1", post_name: "accounts/1/locations/2/localPosts/p1",
      post: { name: "accounts/9/locations/9/localPosts/p9", summary: "Hi there" } }],
    ["gbp_update_location", { client_id: "c1", location: "locations/2", update_mask: "title",
      patch: { name: "locations/99", title: "Other" } }],
    ["gbp_update_location", { client_id: "c1", location: "locations/2", update_mask: "title",
      patch: { title: "Ok", hiddenField: 1 } }],
    ["gbp_upload_media", { client_id: "c1", account_location: "accounts/1/locations/2",
      media: { sourceUrl: "https://example.com/a.jpg", dataUrl: "x" } }],
    ["gbp_update_attributes", { client_id: "c1", location: "locations/2",
      attributes: [{ name: "attributes/has_wifi", values: [true], extra: 1 }] }],
  ];
  for (const [tool, payload] of cases) {
    const { status, body } = await mint(e, tool, payload);
    assert.equal(status, 400, `${tool} ${JSON.stringify(payload).slice(0, 80)}`);
    assert.ok(body.error.code, "structured error");
    await assert.rejects(() => callTool(e, tool, { ...payload, approval_id: "x" }),
      err => !!err.code, "execution also rejects before approval consumption");
  }
  assert.equal(e.DB.tables.approvals.length, 0, "nothing minted for unknown-key payloads");
});

// ---------- M2: client -> location binding ----------
test("M2: bound client A cannot mint/write/read client B's location; own location ok; legacy warns", async () => {
  const e = env();
  seed(e, "client-a", "Cafe A", ["accounts/1/locations/2"]);
  seed(e, "client-b", "Cafe B", ["accounts/1/locations/3"]);
  seed(e, "legacy", "Legacy Cafe"); // unbound
  const postFor = (client_id, loc) => ({ client_id, account_location: `accounts/1/locations/${loc}`,
    post: { summary: "Hello from cafe" } });

  let r = await mint(e, "gbp_create_post", postFor("client-a", 3));
  assert.equal(r.status, 400); assert.equal(r.body.error.code, "tenant_binding_mismatch");
  r = await mint(e, "gbp_create_post", postFor("client-a", 2));
  assert.equal(r.status, 200);
  assert.equal(r.body.binding.mode, "bound"); assert.equal(r.body.binding.matched, true);
  assert.deepEqual(r.body.warnings, []);
  assert.equal(r.body.client_label, "Cafe A");
  assert.match(r.body.summary, /Cafe A/); assert.match(r.body.summary, /accounts\/1\/locations\/2/);

  r = await mint(e, "gbp_create_post", postFor("legacy", 3));
  assert.equal(r.status, 200, "legacy unbound still works (backwards compatible)");
  assert.equal(r.body.binding.mode, "legacy_unbound");
  assert.match(r.body.warnings[0], /no location allowlist/);

  // Location-only tools and post/media names are bound too.
  r = await mint(e, "gbp_update_location", { client_id: "client-a", location: "locations/3",
    update_mask: "title", patch: { title: "Hijack" } });
  assert.equal(r.status, 400); assert.equal(r.body.error.code, "tenant_binding_mismatch");
  r = await mint(e, "gbp_delete_post", { client_id: "client-a",
    post_name: "accounts/1/locations/3/localPosts/p1" });
  assert.equal(r.status, 400);
  r = await mint(e, "gbp_set_notifications", { client_id: "client-b", account: "accounts/1",
    pubsub_topic: "projects/demo-proj/topics/reviews" });
  assert.equal(r.status, 200, "account target matches an account_location binding under it");

  // Reads: B's reviews/performance under A's client_id refused before Google.
  await assert.rejects(() => callTool(e, "gbp_list_reviews",
    { client_id: "client-a", account_location: "accounts/1/locations/3" }),
    err => err.code === "tenant_binding_mismatch");
  await assert.rejects(() => callTool(e, "gbp_performance",
    { client_id: "client-a", location: "locations/3" }),
    err => err.code === "tenant_binding_mismatch");
  await assert.rejects(() => callTool(e, "gbp_list_locations",
    { client_id: "client-a", account: "accounts/9" }),
    err => err.code === "tenant_binding_mismatch");
});

test("M2: binding tightened after mint blocks execution without burning approval; [] denies all", async () => {
  const e = env(); seed(e, "c1", "Cafe One");
  const payload = { client_id: "c1", account_location: "accounts/1/locations/2",
    post: { summary: "Scheduled hello" }, publish_at: new Date(Date.now() + 864e5).toISOString() };
  const { body } = await mint(e, "gbp_schedule_post", payload);
  e.DB.tables.clients[0].allowed_resources = JSON.stringify(["accounts/1/locations/99"]);
  await assert.rejects(() => callTool(e, "gbp_schedule_post", { ...payload, approval_id: body.approval_id }),
    err => err.code === "tenant_binding_mismatch");
  assert.equal(e.DB.tables.approvals[0].used, 0, "approval not burned by binding refusal");
  e.DB.tables.clients[0].allowed_resources = "[]";
  const r = await mint(e, "gbp_create_post", { client_id: "c1",
    account_location: "accounts/1/locations/2", post: { summary: "Hi there" } });
  assert.equal(r.status, 400, "bound-to-nothing denies targeted writes");
});

test("M2: /client-bindings sets/clears/validates; MCP token cannot; pre-migration is clean 503 + legacy", async () => {
  const e = env(); seed(e, "c1", "Cafe One");
  let r = await worker.fetch(post("/client-bindings", MCP,
    { client_id: "c1", allowed_resources: ["accounts/1/locations/2"] }), e);
  assert.equal(r.status, 401, "agent token cannot widen its own binding");
  r = await worker.fetch(post("/client-bindings", APPR,
    { client_id: "c1", allowed_resources: ["accounts/1/locations/2", "locations/2"] }), e);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).binding.mode, "bound");
  assert.equal(e.DB.tables.clients[0].allowed_resources, '["accounts/1/locations/2","locations/2"]');
  const status = await callTool(e, "gbp_client_status", { client_id: "c1" });
  assert.deepEqual(status.binding.allowed_resources, ["accounts/1/locations/2", "locations/2"]);
  for (const bad of [["../etc"], ["accounts/1/locations/2/extra"], "accounts/1", [42]]) {
    r = await worker.fetch(post("/client-bindings", APPR, { client_id: "c1", allowed_resources: bad }), e);
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  r = await worker.fetch(post("/client-bindings", APPR, { client_id: "ghost", allowed_resources: [] }), e);
  assert.equal(r.status, 404);
  r = await worker.fetch(post("/client-bindings", APPR, { client_id: "c1", allowed_resources: null }), e);
  assert.equal(r.status, 200); assert.equal((await r.json()).binding.mode, "legacy_unbound");

  // Pre-migration DB (no column): writes still work legacy-unbound, setting a
  // binding is a clean migration_required instead of a 500.
  const e2 = env({}, { noBindingColumn: true }); seed(e2, "c1", "Cafe One");
  const m = await mint(e2, "gbp_create_post", { client_id: "c1",
    account_location: "accounts/1/locations/2", post: { summary: "Hi there" } });
  assert.equal(m.status, 200); assert.equal(m.body.binding.mode, "legacy_unbound");
  r = await worker.fetch(post("/client-bindings", APPR,
    { client_id: "c1", allowed_resources: ["accounts/1/locations/2"] }), e2);
  assert.equal(r.status, 503); assert.equal((await r.json()).error.code, "migration_required");

  // Corrupt stored binding fails closed.
  const e3 = env(); seed(e3, "c1", "Cafe One");
  e3.DB.tables.clients[0].allowed_resources = "not-json";
  const m3 = await mint(e3, "gbp_create_post", { client_id: "c1",
    account_location: "accounts/1/locations/2", post: { summary: "Hi there" } });
  assert.equal(m3.status, 400); assert.equal(m3.body.error.code, "tenant_binding_invalid");
});

test("M2: resource matching semantics + bound read of own location succeeds (stubbed Google)", async () => {
  assert.equal(parseAllowedResources(null), null);
  assert.deepEqual(parseAllowedResources('["locations/2","locations/2"]'), ["locations/2"]);
  assert.throws(() => parseAllowedResources('["nope"]'), /corrupt/);
  assert.ok(resourceMatches(["locations/2"], "accounts/9/locations/2"));
  assert.ok(resourceMatches(["accounts/1/locations/2"], "locations/2"));
  assert.ok(resourceMatches(["accounts/1"], "accounts/1/locations/7"));
  assert.ok(!resourceMatches(["accounts/1/locations/2"], "accounts/1/locations/3"));
  assert.ok(!resourceMatches([], "accounts/1/locations/2"));

  const e = env(); seed(e, "client-a", "Cafe A", ["accounts/1/locations/2"]);
  e.DB.tables.clients[0].refresh_token_enc = await enc(e, "client-a", "rt-value");
  const realFetch = globalThis.fetch; const seen = [];
  globalThis.fetch = async url => { seen.push(String(url));
    if (String(url).includes("oauth2.googleapis.com/token"))
      return { ok: true, json: async () => ({ access_token: "at" }) };
    return { ok: true, text: async () => JSON.stringify({ reviews: [
      { name: "accounts/1/locations/2/reviews/r1", starRating: "FIVE", comment: "Great" }] }) }; };
  try {
    const out = await callTool(e, "gbp_list_reviews",
      { client_id: "client-a", account_location: "accounts/1/locations/2" });
    assert.equal(out.summary.total, 1);
    await assert.rejects(() => callTool(e, "gbp_list_reviews",
      { client_id: "client-a", account_location: "accounts/1/locations/3" }),
      err => err.code === "tenant_binding_mismatch");
    assert.ok(!seen.some(u => u.includes("locations/3")), "Google never called for cross-client read");
  } finally { globalThis.fetch = realFetch; }
});

test("M2: scheduled publish re-checks binding", async () => {
  const e = env();
  e.DB.tables.scheduled.push({ id: "s1", client_id: "c1", account_location: "accounts/1/locations/3",
    post_json: JSON.stringify({ summary: "Brunch" }),
    publish_at: new Date(Date.now() - 1000).toISOString(), status: "queued", attempts: 0 });
  let published = 0;
  const out = await runScheduler(e, {
    clientFor: async () => ({ createPost: async () => { published++; return {}; } }),
    checkBinding: async () => { throw Object.assign(new Error("not bound"), { code: "tenant_binding_mismatch" }); },
  });
  assert.equal(published, 0);
  assert.equal(out.results[0].status, "failed");
});

// ---------- M3 subset: pubsub dedupe / JSON / auth-fail limiter ----------
test("M3: pubsub dedupes messageId, rejects non-JSON data, auth failures rate-limit, valid secret unaffected", async () => {
  const e = env({ PUBSUB_SECRET: "pubsub-secret-value-123" });
  const send = (secret, body, ip) => worker.fetch(new Request("https://x/pubsub", { method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip || `198.51.101.${++ipSeq % 250}`,
      ...(secret ? { "x-pubsub-secret": secret } : {}) }, body: JSON.stringify(body) }), e);
  const msg = id => ({ message: { messageId: id, data: btoa(JSON.stringify({ review: 1 })) } });
  let r = await send("pubsub-secret-value-123", msg("m-1"));
  assert.equal(r.status, 200); assert.equal((await r.json()).message_id, "m-1");
  r = await send("pubsub-secret-value-123", msg("m-1"));
  assert.equal(r.status, 200); assert.equal((await r.json()).deduped, true);
  assert.equal(e.DB.tables.events.length, 1, "replay stored once");
  r = await send("pubsub-secret-value-123", { message: { messageId: "m-2", data: btoa("not json at all") } });
  assert.equal(r.status, 400, "non-JSON payload rejected");
  assert.equal(e.DB.tables.events.length, 1);
  const ip = "203.0.113.77";
  for (let i = 0; i < 32; i++) r = await send("wrong-secret-value-123", msg("m-3"), ip);
  assert.equal(r.status, 429, "repeated bad secrets rate-limited");
  r = await send("pubsub-secret-value-123", msg("m-4"), ip);
  assert.equal(r.status, 200, "valid secret never locked out by failures");
});

// ---------- M4 subset: verified email, revoke on rejection, redirect headers ----------
test("M4: email_verified must be true; rejected grant revoked; /connect 302 carries security headers", async () => {
  const e = env();
  let r = await worker.fetch(post("/connect-link", APPR,
    { client_id: "c9", expected_email: "owner@example.com" }), e);
  assert.equal(r.status, 200);
  const { connect_url } = await r.json();
  r = await worker.fetch(new Request(connect_url,
    { headers: { "cf-connecting-ip": `198.51.102.${++ipSeq % 250}` } }), e);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("referrer-policy"), "no-referrer");
  assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  const state = new URL(connect_url).searchParams.get("state");
  const realFetch = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, opt) => { calls.push({ url: String(url), body: String(opt?.body || "") });
    if (String(url).includes("userinfo"))
      return { ok: true, json: async () => ({ email: "owner@example.com" }) }; // email_verified absent
    if (String(url).includes("/revoke")) return { ok: true, json: async () => ({}) };
    return { ok: true, json: async () => ({ refresh_token: "rt-rejected", access_token: "at" }) }; };
  try {
    r = await worker.fetch(new Request(`https://x/oauth/callback?code=abc&state=${encodeURIComponent(state)}`,
      { headers: { "cf-connecting-ip": `198.51.102.${++ipSeq % 250}` } }), e);
    assert.equal(r.status, 403, "absent email_verified no longer passes");
    assert.equal(e.DB.tables.clients.length, 0, "nothing stored");
    const revoke = calls.find(c => c.url.includes("/revoke"));
    assert.ok(revoke && revoke.body.includes("rt-rejected"), "just-obtained grant revoked");
  } finally { globalThis.fetch = realFetch; }
});

test("M2: binding DB failure fails closed; profile audit never picks another client's location", async () => {
  const e = env(); seed(e, "c1", "Cafe One", ["accounts/1/locations/2"]);
  const origPrepare = e.DB.prepare;
  e.DB.prepare = sql => /allowed_resources/.test(sql)
    ? { bind: () => ({ first: async () => { throw new Error("D1 unavailable"); } }) }
    : origPrepare(sql);
  const m = await mint(e, "gbp_create_post", { client_id: "c1",
    account_location: "accounts/1/locations/2", post: { summary: "Hi there" } });
  assert.equal(m.status, 400); assert.equal(m.body.error.code, "tenant_binding_unavailable");
  e.DB.prepare = origPrepare;

  e.DB.tables.clients[0].refresh_token_enc = await enc(e, "c1", "rt-value");
  const realFetch = globalThis.fetch;
  globalThis.fetch = async url => {
    if (String(url).includes("oauth2.googleapis.com/token"))
      return { ok: true, json: async () => ({ access_token: "at" }) };
    return { ok: true, text: async () => JSON.stringify({ locations: [
      { name: "locations/3", title: "Cafe B (other client)" },
      { name: "locations/2", title: "Cafe One", profile: { description: "x".repeat(120) } }] }) }; };
  try {
    const out = await callTool(e, "gbp_profile_audit", { client_id: "c1", account: "accounts/1" });
    assert.equal(out.location, "Cafe One", "bound client's audit skips other locations under the account");
  } finally { globalThis.fetch = realFetch; }
});
