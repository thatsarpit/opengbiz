// Public legal pages: /privacy and /terms.
//
// These are the exact URLs submitted on the Google OAuth consent screen, so
// they must stay public (no login), on the same domain as the homepage, and
// describe Google user-data handling specifically — generic boilerplate is
// the most common OAuth-verification rejection. The homepage footer links
// here, and the consent-screen links must match these URLs character for
// character. See docs/google-verification-pack.md.
//
// Honesty rules for this file: hosted checkout is not live, so the terms say
// hosted terms are confirmed in writing before any payment instead of
// inventing refund/cancellation promises. Self-hosted deployments are run by
// their own operator, who is responsible for their own privacy notice.
import { APP_NAME, VERSION, SITE_ORIGIN, SUPPORT_EMAIL } from "./config.mjs";

export const LEGAL_UPDATED = "2 January 2027";

// Only ever emit an https origin we were handed by the Worker (canonical
// origin or request origin); anything else falls back to the hosted site so
// a stray header can never poison canonical/OG URLs.
export function siteOrigin(origin) {
  try {
    const u = new URL(String(origin || ""));
    if (u.protocol === "https:" && !u.username && !u.password) return u.origin;
  } catch { /* fall through */ }
  return SITE_ORIGIN;
}

const shell = ({ title, description, path, origin, body }) => {
  const base = siteOrigin(origin);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} — ${APP_NAME}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${base}${path}">
<meta name="robots" content="index,follow">
<meta property="og:title" content="${title} — ${APP_NAME}">
<meta property="og:description" content="${description}">
<meta property="og:type" content="website"><meta property="og:url" content="${base}${path}">
<meta name="theme-color" content="#09090b">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#09090b;--muted:#52525b;--card:#fff;--border:#e4e4e7;--soft:#f4f4f5}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#111113;--border:#27272a;--soft:#18181b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.65;-webkit-font-smoothing:antialiased}
a{color:inherit;text-underline-offset:3px}.wrap{max-width:820px;margin:0 auto;padding:0 20px}
.skip{position:absolute;left:-9999px}.skip:focus{left:16px;top:12px;background:var(--card);padding:10px 14px;border:1px solid var(--border);border-radius:8px;z-index:10}
header{border-bottom:1px solid var(--border)}.bar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 0;flex-wrap:wrap}
.logo{display:flex;align-items:center;gap:10px;font-weight:750;letter-spacing:-.02em;text-decoration:none;font-size:18px}
.mark{width:32px;height:32px;border-radius:9px;background:var(--fg);color:var(--bg);display:grid;place-items:center;font-weight:800}
nav{display:flex;gap:16px;font-size:14.5px}nav a{color:var(--muted);text-decoration:none;padding:8px 2px}nav a:hover{color:var(--fg)}
main{padding:44px 0 20px}h1{font-size:clamp(30px,5vw,42px);letter-spacing:-.032em;line-height:1.1;margin:0 0 10px}
.updated{color:var(--muted);margin:0 0 28px}
h2{font-size:20px;letter-spacing:-.018em;margin:34px 0 8px}h3{font-size:16.5px;margin:22px 0 6px}
p,li{color:var(--muted)}p{margin:0 0 12px}ul{margin:0 0 14px;padding-left:22px;display:grid;gap:6px}
strong{color:var(--fg)}code{background:var(--soft);border:1px solid var(--border);border-radius:6px;padding:1px 6px;font-size:.92em;overflow-wrap:anywhere}
.callout{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px 20px;margin:20px 0}
.callout p:last-child{margin-bottom:0}
footer{border-top:1px solid var(--border);margin-top:44px;padding:26px 0 48px;color:var(--muted);font-size:14px}
.foot{display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between}footer a{color:var(--muted)}
:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}
@media(max-width:640px){nav{gap:12px;font-size:14px}main{padding-top:32px}}
@media(prefers-reduced-motion:reduce){*{scroll-behavior:auto!important}}
</style></head><body>
<a class="skip" href="#main">Skip to content</a>
<header><div class="wrap bar"><a class="logo" href="/"><span class="mark" aria-hidden="true">G</span>${APP_NAME}</a>
<nav aria-label="Primary"><a href="/">Home</a><a href="/#pricing">Pricing</a><a href="/dashboard">Demo</a><a href="/docs">Docs</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a></nav></div></header>
<main id="main" class="wrap" tabindex="-1">
${body}
</main>
<footer><div class="wrap foot"><span>${APP_NAME} v${VERSION} · Open-source Google Business Profile management. Not affiliated with Google.</span>
<span><a href="/">Home</a> · <a href="/start">Start</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> · <a href="https://github.com/thatsarpit/opengbiz">GitHub</a></span></div></footer>
</body></html>`;
};

export function privacyHtml(origin) {
  return shell({
    title: "Privacy Policy",
    description: `How ${APP_NAME} accesses, uses, stores and shares Google Business Profile data, and how to revoke access and request deletion.`,
    path: "/privacy",
    origin,
    body: `<h1>Privacy Policy</h1>
<p class="updated">Last updated ${LEGAL_UPDATED}. This policy covers the hosted ${APP_NAME} service at this domain and this website. If you self-host the open-source code, your deployment is run by you: you are responsible for your own privacy notice to your clients, and this page describes how the software itself behaves.</p>

<div class="callout"><p><strong>The short version.</strong> ${APP_NAME} only touches a Google Business Profile after its owner or manager connects it with Google's own consent screen. It reads reviews, posts, profile details and performance so a person can approve reply drafts, posts and profile updates. Nothing is posted to Google without human approval of the exact text. Google user data is never sold, never used for advertising, and never used to train AI models.</p></div>

<h2>Who is responsible</h2>
<p>The hosted service is operated by Arpit Bajpai, India. Contact for privacy questions, access or deletion requests: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>. We reply from that address; there is no other support mailbox to write to.</p>

<h2>Google user data we access</h2>
<p>When a business connects, Google asks for consent for exactly one sensitive scope:</p>
<ul>
<li><code>https://www.googleapis.com/auth/business.manage</code> — manage the Google Business Profiles the connecting account owns or manages. This is the narrowest scope Google offers for this work; there is no read-only Business Profile scope, which is why ${APP_NAME} enforces its own approval gate before any write.</li>
</ul>
<p>Only when a connect link is bound to a specific invited email address do we also request <code>openid</code> and <code>email</code>, solely to check that the account signing in is the account that was invited. We do not request access to Gmail, Drive, Calendar, Contacts or any other Google service.</p>
<p>With that consent, and only for locations the business selects, ${APP_NAME} accesses:</p>
<ul>
<li>Business Profile accounts and locations (name, address, hours, phone, website, categories, attributes, photos);</li>
<li>customer reviews and existing replies;</li>
<li>local posts and profile media;</li>
<li>performance data (impressions, calls, direction and website clicks) and search keywords;</li>
<li>notification settings for review/profile events, if enabled.</li>
</ul>

<h2>How we use it</h2>
<ul>
<li>Show the business its reviews, posts, profile health and weekly report;</li>
<li>prepare reply and post <strong>drafts</strong> for a person to approve, edit or reject;</li>
<li>publish only the exact reply, post or profile update a person approved (approvals are single-use and expire in 15 minutes);</li>
<li>keep an audit log of approvals and actions so the business can see what happened;</li>
<li>operate, secure and debug the service.</li>
</ul>
<p>Drafting is done by the AI agent the operator connects (for example through the MCP tools). Review text needed for a draft is passed to that agent for that purpose. Google user data is <strong>not</strong> used to train or improve AI models, and we do not allow the agents we operate to retain it for training.</p>

<h2>Limited Use disclosure</h2>
<p>${APP_NAME}'s use and transfer of information received from Google APIs adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>, including the Limited Use requirements. In plain terms: Google user data is used only to provide the user-facing features described above, is not sold, is not used for advertising or credit decisions, and is not read by people except where necessary for security, to comply with law, or with the business's explicit consent (for example when they ask us to look at a specific issue).</p>

<h2>What we store, and for how long</h2>
<ul>
<li><strong>Google refresh token</strong> for each connected business, encrypted at rest (AES-GCM) and used only for that business. Deleted on disconnect (below).</li>
<li><strong>Connection details:</strong> business label, connected Google email, selected locations, reply voice/language settings.</li>
<li><strong>Work product:</strong> draft proposals, approval records, scheduled posts, and weekly-report snapshots with personal data stripped out. Report snapshots are deleted automatically after 730 days.</li>
<li><strong>Audit log</strong> of actions taken, with secrets redacted.</li>
</ul>
<p>Reviews and profile content are fetched from Google when needed rather than warehoused as a copy of your profile. The public demo dashboard on this site uses fictional sample data only.</p>
<p><strong>Free reply-draft tool (/try/):</strong> text you paste there is processed in memory to produce draft replies and is not stored in our database or logged by the app; no AI provider receives it. Your IP address is kept briefly in memory only to rate-limit the tool. Our hosting provider (Cloudflare) may keep standard request logs under its own policies. Please do not paste private customer details — personal details detected in the text are redacted before drafting, but no redaction is perfect.</p>

<h2>Sharing</h2>
<p>We do not sell or rent personal data. Data is shared only with:</p>
<ul>
<li><strong>Google</strong>, to read and (after approval) write Business Profile data;</li>
<li><strong>Cloudflare</strong>, which hosts the service and its database;</li>
<li><strong>the AI agent/provider the operator connects</strong>, only the content needed to prepare a draft or report;</li>
<li><strong>WhatsApp (Meta)</strong>, only if you choose to contact us there — the <a href="/start">start page</a> itself stores nothing and only prepares a message on your device;</li>
<li>authorities where legally required.</li>
</ul>

<h2>Disconnecting and deletion</h2>
<p>You can revoke ${APP_NAME}'s access at any time in your <a href="https://myaccount.google.com/permissions">Google Account permissions</a>. You can also ask us at <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>, or use the in-product disconnect: it revokes the Google grant (best effort), deletes the stored refresh token, cancels queued posts and pending proposals, and marks the connection revoked. To request deletion of remaining connection details, proposals and audit records for your business, email us from the connected account; we will confirm what was deleted and anything we must retain by law.</p>

<h2>Your rights</h2>
<p>Depending on where you live (including under India's DPDP Act and, where applicable, GDPR/UK GDPR), you may have rights to access, correct, export or delete your personal data and to object to or restrict processing. Email <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> and we will respond within a reasonable time. Reviewers' names and review text are published by Google on the business's public profile; removing a review itself is Google's process, not ours.</p>

<h2>Security</h2>
<p>Tokens are encrypted at rest, agent access and human approval use separate credentials so an agent cannot approve its own work, approvals are bound to the exact payload, and traffic is HTTPS-only. No system is perfectly secure; if we learn of a breach affecting your data we will notify affected businesses without unreasonable delay.</p>

<h2>Children</h2>
<p>${APP_NAME} is a business tool, not directed at children, and we do not knowingly collect data from children.</p>

<h2>Changes</h2>
<p>If this policy changes materially, we will update the date above and, for connected businesses, give notice before the change takes effect. Continued connection after notice means the updated policy applies; you may disconnect instead.</p>

<p><a href="/terms">Terms of Service</a> · <a href="/">Back to ${APP_NAME} home</a></p>`,
  });
}

export function termsHtml(origin) {
  return shell({
    title: "Terms of Service",
    description: `Terms for using ${APP_NAME}: approval-first Google Business Profile management, hosted cohorts, self-hosting, and plain limits.`,
    path: "/terms",
    origin,
    body: `<h1>Terms of Service</h1>
<p class="updated">Last updated ${LEGAL_UPDATED}. These terms cover this website, the public demo, and the hosted ${APP_NAME} service. The open-source code is separately licensed under the MIT licence in the <a href="https://github.com/thatsarpit/opengbiz">GitHub repository</a>; self-hosters run their own deployment under that licence and their own responsibility.</p>

<div class="callout"><p><strong>Honest status.</strong> Hosted onboarding is opening in small cohorts while Google verification completes. Online checkout is not live yet: published prices are on the <a href="/#pricing">homepage</a>, and your slot, exact total, billing period and cancellation/refund terms are confirmed with you in writing before any payment. Nothing on this site charges you.</p></div>

<h2>The service</h2>
<p>${APP_NAME} helps local businesses and agencies manage Google Business Profiles: review inboxes, reply drafts, Google posts, profile-health audits and weekly reports. Every write to Google — reply, post, profile edit — requires human approval of the exact text first. ${APP_NAME} is not affiliated with, endorsed by, or sponsored by Google, and Google may change or limit its APIs at any time.</p>

<h2>Your authority and responsibilities</h2>
<ul>
<li>You must own or manage, or be authorised by the owner of, every Business Profile you connect.</li>
<li>You are responsible for approving content before it posts, and for its accuracy and legality once approved.</li>
<li>You must follow Google's Business Profile policies. No fake, incentivised, gated or suppressed reviews; no misleading profile information. We may disconnect a profile used that way.</li>
<li>Keep your account and approval credentials private. Actions taken with them are treated as yours.</li>
</ul>

<h2>What ${APP_NAME} does not do</h2>
<ul>
<li>It does not guarantee ratings, rankings, review volume or removal of reviews.</li>
<li>It does not send SMS/email review requests and does not monitor sites other than Google.</li>
<li>AI drafts can be wrong. The approval step exists so a person checks every word; do not approve text you have not read.</li>
</ul>

<h2>Pricing and payment</h2>
<p>Published launch pricing is on the homepage (hosted from $12/month, India ₹499/month, billed annually; monthly at a higher rate; taxes may apply). Because checkout is not live, no subscription starts and no payment is taken through this site. When hosted billing opens, the price, currency, billing period, renewal, cancellation and refund terms for your plan will be shown and confirmed before you pay, and those confirmed terms form part of your agreement. Self-hosting the MIT code is free; your own Cloudflare, Google and AI costs are yours.</p>

<h2>Availability and changes</h2>
<p>We aim to keep the hosted service available and to publish scheduled, approved posts on time, but we do not guarantee uninterrupted service, and Google API quotas or outages can delay reads and writes. We may change features; material reductions to a paid plan will be notified in advance. We may update these terms and will update the date above; for paid hosted plans, material changes apply from your next renewal unless the law requires otherwise.</p>

<h2>Data</h2>
<p>How Google user data is accessed, used, stored and shared, and how to disconnect and request deletion, is described in the <a href="/privacy">Privacy Policy</a>. Your profile, reviews and replies remain yours; disconnecting revokes our access and deletes the stored token as described there.</p>

<h2>Suspension and ending the service</h2>
<p>You may disconnect a profile at any time. We may suspend or end hosted access for abuse, unlawful use, policy-violating review practices, or non-payment once billing is live, with notice where practical. If we ever shut down the hosted service, we will give reasonable notice and the same code remains available to self-host under MIT.</p>

<h2>Liability</h2>
<p>The demo and self-hosted code are provided "as is" under the MIT licence. For the hosted service, to the maximum extent permitted by law, neither party is liable for indirect or consequential loss, and our total liability is limited to the amount you paid for the hosted service in the 12 months before the claim. Nothing in these terms limits liability that cannot be limited by law.</p>

<h2>Governing law and contact</h2>
<p>These terms are governed by the laws of India, without affecting mandatory consumer rights where you live. Questions: <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>

<p><a href="/privacy">Privacy Policy</a> · <a href="/">Back to ${APP_NAME} home</a></p>`,
  });
}

// Brand mark served at /favicon.svg (same artwork as assets/logo.svg).
export const FAVICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${APP_NAME} logo"><rect width="64" height="64" rx="14" fill="#09090b"/><path d="M32 8c-8.8 0-16 7.1-16 15.8C16 35.5 32 56 32 56s16-20.5 16-32.2C48 15.1 40.8 8 32 8z" fill="none" stroke="#fafafa" stroke-width="3.5"/><path d="M24.5 24.5l5.2 5.2L40 19.4" fill="none" stroke="#22c55e" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export function robotsTxt(origin) {
  const base = siteOrigin(origin);
  // Public marketing/legal pages are indexable; the app, API and demo-data
  // dashboard are not search content.
  return `User-agent: *\nAllow: /$\nAllow: /privacy\nAllow: /terms\nAllow: /start\nAllow: /docs\nAllow: /benchmarks/\nAllow: /switch/\nAllow: /try/\nAllow: /client-report/\nDisallow: /app\nDisallow: /dashboard\nDisallow: /demo\nDisallow: /mcp\nDisallow: /oauth/\nDisallow: /connect\nDisallow: /api/\nDisallow: /approvals\nDisallow: /proposals\nDisallow: /health\nDisallow: /openapi.json\nDisallow: /offline\nDisallow: /sw.js\nDisallow: /pwa.js\n\nSitemap: ${base}/sitemap.xml\n`;
}

export function sitemapXml(origin) {
  const base = siteOrigin(origin);
  const urls = ["/", "/start", "/privacy", "/terms", "/docs", "/benchmarks/", "/benchmarks/google-review-reply-rate/", "/benchmarks/methodology/", "/switch/", "/switch/from-birdeye/", "/switch/from-podium/", "/switch/from-nicejob/", "/switch/from-gatherup/", "/switch/from-grade-us/", "/try/", "/client-report/"];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(p => `  <url><loc>${base}${p}</loc></url>`).join("\n")}\n</urlset>\n`;
}
