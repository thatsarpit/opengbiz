// Public landing v2 — commercial, honest, no JS, no external assets.
// Hosted checkout is not live: published launch pricing, funnel is
// /start + WhatsApp until payments/Google verification gates clear.
import { APP_NAME, VERSION, PLANS, waLink } from "./config.mjs";
const WA = waLink("Hi, I want OpenGBiz for my Google Business Profile. Business: __ City/country: __ Locations: __");
const WA_AGENCY = waLink("Hi, I manage Google profiles for clients and want OpenGBiz Agency. Clients/locations: __");
const card = (p, f) => `<article class="plan${f ? " featured" : ""}">${f ? '<span class="tag">Most businesses</span>' : ""}
<h3>${p.name}</h3><p class="blurb">${p.blurb}</p><p class="price">$${p.usd}<span>/month</span></p>
<p class="inr">India: ₹${p.inr.toLocaleString("en-IN")}/month</p>
<p class="terms">Billed annually. Monthly at a higher rate. Taxes may apply.</p>
<ul><li>${p.locations === 1 ? "1 location" : `Up to ${p.locations} locations`}</li>
<li>Review reply drafts in your voice</li><li>Human approval before anything posts</li>
<li>Google posts, profile audit, weekly report</li><li>Dashboard + agent (MCP) access</li></ul>
<a class="btn ${f ? "primary" : ""}" href="/start?plan=${p.id}">Start with ${p.name}</a></article>`;
export function landingHtml() {
  const schema = { "@context": "https://schema.org", "@type": "SoftwareApplication", name: APP_NAME,
    applicationCategory: "BusinessApplication", operatingSystem: "Web", softwareVersion: VERSION,
    description: "Approval-first Google Business Profile management. Open source, hosted or self-hosted.",
    offers: PLANS.map(p => ({ "@type": "Offer", name: p.name, price: String(p.usd), priceCurrency: "USD" })) };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${APP_NAME} — Google reviews answered, with your approval. From $12/month.</title>
<meta name="description" content="Affordable Google Business Profile management anywhere. AI drafts every review reply, a human approves every word. Hosted from $12/month or self-host free, open source.">
<link rel="canonical" href="https://opengbiz.arpitbajpai.io/">
<meta property="og:title" content="${APP_NAME} — Your Google reviews, answered. Nothing posts without your approval.">
<meta property="og:description" content="Review replies, posts, profile health and weekly reports. From $12/month hosted, free to self-host.">
<meta property="og:type" content="website"><meta property="og:url" content="https://opengbiz.arpitbajpai.io/">
<meta name="twitter:card" content="summary"><meta name="theme-color" content="#09090b">
<script type="application/ld+json">${JSON.stringify(schema)}</script>
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#09090b;--muted:#52525b;--card:#fff;--border:#e4e4e7;--accent:#09090b;--accent-fg:#fafafa;--soft:#f4f4f5;--green:#15803d;--green-bg:#f0fdf4}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#111113;--border:#27272a;--accent:#fafafa;--accent-fg:#09090b;--soft:#18181b;--green:#4ade80;--green-bg:#052e16}}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.55;-webkit-font-smoothing:antialiased}
a{color:inherit}.wrap{max-width:1120px;margin:0 auto;padding:0 20px}
.skip{position:absolute;left:-9999px}.skip:focus{left:16px;top:12px;background:var(--card);padding:10px 14px;border:1px solid var(--border);border-radius:8px;z-index:10}
header{position:sticky;top:0;background:var(--bg);border-bottom:1px solid var(--border);z-index:5}
.bar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:14px 0}
.logo{display:flex;align-items:center;gap:10px;font-weight:750;letter-spacing:-.02em;text-decoration:none;font-size:18px}
.mark{width:32px;height:32px;border-radius:9px;background:var(--accent);color:var(--accent-fg);display:grid;place-items:center}
nav{display:flex;gap:16px;align-items:center;font-size:14.5px}nav a{color:var(--muted);text-decoration:none;padding:8px 2px}nav a:hover{color:var(--fg)}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:46px;padding:0 20px;border-radius:10px;border:1px solid var(--border);background:var(--card);font-weight:650;font-size:15.5px;text-decoration:none;text-align:center}
.btn.primary{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}
.btn.wa{background:var(--green);color:#fff;border-color:var(--green)}
.hero{padding:64px 0 34px;text-align:center}
.badge{display:inline-block;padding:5px 13px;border:1px solid var(--border);border-radius:999px;background:var(--card);color:var(--muted);font-size:13.5px}
h1{font-size:clamp(36px,6vw,60px);line-height:1.04;letter-spacing:-.038em;margin:22px auto 18px;max-width:820px}
.sub{color:var(--muted);font-size:clamp(16.5px,2.4vw,19.5px);max-width:700px;margin:0 auto 30px}
.cta{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}.cta .btn{min-height:52px;padding:0 26px;font-size:16.5px}
.micro{color:var(--muted);font-size:13.5px;margin-top:16px}
.preview{max-width:920px;margin:38px auto 8px;background:var(--card);border:1px solid var(--border);border-radius:16px;text-align:left;overflow:hidden}
.preview-bar{display:flex;gap:7px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border);color:var(--muted);font-size:13px}
.dot{width:10px;height:10px;border-radius:50%;background:var(--border)}
.preview-body{display:grid;grid-template-columns:190px 1fr;min-height:300px}
.side{border-right:1px solid var(--border);padding:18px 14px;font-size:14px;color:var(--muted)}
.side b{color:var(--fg);display:block;margin-bottom:12px}.side span{display:block;padding:7px 9px;border-radius:8px}.side .on{background:var(--soft);color:var(--fg);font-weight:650}
.main{padding:20px}.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:14px}
.kpi{background:var(--soft);border:1px solid var(--border);border-radius:12px;padding:14px}.kpi b{font-size:24px;display:block;letter-spacing:-.03em}.kpi span{color:var(--muted);font-size:13px}
.review{border:1px solid var(--border);border-radius:12px;padding:16px}.review p{margin:6px 0;color:var(--muted)}
.draft{background:var(--green-bg);border:1px solid var(--border);border-radius:10px;padding:12px 14px;margin-top:12px}
.draft b{color:var(--green);font-size:13px;text-transform:uppercase;letter-spacing:.04em}
.caption{text-align:center;color:var(--muted);font-size:14px;margin:14px 0 0}
.strip{display:flex;gap:10px;justify-content:center;flex-wrap:wrap;padding:26px 0 6px;color:var(--muted);font-size:14px}
.strip span{border:1px solid var(--border);background:var(--card);border-radius:999px;padding:6px 13px}
section{padding:46px 0 8px}section>h2{font-size:clamp(26px,4vw,36px);letter-spacing:-.03em;line-height:1.12;margin:0 0 10px;max-width:760px}
.lede{color:var(--muted);margin:0 0 24px;max-width:720px;font-size:17px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.card,.step{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:22px}
.card h3,.step b{font-size:16.5px;margin:0 0 8px;display:block}.card p,.step p{margin:0;color:var(--muted);font-size:15px}
.num{font-size:13px;font-weight:750;color:var(--green);letter-spacing:.05em}
.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}
.plan{position:relative;background:var(--card);border:1px solid var(--border);border-radius:16px;padding:26px;display:flex;flex-direction:column}
.plan.featured{border:2px solid var(--fg)}
.tag{position:absolute;top:-13px;left:22px;background:var(--fg);color:var(--bg);font-size:12.5px;font-weight:700;padding:3px 11px;border-radius:999px}
.plan h3{margin:4px 0;font-size:20px}.blurb{color:var(--muted);margin:0 0 16px}
.price{font-size:44px;font-weight:800;letter-spacing:-.04em;margin:0}.price span{font-size:16px;color:var(--muted);font-weight:550}
.inr{font-weight:650;margin:2px 0}.terms{color:var(--muted);font-size:13.5px;margin:0 0 16px}
.plan ul{margin:0 0 24px;padding-left:19px;color:var(--muted);display:grid;gap:8px}.plan .btn{margin-top:auto;width:100%}
.selfhost{margin-top:16px;background:var(--soft);border:1px solid var(--border);border-radius:14px;padding:20px 22px;display:flex;gap:16px;justify-content:space-between;align-items:center;flex-wrap:wrap}
.selfhost p{margin:4px 0 0;color:var(--muted)}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--border);font-size:15px}
th,td{padding:14px 16px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}th{background:var(--soft)}
.note{color:var(--muted);font-size:13.5px;margin-top:12px}
details{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px 20px;margin-bottom:10px}
summary{font-weight:650;cursor:pointer}details p{color:var(--muted);margin:10px 0 2px}
.final{text-align:center;padding:64px 0 30px}.final h2{margin-inline:auto;font-size:clamp(26px,4vw,36px);letter-spacing:-.03em}
footer{border-top:1px solid var(--border);margin-top:48px;padding:26px 0 96px;color:var(--muted);font-size:14px}
.foot{display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between}footer a{color:var(--muted)}
:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}.sticky-wa{display:none}
@media(max-width:640px){nav a:not(.btn){display:none}.hero{padding-top:40px}.cta .btn{flex:1 1 100%}
.preview-body{grid-template-columns:1fr}.side{display:none}.kpi b{font-size:19px}th,td{padding:11px 10px;font-size:13.5px}
.sticky-wa{display:flex;position:fixed;left:14px;right:14px;bottom:14px;z-index:9;box-shadow:0 8px 28px rgba(0,0,0,.22)}}
</style></head><body>
<a class="skip" href="#main">Skip to content</a>
<header><div class="wrap bar"><a class="logo" href="/"><span class="mark" aria-hidden="true">G</span>${APP_NAME}</a>
<nav aria-label="Primary"><a href="#product">Product</a><a href="#pricing">Pricing</a><a href="#compare">Compare</a><a href="#faq">FAQ</a><a href="/docs">Docs</a><a href="https://github.com/thatsarpit/opengbiz">GitHub</a><a class="btn wa" href="${WA}">WhatsApp us</a></nav></div></header>
<main id="main" class="wrap">
<div class="hero"><span class="badge">Open source (MIT) · Approval-first · Hosted from $12/month</span>
<h1>Your Google reviews, answered. Nothing posts without your approval.</h1>
<p class="sub">${APP_NAME} keeps your Google Business Profile handled — review replies drafted in your voice, posts scheduled, profile gaps flagged, a clear report every week — from $12/month instead of the $95–$399 a month reputation suites charge. For cafés, clinics, salons and agencies, anywhere in the world.</p>
<div class="cta"><a class="btn wa" href="${WA}">Chat on WhatsApp</a><a class="btn primary" href="/start">Start self-serve</a><a class="btn" href="/dashboard">View live demo</a></div>
<p class="micro">No card to look around · Demo uses sample data · Price published, no sales call · Not affiliated with Google</p>
<div class="preview" role="img" aria-label="Preview of the OpenGBiz dashboard approval queue on demo data">
<div class="preview-bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span>opengbiz dashboard · demo data</span></div>
<div class="preview-body"><div class="side"><b>Demo Café</b><span>Overview</span><span>Reviews</span><span class="on">Approvals · 3</span><span>Posts</span><span>Weekly report</span></div>
<div class="main"><div class="kpis"><div class="kpi"><b>4.6</b><span>Average rating</span></div><div class="kpi"><b>128</b><span>Reviews</span></div><div class="kpi"><b>3</b><span>Waiting approval</span></div></div>
<div class="review"><b>★★★★★ · Priya</b><p>“Best cold coffee in the area. Staff remembered my order.”</p>
<div class="draft"><b>Draft reply — needs your approval</b><p>Thank you, Priya. Glad the cold coffee hit the spot — we will keep your order ready next time.</p></div></div>
</div></div></div>
<p class="caption">The approval queue, on fictional demo data. <a href="/dashboard">Open the live demo</a> and click around.</p>
<div class="strip"><span>MIT open source</span><span>Every write approval-gated</span><span>38 agent (MCP) tools</span><span>Runs on Cloudflare</span><span>No fake or gated reviews</span></div>
</div>
<section id="product"><h2>AI does the drafting. A human does the approving. Always.</h2>
<p class="lede">The agent can read and draft freely. It can never approve its own work — enforced in code with a separate human-held approval token, not promised in a settings toggle.</p>
<div class="grid">
<div class="step"><span class="num">STEP 1</span><b>Draft</b><p>Every new review gets a reply drafted in your voice and language — English, Hindi or Hinglish per business. Low-star reviews surface first.</p></div>
<div class="step"><span class="num">STEP 2</span><b>Approve</b><p>You see the exact text, for the exact business, and approve or reject it. No bulk-approve, no surprises.</p></div>
<div class="step"><span class="num">STEP 3</span><b>Publish once</b><p>The approved text posts exactly as shown. Single-use approval, 15-minute expiry — change one word, fresh approval.</p></div>
</div></section>
<section><h2>What gets done every week</h2><p class="lede">One job, done properly: your Google profile, answered, posted and reported.</p>
<div class="grid">
<div class="card"><h3>Reviews inbox</h3><p>Every review across locations in one queue: unreplied first, aging visible, drafts ready.</p></div>
<div class="card"><h3>Posts that go out</h3><p>Create and schedule Google posts per location. Approved when queued, published on time.</p></div>
<div class="card"><h3>Profile health</h3><p>Completeness audit with concrete fixes, plus performance and search terms customers used.</p></div>
<div class="card"><h3>Weekly report</h3><p>Rating movement, unreplied reviews, post cadence, profile gaps, next actions. Plain language.</p></div>
</div></section>
<section id="pricing"><h2>Published pricing. No sales call to learn it.</h2>
<p class="lede">Hosted onboarding is opening in small cohorts while Google verification completes — start on WhatsApp or self-serve and we confirm your slot and exact total before any payment. Self-hosting is free today.</p>
<div class="plans">${PLANS.map((p, i) => card(p, i === 0)).join("")}</div>
<div class="selfhost"><div><b>Self-host — $0 forever</b><p>Full MIT code on your Cloudflare account. You handle Google API approval and updates; we document the path.</p></div>
<a class="btn" href="https://github.com/thatsarpit/opengbiz">Get it on GitHub</a></div>
<p class="note">Annual prices per month. India in INR, elsewhere USD. Approval safety included on every plan, never a paid add-on. Done-for-you onboarding $49 / ₹2,499 one-time.</p>
</section>
<section id="compare"><h2>Not a cheaper clone of the big suites</h2>
<p class="lede">We do the Google-profile job and skip the rest. If you need the rest, buy them — honest split below.</p>
<table><thead><tr><th scope="col"></th><th scope="col">${APP_NAME}</th><th scope="col">Big reputation suites</th><th scope="col">Review-request tools</th></tr></thead><tbody>
<tr><th scope="row">Price</th><td>From $12/month, published</td><td>Often behind a sales call; reported $299–$449/location</td><td>From about $95/month</td></tr>
<tr><th scope="row">AI reply drafts</th><td>Yes, every plan</td><td>Yes</td><td>Often paid tier only</td></tr>
<tr><th scope="row">Human approval before posting</th><td><b>Always, enforced in code</b></td><td>Optional setting</td><td>Optional setting</td></tr>
<tr><th scope="row">Google posts + profile audit</th><td>Yes</td><td>Yes</td><td>Limited</td></tr>
<tr><th scope="row">SMS/email review requests</th><td>No — we do not send them</td><td>Yes</td><td>Yes, core feature</td></tr>
<tr><th scope="row">Monitoring beyond Google</th><td>No, Google only</td><td>200+ sites</td><td>Multi-site</td></tr>
<tr><th scope="row">Open source / self-host</th><td>Yes, MIT</td><td>No</td><td>No</td></tr>
</tbody></table>
<p class="note">Competitor figures checked 1 Jan 2027 from vendor pages and third-party trackers; vendors that do not publish prices are labelled reported. Plans change — check before deciding. Trademarks belong to their owners; no affiliation.</p>
</section>
<section><h2>What ${APP_NAME} does not do</h2><p class="lede">Plain limits, before you pay anything.</p>
<div class="grid">
<div class="card"><h3>Google only</h3><p>No Yelp or Facebook monitoring. Google is where local customers decide, so that is the job.</p></div>
<div class="card"><h3>No review tricks</h3><p>No fake reviews, no gating unhappy customers, no suppressing bad ones.</p></div>
<div class="card"><h3>Google approval is real</h3><p>Google gates API access for every tool. Hosted cohorts open as verification completes; self-hosters apply for their own project.</p></div>
</div></section>
<section id="faq"><h2>Questions, answered straight</h2>
<details><summary>Will AI reply to my customers without me?</summary><p>No. Drafts only. Every reply, post and edit needs human approval for the exact text; approvals are single-use and expire in 15 minutes.</p></details>
<details><summary>What does it cost for my business?</summary><p>Hosted from $12/month for one location billed annually (₹499/month in India), $29 up to 5 locations, $79 up to 25. Self-hosting free. Exact total confirmed before payment.</p></details>
<details><summary>I am not technical. Can I use this?</summary><p>Yes. Hosted means we run it and connect your profile with one Google Allow click; you approve drafts. WhatsApp us and we will walk you through it.</p></details>
<details><summary>Can it get me more reviews or remove bad ones?</summary><p>No. We do not send review requests, buy reviews, gate unhappy customers or suppress anything.</p></details>
<details><summary>Which countries and languages?</summary><p>Anywhere Google Business Profile works. Drafts in English, Hindi or Hinglish per business. USD internationally, INR in India.</p></details>
<details><summary>What if I cancel?</summary><p>Your profile, reviews and replies are always yours. Same code is MIT open source — self-host anytime, no lock-in.</p></details>
<details><summary>Do you work with agencies?</summary><p>Yes — Agency covers up to 25 client locations in one approval queue. <a href="${WA_AGENCY}">Talk on WhatsApp</a>.</p></details>
</section>
<div class="final"><h2>Answer the next review like you mean it.</h2>
<p class="sub">See the demo, then WhatsApp us your business name and city. Exact cost in the chat, not on a sales call.</p>
<div class="cta"><a class="btn wa" href="${WA}">Chat on WhatsApp</a><a class="btn primary" href="/start">Start self-serve</a></div></div>
</main>
<footer><div class="wrap foot"><span>${APP_NAME} v${VERSION} · Open-source Google Business Profile management. Not affiliated with Google.</span>
<span><a href="/start">Start</a> · <a href="/dashboard">Demo</a> · <a href="/app">Sign in</a> · <a href="/docs">Docs</a> · <a href="/gbp/privacy">Privacy</a> · <a href="https://github.com/thatsarpit/opengbiz">GitHub</a></span></div></footer>
<a class="btn wa sticky-wa" href="${WA}">Chat on WhatsApp — from $12/month</a>
</body></html>`;
}
