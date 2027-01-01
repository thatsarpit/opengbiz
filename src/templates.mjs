// Review-reply draft templates per client voice/language.
// Drafts only — posting still goes through approval-gated gbp_reply_review + guardrails.
import { compactReview, replyGuardrails } from "./gbp.mjs";

export const DEFAULT_VOICE = { tone: "warm", language: "auto", signoff: "", business_name: "" };
// tone: warm | professional | playful ; language: auto | en | hinglish | hi

export function detectLanguage(text = "") {
  if (/[\u0900-\u097F]/.test(text)) return "hi";
  if (/\b(bahut|accha|achha|acchi|acha|theek|thik|nahi|badhiya|khana|jagah|mast|dhanyavaad|shukriya|bhai|yaar|khaana)\b/i.test(text)) return "hinglish";
  return "en";
}
const firstName = n => (n || "").trim().split(/\s+/)[0] || "";
const T = {
  en: {
    five: ["Thank you{name}! So glad you enjoyed it — hope to see you again soon.",
           "Thank you{name}, this made our day. See you again soon!"],
    four: ["Thank you{name}! Glad you had a good time — noted your point, we'll keep improving."],
    three:["Thank you for the honest feedback{name}. We'd love to do better next time — please give us another chance."],
    low:  ["We're sorry{name}, this isn't the experience we want for you. We've noted this with the team and will fix it. Thank you for telling us."],
  },
  hinglish: {
    five: ["Thank you{name}! Bahut khushi hui aapko pasand aaya — phir zaroor aaiye."],
    four: ["Thank you{name}! Accha laga sunke — aapki baat note kar li hai, aur better karenge."],
    three:["Feedback ke liye thank you{name}. Agli baar aur better karne ki poori koshish karenge."],
    low:  ["Sorry{name}, ye experience hum bilkul nahi chahte the. Team ko bata diya hai, fix karenge. Batane ke liye thank you."],
  },
  hi: {
    five: ["धन्यवाद{name}! आपको पसंद आया, बहुत खुशी हुई — फिर ज़रूर आइए।"],
    four: ["धन्यवाद{name}! आपकी बात नोट कर ली है, और बेहतर करेंगे।"],
    three:["ईमानदार फीडबैक के लिए धन्यवाद{name}। अगली बार और बेहतर करने की कोशिश करेंगे।"],
    low:  ["माफ़ कीजिए{name}, ऐसा अनुभव हम नहीं चाहते थे। टीम को बता दिया है, सुधार करेंगे।"],
  },
};
const band = s => s >= 5 ? "five" : s === 4 ? "four" : s === 3 ? "three" : "low";

export function draftReply(review, voice = {}) {
  const v = { ...DEFAULT_VOICE, ...voice };
  const c = review.stars !== undefined && review.review_id ? review : compactReview(review);
  const lang = ["en", "hinglish", "hi"].includes(v.language) ? v.language : detectLanguage(c.comment);
  const options = (T[lang] || T.en)[band(c.stars || 3)];
  // Deterministic pick (stable per review) so re-drafting doesn't churn approvals.
  const seed = [...(c.review_id || c.comment || "")].reduce((s, ch) => s + ch.charCodeAt(0), 0);
  let text = options[seed % options.length].replace("{name}", firstName(c.reviewer) ? ` ${firstName(c.reviewer)}` : "");
  if (v.tone === "professional") text = text.replace(/!+/g, ".");
  if (v.signoff) text += `\n— ${v.signoff}`;
  else if (v.business_name) text += `\n— Team ${v.business_name}`;
  return { review_id: c.review_id, stars: c.stars, reviewer: c.reviewer, language: lang,
    tone: v.tone, draft: text, guardrail_blocks: replyGuardrails(text),
    needs_human_approval: true, low_star: (c.stars || 9) <= 3 };
}

export function bulkDrafts(reviews, voice = {}, { limit = 20, unrepliedOnly = true } = {}) {
  let rows = reviews.map(r => (r.review_id ? r : compactReview(r)));
  if (unrepliedOnly) rows = rows.filter(r => !r.replied);
  rows.sort((a, b) => (a.stars ?? 9) - (b.stars ?? 9)); // low-star first
  const lim = Number.isFinite(Number(limit)) ? Math.min(50, Math.max(1, Math.trunc(Number(limit)))) : 20;
  const drafts = rows.slice(0, lim).map(r => draftReply(r, voice));
  return { count: drafts.length, total_unreplied: rows.length, drafts,
    note: "Drafts only. Approve exact text, then post via gbp_reply_review with approval_id. 1-3 star always human-approved." };
}
export const TEMPLATE_CATALOG = Object.fromEntries(Object.entries(T).map(([lang, bands]) =>
  [lang, Object.fromEntries(Object.entries(bands).map(([b, arr]) => [b, arr.length]))]));
