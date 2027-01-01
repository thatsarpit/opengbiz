// v2.23.0 wave: benchmark SEO pages, white-label foundation, Better Auth
// config gate, MCP registry validation. Gated surfaces stay gated.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import worker from "../src/worker.mjs";
import { BENCHMARK_STUDIES, BENCHMARK_PATHS, benchmarkHtml, wilsonCi,
  benchmarkPublishGate } from "../src/benchmarks.mjs";
import { validateBranding, brandCssVars, escapeHtml, isTenantSlug,
  issueApprovalLink, verifyApprovalLink, approvalQuorum } from "../src/white-label.mjs";
import { betterAuthConfig, mapAuthRole, operatorBearerRejection } from "../src/auth-config.mjs";
import { validateServerJson, validateGlamaJson } from "../scripts/validate-registry.mjs";
import { robotsTxt, sitemapXml } from "../src/legal.mjs";

const read = p => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const get = path => worker.fetch(new Request(`https://opengbiz.arpitbajpai.io${path}`), {});

test("benchmarks: every study carries n, rate, geography; CI sane", () => {
  for (const s of BENCHMARK_STUDIES) {
    assert.ok(s.n > 0 && s.rate > 0 && s.rate < 1 && s.geography && s.source);
    const ci = wilsonCi(s.rate, s.n);
    assert.ok(ci.low < s.rate && ci.high > s.rate && ci.widthPp < 15);
  }
  assert.equal(wilsonCi(1.5, 100), null);
  assert.equal(wilsonCi(0.3, 0), null);
});

test("benchmarks: pages serve, honest copy, no guarantees, sitemap+robots", async () => {
  for (const path of BENCHMARK_PATHS) {
    const res = await get(path);
    assert.equal(res.status, 200, path);
    const body = await res.text();
    assert.match(body, /approval/i);
    assert.doesNotMatch(body, /guarantee(d|s)? (a )?(rating|ranking|5-star)/i);
    assert.doesNotMatch(body, /aggregateRating/);
  }
  const flagship = benchmarkHtml("/benchmarks/google-review-reply-rate/", "https://opengbiz.arpitbajpai.io");
  assert.match(flagship, /34\.3%/); assert.match(flagship, /11,833/);
  assert.match(flagship, /never averaged/);
  assert.match(flagship, /not .*India data/);
  assert.equal(benchmarkHtml("/benchmarks/nope/", "https://x.example"), null);
  for (const p of BENCHMARK_PATHS) assert.ok(sitemapXml("https://opengbiz.arpitbajpai.io").includes(p));
  assert.match(robotsTxt("https://opengbiz.arpitbajpai.io"), /Allow: \/benchmarks\//);
  const post = await worker.fetch(new Request("https://opengbiz.arpitbajpai.io/benchmarks/", { method: "POST" }), {});
  assert.equal(post.status, 405);
});

test("benchmarks: publish gate blocks thin/stale/unsourced cells", () => {
  const good = { businesses: 80, reviews: 900, rate: 0.3, dataAgeDays: 30,
    uniqueShare: 0.8, analysisWords: 400, editorSignOff: true, sourceId: "tier-b-2027-01" };
  assert.equal(benchmarkPublishGate(good).publish, true);
  for (const bad of [{ businesses: 10 }, { reviews: 100 }, { dataAgeDays: 400 },
    { uniqueShare: 0.2 }, { analysisWords: 50 }, { editorSignOff: false }, { sourceId: "" }])
    assert.equal(benchmarkPublishGate({ ...good, ...bad }).publish, false, JSON.stringify(bad));
});

test("white-label: branding validation drops unknown keys, rejects XSS surfaces", () => {
  const ok = validateBranding({ displayName: "Acme Agency", logoUrl: "https://cdn.example.com/logo.png",
    primaryColor: "#112233", accentColor: "#AABBCC", supportEmail: "Help@Example.com",
    locale: "en-IN", timezone: "Asia/Kolkata", plan: "agency", script: "<script>alert(1)</script>" });
  assert.equal(ok.ok, true);
  assert.equal(ok.branding.script, undefined);
  assert.equal(ok.branding.accentColor, "#aabbcc");
  assert.equal(ok.branding.poweredByRemovable, true);
  assert.equal(brandCssVars(ok.branding), "--brand-primary:#112233;--brand-accent:#aabbcc");
  for (const bad of [{ displayName: "<b>x</b>" }, { displayName: "Ok", logoUrl: "http://x.example/l.png" },
    { displayName: "Ok", logoUrl: "https://127.0.0.1/l.png" },
    { displayName: "Ok", primaryColor: "red;}</style><script>" },
    { displayName: "Ok", supportEmail: "not-an-email" },
    { displayName: "Ok", timezone: "Mars/Olympus" }])
    assert.equal(validateBranding(bad).ok, false, JSON.stringify(bad));
  assert.equal(escapeHtml(`<a href="x">'`), "&lt;a href=&quot;x&quot;&gt;&#39;");
  assert.equal(validateBranding({ displayName: "Solo Co", plan: "solo" }).branding.poweredByRemovable, false);
});

test("white-label: tenant slugs reject reserved/hostile names", () => {
  assert.equal(isTenantSlug("acme-agency"), true);
  for (const s of ["app", "api", "oauth", "-acme", "acme-", "Acme", "a.b", "a/b", ""])
    assert.equal(isTenantSlug(s), false, s);
});

test("white-label: approval links bind tenant/client/proposal/epoch/hash + expiry cap", async () => {
  const key = new Uint8Array(32).fill(7);
  const now = Date.now();
  const binding = { tenantId: "org1", clientId: "kona", proposalId: "p1", epoch: 3,
    payloadHash: "abc123", proposalExpiresAt: now + 60_000, now };
  const token = await issueApprovalLink(key, binding);
  const obj = await verifyApprovalLink(key, token,
    { tenantId: "org1", clientId: "kona", proposalId: "p1", epoch: 3, payloadHash: "abc123" }, now);
  assert.equal(obj.kind, "client_approval");
  assert.ok(obj.exp <= binding.proposalExpiresAt);
  for (const wrong of [{ tenantId: "org2" }, { clientId: "other" }, { proposalId: "p2" },
    { epoch: 4 }, { payloadHash: "edited" }])
    assert.equal(await verifyApprovalLink(key, token, { ...binding, ...wrong }, now), null);
  assert.equal(await verifyApprovalLink(key, token, binding, now + 61_000), null);
  await assert.rejects(() => issueApprovalLink(key, { ...binding, proposalExpiresAt: now - 1 }));
});

test("white-label: quorum — high risk needs agency+client, reject decides", () => {
  assert.deepEqual(approvalQuorum({ decisions: [{ role: "client", decision: "approve" }] }),
    { decided: true, outcome: "approved" });
  assert.equal(approvalQuorum({ riskTier: "high",
    decisions: [{ role: "client", decision: "approve" }] }).decided, false);
  assert.equal(approvalQuorum({ riskTier: "high", decisions: [
    { role: "client", decision: "approve" }, { role: "approver", decision: "approve" }] }).outcome, "approved");
  assert.equal(approvalQuorum({ decisions: [{ role: "viewer", decision: "approve" }] }).decided, false);
  assert.equal(approvalQuorum({ decisions: [{ role: "client", decision: "reject" }] }).outcome, "rejected");
});

test("better auth: fail-closed config, half-config and GBP-client reuse rejected", () => {
  assert.equal(betterAuthConfig({}).ok, false);
  const base = { BETTER_AUTH_ENABLED: "true", DB: {}, BETTER_AUTH_SECRET: "x".repeat(40),
    BETTER_AUTH_URL: "https://opengbiz.arpitbajpai.io" };
  const ok = betterAuthConfig(base);
  assert.equal(ok.ok, true); assert.equal(ok.config.publicSignup, false);
  assert.equal(ok.config.googleEnabled, false);
  for (const bad of [{ BETTER_AUTH_SECRET: "short" }, { BETTER_AUTH_URL: "http://x.example" },
    { DB: null }, { GOOGLE_AUTH_CLIENT_ID: "only-id" },
    { GOOGLE_AUTH_CLIENT_ID: "same", GOOGLE_AUTH_CLIENT_SECRET: "s", GOOGLE_CLIENT_ID: "same" }])
    assert.equal(betterAuthConfig({ ...base, ...bad }).ok, false, JSON.stringify(bad));
  assert.equal(mapAuthRole("owner"), "owner");
  assert.equal(mapAuthRole("member"), "viewer");
  assert.equal(mapAuthRole("superadmin"), "viewer");
  assert.equal(operatorBearerRejection({ MCP_BEARER_TOKEN: "tok" }, "tok"),
    "operator_bearer_not_tenant");
  assert.equal(operatorBearerRejection({ MCP_BEARER_TOKEN: "tok" }, "other"), null);
});

test("registry: server.json + glama.json validate against repo version", () => {
  const server = JSON.parse(read("server.json"));
  const pkg = JSON.parse(read("package.json"));
  const { errors } = validateServerJson(server, { packageVersion: pkg.version });
  assert.deepEqual(errors, []);
  assert.deepEqual(validateGlamaJson(JSON.parse(read("glama.json"))).errors, []);
  assert.ok(validateServerJson({ ...server, description: "x".repeat(101) }).errors.length);
  assert.ok(validateServerJson({ ...server, version: "^2.23.0" }).errors.length);
  assert.ok(validateServerJson({ ...server, remotes: [{ type: "streamable-http",
    url: "https://x.example/mcp", headers: [{ name: "Authorization",
      value: "Bearer abcdefghijklmnopqrstuvwxyz0123456789" }] }] }).errors.length);
});

test("mcp tools: title + annotations.title + explicit hints on every tool", async () => {
  const res = await worker.fetch(new Request("https://opengbiz.arpitbajpai.io/mcp", {
    method: "POST", headers: { "content-type": "application/json",
      authorization: "Bearer test-mcp-token-123456" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) }),
    { MCP_BEARER_TOKEN: "test-mcp-token-123456" });
  const { result } = await res.json();
  assert.equal(result.tools.length, 39);
  for (const t of result.tools) {
    assert.ok(t.title && t.annotations.title === t.title, t.name);
    for (const h of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"])
      assert.equal(typeof t.annotations[h], "boolean", `${t.name}.${h}`);
    if (t.annotations.readOnlyHint) assert.equal(t.annotations.destructiveHint, false, t.name);
  }
  const byName = Object.fromEntries(result.tools.map(t => [t.name, t]));
  assert.equal(byName.gbp_list_reviews.annotations.openWorldHint, false);
  assert.equal(byName.gbp_competitor_snapshot.annotations.openWorldHint, true);
});
