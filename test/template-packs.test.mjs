import { test } from "node:test";
import assert from "node:assert/strict";
import { TEMPLATE_PACKS, listTemplatePacks, getTemplatePack,
  templatePackBundle, applyTemplatePack, templatePackGuardrailHits }
  from "../src/template-packs.mjs";
import { importSettingsBundle, evaluateDraftRules }
  from "../src/dashboard-prefs.mjs";

test("packs: at least four verticals, unique ids, sane counts", () => {
  assert.ok(TEMPLATE_PACKS.length >= 4);
  const ids = TEMPLATE_PACKS.map(p => p.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const pack of listTemplatePacks()) {
    assert.ok(pack.template_count >= 4, pack.id);
    assert.ok(pack.rule_count >= 2, pack.id);
    assert.ok(pack.description.length > 20, pack.id);
  }
});

test("packs: every template is guardrail-clean, no gating/incentive copy", () => {
  assert.deepEqual(templatePackGuardrailHits(), []);
  for (const pack of TEMPLATE_PACKS)
    for (const tpl of pack.templates) {
      assert.doesNotMatch(tpl.body, /5[-\s]?star|five[-\s]?star/i, tpl.id);
      assert.doesNotMatch(tpl.body, /discount|coupon|free offer|% off/i, tpl.id);
      assert.doesNotMatch(tpl.body, /https?:|www\./i, tpl.id);
    }
});

test("packs: each bundle round-trips through strict import, nothing dropped", () => {
  for (const pack of TEMPLATE_PACKS) {
    const bundle = templatePackBundle(pack.id);
    assert.equal(bundle.format, "opengbiz-settings");
    assert.equal(bundle.preferences.brand_name, "");
    const res = importSettingsBundle(JSON.stringify(bundle));
    assert.equal(res.ok, true, pack.id);
    assert.equal(res.counts.templates, pack.templates.length, pack.id);
    assert.equal(res.counts.rules, pack.rules.length, pack.id);
    assert.equal(res.counts.dropped.templates, 0, pack.id);
    assert.equal(res.counts.dropped.rules, 0, pack.id);
    assert.deepEqual(res.warnings, [], pack.id);
  }
  assert.equal(templatePackBundle("nope"), null);
  assert.equal(getTemplatePack("nope"), null);
});

test("packs: apply merges, operator prefs win, never auto-posts", () => {
  const current = {
    preferences: { brand_name: "KONA Café", signoff: "Team KONA", theme: "dark" },
    templates: [{ id: "mine", name: "Mine", body: "Thanks {name} from {business}.",
      language: "en", min_stars: 4, max_stars: 5 }],
    rules: [],
  };
  const res = applyTemplatePack("cafe-restaurant", current);
  assert.equal(res.ok, true);
  assert.equal(res.auto_post, false);
  assert.equal(res.settings.preferences.brand_name, "KONA Café");
  assert.equal(res.settings.preferences.signoff, "Team KONA");
  assert.equal(res.settings.preferences.theme, "dark");
  const ids = res.settings.templates.map(t => t.id);
  assert.ok(ids.includes("mine") && ids.includes("cafe-praise"));
  // Rules choose drafts only; low-star stays human-approved.
  const draft = evaluateDraftRules(res.settings.rules,
    { stars: 2, comment: "very slow service", reviewer: "Asha" },
    res.settings.templates, res.settings.preferences);
  assert.equal(draft.matched, true);
  assert.equal(draft.rule_template_id, "cafe-slow");
  assert.equal(draft.auto_post, false);
  assert.equal(draft.needs_human_approval, true);
  assert.deepEqual(draft.guardrail_blocks, []);
});

test("packs: unknown pack fails closed", () => {
  const res = applyTemplatePack("does-not-exist", {});
  assert.equal(res.ok, false);
  assert.equal(res.settings, null);
});
