// White-label client report link (agency proof-of-work, read-only).
//
// Research (docs/research/2027-01-02-client-report-link.md): white-label
// reporting is table stakes for agency tools, but it is usually gated
// (contract minimums, logo add-ons, quote-only tiers) and delivered as a
// login portal clients forget. The wedge here is packaging, not novelty:
// a no-login, expiring, aggregate-only link under the agency's brand that
// shows rating trend, new reviews, replies sent and queue cleared.
//
// Safety shape, deliberately narrow:
// - Aggregate only. The sanitiser is an allowlist: reviewer names, review
//   text and unknown keys are dropped however the caller built the report
//   object, and labels that look like contact details, domains or tokens
//   are rejected. A label is still trusted display text — the caller must
//   pass the business name, never a person's name.
// - Honest unknowns. A section that was not measured renders "not
//   measured", never a fake 0.
// - The link token is a bearer capability bound to scope + client +
//   connection epoch + the exact report hash, expiring (max 30 days).
//   Anyone holding it can view that one report, so the page is noindex,
//   sends no-referrer, loads no scripts and no external assets.
// - GATED: real client links are not served yet. Per-link revocation +
//   access audit now exist as a registry foundation
//   (src/client-report-links.mjs, draft schema 0013, not applied), but
//   issuing still needs the hosted tenancy gates and a wired route.
//   Until then only the fictional demo at /client-report/ is public,
//   and it says so.
import { canonicalStringify, signState, verifyState } from "./security.mjs";
import { escapeHtml, validateBranding, brandCssVars } from "./white-label.mjs";
import { APP_NAME, waLink } from "./config.mjs";
import { siteOrigin } from "./legal.mjs";

export const CLIENT_REPORT_MAX_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_COUNT = 10_000_000;

// Labels are rendered on a page a client may forward: strip controls,
// bidi/format spoofing, and anything URL/email/phone-shaped.
const cleanLabel = (v, max) => {
  if (typeof v !== "string") return "";
  const s = v.replace(/[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, max).trim();
  if (/https?:|www\.|@|\b[a-z0-9-]+\.(com|in|io|co|net|org|shop|online|site|biz|info)\b|\bat\b.+\bdot\b|\b[A-Za-z0-9_-]{24,}\b/i.test(s)) return "";
  if ((s.match(/\d/g) || []).length >= 7) return ""; // phone-shaped, any punctuation
  return s;
};
const isCount = v => Number.isInteger(v) && v >= 0 && v <= MAX_COUNT;
const isDate = v => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

/**
 * Allowlist-sanitise a client report. Returns {ok, errors[], report} where
 * report contains ONLY the aggregate fields below (frozen). Core counts
 * must be present and consistent; optional sections may be null (= not
 * measured). Unknown/PII keys are dropped, never passed through.
 */
export function sanitizeClientReport(input, { now = Date.now() } = {}) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, errors: ["report_not_object"], report: null };
  const businessLabel = cleanLabel(input.businessLabel, 80);
  if (!businessLabel) errors.push("business_label_invalid");
  const period = input.period && typeof input.period === "object" ? input.period : {};
  if (!Number.isInteger(period.days) || period.days < 1 || period.days > 90)
    errors.push("period_days_invalid");
  if (!isDate(period.start) || !isDate(period.end) || period.start > period.end)
    errors.push("period_dates_invalid");
  else {
    const spanDays = Math.round((Date.parse(period.end) - Date.parse(period.start)) / 864e5) + 1;
    if (Number.isInteger(period.days) && Math.abs(spanDays - period.days) > 1)
      errors.push("period_span_mismatch");
    if (Date.parse(period.end) > now + 864e5) errors.push("period_in_future");
  }

  const s = input.summary && typeof input.summary === "object" ? input.summary : {};
  for (const k of ["totalReviews", "ratedReviews", "newReviews", "repliesSent",
                   "unreplied", "lowStarUnreplied"])
    if (!isCount(s[k])) errors.push(`summary_${k}_invalid`);
  const avg = s.averageRating ?? null;
  if (avg !== null && !(Number.isFinite(avg) && avg >= 0 && avg <= 5))
    errors.push("summary_averageRating_invalid");
  if (isCount(s.ratedReviews) && s.ratedReviews === 0 && avg !== null)
    errors.push("summary_average_without_rated");
  if (isCount(s.totalReviews) && isCount(s.ratedReviews) && s.ratedReviews > s.totalReviews)
    errors.push("summary_rated_exceeds_total");
  if (isCount(s.totalReviews) && isCount(s.unreplied) && s.unreplied > s.totalReviews)
    errors.push("summary_unreplied_exceeds_total");
  if (isCount(s.unreplied) && isCount(s.lowStarUnreplied) && s.lowStarUnreplied > s.unreplied)
    errors.push("summary_low_star_exceeds_unreplied");
  if (isCount(s.totalReviews) && isCount(s.newReviews) && s.newReviews > s.totalReviews)
    errors.push("summary_new_exceeds_total");
  if (isCount(s.totalReviews) && isCount(s.repliesSent) && s.repliesSent > s.totalReviews)
    errors.push("summary_replies_exceed_total");
  if (isCount(s.ratedReviews) && s.ratedReviews > 0 && avg !== null &&
      Number.isFinite(avg) && avg < 1)
    errors.push("summary_average_below_one");

  let ratingDelta = null;
  if (input.ratingDelta != null) {
    const d = input.ratingDelta;
    if (!d || typeof d !== "object" || !(d.delta === null ||
        (Number.isFinite(d.delta) && d.delta >= -5 && d.delta <= 5)))
      errors.push("rating_delta_invalid");
    else ratingDelta = { delta: d.delta === null ? null : Math.round(d.delta * 100) / 100 };
  }
  let completeness = null;
  if (input.completeness != null) {
    const c = input.completeness;
    const scoreOk = c?.score === null || (Number.isFinite(c?.score) && c.score >= 0 && c.score <= 100);
    const covOk = c?.coverage === null || c?.coverage === undefined ||
      (Number.isFinite(c.coverage) && c.coverage >= 0 && c.coverage <= 1);
    if (!c || typeof c !== "object" || !scoreOk || !covOk)
      errors.push("completeness_invalid");
    else completeness = {
      score: c.score === null ? null : Math.round(c.score),
      coverage: c.coverage == null ? null : Math.round(c.coverage * 100) / 100,
      missing: Array.isArray(c.missing)
        ? [...new Set(c.missing.map(m => cleanLabel(m, 40)).filter(Boolean))].slice(0, 8) : [],
    };
  }
  let posts = null;
  if (input.posts != null) {
    const p = input.posts;
    if (!p || typeof p !== "object" ||
        !["active", "due", "stale", "none"].includes(p.state) || !isCount(p.inPeriod))
      errors.push("posts_invalid");
    else if ((p.state === "none" && p.inPeriod !== 0) ||
             (p.state === "active" && p.inPeriod === 0))
      errors.push("posts_state_count_mismatch");
    else posts = { state: p.state, inPeriod: p.inPeriod };
  }
  let approvals = null;
  if (input.approvals != null) {
    const a = input.approvals;
    if (!a || typeof a !== "object" || !isCount(a.pending) ||
        !isCount(a.approved) || !isCount(a.rejected))
      errors.push("approvals_invalid");
    else approvals = { pending: a.pending, approved: a.approved, rejected: a.rejected };
  }
  if (errors.length) return { ok: false, errors, report: null };
  const replyRatePct = s.totalReviews > 0
    ? Math.min(s.unreplied > 0 ? 99 : 100,
        Math.round(((s.totalReviews - s.unreplied) / s.totalReviews) * 100)) : null;
  const deepFreeze = o => { if (o && typeof o === "object") { Object.values(o).forEach(deepFreeze); Object.freeze(o); } return o; };
  return { ok: true, errors: [], report: deepFreeze({
    businessLabel,
    period: { days: period.days, start: period.start, end: period.end },
    summary: { totalReviews: s.totalReviews, ratedReviews: s.ratedReviews,
      newReviews: s.newReviews, repliesSent: s.repliesSent,
      unreplied: s.unreplied, lowStarUnreplied: s.lowStarUnreplied,
      averageRating: avg === null ? null : Math.round(avg * 100) / 100,
      replyRatePct },
    ratingDelta, completeness, posts, approvals,
    sampleCapped: input.sampleCapped === true,
  }) };
}

/** SHA-256 of the canonical sanitised report — the link binds to this. */
export async function clientReportHash(report) {
  const bytes = new TextEncoder().encode(canonicalStringify(report));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const SLUG_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HASH = /^[0-9a-f]{64}$/;

/** Hash of the validated branding a link was issued under, so branding
 *  cannot be swapped under an issued link. Plan/entitlement excluded. */
export async function clientBrandingHash(branding) {
  const v = validateBranding(branding || {});
  if (!v.ok) throw Object.assign(new Error("invalid branding"),
    { code: "invalid_argument" });
  const { poweredByRemovable, ...rest } = v.branding;
  const bytes = new TextEncoder().encode(canonicalStringify(rest));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Issue a client report link token. Bound to scope (tenant or operator),
 * client, connection epoch, exact report hash and branding hash; expiry
 * capped at 30 days. The payload is readable by the link holder, so
 * scope/client IDs must be opaque slugs, never internal identifiers.
 * `linkId` (registry-issued links only) is the per-link revocation /
 * audit handle; a token without one is unregistered and the registry
 * access check rejects it. Epoch bump remains the blunt kill switch.
 */
export const CLIENT_REPORT_LINK_ID = /^[A-Za-z0-9_-]{16,64}$/;
export async function issueClientReportLink(rawKey, {
  scopeId, clientId, epoch, reportHash, brandingHash, linkId = null,
  now = Date.now(), ttlMs = CLIENT_REPORT_MAX_TTL_MS,
} = {}) {
  if (!SLUG_ID.test(String(scopeId || "")) || !SLUG_ID.test(String(clientId || "")) ||
      !HASH.test(String(reportHash || "")) || !HASH.test(String(brandingHash || "")) ||
      (linkId !== null && !CLIENT_REPORT_LINK_ID.test(String(linkId))) ||
      !Number.isFinite(epoch) || !Number.isFinite(now) ||
      !Number.isFinite(ttlMs) || ttlMs <= 0)
    throw Object.assign(new Error("client report link binding incomplete"),
      { code: "invalid_argument" });
  const exp = now + Math.min(Math.max(ttlMs, 60_000), CLIENT_REPORT_MAX_TTL_MS);
  return signState(rawKey, { v: 1, kind: "client_report", scopeId, clientId,
    epoch, reportHash, brandingHash, ...(linkId ? { linkId } : {}), exp });
}

/** Verify against the CURRENT binding; any mismatch returns null so the
 *  route can answer a uniform 404 (no oracle for which field failed). */
export async function verifyClientReportLink(rawKey, token, expected = {},
  now = Date.now()) {
  // Every binding field is required: an omitted field must never silently
  // widen the link to another client/report/branding.
  for (const k of ["scopeId", "clientId", "epoch", "reportHash", "brandingHash"])
    if (expected[k] === undefined || expected[k] === null) return null;
  const obj = await verifyState(rawKey, token, now);
  if (!obj || obj.kind !== "client_report" || obj.v !== 1) return null;
  if (obj.exp > now + CLIENT_REPORT_MAX_TTL_MS + 60_000) return null;
  for (const k of ["scopeId", "clientId", "epoch", "reportHash", "brandingHash"])
    if (obj[k] !== expected[k]) return null;
  if (expected.linkId !== undefined && obj.linkId !== expected.linkId) return null;
  return obj;
}

const fmt = n => n === null || n === undefined ? "Not measured" : Number(n).toLocaleString("en-IN");
const deltaText = d => {
  if (!d || d.delta === null) return "Not enough rated reviews to compare yet — shown as unknown, not zero.";
  if (Math.abs(d.delta) < 0.05) return "Average rating held steady versus the previous period.";
  return `Average rating moved ${d.delta > 0 ? "up" : "down"} ${Math.abs(d.delta).toFixed(2)} versus the previous period.`;
};

/**
 * Render the client-facing report page. Branding must already be the
 * validated object from validateBranding (re-validated here defensively);
 * report must be sanitizeClientReport output (re-sanitised here, fail
 * closed). No scripts, no external assets, noindex.
 */
export function renderClientReportHtml({ branding, report, demo = false,
  poweredByRemovable = false } = {}) {
  const clean = sanitizeClientReport(report);
  if (!clean.ok) throw Object.assign(new Error("invalid client report"),
    { code: "invalid_argument" });
  const r = clean.report;
  // Branding is tenant-editable, so it can never carry entitlements:
  // `plan` is stripped before validation and powered-by removal arrives
  // only as the separate trusted parameter above (billing code sets it).
  // Invalid supplied branding fails closed instead of silently showing
  // the wrong brand to a client.
  let brand = { displayName: APP_NAME };
  if (branding !== undefined && branding !== null) {
    const { plan, poweredByRemovable: _ignored, ...rest } = branding;
    const validated = validateBranding(rest);
    if (!validated.ok || /[\u202A-\u202E\u2066-\u2069]/.test(validated.branding.displayName))
      throw Object.assign(new Error("invalid branding"), { code: "invalid_argument" });
    brand = validated.branding;
  }
  const supportEmail = brand.supportEmail &&
    /^[^\s@<>"?&#]+@[^\s@<>"?&#]+\.[^\s@<>"?&#]+$/.test(brand.supportEmail)
    ? brand.supportEmail : null;
  const vars = brandCssVars(brand);
  const s = r.summary;
  const tile = (label, value, sub = "") =>
    `<div class="tile"><p class="tlabel">${escapeHtml(label)}</p><p class="tvalue">${escapeHtml(value)}</p>${sub ? `<p class="tsub">${escapeHtml(sub)}</p>` : ""}</div>`;
  const missing = r.completeness?.missing?.length
    ? `<p class="note">Profile gaps to fix next: ${r.completeness.missing.map(escapeHtml).join(", ")}.</p>` : "";
  return `<!DOCTYPE html>
<html lang="${escapeHtml(brand.locale || "en")}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(r.businessLabel)} — Google profile report${demo ? " (sample)" : ""}</title>
<style>
:root{--ink:#14201a;--muted:#5b6b62;--line:#dfe7e1;--card:#fff;--bg:#f6f8f6;--brand-primary:#0e7a4f;--brand-accent:#0e7a4f;${vars}}
*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
.wrap{max-width:880px;margin:0 auto;padding:28px 18px 44px}
header{background:var(--card);border:1px solid var(--line);border-top:6px solid var(--brand-primary);border-radius:16px;padding:22px}
.eyebrow{color:var(--ink);font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:12px;margin:0}
h1{margin:6px 0 4px;font-size:clamp(24px,4vw,34px);line-height:1.15}
.sub{color:var(--muted);margin:0}
.sample{display:inline-block;background:#fff4d6;border:1px solid #e5c15c;border-radius:999px;padding:3px 10px;font-size:13px;font-weight:650;margin-top:12px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px;margin:14px 0}
.tile{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px}
.tlabel{color:var(--muted);font-size:13px;margin:0}.tvalue{font-size:30px;font-weight:750;margin:4px 0}.tsub{color:var(--muted);font-size:13px;margin:0}
section{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:20px 22px;margin:12px 0}
h2{margin:0 0 8px;font-size:19px}.note{color:var(--muted);line-height:1.55}
footer,.sample-foot{color:var(--muted);font-size:13px;text-align:center;margin-top:18px;line-height:1.6}
.sample-head{border:1px solid var(--line);border-top:6px solid var(--brand-primary);border-radius:16px;padding:22px;background:var(--card)}
.sample-title{margin:6px 0 4px;font-size:clamp(24px,4vw,34px);line-height:1.15;font-weight:750}
a{color:var(--ink)}
</style></head><body><main class="wrap">
<header><p class="eyebrow">${escapeHtml(brand.displayName)}</p>
<h1>${escapeHtml(r.businessLabel)}</h1>
<p class="sub">Google Business Profile report · ${escapeHtml(r.period.start)} to ${escapeHtml(r.period.end)} (${r.period.days} days)</p>
${demo ? `<span class="sample">Sample report — fictional business, sample numbers</span>` : ""}
</header>
<div class="grid">
${tile("Average rating", s.averageRating === null ? "Not measured" : `${s.averageRating.toFixed(2)} / 5`, `${fmt(s.ratedReviews)} rated reviews`)}
${tile("New reviews", fmt(s.newReviews), `${fmt(s.totalReviews)} total in the fetched set`)}
${tile("Replies sent", fmt(s.repliesSent), "Each approved by a person before posting")}
${tile("Reviews with a reply", s.replyRatePct === null ? "Not measured" : `${s.replyRatePct}%`, `of fetched reviews · ${fmt(s.unreplied)} still awaiting a reply`)}
</div>
<section><h2>What changed</h2><p class="note">${escapeHtml(deltaText(r.ratingDelta))}</p>
<p class="note">${s.lowStarUnreplied > 0
  ? `${fmt(s.lowStarUnreplied)} low-star review${s.lowStarUnreplied === 1 ? "" : "s"} still need${s.lowStarUnreplied === 1 ? "s" : ""} a reply — these are first in the queue.`
  : "No low-star reviews are waiting for a reply."}</p>
${r.sampleCapped ? `<p class="note">Counts cover the reviews fetched for this report; the profile total may be higher.</p>` : ""}
</section>
<section><h2>Profile and posting</h2>
<p class="note">Profile completeness: ${r.completeness === null || r.completeness.score === null
  ? "not measured in this period."
  : `${r.completeness.score}/100${r.completeness.coverage !== null ? ` (based on ${Math.round(r.completeness.coverage * 100)}% of fields we could check)` : ""}.`}</p>
${missing}
<p class="note">Posts published this period: ${r.posts === null ? "not measured." : `${fmt(r.posts.inPeriod)} (${escapeHtml(r.posts.state)}).`}</p>
</section>
${r.approvals ? `<section><h2>Approvals</h2><p class="note">${fmt(r.approvals.approved)} item${r.approvals.approved === 1 ? "" : "s"} approved and posted, ${fmt(r.approvals.pending)} awaiting approval, ${fmt(r.approvals.rejected)} rejected. Nothing posts without a person approving the exact text.</p></section>` : ""}
<footer>Prepared by ${escapeHtml(brand.displayName)}${supportEmail ? ` · <a href="mailto:${escapeHtml(supportEmail)}">${escapeHtml(supportEmail)}</a>` : ""}<br>
Aggregate numbers only — no reviewer names or review text in this report.${poweredByRemovable === true ? "" : `<br>Powered by ${APP_NAME}`}</footer>
</main></body></html>`;
}

/** Fictional demo report + branding for /client-report/ (labelled sample). */
export function demoClientReport() {
  return {
    branding: { displayName: "Sample Agency", primaryColor: "#0e7a4f",
      accentColor: "#0e7a4f", supportEmail: "hello@example.com",
      poweredByRemovable: false },
    report: {
      businessLabel: "Sample Café (fictional)",
      period: { days: 30, start: "2026-12-03", end: "2027-01-01" },
      summary: { totalReviews: 214, ratedReviews: 208, newReviews: 18,
        repliesSent: 16, unreplied: 5, lowStarUnreplied: 1, averageRating: 4.42 },
      ratingDelta: { delta: 0.08 },
      completeness: { score: 82, coverage: 0.9, missing: ["Opening hours", "Menu link"] },
      posts: { state: "active", inPeriod: 4 },
      approvals: { pending: 2, approved: 16, rejected: 1 },
      sampleCapped: false,
    },
  };
}

/** Public explainer + live sample at /client-report/ (indexable; the real
 *  per-client links are noindex capabilities and are not served yet). */
export function clientReportDemoHtml(origin) {
  const base = siteOrigin(origin);
  const { branding, report } = demoClientReport();
  const wa = waLink("Hi, I manage Google profiles for clients and want OpenGBiz Agency with white-label client reports. Clients/locations: __");
  const sample = renderClientReportHtml({ branding, report, demo: true });
  // Embed the sample as a framed preview: strip its document shell so the
  // explainer stays one valid page; the sample keeps its own styles scoped
  // by the .sample-frame wrapper classes it already carries inline.
  const sampleBody = sample.split("<body>")[1].split("</body>")[0]
    .replace('<main class="wrap">', '<div class="wrap">').replace("</main>", "</div>")
    .replace("<header>", '<div class="sample-head">').replace("</header>", "</div>")
    .replace("<footer>", '<div class="sample-foot">').replace("</footer>", "</div>")
    .replace(/<h1>/, '<p class="sample-title">').replace("</h1>", "</p>");
  const sampleStyle = sample.split("<style>")[1].split("</style>")[0];
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>White-label client report link for agencies — ${APP_NAME}</title>
<meta name="description" content="Send each client one expiring, no-login report link under your agency brand: rating trend, new reviews, replies sent, approvals cleared. Aggregate only, no reviewer details. See a sample.">
<link rel="canonical" href="${base}/client-report/">
<meta property="og:title" content="White-label client report link — ${APP_NAME}">
<meta property="og:description" content="One expiring link, your brand, the month's proof. No client password, no reviewer details.">
<meta property="og:url" content="${base}/client-report/">
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;color:#14201a;background:#f6f8f6}
.wrap{max-width:880px;margin:0 auto;padding:28px 18px 48px}
h1{font-size:clamp(28px,5vw,42px);line-height:1.12;margin:8px 0}
.eyebrow{color:#0e7a4f;font-weight:700;letter-spacing:.08em;text-transform:uppercase;font-size:12px}
.lede{color:#42534a;font-size:18px;line-height:1.6}
.cols{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:12px;margin:18px 0}
.card{background:#fff;border:1px solid #dfe7e1;border-radius:14px;padding:18px;line-height:1.55}
.card h2{font-size:17px;margin:0 0 6px}.card p{color:#42534a;margin:0}
.cta{display:inline-block;background:#0e7a4f;color:#fff;text-decoration:none;font-weight:700;border-radius:999px;padding:12px 20px;margin:8px 8px 0 0}
.cta.ghost{background:#fff;color:#0e7a4f;border:1px solid #0e7a4f}
.frame{border:2px dashed #b9c9bf;border-radius:20px;padding:6px;margin:22px 0;background:#eef3ef}
.honest{color:#42534a;line-height:1.6}
${sampleStyle}
</style></head><body><main class="wrap">
<p class="eyebrow">For agencies</p>
<h1>Your client never creates a password.</h1>
<p class="lede">One expiring link, your agency's brand, the month's proof: rating trend, new reviews, replies sent, approvals cleared. Aggregate numbers only — no reviewer names, no review text — built to be forwarded on WhatsApp, with an expiry if it travels further than intended.</p>
<div class="cols">
<div class="card"><h2>No login portal</h2><p>Clients forget portal passwords and stop opening reports. A link they can tap is a report they actually read.</p></div>
<div class="card"><h2>White label included</h2><p>Your name and colours on every client report, included with hosted Agency tenancy — not a logo add-on or a quote-only tier. The sample below is live today.</p></div>
<div class="card"><h2>Expiring and bounded</h2><p>Each link is bound to one client and one exact report, expires within 30 days, and is marked noindex. Anyone holding it sees only that report's aggregates.</p></div>
</div>
<p><a class="cta" href="${wa}">Talk Agency on WhatsApp</a><a class="cta ghost" href="/try/">Try the free reply demo</a></p>
<div class="frame" role="region" aria-label="Sample client report preview">${sampleBody}</div>
<p class="honest"><strong>Honest status:</strong> the sample above is fictional and live today. Real per-client report links ship with hosted agency tenancy: per-link revocation and access audit are built and tested in the repo (a leaked link must be killable and visible), but no real link is issued until tenancy and the serving route pass their launch gates. Until then, weekly reports are available in the dashboard and via MCP. Nothing in a report posts anything: every reply still needs a person to approve the exact text.</p>
<p class="honest"><a href="/">Back to ${APP_NAME}</a> · <a href="/switch/">Switching from another tool</a> · <a href="/benchmarks/">Benchmarks</a></p>
</main></body></html>`;
}
