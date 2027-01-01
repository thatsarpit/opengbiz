import test from "node:test";
import assert from "node:assert/strict";
import { validatePrefs, validateReviewMeta, filterByMeta, validateTemplate,
  renderTemplate, evaluateDraftRules, reviewsToCsv, exportBundle } from "../src/dashboard-prefs.mjs";
import { APP_JS, liveAppHtml } from "../src/dashboard-api.mjs";

test("prefs: validated, unknown values fall back, reports never WhatsApp", () => {
  const p = validatePrefs({ theme: "dark", density: "compact", accent: "blue",
    default_filter: "unreplied", tone: "professional", language: "hinglish",
    brand_name: "  KONA  ", notify_channel: "whatsapp", evil: "<script>" });
  assert.equal(p.theme, "dark"); assert.equal(p.brand_name, "KONA");
  assert.equal(p.notify_channel, "email"); assert.equal("evil" in p, false);
  assert.equal(validatePrefs(null).default_sort, "priority");
  assert.equal(validatePrefs({ theme: "neon" }).theme, "system");
});

test("review meta: tags deduped/capped, status validated, filter works", () => {
  const m = validateReviewMeta({ tags: ["Food", "food", " VIP "], assignee: " Arpit ",
    status: "resolved", note: "called" });
  assert.deepEqual(m.tags, ["food", "vip"]); assert.equal(m.assignee, "Arpit");
  const rows = [{ review_id: "a" }, { review_id: "b" }];
  const meta = { a: m, b: { tags: ["parking"], status: "open" } };
  assert.deepEqual(filterByMeta(rows, meta, { tag: "vip" }).map(r => r.review_id), ["a"]);
  assert.deepEqual(filterByMeta(rows, meta, { status: "open" }).map(r => r.review_id), ["b"]);
  assert.equal(validateReviewMeta({ status: "bogus" }).status, "open");
});

test("custom templates: variables render, guardrails run, approval required", () => {
  const t = validateTemplate({ name: "Thanks", body: "Thank you {name} for {stars} stars at {business}!" });
  const out = renderTemplate(t, { reviewer: "Niketan S", stars: 5 }, { brand_name: "KONA", signoff: "Team KONA" });
  assert.match(out.draft, /Thank you Niketan for 5 stars at KONA!/);
  assert.match(out.draft, /Team KONA/); assert.equal(out.needs_human_approval, true);
  assert.equal(validateTemplate({ name: "", body: "x" }), null);
  const bad = renderTemplate({ name: "Bad", body: "Get 20% off next visit {name}, see example.com" }, { reviewer: "A" });
  assert.ok(bad.guardrail_blocks.length > 0);
});

test("auto-draft rules: first match, keyword+stars, never auto-posts", () => {
  const templates = [{ name: "Low", body: "Sorry {name}, we will fix it." },
    { name: "Food", body: "Glad the food landed, {name}!" }];
  const rules = [{ min_stars: 1, max_stars: 3, template_id: "low" },
    { min_stars: 4, max_stars: 5, keyword: "food", template_id: "food" }];
  const low = evaluateDraftRules(rules, { stars: 2, reviewer: "Asha", comment: "cold food" }, templates);
  assert.equal(low.matched, true); assert.equal(low.auto_post, false); assert.equal(low.low_star, true);
  const hi = evaluateDraftRules(rules, { stars: 5, reviewer: "Raj", comment: "great food" }, templates);
  assert.match(hi.draft, /Raj/);
  assert.equal(evaluateDraftRules(rules, { stars: 5, comment: "parking" }, templates).matched, false);
  assert.equal(evaluateDraftRules([{ template_id: "missing" }], { stars: 5 }, templates).matched, false);
});

test("export: CSV escapes + formula injection, JSON bundle honest", () => {
  const csv = reviewsToCsv([{ review_id: "r1", reviewer: "=cmd", stars: 1,
    created_at: "2027-01-01", replied: false, comment: 'bad, "cold"', reply: "" }],
    { r1: { tags: ["food"], assignee: "Arpit", status: "open" } });
  assert.match(csv, /review_id,reviewer,stars/);
  assert.match(csv, /'=cmd/); assert.match(csv, /"bad, ""cold"""/); assert.match(csv, /food,Arpit,open/);
  const bundle = exportBundle({ client: { id: "kona" }, reviews: [{ review_id: "r1" }] });
  assert.equal(bundle.reviews[0].workflow.status, "open");
  assert.match(bundle.note, /not posted/);
});

test("dashboard UI: settings/templates sections, bulk + local-only labels", () => {
  const html = liveAppHtml();
  for (const s of ["Templates & voice", "Settings", "Bulk actions", "Export CSV"])
    assert.ok(html.includes(s) || APP_JS.includes(s), s);
  assert.match(APP_JS, /opengbiz-prefs/);
  assert.match(APP_JS, /local-only|this browser only/i);
  assert.doesNotMatch(APP_JS, /innerHTML|eval\(/);
});

test("posts operator dashboard: endpoint validation + UI hooks", async () => {
  const { liveAppHtml: html } = await import("../src/dashboard-api.mjs");
  const page = html();
  for (const s of ["post-filter", "post-topic", "post-search", "data-posts-list",
    "data-approval-status", "data-approvals-list"]) assert.ok(page.includes(s), s);
  assert.match(APP_JS, /loadPosts/); assert.match(APP_JS, /renderPosts/);
  assert.match(APP_JS, /Load more audit entries/);
});
