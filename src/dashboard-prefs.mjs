// Dashboard customisation logic (pure, testable). Preferences, review
// workflow metadata (tags/assignee/notes), custom reply templates and
// auto-draft rules live in the operator's browser until tenant accounts
// exist — the UI labels them local-only. Nothing here posts to Google:
// auto-draft rules only choose a draft; exact-text human approval still
// gates every reply.
import { replyGuardrails } from "./gbp.mjs";

export const PREF_DEFAULTS = Object.freeze({
  theme: "system", density: "comfortable", accent: "neutral",
  default_filter: "all", default_sort: "priority",
  tone: "warm", language: "auto", brand_name: "", signoff: "",
  notify_new_review: true, notify_low_star: true, notify_weekly_report: true,
  notify_channel: "email", // reports are email/dashboard/MCP only, never WhatsApp
});
const pick = (v, allowed, fallback) => allowed.includes(v) ? v : fallback;
const cleanText = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);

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
  if (!name || !body) return null;
  return { id: cleanText(t.id, 40) || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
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
