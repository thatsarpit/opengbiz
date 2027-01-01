// Authenticated read-only dashboard (P0): session cookie flow, API auth,
// real-shaped data from a mock D1 + stubbed Google fetch, demo stays labelled,
// CSP/headers, normalizers. Dummy credentials only, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { enc } from "../src/worker.mjs";
import { APP_JS, APP_CSP } from "../src/dashboard-api.mjs";
import { normalizePerformance, normalizeKeywords } from "../src/gbp.mjs";

const MCP = "test-mcp-bearer-token-123", APPR = "test-approval-bearer-456",
  DASH = "test-dashboard-bearer-789";
const AL = "accounts/111/locations/222";

function fakeDb() {
  const tables = { clients: [], approvals: [], audit: [], scheduled: [], voice: [] };
  let auditId = 0;
  const stmt = sql => ({ args: [], bind(...a) { this.args = a; return this; },
    async first() {
      if (/COUNT\(\*\).*gbp_approvals/.test(sql))
        return { n: tables.approvals.filter(a => !a.used && a.expires_at > this.args[0]).length };
      if (/SELECT connection_epoch, revoked FROM gbp_clients/.test(sql)) {
        const c = tables.clients.find(x => x.id === this.args[0]);
        return c ? { connection_epoch: c.connection_epoch ?? 1, revoked: c.revoked } : null; }
      if (/FROM gbp_clients WHERE id=\?/.test(sql))
        return tables.clients.find(c => c.id === this.args[0] &&
          (!/revoked=0/.test(sql) || !c.revoked)) || null;
      if (/FROM gbp_client_voice/.test(sql))
        return tables.voice.find(v => v.client_id === this.args[0]) || null;
      return null; },
    async all() {
      if (/FROM gbp_audit_log/.test(sql)) {
        const [clientId, , tool, , cursor, , limit] = this.args;
        const rows = tables.audit.filter(r =>
          (!clientId || r.client_id === clientId) && (!tool || r.tool === tool) &&
          (!cursor || r.id < cursor)).sort((a, b) => b.id - a.id).slice(0, limit);
        return { results: rows }; }
      if (/FROM gbp_scheduled_posts/.test(sql))
        return { results: tables.scheduled.filter(s =>
          s.client_id === this.args[0] && (!this.args[1] || s.status === this.args[1])) };
      if (/FROM gbp_clients/.test(sql)) return { results: tables.clients };
      return { results: [] }; },
    async run() {
      if (/INSERT INTO gbp_audit_log/.test(sql))
        tables.audit.push({ id: ++auditId, client_id: this.args[0], tool: this.args[1],
          detail: this.args[2], created_at: "2027-01-01 00:00:00" });
      else if (/INSERT INTO gbp_approvals/.test(sql))
        tables.approvals.push({ id: this.args[0], payload_hash: this.args[1],
          expires_at: this.args[2], used: 0 });
      return { meta: { changes: 1 } }; } });
  return { tables, prepare: stmt };
}
const env = (over = {}) => ({ DB: fakeDb(), MCP_BEARER_TOKEN: MCP,
  APPROVAL_BEARER_TOKEN: APPR, DASHBOARD_BEARER_TOKEN: DASH,
  GOOGLE_APP_STATUS: "production", GOOGLE_CLIENT_ID: "cid",
  GOOGLE_CLIENT_SECRET: "csecret",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ...over });
const get = (path, cookie) => new Request(`https://x${path}`,
  { headers: cookie ? { cookie } : {} });
const postJson = (path, body, headers = {}) => new Request(`https://x${path}`,
  { method: "POST", headers: { "content-type": "application/json",
    origin: "https://x", "x-opengbiz-csrf": "1", ...headers },
    body: JSON.stringify(body) });
async function login(e, token = DASH) {
  const r = await worker.fetch(postJson("/api/session/login", { token }), e);
  assert.equal(r.status, 200, "login");
  const cookie = r.headers.get("set-cookie");
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/);
  assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Max-Age=28800/);
  return cookie.split(";")[0];
}
async function seedClient(e) {
  e.DB.tables.clients.push({ id: "acme-cafe", label: "Acme Café",
    google_email: "owner@example.com", created_at: "2026-12-01 00:00:00",
    revoked: 0, refresh_token_enc: await enc(e, "acme-cafe", "refresh-token") });
}
const googleReviews = [
  { name: `${AL}/reviews/r1`, starRating: "FIVE", reviewer: { displayName: "Priya" },
    comment: "Great coffee", createTime: new Date().toISOString() },
  { name: `${AL}/reviews/r2`, starRating: "ONE",
    reviewer: { displayName: "<script>alert(1)</script>" },
    comment: "x".repeat(600), createTime: new Date().toISOString() },
  { name: `${AL}/reviews/r3`, starRating: "FOUR", reviewer: { displayName: "Rohan" },
    comment: "Good", createTime: new Date().toISOString(),
    reviewReply: { comment: "Thanks!" } },
];
function stubGoogle({ failPerf = false, failLocation = false } = {}) {
  const orig = globalThis.fetch;
  const series = (metric, values) => ({ dailyMetricTimeSeries: [{ dailyMetric: metric,
    timeSeries: { datedValues: values.map(v => ({ value: String(v) })) } }] });
  globalThis.fetch = async url => {
    const u = String(url);
    const ok = j => new Response(JSON.stringify(j),
      { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2.googleapis.com")) return ok({ access_token: "at" });
    if (u.includes("mybusinessaccountmanagement")) return ok({ accounts: [
      { name: "accounts/111", accountName: "Acme Group", type: "LOCATION_GROUP" }] });
    if (u.includes("/locations?") || u.includes("mybusinessbusinessinformation") && u.endsWith("/locations"))
      return ok({ locations: [{ name: "locations/222", title: "Acme Café" }] });
    if (u.includes("mybusinessbusinessinformation")) {
      if (failLocation) return new Response(JSON.stringify({ error: { message: "nope" } }), { status: 500 });
      return ok({ name: "locations/222", title: "Acme Café",
        categories: { primaryCategory: { displayName: "Café" } },
        storefrontAddress: { locality: "Town" }, phoneNumbers: { primaryPhone: "+91 1" },
        websiteUri: "https://example.com",
        regularHours: { periods: [{ openDay: "MONDAY" }] },
        profile: { description: "d".repeat(200) } }); }
    if (u.includes("/reviews")) return ok({ reviews: googleReviews });
    if (u.includes("fetchMultiDailyMetricsTimeSeries")) {
      if (failPerf) return new Response(JSON.stringify({ error: { message: "quota" } }), { status: 429 });
      return ok({ multiDailyMetricTimeSeries: [
        series("BUSINESS_IMPRESSIONS_DESKTOP_MAPS", [10, 5]),
        series("BUSINESS_IMPRESSIONS_MOBILE_SEARCH", [20]),
        series("CALL_CLICKS", [3, 2]), series("BUSINESS_DIRECTION_REQUESTS", [7]),
        series("WEBSITE_CLICKS", [4])] }); }
    if (u.includes("searchkeywords")) return ok({ searchKeywordsCounts: [
      { searchKeyword: "cafe near me", insightsValue: { value: "120" } },
      { searchKeyword: "rare term", insightsValue: { threshold: "THRESHOLD_15" } }] });
    if (u.includes("/localPosts")) return ok({ localPosts: [] });
    if (u.includes("/media")) return ok({ mediaItems: [] });
    return new Response("{}", { status: 404 });
  };
  return () => { globalThis.fetch = orig; };
}

test("dashboard auth: /app and every API require a session; demo stays public+labelled", async () => {
  const e = env();
  const app = await worker.fetch(get("/app"), e);
  assert.equal(app.status, 401);
  assert.match(await app.text(), /Sign in/);
  for (const p of ["/api/dashboard/bootstrap", "/api/dashboard/health",
    "/api/dashboard/approvals", "/api/dashboard/audit",
    "/api/dashboard/clients/acme-cafe",
    "/api/dashboard/clients/acme-cafe/overview?account_location=" + AL,
    "/api/dashboard/clients/acme-cafe/reviews?account_location=" + AL])
    assert.equal((await worker.fetch(get(p), e)).status, 401, p);
  const demo = await worker.fetch(get("/dashboard"), e);
  assert.equal(demo.status, 200);
  const demoBody = await demo.text();
  assert.match(demoBody, /Demo mode/); assert.match(demoBody, /Sample data/);
  assert.doesNotMatch(demoBody, /fetch\(/);
});

test("dashboard login: only the dashboard token works; CSRF/origin enforced; cookie flow", async () => {
  const e = env();
  for (const bad of [MCP, APPR, "wrong-token-value-1234", ""])
    assert.equal((await worker.fetch(
      postJson("/api/session/login", { token: bad }), e)).status, 401, bad || "(empty)");
  // No CSRF header / cross-origin -> 403 even with the right token.
  assert.equal((await worker.fetch(postJson("/api/session/login", { token: DASH },
    { "x-opengbiz-csrf": "0" }), e)).status, 403);
  assert.equal((await worker.fetch(postJson("/api/session/login", { token: DASH },
    { origin: "https://evil.example" }), e)).status, 403);
  const cookie = await login(e);
  const app = await worker.fetch(get("/app", cookie), e);
  assert.equal(app.status, 200);
  const body = await app.text();
  assert.match(body, /Live/); assert.match(body, /Read-only/);
  assert.doesNotMatch(body, /Sample data|Demo Café/);
  assert.match(body, /id="client-select"/); assert.match(body, /aria-busy="true"/);
  assert.match(body, /id="theme-toggle" aria-pressed=/);
  // Logout clears the cookie (CSRF required).
  const out = await worker.fetch(postJson("/api/session/logout", {}, { cookie }), e);
  assert.equal(out.status, 200);
  assert.match(out.headers.get("set-cookie"), /Max-Age=0/);
  // Tampered cookie rejected.
  assert.equal((await worker.fetch(get("/api/dashboard/bootstrap",
    cookie.slice(0, -3) + "abc"), e)).status, 401);
});

test("dashboard misconfiguration fails closed: unset/short/equal tokens -> 503", async () => {
  for (const over of [{ DASHBOARD_BEARER_TOKEN: undefined },
    { DASHBOARD_BEARER_TOKEN: "short" },
    { DASHBOARD_BEARER_TOKEN: MCP }, { DASHBOARD_BEARER_TOKEN: APPR }]) {
    const e = env(over);
    assert.equal((await worker.fetch(get("/app"), e)).status, 503);
    assert.equal((await worker.fetch(
      postJson("/api/session/login", { token: MCP }), e)).status, 503);
  }
});

test("bootstrap/health: real clients, no google_email/tokens, empty state is honest", async () => {
  const e = env(); await seedClient(e);
  e.DB.tables.approvals.push({ id: "a1", used: 0,
    expires_at: new Date(Date.now() + 600e3).toISOString() });
  const cookie = await login(e);
  const r = await worker.fetch(get("/api/dashboard/bootstrap", cookie), e);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.data.clients.length, 1);
  assert.equal(j.data.clients[0].id, "acme-cafe");
  assert.equal(j.data.clients[0].snapshot, null, "no invented rating snapshot");
  assert.equal(j.data.active_approvals, 1);
  assert.ok(j.generated_at); assert.deepEqual(j.partial_errors, []);
  const raw = JSON.stringify(j);
  assert.doesNotMatch(raw, /google_email|owner@example|refresh_token|Demo Café/);
  const empty = env(); const c2 = await login(empty);
  const j2 = await (await worker.fetch(get("/api/dashboard/bootstrap", c2), empty)).json();
  assert.deepEqual(j2.data.clients, []);
  const health = await (await worker.fetch(get("/api/dashboard/health", c2), empty)).json();
  assert.equal(health.data.ok, true); assert.deepEqual(health.data.token_alerts, []);
});

test("client detail/overview/reviews: real-shaped Google data, normalized perf+keywords", async () => {
  const e = env(); await seedClient(e);
  const restore = stubGoogle();
  try {
    const cookie = await login(e);
    const detail = await (await worker.fetch(
      get("/api/dashboard/clients/acme-cafe", cookie), e)).json();
    assert.equal(detail.data.locations[0].account_location, AL);
    assert.equal(detail.data.locations[0].title, "Acme Café");
    assert.doesNotMatch(JSON.stringify(detail), /google_email|owner@example/);

    const ov = await (await worker.fetch(get(
      `/api/dashboard/clients/acme-cafe/overview?account_location=${AL}&location=locations/222`,
      cookie), e)).json();
    assert.equal(ov.data.report.summary.total, 3);
    assert.equal(ov.data.report.summary.unreplied, 2);
    assert.equal(ov.data.report.performance.metrics.impressions, 35); // 10+5+20
    assert.equal(ov.data.report.performance.metrics.call_clicks, 5);
    assert.equal(ov.data.report.performance.previous_week.impressions, 35);
    assert.match(ov.data.report.text, /Impressions 35/);
    assert.equal(ov.data.report.keywords[0].keyword, "cafe near me");
    assert.equal(ov.data.report.keywords[1].impressions, null);
    assert.equal(ov.data.report.keywords[1].below_threshold, true);
    assert.ok(ov.data.audit.score > 0);

    const rev = await (await worker.fetch(get(
      `/api/dashboard/clients/acme-cafe/reviews?account_location=${AL}&filter=unreplied`,
      cookie), e)).json();
    assert.equal(rev.data.total_matching, 2);
    assert.equal(rev.data.reviews[0].stars, 1, "low-star unreplied first");
    assert.equal(rev.data.reviews[0].comment_truncated, true);
    assert.ok(rev.data.reviews[0].draft.draft.length > 0);
    assert.equal(rev.data.summary.averageRating, 3.33);
    const search = await (await worker.fetch(get(
      `/api/dashboard/clients/acme-cafe/reviews?account_location=${AL}&q=priya`,
      cookie), e)).json();
    assert.equal(search.data.total_matching, 1);
    const page = await (await worker.fetch(get(
      `/api/dashboard/clients/acme-cafe/reviews?account_location=${AL}&limit=2&offset=0`,
      cookie), e)).json();
    assert.equal(page.data.reviews.length, 2); assert.equal(page.data.next_offset, 2);
  } finally { restore(); }
});

test("overview partial failure: performance down -> partial_errors, audit still present", async () => {
  const e = env(); await seedClient(e);
  const restore = stubGoogle({ failPerf: true });
  try {
    const cookie = await login(e);
    const ov = await (await worker.fetch(get(
      `/api/dashboard/clients/acme-cafe/overview?account_location=${AL}&location=locations/222`,
      cookie), e)).json();
    assert.equal(ov.data.report.performance, null);
    assert.ok(ov.partial_errors.some(p => p.section === "performance"));
    assert.ok(ov.data.audit.score > 0, "audit section survives");
    assert.equal(ov.data.report.summary.total, 3);
  } finally { restore(); }
});

test("approvals/audit APIs: honest count, redacted audit, pagination, demo rejected", async () => {
  const e = env(); await seedClient(e);
  const cookie = await login(e);
  e.DB.tables.audit.push(
    { id: 1, client_id: "acme-cafe", tool: "approval_created",
      detail: "gbp_reply_review token=supersecretvalue", created_at: "2027-01-01 00:00:00" },
    { id: 2, client_id: "acme-cafe", tool: "gbp_list_reviews",
      detail: "ok 12ms", created_at: "2027-01-01 00:01:00" });
  const ap = await (await worker.fetch(get("/api/dashboard/approvals", cookie), e)).json();
  assert.equal(ap.data.read_only, true);
  assert.equal(ap.data.active_approvals, 0);
  assert.match(ap.data.note, /Proposal queue unavailable|awaiting a human decision/);
  assert.doesNotMatch(JSON.stringify(ap), /supersecretvalue/);
  const audit = await (await worker.fetch(
    get("/api/dashboard/audit?client_id=acme-cafe&limit=1", cookie), e)).json();
  assert.equal(audit.data.entries.length, 1);
  assert.equal(audit.data.entries[0].id, 2);
  assert.equal(audit.data.next_cursor, 2);
  assert.equal((await worker.fetch(
    get("/api/dashboard/clients/demo", cookie), e)).status, 400);
  assert.equal((await worker.fetch(
    get("/api/dashboard/clients/nope", cookie), e)).status, 404);
  // Read-only: writes to the dashboard API are refused.
  const write = await worker.fetch(postJson("/api/dashboard/approvals", {},
    { cookie }), e);
  assert.equal(write.status, 405);
});

test("CSP/headers: /app script-src 'self' + connect-src 'self'; demo CSP unchanged", async () => {
  const e = env(); const cookie = await login(e);
  const app = await worker.fetch(get("/app", cookie), e);
  const csp = app.headers.get("content-security-policy");
  assert.equal(csp, APP_CSP);
  assert.match(csp, /script-src 'self'/); assert.match(csp, /connect-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.equal(app.headers.get("x-frame-options"), "DENY");
  assert.equal(app.headers.get("cache-control"), "no-store");
  const js = await worker.fetch(get("/app.js"), e);
  assert.equal(js.status, 200);
  assert.match(js.headers.get("content-type"), /text\/javascript/);
  const demo = await worker.fetch(get("/dashboard"), e);
  assert.match(demo.headers.get("content-security-policy"), /script-src 'unsafe-inline'/);
  assert.doesNotMatch(demo.headers.get("content-security-policy"), /connect-src/);
});

test("app.js: textContent-only rendering, no tokens/storage of client data", () => {
  assert.doesNotMatch(APP_JS, /innerHTML|outerHTML|document\.write|eval\(/);
  assert.doesNotMatch(APP_JS, /DASHBOARD_BEARER|MCP_BEARER|APPROVAL_BEARER|Bearer /);
  assert.match(APP_JS, /textContent/);
  assert.match(APP_JS, /aria-busy/);
  assert.match(APP_JS, /May be out of date|stale-pill/);
});

test("normalizers: Google shapes, demo passthrough, malformed -> null/[]", () => {
  assert.equal(normalizePerformance(null), null);
  assert.equal(normalizePerformance({}), null);
  assert.equal(normalizePerformance({ multiDailyMetricTimeSeries: "x" }), null);
  assert.deepEqual(normalizePerformance({ metrics: { impressions: 9, call_clicks: 1,
    direction_requests: 2, website_clicks: 3 },
    previous_week: { impressions: 8, call_clicks: 1, direction_requests: 1, website_clicks: 1 } }),
    { metrics: { impressions: 9, call_clicks: 1, direction_requests: 2, website_clicks: 3 },
      previous_week: { impressions: 8, call_clicks: 1, direction_requests: 1, website_clicks: 1 } });
  assert.deepEqual(normalizeKeywords(null), []);
  assert.deepEqual(normalizeKeywords([{ keyword: "a", impressions: 5 },
    { keyword: "b", impressions: 9 }]).map(k => k.keyword), ["b", "a"]);
});
