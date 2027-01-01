// Public landing v3 — animated, high-end, self-contained.
// Motion is Framer-Motion-quality spring/WAAPI + CSS in one inline script:
// no CDN, no external assets, CSP stays first-party, reduced-motion respected,
// and every word is readable with JS off. Hosted checkout is not live yet:
// funnel is /start + WhatsApp until payments/Google verification clear.
import { APP_NAME, VERSION, PLANS, SUPPORT_EMAIL, waLink } from "./config.mjs";
import { siteOrigin } from "./legal.mjs";
const WA = waLink("Hi, I want OpenGBiz for my Google Business Profile. Business: __ City/country: __ Locations: __");
const WA_AGENCY = waLink("Hi, I manage Google profiles for clients and want OpenGBiz Agency. Clients/locations: __");
const GH = "https://github.com/thatsarpit/opengbiz";
const MARK = `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="currentColor"/><path d="M32 9c-8.3 0-15 6.7-15 14.8C17 34.6 32 54 32 54s15-19.4 15-30.2C47 15.7 40.3 9 32 9z" fill="none" stroke="var(--bg)" stroke-width="3.6"/><path d="M24.8 24.6l5 5 9.4-10" fill="none" stroke="#2fbf71" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const planCard = (p, f) => `<article class="plan reveal${f ? " featured" : ""}">${f ? '<span class="tag">Start here</span>' : ""}
<h3>${p.name}</h3><p class="blurb">${p.blurb}</p>
<p class="price" data-usd="${p.usd}" data-inr="${p.inr}"><span class="cur">$</span><span class="amt">${p.usd}</span><span class="per">/month</span></p>
<p class="alt" data-alt-usd="India: ₹${p.inr.toLocaleString("en-IN")}/month" data-alt-inr="Elsewhere: $${p.usd}/month">India: ₹${p.inr.toLocaleString("en-IN")}/month</p>
<p class="terms" data-terms-annual="Billed annually. Taxes may apply." data-terms-monthly="Monthly billing. Taxes may apply.">Billed annually. Taxes may apply.</p>
<ul><li>${p.locations === 1 ? "1 location" : `Up to ${p.locations} locations`}</li>
<li>Review reply drafts in your voice</li><li>Human approval before anything posts</li>
<li>Google posts, profile audit, weekly report</li><li>Dashboard + agent (MCP) access</li></ul>
<a class="btn ${f ? "primary" : ""} magnetic" href="/start?plan=${p.id}">Start with ${p.name}</a></article>`;

export function landingHtml(origin) {
  const base = siteOrigin(origin);
  const schema = { "@context": "https://schema.org", "@type": "SoftwareApplication", name: APP_NAME,
    applicationCategory: "BusinessApplication", operatingSystem: "Web", softwareVersion: VERSION,
    description: "Approval-first Google Business Profile management. Open source, hosted or self-hosted.",
    offers: [{ "@type": "Offer", name: "Self-host", price: "0", priceCurrency: "USD" },
      ...PLANS.map(p => ({ "@type": "Offer", name: p.name, price: String(p.usd), priceCurrency: "USD" }))] };
  const faq = { "@context": "https://schema.org", "@type": "FAQPage", mainEntity: [
    ["Will AI reply to my customers without me?", "No. Drafts only. Every reply, post and edit needs human approval for the exact text; approvals are single-use and expire in 15 minutes."],
    ["What does hosted cost for my business?", "From $12/month for one location billed annually (₹499/month in India), $29 up to 5 locations, $79 up to 25. Exact total confirmed before payment."],
    ["Can it get me more reviews or remove bad ones?", "No. We do not send review requests, buy reviews, gate unhappy customers or suppress anything."],
  ].map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) };
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${APP_NAME} — Google reviews answered, with your approval. $0 self-host, hosted from $12/month.</title>
<meta name="description" content="Open-source Google Business Profile management. AI drafts every review reply, a human approves every word. Self-host free forever, or hosted from $12/month.">
<link rel="canonical" href="${base}/">
<meta name="robots" content="index,follow">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:title" content="${APP_NAME} — Your Google reviews, answered. Nothing posts without your approval.">
<meta property="og:description" content="$0 to self-host, open source. Hosted from $12/month. Review replies, posts, profile health, weekly reports — approval-first.">
<meta property="og:type" content="website"><meta property="og:url" content="${base}/"><meta property="og:site_name" content="${APP_NAME}">
<meta name="twitter:card" content="summary"><meta name="theme-color" content="#070908">
<script type="application/ld+json">${JSON.stringify(schema)}</script>
<script type="application/ld+json">${JSON.stringify(faq)}</script>
<style>
:root{color-scheme:light dark;--bg:#f6f7f4;--bg2:#eef1ec;--fg:#0a0f0d;--muted:#4d5a52;--card:#fff;--border:#dde3dc;--ink:#0a0f0d;--ink-fg:#f6f7f4;--accent:#0c6b3f;--accent2:#2fbf71;--accent-bg:#e9f7ee;--amber:#d97706;--wa:#128c4a;--shadow:0 24px 60px -24px rgba(10,40,24,.28);--spring:cubic-bezier(.22,1.25,.36,1);--ease:cubic-bezier(.22,1,.36,1)}
@media(prefers-color-scheme:dark){:root{--bg:#070908;--bg2:#0c100d;--fg:#f2f5f1;--muted:#a7b3aa;--card:#101410;--border:#232b24;--ink:#f2f5f1;--ink-fg:#070908;--accent:#3dd68c;--accent-bg:#0a2417;--shadow:0 24px 60px -24px rgba(0,0,0,.7)}}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",sans-serif;line-height:1.55;-webkit-font-smoothing:antialiased;overflow-x:hidden}
::selection{background:var(--accent2);color:#04150a}a{color:inherit}.wrap{max-width:1160px;margin:0 auto;padding:0 20px}
.skip{position:absolute;left:-9999px}.skip:focus{left:16px;top:12px;background:var(--card);padding:10px 14px;border:1px solid var(--border);border-radius:8px;z-index:30}
header{position:sticky;top:0;z-index:20;background:color-mix(in srgb,var(--bg) 82%,transparent);backdrop-filter:blur(14px) saturate(1.4);-webkit-backdrop-filter:blur(14px) saturate(1.4);border-bottom:1px solid transparent;transition:border-color .3s,box-shadow .3s}
header.scrolled{border-bottom-color:var(--border);box-shadow:0 10px 34px -22px rgba(0,0,0,.35)}
.bar{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:13px 0}
.logo{display:flex;align-items:center;gap:10px;font-weight:780;letter-spacing:-.025em;text-decoration:none;font-size:19px}
.logo .mark{width:34px;height:34px;color:var(--ink);transition:transform .5s var(--spring)}.logo:hover .mark{transform:rotate(-6deg) scale(1.06)}
nav{display:flex;gap:4px;align-items:center;font-size:14.5px}nav a{color:var(--muted);text-decoration:none;padding:8px 10px;border-radius:8px;transition:color .2s,background .2s}nav a:hover{color:var(--fg);background:var(--bg2)}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:46px;padding:0 20px;border-radius:11px;border:1px solid var(--border);background:var(--card);color:var(--fg);font-weight:660;font-size:15.5px;text-decoration:none;text-align:center;transition:transform .35s var(--spring),box-shadow .35s,background .2s;will-change:transform}
.btn:hover{transform:translateY(-2px);box-shadow:0 14px 30px -16px rgba(0,0,0,.35)}.btn:active{transform:translateY(0) scale(.985)}
.btn.primary{background:var(--ink);color:var(--ink-fg);border-color:var(--ink)}
.btn.wa{background:var(--wa);color:#fff;border-color:var(--wa)}
.btn.ghost{background:transparent}
.hero{position:relative;padding:72px 0 26px;text-align:center}
.hero::before{content:"";position:absolute;inset:-40px -20vw auto;height:560px;background:radial-gradient(560px 300px at 50% 0,color-mix(in srgb,var(--accent2) 17%,transparent),transparent 70%);pointer-events:none}
.hero>*{position:relative}
.badge{display:inline-flex;gap:8px;align-items:center;padding:6px 14px;border:1px solid var(--border);border-radius:999px;background:var(--card);color:var(--muted);font-size:13.5px;font-weight:580}
.badge .pulse{width:8px;height:8px;border-radius:50%;background:var(--accent2);animation:pulse 2.2s infinite}
@keyframes pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--accent2) 55%,transparent)}70%{box-shadow:0 0 0 9px transparent}100%{box-shadow:0 0 0 0 transparent}}
h1{font-size:clamp(38px,5.9vw,66px);line-height:1.0;letter-spacing:-.042em;margin:24px auto 20px;max-width:900px;font-weight:820}
h1 .zero{color:var(--accent);white-space:nowrap}
h1 .u{background:linear-gradient(transparent 78%,color-mix(in srgb,var(--accent2) 42%,transparent) 78%)}
.sub{color:var(--muted);font-size:clamp(16.5px,2.4vw,20px);max-width:730px;margin:0 auto 32px}
.sub b{color:var(--fg)}
.cta{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}.cta .btn{min-height:54px;padding:0 28px;font-size:16.5px;border-radius:13px}
.micro{color:var(--muted);font-size:13.5px;margin-top:18px}
.duo{display:grid;grid-template-columns:1fr 1fr;gap:14px;max-width:820px;margin:36px auto 0;text-align:left}
.duo a{display:block;text-decoration:none;background:var(--card);border:1px solid var(--border);border-radius:16px;padding:20px 22px;transition:transform .4s var(--spring),box-shadow .4s,border-color .3s}
.duo a:hover{transform:translateY(-4px);box-shadow:var(--shadow);border-color:color-mix(in srgb,var(--accent2) 55%,var(--border))}
.duo .big{font-size:40px;font-weight:830;letter-spacing:-.04em;line-height:1}.duo .big span{font-size:15px;color:var(--muted);font-weight:580;letter-spacing:0}
.duo b{display:block;margin:8px 0 4px}.duo p{margin:0;color:var(--muted);font-size:14.5px}.duo .go{color:var(--accent);font-weight:700;font-size:14.5px;margin-top:10px;display:inline-block}
.stage{perspective:1200px;max-width:960px;margin:44px auto 0}
.preview{background:var(--card);border:1px solid var(--border);border-radius:18px;text-align:left;overflow:hidden;box-shadow:var(--shadow);transform-style:preserve-3d;transition:transform .6s var(--ease)}
.preview-bar{display:flex;gap:7px;align-items:center;padding:12px 16px;border-bottom:1px solid var(--border);color:var(--muted);font-size:13px}
.dot{width:10px;height:10px;border-radius:50%;background:var(--border)}.preview-bar .live{margin-left:auto;color:var(--accent);font-weight:700;font-size:12px;letter-spacing:.05em}
.preview-body{display:grid;grid-template-columns:196px 1fr;min-height:330px}
.side{border-right:1px solid var(--border);padding:18px 14px;font-size:14px;color:var(--muted)}
.side b{color:var(--fg);display:block;margin-bottom:12px}.side span{display:flex;justify-content:space-between;padding:7px 9px;border-radius:8px}.side .on{background:var(--accent-bg);color:var(--fg);font-weight:660}
.side .count{background:var(--accent);color:#fff;border-radius:999px;padding:0 8px;font-size:12px;font-weight:750}
.main{padding:20px}.kpis{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:14px}
.kpi{background:var(--bg2);border:1px solid var(--border);border-radius:13px;padding:14px}.kpi b{font-size:26px;display:block;letter-spacing:-.03em;font-variant-numeric:tabular-nums}.kpi span{color:var(--muted);font-size:13px}
.review{border:1px solid var(--border);border-radius:13px;padding:16px;position:relative}
.review .stars{color:var(--amber);letter-spacing:2px}.review p{margin:6px 0;color:var(--muted)}
.draft{background:var(--accent-bg);border:1px solid color-mix(in srgb,var(--accent2) 35%,var(--border));border-radius:11px;padding:12px 14px;margin-top:12px;min-height:86px}
.draft b{color:var(--accent);font-size:12px;text-transform:uppercase;letter-spacing:.06em}
.draft p{color:var(--fg);margin:6px 0 0}.caret{display:inline-block;width:2px;height:1em;background:var(--accent);vertical-align:-2px;animation:blink 1s steps(1) infinite}
@keyframes blink{50%{opacity:0}}
.actions{display:flex;gap:9px;margin-top:14px;flex-wrap:wrap;align-items:center}
.chip{border:1px solid var(--border);background:var(--card);color:var(--fg);border-radius:9px;padding:9px 16px;font:inherit;font-size:14px;font-weight:660;cursor:pointer;transition:transform .3s var(--spring),background .2s}
.chip:hover{transform:translateY(-1px)}.chip.approve{background:var(--accent);border-color:var(--accent);color:#fff}
.status{font-size:13.5px;color:var(--muted);font-weight:600}.status.ok{color:var(--accent)}
.caption{text-align:center;color:var(--muted);font-size:14px;margin:16px 0 0}
.marquee{margin:40px -20px 0;overflow:hidden;-webkit-mask-image:linear-gradient(90deg,transparent,#000 8%,#000 92%,transparent);mask-image:linear-gradient(90deg,transparent,#000 8%,#000 92%,transparent)}
.track{display:flex;gap:10px;width:max-content;animation:scroll 34s linear infinite;padding:2px 0}
.marquee:hover .track{animation-play-state:paused}
@keyframes scroll{to{transform:translateX(-50%)}}
.track span{border:1px solid var(--border);background:var(--card);border-radius:999px;padding:7px 15px;color:var(--muted);font-size:14px;white-space:nowrap}
section{padding:64px 0 6px}section>h2{font-size:clamp(28px,4.2vw,42px);letter-spacing:-.034em;line-height:1.08;margin:0 0 12px;max-width:800px;font-weight:800}
.eyebrow{color:var(--accent);font-weight:780;font-size:13px;letter-spacing:.09em;text-transform:uppercase;margin:0 0 12px}
.lede{color:var(--muted);margin:0 0 28px;max-width:740px;font-size:17.5px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px}
.card,.step{background:var(--card);border:1px solid var(--border);border-radius:16px;padding:24px;transition:transform .4s var(--spring),box-shadow .4s}
.card:hover,.step:hover{transform:translateY(-4px);box-shadow:var(--shadow)}
.card h3,.step b{font-size:16.5px;margin:0 0 8px;display:block}.card p,.step p{margin:0;color:var(--muted);font-size:15px}
.num{font-size:13px;font-weight:780;color:var(--accent);letter-spacing:.06em}
.flow{display:grid;grid-template-columns:repeat(4,1fr);gap:0;margin-top:8px}
.fstep{position:relative;padding:26px 20px 6px}.fstep::before{content:"";position:absolute;top:8px;left:20px;right:-6px;height:2px;background:var(--border)}
.fstep::after{content:"";position:absolute;top:3px;left:20px;width:12px;height:12px;border-radius:50%;background:var(--card);border:3px solid var(--accent2)}
.fstep:last-child::before{right:20px}.fstep b{display:block;margin-bottom:6px}.fstep p{margin:0;color:var(--muted);font-size:14.5px}
.toggles{display:flex;gap:10px;flex-wrap:wrap;margin:0 0 22px}
.seg{display:inline-flex;background:var(--bg2);border:1px solid var(--border);border-radius:999px;padding:4px}
.seg button{border:0;background:transparent;color:var(--muted);font:inherit;font-size:14px;font-weight:660;padding:8px 16px;border-radius:999px;cursor:pointer;transition:background .25s,color .25s}
.seg button[aria-pressed=true]{background:var(--ink);color:var(--ink-fg)}
.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:16px;align-items:stretch}
.plan{position:relative;background:var(--card);border:1px solid var(--border);border-radius:18px;padding:28px;display:flex;flex-direction:column;transition:transform .4s var(--spring),box-shadow .4s}
.plan:hover{transform:translateY(-5px);box-shadow:var(--shadow)}
.plan.featured{border:2px solid var(--accent)}
.plan.free{background:var(--ink);color:var(--ink-fg);border-color:var(--ink)}
.plan.free .blurb,.plan.free .terms,.plan.free ul,.plan.free .alt{color:color-mix(in srgb,var(--ink-fg) 72%,transparent)}
.plan.free .btn{background:var(--accent2);border-color:var(--accent2);color:#04150a}
.tag{position:absolute;top:-13px;left:22px;background:var(--accent);color:#fff;font-size:12.5px;font-weight:720;padding:3px 11px;border-radius:999px}
.plan h3{margin:4px 0;font-size:20px}.blurb{color:var(--muted);margin:0 0 16px}
.price{font-size:48px;font-weight:830;letter-spacing:-.045em;margin:0;line-height:1;font-variant-numeric:tabular-nums}
.price .cur{font-size:24px;vertical-align:14px;letter-spacing:0}.price .per{font-size:15px;color:var(--muted);font-weight:560;letter-spacing:0}
.alt{font-weight:660;margin:8px 0 2px}.terms{color:var(--muted);font-size:13.5px;margin:0 0 16px}
.plan ul{margin:0 0 24px;padding-left:19px;color:var(--muted);display:grid;gap:8px}.plan .btn{margin-top:auto;width:100%}
.note{color:var(--muted);font-size:13.5px;margin-top:14px}
.dark{background:#0a0f0d;color:#eef3ee;border-radius:22px;padding:40px;margin-top:64px}
.dark h2{font-size:clamp(26px,3.6vw,36px);letter-spacing:-.03em;margin:0 0 10px}.dark .lede{color:#a9b8ac}
.code{background:#050706;border:1px solid #223026;border-radius:14px;padding:18px 20px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13.5px;line-height:1.7;overflow-x:auto;position:relative;color:#c9e7d2}
.code .dim{color:#7d8f80}.copy{position:absolute;top:10px;right:10px;background:#16211a;color:#c9e7d2;border:1px solid #2a3a2e;border-radius:8px;padding:6px 12px;font:inherit;font-size:12.5px;cursor:pointer}
table{width:100%;border-collapse:collapse;background:var(--card);border:1px solid var(--border);font-size:15px;border-radius:14px;overflow:hidden}
th,td{padding:14px 16px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top}th{background:var(--bg2)}
details{background:var(--card);border:1px solid var(--border);border-radius:13px;padding:16px 20px;margin-bottom:10px}
summary{font-weight:660;cursor:pointer;min-height:44px;display:flex;align-items:center}.table-wrap{overflow-x:auto}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}details p{color:var(--muted);margin:10px 0 2px}
.final{text-align:center;padding:76px 0 34px}.final h2{margin-inline:auto;font-size:clamp(30px,4.6vw,46px);letter-spacing:-.036em;line-height:1.05;max-width:760px}
footer{border-top:1px solid var(--border);margin-top:52px;padding:28px 0 100px;color:var(--muted);font-size:14px}
.foot{display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between}footer a{color:var(--muted)}
:focus-visible{outline:2px solid var(--accent2);outline-offset:3px;border-radius:6px}.sticky-wa{display:none}
.js .reveal{opacity:0;transform:translateY(22px)}
.js .reveal.in{opacity:1;transform:none;transition:opacity .8s var(--ease),transform .8s var(--spring)}
.js .hero-in{opacity:0;transform:translateY(26px);animation:rise .9s var(--spring) forwards}
@keyframes rise{to{opacity:1;transform:none}}
@media(max-width:820px){.flow{grid-template-columns:1fr 1fr}.dark{padding:28px 20px}}
@media(max-width:640px){nav a:not(.btn){display:none}.hero{padding-top:44px}.cta .btn{flex:1 1 100%}
.duo{grid-template-columns:1fr}.preview-body{grid-template-columns:1fr}.side{display:none}.kpi b{font-size:19px}
th,td{padding:11px 10px;font-size:13.5px}.flow{grid-template-columns:1fr}
.sticky-wa{display:flex;transform:translateY(90px);transition:transform .5s var(--spring);position:fixed;left:14px;right:14px;bottom:14px;z-index:15;box-shadow:0 12px 32px -10px rgba(0,0,0,.4)}}
@media(prefers-reduced-motion:reduce){html{scroll-behavior:auto}*,*::before,*::after{animation-duration:.001s!important;animation-iteration-count:1!important;transition-duration:.001s!important}
.js .reveal,.js .hero-in{opacity:1;transform:none}.track{animation:none;flex-wrap:wrap;width:auto}}
</style><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icons/apple-touch-icon.png"></head><body>
<a class="skip" href="#main">Skip to content</a>
<header id="hdr"><div class="wrap bar"><a class="logo" href="/">${MARK}${APP_NAME}</a>
<nav aria-label="Primary"><a href="#product">Product</a><a href="#how">How it works</a><a href="#pricing">Pricing</a><a href="#agents">Agents</a><a href="/docs">Docs</a><a href="${GH}">GitHub</a><a class="btn wa" href="${WA}">WhatsApp us</a></nav></div></header>
<main id="main" class="wrap" tabindex="-1">
<div class="hero">
<span class="badge hero-in"><span class="pulse" aria-hidden="true"></span>Open source (MIT) · Approval-first · $0 self-host</span>
<h1 class="hero-in" style="animation-delay:.08s">Google reviews, answered.<br><span class="zero">$0</span> to run it yourself.<br><span class="u">Nothing posts</span> without you.</h1>
<p class="sub hero-in" style="animation-delay:.16s">${APP_NAME} drafts every review reply in your voice, schedules your Google posts, flags profile gaps and reports weekly. <b>Self-host free forever</b> on Cloudflare, or let us run it <b>from $12/month</b> — without a reputation-suite contract or a sales call to learn the price.</p>
<div class="cta hero-in" style="animation-delay:.24s"><a class="btn primary magnetic" href="/start">Start — slot confirmed first</a><a class="btn wa magnetic" href="${WA}">Chat on WhatsApp</a><a class="btn ghost magnetic" href="/dashboard">Live demo</a></div>
<p class="micro hero-in" style="animation-delay:.3s">No card to look around · Demo uses sample data · Published pricing, no sales call · Not affiliated with Google</p>
<div class="duo hero-in" style="animation-delay:.38s">
<a href="${GH}"><span class="big">$0<span> forever</span></span><b>Self-host, open source</b><p>Full MIT code on your Cloudflare account. Every feature. You bring Google API approval and updates — docs walk you through it.</p><span class="go">Get it on GitHub →</span></a>
<a href="/start"><span class="big">$12<span>/month</span></span><b>Hosted, we run it</b><p>We confirm your slot first, then one Google Allow click and you approve drafts. Updates and support handled. India ₹499/month.</p><span class="go">Start hosted →</span></a>
</div>
<div class="stage hero-in" style="animation-delay:.46s"><div class="preview" id="preview" role="group" aria-label="Interactive demo of the approval queue on sample data">
<div class="preview-bar"><span class="dot"></span><span class="dot"></span><span class="dot"></span><span>opengbiz dashboard · interactive demo · sample data</span><span class="live">● APPROVAL QUEUE</span></div>
<div class="preview-body"><div class="side"><b>Demo Café</b><span>Overview</span><span>Reviews</span><span class="on">Approvals <span class="count" id="qcount">3</span></span><span>Posts</span><span>Weekly report</span></div>
<div class="main"><div class="kpis"><div class="kpi"><b data-count="4.6" data-dec="1">4.6</b><span>Average rating</span></div><div class="kpi"><b data-count="128">128</b><span>Reviews</span></div><div class="kpi"><b id="kpi-wait">3</b><span>Waiting approval</span></div></div>
<div class="review"><span class="stars" id="dstars" aria-hidden="true">★★★★★</span><span class="sr-only">5 out of 5 stars</span> <b id="dname">Priya</b>
<p id="dtext">“Best cold coffee in the area. Staff remembered my order.”</p>
<div class="draft"><b>Draft reply — needs your approval</b><p><span id="ddraft">Thank you, Priya. Glad the cold coffee hit the spot — we will keep your order ready next time.</span><span class="caret" id="dcaret" aria-hidden="true"></span></p></div>
<div class="actions"><button class="chip approve" id="dapprove" type="button">Approve &amp; post</button><button class="chip" id="dedit" type="button">Edit</button><button class="chip" id="dskip" type="button">Skip</button><span class="status" id="dstatus" role="status">Demo only — nothing real posts.</span></div>
</div></div></div></div></div>
<p class="caption">Try it: approve the draft. That is the whole product — AI drafts, you decide. <a href="/dashboard">Open the full live demo</a>.</p>
<div class="marquee" aria-hidden="true"><div class="track" id="track">${"<span>MIT open source</span><span>Every write approval-gated</span><span>38 agent (MCP) tools</span><span>Runs on Cloudflare</span><span>No fake or gated reviews</span><span>English · Hindi · Hinglish drafts</span><span>$0 self-host</span><span>Hosted from $12/month</span>".repeat(2)}</div></div>
</div>

<section id="product"><p class="eyebrow reveal">Why it exists</p><h2 class="reveal">Unanswered reviews cost you the next customer.</h2>
<p class="lede reveal">People read replies before they visit. Most businesses never reply — no time, no words, three locations, one phone. ${APP_NAME} closes that gap without handing your voice to a bot.</p>
<div class="grid">
<div class="card reveal"><h3>Reviews sitting unanswered</h3><p>Every new review gets a draft in your voice and language. Low-star reviews surface first, every unreplied review shows its age, and your median reply time is tracked — 89% of US consumers surveyed expect a response (BrightLocal 2026).</p></div>
<div class="card reveal"><h3>Profile quietly going stale</h3><p>Completeness audit with concrete fixes, posts scheduled per location, search terms customers actually used.</p></div>
<div class="card reveal"><h3>No idea what changed</h3><p>A plain-language weekly report: rating movement, unreplied count, post cadence, next actions.</p></div>
</div></section>

<section id="how"><p class="eyebrow reveal">Approval-first, by design</p><h2 class="reveal">AI does the drafting. A human does the approving. Always.</h2>
<p class="lede reveal">The agent can read and draft freely. It can never approve its own work — enforced in code with a separate human-held approval token, not promised in a settings toggle. The dashboard is read-only; approval needs that token.</p>
<div class="grid">
<div class="step reveal"><span class="num">STEP 1 · DRAFT</span><b>Draft</b><p>Reply written in your voice — English, Hindi or Hinglish per business.</p></div>
<div class="step reveal"><span class="num">STEP 2 · APPROVE</span><b>Approve</b><p>You see the exact text, for the exact business. Approve or reject. No bulk-approve.</p></div>
<div class="step reveal"><span class="num">STEP 3 · PUBLISH ONCE</span><b>Publish once</b><p>Approved text posts exactly as shown. Single-use approval, 15-minute expiry.</p></div>
</div></section>

<section><p class="eyebrow reveal">Onboarding</p><h2 class="reveal">Signed up to first approved reply, in one sitting.</h2>
<p class="lede reveal">Hosted onboarding is opening in small cohorts while Google verification completes — we confirm your slot and exact total before any payment. Self-hosting is free today.</p>
<div class="flow">
<div class="fstep reveal"><b>1 · Pick a plan</b><p>$0 self-host, or hosted from $12. Approval safety included on every plan.</p></div>
<div class="fstep reveal"><b>2 · Connect Google</b><p>One Allow click on a signed, single-use link. Disconnect revokes access.</p></div>
<div class="fstep reveal"><b>3 · Choose locations</b><p>Only the locations you bind can be read or changed. Nothing else.</p></div>
<div class="fstep reveal"><b>4 · Approve drafts</b><p>First sync pulls reviews and profile health. You approve every word.</p></div>
</div>
<p style="margin-top:26px" class="reveal"><a class="btn primary magnetic" href="/start">Start onboarding</a> <a class="btn wa magnetic" href="${WA}">Or WhatsApp us first</a></p>
</section>

<section id="pricing"><p class="eyebrow reveal">Pricing</p><h2 class="reveal">Published pricing. No sales call to learn it.</h2>
<p class="lede reveal">Cheap on purpose: the code is open source and runs on Cloudflare's free tier, so hosting you costs us little. What you still pay for, plainly: your Google account is yours; WhatsApp messaging fees, if you ever send templates, are Meta's.</p>
<div class="toggles reveal">
<span class="seg" role="group" aria-label="Currency"><button type="button" data-cur="usd" aria-pressed="true">USD $</button><button type="button" data-cur="inr" aria-pressed="false">INR ₹</button><button type="button" data-cur="local" aria-pressed="false" id="local-cur" hidden>Local</button></span>
<span class="seg" role="group" aria-label="Billing"><button type="button" data-bill="annual" aria-pressed="true">Annual</button><button type="button" data-bill="monthly" aria-pressed="false">Monthly</button></span>
</div>
<div class="plans">
<article class="plan free reveal"><h3>Self-host</h3><p class="blurb">The whole product, on your infrastructure.</p>
<p class="price"><span class="cur">$</span><span class="amt">0</span><span class="per"> forever</span></p>
<p class="alt">MIT licence · no licence fee</p><p class="terms">You run it: Cloudflare, Google API approval, updates.</p>
<ul><li>Every feature, no caps from us</li><li>Your data, your keys, your account</li><li>38 agent (MCP) tools</li><li>Community support on GitHub</li></ul>
<a class="btn magnetic" href="${GH}">Get it on GitHub</a></article>
${PLANS.map((p, i) => planCard(p, i === 0)).join("")}
</div>
<p class="note reveal">Annual prices per month; monthly is about 25% more. Regional pricing by billing country — your local price loads automatically where available. Approval safety included on every plan, never a paid add-on. Done-for-you onboarding $49 / ₹2,499 one-time. Exact total confirmed before payment.</p>
</section>

<div class="dark reveal" id="agents"><p class="eyebrow">For agents &amp; developers</p><h2>Your agent can run the queue. It still can't approve.</h2>
<p class="lede">39 MCP tools over Streamable HTTP, OAuth or bearer. Agents read, draft and propose; a human-held token approves. Connect Muse, Codex, Cursor or Executor in minutes.</p>
<div class="code"><button class="copy" type="button" data-copy="https://opengbiz.arpitbajpai.io/mcp">Copy</button><span class="dim"># MCP endpoint</span>
https://opengbiz.arpitbajpai.io/mcp
<span class="dim"># prompt your agent</span>
"List unreplied reviews for Demo Café and propose replies.
 Do not post anything — queue them for my approval."</div>
<p style="margin-top:20px"><a class="btn magnetic" href="/docs">Read the MCP docs</a> <a class="btn ghost magnetic" href="${GH}" style="color:#eef3ee;border-color:#2a3a2e">Star on GitHub</a></p>
</div>

<section id="compare"><p class="eyebrow reveal">Honest comparison</p><h2 class="reveal">Not a cheaper clone of the big suites.</h2>
<p class="lede reveal">We do the Google-profile job and skip the rest. If you need the rest, buy them — honest split below.</p>
<div class="reveal table-wrap" tabindex="0" role="region" aria-label="Comparison table, scrollable"><table><thead><tr><th scope="col"></th><th scope="col">${APP_NAME}</th><th scope="col">Big reputation suites</th><th scope="col">Review-request tools</th></tr></thead><tbody>
<tr><th scope="row">Price</th><td>$0 self-host, hosted from $12/month, published</td><td>Often behind a sales call; reported $299–$449/location</td><td>From about $95/month</td></tr>
<tr><th scope="row">AI reply drafts</th><td>Yes, every plan</td><td>Yes</td><td>Often paid tier only</td></tr>
<tr><th scope="row">Human approval before posting</th><td><b>Always, enforced in code</b></td><td>Optional setting</td><td>Optional setting</td></tr>
<tr><th scope="row">Google posts + profile audit</th><td>Yes</td><td>Yes</td><td>Limited</td></tr>
<tr><th scope="row">SMS/email review requests</th><td>No — we do not send them</td><td>Yes</td><td>Yes, core feature</td></tr>
<tr><th scope="row">Monitoring beyond Google</th><td>No, Google only</td><td>200+ sites</td><td>Multi-site</td></tr>
<tr><th scope="row">Open source / self-host</th><td>Yes, MIT</td><td>No</td><td>No</td></tr>
</tbody></table></div>
<p class="note reveal">Competitor figures checked 1 Jan 2027 from vendor pages and third-party trackers; vendors that do not publish prices are labelled reported. Trademarks belong to their owners; no affiliation.</p>
</section>

<section><p class="eyebrow reveal">Plain limits</p><h2 class="reveal">What ${APP_NAME} does not do.</h2>
<div class="grid">
<div class="card reveal"><h3>Google only</h3><p>No Yelp or Facebook monitoring. Google is where local customers decide, so that is the job.</p></div>
<div class="card reveal"><h3>No review tricks</h3><p>No fake reviews, no gating unhappy customers, no suppressing bad ones. Ever.</p></div>
<div class="card reveal"><h3>Google approval is real</h3><p>Google gates API access for every tool. Hosted cohorts open as verification completes; self-hosters apply for their own project.</p></div>
</div></section>

<section id="google-access"><p class="eyebrow reveal">Google access</p><h2 class="reveal">How connecting Google works.</h2>
<p class="lede reveal">You connect with Google's own consent screen — we never see your Google password. ${APP_NAME} asks for one permission, to manage the Business Profiles your account owns or manages, and only for locations you select. It reads reviews, posts, profile details and performance to prepare drafts and reports; a person approves the exact text before anything is posted, edited or deleted. Disconnect anytime from your Google Account permissions or in the product — the stored token is deleted. Full detail in the <a href="/privacy">privacy policy</a>.</p>
</section>
<section id="faq"><p class="eyebrow reveal">FAQ</p><h2 class="reveal">Questions, answered straight.</h2>
<details class="reveal"><summary>Will AI reply to my customers without me?</summary><p>No. Drafts only. Every reply, post and edit needs human approval for the exact text; approvals are single-use and expire in 15 minutes.</p></details>
<details class="reveal"><summary>Is self-hosting really $0?</summary><p>The code is MIT and runs on Cloudflare's free tier for typical volumes. You handle Google API approval, your own keys and updates. Hosted exists for people who would rather not.</p></details>
<details class="reveal"><summary>What does hosted cost for my business?</summary><p>From $12/month for one location billed annually (₹499/month in India), $29 up to 5 locations, $79 up to 25. Exact total confirmed before payment.</p></details>
<details class="reveal"><summary>I am not technical. Can I use this?</summary><p>Yes. Hosted means we run it and connect your profile with one Google Allow click; you approve drafts. WhatsApp us and we will walk you through it.</p></details>
<details class="reveal"><summary>Can it get me more reviews or remove bad ones?</summary><p>No. We do not send review requests, buy reviews, gate unhappy customers or suppress anything.</p></details>
<details class="reveal"><summary>Which countries and languages?</summary><p>Anywhere Google Business Profile works. Drafts in English, Hindi or Hinglish per business. USD internationally, INR in India.</p></details>
<details class="reveal"><summary>What if I cancel?</summary><p>Your profile, reviews and replies are always yours, and you can revoke our access in Google settings any time. Download the one-click exit bundle before you go: your reply templates, tone settings, auto-draft rules and workflow notes in one checksummed JSON file with a leave-any-time checklist — it imports straight back into OpenGBiz, hosted or self-hosted, with no credential fields by design. Same code is MIT open source, no export fee, no lock-in.</p></details>
<details class="reveal"><summary>Do you work with agencies?</summary><p>Yes — Agency covers up to 25 client locations in one approval queue, with white-label client reports included as hosted Agency tenancy opens (sample live today). <a href="/client-report/">See a sample client report</a>. <a href="${WA_AGENCY}">Talk on WhatsApp</a>.</p></details>
</section>

<div class="final reveal"><h2>Answer the next review like you mean it.</h2>
<p class="sub">Self-host free, or sign up hosted from $12. Either way, nothing posts without your approval.</p>
<div class="cta"><a class="btn primary magnetic" href="/start">Start — slot confirmed first</a><a class="btn wa magnetic" href="${WA}">Chat on WhatsApp</a><a class="btn ghost magnetic" href="${GH}">Self-host $0</a></div></div>
</main>
<footer><div class="wrap foot"><span>${APP_NAME} v${VERSION} · Open-source Google Business Profile management. Not affiliated with Google or WhatsApp.</span>
<span><a href="/start">Start</a> · <a href="/dashboard">Demo</a> · <a href="/app">Sign in</a> · <a href="/docs">Docs</a> · <a href="/benchmarks/">Benchmarks</a> · <a href="/try/">Try free</a> · <a href="/switch/">Switch</a> · <a href="/client-report/">Client reports</a> · <a href="/privacy">Privacy</a> · <a href="/terms">Terms</a> · <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a> · <a href="${GH}">GitHub</a></span></div></footer>
<a class="btn wa sticky-wa" href="${WA}">Chat on WhatsApp — $0 self-host, hosted $12</a>
<script>
document.documentElement.classList.add("js");
var reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
addEventListener("scroll", function(){ document.getElementById("hdr").classList.toggle("scrolled", scrollY > 8); var sw=document.querySelector(".sticky-wa"); if(sw) sw.style.transform=scrollY>620?"none":"translateY(90px)"; }, {passive:true});
var io = new IntersectionObserver(function(es){ es.forEach(function(e,i){ if(e.isIntersecting){ e.target.style.transitionDelay = (Math.min(i,5)*70)+"ms"; e.target.classList.add("in"); io.unobserve(e.target);} }); }, {threshold:.12});
document.querySelectorAll(".reveal").forEach(function(el){ io.observe(el); });
document.querySelectorAll("[data-count]").forEach(function(el){
  var end=parseFloat(el.dataset.count), dec=parseInt(el.dataset.dec||"0"), t0=null;
  if(reduced){ el.textContent=end.toFixed(dec); return; }
  function tick(t){ if(!t0)t0=t; var p=Math.min((t-t0)/1200,1), e=1-Math.pow(1-p,3); el.textContent=(end*e).toFixed(dec); if(p<1)requestAnimationFrame(tick); }
  new IntersectionObserver(function(es,o){ if(es[0].isIntersecting){ requestAnimationFrame(tick); o.disconnect(); } }).observe(el);
});
var preview=document.getElementById("preview");
if(preview && !reduced && matchMedia("(pointer:fine)").matches){
  preview.parentElement.addEventListener("pointermove", function(e){
    var r=preview.getBoundingClientRect(), x=(e.clientX-r.left)/r.width-.5, y=(e.clientY-r.top)/r.height-.5;
    preview.style.transform="rotateY("+(x*4)+"deg) rotateX("+(-y*4)+"deg)";
  });
  preview.parentElement.addEventListener("pointerleave", function(){ preview.style.transform=""; });
}
var DEMO=[
 {stars:"★★★★★",name:"Priya",text:"“Best cold coffee in the area. Staff remembered my order.”",draft:"Thank you, Priya. Glad the cold coffee hit the spot — we will keep your order ready next time."},
 {stars:"★★★★☆",name:"Daniel",text:"“Great haircut, but I waited 20 minutes past my slot.”",draft:"Thanks for the kind words, Daniel — and sorry about the wait. We have tightened our booking gaps so slots run on time."},
 {stars:"★★★★★",name:"Meera",text:"“Clinic was clean, doctor explained everything patiently.”",draft:"Thank you, Meera. Taking time to explain is exactly how we want every visit to feel. Take care."}
];
var di=0, wait=3, typing=null, interacted=false;
var elS=document.getElementById("dstars"),elN=document.getElementById("dname"),elT=document.getElementById("dtext"),
    elD=document.getElementById("ddraft"),elSt=document.getElementById("dstatus"),elQ=document.getElementById("qcount"),elW=document.getElementById("kpi-wait");
function typeDraft(txt){
  clearInterval(typing); elD.textContent="";
  if(reduced){ elD.textContent=txt; return; }
  var i=0; typing=setInterval(function(){ i+=2; elD.textContent=txt.slice(0,i); if(i>=txt.length)clearInterval(typing); },24);
}
function showDemo(n){
  var d=DEMO[n%DEMO.length];
  elS.textContent=d.stars; elN.textContent=d.name; elT.textContent=d.text;
  elSt.textContent="Demo only — nothing real posts."; elSt.className="status";
  if(preview && !reduced) preview.animate([{opacity:.35,transform:"translateY(8px) scale(.995)"},{opacity:1,transform:"none"}],{duration:550,easing:"cubic-bezier(.22,1.25,.36,1)"});
  typeDraft(d.draft);
}
function advance(posted){
  interacted=true;
  if(posted){ wait=Math.max(wait-1,0); elQ.textContent=wait; elW.textContent=wait;
    elSt.textContent="✓ Approved in demo — in real life this posts exactly as shown."; elSt.className="status ok"; }
  else { elSt.textContent="Skipped in demo — draft stays in your queue."; elSt.className="status"; }
  setTimeout(function(){ di++; if(wait===0){wait=3;elQ.textContent=3;elW.textContent=3;} showDemo(di); }, reduced?400:1500);
}
document.getElementById("dapprove").addEventListener("click",function(){ advance(true); });
document.getElementById("dskip").addEventListener("click",function(){ advance(false); });
document.getElementById("dedit").addEventListener("click",function(){
  interacted=true; clearInterval(typing);
  elSt.textContent="Editing changes the text — so it needs a fresh approval. That is the point."; elSt.className="status";
  elD.textContent=DEMO[di%DEMO.length].draft.replace("Thank you","Thanks so much");
});
showDemo(0);
if(!reduced) setInterval(function(){ if(!interacted && !document.hidden){ di++; showDemo(di); } }, 9000);
var cur="usd", bill="annual";
function fmt(n){ return n.toLocaleString(cur==="inr"?"en-IN":"en-US"); }
function renderPrices(){
  document.querySelectorAll(".plan[data-usd], .plan .price[data-usd]").forEach(function(){});
  document.querySelectorAll(".price[data-usd]").forEach(function(el){
    var base=parseFloat(cur==="inr"?el.dataset.inr:el.dataset.usd);
    var val=bill==="monthly"?Math.round(base*1.25):base;
    el.querySelector(".cur").textContent=cur==="inr"?"₹":"$";
    var amt=el.querySelector(".amt");
    if(reduced){ amt.textContent=fmt(val); }
    else amt.animate([{transform:"translateY(8px)",opacity:0},{transform:"none",opacity:1}],{duration:420,easing:"cubic-bezier(.22,1.25,.36,1)"}), amt.textContent=fmt(val);
  });
  document.querySelectorAll(".alt[data-alt-usd]").forEach(function(el){ el.textContent=cur==="inr"?el.dataset.altInr:el.dataset.altUsd; });
  document.querySelectorAll(".terms[data-terms-annual]").forEach(function(el){ el.textContent=bill==="monthly"?el.dataset.termsMonthly:el.dataset.termsAnnual; });
}
document.querySelectorAll("[data-cur]").forEach(function(b){ b.addEventListener("click",function(){
  cur=b.dataset.cur; document.querySelectorAll("[data-cur]").forEach(function(x){x.setAttribute("aria-pressed",x===b)}); renderPrices(); }); });
document.querySelectorAll("[data-bill]").forEach(function(b){ b.addEventListener("click",function(){
  bill=b.dataset.bill; document.querySelectorAll("[data-bill]").forEach(function(x){x.setAttribute("aria-pressed",x===b)}); renderPrices(); }); });
var localPrices=null;
fetch("/api/pricing").then(function(r){return r.json()}).then(function(d){
  if(!d||!d.plans||d.currency==="USD")return;
  localPrices=d; var b=document.getElementById("local-cur");
  b.hidden=false; b.textContent=d.currency+" "+(d.plans[0].annual.symbol||"");
  cur="local"; document.querySelectorAll("[data-cur]").forEach(function(x){x.setAttribute("aria-pressed",x===b)}); renderPrices();
}).catch(function(){});
var _renderPrices=renderPrices;
renderPrices=function(){
  if(cur==="local"&&localPrices){
    document.querySelectorAll(".price[data-usd]").forEach(function(el,i){
      var p=localPrices.plans[i]; if(!p)return;
      var v=bill==="monthly"?p.monthly:p.annual;
      el.querySelector(".cur").textContent=v.symbol;
      el.querySelector(".amt").textContent=v.amount.toLocaleString(v.locale);
    });
    document.querySelectorAll(".alt[data-alt-usd]").forEach(function(el){el.textContent=localPrices.tax_note;});
    document.querySelectorAll(".terms[data-terms-annual]").forEach(function(el){el.textContent=bill==="monthly"?el.dataset.termsMonthly:el.dataset.termsAnnual;});
    return;
  }
  _renderPrices();
};
document.querySelectorAll("[data-copy]").forEach(function(b){ b.addEventListener("click",function(){
  var done=function(){ b.textContent="Copied ✓"; setTimeout(function(){b.textContent="Copy"},1600); };
  if(navigator.clipboard) navigator.clipboard.writeText(b.dataset.copy).then(done,done); else done();
}); });
if(!reduced && matchMedia("(pointer:fine)").matches) document.querySelectorAll(".magnetic").forEach(function(el){
  el.addEventListener("pointermove",function(e){ var r=el.getBoundingClientRect();
    el.style.transform="translate("+((e.clientX-r.left-r.width/2)*.06)+"px,"+((e.clientY-r.top-r.height/2)*.14-2)+"px)"; });
  el.addEventListener("pointerleave",function(){ el.style.transform=""; });
});
</script></body></html>`;
}
