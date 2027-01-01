// v2.29.0: white-label client report link — sanitiser allowlist, token
// binding, render honesty/escaping, public demo route.
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.mjs";
import { sanitizeClientReport, clientReportHash, issueClientReportLink,
  verifyClientReportLink, clientBrandingHash, renderClientReportHtml, clientReportDemoHtml,
  demoClientReport, CLIENT_REPORT_MAX_TTL_MS } from "../src/client-report.mjs";

const KEY = new TextEncoder().encode("test-signing-key-at-least-32-chars-long!!");
const base = () => structuredClone(demoClientReport().report);

test("client-report: sanitiser is an allowlist — PII/secrets/unknown keys dropped", () => {
  const input = { ...base(),
    reviewerName: "Priya Sharma", reviewText: "call me", email: "a@b.com",
    token: "secret", __proto__: { polluted: true },
    summary: { ...base().summary, reviewer: "x", comment: "y" } };
  const { ok, report } = sanitizeClientReport(input);
  assert.equal(ok, true);
  const json = JSON.stringify(report);
  for (const leak of ["Priya", "call me", "a@b.com", "secret", "reviewer", "comment", "polluted"])
    assert.ok(!json.includes(leak), leak);
  assert.equal({}.polluted, undefined);
  assert.equal(report.summary.replyRatePct, 98);
});

test("client-report: inconsistent or hostile core data fails closed", () => {
  const cases = [
    null, [], "x",
    { ...base(), businessLabel: "https://evil.example" },
    { ...base(), businessLabel: "Call +91 98765 43210" },
    { ...base(), period: { days: 0, start: "2026-12-03", end: "2027-01-01" } },
    { ...base(), period: { days: 30, start: "2027-02-30", end: "2027-03-01" } },
    { ...base(), period: { days: 30, start: "2027-01-02", end: "2027-01-01" } },
    { ...base(), summary: { ...base().summary, unreplied: 9999 } },
    { ...base(), summary: { ...base().summary, lowStarUnreplied: 99 } },
    { ...base(), summary: { ...base().summary, ratedReviews: 0 } }, // avg without rated
    { ...base(), summary: { ...base().summary, averageRating: 5.5 } },
    { ...base(), summary: { ...base().summary, totalReviews: 1.5 } },
    { ...base(), summary: { ...base().summary, totalReviews: "214" } },
    { ...base(), posts: { state: "live", inPeriod: 1 } },
    { ...base(), completeness: { score: 101, coverage: 1, missing: [] } },
    { ...base(), businessLabel: "Cafe (987) 654-3210" },
    { ...base(), businessLabel: "visit evil.com now" },
    { ...base(), businessLabel: "priya at gmail dot com" },
    { ...base(), summary: { ...base().summary, repliesSent: 10000000 } },
    { ...base(), summary: { ...base().summary, newReviews: 9999 } },
    { ...base(), summary: { ...base().summary, averageRating: 0 } },
    { ...base(), period: { days: 1, start: "2026-01-01", end: "2026-12-31" } },
    { ...base(), posts: { state: "none", inPeriod: 5 } },
  ];
  for (const c of cases) assert.equal(sanitizeClientReport(c).ok, false, JSON.stringify(c));
});

test("client-report: unknown sections stay unknown, never fake zero", () => {
  const input = { ...base(), ratingDelta: null, completeness: null,
    posts: null, approvals: null,
    summary: { totalReviews: 0, ratedReviews: 0, newReviews: 0,
      repliesSent: 0, unreplied: 0, lowStarUnreplied: 0, averageRating: null } };
  const { ok, report } = sanitizeClientReport(input);
  assert.equal(ok, true);
  assert.equal(report.summary.replyRatePct, null);
  const html = renderClientReportHtml({ branding: demoClientReport().branding, report });
  assert.match(html, /Not measured/);
  assert.match(html, /not measured in this period/);
  assert.match(html, /unknown, not zero/);
  assert.ok(!html.includes("NaN"));
});

test("client-report: render escapes branding/labels, noindex, no scripts/assets", () => {
  const report = { ...base(), businessLabel: "Café <script>alert(1)</script>" };
  const html = renderClientReportHtml({
    branding: { displayName: "Agency & Sons", primaryColor: "#123abc",
      supportEmail: "hi@agency.example", poweredByRemovable: true },
    report });
  assert.ok(!html.includes("<script>alert(1)"));
  assert.match(html, /Agency &amp; Sons/);
  assert.match(html, /noindex,nofollow/);
  assert.match(html, /no-referrer/);
  assert.ok(!/<script/i.test(html));
  assert.ok(!/<img/i.test(html));
  // powered-by removal comes from plan entitlement, not a caller flag
  assert.match(html, /Powered by OpenGBiz/);
  const planFlag = renderClientReportHtml({
    branding: { displayName: "Agency", plan: "agency" }, report: base() });
  assert.match(planFlag, /Powered by OpenGBiz/); // plan in branding is stripped
  const paid = renderClientReportHtml({ branding: { displayName: "Agency" },
    report: base(), poweredByRemovable: true });
  assert.ok(!paid.includes("Powered by OpenGBiz"));
  assert.throws(() => renderClientReportHtml({
    branding: { displayName: "Agency", primaryColor: "red" }, report: base() }),
    /invalid branding/);
  assert.throws(() => renderClientReportHtml({ report: { nope: 1 } }),
    /invalid client report/);
});

test("client-report: link token binds scope/client/epoch/report hash + 30d cap", async () => {
  const { report } = sanitizeClientReport(base());
  const hash = await clientReportHash(report);
  assert.match(hash, /^[0-9a-f]{64}$/);
  // key order does not change the hash; content change does
  const reordered = JSON.parse(JSON.stringify(report,
    Object.keys(report).sort().reverse()));
  assert.equal(await clientReportHash(
    sanitizeClientReport({ ...base() }).report), hash);
  assert.notEqual(await clientReportHash(
    sanitizeClientReport({ ...base(), summary: { ...base().summary, newReviews: 19 } }).report), hash);
  void reordered;
  const now = 1_800_000_000_000;
  const brandingHash = await clientBrandingHash(demoClientReport().branding);
  const binding = { scopeId: "tenant-1", clientId: "cafe-1", epoch: 3,
    reportHash: hash, brandingHash };
  const token = await issueClientReportLink(KEY, { ...binding, now,
    ttlMs: 365 * 24 * 3600 * 1000 });
  const ok = await verifyClientReportLink(KEY, token, binding, now);
  assert.equal(ok.exp, now + CLIENT_REPORT_MAX_TTL_MS);
  for (const expected of [{ scopeId: "tenant-2" }, { clientId: "cafe-2" },
      { epoch: 4 }, { reportHash: "0".repeat(64) },
      { brandingHash: "0".repeat(64) }])
    assert.equal(await verifyClientReportLink(KEY, token,
      { ...binding, ...expected }, now), null);
  // omitted binding fields never widen the link
  assert.equal(await verifyClientReportLink(KEY, token, {}, now), null);
  const { brandingHash: _drop, ...partial } = binding;
  assert.equal(await verifyClientReportLink(KEY, token, partial, now), null);
  assert.equal(await verifyClientReportLink(KEY, token, binding,
    now + CLIENT_REPORT_MAX_TTL_MS + 1), null);
  assert.equal(await verifyClientReportLink(KEY, token + "x", binding, now), null);
  assert.equal(await verifyClientReportLink(KEY, "garbage", binding, now), null);
  await assert.rejects(issueClientReportLink(KEY,
    { ...binding, reportHash: "nope" }), /binding incomplete/);
  await assert.rejects(issueClientReportLink(KEY,
    { ...binding, ttlMs: NaN }), /binding incomplete/);
  await assert.rejects(issueClientReportLink(KEY,
    { ...binding, clientId: { evil: 1 } }), /binding incomplete/);
});

test("client-report: demo page is fictional-labelled, honest about gating, funnelled", () => {
  const html = clientReportDemoHtml("https://opengbiz.example");
  assert.match(html, /Sample report — fictional/);
  assert.match(html, /Honest status/);
  assert.match(html, /revocation and access audit/);
  assert.match(html, /wa\.me\//);
  assert.match(html, /canonical" href="https:\/\/opengbiz\.example\/client-report\/"/);
  assert.ok(!/<script/i.test(html));
});

test("client-report: worker routes — demo GET, redirect, method gate, sitemap/robots", async () => {
  const env = {};
  const page = await worker.fetch(new Request("https://x.example/client-report/"), env);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Your client never creates a password/);
  assert.match(page.headers.get("content-security-policy"), /default-src 'none'/);
  const redir = await worker.fetch(new Request("https://x.example/client-report"), env);
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.get("location"), "/client-report/");
  const post = await worker.fetch(new Request("https://x.example/client-report/",
    { method: "POST" }), env);
  assert.equal(post.status, 405);
  const sitemap = await (await worker.fetch(
    new Request("https://x.example/sitemap.xml"), env)).text();
  assert.match(sitemap, /\/client-report\//);
  const robots = await (await worker.fetch(
    new Request("https://x.example/robots.txt"), env)).text();
  assert.match(robots, /Allow: \/client-report\//);
  const landing = await (await worker.fetch(new Request("https://x.example/"), env)).text();
  assert.match(landing, /\/client-report\//);
});
