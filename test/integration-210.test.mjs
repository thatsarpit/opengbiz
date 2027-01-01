// v2.10.0 integration wiring: connection epoch in the worker (mint stamp,
// disconnect bump, atomic consume, stale-proposal 409), Pub/Sub OIDC opt-in
// modes, gbp_posts_operator, onboarding binding checklist, report v2 inputs.
// Fake D1 honours the epoch SQL semantics; dummy credentials only.
import { test } from "node:test";
import assert from "node:assert";
import worker, { callTool, TOOLS } from "../src/worker.mjs";

const MCP = "mcp-token-0123456789abcdef";
const APPR = "approval-token-0123456789abcdef";
const PUB = "pubsub-secret-0123456789abcdef";
const AL = "accounts/111/locations/222";

function fakeDb({ noEpochColumn = false } = {}) {
  const tables = {
    clients: [{ id: "acme-cafe", label: "Acme Café", google_email: null,
      refresh_token_enc: "not-a-real-token", revoked: 0, allowed_resources: null,
      connection_epoch: 1, created_at: "2027-01-01 00:00:00" }],
    approvals: [], proposals: [], scheduled: [], audit: [], events: [], nonces: [],
  };
  const client = id => tables.clients.find(c => c.id === id);
  const epochCurrent = (id, epoch) => {
    const c = client(id);
    return !!c && !c.revoked && epoch !== null && c.connection_epoch === epoch;
  };
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      const a = this.args;
      if (noEpochColumn && /connection_epoch/.test(sql))
        throw new Error("no such column: connection_epoch");
      if (/SELECT connection_epoch, revoked FROM gbp_clients/.test(sql)) {
        const c = client(a[0]);
        return c ? { connection_epoch: c.connection_epoch, revoked: c.revoked } : null; }
      if (/FROM gbp_proposals WHERE client_id=\? AND payload_hash=\?/.test(sql)) {
        const p = tables.proposals.find(x => x.client_id === a[0] &&
          x.payload_hash === a[1] && x.status === "pending" && x.expires_at > a[2] &&
          (!/connection_epoch=\?/.test(sql) || x.connection_epoch === a[3]));
        return p ? { id: p.id, expires_at: p.expires_at } : null; }
      if (/COUNT\(\*\).*gbp_proposals/.test(sql))
        return { n: tables.proposals.filter(p => p.client_id === a[0] &&
          p.status === "pending" && p.expires_at > a[1]).length };
      if (/FROM gbp_proposals WHERE id=\?/.test(sql))
        return tables.proposals.find(p => p.id === a[0]) || null;
      if (/FROM gbp_clients WHERE id=\?/.test(sql)) {
        const c = client(a[0]);
        if (!c || (/revoked=0/.test(sql) && c.revoked)) return null;
        return { ...c }; }
      if (/FROM gbp_connect_nonces/.test(sql)) return null;
      return null; },
    async all() {
      const a = this.args;
      if (/FROM gbp_scheduled_posts/.test(sql))
        return { results: tables.scheduled.filter(s => s.client_id === a[0]) };
      if (/FROM gbp_proposals/.test(sql)) return { results: tables.proposals };
      if (/FROM gbp_clients/.test(sql)) return { results: tables.clients };
      return { results: [] }; },
    async run() {
      const a = this.args;
      if (noEpochColumn && /connection_epoch/.test(sql))
        throw new Error("no such column: connection_epoch");
      if (/INSERT INTO gbp_audit_log/.test(sql)) tables.audit.push(a);
      else if (/INSERT INTO gbp_approvals/.test(sql))
        tables.approvals.push({ id: a[0], payload_hash: a[1], expires_at: a[2],
          client_id: a[3], connection_epoch: a[4], used: 0 });
      else if (/UPDATE gbp_approvals SET used=1/.test(sql)) {
        const r = tables.approvals.find(x => x.id === a[0] && !x.used &&
          x.payload_hash === a[1] && x.expires_at > a[2] &&
          x.client_id === a[3] && epochCurrent(a[4], x.connection_epoch));
        if (r) r.used = 1;
        return { meta: { changes: r ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_proposals/.test(sql))
        tables.proposals.push({ id: a[0], client_id: a[1], tool: a[2],
          payload_json: a[3], payload_hash: a[4], preview: a[5], status: "pending",
          created_by: "agent", created_at: "2027-01-01 00:00:00", expires_at: a[6],
          connection_epoch: a[7] ?? null, decided_at: null, decision_note: null,
          approval_id: null });
      else if (/UPDATE gbp_proposals SET status=\?/.test(sql)) {
        const r = tables.proposals.find(x => x.id === a[3] && x.status === "pending" &&
          x.expires_at > a[4] &&
          (!/SELECT connection_epoch FROM gbp_clients/.test(sql) ||
            epochCurrent(x.client_id, x.connection_epoch)));
        if (r) { r.status = a[0]; r.approval_id = a[1]; r.decision_note = a[2];
          r.decided_at = "2027-01-01 01:00:00"; }
        return { meta: { changes: r ? 1 : 0 } }; }
      else if (/UPDATE gbp_proposals SET status='rejected'/.test(sql)) {
        let n = 0;
        for (const r of tables.proposals)
          if (r.client_id === a[0] && r.status === "pending") {
            r.status = "rejected"; r.decision_note = "client disconnected"; n++; }
        return { meta: { changes: n } }; }
      else if (/UPDATE gbp_clients SET revoked=1/.test(sql)) {
        const c = client(a[0]);
        if (c) { c.revoked = 1; c.refresh_token_enc = "";
          c.connection_epoch = (c.connection_epoch ?? 1) + 1; }
        return { meta: { changes: c ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_scheduled_posts/.test(sql))
        tables.scheduled.push({ id: a[0], client_id: a[1], account_location: a[2],
          post_json: a[3], publish_at: a[4], status: "queued" });
      else if (/UPDATE gbp_scheduled_posts SET status='cancelled'/.test(sql)) {
        let n = 0;
        for (const s of tables.scheduled)
          if (s.client_id === a[0] && s.status === "queued") { s.status = "cancelled"; n++; }
        return { meta: { changes: n } }; }
      else if (/INSERT INTO gbp_events/.test(sql)) tables.events.push(a);
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const env = (extra = {}, dbOpts) => ({ DB: fakeDb(dbOpts),
  MCP_BEARER_TOKEN: MCP, APPROVAL_BEARER_TOKEN: APPR,
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ...extra });
const req = (path, token, body, headers = {}) => new Request(`https://x${path}`,
  { method: "POST", headers: { "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: JSON.stringify(body) });
const schedulePayload = () => ({ client_id: "acme-cafe", account_location: AL,
  post: { topicType: "STANDARD", summary: "Weekend brunch is on." },
  publish_at: new Date(Date.now() + 864e5).toISOString() });

test("epoch: approval minted pre-disconnect cannot execute after reconnect; fresh mint can", async () => {
  const e = env();
  const payload = schedulePayload();
  let r = await worker.fetch(req("/approvals", APPR,
    { tool: "gbp_schedule_post", payload }), e);
  assert.equal(r.status, 200);
  const minted = await r.json();
  assert.equal(minted.connection_epoch, 1);
  assert.equal(e.DB.tables.approvals[0].connection_epoch, 1);
  assert.equal(e.DB.tables.approvals[0].client_id, "acme-cafe");

  r = await worker.fetch(req("/clients/acme-cafe/disconnect", APPR, {}), e);
  assert.equal(r.status, 200);
  assert.equal(e.DB.tables.clients[0].connection_epoch, 2, "disconnect bumps epoch");

  // Simulate reconnect under the bumped epoch (OAuth upsert bumps again in
  // production; either way the epoch-1 approval must stay dead).
  e.DB.tables.clients[0].revoked = 0;
  await assert.rejects(
    callTool(e, "gbp_schedule_post", { ...payload, approval_id: minted.approval_id }),
    err => err.code === "approval_invalid");

  r = await worker.fetch(req("/approvals", APPR,
    { tool: "gbp_schedule_post", payload }), e);
  const fresh = await r.json();
  assert.equal(fresh.connection_epoch, 2);
  const out = await callTool(e, "gbp_schedule_post",
    { ...payload, approval_id: fresh.approval_id });
  assert.equal(out.status, "queued");
});

test("epoch: stale proposal approve is 409 connection_epoch_stale, reject still works", async () => {
  const e = env();
  let r = await worker.fetch(req("/proposals", MCP,
    { tool: "gbp_schedule_post", payload: schedulePayload() }), e);
  assert.equal(r.status, 201);
  const made = await r.json();
  assert.equal(made.connection_epoch, 1);
  e.DB.tables.clients[0].connection_epoch = 2; // reconnect happened
  r = await worker.fetch(req(`/proposals/${made.proposal_id}/approve`, APPR, {}), e);
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error.code, "connection_epoch_stale");
  assert.equal(e.DB.tables.proposals[0].status, "pending", "not claimed");
  assert.equal(e.DB.tables.approvals.length, 0, "no approval minted");
  r = await worker.fetch(req(`/proposals/${made.proposal_id}/reject`, APPR, {}), e);
  assert.equal(r.status, 200);
});

test("epoch: pre-0007 DB mint fails closed as 503 migration_required", async () => {
  const e = env({}, { noEpochColumn: true });
  const r = await worker.fetch(req("/approvals", APPR,
    { tool: "gbp_schedule_post", payload: schedulePayload() }), e);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, "migration_required");
  assert.equal(e.DB.tables.approvals.length, 0);
});

test("pubsub: OIDC configured requires OIDC (secret rejected); partial fails closed; secret mode unchanged", async () => {
  const body = { message: { data: Buffer.from(JSON.stringify({ t: 1 })).toString("base64"),
    messageId: "m1" }, subscription: "projects/test-proj/subscriptions/sub-s" };
  // Both OIDC vars + only the shared secret => 401, nothing stored.
  let e = env({ PUBSUB_SECRET: PUB, PUBSUB_OIDC_AUDIENCE: "https://x/pubsub",
    PUBSUB_OIDC_SERVICE_ACCOUNT: "push@example.iam.gserviceaccount.com" });
  let r = await worker.fetch(req("/pubsub", null, body, { "x-pubsub-secret": PUB }), e);
  assert.equal(r.status, 401);
  assert.equal(e.DB.tables.events.length, 0);
  // Only one OIDC var => 503 misconfigured, secret not accepted either.
  e = env({ PUBSUB_SECRET: PUB, PUBSUB_OIDC_AUDIENCE: "https://x/pubsub" });
  r = await worker.fetch(req("/pubsub", null, body, { "x-pubsub-secret": PUB }), e);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error.code, "pubsub_oidc_misconfigured");
  assert.equal(e.DB.tables.events.length, 0);
  // Neither OIDC var: legacy secret path unchanged.
  e = env({ PUBSUB_SECRET: PUB });
  r = await worker.fetch(req("/pubsub", null, body, { "x-pubsub-secret": PUB }), e);
  assert.equal(r.status, 200);
  assert.equal(e.DB.tables.events.length, 1);
  // Nothing configured: disabled.
  e = env();
  r = await worker.fetch(req("/pubsub", null, body, {}), e);
  assert.equal(r.status, 503);
});

test("posts operator + onboarding checklist + weekly report v2 inputs (demo)", async () => {
  const e = env({ PUBSUB_SECRET: PUB });
  assert.ok(TOOLS.some(t => t.name === "gbp_posts_operator"));
  const posts = await callTool(e, "gbp_posts_operator", { client_id: "demo" });
  assert.equal(posts.counts.published, 1);
  assert.equal(posts.posts[0].status, "live");
  await assert.rejects(callTool(e, "gbp_posts_operator",
    { client_id: "demo", filter: "nope" }), err => err.code === "invalid_argument");

  const onb = await callTool(e, "gbp_onboarding_status", { client_id: "demo" });
  assert.equal(onb.checklist.steps.length, 6);
  assert.match(onb.checklist_text, /onboarding checklist/);
  assert.ok(onb.checklist.steps.some(s => s.id === "approval_token_set" && s.state === "done"));

  const report = await callTool(e, "gbp_weekly_report", { client_id: "demo" });
  assert.equal(report.version, 2);
  assert.notEqual(report.sections.post_cadence.state, "unknown");
  assert.equal(report.sections.completeness_changes.state, "baseline");
  assert.equal(report.sample_capped, false);
  assert.ok(report.next_actions.length >= 1);
});
