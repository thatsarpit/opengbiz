// Dashboard + docs HTML. Dashboard is read-only; public page shows DEMO data
// only (real client data stays behind bearer-auth MCP). No WhatsApp anything.
import { APP_NAME, APP_TAGLINE, VERSION } from "./config.mjs";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(APP_NAME)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:880px;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#111}
.card{border:1px solid #ddd;border-radius:12px;padding:1rem;margin:.75rem 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:.75rem}
.big{font-size:1.8rem;font-weight:700}code{background:#f3f3f3;padding:.1rem .3rem;border-radius:4px}table{border-collapse:collapse;width:100%}
td,th{border-bottom:1px solid #ccc;padding:.4rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}.muted{color:#595959}pre{white-space:pre-wrap;overflow-wrap:anywhere}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}:focus-visible{outline:3px solid #005fcc;outline-offset:2px}code{overflow-wrap:anywhere}</style></head>
<body><a href="#main">Skip to content</a><header><h1>${esc(APP_NAME)}</h1><p class="muted">${esc(APP_TAGLINE)} v${esc(VERSION)}</p></header><main id="main">${body}</main>
<footer><p class="muted">Not affiliated with Google. Real client data is only available via bearer-authenticated MCP tools.</p></footer></body></html>`;

export function dashboardHtml({ report, audit, drafts }) {
  const s = report.summary;
  return shell("Dashboard (demo)", `
  <h2>Dashboard — demo café (sample data)</h2>
  <div class="grid">
    <div class="card"><div class="big">${esc(s.averageRating)}<span aria-hidden="true">★</span><span class="sr-only">out of 5 stars</span></div>${esc(s.total)} reviews</div>
    <div class="card"><div class="big">${esc(s.unreplied)}</div>unreplied (${esc(s.lowStarUnreplied)} low-star)</div>
    <div class="card"><div class="big">${esc(audit.score)}/100</div>profile completeness (${esc(audit.grade)})</div>
    <div class="card"><div class="big">${esc(report.new_reviews.count)}</div>new reviews (${esc(report.period_days)}d)</div>
  </div>
  <div class="card"><h3>Weekly report</h3><pre>${esc(report.text)}</pre></div>
  <div class="card"><h3>Profile gaps to fix</h3><ul>${audit.missing.map(m => `<li><b>${esc(m.id)}</b> — ${esc(m.fix)}</li>`).join("") || "<li>None</li>"}</ul></div>
  <div class="card"><h3>Reply drafts awaiting approval (${esc(drafts.count)})</h3>
  ${drafts.drafts.map(d => `<p><b>${esc(d.stars)}★ ${esc(d.reviewer || "customer")}</b> (${esc(d.language)})<br>${esc(d.draft)}</p>`).join("")}
  <p class="muted">Drafts only — a human approves exact text before anything posts.</p></div>`);
}
export function docsHtml(tools) {
  return shell("API docs", `<h2>API / MCP docs</h2>
  <p>Endpoint: <code>POST /mcp</code> (JSON-RPC, bearer token). Approvals: <code>POST /approvals</code> (separate approval bearer, never given to the calling agent).
  Machine-readable list: <a href="/openapi.json">/openapi.json</a>. Demo: <a href="/demo">/demo</a> ·
  <a href="/dashboard">/dashboard</a> · <a href="/health">/health</a>.</p>
  <p>Every Google write is approval-gated: exact-payload SHA-256, single-use, 15-minute expiry,
  plus reply guardrails. Scheduled posts are approved at queue time, published by cron.</p>
  <div tabindex="0" role="region" aria-label="MCP tools" style="overflow-x:auto"><table><caption>MCP tools</caption><thead><tr><th scope="col">Tool</th><th scope="col">Description</th><th scope="col">Args</th></tr></thead><tbody>
  ${tools.map(t => `<tr><td><code>${esc(t.name)}</code></td><td>${esc(t.description)}</td>
    <td>${esc(Object.keys(t.inputSchema.properties).join(", "))}</td></tr>`).join("")}</tbody></table></div>`);
}
export function openApiJson(tools) {
  return { openapi: "3.1.0", info: { title: APP_NAME, version: VERSION, description: APP_TAGLINE },
    paths: { "/mcp": { post: { summary: "MCP JSON-RPC (initialize, tools/list, tools/call)", security: [{ bearer: [] }] } },
      "/approvals": { post: { summary: "Create exact-payload approval (15 min, single-use)", security: [{ bearer: [] }] } },
      "/health": { get: { summary: "Health" } }, "/demo": { get: { summary: "Demo sample report" } },
      "/dashboard": { get: { summary: "Read-only demo dashboard" } }, "/docs": { get: { summary: "HTML docs" } } },
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    "x-mcp-tools": tools };
}
