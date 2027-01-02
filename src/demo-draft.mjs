// Free paste-a-review demo (/try/ + POST /api/demo/draft).
//
// Why deterministic, not a public AI call: a public, unauthenticated LLM
// endpoint is an abuse/cost/PII magnet, and review text pasted by a stranger
// must never reach a provider. This preview is rule-based aspect extraction
// over the pasted text, runs in the Worker, stores nothing, logs nothing,
// and every variant must pass the same validateDraft guardrails as AI drafts
// (no links/offers/gating/fake claims). The hosted product drafts in the
// operator's saved voice; this page says so plainly instead of pretending
// the preview is the product. Drafts only — nothing here can post.
import { redactPII, validateDraft, MAX_REVIEW_CHARS } from "./ai-draft.mjs";
import { detectLanguage } from "./templates.mjs";
import { APP_NAME, VERSION, waLink } from "./config.mjs";
import { siteOrigin } from "./legal.mjs";

export const DEMO_DRAFT_LIMITS = Object.freeze({
  maxReviewChars: MAX_REVIEW_CHARS, maxBusinessChars: 60, maxNameChars: 30,
});

// Aspect lexicon: what the reviewer actually mentioned, so the draft can
// reference it instead of generic copy-paste. Labels are ours, never quoted
// reviewer text (quoting risks echoing PII/abuse back into a public reply).
const ASPECTS = [
  ["food", /\b(food|coffee|meal|taste|tasty|delicious|dish|menu|breakfast|lunch|dinner|pizza|burger|chai|khana)\b/i],
  ["staff", /\b(staff|waiter|server|team|service|hospitality|reception|doctor|dentist|stylist|technician)\b/i],
  ["wait", /\b(wait|waited|waiting|slow|delay|queue|late|appointment)\b/i],
  ["cleanliness", /\b(clean|dirty|hygiene|washroom|toilet|smell|dust)\b/i],
  ["price", /\b(price|priced|expensive|cheap|cost|bill|charge|value|worth)\b/i],
  ["ambience", /\b(ambience|ambiance|atmosphere|vibe|music|decor|view|seating|parking|location)\b/i],
  ["quality", /\b(quality|work|repair|treatment|haircut|result|product)\b/i],
];
const SERIOUS = /\b(food poisoning|poison\w*|hospital|injur\w*|allergic|allergy|scam|fraud|stole|theft|police|legal|lawyer|discriminat\w*|harass\w*|rat|cockroach|insect|expired medicine|wrong medicine|died|death|racist|molest\w*|zeher|bimar|बीमार|ज़हर)\b/i;

// Labels are echoed into drafts, so they get a tight charset: letters,
// numbers, spaces and & ' . - only. Bidi/control/format chars (visual
// spoofing), links, handles and claim punctuation never survive.
const cleanLabel = (v, max) => (typeof v === "string" ? v : "")
  .replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, " ")
  .replace(/[^\p{L}\p{M}\p{N} &'’.-]+/gu, " ")
  .replace(/\s+/g, " ").trim().slice(0, max).trim();

export function parseDemoDraftInput(body) {
  if (!body || typeof body !== "object" || Array.isArray(body))
    return { ok: false, code: "invalid_argument", message: "JSON object required" };
  const allowed = new Set(["review", "stars", "business_name", "reviewer_name", "language"]);
  for (const k of Object.keys(body))
    if (!allowed.has(k)) return { ok: false, code: "invalid_argument", message: `unknown field: ${k}` };
  const review = typeof body.review === "string" ? body.review.trim() : "";
  if (!review) return { ok: false, code: "invalid_argument", message: "review text is required" };
  if (review.length > DEMO_DRAFT_LIMITS.maxReviewChars)
    return { ok: false, code: "invalid_argument", message: `review over ${DEMO_DRAFT_LIMITS.maxReviewChars} characters` };
  const stars = body.stars;
  if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 1 || stars > 5)
    return { ok: false, code: "invalid_argument", message: "stars must be an integer 1-5" };
  const language = body.language === undefined ? "auto" : body.language;
  if (!["auto", "en", "hinglish", "hi"].includes(language))
    return { ok: false, code: "invalid_argument", message: "language must be auto, en, hinglish or hi" };
  for (const f of ["business_name", "reviewer_name"])
    if (body[f] !== undefined && typeof body[f] !== "string")
      return { ok: false, code: "invalid_argument", message: `${f} must be a string` };
  return { ok: true, input: {
    review, stars, language,
    businessName: cleanLabel(body.business_name, DEMO_DRAFT_LIMITS.maxBusinessChars),
    reviewerName: cleanLabel(body.reviewer_name, DEMO_DRAFT_LIMITS.maxNameChars).split(" ")[0] || "",
  } };
}

const ASPECT_PHRASE = {
  en: { food: "the food", staff: "our team", wait: "the wait", cleanliness: "cleanliness",
    price: "the pricing", ambience: "the ambience", quality: "the quality of work" },
  hinglish: { food: "khana", staff: "hamari team", wait: "wait", cleanliness: "safai",
    price: "pricing", ambience: "mahol", quality: "kaam ki quality" },
  hi: { food: "खाना", staff: "हमारी टीम", wait: "इंतज़ार", cleanliness: "सफ़ाई",
    price: "कीमत", ambience: "माहौल", quality: "काम की गुणवत्ता" },
};

function variants({ stars: rawStars, lang, name, business, aspects, serious }) {
  const stars = serious ? Math.min(rawStars, 2) : rawStars; // never cheerful over a serious allegation
  const hi = name ? ` ${name}` : "";
  const a = aspects.map(k => ASPECT_PHRASE[lang][k]).filter(Boolean);
  const sign = business ? `\n— Team ${business}` : "";
  const cap = (t) => t ? t[0].toUpperCase() + t.slice(1) : t;
  const join = (xs) => xs.length <= 1 ? (xs[0] || "") : `${xs.slice(0, -1).join(", ")} ${lang === "en" ? "and" : lang === "hi" ? "और" : "aur"} ${xs.at(-1)}`;
  if (lang === "hi") {
    if (stars >= 4) return [
      `धन्यवाद${hi}! ${a.length ? `${join(a)} आपको पसंद आया, यह जानकर बहुत खुशी हुई।` : "आपका अनुभव अच्छा रहा, यह जानकर बहुत खुशी हुई।"} फिर ज़रूर आइए।${sign}`,
      `धन्यवाद${hi}, आपकी राय हमारे लिए बहुत मायने रखती है। जल्द फिर मिलेंगे।${sign}`,
      `धन्यवाद${hi}! फिर आइए, स्वागत रहेगा।${sign}`];
    if (stars === 3) return [
      `ईमानदार फीडबैक के लिए धन्यवाद${hi}। ${a.length ? `${join(a)} पर आपकी बात नोट कर ली है।` : "आपकी बात नोट कर ली है।"} अगली बार और बेहतर करने की कोशिश करेंगे।${sign}`,
      `धन्यवाद${hi}। आपका अनुभव और बेहतर होना चाहिए था — हम इस पर काम करेंगे।${sign}`,
      `फीडबैक के लिए धन्यवाद${hi}, सुधार की कोशिश रहेगी।${sign}`];
    return [
      `माफ़ कीजिए${hi}, ऐसा अनुभव हम बिल्कुल नहीं चाहते थे। ${a.length ? `${join(a)} को लेकर आपकी बात टीम तक पहुँचा दी है।` : "आपकी बात टीम तक पहुँचा दी है।"} बताने के लिए धन्यवाद।${sign}`,
      `माफ़ कीजिए${hi}। आपकी शिकायत गंभीरता से ली है और टीम इसे देखेगी।${sign}`,
      `माफ़ कीजिए${hi}, बताने के लिए धन्यवाद। हम सुधार करेंगे।${sign}`];
  }
  if (lang === "hinglish") {
    if (stars >= 4) return [
      `Thank you${hi}! ${a.length ? `Aapko ${join(a)} pasand aaya, bahut khushi hui.` : "Aapka experience accha raha, bahut khushi hui."} Phir zaroor aaiye.${sign}`,
      `Thank you${hi}, aapki raay hamare liye bahut important hai. Jald phir milenge.${sign}`,
      `Thank you${hi}! Phir aaiye, swagat rahega.${sign}`];
    if (stars === 3) return [
      `Honest feedback ke liye thank you${hi}. ${a.length ? `${cap(join(a))} par aapki baat note kar li hai.` : "Aapki baat note kar li hai."} Agli baar aur better karne ki koshish karenge.${sign}`,
      `Thank you${hi}. Aapka experience aur better hona chahiye tha, hum is par kaam karenge.${sign}`,
      `Feedback ke liye thank you${hi}, sudhaar ki koshish rahegi.${sign}`];
    return [
      `Sorry${hi}, ye experience hum bilkul nahi chahte the. ${a.length ? `${cap(join(a))} ko lekar aapki baat team tak pahuncha di hai.` : "Aapki baat team tak pahuncha di hai."} Batane ke liye thank you.${sign}`,
      `Sorry${hi}. Aapki shikayat gambhirta se li hai aur team ise dekhegi.${sign}`,
      `Sorry${hi}, batane ke liye thank you. Hum sudhaar karenge.${sign}`];
  }
  if (stars >= 4) return [
    `Thank you${hi}! ${a.length ? `So glad ${join(a)} stood out for you.` : "So glad you had a good experience with us."} Hope to see you again soon.${sign}`,
    `Thank you${hi} — feedback like this means a lot to the whole team. See you again soon.${sign}`,
    `Thank you${hi}! Hope to welcome you back soon.${sign}`];
  if (stars === 3) return [
    `Thank you for the honest feedback${hi}. ${a.length ? `We have noted your point about ${join(a)}.` : "We have noted your feedback."} We will work on doing better next time.${sign}`,
    `Thank you${hi}. Your experience should have been better, and we are looking at where we fell short.${sign}`,
    `Thank you for telling us${hi} — we will keep improving.${sign}`];
  return [
    `We are sorry${hi} — this is not the experience we want anyone to have. ${serious
      ? "We take what you have described seriously and the team will look into it."
      : a.length ? `We have passed your point about ${join(a)} to the team.` : "We have passed this to the team."} Thank you for telling us.${sign}`,
    `We are sorry${hi}. We have taken this seriously and the team will review what happened.${sign}`,
    `Sorry${hi}, and thank you for telling us. We will do better.${sign}`];
}

const TONE_LABELS = ["Warm", "Professional", "Short"];

/** Pure: no storage, no provider call, no posting capability. */
export function demoDraft(input) {
  const { text: safeReview, redactions } = redactPII(input.review);
  const lang = input.language === "auto" ? detectLanguage(safeReview) : input.language;
  const NEG = /\b(rude|bad|poor|slow|dirty|worst|terrible|awful|overpriced|expensive|cold|stale|unhygienic|careless|ignored|ganda|bekaar)\b/i;
  const aspects = ASPECTS.filter(([, re]) => {
      const m = safeReview.match(re); if (!m) return false;
      if (input.stars < 4) return true; // low-star: naming the complaint is the point
      const clause = safeReview.split(/[,;.]|\bbut\b|\bbas\b|\blekin\b/i)
        .find(c => re.test(c)) || "";
      return !NEG.test(clause); // never praise what the reviewer criticised
    }).map(([k]) => k).slice(0, 2);
  const serious = SERIOUS.test(safeReview);
  const build = (name, business) => variants({ stars: input.stars, lang, name, business, aspects, serious })
    .map((text, i) => ({ tone: TONE_LABELS[i], text, guardrails: validateDraft(text) }))
    .filter(d => d.guardrails.ok)
    .map(({ tone, text }) => ({ tone, text, guardrail_blocks: [] }));
  // A label can trip a guardrail ("Discount Cafe"); never return zero drafts.
  let drafts = build(input.reviewerName, input.businessName);
  if (drafts.length < 3) drafts = build("", "");
  if (drafts.length < 3) drafts = build("", "").slice(0, 3);
  return {
    ok: true, preview: true, stored: false, provider_call: false,
    needs_human_approval: true, auto_post: false,
    stars: input.stars, language: lang, aspects_detected: aspects,
    redactions, serious_allegation: serious,
    warnings: [
      ...(serious ? ["This review mentions a serious allegation. Read it yourself before replying; the draft apologises for the experience without admitting liability or inventing facts."] : []),
      ...(Object.keys(redactions).length ? ["Personal details in the pasted text were redacted before drafting and never appear in a draft."] : []),
    ],
    drafts,
    risk_checks: ["no links, emails or phone numbers", "no discounts, coupons or offers",
      "never asks the reviewer to change their rating", "no invented refunds, fixes or promises",
      "no superlative or guaranteed claims", "personal details redacted before drafting"],
    note: "Instant rule-based preview. Not stored in our database, not logged by the app, and no AI provider saw your text. In OpenGBiz, drafts are written in your saved voice and a human approves the exact text before anything posts.",
  };
}

// Star-rating examples for /try/: fictional reviews, replies produced by
// demoDraft itself so the page can never show copy the guardrails would
// block. Guidance is practice, not a ranking/results claim.
const EXAMPLE_INPUTS = [
  { stars: 5, reviewer: "Priya", review: "Lovely food, friendly staff and comfortable seating. Will come again.",
    guidance: "Name what they praised, thank them by name, keep it short. A 5-star reply is for the next reader as much as the reviewer." },
  { stars: 4, reviewer: "Rohan", review: "Great ambience and music, and the food was good too.",
    guidance: "Thank them and name the positives they mentioned. If a 4-star review names one friction point, acknowledge it plainly — never argue, and never promise a fix you cannot deliver." },
  { stars: 3, reviewer: "Meera", review: "Average experience. We waited a long time for our order.",
    guidance: "A 3-star review is a gift: it tells you exactly what to fix. Note the specific point, do not get defensive, do not offer a discount to change the rating." },
  { stars: 2, reviewer: "Arjun", review: "Waited 40 minutes and the food arrived cold.",
    guidance: "Apologise for the experience, name the complaint back so they know it was read, and say the team will look at it. Never invent a refund or a cause." },
  { stars: 1, reviewer: "Sana", review: "Dirty washroom and a long wait. Very disappointed.",
    guidance: "Stay calm and brief. Apologise, take it seriously, no excuses and no counter-attack — future customers judge the reply, not the argument." },
];
export const STAR_EXAMPLES = Object.freeze(EXAMPLE_INPUTS.map(e => {
  const out = demoDraft({ review: e.review, stars: e.stars, language: "en",
    businessName: "Demo Café", reviewerName: e.reviewer });
  const hinglish = demoDraft({ review: e.review, stars: e.stars, language: "hinglish",
    businessName: "Demo Café", reviewerName: e.reviewer });
  const reply = out.drafts[0]?.text ?? "", hinglishReply = hinglish.drafts[0]?.text ?? "";
  return Object.freeze({ ...e, fictional: true, reply, hinglish_reply: hinglishReply,
    guardrails_passed: !!reply && !!hinglishReply
      && validateDraft(reply).ok && validateDraft(hinglishReply).ok });
}));

const esc = s => String(s).replace(/[&<>"]/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

export function tryHtml(origin) {
  const base = siteOrigin(origin);
  const wa = waLink("Hi, I tried the OpenGBiz review-reply demo and want it for my Google Business Profile. Business: __ City/country: __ Locations: __");
  const faq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [
    ["Is the review reply generator free?", "Yes. Paste a review, pick the star rating, and get three guardrail-checked draft replies. No sign-up and no email wall."],
    ["Is my pasted review stored or sent to an AI company?", "No. The preview is rule-based, runs on our server, is not stored in our database or logged by the app, and makes no AI provider call. Personal details in the text are redacted before drafting; your IP is kept briefly in memory only for rate limiting."],
    ["Will this post the reply to Google for me?", "No. These are drafts to copy and check yourself. In OpenGBiz a human approves the exact text before anything posts."],
    ["How should a reply differ by star rating?", "5 stars: thank them and name what they praised. 3 stars: note the specific point without getting defensive. 1-2 stars: apologise for the experience, name the complaint back, and never invent a refund, cause or fix. Examples for every rating are on this page."],
  ].map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Free Google review reply generator — paste a review, get 3 drafts | ${APP_NAME}</title>
<meta name="description" content="Paste a Google review and get three guardrail-checked reply drafts free, no sign-up. Not stored in our database; no AI provider sees your text. Human approval before anything posts.">
<link rel="canonical" href="${base}/try/">
<meta name="robots" content="index,follow">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:title" content="Free Google review reply generator — ${APP_NAME}">
<meta property="og:description" content="Paste a review, get 3 reply drafts. Free, no sign-up, not stored in our database.">
<meta property="og:type" content="website"><meta property="og:url" content="${base}/try/">
<meta name="theme-color" content="#070908">
<script type="application/ld+json">${JSON.stringify(faq).replace(/</g, "\\u003c")}</script>
<style>
:root{color-scheme:light dark;--bg:#f6f7f4;--fg:#0a0f0d;--muted:#4d5a52;--card:#fff;--border:#dde3dc;--ink:#0a0f0d;--ink-fg:#f6f7f4;--accent:#0c6b3f;--accent-bg:#e9f7ee;--wa:#128c4a}
@media(prefers-color-scheme:dark){:root{--bg:#070908;--fg:#f2f5f1;--muted:#a7b3aa;--card:#101410;--border:#232b24;--ink:#f2f5f1;--ink-fg:#070908;--accent:#3dd68c;--accent-bg:#0a2417}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.6;-webkit-font-smoothing:antialiased}
a{color:inherit}.wrap{max-width:820px;margin:0 auto;padding:0 20px}
header{border-bottom:1px solid var(--border)}.bar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 0;flex-wrap:wrap}
.logo{font-weight:780;letter-spacing:-.02em;text-decoration:none;font-size:18px}
nav{display:flex;gap:16px;font-size:14.5px}nav a{color:var(--muted);text-decoration:none}
main{padding:44px 0 20px}h1{font-size:clamp(30px,5vw,44px);letter-spacing:-.034em;line-height:1.08;margin:0 0 12px}
.lede{color:var(--muted);font-size:17px;margin:0 0 26px;max-width:680px}
.panel{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:22px}
label{display:block;font-weight:650;font-size:14.5px;margin:16px 0 6px}label:first-child{margin-top:0}
textarea,input,select{width:100%;padding:12px 14px;border:1px solid var(--border);border-radius:11px;background:var(--bg);color:var(--fg);font:inherit}
textarea{min-height:120px;resize:vertical}.row{display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px}
.hint{color:var(--muted);font-size:13.5px;margin-top:6px}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:50px;padding:0 24px;border-radius:12px;border:1px solid var(--ink);background:var(--ink);color:var(--ink-fg);font-weight:680;font-size:16px;cursor:pointer;text-decoration:none;margin-top:20px}
.btn.wa{background:var(--wa);border-color:var(--wa);color:#fff}.btn.alt{background:transparent;color:var(--fg);border-color:var(--border)}
.btn:disabled{opacity:.55;cursor:wait}
.draft{border:1px solid var(--border);border-radius:14px;padding:18px;margin-top:14px;background:var(--card)}
.draft b{color:var(--accent);font-size:12.5px;text-transform:uppercase;letter-spacing:.06em}
.draft p{margin:8px 0 12px;white-space:pre-line}
.copy{border:1px solid var(--border);background:var(--bg);color:var(--fg);border-radius:9px;padding:8px 16px;font:inherit;font-size:14px;font-weight:650;cursor:pointer}
.warn{background:var(--accent-bg);border:1px solid var(--border);border-radius:12px;padding:14px 16px;margin-top:16px;color:var(--fg)}
.err{color:#b3261e;font-weight:600;margin-top:14px}
h2{font-size:22px;letter-spacing:-.02em;margin:38px 0 8px}p{color:var(--muted)}strong{color:var(--fg)}
footer{border-top:1px solid var(--border);margin-top:44px;padding:26px 0 48px;color:var(--muted);font-size:14px}
:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}
@media(max-width:640px){.row{grid-template-columns:1fr}}
</style></head><body>
<header><div class="wrap bar"><a class="logo" href="/">${APP_NAME}</a>
<nav aria-label="Primary"><a href="/">Home</a><a href="/switch/">Switch</a><a href="/benchmarks/">Benchmarks</a><a href="/#pricing">Pricing</a><a href="/dashboard">Demo</a><a href="/docs">Docs</a></nav></div></header>
<main class="wrap">
<h1>Paste a Google review.<br>Get reply drafts you can actually use.</h1>
<p class="lede">Free, no sign-up, no email wall. Three drafts — warm, professional, short — each checked against the same guardrails OpenGBiz uses before a human approves anything: no links, no offers, no asking anyone to change their rating, no invented refunds or fixes.</p>
<div class="panel">
<label for="review">The review</label>
<textarea id="review" maxlength="${DEMO_DRAFT_LIMITS.maxReviewChars}" placeholder="Paste the review text here…" aria-describedby="privacy-hint"></textarea>
<p class="hint" id="privacy-hint">Not stored in our database, not logged by the app, and no AI provider sees your text. Personal details in the paste are redacted before drafting; your IP is kept briefly in memory only for rate limiting.</p>
<div class="row">
<div><label for="stars">Star rating</label><select id="stars"><option value="5">5 stars</option><option value="4">4 stars</option><option value="3">3 stars</option><option value="2">2 stars</option><option value="1">1 star</option></select></div>
<div><label for="business">Business name (optional)</label><input id="business" maxlength="60" autocomplete="organization" placeholder="e.g. Demo Café"></div>
<div><label for="reviewer">Reviewer first name (optional)</label><input id="reviewer" maxlength="30" placeholder="e.g. Priya"></div>
</div>
<button class="btn" id="go" type="button">Draft my replies</button>
<p class="err" id="err" role="alert" hidden></p>
<div id="out" aria-live="polite"></div>
</div>
<h2 id="examples">Reply examples by star rating</h2>
<p>Fictional reviews for a fictional Demo Café — the replies are generated by the same guardrail-checked engine above, so you can see exactly how tone changes from 5 stars to 1. Adapt the words to your business; never copy a reply that promises something you have not done.</p>
${STAR_EXAMPLES.map(e => `<div class="draft"><b><span role="img" aria-label="${e.stars} out of 5 stars">${"★".repeat(e.stars)}${"☆".repeat(5 - e.stars)}</span> · example</b>
<p><strong>Review (fictional):</strong> “${esc(e.review)}” — ${esc(e.reviewer)}</p>
<p><strong>Reply:</strong> ${esc(e.reply)}</p>
<p><strong>Hinglish version:</strong> ${esc(e.hinglish_reply)}</p>
<p class="hint">${esc(e.guidance)}</p></div>`).join("\n")}
<h2>Why drafts, not auto-replies?</h2>
<p>Because a reply with your name on it should be read by you first. This preview is instant and rule-based; in <strong>${APP_NAME}</strong> every new review gets a draft in your saved voice and language, and <strong>a human approves the exact text</strong> before anything posts to Google. Approvals are single-use and expire in 15 minutes.</p>
<p>Want that for every review, plus posts, profile health and a weekly report? Self-host free forever (MIT), or hosted from $12/month.</p>
<a class="btn wa" href="${esc(wa)}">Get OpenGBiz on WhatsApp</a>
<a class="btn alt" href="/start">Start hosted</a>
<a class="btn alt" href="https://github.com/thatsarpit/opengbiz">Self-host free</a>
<h2>Common questions</h2>
<p><strong>Is it really free?</strong> Yes — no sign-up, no email wall. Fair-use rate limits apply.</p>
<p><strong>Does it post to Google?</strong> No. Copy a draft, check it, post it yourself. Nothing here can post.</p>
<p><strong>What languages?</strong> English, Hinglish and Hindi are detected from the review text.</p>
<p><strong>How should a reply differ by star rating?</strong> 5 stars: thank them and name what they praised. 3 stars: note the specific point without getting defensive. 1-2 stars: apologise for the experience, name the complaint back, and never invent a refund, cause or fix. Examples for every rating are on this page.</p>
</main>
<footer><div class="wrap">${APP_NAME} v${VERSION} · Approval-first Google Business Profile management. $0 self-host (MIT), hosted from $12/month. Not affiliated with Google.
<br><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/switch/">Switching guides</a> · <a href="https://github.com/thatsarpit/opengbiz">GitHub</a></div></footer>
<script>
var go=document.getElementById("go"),out=document.getElementById("out"),err=document.getElementById("err");
go.addEventListener("click",function(){
  err.hidden=true;go.disabled=true;go.textContent="Drafting…";
  fetch("/api/demo/draft",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({
    review:document.getElementById("review").value,
    stars:Number(document.getElementById("stars").value),
    business_name:document.getElementById("business").value,
    reviewer_name:document.getElementById("reviewer").value
  })}).then(function(r){return r.json().then(function(d){return{ok:r.ok,d:d}})})
  .then(function(x){
    if(!x.ok)throw new Error((x.d.error&&x.d.error.message)||"Something went wrong");
    out.textContent="";
    (x.d.warnings||[]).forEach(function(w){var p=document.createElement("p");p.className="warn";p.textContent=w;out.appendChild(p)});
    x.d.drafts.forEach(function(dr){
      var box=document.createElement("div");box.className="draft";
      var b=document.createElement("b");b.textContent=dr.tone+" · guardrails passed";box.appendChild(b);
      var p=document.createElement("p");p.textContent=dr.text;box.appendChild(p);
      var btn=document.createElement("button");btn.className="copy";btn.type="button";btn.textContent="Copy draft";
      btn.addEventListener("click",function(){if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(dr.text).then(function(){btn.textContent="Copied"},function(){btn.textContent="Select and copy manually"})}else{btn.textContent="Select and copy manually"}});
      box.appendChild(btn);out.appendChild(box);
    });
    var note=document.createElement("p");note.className="hint";note.textContent=x.d.note;out.appendChild(note);
  }).catch(function(e){err.textContent=e.message;err.hidden=false})
  .finally(function(){go.disabled=false;go.textContent="Draft my replies"});
});
</script>
</body></html>`;
}
