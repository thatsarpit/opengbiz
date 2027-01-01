import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildExitBundle, verifyExitBundle, sanitiseExitClients,
  sanitiseExitSnapshots, EXIT_CHECKLIST } from "../src/exit-bundle.mjs";

const sample = () => buildExitBundle({
  prefs: { brand_name: "Café Demo", signoff: "Team Demo", tone: "warm" },
  templates: [{ id: "thanks", name: "Thanks", body: "Thank you, {name}!" }],
  rules: [{ min_stars: 4, max_stars: 5, template_id: "thanks" }],
  reviewMeta: { r1: { tags: ["vip"], status: "open", note: "call back" } },
  clients: [{ client_id: "demo-cafe", label: "Demo Café", locations: 2,
    status: "connected", refresh_token: "must-never-export", api_key: "nope" }],
  snapshots: [{ client_id: "demo-cafe", captured_at: "2027-01-01T00:00:00Z",
    period_days: 7, rating_avg: 4.6, total_reviews: 120, unreplied: 3,
    completeness_score: 90, report_text: "reviewer text must not ride along" }],
  exportedAt: "2027-01-02T00:00:00.000Z", appVersion: "2.26.0",
});

test("exit bundle builds, checksums verify, settings re-import", async () => {
  const bundle = await sample();
  assert.equal(bundle.format, "opengbiz-exit");
  assert.equal(bundle.manifest.length, 3);
  assert.ok(bundle.manifest.every(m => /^[a-f0-9]{64}$/.test(m.sha256)));
  assert.deepEqual(bundle.counts, { templates: 1, rules: 1, review_meta: 1,
    clients: 1, report_snapshots: 1 });
  const verified = await verifyExitBundle(JSON.stringify(bundle));
  assert.equal(verified.ok, true, verified.errors.join("; "));
  assert.equal(verified.settings.templates[0].id, "thanks");
  assert.ok(EXIT_CHECKLIST.some(step => /Revoke Google access/.test(step)));
});

test("exit bundle never carries secrets or reviewer text", async () => {
  const text = JSON.stringify(await sample());
  for (const forbidden of ["must-never-export", "refresh_token", "api_key",
    "reviewer text must not ride along", "report_text"])
    assert.ok(!text.includes(forbidden), forbidden);
  assert.deepEqual(sanitiseExitClients([{ id: "x", token: "t" }]),
    [{ client_id: "x", label: null, locations: 0, status: "unknown" }]);
  assert.equal(sanitiseExitSnapshots([{ client_id: "x" }]).length, 0);
});

test("verify fails closed on tampering, secret fields and newer formats", async () => {
  const bundle = await sample();
  const tampered = structuredClone(bundle);
  tampered.settings.templates[0].body = "Changed after export";
  assert.equal((await verifyExitBundle(tampered)).ok, false);
  const poisoned = structuredClone(bundle);
  poisoned.clients[0].access_token = "not-a-real-token";
  const poisonedResult = await verifyExitBundle(poisoned);
  assert.equal(poisonedResult.ok, false);
  assert.ok(poisonedResult.errors.some(e => /secret-looking/.test(e)));
  const newer = structuredClone(bundle); newer.format_version = 99;
  assert.equal((await verifyExitBundle(newer)).ok, false);
  assert.equal((await verifyExitBundle("not json")).ok, false);
  assert.equal((await verifyExitBundle({ format: "other" })).ok, false);
});

test("dashboard offers the exit bundle and imports it back", () => {
  const ui = readFileSync(new URL("../src/dashboard-api.mjs", import.meta.url), "utf8");
  assert.ok(ui.includes("Download exit bundle (settings, checksummed)"));
  assert.ok(ui.includes('data.format === "opengbiz-exit"'));
  assert.ok(ui.includes("opengbiz-exit-bundle.json"));
  const landing = readFileSync(new URL("../src/landing.mjs", import.meta.url), "utf8");
  assert.ok(/exit bundle/i.test(landing));
});

test("verify refuses manifest-entry deletion, proto sections, bad counts, deep nesting", async () => {
  const bundle = await sample();
  const stripped = structuredClone(bundle);
  stripped.clients[0].label = "Tampered";
  stripped.manifest = stripped.manifest.filter(m => m.section === "settings");
  assert.equal((await verifyExitBundle(stripped)).ok, false);
  const proto = structuredClone(bundle);
  proto.manifest.push({ section: "__proto__",
    sha256: "44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a", bytes: 2 });
  assert.equal((await verifyExitBundle(proto)).ok, false);
  const badCounts = structuredClone(bundle); badCounts.counts.clients = 999;
  const badResult = await verifyExitBundle(badCounts);
  assert.equal(badResult.ok, false);
  assert.equal(badResult.settings, null);
  assert.equal(badResult.counts, null);
  const deep = structuredClone(bundle);
  let nest = {}; let cursor = nest;
  for (let i = 0; i < 40; i++) { cursor.next = {}; cursor = cursor.next; }
  deep.clients = [nest];
  assert.equal((await verifyExitBundle(deep)).ok, false);
  const bearer = structuredClone(bundle);
  bearer.clients[0].bearer = "x";
  assert.equal((await verifyExitBundle(bearer)).ok, false);
});
