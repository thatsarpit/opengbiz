// Dashboard customisation logic (pure, testable). Preferences, review
// workflow metadata (tags/assignee/notes), custom reply templates and
// auto-draft rules live in the operator's browser until tenant accounts
// exist — the UI labels them local-only. Nothing here posts to Google:
// auto-draft rules only choose a draft; exact-text human approval still
// gates every reply.
import { replyGuardrails } from "./gbp.mjs";
import { validateAlertPrefs } from "./review-alerts.mjs";

export const PREF_DEFAULTS = Object.freeze({
  theme: "system", density: "comfortable", accent: "neutral",
  default_filter: "all", default_sort: "priority",
  tone: "warm", language: "auto", brand_name: "", signoff: "",
  notify_new_review: true, notify_low_star: true, notify_weekly_report: true,
  notify_channel: "email", // reports are email/dashboard/MCP only, never WhatsApp
  // Alert triage prefs (v2.35 wiring): consumed by alertQueue via
  // alertPrefsFromDashboardPrefs; local-only like the rest until tenant
  // accounts ship. Defaults mirror DEFAULT_ALERT_PREFS in review-alerts.
  alert_digest: true,
  alert_quiet_start_hour: 22, alert_quiet_end_hour: 8,
  alert_tz_offset_minutes: 330, alert_urgent_bypasses_quiet: false,
});
const pick = (v, allowed, fallback) => allowed.includes(v) ? v : fallback;
const cleanText = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const hourOr = (v, fb) => Number.isInteger(v) && v >= 0 && v <= 23 ? v : fb;
const tzOr = v => Number.isInteger(v) && v >= -720 && v <= 840
  ? v : PREF_DEFAULTS.alert_tz_offset_minutes;

/**
 * Map dashboard notification prefs to validated alert-triage prefs.
 * Semantics (labelled in Settings UI):
 *  - notify_new_review off  -> full mute (enabled_tiers: []).
 *  - notify_low_star off    -> urgent/prompt tiers off; digest may stay.
 *    A serious allegation still surfaces while any tier is on (see
 *    classifyReviewAlert) — muting low-star noise must not hide harm.
 *  - alert_digest off       -> 4-5 star digest tier off.
 *  - notify_channel dashboard -> queue is shown in dashboard only; the
 *    future sender must not email (enforced in alert-sender planning).
 * Returns { prefs, channel, errors } — prefs always validated.
 */
export function alertPrefsFromDashboardPrefs(input = {}) {
  const p = validatePrefs(input);
  const tiers = [];
  if (p.notify_new_review && p.notify_low_star) tiers.push("urgent", "prompt");
  if (p.notify_new_review && p.alert_digest) tiers.push("digest");
  const checked = validateAlertPrefs({
    enabled_tiers: tiers,
    quiet_start_hour: p.alert_quiet_start_hour,
    quiet_end_hour: p.alert_quiet_end_hour,
    tz_offset_minutes: p.alert_tz_offset_minutes,
    urgent_bypasses_quiet: p.alert_urgent_bypasses_quiet,
  });
  return { prefs: checked.ok ? checked.prefs : null,
    channel: p.notify_channel,
    errors: checked.ok ? [] : checked.errors };
}

export function validatePrefs(input = {}) {
  const p = (input && typeof input === "object" && !Array.isArray(input)) ? input : {};
  return {
    theme: pick(p.theme, ["system", "light", "dark"], PREF_DEFAULTS.theme),
    density: pick(p.density, ["comfortable", "compact"], PREF_DEFAULTS.density),
    accent: pick(p.accent, ["neutral", "blue", "green", "amber"], PREF_DEFAULTS.accent),
    default_filter: pick(p.default_filter, ["all", "unreplied", "low", "replied"], PREF_DEFAULTS.default_filter),
    default_sort: pick(p.default_sort, ["priority", "newest", "oldest", "stars_desc", "stars_asc"], PREF_DEFAULTS.default_sort),
    tone: pick(p.tone, ["warm", "professional", "playful"], PREF_DEFAULTS.tone),
    language: pick(p.language, ["auto", "en", "hinglish", "hi"], PREF_DEFAULTS.language),
    brand_name: cleanText(p.brand_name, 80),
    signoff: cleanText(p.signoff, 80),
    notify_new_review: p.notify_new_review !== false,
    notify_low_star: p.notify_low_star !== false,
    notify_weekly_report: p.notify_weekly_report !== false,
    notify_channel: pick(p.notify_channel, ["email", "dashboard"], PREF_DEFAULTS.notify_channel),
    alert_digest: p.alert_digest !== false,
    alert_quiet_start_hour: hourOr(p.alert_quiet_start_hour, PREF_DEFAULTS.alert_quiet_start_hour),
    alert_quiet_end_hour: hourOr(p.alert_quiet_end_hour, PREF_DEFAULTS.alert_quiet_end_hour),
    alert_tz_offset_minutes: tzOr(p.alert_tz_offset_minutes),
    alert_urgent_bypasses_quiet: p.alert_urgent_bypasses_quiet === true,
  };
}

// --- Review workflow metadata: tags / assignee / internal note / status ---
export const REVIEW_STATUSES = ["open", "in_progress", "waiting_customer", "resolved"];
export function validateReviewMeta(input = {}) {
  const m = (input && typeof input === "object") ? input : {};
  const tags = [...new Set((Array.isArray(m.tags) ? m.tags : [])
    .map(t => cleanText(t, 32).toLowerCase()).filter(Boolean))].slice(0, 8);
  return {
    tags,
    assignee: cleanText(m.assignee, 60),
    note: cleanText(m.note, 500),
    status: pick(m.status, REVIEW_STATUSES, "open"),
  };
}
export function filterByMeta(reviews, metaById = {}, { tag = "", assignee = "", status = "" } = {}) {
  return reviews.filter(r => {
    const m = validateReviewMeta(metaById[r.review_id] || {});
    if (tag && !m.tags.includes(String(tag).toLowerCase())) return false;
    if (assignee && m.assignee.toLowerCase() !== String(assignee).toLowerCase()) return false;
    if (status && m.status !== status) return false;
    return true;
  });
}

// --- Custom reply templates with variables ---------------------------------
// Variables: {name} {business} {stars}. Unknown variables stay visible so
// the operator notices before approving; guardrails run on the result.
export function validateTemplate(input = {}) {
  const t = (input && typeof input === "object") ? input : {};
  const name = cleanText(t.name, 60), body = String(t.body ?? "").trim().slice(0, 1000);
  const id = cleanText(t.id, 40) || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (!name || !body || !id) return null;
  return { id,
    name, body,
    language: pick(t.language, ["auto", "en", "hinglish", "hi"], "auto"),
    min_stars: Math.min(5, Math.max(1, Math.trunc(Number(t.min_stars)) || 1)),
    max_stars: Math.min(5, Math.max(1, Math.trunc(Number(t.max_stars)) || 5)) };
}
export function renderTemplate(template, review = {}, prefs = {}) {
  const t = validateTemplate(template);
  if (!t) return null;
  const first = String(review.reviewer || "").trim().split(/\s+/)[0] || "";
  const text = t.body
    .replaceAll("{name}", first)
    .replaceAll("{business}", cleanText(prefs.brand_name, 80) || "us")
    .replaceAll("{stars}", String(review.stars ?? ""))
    .replace(/\s{2,}/g, " ").trim();
  const signed = prefs.signoff ? `${text}\n— ${cleanText(prefs.signoff, 80)}` : text;
  return { template_id: t.id, draft: signed, guardrail_blocks: replyGuardrails(signed),
    needs_human_approval: true };
}

// --- Auto-draft rules: choose a template, never auto-post -------------------
// Rule: { min_stars, max_stars, keyword, template_id }. First match wins;
// low-star (1-3) always stays human-approved regardless of rule.
export function evaluateDraftRules(rules, review = {}, templates = [], prefs = {}) {
  const list = (Array.isArray(rules) ? rules : []).slice(0, 50);
  const comment = String(review.comment || "").toLowerCase();
  for (const rule of list) {
    if (!rule || typeof rule !== "object") continue;
    const min = Math.min(5, Math.max(1, Math.trunc(Number(rule.min_stars)) || 1));
    const max = Math.min(5, Math.max(min, Math.trunc(Number(rule.max_stars)) || 5));
    const stars = Number(review.stars) || 0;
    if (stars < min || stars > max) continue;
    const kw = cleanText(rule.keyword, 60).toLowerCase();
    if (kw && !comment.includes(kw)) continue;
    const template = templates.map(validateTemplate).find(t => t && t.id === rule.template_id);
    if (!template) continue;
    const rendered = renderTemplate(template, review, prefs);
    return { matched: true, rule_template_id: template.id, ...rendered,
      auto_post: false, low_star: stars <= 3,
      note: "Auto-draft only. A human approves exact text before anything posts." };
  }
  return { matched: false, auto_post: false, needs_human_approval: true };
}

// --- Export: CSV with formula-injection defence + JSON ----------------------
const csvCell = v => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // spreadsheet formula injection
  return /[",\n\r]/.test(s) ? '"' + s.replaceAll('"', '""') + '"' : s;
};
export function reviewsToCsv(reviews = [], metaById = {}) {
  const head = ["review_id", "reviewer", "stars", "created_at", "replied", "comment", "reply", "tags", "assignee", "status", "note"];
  const lines = [head.join(",")];
  for (const r of reviews) {
    const m = validateReviewMeta(metaById[r.review_id] || {});
    lines.push([r.review_id, r.reviewer, r.stars, r.created_at, r.replied ? "yes" : "no",
      r.comment, r.reply, m.tags.join(";"), m.assignee, m.status, m.note].map(csvCell).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
export function exportBundle({ client = null, reviews = [], metaById = {}, prefs = {}, report = null } = {}) {
  return { exported_at: new Date().toISOString(), client,
    preferences: validatePrefs(prefs),
    reviews: reviews.map(r => ({ ...r, workflow: validateReviewMeta(metaById[r.review_id] || {}) })),
    report, note: "Export from OpenGBiz dashboard. Drafts in this file are not posted replies." };
}

// --- Portable settings bundle: export / import (no lock-in) -----------------
// Your voice, templates, auto-draft rules and review workflow metadata are
// plain JSON you own. Export from one browser/deployment, import into
// another — or leave entirely. Import is strict: unknown keys are dropped,
// sizes are capped, dangerous object keys are rejected, rules pointing at
// missing templates are dropped, and nothing imported can auto-post
// (rules only choose a draft; exact-text human approval still gates writes).
export const SETTINGS_BUNDLE_FORMAT = "opengbiz-settings";
export const SETTINGS_BUNDLE_VERSION = 1;
export const SETTINGS_CAPS = Object.freeze({
  templates: 100, rules: 50, review_meta_entries: 500, bytes: 512 * 1024,
});
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isPlainObject = v => !!v && typeof v === "object" && !Array.isArray(v);

export function validateDraftRule(input = {}, templateIds = null) {
  if (!isPlainObject(input)) return null;
  const template_id = cleanText(input.template_id, 40);
  if (!template_id) return null;
  if (templateIds && !templateIds.has(template_id)) return null;
  const min = Math.min(5, Math.max(1, Math.trunc(Number(input.min_stars)) || 1));
  const max = Math.min(5, Math.max(min, Math.trunc(Number(input.max_stars)) || 5));
  const keyword = cleanText(input.keyword, 60).toLowerCase();
  return { min_stars: min, max_stars: max,
    ...(keyword ? { keyword } : {}), template_id };
}

function cleanTemplates(list, warnings) {
  const seen = new Set(), out = [];
  let dropped = 0;
  for (const raw of (Array.isArray(list) ? list : [])) {
    if (out.length >= SETTINGS_CAPS.templates) { dropped++; continue; }
    const t = validateTemplate(raw);
    if (!t || seen.has(t.id)) { dropped++; continue; }
    seen.add(t.id); out.push(t);
    if (replyGuardrails(t.body).length)
      warnings.push(`Template "${t.id}" would trip reply guardrails; kept, fix before use.`);
  }
  return { templates: out, dropped };
}
function cleanRules(list, templateIds) {
  const out = [], seen = new Set();
  let dropped = 0;
  for (const raw of (Array.isArray(list) ? list : [])) {
    if (out.length >= SETTINGS_CAPS.rules) { dropped++; continue; }
    const r = validateDraftRule(raw, templateIds);
    if (!r) { dropped++; continue; }
    const key = JSON.stringify(r);
    if (seen.has(key)) { dropped++; continue; }
    seen.add(key); out.push(r);
  }
  return { rules: out, dropped };
}
function cleanReviewMeta(map) {
  const out = {};
  let dropped = 0;
  if (!isPlainObject(map)) return { review_meta: out, dropped };
  for (const [rawKey, value] of Object.entries(map)) {
    const key = cleanText(rawKey, 200);
    if (!key || DANGEROUS_KEYS.has(key) || !isPlainObject(value) ||
        Object.prototype.hasOwnProperty.call(out, key) ||
        Object.keys(out).length >= SETTINGS_CAPS.review_meta_entries) {
      dropped++; continue;
    }
    out[key] = validateReviewMeta(value);
  }
  return { review_meta: out, dropped };
}

export function exportSettingsBundle({ prefs = {}, templates = [], rules = [],
  reviewMeta = {}, exportedAt = null } = {}) {
  const warnings = [];
  const { templates: cleanT } = cleanTemplates(templates, warnings);
  const ids = new Set(cleanT.map(t => t.id));
  const { rules: cleanR } = cleanRules(rules, ids);
  const { review_meta } = cleanReviewMeta(reviewMeta);
  return {
    format: SETTINGS_BUNDLE_FORMAT,
    format_version: SETTINGS_BUNDLE_VERSION,
    exported_at: exportedAt || new Date().toISOString(),
    app: "OpenGBiz",
    preferences: validatePrefs(prefs),
    templates: cleanT,
    rules: cleanR,
    review_meta,
    note: "Portable OpenGBiz settings. Importing never posts anything: " +
      "auto-draft rules only choose a draft and a human approves exact text.",
  };
}

// mode "replace": imported settings become the settings.
// mode "merge": imported wins per template id / review-meta key; rules are
// unioned (deduped); preferences come from the import.
export function importSettingsBundle(input, { mode = "replace", current = {} } = {}) {
  const errors = [], warnings = [];
  let data = input;
  if (typeof input === "string") {
    if (new TextEncoder().encode(input).length > SETTINGS_CAPS.bytes)
      return { ok: false, errors: ["Settings file is larger than 512 KB."], warnings, settings: null };
    try { data = JSON.parse(input); }
    catch { return { ok: false, errors: ["Settings file is not valid JSON."], warnings, settings: null }; }
  }
  if (!isPlainObject(data))
    return { ok: false, errors: ["Settings file must be a JSON object."], warnings, settings: null };

  let prefsIn, templatesIn, rulesIn, metaIn;
  if (data.format === SETTINGS_BUNDLE_FORMAT) {
    if (!Number.isInteger(data.format_version) || data.format_version < 1)
      return { ok: false, warnings, settings: null,
        errors: ["Settings file has a missing or invalid format_version."] };
    if (data.format_version > SETTINGS_BUNDLE_VERSION)
      return { ok: false, warnings, settings: null,
        errors: [`Settings format v${data.format_version} is newer than this ` +
          `OpenGBiz supports (v${SETTINGS_BUNDLE_VERSION}). Update OpenGBiz first.`] };
    prefsIn = data.preferences; templatesIn = data.templates;
    rulesIn = data.rules; metaIn = data.review_meta;
  } else if (isPlainObject(data.prefs) || Array.isArray(data.templates)) {
    // Pre-2.23 dashboard export: { prefs, templates, rules }.
    warnings.push("Legacy preferences export recognised; re-export after import for the versioned format.");
    prefsIn = data.prefs; templatesIn = data.templates; rulesIn = data.rules; metaIn = {};
  } else {
    return { ok: false, warnings, settings: null,
      errors: ["Not an OpenGBiz settings file (missing format tag)."] };
  }
  if (mode !== "replace" && mode !== "merge")
    return { ok: false, errors: [`Unknown import mode "${mode}".`], warnings, settings: null };

  const imported = cleanTemplates(templatesIn, warnings);
  const importedMeta = cleanReviewMeta(metaIn);
  let templates = imported.templates, review_meta = importedMeta.review_meta;
  let droppedTemplates = imported.dropped, droppedMeta = importedMeta.dropped;

  if (mode === "merge") {
    const curWarnings = [];
    const cur = cleanTemplates(current.templates, curWarnings);
    const importedIds = new Set(templates.map(t => t.id));
    const merged = [...templates,
      ...cur.templates.filter(t => !importedIds.has(t.id))];
    droppedTemplates += Math.max(0, merged.length - SETTINGS_CAPS.templates);
    templates = merged.slice(0, SETTINGS_CAPS.templates);
    const curMeta = cleanReviewMeta(current.reviewMeta ?? current.review_meta);
    review_meta = { ...curMeta.review_meta, ...review_meta };
    const metaKeys = Object.keys(review_meta);
    if (metaKeys.length > SETTINGS_CAPS.review_meta_entries) {
      droppedMeta += metaKeys.length - SETTINGS_CAPS.review_meta_entries;
      review_meta = Object.fromEntries(
        metaKeys.slice(0, SETTINGS_CAPS.review_meta_entries).map(k => [k, review_meta[k]]));
    }
  }
  const ids = new Set(templates.map(t => t.id));
  const importedRules = cleanRules(rulesIn, ids);
  let rules = importedRules.rules, droppedRules = importedRules.dropped;
  if (mode === "merge") {
    const curRules = cleanRules(current.rules, ids);
    const seen = new Set(rules.map(r => JSON.stringify(r)));
    for (const r of curRules.rules)
      if (!seen.has(JSON.stringify(r))) { rules.push(r); seen.add(JSON.stringify(r)); }
    if (rules.length > SETTINGS_CAPS.rules) {
      droppedRules += rules.length - SETTINGS_CAPS.rules;
      rules = rules.slice(0, SETTINGS_CAPS.rules);
    }
  }
  if (droppedTemplates) warnings.push(`${droppedTemplates} template(s) dropped (invalid, duplicate id, or over the ${SETTINGS_CAPS.templates} cap).`);
  if (droppedRules) warnings.push(`${droppedRules} auto-draft rule(s) dropped (invalid, duplicate, missing template, or over the ${SETTINGS_CAPS.rules} cap).`);
  if (droppedMeta) warnings.push(`${droppedMeta} review workflow entr${droppedMeta === 1 ? "y" : "ies"} dropped (invalid key/value or over the ${SETTINGS_CAPS.review_meta_entries} cap).`);

  return { ok: errors.length === 0, errors, warnings,
    counts: { templates: templates.length, rules: rules.length,
      review_meta: Object.keys(review_meta).length,
      dropped: { templates: droppedTemplates, rules: droppedRules, review_meta: droppedMeta } },
    settings: { preferences: validatePrefs(prefsIn), templates, rules, review_meta } };
}
