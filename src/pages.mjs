// Docs HTML + OpenAPI shape. The dashboard itself lives in dashboard.mjs
// (re-exported here so existing imports keep working); its public page shows
// DEMO data only — real client data stays behind bearer-auth MCP.
import { APP_NAME, APP_TAGLINE, VERSION } from "./config.mjs";
export { dashboardHtml, demoDashboardHtml } from "./dashboard.mjs";
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const shell = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)} — ${esc(APP_NAME)}</title>
<style>:root{color-scheme:light dark}body{font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;max-width:880px;margin:2rem auto;padding:0 1rem;line-height:1.5}
code{background:rgb(127 127 127/.15);padding:.1rem .3rem;border-radius:4px;overflow-wrap:anywhere}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid rgb(127 127 127/.35);padding:.4rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}
.muted{opacity:.72}.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
:focus-visible{outline:2px solid currentColor;outline-offset:2px}</style></head>
<body><a href="#main">Skip to content</a><header><h1>${esc(APP_NAME)}</h1><p class="muted">${esc(APP_TAGLINE)} v${esc(VERSION)}</p></header><main id="main">${body}</main>
<footer><p class="muted">Not affiliated with Google. Real client data is only available through the authenticated dashboard and MCP tools.</p></footer></body></html>`;

export function docsHtml(tools) {
  return shell("API docs", `<h2>API / MCP docs</h2>
  <p>Endpoint: <code>POST /mcp</code> (JSON-RPC, bearer token). Approvals: <code>POST /approvals</code> (separate approval bearer, never given to the calling agent). Proposals: agent <code>POST /proposals</code> (MCP bearer, pending only), human <code>POST /proposals/{id}/approve|reject</code> (approval bearer). Disconnect: <code>POST /clients/{id}/disconnect</code> (approval bearer).
  Machine-readable list: <a href="/openapi.json">/openapi.json</a>. Demo: <a href="/demo">/demo</a> ·
  <a href="/dashboard">/dashboard</a> (public sample data) · <a href="/app">/app</a>
  (live read-only dashboard, dashboard-token sign-in) · <a href="/health">/health</a>.</p>
  <p>Every Google write is approval-gated: exact-payload SHA-256, single-use, 15-minute expiry,
  plus reply guardrails. Scheduled posts are approved at queue time, published by cron.</p>
  <div tabindex="0" role="region" aria-label="MCP tools" style="overflow-x:auto"><table><caption>MCP tools</caption><thead><tr><th scope="col">Tool</th><th scope="col">Description</th><th scope="col">Args</th></tr></thead><tbody>
  ${tools.map(t => `<tr><td><code>${esc(t.name)}</code></td><td>${esc(t.description)}</td>
    <td>${esc(Object.keys(t.inputSchema.properties).join(", "))}</td></tr>`).join("")}</tbody></table></div>`);
}
export function openApiJson(tools) {
  return { openapi: "3.1.0", info: { title: APP_NAME, version: VERSION, description: APP_TAGLINE },
    paths: { "/mcp": { post: { summary: "MCP JSON-RPC (initialize, tools/list, tools/call)", security: [{ bearer: [] }] } },
      "/approvals": { post: { summary: "Create exact-payload approval (15 min, single-use); response carries full canonical payload, executed_payload, binding + warnings", security: [{ bearer: [] }] } },
      "/client-bindings": { post: { summary: "Set/clear a client's account/location allowlist (approval bearer; null = legacy unbound)", security: [{ bearer: [] }] } },
      "/health": { get: { summary: "Health" } }, "/demo": { get: { summary: "Demo sample report" } },
      "/dashboard": { get: { summary: "Demo dashboard (sample data; overview, reviews inbox, approval queue, clients, weekly report, onboarding)" } },
      "/app": { get: { summary: "Live read-only dashboard (dashboard-token session cookie; real client data, no writes)" } },
      "/api/session/login": { post: { summary: "Exchange DASHBOARD_BEARER_TOKEN for HttpOnly viewer session cookie (CSRF header + same Origin required)" } },
      "/api/dashboard/bootstrap": { get: { summary: "Dashboard bootstrap: clients (no emails), token alerts, active approvals (session required)" } },
      "/api/dashboard/clients/{id}/overview": { get: { summary: "Live overview: weekly report + profile audit, partial_errors on section failure (session required)" } },
      "/api/dashboard/clients/{id}/reviews": { get: { summary: "Live reviews inbox with drafts, server-side filter/search/pagination (session required)" } },
      "/api/dashboard/clients/{id}/posts": { get: { summary: "Posts operator: scheduled + published merged, filter/sort/search/topic, counts (session required)" } },
      "/api/dashboard/approvals": { get: { summary: "Proposal queue (pending/decided) + active approval count; viewer read-only, deciding needs approval token (session required)" } },
      "/proposals": { post: { summary: "Agent creates a pending proposal (MCP bearer) — NOT an approval", security: [{ bearer: [] }] },
        get: { summary: "List proposals (approval bearer)", security: [{ bearer: [] }] } },
      "/proposals/{id}/approve": { post: { summary: "Human approves proposal (approval bearer): mints hash-bound single-use 15-min approval for exact payload", security: [{ bearer: [] }] } },
      "/proposals/{id}/reject": { post: { summary: "Human rejects proposal (approval bearer)", security: [{ bearer: [] }] } },
      "/clients/{id}/disconnect": { post: { summary: "Disconnect client (approval bearer): revoke grant, delete stored token, mark revoked", security: [{ bearer: [] }] } },
      "/api/dashboard/health": { get: { summary: "Dashboard health: clients, token alerts, active approvals (session required)" } },
      "/api/dashboard/audit": { get: { summary: "Audit log page, keyset pagination (session required)" } },
      "/client-report/": { get: { summary: "White-label client report explainer + fictional sample (real per-client links gated on tenancy, revocation and access audit)" } },
      "/docs": { get: { summary: "HTML docs" } } },
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer" } } },
    "x-mcp-tools": tools };
}
