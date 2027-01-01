// Wave E: proposals queue, reviews insights, completeness, disconnect,
// dashboard components. Dummy credentials only, Google fetch stubbed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker, { callTool, enc, TOOLS } from "../src/worker.mjs";
import { APP_JS, liveAppHtml } from "../src/dashboard-api.mjs";
import { filterReviews, ratingTrend } from "../src/insights.mjs";
import { locationCompleteness, profileAudit } from "../src/audit-profile.mjs";
import { proposalStatus, publicProposal } from "../src/proposals.mjs";

const MCP = "test-mcp-bearer-token-123", APPR = "test-approval-bearer-456",
  DASH = "test-dashboard-bearer-789";
const AL = "accounts/111/locations/222";
const PAYLOAD = { client_id: "acme-cafe", account_location: AL, review_id: "r1",
  comment: "Thank you for visiting, hope to see you again soon." };

function fakeDb() {
  const tables = { clients: [], approvals: [], audit: [], scheduled: [],
    voice: [], proposals: [] };
  let auditId = 0;
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      if (/COUNT\(\*\).*gbp_approvals/.test(sql))
        return { n: tables.approvals.filter(a => !a.used && a.expires_at > this.args[0]).length };
      if (/COUNT\(\*\).*gbp_proposals/.test(sql)) {
        const cid = /client_id=\?/.test(sql) ? this.args[0] : null;
        const now = this.args[this.args.length - 1];
        return { n: tables.proposals.filter(p => p.status === "pending" &&
          p.expires_at > now && (!cid || p.client_id === cid)).length }; }
      if (/FROM gbp_proposals WHERE client_id=\? AND payload_hash=\?/.test(sql)) {
        const p = tables.proposals.find(x => x.client_id === this.args[0] &&
          x.payload_hash === this.args[1] && x.status === "pending" &&
          x.expires_at > this.args[2] &&
          (!/connection_epoch=\?/.test(sql) || x.connection_epoch === this.args[3]));
        return p ? { id: p.id, expires_at: p.expires_at } : null; }
      if (/FROM gbp_proposals WHERE id=\?/.test(sql))
        return tables.proposals.find(p => p.id === this.args[0]) || null;
      if (/FROM gbp_clients WHERE id=\?/.test(sql)) {
        const c = tables.clients.find(x => x.id === this.args[0]);
        if (!c || (/revoked=0/.test(sql) && c.revoked)) return null;
        return { ...c, allowed_resources: c.allowed_resources ?? null,
          connection_epoch: c.connection_epoch ?? 1 };
      }
      if (/FROM gbp_client_voice/.test(sql))
        return tables.voice.find(v => v.client_id === this.args[0]) || null;
      return null; },
    async all() {
      if (/FROM gbp_proposals/.test(sql)) {
        const limit = this.args[this.args.length - 1];
        const clientId = this.args[this.args.length - 3];
        const now = new Date().toISOString();
        let rows = tables.proposals.filter(p => !clientId || p.client_id === clientId);
        if (/status='pending' AND expires_at>/.test(sql))
          rows = rows.filter(p => p.status === "pending" && p.expires_at > now);
        else if (/status='expired' OR/.test(sql))
          rows = rows.filter(p => p.status === "expired" ||
            (p.status === "pending" && p.expires_at <= now));
        else if (/WHERE status=\?/.test(sql))
          rows = rows.filter(p => p.status === this.args[0]);
        return { results: rows.slice().reverse().slice(0, limit) }; }
      if (/FROM gbp_audit_log/.test(sql)) {
        const [clientId, , tool, , cursor, , limit] = this.args;
        return { results: tables.audit.filter(r =>
          (!clientId || r.client_id === clientId) && (!tool || r.tool === tool) &&
          (!cursor || r.id < cursor)).sort((a, b) => b.id - a.id).slice(0, limit) }; }
      if (/FROM gbp_scheduled_posts/.test(sql))
        return { results: tables.scheduled.filter(s => s.client_id === this.args[0]) };
      if (/FROM gbp_clients/.test(sql)) return { results: tables.clients };
      return { results: [] }; },
    async run() {
      const a = this.args;
      if (/INSERT INTO gbp_audit_log/.test(sql))
        tables.audit.push({ id: ++auditId, client_id: a[0], tool: a[1], detail: a[2],
          created_at: "2027-01-01 00:00:00" });
      else if (/INSERT INTO gbp_approvals/.test(sql))
        tables.approvals.push({ id: a[0], payload_hash: a[1], expires_at: a[2],
          client_id: a[3] ?? null, connection_epoch: a[4] ?? null, used: 0 });
      else if (/UPDATE gbp_approvals SET used=1/.test(sql)) {
        const r = tables.approvals.find(x => x.id === a[0] && !x.used &&
          x.payload_hash === a[1] && x.expires_at > a[2] &&
          (!/connection_epoch/.test(sql) || (x.client_id === a[3] &&
            tables.clients.some(c => c.id === a[4] && !c.revoked &&
              (c.connection_epoch ?? 1) === x.connection_epoch))));
        if (r) r.used = 1;
        return { meta: { changes: r ? 1 : 0 } }; }
      else if (/INSERT INTO gbp_proposals/.test(sql))
        tables.proposals.push({ id: a[0], client_id: a[1], tool: a[2],
          payload_json: a[3], payload_hash: a[4], preview: a[5], status: "pending",
          created_by: "agent", created_at: "2027-01-01 00:00:00", expires_at: a[6],
          decided_at: null, decision_note: null, approval_id: null,
          connection_epoch: a[7] ?? null });
      else if (/UPDATE gbp_proposals SET status=\?/.test(sql)) {
        const r = tables.proposals.find(x => x.id === a[3] && x.status === "pending" &&
          x.expires_at > a[4] &&
          (!/SELECT connection_epoch FROM gbp_clients/.test(sql) ||
            tables.clients.some(c => c.id === x.client_id && !c.revoked &&
              (c.connection_epoch ?? 1) === x.connection_epoch)));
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
        const c = tables.clients.find(x => x.id === a[0]);
        if (c) { c.revoked = 1; c.refresh_token_enc = "";
          c.connection_epoch = (c.connection_epoch ?? 1) + 1; }
        return { meta: { changes: c ? 1 : 0 } }; }
      else if (/UPDATE gbp_scheduled_posts SET status='cancelled'/.test(sql)) {
        let n = 0;
        for (const s of tables.scheduled)
          if (s.client_id === a[0] && s.status === "queued") { s.status = "cancelled"; n++; }
        return { meta: { changes: n } }; }
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const env = () => ({ DB: fakeDb(), MCP_BEARER_TOKEN: MCP, APPROVAL_BEARER_TOKEN: APPR,
  DASHBOARD_BEARER_TOKEN: DASH, GOOGLE_APP_STATUS: "production",
  GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "secret",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") });
async function seed(e) {
  e.DB.tables.clients.push({ id: "acme-cafe", label: "Acme Café",
    google_email: "owner@example.com", created_at: "2026-12-01 00:00:00", revoked: 0,
    refresh_token_enc: await enc(e, "acme-cafe", "refresh-token-value") });
}
const req = (path, token, body, method = "POST") => new Request(`https://x${path}`, {
  method, headers: { "content-type": "application/json", origin: "https://x",
    "x-opengbiz-csrf": "1", ...(token ? { authorization: `Bearer ${token}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
function stubGoogle() {
  const orig = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url), ok = j => new Response(JSON.stringify(j),
      { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2.googleapis.com/token")) return ok({ access_token: "at" });
    if (u.includes("oauth2.googleapis.com/revoke")) return ok({});
    if (u.includes("/reply")) return ok({ comment: PAYLOAD.comment });
    return new Response("{}", { status: 404 });
  };
  return () => { globalThis.fetch = orig; };
}

test("proposals: lifecycle create -> list -> approve -> execute once", async () => {
  const e = env(); await seed(e);
  const restore = stubGoogle();
  try {
    const created = await worker.fetch(req("/proposals", MCP,
      { tool: "gbp_reply_review", payload: PAYLOAD }), e);
    assert.equal(created.status, 201);
    const c = await created.json();
    assert.equal(c.status, "pending");
    assert.match(c.note, /NOT an approval/);
    assert.equal(e.DB.tables.approvals.length, 0, "proposal mints no approval");
    assert.ok(e.DB.tables.audit.some(a => a.tool === "proposal_created"));

    const list = await (await worker.fetch(
      req("/proposals?status=pending", APPR, undefined, "GET"), e)).json();
    assert.equal(list.count, 1);
    assert.equal(list.proposals[0].id, c.proposal_id);
    assert.deepEqual(list.proposals[0].payload, PAYLOAD);

    const approved = await worker.fetch(
      req(`/proposals/${c.proposal_id}/approve`, APPR, {}), e);
    assert.equal(approved.status, 200);
    const ap = await approved.json();
    assert.equal(ap.status, "approved");
    assert.ok(ap.approval_id);
    assert.equal(ap.expires_in_minutes, 15);
    assert.equal(e.DB.tables.proposals[0].approval_id, ap.approval_id);
    assert.ok(e.DB.tables.audit.some(a => a.tool === "proposal_approved"));

    const out = await callTool(e, "gbp_reply_review",
      { ...PAYLOAD, approval_id: ap.approval_id });
    assert.equal(out.comment, PAYLOAD.comment);
    await assert.rejects(() => callTool(e, "gbp_reply_review",
      { ...PAYLOAD, approval_id: ap.approval_id }),
      e2 => e2.code === "approval_invalid", "approval is single-use");
    const again = await worker.fetch(
      req(`/proposals/${c.proposal_id}/approve`, APPR, {}), e);
    assert.equal(again.status, 409, "decided proposal cannot be re-approved");
  } finally { restore(); }
});

test("proposals: agent cannot self-approve; lanes stay separated", async () => {
  const e = env(); await seed(e);
  const c = await (await worker.fetch(req("/proposals", MCP,
    { tool: "gbp_reply_review", payload: PAYLOAD }), e)).json();
  for (const [path, token] of [
    [`/proposals/${c.proposal_id}/approve`, MCP],
    [`/proposals/${c.proposal_id}/reject`, MCP],
    [`/proposals/${c.proposal_id}/approve`, DASH],
    [`/proposals/${c.proposal_id}/approve`, null],
    ["/proposals", APPR], // approval bearer cannot create proposals
    ["/proposals", DASH],
  ]) {
    const r = await worker.fetch(req(path, token,
      path === "/proposals" ? { tool: "gbp_reply_review", payload: PAYLOAD } : {}), e);
    assert.equal(r.status, 401, `${path} with wrong lane`);
  }
  assert.equal(e.DB.tables.proposals[0].status, "pending");
  assert.equal(e.DB.tables.approvals.length, 0);
});

test("proposals: reject, expiry, invalid payload, unknown client/proposal", async () => {
  const e = env(); await seed(e);
  const c = await (await worker.fetch(req("/proposals", MCP,
    { tool: "gbp_reply_review", payload: PAYLOAD }), e)).json();
  const rej = await worker.fetch(req(`/proposals/${c.proposal_id}/reject`, APPR,
    { note: "tone off" }), e);
  assert.equal(rej.status, 200);
  assert.equal((await rej.json()).status, "rejected");
  assert.equal(e.DB.tables.proposals[0].decision_note, "tone off");
  assert.ok(e.DB.tables.audit.some(a => a.tool === "proposal_rejected"));
  assert.equal((await worker.fetch(
    req(`/proposals/${c.proposal_id}/reject`, APPR, {}), e)).status, 409);

  const c2 = await (await worker.fetch(req("/proposals", MCP,
    { tool: "gbp_reply_review", payload: PAYLOAD, ttl_hours: 1 }), e)).json();
  e.DB.tables.proposals.find(p => p.id === c2.proposal_id).expires_at =
    new Date(Date.now() - 1000).toISOString();
  const expired = await worker.fetch(
    req(`/proposals/${c2.proposal_id}/approve`, APPR, {}), e);
  assert.equal(expired.status, 409);
  assert.equal((await expired.json()).error.code, "proposal_expired");
  const expiredList = await (await worker.fetch(
    req("/proposals?status=expired", APPR, undefined, "GET"), e)).json();
  assert.equal(expiredList.count, 1);

  const bad = await worker.fetch(req("/proposals", MCP, { tool: "gbp_reply_review",
    payload: { ...PAYLOAD, comment: "call us at 98765 43210 for a discount" } }), e);
  assert.equal(bad.status, 400, "guardrails run at proposal time");
  const unknownClient = await worker.fetch(req("/proposals", MCP,
    { tool: "gbp_reply_review", payload: { ...PAYLOAD, client_id: "nope" } }), e);
  assert.equal(unknownClient.status, 404);
  assert.equal((await worker.fetch(
    req("/proposals/does-not-exist/approve", APPR, {}), e)).status, 404);
  assert.equal(proposalStatus({ status: "pending",
    expires_at: new Date(Date.now() - 1).toISOString() }), "expired");
  assert.equal(publicProposal({ id: "x", payload_json: "{bad", status: "pending",
    expires_at: new Date(Date.now() + 1e5).toISOString() }).payload_corrupt, true);
});

test("proposals: MCP tools propose/list; dashboard session sees real queue", async () => {
  const e = env(); await seed(e);
  assert.equal(TOOLS.length, 39);
  const made = await callTool(e, "gbp_propose_write",
    { tool: "gbp_reply_review", payload: PAYLOAD });
  assert.equal(made.status, "pending");
  const listed = await callTool(e, "gbp_list_proposals", { status: "pending" });
  assert.equal(listed.count, 1);
  const login = await worker.fetch(req("/api/session/login", null, { token: DASH }), e);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const dash = await (await worker.fetch(new Request(
    "https://x/api/dashboard/approvals", { headers: { cookie } }), e)).json();
  assert.equal(dash.data.proposals_available, true);
  assert.equal(dash.data.pending_proposals, 1);
  assert.equal(dash.data.proposals[0].preview.includes("reply to review"), true);
  assert.match(dash.data.note, /viewer cannot/);
  const boot = await (await worker.fetch(new Request(
    "https://x/api/dashboard/bootstrap", { headers: { cookie } }), e)).json();
  assert.equal(boot.data.pending_proposals, 1);
});

test("disconnect: approval-bearer endpoint deletes token, cancels queue", async () => {
  const e = env(); await seed(e);
  const restore = stubGoogle();
  try {
    await callTool(e, "gbp_propose_write", { tool: "gbp_reply_review", payload: PAYLOAD });
    e.DB.tables.scheduled.push({ id: "s1", client_id: "acme-cafe", status: "queued" });
    assert.equal((await worker.fetch(
      req("/clients/acme-cafe/disconnect", MCP, {}), e)).status, 401,
      "agent token cannot disconnect");
    const r = await worker.fetch(
      req("/clients/acme-cafe/disconnect", APPR, { reason: "churned" }), e);
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.equal(j.revoked, true);
    assert.equal(j.token_deleted, true);
    assert.equal(j.cancelled_scheduled_posts, 1);
    assert.equal(j.cancelled_pending_proposals, 1);
    assert.doesNotMatch(JSON.stringify(j), /refresh-token-value/);
    const row = e.DB.tables.clients[0];
    assert.equal(row.revoked, 1);
    assert.equal(row.refresh_token_enc, "", "stored token value deleted");
    assert.equal(e.DB.tables.proposals[0].status, "rejected");
    const status = await callTool(e, "gbp_client_status", { client_id: "acme-cafe" });
    assert.equal(status.revoked, true);
    assert.doesNotMatch(JSON.stringify(status), /refresh_token/);
    const again = await (await worker.fetch(
      req("/clients/acme-cafe/disconnect", APPR, {}), e)).json();
    assert.equal(again.already_revoked, true);
    assert.equal((await worker.fetch(
      req("/clients/nope/disconnect", APPR, {}), e)).status, 404);
  } finally { restore(); }
});

test("disconnect: MCP tool is approval-gated hash-bound single-use", async () => {
  const e = env(); await seed(e);
  const restore = stubGoogle();
  try {
    await assert.rejects(() => callTool(e, "gbp_disconnect_client",
      { client_id: "acme-cafe" }), e2 => e2.code === "approval_required");
    const mint = await (await worker.fetch(req("/approvals", APPR,
      { tool: "gbp_disconnect_client",
        payload: { client_id: "acme-cafe", reason: "client asked" } }), e)).json();
    assert.match(mint.preview, /DISCONNECT/);
    await assert.rejects(() => callTool(e, "gbp_disconnect_client",
      { client_id: "acme-cafe", reason: "different", approval_id: mint.approval_id }),
      e2 => e2.code === "approval_invalid", "changed payload cannot spend the approval");
    const out = await callTool(e, "gbp_disconnect_client",
      { client_id: "acme-cafe", reason: "client asked", approval_id: mint.approval_id });
    assert.equal(out.revoked, true);
    assert.equal(e.DB.tables.clients[0].refresh_token_enc, "");
  } finally { restore(); }
});

test("insights: filter/search/sort/star bounds + trend honesty", () => {
  const rows = [
    { review_id: "1", stars: 5, reviewer: "Priya", comment: "great coffee",
      replied: false, created_at: "2027-01-01T00:00:00Z" },
    { review_id: "2", stars: 1, reviewer: "Rohan", comment: "cold food",
      replied: false, created_at: "2026-12-30T00:00:00Z" },
    { review_id: "3", stars: 4, reviewer: "Sara", comment: "nice", reply: "thanks",
      replied: true, created_at: "2026-12-29T00:00:00Z" },
  ];
  assert.deepEqual(filterReviews(rows, {}).map(r => r.review_id), ["2", "1", "3"]);
  assert.deepEqual(filterReviews(rows, { sort: "newest" }).map(r => r.review_id),
    ["1", "2", "3"]);
  assert.deepEqual(filterReviews(rows, { sort: "stars_desc" }).map(r => r.review_id),
    ["1", "3", "2"]);
  assert.deepEqual(filterReviews(rows, { filter: "low" }).map(r => r.review_id), ["2"]);
  assert.deepEqual(filterReviews(rows, { q: "COFFEE" }).map(r => r.review_id), ["1"]);
  assert.deepEqual(filterReviews(rows, { q: "thanks" }).map(r => r.review_id), ["3"]);
  assert.deepEqual(filterReviews(rows, { minStars: 4 }).map(r => r.review_id), ["1", "3"]);
  assert.deepEqual(filterReviews(rows, { maxStars: 1 }).map(r => r.review_id), ["2"]);

  const now = Date.parse("2027-01-08T00:00:00Z");
  const trend = ratingTrend(rows, { now, bucketDays: 7, buckets: 2, sampleCapped: true });
  assert.equal(trend.sample_capped, true);
  assert.match(trend.note, /fetched reviews only/);
  assert.equal(trend.buckets[1].count, 1);
  assert.equal(trend.buckets[1].average_rating, 5);
  assert.equal(trend.buckets[0].count, 2);
  const empty = ratingTrend([], { now });
  assert.equal(empty.buckets.at(-1).average_rating, null, "no fake 0-star bucket");
});

test("reviews tool: sort/q/trend/unreplied_count on demo data", async () => {
  const e = env();
  const out = await callTool(e, "gbp_list_reviews",
    { client_id: "demo", sort: "stars_asc", limit: 3 });
  assert.equal(out.reviews[0].stars, 2);
  assert.equal(out.unreplied_count, out.summary.unreplied);
  assert.equal(out.trend.buckets.length, 8);
  const searched = await callTool(e, "gbp_list_reviews",
    { client_id: "demo", q: "dosa" });
  assert.equal(searched.total_matching, 1);
  await assert.rejects(() => callTool(e, "gbp_list_reviews",
    { client_id: "demo", sort: "bogus" }), /sort must be/);
});

test("completeness: present/missing/unknown with honest denominator", () => {
  const full = locationCompleteness({
    title: "Acme", categories: { primaryCategory: { displayName: "Café" } },
    phoneNumbers: { primaryPhone: "+91 1" }, websiteUri: "https://example.com",
    regularHours: { periods: [{ openDay: "MONDAY" }] },
    profile: { description: "d".repeat(200) },
    storefrontAddress: { locality: "Town" } }, { photosCount: 12 });
  assert.equal(full.score, 100);
  assert.equal(full.coverage, 100);
  assert.deepEqual(full.unknown_fields, []);

  const partial = locationCompleteness({ title: "Acme", websiteUri: "" },
    { photosCount: null });
  assert.ok(partial.unknown_fields.includes("phone"), "absent field is unknown");
  assert.ok(partial.unknown_fields.includes("photos"), "unfetched media is unknown");
  assert.deepEqual(partial.missing_fields, ["website"], "present-but-empty is missing");
  assert.equal(partial.score, 40, "10 earned of 25 known weight");
  assert.ok(partial.coverage < 100);

  const audit = profileAudit({ location: { title: "Acme" } });
  assert.equal(audit.photos_found, null, "media not fetched is not zero photos");
  assert.ok(audit.completeness.unknown_fields.includes("photos"));
});

test("migration 0006 is idempotent; UI components present + a11y hooks", () => {
  const sql = readFileSync(new URL("../migrations/0006_proposals.sql", import.meta.url), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS gbp_proposals/);
  assert.doesNotMatch(sql, /^ALTER TABLE/m);
  const html = liveAppHtml();
  for (const needle of ['id="palette"', 'role="dialog"', 'id="palette-input"',
    'id="toasts"', 'id="review-sort"', 'id="palette-btn"'])
    assert.ok(html.includes(needle), needle);
  for (const needle of ["openPalette", "ArrowDown", "aria-activedescendant",
    "function toast", "sparkline", "trendCard", "renderApprovals",
    "aria-sort", "ctrlKey", "pending_proposals"])
    assert.ok(APP_JS.includes(needle), needle);
  assert.doesNotMatch(APP_JS, /innerHTML/);
});

test("waveF M1/M3/M2: session dies on token rotation, approval_id never listed, duplicate proposal deduped", async () => {
  const e = env(); await seed(e);
  const made = await callTool(e, "gbp_propose_write",
    { tool: "gbp_reply_review", payload: PAYLOAD });
  const dup = await callTool(e, "gbp_propose_write",
    { tool: "gbp_reply_review", payload: PAYLOAD });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.proposal_id, made.proposal_id);
  assert.equal(e.DB.tables.proposals.length, 1);
  const appr = await worker.fetch(
    req(`/proposals/${made.proposal_id}/approve`, APPR, {}), e);
  assert.equal(appr.status, 200);
  assert.ok((await appr.json()).approval_id, "approver still receives approval_id");
  const listed = await callTool(e, "gbp_list_proposals", { status: "approved" });
  assert.equal(listed.count, 1);
  assert.equal("approval_id" in listed.proposals[0], false,
    "agent must not learn the execution capability by polling");
  const login = await worker.fetch(req("/api/session/login", null, { token: DASH }), e);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const okRes = await worker.fetch(new Request(
    "https://x/api/dashboard/bootstrap", { headers: { cookie } }), e);
  assert.equal(okRes.status, 200);
  e.DASHBOARD_BEARER_TOKEN = "rotated-dashboard-bearer-000";
  const dead = await worker.fetch(new Request(
    "https://x/api/dashboard/bootstrap", { headers: { cookie } }), e);
  assert.equal(dead.status, 401, "rotating dashboard token revokes sessions");
});
