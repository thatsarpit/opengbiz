// v2.30.0: per-link revocation + access audit registry for client report
// links. Real SQLite (node:sqlite) behind a D1-shaped shim, draft schema
// applied in-memory only — nothing here touches a live database.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { sanitizeClientReport, clientReportHash, clientBrandingHash,
  demoClientReport } from "../src/client-report.mjs";
import { registerClientReportLink, checkClientReportAccess,
  revokeClientReportLink, revokeAllClientReportLinks,
  listClientReportLinks, clientReportAccessSummary,
  pruneClientReportLinkAudit } from "../src/client-report-links.mjs";

const KEY = new TextEncoder().encode("test-signing-key-at-least-32-chars-long!!");
const NOW = 1_800_000_000_000;

function makeEnv() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL(
    "../migrations-draft/0013_client_report_links.sql", import.meta.url),
    "utf8"));
  const env = { DB: { prepare: sql => ({ args: [],
    bind(...a) { this.args = a; return this; },
    async first() { return db.prepare(sql).get(...this.args) ?? null; },
    async all() { return { results: db.prepare(sql).all(...this.args) }; },
    async run() { const r = db.prepare(sql).run(...this.args);
      return { meta: { changes: Number(r.changes) } }; } }) } };
  return { db, env };
}
async function binding(over = {}) {
  const { report } = sanitizeClientReport(demoClientReport().report);
  return { scopeId: "agency-1", clientId: "cafe-1", epoch: 3,
    reportHash: await clientReportHash(report),
    brandingHash: await clientBrandingHash(demoClientReport().branding),
    ...over };
}
const events = db => db.prepare(
  "SELECT event, reason FROM gbp_client_report_link_events ORDER BY id").all()
  .map(e => `${e.event}:${e.reason ?? ""}`);

test("links: register stores hash only; access audits views, no visitor data", async () => {
  const { db, env } = makeEnv();
  const b = await binding();
  const { linkId, token, expiresAt } = await registerClientReportLink(
    env, KEY, { ...b, issuedBy: "user-1", now: NOW, ttlMs: 7 * 864e5 });
  assert.match(linkId, /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(expiresAt, new Date(NOW + 7 * 864e5).toISOString());
  const row = db.prepare("SELECT * FROM gbp_client_report_links").get();
  assert.ok(!JSON.stringify(row).includes(token), "token never at rest");
  assert.match(row.token_hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(events(db), ["issued:"]);
  const ok = await checkClientReportAccess(env, KEY, token, b, NOW + 1000);
  assert.equal(ok.ok, true);
  assert.equal(ok.link.status, "active");
  assert.equal(ok.link.viewCount, 0); // snapshot at check; counters below
  const ok2 = await checkClientReportAccess(env, KEY, token, b, NOW + 2000);
  assert.equal(ok2.ok, true);
  const listed = await listClientReportLinks(env,
    { scopeId: "agency-1", now: NOW + 3000 });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].viewCount, 2);
  assert.equal(listed[0].firstViewedAt, new Date(NOW + 1000).toISOString());
  assert.equal(listed[0].lastViewedAt, new Date(NOW + 2000).toISOString());
  const json = JSON.stringify(listed);
  for (const leak of [token, row.token_hash, b.reportHash, b.brandingHash])
    assert.ok(!json.includes(leak), "listing leaks nothing usable");
  assert.deepEqual(events(db), ["issued:", "viewed:", "viewed:"]);
  // audit schema has no visitor-identifier columns at all
  const cols = db.prepare(
    "PRAGMA table_info(gbp_client_report_link_events)").all()
    .map(c => c.name);
  assert.deepEqual(cols,
    ["id", "link_id", "scope_id", "client_id", "event", "reason", "created_at"]);
});

test("links: revoke kills next request, tombstone idempotent, scope-checked", async () => {
  const { db, env } = makeEnv();
  const b = await binding();
  const { linkId, token } = await registerClientReportLink(env, KEY,
    { ...b, now: NOW });
  assert.equal((await checkClientReportAccess(env, KEY, token, b, NOW)).ok, true);
  // cross-scope revoke/list/summary see nothing (no oracle)
  assert.equal(await revokeClientReportLink(env,
    { scopeId: "agency-2", linkId, now: NOW }), null);
  assert.deepEqual(await listClientReportLinks(env, { scopeId: "agency-2" }), []);
  assert.equal(await clientReportAccessSummary(env,
    { scopeId: "agency-2", linkId }), null);
  const revoked = await revokeClientReportLink(env,
    { scopeId: "agency-1", linkId, revokedBy: "user-1",
      reason: "leaked", now: NOW + 5000 });
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.alreadyRevoked, false);
  // next request dies, uniformly, and the denial is audited internally
  assert.deepEqual(await checkClientReportAccess(env, KEY, token, b, NOW + 6000),
    { ok: false });
  const again = await revokeClientReportLink(env,
    { scopeId: "agency-1", linkId, reason: "other", now: NOW + 7000 });
  assert.equal(again.alreadyRevoked, true);
  assert.equal(again.revokeReason, "leaked", "first tombstone stands");
  assert.deepEqual(events(db),
    ["issued:", "viewed:", "revoked:leaked", "denied:revoked"]);
  const summary = await clientReportAccessSummary(env,
    { scopeId: "agency-1", linkId, now: NOW + 8000 });
  assert.equal(summary.link.deniedCount, 1);
  assert.equal(summary.events[0].event, "denied");
  await assert.rejects(revokeClientReportLink(env,
    { scopeId: "agency-1", linkId, reason: "call me at 98765" }),
    /revoke request invalid/);
});

test("links: expired / mis-bound / unknown all uniform deny; probes unaudited", async () => {
  const { db, env } = makeEnv();
  const b = await binding();
  const { token } = await registerClientReportLink(env, KEY,
    { ...b, now: NOW, ttlMs: 60_000 });
  // mis-bound current state (report changed under the link)
  assert.deepEqual(await checkClientReportAccess(env, KEY, token,
    { ...b, reportHash: "0".repeat(64) }, NOW + 1000), { ok: false });
  assert.deepEqual(await checkClientReportAccess(env, KEY, token,
    { ...b, epoch: 4 }, NOW + 1000), { ok: false });
  assert.deepEqual(await checkClientReportAccess(env, KEY, token,
    {}, NOW + 1000), { ok: false });
  // expired presentation of a real link is auditable via the hash lookup
  assert.deepEqual(await checkClientReportAccess(env, KEY, token, b,
    NOW + 61_000), { ok: false });
  // unknown/garbage tokens: same deny, NO audit rows (probe flooding)
  for (const probe of ["garbage", token + "x", "", null, "a".repeat(5000)])
    assert.deepEqual(await checkClientReportAccess(env, KEY, probe, b, NOW),
      { ok: false });
  assert.deepEqual(events(db), ["issued:", "denied:binding_mismatch",
    "denied:binding_mismatch", "denied:binding_mismatch", "denied:expired"]);
  const [link] = await listClientReportLinks(env,
    { scopeId: "agency-1", now: NOW + 61_000 });
  assert.equal(link.status, "expired");
  assert.equal(link.deniedCount, 4);
  assert.equal(link.viewCount, 0);
});

test("links: unregistered token and missing registry fail closed", async () => {
  const { env } = makeEnv();
  const b = await binding();
  const { issueClientReportLink } = await import("../src/client-report.mjs");
  const bare = await issueClientReportLink(KEY, { ...b, now: NOW });
  assert.deepEqual(await checkClientReportAccess(env, KEY, bare, b, NOW),
    { ok: false }, "signed but unregistered: not served");
  assert.deepEqual(await checkClientReportAccess({}, KEY, bare, b, NOW),
    { ok: false }, "no registry: fail closed, uniform");
  await assert.rejects(registerClientReportLink({}, KEY, { ...b, now: NOW }),
    /registry unavailable/);
  await assert.rejects(registerClientReportLink(env, KEY,
    { ...b, issuedBy: "owner@agency.example", now: NOW }),
    /opaque actor slug/);
});

test("links: revoke-all per client/scope + retention prune keeps active", async () => {
  const { db, env } = makeEnv();
  const b = await binding();
  const a = await registerClientReportLink(env, KEY, { ...b, now: NOW });
  const c = await registerClientReportLink(env, KEY,
    { ...b, clientId: "cafe-2", now: NOW });
  const other = await registerClientReportLink(env, KEY,
    { ...b, scopeId: "agency-2", now: NOW });
  const res = await revokeAllClientReportLinks(env,
    { scopeId: "agency-1", clientId: "cafe-1", now: NOW + 1000 });
  assert.deepEqual(res, { revoked: 1, scanned: 1, truncated: false });
  assert.equal((await checkClientReportAccess(env, KEY, a.token, b, NOW + 2000)).ok, false);
  assert.equal((await checkClientReportAccess(env, KEY, c.token,
    { ...b, clientId: "cafe-2" }, NOW + 2000)).ok, true);
  assert.equal((await checkClientReportAccess(env, KEY, other.token,
    { ...b, scopeId: "agency-2" }, NOW + 2000)).ok, true);
  // prune far future: dead tombstones/events go, nothing active is touched
  // at a cutoff before expiry (links expire NOW+30d; prune at NOW+40d with
  // 30d retention => cutoff NOW+10d, revoked link + old events deleted,
  // still-active-then-expired cafe-2 link survives until its own window)
  const pruned = await pruneClientReportLinkAudit(env,
    { now: NOW + 40 * 864e5, retentionDays: 30 });
  assert.equal(pruned.linksDeleted, 1);
  assert.ok(pruned.eventsDeleted >= 3);
  const remaining = db.prepare(
    "SELECT client_id, scope_id FROM gbp_client_report_links ORDER BY id").all();
  assert.equal(remaining.length, 2);
  const pruned2 = await pruneClientReportLinkAudit(env,
    { now: NOW + 400 * 864e5, retentionDays: 180 });
  assert.equal(pruned2.linksDeleted, 2);
});

test("links: draft schema stays out of migrations/ (not deployable)", () => {
  assert.ok(existsSync(new URL(
    "../migrations-draft/0013_client_report_links.sql", import.meta.url)));
  assert.ok(!existsSync(new URL(
    "../migrations/0013_client_report_links.sql", import.meta.url)));
});
