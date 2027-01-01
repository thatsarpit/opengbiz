import { test } from "node:test"; import assert from "node:assert";
import { draftReply, bulkDrafts, detectLanguage } from "../src/templates.mjs";
import { profileAudit } from "../src/audit-profile.mjs";
import { competitorSnapshot, DEMO_COMPETITORS } from "../src/competitor.mjs";
import { validateScheduledPost, runScheduler } from "../src/scheduler.mjs";
import { onboardingStatus, tokenAlerts, validateMedia } from "../src/onboarding.mjs";
import { demoClient, demoReviews, demoLocation, demoMedia, demoPosts } from "../src/mock.mjs";
import worker, { TOOLS, callTool } from "../src/worker.mjs";

// Minimal in-memory D1 stub covering the SQL shapes the worker uses.
function fakeDb() {
  const tables = { clients: [], approvals: [], audit: [], scheduled: [], voice: [], events: [] };
  const stmt = (sql) => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      if (/SELECT connection_epoch, revoked FROM gbp_clients/.test(sql)) {
        const c = tables.clients.find(x => x.id === this.args[0]);
        return c ? { connection_epoch: c.connection_epoch ?? 1, revoked: c.revoked } : null; }
      if (/FROM gbp_clients WHERE id=\? AND revoked=0/.test(sql)) return tables.clients.find(c => c.id === this.args[0] && !c.revoked) || null;
      if (/FROM gbp_clients WHERE id=\?/.test(sql)) return tables.clients.find(c => c.id === this.args[0]) || null;
      if (/FROM gbp_approvals/.test(sql)) return tables.approvals.find(x => x.id === this.args[0]) || null;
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
      else if (/INSERT INTO gbp_approvals/.test(sql)) tables.approvals.push({ id: this.args[0], payload_hash: this.args[1], expires_at: this.args[2], client_id: this.args[3] ?? null, connection_epoch: this.args[4] ?? null, used: 0 });
      else if (/UPDATE gbp_approvals SET used=1/.test(sql)) {
        const r = tables.approvals.find(x => x.id === this.args[0] && !x.used &&
          x.payload_hash === this.args[1] && x.expires_at > this.args[2]);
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
        const r = tables.scheduled.find(s => s.id === this.args[1] && s.status === "publishing"); if (r) r.status = "published"; }
      else if (/UPDATE gbp_scheduled_posts SET status='queued'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[3] && s.status === "publishing");
        if (r) { r.status = "queued"; r.publish_at = this.args[0]; r.attempts = this.args[1]; } }
      else if (/UPDATE gbp_scheduled_posts SET status='failed'/.test(sql)) {
        const r = tables.scheduled.find(s => s.id === this.args[2] && s.status === "publishing");
        if (r) { r.status = "failed"; r.attempts = this.args[0]; } }
      else if (/INSERT INTO gbp_client_voice/.test(sql)) {
        const v = { client_id: this.args[0], tone: this.args[1], language: this.args[2], signoff: this.args[3], business_name: this.args[4] };
        tables.voice = tables.voice.filter(x => x.client_id !== v.client_id); tables.voice.push(v); }
      else if (/INSERT INTO gbp_events/.test(sql)) tables.events.push(this.args);
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const env = () => ({ DB: fakeDb(), MCP_BEARER_TOKEN: "test-mcp-bearer-token-123",
  APPROVAL_BEARER_TOKEN: "test-approval-bearer-456", GOOGLE_APP_STATUS: "testing",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") });

test("templates: language detect + voice drafts + bulk low-star first", () => {
  assert.equal(detectLanguage("Khana bahut accha tha"), "hinglish");
  assert.equal(detectLanguage("बहुत अच्छा"), "hi");
  assert.equal(detectLanguage("Great place"), "en");
  const d = draftReply(demoReviews[6], { business_name: "Demo Café" });
  assert.equal(d.language, "hinglish"); assert.match(d.draft, /Team Demo Café/);
  assert.deepEqual(d.guardrail_blocks, []);
  const bulk = bulkDrafts(demoReviews, {});
  assert.equal(bulk.drafts[0].stars, 2); assert.ok(bulk.count >= 4);
  assert.ok(bulk.drafts.every(x => x.needs_human_approval));
});

test("profile audit scores demo gaps", () => {
  const a = profileAudit({ location: demoLocation, media: demoMedia, posts: demoPosts, reviews: demoReviews });
  assert.ok(a.score > 0 && a.score < 100);
  assert.ok(a.missing.some(m => m.id === "description"));
  assert.ok(a.missing.some(m => m.id === "photos"));
  assert.ok(a.missing.some(m => m.id === "replies"));
});

test("competitor snapshot labelled + gaps", () => {
  const s = competitorSnapshot(DEMO_COMPETITORS);
  assert.equal(s.your_rank_by_rating, 3);
  assert.ok(s.gaps.length >= 2); assert.match(s.disclaimer, /Verify live/);
  assert.ok(s.rows.every(r => r.source));
});

test("scheduler validation + cron publishes approved queue", async () => {
  assert.ok(validateScheduledPost({ summary: "Hi there" }, new Date(Date.now() + 36e5).toISOString()).length === 0);
  assert.ok(validateScheduledPost({}, "nope").length >= 2);
  const e = env();
  e.DB.tables.scheduled.push({ id: "s1", client_id: "c1", account_location: "accounts/demo/locations/demo-cafe",
    post_json: JSON.stringify({ summary: "Brunch" }), publish_at: new Date(Date.now() - 1000).toISOString(), status: "queued" });
  let posted = null;
  const out = await runScheduler(e, { clientFor: async () => ({ createPost: async (al, p) => { posted = p; return { name: "p1" }; } }) });
  assert.equal(out.results[0].status, "published"); assert.equal(posted.summary, "Brunch");
  assert.equal(e.DB.tables.scheduled[0].status, "published");
});

test("onboarding + token alerts + media validation", () => {
  const o = onboardingStatus({ client: { id: "demo", label: "Demo" }, token: { token_warning: null },
    accounts: [{}], locations: [{}], reviewsOk: true });
  assert.equal(o.ready, true); assert.equal(o.progress, "5/5");
  const alerts = tokenAlerts([{ id: "demo-client", label: "Demo Café", token_warning: "reconnect_soon_testing_token_expiring" }]);
  assert.match(alerts[0].action, /Reconnect now/);
  assert.ok(validateMedia({ sourceUrl: "http://x/y.jpg" }).errors.length);
  assert.equal(validateMedia({ sourceUrl: "https://example.com/y.jpg", category: "COVER" }).normalized.locationAssociation.category, "COVER");
});

test("worker demo read tools + dashboard/docs/openapi", async () => {
  const e = env();
  const drafts = await callTool(e, "gbp_draft_replies", { client_id: "demo" });
  assert.ok(drafts.count >= 4);
  const audit = await callTool(e, "gbp_profile_audit", { client_id: "demo" });
  assert.ok(audit.score < 100);
  const comp = await callTool(e, "gbp_competitor_snapshot", { client_id: "demo" });
  assert.equal(comp.demo, true);
  const onboard = await callTool(e, "gbp_onboarding_status", { client_id: "demo", account_location: "accounts/demo/locations/demo-cafe" });
  assert.equal(onboard.ready, true);
  const templates = await callTool(e, "gbp_reply_templates", { client_id: "demo" });
  assert.ok(templates.catalog.en.five >= 1);
  await assert.rejects(() => callTool(e, "gbp_upload_media",
    { client_id: "demo", account_location: "x", media: { sourceUrl: "https://example.com/y.jpg" } }), /demo_read_only|read-only/);
  for (const [path, needle] of [["/dashboard", "profile completeness"], ["/docs", "gbp_draft_replies"],
      ["/openapi.json", "x-mcp-tools"], ["/health", "2.31.0"]]) {
    const r = await worker.fetch(new Request(`https://x${path}`), e);
    assert.equal(r.status, 200, path); assert.match(await r.text(), new RegExp(needle.replace(".", "\\.")));
  }
  assert.ok(TOOLS.length >= 25);
  assert.ok(!JSON.stringify(TOOLS).match(/whatsapp/i));
});

test("schedule post is approval-gated, then queued + cancellable", async () => {
  const e = env();
  e.DB.tables.clients.push({ id: "c1", label: "Client", created_at: "2027-01-01 00:00:00", revoked: 0 });
  const payload = { client_id: "c1", account_location: "accounts/1/locations/2",
    post: { summary: "Offer week", topicType: "OFFER" }, publish_at: new Date(Date.now() + 864e5).toISOString() };
  await assert.rejects(() => callTool(e, "gbp_schedule_post", payload), /approval/);
  const r = await worker.fetch(new Request("https://x/approvals", { method: "POST",
    headers: { authorization: "Bearer test-approval-bearer-456", "content-type": "application/json" },
    body: JSON.stringify({ tool: "gbp_schedule_post", payload }) }), e);
  const { approval_id } = await r.json();
  const queued = await callTool(e, "gbp_schedule_post", { ...payload, approval_id });
  assert.equal(queued.status, "queued");
  const list = await callTool(e, "gbp_list_scheduled_posts", { client_id: "c1" });
  assert.equal(list.posts.length, 1);
  const cancelled = await callTool(e, "gbp_cancel_scheduled_post", { client_id: "c1", scheduled_id: queued.scheduled_id });
  assert.equal(cancelled.cancelled, true);
});
