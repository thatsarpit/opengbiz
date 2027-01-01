// Starter template packs: agency-ready reply voices as portable settings
// bundles. A pack is just an opengbiz-settings bundle (templates + auto-draft
// rules + tone preferences) an operator can preview and merge in one click
// instead of writing templates from a blank page. Applying a pack never
// posts anything: rules only choose a draft and exact-text human approval
// still gates every reply. Pack copy follows the same rules as the product:
// no links/offers in replies (guardrail-clean), no star-gating, no
// incentives, no "5-star" asks, same honest ask for everyone.
import { exportSettingsBundle, importSettingsBundle } from "./dashboard-prefs.mjs";
import { replyGuardrails } from "./gbp.mjs";

const t = (id, name, body, min_stars, max_stars, language = "en") =>
  ({ id, name, body, language, min_stars, max_stars });

export const TEMPLATE_PACKS = Object.freeze([
  {
    id: "cafe-restaurant",
    name: "Café & restaurant",
    vertical: "Food and drink",
    description: "Warm, specific replies for cafés and restaurants, with a Hinglish option for praise.",
    prefs: { tone: "warm", language: "auto" },
    templates: [
      t("cafe-praise", "Café praise",
        "Thank you {name}! Glad you enjoyed your time at {business}. Hope to see you again soon.", 4, 5),
      t("cafe-food", "Food praise",
        "Thank you {name}! Happy the food landed well at {business}. The kitchen team will love reading this.", 4, 5),
      t("cafe-praise-hinglish", "Café praise (Hinglish)",
        "Thank you {name}! {business} mein aapko achha laga, yahi sabse badi baat hai. Phir zaroor aaiye.", 4, 5, "hinglish"),
      t("cafe-mixed", "Mixed visit",
        "Thank you for the honest feedback, {name}. Glad parts of your visit worked, and we are looking at what did not. Hope we can do better next time at {business}.", 3, 4),
      t("cafe-sorry", "Sorry, we will fix it",
        "Sorry {name}, this is not the experience we want at {business}. Please tell us what went wrong so we can fix it properly.", 1, 3),
      t("cafe-slow", "Slow service apology",
        "Sorry for the wait, {name}. That is on us, and we are working on our timings at {business}. Thank you for telling us.", 1, 3),
    ],
    rules: [
      { min_stars: 1, max_stars: 3, keyword: "slow", template_id: "cafe-slow" },
      { min_stars: 1, max_stars: 3, template_id: "cafe-sorry" },
      { min_stars: 4, max_stars: 5, keyword: "food", template_id: "cafe-food" },
      { min_stars: 4, max_stars: 5, template_id: "cafe-praise" },
    ],
  },
  {
    id: "clinic-dental",
    name: "Clinic & dental",
    vertical: "Healthcare",
    description: "Calm, professional replies. No medical detail, no promises about outcomes, problems taken offline.",
    prefs: { tone: "professional", language: "en" },
    templates: [
      t("clinic-praise", "Clinic praise",
        "Thank you {name}. We are glad your visit to {business} went well and appreciate you trusting us with your care.", 4, 5),
      t("clinic-staff", "Staff praise",
        "Thank you {name}. We will pass your kind words to the team at {business} — they will be glad to hear them.", 4, 5),
      t("clinic-mixed", "Mixed visit",
        "Thank you for the feedback, {name}. We are glad parts of your visit went well and we are reviewing what could be better at {business}.", 3, 4),
      t("clinic-sorry", "Sorry, please talk to us",
        "Sorry {name}, we are concerned to read this. Please contact {business} directly so we can understand what happened and help.", 1, 3),
      t("clinic-wait", "Long wait apology",
        "Sorry for the wait, {name}. We know your time matters and we are working on our scheduling at {business}.", 1, 3),
    ],
    rules: [
      { min_stars: 1, max_stars: 3, keyword: "wait", template_id: "clinic-wait" },
      { min_stars: 1, max_stars: 3, template_id: "clinic-sorry" },
      { min_stars: 4, max_stars: 5, template_id: "clinic-praise" },
    ],
  },
  {
    id: "salon-spa",
    name: "Salon & spa",
    vertical: "Beauty and wellness",
    description: "Friendly replies that credit the stylist and invite the next visit, without offers.",
    prefs: { tone: "warm", language: "auto" },
    templates: [
      t("salon-praise", "Salon praise",
        "Thank you {name}! So glad you loved your visit to {business}. See you next time.", 4, 5),
      t("salon-stylist", "Stylist praise",
        "Thank you {name}! We will make sure your stylist at {business} reads this. Glad you are happy with the result.", 4, 5),
      t("salon-mixed", "Mixed visit",
        "Thank you for telling us, {name}. Glad some of it worked and sorry the rest did not. We would love to get it right next time at {business}.", 3, 4),
      t("salon-sorry", "Sorry, we will fix it",
        "Sorry {name}, this is not the standard we aim for at {business}. Please tell us what went wrong so we can put it right.", 1, 3),
    ],
    rules: [
      { min_stars: 1, max_stars: 3, template_id: "salon-sorry" },
      { min_stars: 4, max_stars: 5, template_id: "salon-praise" },
    ],
  },
  {
    id: "trades-services",
    name: "Trades & home services",
    vertical: "Local services",
    description: "Plain-spoken replies for plumbers, electricians, repair and home-service teams.",
    prefs: { tone: "professional", language: "en" },
    templates: [
      t("trades-praise", "Job praise",
        "Thank you {name}. Glad we could get the job done well at {business}. We are here whenever you need us again.", 4, 5),
      t("trades-punctual", "On-time praise",
        "Thank you {name}. Turning up on time and finishing clean is exactly what we aim for at {business}.", 4, 5),
      t("trades-mixed", "Mixed job",
        "Thank you for the honest feedback, {name}. Glad the work itself was right, and we are looking at the parts that were not. — {business}", 3, 4),
      t("trades-sorry", "Sorry, we will put it right",
        "Sorry {name}, this is not how we want a job to go. Please contact {business} directly so we can understand and put it right.", 1, 3),
      t("trades-price", "Price concern",
        "Thank you for raising this, {name}. We explain costs before work starts, and we are sorry if that was not clear. Please talk to {business} so we can go through it with you.", 1, 3),
    ],
    rules: [
      { min_stars: 1, max_stars: 3, keyword: "price", template_id: "trades-price" },
      { min_stars: 1, max_stars: 3, template_id: "trades-sorry" },
      { min_stars: 4, max_stars: 5, template_id: "trades-praise" },
    ],
  },
]);

export function listTemplatePacks() {
  return TEMPLATE_PACKS.map(p => ({
    id: p.id, name: p.name, vertical: p.vertical, description: p.description,
    template_count: p.templates.length, rule_count: p.rules.length,
    templates: p.templates.map(x => ({ id: x.id, name: x.name,
      min_stars: x.min_stars, max_stars: x.max_stars, language: x.language })),
  }));
}

export function getTemplatePack(id) {
  return TEMPLATE_PACKS.find(p => p.id === String(id || "")) || null;
}

// A pack as a portable settings bundle. Brand name and sign-off are left
// blank on purpose: applying a pack must never overwrite the operator's own
// branding (see applyTemplatePack).
export function templatePackBundle(id) {
  const pack = getTemplatePack(id);
  if (!pack) return null;
  return exportSettingsBundle({
    prefs: { ...pack.prefs, brand_name: "", signoff: "" },
    templates: pack.templates, rules: pack.rules, reviewMeta: {},
  });
}

// Merge a pack into current settings. Current preferences (brand, sign-off,
// theme, notifications) always win; only tone/language defaults come from
// the pack when the operator has not set a brand yet. Templates merge by
// id (pack wins on clash), rules union. Never posts anything.
export function applyTemplatePack(id, current = {}) {
  const bundle = templatePackBundle(id);
  if (!bundle) return { ok: false, errors: [`Unknown template pack "${id}".`],
    warnings: [], settings: null };
  const merged = importSettingsBundle(bundle, { mode: "merge", current });
  if (!merged.ok) return merged;
  const curPrefs = (current && typeof current === "object" && current.preferences) || {};
  // Operator's existing preferences always win over pack defaults; the pack
  // only supplies tone/language when nothing is set yet.
  merged.settings.preferences = { ...merged.settings.preferences, ...curPrefs };
  return { ...merged, pack_id: id, auto_post: false,
    note: "Pack applied to settings only. A human approves exact text before anything posts." };
}

// Every shipped pack template must be guardrail-clean; used by tests and
// safe to call at runtime as a self-check.
export function templatePackGuardrailHits() {
  const hits = [];
  for (const pack of TEMPLATE_PACKS)
    for (const tpl of pack.templates) {
      const blocks = replyGuardrails(tpl.body);
      if (blocks.length) hits.push({ pack_id: pack.id, template_id: tpl.id, blocks });
    }
  return hits;
}
