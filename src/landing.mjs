// Public landing page for GET / — no auth, no JavaScript, no external assets.
// Real client data stays behind /app (dashboard token) and bearer-auth MCP.
import { APP_NAME, APP_TAGLINE, VERSION } from "./config.mjs";

export function landingHtml() {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${APP_NAME} — Google Business Profile management for agents</title>
<meta name="description" content="${APP_TAGLINE} Reviews, posts and reports for every client, approval-gated.">
<meta property="og:title" content="${APP_NAME} — Google Business Profile management for agents">
<meta property="og:description" content="${APP_TAGLINE} Reviews, posts and reports for every client, approval-gated.">
<meta property="og:type" content="website">
<meta name="twitter:card" content="summary">
<meta name="theme-color" content="#09090b">
<style>
:root{color-scheme:light dark;--bg:#fafafa;--fg:#09090b;--muted:#52525b;--card:#fff;--border:#e4e4e7;--accent:#09090b;--accent-fg:#fafafa;--soft:#f4f4f5}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#111113;--border:#27272a;--accent:#fafafa;--accent-fg:#09090b;--soft:#18181b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;line-height:1.55;-webkit-font-smoothing:antialiased}
a{color:inherit}.wrap{max-width:1024px;margin:0 auto;padding:0 20px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 0}
.logo{display:flex;align-items:center;gap:10px;font-weight:700;letter-spacing:-.02em;text-decoration:none}
.mark{width:30px;height:30px;border-radius:8px;background:var(--accent);color:var(--accent-fg);display:grid;place-items:center;font-size:15px}
nav{display:flex;gap:18px;align-items:center;font-size:14px}nav a{color:var(--muted);text-decoration:none;padding:8px 2px}nav a:hover{color:var(--fg)}
.btn{display:inline-flex;align-items:center;justify-content:center;min-height:44px;padding:0 18px;border-radius:10px;border:1px solid var(--border);background:var(--card);font-weight:600;font-size:15px;text-decoration:none}
.btn.primary{background:var(--accent);color:var(--accent-fg);border-color:var(--accent)}
.hero{padding:56px 0 40px;text-align:center}
.badge{display:inline-block;padding:4px 12px;border:1px solid var(--border);border-radius:999px;background:var(--card);color:var(--muted);font-size:13px}
h1{font-size:clamp(34px,6vw,56px);line-height:1.05;letter-spacing:-.035em;margin:20px auto 16px;max-width:760px}
.sub{color:var(--muted);font-size:clamp(16px,2.4vw,19px);max-width:640px;margin:0 auto 28px}
.cta{display:flex;gap:12px;justify-content:center;flex-wrap:wrap}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:14px;padding:24px 0}
.card{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:20px}
.card h2{font-size:16px;margin:0 0 8px;letter-spacing:-.01em}.card p{margin:0;color:var(--muted);font-size:14.5px}
section{padding:28px 0}section>h2{font-size:24px;letter-spacing:-.025em;margin:0 0 8px}
.lede{color:var(--muted);margin:0 0 18px;max-width:680px}
.steps{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:14px}
.step{background:var(--soft);border:1px solid var(--border);border-radius:14px;padding:18px}
.step b{display:block;margin-bottom:6px}.step p{margin:0;color:var(--muted);font-size:14.5px}
pre{background:var(--card);border:1px solid var(--border);border-radius:14px;padding:18px;overflow-x:auto;font-size:13.5px;line-height:1.6}
code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
footer{border-top:1px solid var(--border);margin-top:36px;padding:24px 0 40px;color:var(--muted);font-size:14px;display:flex;gap:16px;flex-wrap:wrap;justify-content:space-between}
footer a{color:var(--muted)}:focus-visible{outline:2px solid currentColor;outline-offset:3px;border-radius:6px}
@media(max-width:560px){nav a:not(.btn){display:none}.hero{padding-top:36px}.cta .btn{flex:1 1 100%}}
</style></head><body><div class="wrap">
<header><a class="logo" href="/"><span class="mark" aria-hidden="true">G</span>${APP_NAME}</a>
<nav aria-label="Primary"><a href="/dashboard">Demo</a><a href="/docs">Docs</a><a href="https://github.com/thatsarpit/opengbiz">GitHub</a><a class="btn primary" href="/app">Open dashboard</a></nav></header>
<main>
<div class="hero"><span class="badge">Free &amp; open source · MIT · v${VERSION}</span>
<h1>Google Business Profiles, managed by your agents. Approved by you.</h1>
<p class="sub">${APP_TAGLINE} Reviews, posts, profile edits and weekly reports for every client — nothing goes live without a human approving the exact payload.</p>
<div class="cta"><a class="btn primary" href="/app">Sign in to dashboard</a><a class="btn" href="/dashboard">View demo (sample data)</a><a class="btn" href="https://github.com/thatsarpit/opengbiz">Star on GitHub</a></div></div>
<div class="grid">
<div class="card"><h2>Reviews inbox</h2><p>Every review across clients in one queue, with drafts, filters and unreplied aging. Replies post only after approval.</p></div>
<div class="card"><h2>Approval queue</h2><p>Agents propose exact writes. A person approves or rejects. Approvals are hash-bound, single-use and expire in 15 minutes.</p></div>
<div class="card"><h2>Posts &amp; scheduling</h2><p>Create, schedule and publish Google posts per location, with validation before anything is queued.</p></div>
<div class="card"><h2>Weekly reports</h2><p>Rating movement, unreplied reviews, post cadence and profile completeness — with concrete next actions.</p></div>
<div class="card"><h2>Agent-native MCP</h2><p>38 MCP tools your AI agents connect to directly, with scoped tokens and OAuth for connector clients.</p></div>
<div class="card"><h2>Runs on Cloudflare</h2><p>One Worker plus D1. No servers to babysit, free-tier friendly, deploy in minutes — Google API approval is the long pole.</p></div>
</div>
<section><h2>How approval works</h2><p class="lede">The agent can read and draft freely. It can never approve its own work.</p>
<div class="steps">
<div class="step"><b>1 · Agent proposes</b><p>The exact reply, post or edit is submitted with full payload visible.</p></div>
<div class="step"><b>2 · Human decides</b><p>Review it in the dashboard, then approve or reject with your separate human-held approval token. No bulk-approve, no surprises.</p></div>
<div class="step"><b>3 · Worker executes once</b><p>The approved payload runs exactly as shown, then the approval is burned.</p></div>
</div></section>
<section><h2>Connect your agent</h2><p class="lede">Point any MCP client at this server. Setup guides for Muse, Codex, Cursor, Claude Code and Executor are in the <a href="/docs">docs</a> and the <a href="https://github.com/thatsarpit/opengbiz">repository</a>.</p>
<pre tabindex="0"><code>POST /mcp
Authorization: Bearer &lt;your MCP token&gt;</code></pre></section>
</main>
<footer><span>${APP_NAME} · Not affiliated with Google. No fake, gated or suppressed reviews.</span>
<span><a href="/gbp/privacy">Privacy</a> · <a href="/docs">Docs</a> · <a href="/health">Health</a> · <a href="https://github.com/thatsarpit/opengbiz">GitHub</a></span></footer>
</div></body></html>`;
}
