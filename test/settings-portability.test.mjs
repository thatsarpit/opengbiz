import test from "node:test";
import assert from "node:assert/strict";
import { exportSettingsBundle, importSettingsBundle, validateDraftRule,
  SETTINGS_BUNDLE_FORMAT } from "../src/dashboard-prefs.mjs";
import { APP_JS, liveAppHtml } from "../src/dashboard-api.mjs";

const sample = () => exportSettingsBundle({
  prefs: { theme: "dark", brand_name: "Example Café", notify_channel: "whatsapp" },
  templates: [{ name: "Food thanks", body: "Glad the food landed, {name}!" }],
  rules: [{ min_stars: 4, max_stars: 5, keyword: "Food", template_id: "food-thanks" },
          { template_id: "missing" }],
  reviewMeta: { r1: { tags: ["Food"], status: "resolved" } },
  exportedAt: "2027-01-02T00:00:00.000Z",
});

test("settings bundle: versioned export, rules to missing templates dropped", () => {
  const b = sample();
  assert.equal(b.format, SETTINGS_BUNDLE_FORMAT);
  assert.equal(b.format_version, 1);
  assert.equal(b.preferences.notify_channel, "email"); // never WhatsApp
  assert.equal(b.templates.length, 1);
  assert.equal(b.rules.length, 1);
  assert.equal(b.rules[0].keyword, "food");
  assert.equal(b.review_meta.r1.status, "resolved");
  assert.match(b.note, /never posts/);
});

test("settings bundle: round-trip import (object and JSON string)", () => {
  const b = sample();
  for (const input of [b, JSON.stringify(b)]) {
    const out = importSettingsBundle(input);
    assert.equal(out.ok, true);
    assert.equal(out.settings.preferences.theme, "dark");
    assert.equal(out.settings.templates[0].id, "food-thanks");
    assert.equal(out.counts.rules, 1);
    assert.equal(out.counts.review_meta, 1);
  }
});

test("settings import: rejects junk, wrong format, newer format, oversize", () => {
  assert.equal(importSettingsBundle("not json").ok, false);
  assert.equal(importSettingsBundle([1, 2]).ok, false);
  assert.equal(importSettingsBundle({ hello: "world" }).ok, false);
  const newer = importSettingsBundle({ format: SETTINGS_BUNDLE_FORMAT, format_version: 99 });
  assert.equal(newer.ok, false);
  assert.match(newer.errors[0], /newer than this/);
  assert.equal(importSettingsBundle("x".repeat(600 * 1024)).ok, false);
  assert.equal(importSettingsBundle(sample(), { mode: "yolo" }).ok, false);
});

test("settings import: legacy pre-2.24 export recognised with warning", () => {
  const out = importSettingsBundle({ prefs: { theme: "light" },
    templates: [{ name: "Hi", body: "Hello {name}" }],
    rules: [{ template_id: "hi" }] });
  assert.equal(out.ok, true);
  assert.equal(out.settings.preferences.theme, "light");
  assert.match(out.warnings.join(" "), /Legacy/);
});

test("settings import: hostile input is sanitised, nothing auto-posts", () => {
  const hostile = JSON.parse(`{"format":"${SETTINGS_BUNDLE_FORMAT}","format_version":1,
    "preferences":{"theme":"dark","notify_channel":"whatsapp","evil":"<script>"},
    "templates":[{"name":"A","body":"Thanks {name}"},{"name":"A","body":"dupe id"},
      {"name":"","body":""},{"name":"Deal","body":"Get 20% off, see example.com"}],
    "rules":[{"template_id":"a","auto_post":true},{"template_id":"ghost"}],
    "review_meta":{"__proto__":{"polluted":true},"constructor":{"x":1},
      "r9":{"tags":["VIP"],"status":"bogus","note":"ok"}}}`);
  const out = importSettingsBundle(hostile);
  assert.equal(out.ok, true);
  assert.equal(out.settings.preferences.notify_channel, "email");
  assert.equal("evil" in out.settings.preferences, false);
  assert.equal(out.settings.templates.length, 2); // dupe + empty dropped
  assert.equal(out.settings.rules.length, 1);
  assert.equal("auto_post" in out.settings.rules[0], false);
  assert.deepEqual(Object.keys(out.settings.review_meta), ["r9"]);
  assert.equal({}.polluted, undefined);
  assert.equal(out.settings.review_meta.r9.status, "open");
  assert.ok(out.counts.dropped.templates >= 2);
  assert.ok(out.warnings.some(w => /guardrails/.test(w)));
});

test("settings import: caps enforced with dropped counts", () => {
  const many = { format: SETTINGS_BUNDLE_FORMAT, format_version: 1,
    templates: Array.from({ length: 130 }, (_, i) =>
      ({ name: `T${i}`, body: `Body ${i}` })),
    rules: Array.from({ length: 80 }, () => ({ template_id: "t0" })),
    review_meta: Object.fromEntries(Array.from({ length: 520 }, (_, i) =>
      [`r${i}`, { status: "open" }])) };
  const out = importSettingsBundle(many);
  assert.equal(out.settings.templates.length, 100);
  assert.equal(out.settings.rules.length, 1); // identical rules deduped
  assert.equal(Object.keys(out.settings.review_meta).length, 500);
  assert.ok(out.counts.dropped.templates >= 30);
});

test("settings import: merge keeps current, imported wins per id/key", () => {
  const current = { templates: [{ name: "Keep", body: "Keep me" },
      { name: "Food thanks", body: "Old body" }],
    rules: [{ template_id: "keep" }],
    reviewMeta: { r1: { status: "open" }, r2: { status: "resolved" } } };
  const out = importSettingsBundle(sample(), { mode: "merge", current });
  assert.equal(out.ok, true);
  const ids = out.settings.templates.map(t => t.id).sort();
  assert.deepEqual(ids, ["food-thanks", "keep"]);
  assert.match(out.settings.templates.find(t => t.id === "food-thanks").body, /food landed/);
  assert.equal(out.settings.rules.length, 2);
  assert.equal(out.settings.review_meta.r1.status, "resolved"); // imported wins
  assert.equal(out.settings.review_meta.r2.status, "resolved"); // current kept
});

test("validateDraftRule: normalises stars/keyword, rejects missing template", () => {
  assert.deepEqual(validateDraftRule({ min_stars: 9, max_stars: 2, keyword: " Food ", template_id: "x" }),
    { min_stars: 5, max_stars: 5, keyword: "food", template_id: "x" });
  assert.equal(validateDraftRule({ template_id: "x" }, new Set(["y"])), null);
  assert.equal(validateDraftRule(null), null);
});

test("dashboard UI: portable export + import wired, no innerHTML/eval", () => {
  assert.match(APP_JS, /Export settings \(portable JSON\)/);
  assert.match(APP_JS, /Import settings/);
  assert.match(APP_JS, /cleanImportedSettings/);
  assert.match(APP_JS, /opengbiz-settings/);
  assert.match(APP_JS, /Importing never posts anything/);
  assert.doesNotMatch(APP_JS, /innerHTML|eval\(/);
  assert.ok(liveAppHtml().includes("Settings"));
});

test("settings import: review-fix regressions (version, merge cap, collisions)", () => {
  const base = { format: SETTINGS_BUNDLE_FORMAT, templates: [], rules: [] };
  for (const v of [undefined, 0, -1, 1.5, "1", {}])
    assert.equal(importSettingsBundle({ ...base, format_version: v }).ok, false, String(v));
  // Merge at cap: imported template wins, truncation counted.
  const current = { templates: Array.from({ length: 100 }, (_, i) =>
    ({ name: `Cur${i}`, body: "x" })), rules: [], reviewMeta: {} };
  const out = importSettingsBundle({ ...base, format_version: 1,
    templates: [{ name: "Newcomer", body: "hi" }],
    rules: [{ template_id: "newcomer" }] }, { mode: "merge", current });
  assert.ok(out.settings.templates.some(t => t.id === "newcomer"));
  assert.equal(out.settings.templates.length, 100);
  assert.equal(out.counts.dropped.templates, 1);
  assert.equal(out.settings.rules.length, 1);
  // Empty-id template rejected; meta keys colliding after truncation counted.
  const long = "k".repeat(210);
  const hostile = importSettingsBundle({ ...base, format_version: 1,
    templates: [{ name: "!!!", body: "hi" }],
    review_meta: { [long + "a"]: { status: "open" }, [long + "b"]: { status: "resolved" } } });
  assert.equal(hostile.settings.templates.length, 0);
  assert.equal(Object.keys(hostile.settings.review_meta).length, 1);
  assert.equal(hostile.counts.dropped.review_meta, 1);
  // UI mirror: guardrail hits surfaced, null-prototype id map, cleaned export.
  assert.match(APP_JS, /guardrail_hits/);
  assert.match(APP_JS, /Object\.create\(null\)/);
  assert.match(APP_JS, /WARNING: these templates contain links\/offers/);
});
