// Switcher SEO pages: /switch/ hub + one page per vendor we document an
// export path for. Honesty rules: nominative trademark use with a
// not-affiliated disclaimer, export steps dated and sourced in
// docs/research/2027-01-02-competitor-importers.md, no price claims about
// other vendors, no rating/ranking guarantees, no gating/incentive copy.
import { APP_NAME, VERSION, waLink } from "./config.mjs";
import { siteOrigin } from "./legal.mjs";
import { SWITCHER_VENDORS, getSwitcherVendor } from "./switcher-import.mjs";

export const SWITCHER_UPDATED = "2 January 2027";
const esc = s => String(s).replace(/[&<>"']/g,
  c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function shell({ title, description, path, origin, body, jsonLd }) {
  const base = siteOrigin(origin);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} — ${APP_NAME}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${base}${path}">
<meta name="robots" content="index,follow">
<meta property="og:title" content="${esc(title)} — ${APP_NAME}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="article"><meta property="og:url" content="${base}${path}">
<meta name="theme-color" content="#09090b">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#09090b;--muted:#52525b;--card:#fff;--border:#e4e4e7;--soft:#f4f4f5}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#111113;--border:#27272a;--soft:#18181b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.65;-webkit-font-smoothing:antialiased}
a{color:inherit;text-underline-offset:3px}.wrap{max-width:820px;margin:0 auto;padding:0 20px}
header{border-bottom:1px solid var(--border)}.bar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 0;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:10px;font-weight:750;letter-spacing:-.02em;text-decoration:none;font-size:18px}
.mark{width:32px;height:32px;border-radius:9px;background:var(--fg);color:var(--bg);display:grid;place-items:center;font-weight:800}
nav{display:flex;gap:16px;font-size:14.5px}nav a{color:var(--muted);text-decoration:none;padding:8px 2px}nav a:hover{color:var(--fg)}
main{padding:44px 0 20px}h1{font-size:clamp(30px,5vw,42px);letter-spacing:-.032em;line-height:1.1;margin:0 0 10px}
.updated{color:var(--muted);margin:0 0 28px}h2{font-size:20px;letter-spacing:-.018em;margin:34px 0 8px}
p,li{color:var(--muted)}p{margin:0 0 12px}ul,ol{margin:0 0 14px;padding-left:22px;display:grid;gap:6px}
strong{color:var(--fg)}code{background:var(--soft);border:1px solid var(--border);border-radius:6px;padding:1px 6px;font-size:.92em;overflow-wrap:anywhere}
.answer{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px 20px;margin:20px 0}
.answer p:last-child{margin-bottom:0}
.cta{display:inline-block;background:var(--fg);color:var(--bg);padding:12px 18px;border-radius:12px;text-decoration:none;font-weight:650;margin:8px 8px 8px 0}
.cta.alt{background:transparent;color:var(--fg);border:1px solid var(--border)}
footer{border-top:1px solid var(--border);margin-top:44px;padding:26px 0 48px;color:var(--muted);font-size:14px}
:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}
@media(max-width:640px){nav{gap:12px;font-size:14px}main{padding-top:32px}}
</style></head><body>
<header><div class="wrap bar"><a class="logo" href="/"><span class="mark" aria-hidden="true">G</span>${APP_NAME}</a>
<nav aria-label="Primary"><a href="/">Home</a><a href="/switch/">Switch</a><a href="/benchmarks/">Benchmarks</a><a href="/#pricing">Pricing</a><a href="/dashboard">Demo</a><a href="/docs">Docs</a></nav></div></header>
<main class="wrap">
${body}
</main>
<footer><div class="wrap">${APP_NAME} v${VERSION} · Approval-first Google Business Profile management. AI drafts, a human approves the exact text. $0 self-host (MIT), hosted from $12/month. Nothing posts without approval. Not affiliated with Google or with any vendor named on this page; vendor names are used only to describe migration from their products.
<br><a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="/switch/">Switching guides</a> · <a href="https://github.com/thatsarpit/opengbiz">GitHub</a></div></footer>
</body></html>`;
}

const crumbs = (base, items) => ({ "@context": "https://schema.org",
  "@type": "BreadcrumbList",
  itemListElement: items.map(([name, path], i) => ({ "@type": "ListItem",
    position: i + 1, name, item: `${base}${path}` })) });

const cta = vendorName => `<p><a class="cta" href="${waLink(`Hi, I want help switching from ${vendorName} to OpenGBiz.`)}">Get switch help on WhatsApp</a><a class="cta alt" href="/start">Start with ${APP_NAME}</a></p>
<p>Rating improvement is a goal, never a guarantee. We do not sell fake, gated or suppressed reviews, and imported contacts are never messaged without confirmed consent.</p>`;

const sharedRules = `<h2>Rules that do not change when you switch</h2>
<ul>
<li><strong>Ask every customer the same way.</strong> No satisfaction screen that routes happy customers to Google and unhappy ones elsewhere — that is review gating, and Google prohibits selectively soliciting positive reviews.</li>
<li><strong>No incentives.</strong> No discount, gift or prize for a review, honest or not.</li>
<li><strong>Consent before outreach.</strong> An imported customer list is not permission. Confirm your lawful basis, and never message anyone who opted out — the importer keeps suppressed rows out of the contact list.</li>
<li><strong>Approval before posting.</strong> ${APP_NAME} drafts replies; a human approves the exact text. Importing a file sends nothing and posts nothing.</li>
</ul>`;

export function switcherHubHtml(origin) {
  const base = siteOrigin(origin);
  const links = SWITCHER_VENDORS.map(v =>
    `<li><a href="/switch/from-${v.id}/"><strong>Switching from ${esc(v.name)}</strong></a> — ${esc(v.export_kind.toLowerCase())}, what moves and what does not.</li>`).join("\n");
  return shell({ origin, path: "/switch/",
    title: "Switch to OpenGBiz from a hosted review platform",
    description: "Export-first switching guides for Birdeye, Podium, NiceJob, GatherUp and Grade.us: what moves, what stays on Google, and a preview-only CSV importer that sends nothing.",
    jsonLd: crumbs(base, [["Home", "/"], ["Switch", "/switch/"]]),
    body: `<h1>Switching to ${APP_NAME}</h1>
<p class="updated">Updated ${SWITCHER_UPDATED} · Export paths checked against vendor help centres and dated sources</p>
<div class="answer"><p><strong>Short answer:</strong> your Google reviews never move, because they live on your Google listing — not inside any review tool. What you export before cancelling is your customer list, your review/feedback archive and your wording. ${APP_NAME}'s importer previews that CSV locally: contacts normalised, opted-out rows kept suppressed, every star band counted, past replies offered as template candidates for human review. Nothing is sent or posted by importing.</p></div>
<h2>Guides by vendor</h2>
<ul>
${links}
</ul>
<h2>How the importer works</h2>
<ol>
<li>Export contacts/reviews as CSV from your current tool (guide above), before you cancel.</li>
<li>Preview it locally: <code>node scripts/switcher-import-preview.mjs your-export.csv</code> — the file never leaves your machine, and <code>--summary</code> redacts names, emails and phones for sharing the preview.</li>
<li>Check the column mapping and every warning. Vendor layouts change, so the preview shows exactly what was mapped and what was ignored.</li>
<li>Merge the template candidates into your settings if you like them; a human still approves exact reply text before anything posts.</li>
</ol>
<p>Leaving ${APP_NAME} works the same way in reverse: settings, templates, rules and workflow notes export as one checksummed exit bundle, because no lock-in should be a file you can verify — not a slogan.</p>
${sharedRules}
${cta("my current review tool")}` });
}

export function switcherVendorHtml(vendorId, origin) {
  const vendor = getSwitcherVendor(vendorId);
  if (!vendor) return null;
  const base = siteOrigin(origin);
  const path = `/switch/from-${vendor.id}/`;
  const list = items => items.map(i => `<li>${esc(i)}</li>`).join("\n");
  return shell({ origin, path,
    title: `Switching from ${vendor.name} to OpenGBiz`,
    description: `How to export from ${vendor.name} before cancelling, what moves to OpenGBiz, what stays on Google, and how the preview-only importer handles contacts, opt-outs and past replies.`,
    jsonLd: { "@context": "https://schema.org", "@graph": [
      crumbs(base, [["Home", "/"], ["Switch", "/switch/"],
        [`From ${vendor.name}`, path]]),
      { "@type": "Article", headline: `Switching from ${vendor.name} to ${APP_NAME}`,
        dateModified: "2027-01-02", author: { "@type": "Organization", name: APP_NAME } }] },
    body: `<h1>Switching from ${esc(vendor.name)} to ${APP_NAME}</h1>
<p class="updated">Updated ${SWITCHER_UPDATED} · Export path: ${esc(vendor.export_kind)}</p>
<div class="answer"><p><strong>First, the reassuring part:</strong> reviews on Google stay on your Google listing whichever tool you use. Export your customer list and archive from ${esc(vendor.name)} while your account is open, preview the file with ${APP_NAME}'s importer, and rebuild wording from your own past replies. ${esc(vendor.caveat)}</p></div>
<h2>Export from ${esc(vendor.name)} first</h2>
<ol>
${list(vendor.export_steps)}
</ol>
<h2>What moves</h2>
<ul>
${list(vendor.moves)}
</ul>
<h2>What does not move</h2>
<ul>
${list(vendor.does_not_move)}
</ul>
<h2>Preview the import — locally, sending nothing</h2>
<p>Run <code>node scripts/switcher-import-preview.mjs your-export.csv --source=${vendor.id}</code> in the open-source repo. The preview normalises contacts, separates blocked/opted-out rows into a suppressed list that is never messaged, counts reviews across every star band (1-star included — no gating), and offers guardrail-clean past replies as template candidates. Consent is marked unconfirmed unless your file states it, and even then you confirm the lawful basis before any review request. Add <code>--summary</code> to redact personal data from the preview output.</p>
<p>Then connect the Google profile itself: ${APP_NAME} reads the live reviews from Google, drafts replies with your agent, and a human approves the exact text before anything posts. Self-hosting is $0 (MIT); hosted starts at $12/month, band-priced rather than per-location.</p>
${sharedRules}
${cta(vendor.name)}` });
}

export const SWITCHER_PATHS = Object.freeze([
  "/switch/", ...SWITCHER_VENDORS.map(v => `/switch/from-${v.id}/`),
]);

export function switcherHtml(path, origin) {
  if (path === "/switch/") return switcherHubHtml(origin);
  const m = String(path || "").match(/^\/switch\/from-([a-z0-9-]{1,30})\/$/);
  return m ? switcherVendorHtml(m[1], origin) : null;
}
