// Authenticated read-only dashboard (P0): GET /app + /app.js,
// POST /api/session/login|logout, GET /api/dashboard/*.
//
// Design (plan: opengbiz-dashboard-plan.md §4.1/4.2/4.7 P0):
// - Separate DASHBOARD_BEARER_TOKEN (>=16 chars, must differ from the MCP and
//   approval tokens; enforced, fail-closed 503). It is exchanged once for an
//   HMAC-signed HttpOnly session cookie (8h, scope "viewer"); the token never
//   touches JS storage and neither MCP nor approval token is accepted here.
// - Read-only viewer: no dashboard write endpoints. The approvals view shows
//   the real proposal queue (migration 0006) + active-approval count, but
//   deciding a proposal still requires the human-held approval token via
//   POST /proposals/{id}/approve|reject — the viewer session cannot approve,
//   so a stolen dashboard session cannot publish anything.
// - No mock data, no google_email, no tokens, no raw Google payloads in any
//   response. Empty database -> designed empty states, not sample numbers.
// - Mutations (login/logout only) require x-opengbiz-csrf: 1 + same Origin;
//   cookie is SameSite=Strict. CSP for /app: script-src 'self' (/app.js),
//   connect-src 'self'; the public demo /dashboard CSP is unchanged.
// - Client JS builds DOM with textContent only (no innerHTML anywhere).
import { APP_NAME, APP_TAGLINE, VERSION } from "./config.mjs";
import { DASHBOARD_CSS, esc } from "./dashboard.mjs";
import { PWA_HEAD, PWA_CSS, bottomNavHtml } from "./pwa.mjs";
import { summarizeReviews, compactReview } from "./gbp.mjs";
import { bulkDrafts, TEMPLATE_CATALOG } from "./templates.mjs";
import { listProposals } from "./proposals.mjs";
import { filterReviews, ratingTrend, responseStats, REVIEW_FILTERS, REVIEW_SORTS } from "./insights.mjs";
import { alertQueue, alertPrefsFromQuery } from "./review-alerts.mjs";
import { planAlertDelivery, deliverySummary } from "./alert-delivery.mjs";
import { recipientSummary } from "./alert-recipients.mjs";
import { listReplyStamps, mergeFirstReply } from "./reply-stamps.mjs";
import { POST_LIST_FILTERS, POST_LIST_SORTS } from "./posts-operator.mjs";
import { reviewLinkFromLocation, REVIEW_REQUEST_LANGUAGES } from "./review-request.mjs";
import { tokenAlerts } from "./onboarding.mjs";
import { secretConfigured, timingSafeEqualStr, redactSecrets, isClientId,
  isAccountLocation, isLocationName, createRateLimiter, signState, verifyState,
  clampInt, parseCookies, sessionCookie, clearCookie, csrfOriginOk } from "./security.mjs";

export const SESSION_COOKIE = "opengbiz_session";
export const SESSION_MAX_AGE = 8 * 3600;
const SEC_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "cache-control": "no-store", "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=()" };
export const APP_CSP = "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; " +
  "connect-src 'self'; img-src 'self' data:; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const json = (o, s = 200, extra = {}) => new Response(JSON.stringify(o),
  { status: s, headers: { "content-type": "application/json", ...SEC_HEADERS, ...extra } });
const htmlRes = (body, s = 200) => new Response(body,
  { status: s, headers: { "content-type": "text/html;charset=utf-8", ...SEC_HEADERS,
    "content-security-policy": APP_CSP } });
const apiError = (code, message, status, retryable = false) =>
  json({ error: { code, message, retryable } }, status);
const envelope = (data, partialErrors = [], extra = {}) =>
  json({ data, generated_at: new Date().toISOString(), partial_errors: partialErrors, ...extra });

const limiters = {
  authFail: createRateLimiter({ limit: 30, windowMs: 10 * 60e3 }),
  dashboard: createRateLimiter({ limit: 120, windowMs: 60e3 }),
};
const clientIp = req => req.headers.get("cf-connecting-ip") || "unknown";

export const dashboardConfigured = env => secretConfigured(env.DASHBOARD_BEARER_TOKEN) &&
  env.DASHBOARD_BEARER_TOKEN !== env.MCP_BEARER_TOKEN &&
  env.DASHBOARD_BEARER_TOKEN !== env.APPROVAL_BEARER_TOKEN;

async function tokenVersion(env, deps) {
  // Short HMAC of the current dashboard token: rotating the token revokes
  // every already-minted session (incident response must actually work).
  const key = await crypto.subtle.importKey("raw",
    await deps.deriveBits(env, "gbp-dashboard-token-v1"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(env.DASHBOARD_BEARER_TOKEN || "")));
  return [...sig.slice(0, 12)].map(b => b.toString(16).padStart(2, "0")).join("");
}
async function sessionOf(req, env, deps) {
  const raw = parseCookies(req)[SESSION_COOKIE];
  if (!raw) return null;
  try {
    const s = await verifyState(await deps.deriveBits(env, "gbp-dashboard-session-v1"), raw);
    if (!s || s.scope !== "viewer") return null;
    return timingSafeEqualStr(String(s.tv || ""), await tokenVersion(env, deps)) ? s : null;
  } catch { return null; } // bad encryption key etc: fail closed, generic 401/503 upstream
}
const partial = (section, e) => ({ section, code: e?.code || (e?.status ? `google_${e.status}` : "unavailable"),
  message: redactSecrets(String(e?.message || "unavailable")).slice(0, 300),
  retryable: !!e?.retryable || e?.status === 429 || e?.status >= 500 });
function statusFor(e) {
  if (e?.code === "unknown_client") return 404;
  if (e?.code === "reconnect_required") return 409;
  if (e?.code === "server_misconfigured" || e?.code === "token_decrypt_failed") return 503;
  if (e?.status === 429) return 429;
  if (String(e?.code || "").startsWith("invalid") || e?.code === "missing_location") return 400;
  return 502;
}
const fail = e => apiError(partial("request", e).code, partial("request", e).message,
  statusFor(e), partial("request", e).retryable);

async function readBody(req, maxBytes = 4096) {
  const raw = await req.text();
  if (raw.length > maxBytes) { const e = new Error("body too large"); e.code = "payload_too_large"; throw e; }
  try { return JSON.parse(raw || "{}"); }
  catch { const e = new Error("request body must be valid JSON"); e.code = "invalid_json"; throw e; }
}

// --- D1 reads (zero Google calls, no google_email selected) -----------------
async function clientRows(env) {
  const { results } = await env.DB.prepare(
    "SELECT id,label,created_at,revoked FROM gbp_clients ORDER BY label,id").all();
  return results || [];
}
const publicClient = (deps, env, r) => ({ id: r.id, label: r.label, revoked: !!r.revoked,
  ...deps.tokenStatus(env, r), snapshot: null }); // snapshots are P2; null = not measured, never invented
async function activeApprovals(env) {
  const row = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM gbp_approvals WHERE used=0 AND expires_at>?")
    .bind(new Date().toISOString()).first();
  return Number(row?.n || 0);
}
async function auditPage(env, { clientId = null, cursor = null, limit = 50, tool = null } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT id,client_id,tool,detail,created_at FROM gbp_audit_log
     WHERE (? IS NULL OR client_id=?) AND (? IS NULL OR tool=?) AND (? IS NULL OR id<?)
     ORDER BY id DESC LIMIT ?`)
    .bind(clientId, clientId, tool, tool, cursor, cursor, limit).all();
  const entries = (results || []).map(r => ({ id: r.id, client_id: r.client_id, tool: r.tool,
    detail: redactSecrets(String(r.detail || "")).slice(0, 300), created_at: r.created_at }));
  return { entries, next_cursor: entries.length === limit ? entries[entries.length - 1].id : null };
}
async function requireClient(env, id) {
  if (id === "demo") { const e = new Error("demo data lives on the public /dashboard, never in /app");
    e.code = "invalid_argument"; e.statusOverride = 400; throw e; }
  if (!isClientId(id)) { const e = new Error("client id must be a lowercase slug");
    e.code = "invalid_argument"; throw e; }
  const row = await env.DB.prepare(
    "SELECT id,label,created_at,revoked FROM gbp_clients WHERE id=?").bind(id).first();
  if (!row || row.revoked) { const e = new Error(`unknown/revoked client ${id}`);
    e.code = "unknown_client"; throw e; }
  return row;
}

// --- API handlers ------------------------------------------------------------
async function api(req, env, deps, url) {
  const path = url.pathname;
  const seg = path.split("/").filter(Boolean); // api, dashboard, ...
  if (req.method !== "GET")
    return apiError("method_not_allowed", "dashboard API is read-only in P0 (GET only)", 405);

  if (path === "/api/dashboard/bootstrap" || path === "/api/dashboard/health") {
    const rows = await clientRows(env);
    const clients = rows.map(r => publicClient(deps, env, r));
    const alerts = tokenAlerts(rows.filter(r => !r.revoked)
      .map(r => ({ id: r.id, label: r.label, ...deps.tokenStatus(env, r) })));
    const approvals = await activeApprovals(env).catch(() => null);
    const pendingRows = await listProposals(env, { status: "pending", limit: 200 }).catch(() => null);
    const pendingProposals = pendingRows === null ? null : pendingRows.length;
    if (path.endsWith("/health"))
      return envelope({ ok: true, service: "gbp-api", app: APP_NAME, version: VERSION,
        time: new Date().toISOString(), clients, token_alerts: alerts,
        active_approvals: approvals, pending_proposals: pendingProposals, snapshots_stale: null,
        note: "Open a client for live numbers; weekly report snapshots are stored per client." });
    return envelope({ version: VERSION, app: APP_NAME,
      health: { ok: true, time: new Date().toISOString() },
      clients, token_alerts: alerts, active_approvals: approvals,
      pending_proposals: pendingProposals });
  }
  if (path === "/api/dashboard/approvals") {
    const status = url.searchParams.get("status") || "pending";
    if (!["pending", "approved", "rejected", "expired", "all"].includes(status))
      return apiError("invalid_argument", "status must be pending|approved|rejected|expired|all", 400);
    const [count, recent, proposals, pendingRows] = await Promise.all([
      activeApprovals(env).catch(() => null),
      auditPage(env, { tool: "approval_created", limit: 20 }).catch(() => ({ entries: [] })),
      listProposals(env, { status: status === "all" ? null : status, limit: 100 }).catch(() => null),
      listProposals(env, { status: "pending", limit: 200 }).catch(() => null)]);
    return envelope({ read_only: true, active_approvals: count,
      proposals_available: proposals !== null,
      pending_proposals: pendingRows === null ? null : pendingRows.length,
      proposals: proposals || [], status_filter: status,
      recent_approval_events: recent.entries,
      note: proposals === null
        ? "Proposal queue unavailable: apply migrations/0006_proposals.sql. Active approvals below are real; no queue is invented."
        : "Proposals are agent-drafted exact payloads awaiting a human decision. This viewer cannot " +
          "approve: decide with the human-held approval token via POST /proposals/{id}/approve|reject. " +
          "Approval mints a hash-bound, single-use, 15-minute approval for the identical payload." });
  }
  if (path === "/api/dashboard/audit") {
    const clientId = url.searchParams.get("client_id") || null;
    if (clientId && !isClientId(clientId))
      return apiError("invalid_argument", "client_id must be a lowercase slug", 400);
    const tool = url.searchParams.get("tool") || null;
    if (tool && !/^[a-z0-9_]{1,64}$/.test(tool))
      return apiError("invalid_argument", "tool invalid", 400);
    const limit = clampInt(url.searchParams.get("limit"), 50, 1, 100);
    const cursorRaw = url.searchParams.get("cursor");
    const cursor = cursorRaw === null ? null : clampInt(cursorRaw, 0, 0, Number.MAX_SAFE_INTEGER) || null;
    return envelope(await auditPage(env, { clientId, cursor, limit, tool }));
  }
  if (seg[2] === "clients" && seg[3]) {
    const id = decodeURIComponent(seg[3]);
    let row;
    try { row = await requireClient(env, id); }
    catch (e) { return e.statusOverride ? apiError(e.code, e.message, e.statusOverride) : fail(e); }
    const sub = seg[4] || "";
    if (!sub) { // client detail + live account/location discovery
      const partialErrors = [];
      let accounts = [], locations = [];
      try {
        const raw = await deps.callTool(env, "gbp_list_accounts", { client_id: id });
        accounts = (Array.isArray(raw) ? raw : []).slice(0, 10)
          .map(a => ({ name: a.name, accountName: a.accountName || null }));
      } catch (e) { partialErrors.push(partial("accounts", e)); }
      for (const acct of accounts.slice(0, 5)) {
        try {
          const locs = await deps.callTool(env, "gbp_list_locations",
            { client_id: id, account: acct.name });
          for (const l of (Array.isArray(locs) ? locs : []))
            if (isLocationName(l.name)) { const rl = reviewLinkFromLocation(l);
              locations.push({ name: l.name, title: l.title || l.name,
                account: acct.name, account_location: `${acct.name}/${l.name}`,
                review_url: rl.review_url, review_url_source: rl.source }); }
        } catch (e) { partialErrors.push(partial("locations", e)); }
      }
      return envelope({ client: publicClient(deps, env, row), accounts, locations }, partialErrors);
    }
    if (sub === "overview") {
      const al = url.searchParams.get("account_location") || "";
      const loc = url.searchParams.get("location") || "";
      const days = clampInt(url.searchParams.get("days"), 7, 1, 90);
      if (!isAccountLocation(al))
        return apiError("invalid_argument", "account_location must be accounts/{id}/locations/{id}", 400);
      if (loc && !isLocationName(loc))
        return apiError("invalid_argument", "location must be locations/{id}", 400);
      const account = al.split("/").slice(0, 2).join("/");
      const end = new Date(), start = new Date(end - (days - 1) * 864e5);
      const isoDay = d => d.toISOString().slice(0, 10);
      const [reportR, auditR] = await Promise.allSettled([
        deps.callTool(env, "gbp_weekly_report",
          { client_id: id, account_location: al, location: loc || undefined,
            label: row.label || id, days, start: isoDay(start), end: isoDay(end) }),
        deps.callTool(env, "gbp_profile_audit",
          { client_id: id, account_location: al, location: loc || undefined, account })]);
      const partialErrors = [];
      if (reportR.status === "rejected") partialErrors.push(partial("report", reportR.reason));
      if (auditR.status === "rejected") partialErrors.push(partial("audit", auditR.reason));
      if (reportR.status === "rejected" && auditR.status === "rejected") return fail(reportR.reason);
      const report = reportR.status === "fulfilled" ? reportR.value : null;
      if (loc && report && !report.performance)
        partialErrors.push({ section: "performance", code: "unavailable", retryable: true,
          message: "Google returned no performance series for this period" });
      return envelope({ client: { id: row.id, label: row.label }, report,
        audit: auditR.status === "fulfilled" ? auditR.value : null,
        truncated: !!report?.truncated }, partialErrors);
    }
    if (sub === "reviews") {
      const al = url.searchParams.get("account_location") || "";
      if (!isAccountLocation(al))
        return apiError("invalid_argument", "account_location must be accounts/{id}/locations/{id}", 400);
      const filter = url.searchParams.get("filter") || "all";
      if (!REVIEW_FILTERS.includes(filter))
        return apiError("invalid_argument", `filter must be ${REVIEW_FILTERS.join("|")}`, 400);
      const sort = url.searchParams.get("sort") || "priority";
      if (!REVIEW_SORTS.includes(sort))
        return apiError("invalid_argument", `sort must be ${REVIEW_SORTS.join("|")}`, 400);
      const starParam = name => { const v = url.searchParams.get(name);
        if (v === null) return null;
        const n = Number(v);
        return Number.isFinite(n) && n >= 1 && n <= 5 ? Math.trunc(n) : undefined; };
      const minStars = starParam("min_stars"), maxStars = starParam("max_stars");
      if (minStars === undefined || maxStars === undefined)
        return apiError("invalid_argument", "min_stars/max_stars must be 1-5", 400);
      const q = (url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 120);
      const offset = clampInt(url.searchParams.get("offset"), 0, 0, 100000);
      const limit = clampInt(url.searchParams.get("limit"), 20, 1, 50);
      try {
        // Binding enforced exactly as on MCP targeted reads (lockdown [] or
        // another location -> refused before any Google call), and audited.
        await deps.enforceClientBinding(env, id, [al]);
        await deps.audit?.(env, id, "dashboard_reviews_read", al);
        const c = await deps.clientFor(env, id);
        const all = await c.listReviews(al);
        const summary = summarizeReviews(all);
        const compact = mergeFirstReply(all.map(compactReview),
          await listReplyStamps(env, { clientId: id, accountLocation: al }));
        const rows = filterReviews(compact, { filter, q, sort, minStars, maxStars });
        const voice = await deps.savedVoice(env, id);
        const drafts = bulkDrafts(all, voice, { limit: 50 });
        const draftById = new Map(drafts.drafts.map(d => [d.review_id, d]));
        const page = rows.slice(offset, offset + limit)
          .map(r => ({ ...r, draft: draftById.get(r.review_id) || null }));
        return envelope({ summary, total_matching: rows.length, offset, limit,
          filter, sort, unreplied_count: summary.unreplied,
          low_star_unreplied: summary.lowStarUnreplied,
          trend: ratingTrend(compact, { sampleCapped: !!all.truncated }),
          response: responseStats(compact, { sampleCapped: !!all.truncated }),
          alerts: (() => { const ap = alertPrefsFromQuery(url.searchParams).prefs;
            return { ...alertQueue(compact, ap, { sampleCapped: !!all.truncated }),
              delivery: deliverySummary(planAlertDelivery(compact,
                { alertPrefs: ap, sampleCapped: !!all.truncated })),
              // No recipient registry is stored yet (draft migration 0015
              // unapplied, no sender): summary over zero records, labelled.
              recipients: recipientSummary([]) }; })(),
          templates: { catalog: TEMPLATE_CATALOG, voice,
            note: "Read-only: reply templates + saved client voice. Drafts still need exact-text human approval." },
          next_offset: offset + limit < rows.length ? offset + limit : null,
          truncated: !!all.truncated, reviews: page,
          drafts: { count: drafts.count, total_unreplied: drafts.total_unreplied } },
          [], { truncated: !!all.truncated });
      } catch (e) { return fail(e); }
    }
    if (sub === "onboarding") {
      const al = url.searchParams.get("account_location") || undefined;
      const account = url.searchParams.get("account") || undefined;
      if (al && !isAccountLocation(al))
        return apiError("invalid_argument", "account_location invalid", 400);
      try { return envelope(await deps.callTool(env, "gbp_onboarding_status",
        { client_id: id, account_location: al, account })); }
      catch (e) { return fail(e); }
    }
    if (sub === "scheduled-posts") {
      const status = url.searchParams.get("status") || undefined;
      try { return envelope(await deps.callTool(env, "gbp_list_scheduled_posts",
        { client_id: id, status })); }
      catch (e) { return fail(e); }
    }
    if (sub === "posts") {
      const al = url.searchParams.get("account_location") || "";
      if (!isAccountLocation(al))
        return apiError("invalid_argument", "account_location must be accounts/{id}/locations/{id}", 400);
      const filter = url.searchParams.get("filter") || "all";
      if (!POST_LIST_FILTERS.includes(filter))
        return apiError("invalid_argument", `filter must be ${POST_LIST_FILTERS.join("|")}`, 400);
      const sort = url.searchParams.get("sort") || "operator";
      if (!POST_LIST_SORTS.includes(sort))
        return apiError("invalid_argument", `sort must be ${POST_LIST_SORTS.join("|")}`, 400);
      const topic = url.searchParams.get("topic_type") || undefined;
      if (topic && !["STANDARD", "EVENT", "OFFER", "ALERT"].includes(topic.toUpperCase()))
        return apiError("invalid_argument", "topic_type must be STANDARD|EVENT|OFFER|ALERT", 400);
      try {
        await deps.enforceClientBinding(env, id, [al]);
        await deps.audit?.(env, id, "dashboard_posts_read", al);
        return envelope(await deps.callTool(env, "gbp_posts_operator",
          { client_id: id, account_location: al, filter, sort,
            topic_type: topic, q: (url.searchParams.get("q") || "").slice(0, 120),
            limit: clampInt(url.searchParams.get("limit"), 50, 1, 100),
            offset: clampInt(url.searchParams.get("offset"), 0, 0, 100000) }));
      } catch (e) { return fail(e); }
    }
    if (sub === "review-request") {
      const al = url.searchParams.get("account_location") || "";
      if (!isAccountLocation(al))
        return apiError("invalid_argument", "account_location must be accounts/{id}/locations/{id}", 400);
      const language = url.searchParams.get("language") || "en";
      if (!REVIEW_REQUEST_LANGUAGES.includes(language))
        return apiError("invalid_argument", `language must be ${REVIEW_REQUEST_LANGUAGES.join("|")}`, 400);
      try {
        await deps.enforceClientBinding(env, id, [al]);
        await deps.audit?.(env, id, "dashboard_review_request_read", al);
        return envelope(await deps.callTool(env, "gbp_review_request_kit",
          { client_id: id, account_location: al, language }));
      } catch (e) { return fail(e); }
    }
  }
  return apiError("not_found", "unknown dashboard endpoint", 404);
}

// --- Live app shell + login (SSR skeleton; data loads from /api/dashboard/*) -
const SECTIONS = [["overview", "Overview"], ["reviews", "Reviews"], ["review-request", "Review requests"], ["approvals", "Approvals"],
  ["clients", "Clients"], ["report", "Weekly report"], ["templates", "Templates & voice"],
  ["onboarding", "Onboarding"], ["scheduled", "Posts"],
  ["settings", "Settings"], ["health", "Health"], ["audit", "Audit log"]];
const skeleton = n => `<div class="grid kpis" aria-hidden="true">${'<div class="skeleton"></div>'.repeat(n)}</div>`;
function shell(title, main) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(title)} — ${esc(APP_NAME)}</title>${PWA_HEAD}<style>${DASHBOARD_CSS}${PWA_CSS}</style></head>
<body><a class="skip" href="#main">Skip to content</a>${main}
<script src="/app.js" defer></script><script src="/pwa.js" defer></script></body></html>`;
}
export function loginHtml() {
  return shell("Sign in", `<main id="main" style="max-width:26rem;margin:8vh auto;padding:0 1rem">
  <div class="brand" style="margin-bottom:1.25rem"><span class="logo" aria-hidden="true">OG</span>
    <span>${esc(APP_NAME)}<small>Live dashboard · read-only</small></span></div>
  <div class="card">
    <h1 style="font-size:1.25rem;letter-spacing:-.02em;margin:.25rem 0 .5rem">Sign in</h1>
    <p class="muted small">Enter the dashboard token (<code>DASHBOARD_BEARER_TOKEN</code>). It is
    exchanged for an 8-hour HttpOnly session cookie and never stored in this browser.
    The MCP and approval tokens do not work here.</p>
    <form id="login-form" method="post" action="/api/session/login">
      <label for="login-token" style="font-weight:600;font-size:.9rem">Dashboard token</label>
      <input class="input" id="login-token" name="token" type="password" required
        autocomplete="current-password" style="width:100%;margin:.4rem 0 .9rem">
      <button type="submit" class="btn" id="login-btn" style="width:100%;justify-content:center">Open live dashboard</button>
      <p class="small" id="login-error" role="alert" hidden></p>
    </form>
    <p class="muted small" style="margin-bottom:0">Just looking? The public
    <a href="/dashboard">demo dashboard</a> shows sample data, clearly labelled.</p>
  </div></main>`);
}
export function liveAppHtml() {
  const nav = SECTIONS.map(([id, label]) =>
    `<a href="#${id}">${label}${id === "approvals"
      ? ' <span class="badge badge-amber count" data-pending-count>–</span>' : ""}</a>`).join("");
  const section = (id, title, desc, body) => `<section id="${id}" aria-labelledby="${id}-h">
    <div class="section-head"><h2 id="${id}-h" tabindex="-1">${title}</h2><p>${desc}</p></div>
    <div data-body="${id}" aria-busy="true">${body}</div></section>`;
  return shell("Live dashboard", `<div class="layout">
  <aside class="sidebar">
    <div class="brand"><span class="logo" aria-hidden="true">OG</span>
      <span>${esc(APP_NAME)}<small>Google Business Profile, approval-gated</small></span></div>
    <nav class="nav" aria-label="Dashboard sections">${nav}</nav>
    <div class="side-foot"><span>v${esc(VERSION)} · live, read-only</span>
      <span><a href="/dashboard">Public demo</a> · <a href="/docs">API / MCP docs</a></span>
      <span>Not affiliated with Google.</span></div>
  </aside>
  <main id="main">
    <div class="topbar"><h1>Dashboard</h1><span class="badge badge-green">Live</span>
      <span class="badge badge-outline">Read-only</span><span class="spacer"></span>
      <button type="button" class="btn btn-outline btn-sm" id="palette-btn" aria-haspopup="dialog">Search <kbd>Ctrl K</kbd></button>
      <button type="button" class="btn btn-outline btn-sm" id="refresh-btn">Refresh</button>
      <button type="button" class="btn btn-outline btn-sm" id="theme-toggle" aria-pressed="false">Dark mode</button>
      <button type="button" class="btn btn-ghost btn-sm" id="logout-btn">Sign out</button>
      <p class="sub">Real connected-client data. Nothing here writes to Google — replies and posts
      still need exact-payload human approval. <span id="updated" role="status"></span>
      <span class="badge badge-amber" id="stale-pill" hidden>May be out of date — refresh</span></p>
    </div>
    <div class="toolbar">
      <label for="client-select" style="font-weight:600;font-size:.9rem">Client</label>
      <select class="input" id="client-select"><option value="">Loading clients…</option></select>
      <label for="location-select" style="font-weight:600;font-size:.9rem">Location</label>
      <select class="input" id="location-select"><option value="">Select a client first</option></select>
    </div>
    <p class="sr-only" id="live" role="status" aria-live="polite"></p>
    ${section("overview", "Overview", "Rating, unreplied reviews, profile completeness — live from Google", skeleton(5))}
    ${section("reviews", "Reviews inbox", "Drafts are suggestions; a human approves exact text before anything posts",
      `<div class="toolbar" role="group" aria-label="Filter reviews">
        ${[["all", "All"], ["unreplied", "Unreplied"], ["low", "Low-star first"], ["replied", "Replied"]]
          .map(([v, l], i) => `<button type="button" class="btn btn-outline btn-sm" data-filter="${v}" aria-pressed="${i === 0}">${l}</button>`).join("")}
        <label class="sr-only" for="review-search">Search reviews</label>
        <input class="input" id="review-search" type="search" placeholder="Search reviewer or text…" autocomplete="off">
        <label class="sr-only" for="review-sort">Sort reviews</label>
        <select class="input" id="review-sort">
          <option value="priority">Sort: low-star unreplied first</option>
          <option value="newest">Sort: newest</option>
          <option value="oldest">Sort: oldest</option>
          <option value="stars_desc">Sort: highest stars</option>
          <option value="stars_asc">Sort: lowest stars</option>
        </select>
        <span class="muted small" id="reviews-shown" role="status"></span></div>
       <div class="toolbar" role="group" aria-label="Bulk actions">
        <strong class="small">Bulk actions</strong>
        <button type="button" class="btn btn-outline btn-sm" id="bulk-select-all">Select shown</button>
        <button type="button" class="btn btn-outline btn-sm" id="bulk-copy">Copy selected drafts</button>
        <button type="button" class="btn btn-outline btn-sm" id="bulk-csv">Export CSV</button>
        <button type="button" class="btn btn-outline btn-sm" id="bulk-json">Export JSON</button>
        <span class="muted small" id="bulk-count" role="status">0 selected · tags, assignee and notes are this browser only until tenant accounts ship</span></div>
       <div data-reviews-list aria-busy="true">${skeleton(3)}</div>`)}
    ${section("review-request", "Review requests", "One Google review link, same honest ask for every customer — no gating, no incentives, nothing sent for you", skeleton(1))}
    ${section("approvals", "Approval queue", "Agent proposals awaiting a human decision — approve/reject with the approval token, not from this viewer",
      `<div class="toolbar" role="group" aria-label="Proposal status">
        ${[["pending", "Pending"], ["approved", "Approved"], ["rejected", "Rejected"], ["expired", "Expired"], ["all", "All"]]
          .map(([v, l], i) => `<button type="button" class="btn btn-outline btn-sm" data-approval-status="${v}" aria-pressed="${i === 0}">${l}</button>`).join("")}
       </div><div data-approvals-list aria-busy="true">${skeleton(1)}</div>`)}
    ${section("clients", "Clients", "Every connected business; ratings load per client; weekly snapshots stored per report", skeleton(1))}
    ${section("report", "Weekly report", "7-day summary · copy it anywhere — delivery is up to you", skeleton(2))}
    ${section("templates", "Templates & voice", "Custom reply templates, tone, language and auto-draft rules — drafts only, human approval still gates posting", skeleton(1))}
    ${section("onboarding", "Onboarding", "Connection checklist for the selected client", skeleton(1))}
    ${section("scheduled", "Posts", "Scheduled queue + published Google posts, grouped by date — read-only, writes stay approval-gated",
      `<div class="toolbar" role="group" aria-label="Filter posts">
        <label class="sr-only" for="post-filter">Filter posts</label>
        <select class="input" id="post-filter">
          <option value="all">All posts</option><option value="scheduled">Scheduled</option>
          <option value="published">Published</option><option value="due">Due</option>
          <option value="failed">Failed</option><option value="live">Live</option>
        </select>
        <label class="sr-only" for="post-topic">Topic type</label>
        <select class="input" id="post-topic">
          <option value="">Any topic</option><option value="STANDARD">Standard</option>
          <option value="EVENT">Event</option><option value="OFFER">Offer</option><option value="ALERT">Alert</option>
        </select>
        <label class="sr-only" for="post-search">Search posts</label>
        <input class="input" id="post-search" type="search" placeholder="Search posts…" autocomplete="off">
        <label class="sr-only" for="post-sort">Sort posts</label>
        <select class="input" id="post-sort">
          <option value="operator">Sort: operator</option><option value="publish_asc">Sort: publish soonest</option>
          <option value="publish_desc">Sort: publish latest</option><option value="newest">Sort: newest</option>
          <option value="oldest">Sort: oldest</option>
        </select>
        <span class="muted small" id="posts-shown" role="status"></span></div>
       <div data-posts-list aria-busy="true">${skeleton(2)}</div>`)}
    ${section("settings", "Settings", "Theme, density, defaults, notifications and branding — saved in this browser only until tenant accounts ship", skeleton(1))}
    ${section("health", "Health", "Worker, token expiry alerts and active approvals", skeleton(2))}
    ${section("audit", "Audit log", "Recent tool activity (redacted, newest first)", skeleton(1))}
    <footer>${esc(APP_NAME)} — ${esc(APP_TAGLINE)} Every reply, post and profile edit is approved
    by a person before it goes live. Not affiliated with Google.</footer>
  </main></div>
  ${bottomNavHtml()}
  <div class="palette-backdrop" id="palette" hidden>
    <div class="palette" role="dialog" aria-modal="true" aria-label="Search dashboard">
      <label class="sr-only" for="palette-input">Search sections and clients</label>
      <input id="palette-input" type="search" placeholder="Go to section or client…" autocomplete="off"
        role="combobox" aria-expanded="true" aria-autocomplete="list" aria-controls="palette-list" aria-activedescendant="">
      <ul id="palette-list" role="listbox" aria-label="Results"></ul>
    </div>
  </div>
  <div class="toasts" id="toasts"></div>`);
}

export const APP_JS = `// OpenGBiz live dashboard client. Same-origin fetch only; session is an
// HttpOnly cookie, so no token ever reaches this script or storage (theme
// preference aside). All API data is rendered via textContent/createElement.
(function () {
"use strict";
var root = document.documentElement;
function store(v) { try { if (v) localStorage.setItem("opengbiz-theme", v);
  else return localStorage.getItem("opengbiz-theme"); } catch (e) { return null; } }
var saved = store();
if (saved === "dark" || saved === "light") root.setAttribute("data-theme", saved);
function isDark() { var t = root.getAttribute("data-theme");
  return t ? t === "dark" : !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches); }
var toggle = document.getElementById("theme-toggle");
function syncToggle() { if (toggle) { toggle.setAttribute("aria-pressed", String(isDark()));
  toggle.textContent = isDark() ? "Light mode" : "Dark mode"; } }
if (toggle) toggle.addEventListener("click", function () {
  var next = isDark() ? "light" : "dark"; root.setAttribute("data-theme", next); store(next); syncToggle(); });
syncToggle();

function h(tag, cls, text) { var el = document.createElement(tag);
  if (cls) el.className = cls; if (text !== undefined && text !== null) el.textContent = String(text);
  return el; }
function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
var live = document.getElementById("live");
function announce(msg) { if (live) live.textContent = msg; }
function toast(msg, isError) {
  var box = document.getElementById("toasts"); if (!box) { announce(msg); return; }
  var el = h("div", "toast" + (isError ? " toast-error" : ""), msg);
  el.setAttribute("role", isError ? "alert" : "status");
  box.appendChild(el);
  setTimeout(function () { el.remove(); }, 4200);
  announce(msg);
}
function fmt(n) { return Number(n || 0).toLocaleString("en-IN"); }
function relTime(iso) { var t = Date.parse(iso || ""); if (!isFinite(t)) return "";
  var d = Math.floor((Date.now() - t) / 864e5);
  return d <= 0 ? "today" : d === 1 ? "1 day ago" : d < 30 ? d + " days ago" : Math.floor(d / 30) + " mo ago"; }
function stars(n) { var s = Math.max(0, Math.min(5, Math.round(Number(n) || 0)));
  var el = h("span", "stars"); el.setAttribute("role", "img");
  el.setAttribute("aria-label", s + " out of 5 stars");
  var inner = h("span", null, "★★★★★".slice(0, s) + "☆☆☆☆☆".slice(0, 5 - s));
  inner.setAttribute("aria-hidden", "true"); el.appendChild(inner); return el; }
function pill(text, kind) { return h("span", "badge badge-" + (kind || "secondary"), text); }
function emptyCard(text) { return h("div", "card empty", text); }
function errorCard(message, retry) {
  var box = h("div", "error-banner"); box.setAttribute("role", "alert");
  box.appendChild(h("span", null, message));
  if (retry) { var b = h("button", "btn btn-outline btn-sm", "Retry"); b.type = "button";
    b.addEventListener("click", retry); box.appendChild(b); }
  return box;
}
function partialNote(errors) {
  if (!errors || !errors.length) return null;
  var box = h("div", "banner"); box.setAttribute("role", "note");
  box.appendChild(h("strong", null, "Partly unavailable"));
  box.appendChild(h("span", null, errors.map(function (e) {
    return e.section + ": " + e.message; }).join(" · ") +
    " — shown sections are live; missing ones are marked unavailable, never zero-filled."));
  return box;
}
async function api(path) {
  var r = await fetch(path, { headers: { accept: "application/json" }, credentials: "same-origin" });
  var j = null; try { j = await r.json(); } catch (e) { /* handled below */ }
  if (r.status === 401) { window.location.reload(); throw new Error("Session expired — sign in again."); }
  if (!r.ok) throw new Error((j && j.error && j.error.message) || ("Request failed (" + r.status + ")"));
  return j;
}
async function post(path, body) {
  var r = await fetch(path, { method: "POST", credentials: "same-origin",
    headers: { "content-type": "application/json", "x-opengbiz-csrf": "1" },
    body: JSON.stringify(body || {}) });
  var j = null; try { j = await r.json(); } catch (e) { /* handled below */ }
  if (!r.ok) throw new Error((j && j.error && j.error.message) || ("Request failed (" + r.status + ")"));
  return j;
}

// --- Login page -------------------------------------------------------------
var loginForm = document.getElementById("login-form");
if (loginForm) {
  loginForm.addEventListener("submit", async function (ev) {
    ev.preventDefault();
    var btn = document.getElementById("login-btn"), err = document.getElementById("login-error");
    var token = document.getElementById("login-token").value;
    btn.disabled = true; err.hidden = true;
    try { await post("/api/session/login", { token: token }); window.location.assign("/app"); }
    catch (e) { err.textContent = e.message; err.hidden = false; btn.disabled = false; }
  });
  return;
}

// --- Live app ---------------------------------------------------------------
var state = { clients: [], clientId: "", locations: [], location: null,
  filter: "all", q: "", sort: "priority", loadedAt: 0, overview: null,
  reviews: [], selected: {}, report: null };
// --- Local customisation (this browser only until tenant accounts ship) ---
function lsGet(key, fallback) { try { var v = localStorage.getItem(key);
  return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; } }
function lsSet(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; } }
var prefs = Object.assign({ theme: "system", density: "comfortable", accent: "neutral",
  default_filter: "all", default_sort: "priority", tone: "warm", language: "auto",
  brand_name: "", signoff: "", notify_new_review: true, notify_low_star: true,
  notify_weekly_report: true, notify_channel: "email", alert_digest: true,
  alert_quiet_start_hour: 22, alert_quiet_end_hour: 8,
  alert_tz_offset_minutes: 330, alert_urgent_bypasses_quiet: false },
  lsGet("opengbiz-prefs", {}));
var reviewMeta = lsGet("opengbiz-review-meta", {});
var customTemplates = lsGet("opengbiz-templates", []);
var draftRules = lsGet("opengbiz-draft-rules", []);
function savePrefs() { lsSet("opengbiz-prefs", prefs); applyPrefs(); }
function applyPrefs() {
  root.setAttribute("data-density", prefs.density);
  root.setAttribute("data-accent", prefs.accent);
  if (prefs.theme === "dark" || prefs.theme === "light") { root.setAttribute("data-theme", prefs.theme); store(prefs.theme); }
  state.filter = prefs.default_filter; state.sort = prefs.default_sort;
  var sortEl = document.getElementById("review-sort"); if (sortEl) sortEl.value = state.sort;
  document.querySelectorAll("[data-filter]").forEach(function (b) {
    b.setAttribute("aria-pressed", String(b.getAttribute("data-filter") === state.filter)); });
  syncToggle();
}
function metaFor(id) { return reviewMeta[id] || { tags: [], assignee: "", note: "", status: "open" }; }
function download(name, text, type) {
  var blob = new Blob([text], { type: type || "text/plain" });
  var a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
}
function csvCell(v) { var s = String(v === null || v === undefined ? "" : v);
  if (/^[=+\\-@\\t\\r]/.test(s)) s = "'" + s;
  return /[",\\n\\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function selectedReviews() { return state.reviews.filter(function (r) { return state.selected[r.review_id]; }); }
function updateBulkCount() { var el = document.getElementById("bulk-count");
  if (el) el.textContent = selectedReviews().length + " selected · tags, assignee and notes are this browser only until tenant accounts ship"; }
function exportReviews(format) {
  var rows = selectedReviews().length ? selectedReviews() : state.reviews;
  if (!rows.length) { toast("No reviews loaded to export.", true); return; }
  if (format === "csv") {
    var head = ["review_id","reviewer","stars","created_at","replied","comment","reply","tags","assignee","status","note"];
    var lines = [head.join(",")].concat(rows.map(function (r) { var m = metaFor(r.review_id);
      return [r.review_id, r.reviewer, r.stars, r.created_at, r.replied ? "yes" : "no", r.comment,
        r.reply, (m.tags || []).join(";"), m.assignee, m.status, m.note].map(csvCell).join(","); }));
    download("opengbiz-reviews.csv", lines.join("\\r\\n") + "\\r\\n", "text/csv");
  } else download("opengbiz-reviews.json", JSON.stringify({ exported_at: new Date().toISOString(),
    client: state.clientId, reviews: rows.map(function (r) {
      return Object.assign({}, r, { workflow: metaFor(r.review_id) }); }) }, null, 2), "application/json");
  toast("Exported " + rows.length + " reviews.");
}
var body = function (id) { return document.querySelector('[data-body="' + id + '"]'); };
function setBusy(id, busy) { var el = body(id); if (el) el.setAttribute("aria-busy", String(busy)); }
function markUpdated() { state.loadedAt = Date.now();
  var u = document.getElementById("updated");
  if (u) u.textContent = "Updated " + new Date(state.loadedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + ".";
  var pillEl = document.getElementById("stale-pill"); if (pillEl) pillEl.hidden = true; }
setInterval(function () { var pillEl = document.getElementById("stale-pill");
  if (pillEl && state.loadedAt && Date.now() - state.loadedAt > 10 * 60e3) pillEl.hidden = false; }, 30000);

function kpi(label, value, hint) { var card = h("div", "card kpi");
  card.appendChild(h("div", "label", label)); card.appendChild(h("div", "value", value));
  if (hint) { var hintEl = h("div", "hint");
    if (typeof hint === "string") hintEl.textContent = hint; else hintEl.appendChild(hint);
    card.appendChild(hintEl); }
  return card; }
function delta(cur, prev) { if (!prev) return "this period";
  var pct = Math.round(((Number(cur) - Number(prev)) / Number(prev)) * 100);
  return (pct > 0 ? "+" : "") + pct + "% vs prev. period"; }

function renderClients(data) {
  var el = body("clients"); clear(el); setBusy("clients", false);
  if (!data.clients.length) { el.appendChild(emptyCard(
    "No clients connected yet. Mint a signed connect link (POST /connect-link, approval token) and send it to the business.")); return; }
  var wrap = h("div", "card table-wrap"); wrap.tabIndex = 0;
  wrap.setAttribute("role", "region"); wrap.setAttribute("aria-label", "Clients table");
  var table = h("table"), cap = h("caption", "sr-only", "Connected clients and their status");
  table.appendChild(cap);
  var thead = h("thead"), htr = h("tr");
  ["Business", "Status", "Token", "Rating / unreplied"].forEach(function (t, colIdx) {
    var th = h("th"); th.scope = "col";
    if (colIdx < 2) {
      var btn = h("button", "sort", t + " ↕"); btn.type = "button";
      btn.setAttribute("aria-label", "Sort clients by " + t);
      btn.addEventListener("click", function () {
        var dir = th.getAttribute("aria-sort") === "ascending" ? -1 : 1;
        htr.querySelectorAll("th").forEach(function (x) { x.removeAttribute("aria-sort"); });
        th.setAttribute("aria-sort", dir === 1 ? "ascending" : "descending");
        var rows = Array.prototype.slice.call(tbody.querySelectorAll("tr"));
        rows.sort(function (a, b) {
          return dir * a.children[colIdx].textContent.trim()
            .localeCompare(b.children[colIdx].textContent.trim()); });
        rows.forEach(function (r) { tbody.appendChild(r); });
        announce("Clients sorted by " + t + ".");
      });
      th.appendChild(btn);
    } else th.textContent = t;
    htr.appendChild(th); });
  thead.appendChild(htr); table.appendChild(thead);
  var tbody = h("tbody");
  data.clients.forEach(function (c) {
    var tr = h("tr"), td1 = h("td");
    td1.appendChild(h("strong", null, c.label || c.id));
    td1.appendChild(h("br")); td1.appendChild(h("code", null, c.id)); tr.appendChild(td1);
    var td2 = h("td"); td2.appendChild(c.revoked ? pill("Revoked", "red")
      : c.token_warning && /reconnect_soon/.test(c.token_warning) ? pill("Token expiring", "amber")
      : pill("Connected", "green")); tr.appendChild(td2);
    tr.appendChild(h("td", null, c.app_status === "testing"
      ? "Testing app" + (c.hours_until_expiry !== null && c.hours_until_expiry !== undefined
          ? " · expires in ~" + c.hours_until_expiry + "h" : "")
      : "Production"));
    tr.appendChild(h("td", "muted", "Open client for live numbers"));
    tbody.appendChild(tr);
  });
  table.appendChild(tbody); wrap.appendChild(table); el.appendChild(wrap);
}
function renderHealth(data) {
  var el = body("health"); clear(el); setBusy("health", false);
  var grid = h("div", "grid kpis");
  grid.appendChild(kpi("Worker", data.ok ? "OK" : "Down", "v" + data.version + " · " + relTime(data.time)));
  grid.appendChild(kpi("Clients", fmt(data.clients.length),
    fmt(data.clients.filter(function (c) { return !c.revoked; }).length) + " connected"));
  grid.appendChild(kpi("Active approvals", data.active_approvals === null ? "—" : fmt(data.active_approvals),
    "single-use, 15-min expiry"));
  grid.appendChild(kpi("Token alerts", fmt(data.token_alerts.length),
    data.token_alerts.length ? "see below" : "none"));
  el.appendChild(grid);
  if (data.token_alerts.length) {
    var card = h("div", "card"); card.style.marginTop = "1rem";
    card.appendChild(h("h3", null, "Token alerts")).style.cssText = "margin-top:0;font-size:.95rem";
    var ul = h("ul", "checks");
    data.token_alerts.forEach(function (a) { var li = h("li");
      li.appendChild(h("strong", null, a.label || a.client_id));
      li.appendChild(document.createTextNode(" — " + a.action)); ul.appendChild(li); });
    card.appendChild(ul); el.appendChild(card);
  }
  if (data.note) { var p = h("p", "muted small", data.note); el.appendChild(p); }
}
function renderApprovals(data) {
  var el = document.querySelector("[data-approvals-list]") || body("approvals");
  clear(el); el.setAttribute("aria-busy", "false"); setBusy("approvals", false);
  document.querySelectorAll("[data-pending-count]").forEach(function (n) {
    n.textContent = data.pending_proposals === null || data.pending_proposals === undefined
      ? "–" : String(data.pending_proposals); });
  var banner = h("div", "banner");
  banner.appendChild(h("strong", null, "Read-only viewer"));
  banner.appendChild(h("span", null, data.note)); el.appendChild(banner);
  var grid = h("div", "grid kpis");
  grid.appendChild(kpi("Pending proposals",
    data.pending_proposals === null || data.pending_proposals === undefined
      ? "Unavailable" : fmt(data.pending_proposals), "awaiting a human decision"));
  grid.appendChild(kpi("Active approvals", data.active_approvals === null ? "Unavailable" : fmt(data.active_approvals),
    "minted, unused, unexpired (15-min)"));
  el.appendChild(grid);
  var proposals = data.proposals || [];
  if (!data.proposals_available) {
    var un = h("div", "card empty", "Proposal queue unavailable — apply migration 0006_proposals.sql, then agent proposals will appear here.");
    un.style.marginTop = "1rem"; el.appendChild(un);
  } else if (!proposals.length) {
    var empty = h("div", "card empty", "No proposals with this status. Agents create them with gbp_propose_write or POST /proposals.");
    empty.style.marginTop = "1rem"; el.appendChild(empty);
  } else {
    proposals.forEach(function (p) {
      var card = h("article", "card queue-item"); card.style.marginTop = "1rem";
      var head = h("div", "review-head");
      head.appendChild(pill(p.status, p.status === "pending" ? "amber"
        : p.status === "approved" ? "green" : p.status === "rejected" ? "red" : "secondary"));
      head.appendChild(h("code", null, p.tool));
      head.appendChild(h("strong", null, p.client_id));
      head.appendChild(h("span", "spacer"));
      head.appendChild(h("span", "muted small",
        "proposed " + (relTime(p.created_at) || p.created_at || "") +
        (p.status === "pending" ? " · expires " + (p.expires_at || "") : "")));
      card.appendChild(head);
      card.appendChild(h("p", "comment", p.preview || "(no preview)"));
      var details = h("details", "payload");
      details.appendChild(h("summary", null, "Exact payload (what approval would authorise)"));
      details.appendChild(h("pre", null, JSON.stringify(p.payload, null, 2)));
      card.appendChild(details);
      if (p.status === "pending") {
        var row = h("div", "row");
        var copyBtn = h("button", "btn btn-outline btn-sm", "Copy approve command");
        copyBtn.type = "button";
        copyBtn.addEventListener("click", function () {
          copyText("POST " + window.location.origin + "/proposals/" + p.id +
            "/approve with the human-held approval token in the Authorization header", copyBtn); });
        row.appendChild(copyBtn);
        row.appendChild(h("span", "muted small",
          "Decide with the human-held approval token — this viewer cannot approve."));
        card.appendChild(row);
      }
      el.appendChild(card);
    });
  }
  var card2 = h("div", "card"); card2.style.marginTop = "1rem";
  var title = h("h3", null, "Recent approval events"); title.style.cssText = "margin-top:0;font-size:.95rem";
  card2.appendChild(title);
  if (!data.recent_approval_events.length)
    card2.appendChild(h("p", "muted small", "No approvals created yet."));
  else { var ul = h("ul", "checks");
    data.recent_approval_events.forEach(function (e) {
      ul.appendChild(h("li", null, (e.client_id || "—") + " · " + e.detail + " · " + relTime(e.created_at))); });
    card2.appendChild(ul); }
  el.appendChild(card2);
}
function renderAudit(data) {
  var el = body("audit"); clear(el); setBusy("audit", false);
  if (!data.entries.length) { el.appendChild(emptyCard("No audit entries yet.")); return; }
  var wrap = h("div", "card table-wrap"); wrap.tabIndex = 0;
  wrap.setAttribute("role", "region"); wrap.setAttribute("aria-label", "Audit log table");
  var table = h("table"); table.appendChild(h("caption", "sr-only", "Recent audit log entries"));
  var thead = h("thead"), htr = h("tr");
  ["When", "Client", "Tool", "Detail"].forEach(function (t) {
    var th = h("th", null, t); th.scope = "col"; htr.appendChild(th); });
  thead.appendChild(htr); table.appendChild(thead);
  var tbody = h("tbody");
  data.entries.forEach(function (e) { var tr = h("tr");
    tr.appendChild(h("td", null, relTime(e.created_at) || e.created_at || ""));
    tr.appendChild(h("td", null, e.client_id || "—"));
    var td = h("td"); td.appendChild(h("code", null, e.tool || "")); tr.appendChild(td);
    tr.appendChild(h("td", null, e.detail || "")); tbody.appendChild(tr); });
  table.appendChild(tbody); wrap.appendChild(table); el.appendChild(wrap);
  if (data.next_cursor) { var more = h("button", "btn btn-outline", "Load more audit entries");
    more.type = "button"; more.style.marginTop = "1rem";
    more.addEventListener("click", async function () {
      more.disabled = true;
      try { var r = await api("/api/dashboard/audit?limit=50&cursor=" + encodeURIComponent(data.next_cursor));
        r.data.entries.forEach(function (e) { var tr = h("tr");
          tr.appendChild(h("td", null, relTime(e.created_at) || e.created_at || ""));
          tr.appendChild(h("td", null, e.client_id || "—"));
          var td = h("td"); td.appendChild(h("code", null, e.tool || "")); tr.appendChild(td);
          tr.appendChild(h("td", null, e.detail || "")); tbody.appendChild(tr); });
        data.next_cursor = r.data.next_cursor;
        if (!data.next_cursor) more.remove(); else more.disabled = false;
      } catch (e) { toast("Audit load failed: " + e.message, true); more.disabled = false; } });
    el.appendChild(more); }
}
function needClient(id, what) { var el = body(id); clear(el); setBusy(id, false);
  el.appendChild(emptyCard(state.clients.length
    ? "Select a client and location above to load " + what + "."
    : "No clients connected yet — connect a business first, then " + what + " will load here.")); }

function renderOverview(res) {
  var el = body("overview"); clear(el); setBusy("overview", false);
  var note = partialNote(res.partial_errors); if (note) el.appendChild(note);
  var report = res.data.report, audit = res.data.audit, s = (report && report.summary) || {};
  var grid = h("div", "grid kpis");
  var ratingHint = h("span"); ratingHint.appendChild(stars(s.averageRating));
  ratingHint.appendChild(document.createTextNode(" · " + fmt(s.total) + " reviews" +
    (res.data.truncated ? " (capped scan)" : "")));
  grid.appendChild(report ? kpi("Average rating", s.total ? String(s.averageRating) : "—", ratingHint)
    : kpi("Average rating", "Unavailable", "report failed — retry"));
  grid.appendChild(report ? kpi("Unreplied reviews", fmt(s.unreplied),
    fmt(s.lowStarUnreplied) + " low-star (1–3★) need a reply first")
    : kpi("Unreplied reviews", "Unavailable", "report failed — retry"));
  grid.appendChild(audit ? kpi("Profile completeness", audit.score + "/100",
    (audit.grade || "") + " · " + (audit.missing || []).length + " gaps to fix")
    : kpi("Profile completeness", "Unavailable", "audit failed — not a zero score"));
  grid.appendChild(report ? kpi("New reviews", fmt(report.new_reviews && report.new_reviews.count),
    "avg " + ((report.new_reviews && report.new_reviews.averageRating) || "—") + "★ this period")
    : kpi("New reviews", "Unavailable", "report failed — retry"));
  var perf = report && report.performance && report.performance.metrics;
  var prev = report && report.performance && report.performance.previous_week;
  grid.appendChild(perf ? kpi("Impressions", fmt(perf.impressions), delta(perf.impressions, prev && prev.impressions))
    : kpi("Impressions", "Unavailable", "performance data not returned for this period"));
  el.appendChild(grid);
  if (audit && audit.missing && audit.missing.length) {
    var card = h("div", "card"); card.style.marginTop = "1rem";
    var t = h("h3", null, "Profile completeness gaps"); t.style.cssText = "margin-top:0;font-size:.95rem";
    card.appendChild(t);
    var barRow = h("div", "row"); barRow.style.marginBottom = ".75rem";
    var bar = h("span", "bar"); bar.setAttribute("role", "progressbar");
    bar.setAttribute("aria-label", "Profile completeness score");
    bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", "100");
    bar.setAttribute("aria-valuenow", String(Math.max(0, Math.min(100, audit.score))));
    var fill = h("i"); fill.style.width = Math.max(0, Math.min(100, audit.score)) + "%";
    bar.appendChild(fill); barRow.appendChild(bar);
    barRow.appendChild(h("strong", null, audit.score + "/100")); card.appendChild(barRow);
    var ul = h("ul", "checks");
    audit.missing.forEach(function (m) { var li = h("li");
      li.appendChild(h("code", null, m.id));
      li.appendChild(document.createTextNode(" — " + m.fix)); ul.appendChild(li); });
    card.appendChild(ul); el.appendChild(card);
  } else if (audit) {
    var ok = h("div", "card"); ok.style.marginTop = "1rem";
    ok.appendChild(h("p", "muted small", "No profile gaps found. Profile looks complete."));
    el.appendChild(ok);
  }
  if (audit && audit.completeness) {
    var comp = audit.completeness;
    var cCard = h("div", "card"); cCard.style.marginTop = "1rem";
    var cTitle = h("h3", null, "Profile completeness " +
      (comp.score === null ? "(not enough fetched data)" : comp.score + "/100") +
      " · " + comp.coverage + "% of fields judged");
    cTitle.style.cssText = "margin-top:0;font-size:.95rem"; cCard.appendChild(cTitle);
    var cUl = h("ul", "checks");
    comp.fields.forEach(function (f) { var li = h("li");
      li.appendChild(pill(f.state, f.state === "present" ? "green"
        : f.state === "missing" ? "red" : "secondary"));
      li.appendChild(document.createTextNode(" " + f.label +
        (f.detail ? " — " + f.detail : "") +
        (f.state === "unknown" ? " (not fetched, excluded from score)" : "")));
      cUl.appendChild(li); });
    cCard.appendChild(cUl);
    cCard.appendChild(h("p", "muted small", comp.note));
    el.appendChild(cCard);
  }
  renderReport(res);
}
function renderReport(res) {
  var el = body("report"); clear(el); setBusy("report", false);
  var report = res.data.report; state.report = report;
  if (!report) { el.appendChild(errorCard("Weekly report unavailable for this client.", loadClientData)); return; }
  var perf = report.performance && report.performance.metrics;
  var prev = report.performance && report.performance.previous_week;
  if (perf) { var grid = h("div", "grid kpis"); grid.style.marginBottom = "1rem";
    [["Impressions", "impressions"], ["Call clicks", "call_clicks"],
     ["Direction requests", "direction_requests"], ["Website clicks", "website_clicks"]]
     .forEach(function (pair) { grid.appendChild(kpi(pair[0], fmt(perf[pair[1]]),
       delta(perf[pair[1]], prev && prev[pair[1]]))); });
    el.appendChild(grid);
  } else el.appendChild(partialNote([{ section: "performance",
    message: "Google returned no performance series for this period" }]));
  var cols = h("div", "grid");
  cols.style.gridTemplateColumns = "repeat(auto-fit,minmax(16rem,1fr))";
  var card = h("div", "card"), head = h("div", "row");
  head.style.justifyContent = "space-between"; head.style.marginBottom = ".625rem";
  var t = h("h3", null, "Report text"); t.style.cssText = "margin:0;font-size:.95rem";
  head.appendChild(t);
  var copyBtn = h("button", "btn btn-outline btn-sm", "Copy report"); copyBtn.type = "button";
  copyBtn.addEventListener("click", function () { copyText(report.text || "", copyBtn); });
  head.appendChild(copyBtn);
  var dlBtn = h("button", "btn btn-outline btn-sm", "Export JSON"); dlBtn.type = "button";
  dlBtn.addEventListener("click", function () {
    download("opengbiz-report.json", JSON.stringify(report, null, 2), "application/json"); });
  head.appendChild(dlBtn);
  var printBtn = h("button", "btn btn-outline btn-sm", "Print / PDF"); printBtn.type = "button";
  printBtn.addEventListener("click", function () { window.print(); });
  head.appendChild(printBtn); card.appendChild(head);
  card.appendChild(h("pre", null, report.text || "")); cols.appendChild(card);
  var kw = h("div", "card"), kt = h("h3", null, "Top searches");
  kt.style.cssText = "margin-top:0;font-size:.95rem"; kw.appendChild(kt);
  var keywords = report.keywords || [];
  if (!keywords.length) kw.appendChild(h("p", "muted small", "No keyword data for this period."));
  else { var max = Math.max.apply(null, keywords.map(function (k) { return k.impressions || 0; }).concat([1]));
    var dist = h("div", "dist");
    keywords.slice(0, 6).forEach(function (k) { var row = h("div", "dist-row");
      var name = h("span", null, k.keyword); name.style.minWidth = "9rem"; row.appendChild(name);
      var bar = h("span", "bar"); bar.setAttribute("aria-hidden", "true");
      var fill = h("i"); fill.style.width = Math.round(((k.impressions || 0) / max) * 100) + "%";
      bar.appendChild(fill); row.appendChild(bar);
      row.appendChild(h("span", null, k.impressions === null || k.impressions === undefined
        ? "below threshold" : fmt(k.impressions)));
      dist.appendChild(row); });
    kw.appendChild(dist); }
  cols.appendChild(kw); el.appendChild(cols);
  var asOf = h("p", "muted small", "Generated " + (report.generated_at || "") +
    " · " + report.period_days + "-day period" + (res.data.truncated ? " · review scan capped, totals cover fetched reviews" : ""));
  el.appendChild(asOf);
}
function copyText(text, btn) {
  function done() { var old = btn.textContent; btn.textContent = "Copied";
    toast("Copied to clipboard."); setTimeout(function () { btn.textContent = old; }, 1600); }
  if (navigator.clipboard && navigator.clipboard.writeText)
    navigator.clipboard.writeText(text).then(done, function () { announce("Copy failed; select the text manually."); });
  else announce("Copy not available in this browser; select the text manually.");
}
function sparkline(buckets) {
  var pts = buckets.map(function (b, i) { return { x: i, y: b.average_rating }; })
    .filter(function (p) { return p.y !== null && p.y !== undefined; });
  var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "spark"); svg.setAttribute("viewBox", "0 0 100 36");
  svg.setAttribute("preserveAspectRatio", "none"); svg.setAttribute("role", "img");
  var label = pts.length
    ? "Rating trend: " + buckets.map(function (b) {
        return b.count + " reviews" + (b.average_rating ? ", avg " + b.average_rating : ""); }).join("; ")
    : "Rating trend: no reviews in window";
  svg.setAttribute("aria-label", label);
  if (pts.length) {
    var maxX = Math.max(1, buckets.length - 1);
    var coords = pts.map(function (p) {
      return (p.x / maxX * 96 + 2).toFixed(1) + "," + (34 - (p.y / 5) * 30).toFixed(1); });
    if (pts.length > 1) {
      var line = document.createElementNS("http://www.w3.org/2000/svg", "polyline");
      line.setAttribute("points", coords.join(" ")); svg.appendChild(line);
    }
    coords.forEach(function (c) {
      var xy = c.split(",");
      var dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", xy[0]); dot.setAttribute("cy", xy[1]); dot.setAttribute("r", "1.8");
      svg.appendChild(dot);
    });
  }
  return svg;
}
function trendCard(data) {
  var card = h("div", "card"); card.style.marginBottom = "1rem";
  var head = h("div", "row"); head.style.justifyContent = "space-between";
  var t = h("h3", null, "Rating trend (" + data.trend.bucket_days + "-day buckets)");
  t.style.cssText = "margin:0;font-size:.95rem"; head.appendChild(t);
  head.appendChild(pill(fmt(data.unreplied_count) + " unreplied",
    data.unreplied_count ? "amber" : "green"));
  if (data.low_star_unreplied) head.appendChild(pill(fmt(data.low_star_unreplied) + " low-star", "red"));
  card.appendChild(head);
  card.appendChild(sparkline(data.trend.buckets));
  var meta = h("div", "trend-meta");
  meta.appendChild(h("span", null, data.trend.note));
  if (data.templates && data.templates.voice)
    meta.appendChild(h("span", null, "Reply voice: " + data.templates.voice.tone + " · " +
      data.templates.voice.language + " (templates read-only)"));
  card.appendChild(meta);
  return card;
}

function fmtHours(hv) {
  if (hv === null || hv === undefined) return "not measured";
  if (hv < 1) return Math.round(hv * 60) + " min";
  if (hv < 48) return hv + " h";
  return (Math.round(hv / 24 * 10) / 10) + " days";
}
function responseCard(data) {
  var r = data.response; if (!r) return null;
  var card = h("div", "card"); card.style.marginBottom = "1rem";
  var head = h("div", "row"); head.style.justifyContent = "space-between";
  var t = h("h3", null, "Reply speed & ageing");
  t.style.cssText = "margin:0;font-size:.95rem"; head.appendChild(t);
  if (r.low_star_unreplied_over_72h)
    head.appendChild(pill(fmt(r.low_star_unreplied_over_72h) + " low-star waiting 3+ days", "red"));
  card.appendChild(head);
  var line = r.measured_replies
    ? "Median reply " + fmtHours(r.median_response_hours) + " · 90% within " +
      fmtHours(r.p90_response_hours) + " · " + r.replied_within_24h_pct +
      "% answered in 24 h (" + fmt(r.measured_replies) + " measured replies" +
      (r.unmeasured_replies ? ", " + fmt(r.unmeasured_replies) + " unmeasured" : "") +
      ", all fetched reviews)"
    : "No measurable replies yet — reply timestamps missing or none sent.";
  card.appendChild(h("p", null, line));
  var a = r.ageing || {};
  var ageing = "Waiting: " + fmt(a.under_24h || 0) + " under a day · " +
    fmt(a.d1_3 || 0) + " at 1–3 days · " + fmt(a.d3_7 || 0) + " at 3–7 days · " +
    fmt(a.over_7d || 0) + " at 7+ days" +
    (a.unknown_age ? " · " + fmt(a.unknown_age) + " unknown age" : "") +
    (r.oldest_unreplied_hours !== null && r.oldest_unreplied_hours !== undefined
      ? " · oldest waiting " + fmtHours(r.oldest_unreplied_hours) : "");
  card.appendChild(h("p", "muted small", ageing));
  card.appendChild(h("p", "muted small", r.note));
  return card;
}
function alertCard(data) {
  var a = data.alerts; if (!a || !a.counts) return null;
  var c = a.counts;
  if (!c.urgent && !c.prompt && !c.digest && !c.suppressed) return null;
  var card = h("div", "card"); card.style.marginBottom = "1rem";
  var head = h("div", "row"); head.style.justifyContent = "space-between";
  var t = h("h3", null, "Alert queue"); t.style.cssText = "margin:0;font-size:.95rem";
  head.appendChild(t);
  if (c.urgent) head.appendChild(pill(fmt(c.urgent) + " urgent", "red"));
  card.appendChild(head);
  card.appendChild(h("p", null,
    fmt(c.urgent) + " urgent · " + fmt(c.prompt) + " same-day · " + fmt(c.digest) +
    " digest" + (c.overdue ? " · " + fmt(c.overdue) + " past reply target" : "") +
    (c.deferred ? " · " + fmt(c.deferred) + " held by quiet hours" : "") +
    (c.suppressed ? " · " + fmt(c.suppressed) + " muted by your alert settings" : "")));
  if (a.burst && a.burst.burst) card.appendChild(h("p", null,
    "Unusual review burst: " + fmt(a.burst.low_star_in_window) + " low-star in " +
    fmt(a.burst.window_hours) + "h — human review advised; a burst alone does not prove reviews are fake."));
  var top = (a.queue || [])[0];
  if (top) card.appendChild(h("p", "muted small",
    "Next in queue: " + top.tier + (top.stars ? " · " + top.stars + "★" : "") +
    (top.age_hours !== null && top.age_hours !== undefined ? " · waiting " + fmtHours(top.age_hours) : "") +
    (a.truncated ? " · queue truncated" : "")));
  var dv = a.delivery && a.delivery.counts;
  if (dv) card.appendChild(h("p", "muted small",
    "Delivery plan (preview, no dedupe state yet): " + fmt(dv.send_now) +
    " would send now · " + fmt(dv.digest) + " in the daily digest" +
    (dv.capped_and_batched ? " (" + fmt(dv.capped_and_batched) + " capped into digest)" : "") +
    (dv.deferred ? " · " + fmt(dv.deferred) + " deferred" : "") + "."));
  if (a.recipients) card.appendChild(h("p", "muted small",
    "Alert recipients: registry not stored yet (counts unknown) — " +
    "only verified recipients may receive alerts, and no sender is live yet."));
  card.appendChild(h("p", "muted small",
    "1–2★ and serious allegations are urgent, 3★ same-day, 4–5★ digest" +
    (a.sample_capped ? " (fetched reviews only, scan capped)" : "") +
    ". Your Settings alert toggles and quiet hours shape this queue. Classification only — OpenGBiz does not send alerts yet; this is the order a sender would use."));
  return card;
}
function renderReviews(res) {
  var list = document.querySelector("[data-reviews-list]");
  clear(list); list.setAttribute("aria-busy", "false"); setBusy("reviews", false);
  var data = res.data;
  if (!state._appending) state.reviews = data.reviews.slice();
  else state.reviews = state.reviews.concat(data.reviews);
  var shown = document.getElementById("reviews-shown");
  if (shown) shown.textContent = data.reviews.length + " of " + data.total_matching + " matching reviews" +
    (data.truncated ? " · scan capped" : "");
  if (data.trend && data.trend.buckets) list.appendChild(trendCard(data));
  var ac = alertCard(data); if (ac) list.appendChild(ac);
  var rc = responseCard(data); if (rc) list.appendChild(rc);
  if (!data.reviews.length) { list.appendChild(emptyCard(state.q || state.filter !== "all"
    ? "No reviews match this filter." : "No reviews yet for this location.")); return; }
  data.reviews.forEach(function (r) {
    var card = h("article", "card review"); card.style.marginBottom = "1rem";
    var head = h("div", "review-head");
    var pick = h("input"); pick.type = "checkbox"; pick.checked = !!state.selected[r.review_id];
    pick.setAttribute("aria-label", "Select review by " + (r.reviewer || "customer"));
    pick.addEventListener("change", function () { state.selected[r.review_id] = pick.checked; updateBulkCount(); });
    head.appendChild(pick);
    head.appendChild(h("span", "avatar", (r.reviewer || "?").trim().charAt(0).toUpperCase() || "?"))
      .setAttribute("aria-hidden", "true");
    head.appendChild(h("span", "who", r.reviewer || "Customer"));
    head.appendChild(stars(r.stars));
    head.appendChild(r.replied ? pill("Replied", "green")
      : (r.stars || 9) <= 3 ? pill("Needs reply · low-star", "red") : pill("Needs reply", "amber"));
    head.appendChild(h("span", "spacer"));
    var time = h("time", null, relTime(r.created_at));
    if (r.created_at) time.dateTime = r.created_at; head.appendChild(time);
    card.appendChild(head);
    card.appendChild(h("p", "comment", r.comment || "(no comment)"));
    if (r.comment_truncated) card.appendChild(h("p", "muted small",
      "Comment truncated at 500 characters — read the full review on Google before approving a reply."));
    if (r.reply) { var rep = h("div", "reply");
      rep.appendChild(h("strong", null, "Your reply: "));
      rep.appendChild(document.createTextNode(r.reply)); card.appendChild(rep); }
    if (r.draft && !r.replied) {
      var draft = h("div", "draft"), labelId = "draft-" + r.review_id;
      var label = h("label", null, "Draft reply (" + r.draft.language + ") — suggestion only, approval happens outside this view");
      label.htmlFor = labelId; draft.appendChild(label);
      var ta = h("textarea"); ta.id = labelId; ta.rows = 2; ta.value = r.draft.draft;
      draft.appendChild(ta);
      var row = h("div", "row"); row.style.marginTop = ".5rem";
      var copyBtn = h("button", "btn btn-outline btn-sm", "Copy draft"); copyBtn.type = "button";
      copyBtn.addEventListener("click", function () { copyText(ta.value, copyBtn); });
      row.appendChild(copyBtn);
      if (r.draft.low_star) row.appendChild(pill("1–3★ · always human-approved", "amber"));
      draft.appendChild(row); card.appendChild(draft);
    }
    var meta = metaFor(r.review_id);
    var metaRow = h("div", "row");
    (meta.tags || []).forEach(function (t) { metaRow.appendChild(pill("#" + t, "blue")); });
    if (meta.assignee) metaRow.appendChild(pill("@" + meta.assignee, "secondary"));
    metaRow.appendChild(pill(meta.status || "open", meta.status === "resolved" ? "green" : "outline"));
    var editBtn = h("button", "btn btn-ghost btn-sm", "Tags / assign / note"); editBtn.type = "button";
    editBtn.addEventListener("click", function () {
      var tags = window.prompt("Tags (comma separated)", (meta.tags || []).join(", "));
      if (tags === null) return;
      var assignee = window.prompt("Assignee", meta.assignee || ""); if (assignee === null) return;
      var note = window.prompt("Internal note (this browser only)", meta.note || ""); if (note === null) return;
      var status = window.prompt("Status: open, in_progress, waiting_customer, resolved", meta.status || "open");
      if (status === null) return;
      reviewMeta[r.review_id] = { tags: tags.split(",").map(function (t) { return t.trim().toLowerCase(); }).filter(Boolean).slice(0, 8),
        assignee: assignee.trim().slice(0, 60), note: note.trim().slice(0, 500),
        status: ["open","in_progress","waiting_customer","resolved"].indexOf(status) > -1 ? status : "open" };
      lsSet("opengbiz-review-meta", reviewMeta); toast("Saved in this browser."); loadReviews(0, false);
    });
    metaRow.appendChild(editBtn); card.appendChild(metaRow);
    if (meta.note) card.appendChild(h("p", "muted small", "Note: " + meta.note));
    list.appendChild(card);
  });
  if (data.next_offset !== null && data.next_offset !== undefined) {
    var more = h("button", "btn btn-outline", "Load more reviews"); more.type = "button";
    more.addEventListener("click", function () { loadReviews(data.next_offset, true); });
    list.appendChild(more);
  }
}
function renderOnboarding(data) {
  var el = body("onboarding"); clear(el); setBusy("onboarding", false);
  var card = h("div", "card"), steps = data.steps || [];
  var done = steps.filter(function (s) { return s.done; }).length;
  var row = h("div", "row"); row.style.marginBottom = "1rem";
  var bar = h("span", "bar"); bar.setAttribute("role", "progressbar");
  bar.setAttribute("aria-label", "Onboarding progress");
  bar.setAttribute("aria-valuemin", "0"); bar.setAttribute("aria-valuemax", String(steps.length));
  bar.setAttribute("aria-valuenow", String(done));
  var fill = h("i"); fill.style.width = (steps.length ? Math.round(done / steps.length * 100) : 0) + "%";
  bar.appendChild(fill); row.appendChild(bar);
  row.appendChild(data.ready ? pill("Ready", "green") : pill("In progress · " + (data.progress || ""), "blue"));
  card.appendChild(row);
  var ol = h("ol", "steps");
  steps.forEach(function (s) { var li = h("li");
    var icon = h("span", "step-icon" + (s.done ? " done" : ""), s.done ? "✓" : "·");
    icon.setAttribute("aria-hidden", "true"); li.appendChild(icon);
    var span = h("span"); span.appendChild(h("strong", null, s.label));
    span.appendChild(h("span", "sr-only", s.done ? " (done)" : " (not done)"));
    if (!s.done && s.next) { span.appendChild(h("br"));
      span.appendChild(h("span", "muted small", s.next)); }
    li.appendChild(span); ol.appendChild(li); });
  card.appendChild(ol);
  if (data.next_step) { var p = h("p", "small");
    p.appendChild(h("strong", null, "Next step: "));
    p.appendChild(document.createTextNode(data.next_step)); card.appendChild(p); }
  el.appendChild(card);
}
function renderPosts(data) {
  var el = document.querySelector("[data-posts-list]") || body("scheduled");
  clear(el); el.setAttribute("aria-busy", "false"); setBusy("scheduled", false);
  var posts = data.posts || [], counts = data.counts || {};
  var shown = document.getElementById("posts-shown");
  if (shown) shown.textContent = posts.length + " of " + (data.total_matching || 0) + " posts" +
    (data.sample_capped ? " · scan capped" : "");
  var grid = h("div", "grid kpis"); grid.style.marginBottom = "1rem";
  grid.appendChild(kpi("Total", fmt(counts.total || 0), data.note || "fetched rows only"));
  grid.appendChild(kpi("Scheduled", fmt(counts.scheduled || 0), fmt(counts.due || 0) + " due"));
  grid.appendChild(kpi("Published", fmt(counts.published || 0), "from Google"));
  grid.appendChild(kpi("Failed", fmt((counts.by_status || {}).failed || 0), "needs attention"));
  el.appendChild(grid);
  if (!posts.length) { el.appendChild(emptyCard("No posts match. Schedule one via MCP proposal + human approval.")); return; }
  var lastDay = "";
  posts.forEach(function (post) {
    var when = post.publish_at || post.published_at || post.created_at || "";
    var day = when ? when.slice(0, 10) : "No date";
    if (day !== lastDay) { lastDay = day;
      var dh = h("h3", null, day); dh.style.cssText = "margin:1rem 0 .5rem;font-size:.95rem"; el.appendChild(dh); }
    var card = h("article", "card queue-item"); card.style.marginBottom = ".75rem";
    var head = h("div", "review-head");
    head.appendChild(pill(post.status || "unknown",
      ["live", "published"].indexOf(post.status) > -1 ? "green"
      : post.status === "failed" || post.status === "rejected" ? "red" : "amber"));
    if (post.topic_type) head.appendChild(pill(post.topic_type, "blue"));
    head.appendChild(pill(post.source || "post", "outline"));
    if (post.due) head.appendChild(pill("Due", "red"));
    head.appendChild(h("span", "spacer"));
    head.appendChild(h("span", "muted small", when ? relTime(when) + " · " + when.slice(0, 16).replace("T", " ") : ""));
    card.appendChild(head);
    card.appendChild(h("p", "comment", post.summary || "(no summary)"));
    var meta = h("div", "row");
    if (post.call_to_action && post.call_to_action.action_type)
      meta.appendChild(pill("CTA: " + post.call_to_action.action_type, "secondary"));
    if (post.media_count) meta.appendChild(pill(fmt(post.media_count) + " media", "secondary"));
    if (post.has_event) meta.appendChild(pill("Event", "secondary"));
    if (post.has_offer) meta.appendChild(pill("Offer", "secondary"));
    if (post.search_url) { var a = h("a", null, "View on Google"); a.href = post.search_url;
      a.target = "_blank"; a.rel = "noopener noreferrer"; meta.appendChild(a); }
    if (meta.childNodes.length) card.appendChild(meta);
    if (post.result_preview) card.appendChild(h("p", "muted small", "Result: " + post.result_preview));
    el.appendChild(card);
  });
  if (data.next_offset !== null && data.next_offset !== undefined) {
    var more = h("button", "btn btn-outline", "Load more posts"); more.type = "button";
    more.addEventListener("click", function () { loadPosts(data.next_offset); });
    el.appendChild(more); }
}
async function loadPosts(offset) {
  if (!state.clientId || !state.location) return;
  var filter = document.getElementById("post-filter"), topic = document.getElementById("post-topic"),
    search = document.getElementById("post-search"), sort = document.getElementById("post-sort");
  var qs = "?account_location=" + encodeURIComponent(state.location.account_location) +
    "&filter=" + encodeURIComponent(filter ? filter.value : "all") +
    "&sort=" + encodeURIComponent(sort ? sort.value : "operator") +
    "&offset=" + (offset || 0) + "&limit=50" +
    (topic && topic.value ? "&topic_type=" + encodeURIComponent(topic.value) : "") +
    (search && search.value.trim() ? "&q=" + encodeURIComponent(search.value.trim()) : "");
  try { var r = await api("/api/dashboard/clients/" + encodeURIComponent(state.clientId) + "/posts" + qs);
    renderPosts(r.data); }
  catch (e) { var el = document.querySelector("[data-posts-list]") || body("scheduled");
    clear(el); setBusy("scheduled", false);
    el.appendChild(errorCard("Posts unavailable: " + e.message, function () { loadPosts(0); })); }
}

function renderReviewRequest(data) {
  var el = body("review-request"); if (!el) return; clear(el); setBusy("review-request", false);
  var card = h("div", "card");
  if (!data.review_url) {
    card.appendChild(h("p", null, "No review link yet for this location."));
    card.appendChild(h("p", "muted small", data.reason || "Google has not populated review metadata for this profile."));
    el.appendChild(card); return;
  }
  card.appendChild(h("p", "muted small", "Source: " + (data.source === "google_new_review_uri"
    ? "Google-issued link (metadata.newReviewUri)" : "built from Place ID (writereview)")
    + " · ask every customer the same way; never filter by sentiment or offer anything for a review."));
  var linkRow = h("div", "row");
  var a = h("a", null, data.review_url); a.href = data.review_url;
  a.target = "_blank"; a.rel = "noopener noreferrer"; linkRow.appendChild(a);
  var copyBtn = h("button", "btn btn-outline btn-sm", "Copy link"); copyBtn.type = "button";
  copyBtn.addEventListener("click", function () { copyText(data.review_url, copyBtn); });
  linkRow.appendChild(copyBtn); card.appendChild(linkRow);
  card.appendChild(h("p", "comment", data.message || ""));
  var row = h("div", "row");
  var msgBtn = h("button", "btn btn-outline btn-sm", "Copy message"); msgBtn.type = "button";
  msgBtn.addEventListener("click", function () { copyText(data.message || "", msgBtn); });
  row.appendChild(msgBtn);
  [["WhatsApp", data.share && data.share.whatsapp_url], ["SMS", data.share && data.share.sms_url],
   ["Email", data.share && data.share.mailto_url]].forEach(function (pair) {
    if (!pair[1]) return;
    var link = h("a", "btn btn-outline btn-sm", "Share via " + pair[0]); link.href = pair[1];
    if (pair[0] === "WhatsApp") { link.target = "_blank"; link.rel = "noopener noreferrer"; }
    row.appendChild(link);
  });
  var langSel = selectOf([["en", "English"], ["hinglish", "Hinglish"], ["hi", "Hindi"]], data.language || "en");
  langSel.setAttribute("aria-label", "Review request language");
  langSel.addEventListener("change", function () { loadReviewRequest(langSel.value); });
  row.appendChild(langSel); card.appendChild(row);
  card.appendChild(h("p", "muted small",
    "QR: print a QR of this link for the counter/receipt (payload is the link itself; " +
    "Google's profile UI also offers one). Sharing log below is this browser only until tenant accounts ship."));
  var log = lsGet("opengbiz-review-request-log", []);
  var mine = log.filter(function (e) { return e.client_id === state.clientId &&
    e.account_location === data.account_location; });
  var logRow = h("div", "row");
  logRow.appendChild(h("span", "muted small", mine.length
    ? "Shared " + mine.length + " time(s) from this browser · last " + mine[mine.length - 1].at.slice(0, 10)
    : "Not shared from this browser yet."));
  var markBtn = h("button", "btn btn-ghost btn-sm", "Mark shared"); markBtn.type = "button";
  markBtn.addEventListener("click", function () {
    log.push({ client_id: state.clientId, account_location: data.account_location,
      language: data.language || "en", at: new Date().toISOString() });
    lsSet("opengbiz-review-request-log", log.slice(-200));
    toast("Logged as shared (this browser only)."); renderReviewRequest(data);
  });
  logRow.appendChild(markBtn); card.appendChild(logRow);
  el.appendChild(card);
}
async function loadReviewRequest(language) {
  if (!state.clientId || !state.location) return;
  try {
    var r = await api("/api/dashboard/clients/" + encodeURIComponent(state.clientId) +
      "/review-request?account_location=" + encodeURIComponent(state.location.account_location) +
      "&language=" + encodeURIComponent(language || "en"));
    renderReviewRequest(r.data);
  } catch (e) { var el = body("review-request"); clear(el); setBusy("review-request", false);
    el.appendChild(errorCard("Review requests unavailable: " + e.message,
      function () { loadReviewRequest(language); })); }
}

async function loadReviews(offset, append) {
  if (!state.clientId || !state.location) return;
  var list = document.querySelector("[data-reviews-list]");
  if (!append) { list.setAttribute("aria-busy", "true"); }
  try {
    var tiers = [];
    if (prefs.notify_new_review && prefs.notify_low_star) tiers.push("urgent", "prompt");
    if (prefs.notify_new_review && prefs.alert_digest !== false) tiers.push("digest");
    var qs = "?account_location=" + encodeURIComponent(state.location.account_location) +
      "&filter=" + state.filter + "&sort=" + state.sort + "&offset=" + (offset || 0) + "&limit=20" +
      "&alert_tiers=" + (tiers.length ? tiers.join(",") : "none") +
      "&alert_quiet_start=" + (prefs.alert_quiet_start_hour ?? 22) +
      "&alert_quiet_end=" + (prefs.alert_quiet_end_hour ?? 8) +
      "&alert_tz_offset=" + (prefs.alert_tz_offset_minutes ?? 330) +
      "&alert_urgent_bypass=" + (prefs.alert_urgent_bypasses_quiet ? "1" : "0") +
      (state.q ? "&q=" + encodeURIComponent(state.q) : "");
    var res = await api("/api/dashboard/clients/" + encodeURIComponent(state.clientId) + "/reviews" + qs);
    state._appending = !!append;
    if (append) { var prev = list.querySelectorAll("article").length;
      var moreBtn = list.querySelector("button.btn:not(.btn-sm)");
      if (moreBtn) moreBtn.remove();
      var holder = h("div"); var realList = list;
      // render into holder by temporarily swapping query target
      renderReviewsInto(holder, res); while (holder.firstChild) realList.appendChild(holder.firstChild);
      announce("Loaded more reviews (" + prev + " already shown).");
    } else renderReviews(res);
  } catch (e) { clear(list); list.setAttribute("aria-busy", "false");
    list.appendChild(errorCard("Reviews unavailable: " + e.message, function () { loadReviews(0, false); })); }
}
function renderReviewsInto(holder, res) {
  var list = document.querySelector("[data-reviews-list]");
  var parent = list.parentNode, next = list.nextSibling;
  holder.setAttribute("data-reviews-list", "");
  list.removeAttribute("data-reviews-list");
  parent.insertBefore(holder, next);
  renderReviews(res);
  holder.removeAttribute("data-reviews-list");
  list.setAttribute("data-reviews-list", "");
}
async function loadClientData() {
  if (!state.clientId || !state.location) {
    ["overview", "report", "onboarding", "scheduled", "review-request"].forEach(function (id) { needClient(id, id); });
    var list = document.querySelector("[data-reviews-list]"); clear(list);
    list.appendChild(emptyCard(state.clients.length
      ? "Select a client and location above to load reviews."
      : "No clients connected yet — connect a business first."));
    return;
  }
  ["overview", "report", "onboarding", "scheduled", "review-request"].forEach(function (id) { setBusy(id, true); });
  var al = encodeURIComponent(state.location.account_location);
  var loc = encodeURIComponent(state.location.name);
  var acct = encodeURIComponent(state.location.account);
  var base = "/api/dashboard/clients/" + encodeURIComponent(state.clientId);
  var jobs = [
    api(base + "/overview?account_location=" + al + "&location=" + loc)
      .then(renderOverview)
      .catch(function (e) { var el = body("overview"); clear(el); setBusy("overview", false);
        el.appendChild(errorCard("Overview unavailable: " + e.message, loadClientData));
        var rep = body("report"); clear(rep); setBusy("report", false);
        rep.appendChild(errorCard("Weekly report unavailable: " + e.message, loadClientData)); }),
    loadReviews(0, false),
    api(base + "/onboarding?account_location=" + al + "&account=" + acct)
      .then(function (r) { renderOnboarding(r.data); })
      .catch(function (e) { var el = body("onboarding"); clear(el); setBusy("onboarding", false);
        el.appendChild(errorCard("Onboarding unavailable: " + e.message, loadClientData)); }),
    loadPosts(0),
    loadReviewRequest("en"),
  ];
  await Promise.allSettled(jobs);
  markUpdated(); announce("Live data loaded for " + state.clientId + ".");
}
async function selectClient(id, focusHeading) {
  state.clientId = id; state.location = null; state.locations = [];
  var locSelect = document.getElementById("location-select");
  clear(locSelect);
  if (!id) { locSelect.appendChild(new Option("Select a client first", ""));
    await loadClientData(); return; }
  locSelect.appendChild(new Option("Loading locations…", ""));
  try {
    var res = await api("/api/dashboard/clients/" + encodeURIComponent(id));
    state.locations = res.data.locations || [];
    clear(locSelect);
    if (!state.locations.length) {
      locSelect.appendChild(new Option("No locations visible", ""));
      ["overview", "report", "onboarding", "scheduled", "review-request"].forEach(function (s) {
        var el = body(s); clear(el); setBusy(s, false);
        el.appendChild(emptyCard("No Google locations are visible for this client yet. " +
          "Check the connected account is a Manager on the profile, then refresh.")); });
      var list = document.querySelector("[data-reviews-list]"); clear(list);
      list.appendChild(emptyCard("No locations visible — reviews cannot load yet."));
      var note = partialNote(res.partial_errors);
      if (note) body("overview").prepend(note);
      markUpdated(); return;
    }
    state.locations.forEach(function (l, i) {
      locSelect.appendChild(new Option(l.title || l.name, String(i))); });
    state.location = state.locations[0]; locSelect.value = "0";
    await loadClientData();
    if (focusHeading) { var hEl = document.getElementById("overview-h"); if (hEl) hEl.focus(); }
  } catch (e) {
    clear(locSelect); locSelect.appendChild(new Option("Locations unavailable", ""));
    var el = body("overview"); clear(el); setBusy("overview", false);
    el.appendChild(errorCard("Client unavailable: " + e.message,
      function () { selectClient(id, false); }));
  }
}

function field(labelText, control) { var wrap = h("label", "field");
  wrap.appendChild(h("span", "small", labelText)); wrap.appendChild(control); return wrap; }
function selectOf(options, value) { var sel = h("select", "input");
  options.forEach(function (o) { sel.appendChild(new Option(o[1], o[0])); }); sel.value = value; return sel; }

// Strict client-side mirror of src/dashboard-prefs.mjs importSettingsBundle:
// unknown keys dropped, caps enforced, dangerous keys rejected, rules must
// point at an imported template. Imported settings can never auto-post.
function cleanImportedSettings(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  var prefsIn, templatesIn, rulesIn, metaIn, dropped = 0;
  if (data.format === "opengbiz-exit") {
    if (data.format_version !== 1 || !data.settings ||
        typeof data.settings !== "object" || Array.isArray(data.settings))
      return null;
    var secretKey = /(token|secret|password|passwd|pwd|api[_-]?key|authorization|credential|private[_-]?key|signing[_-]?key|encryption[_-]?key|bearer|cookie|session|jwt|refresh|access[_-]?key)/i;
    var scan = function (v, depth) {
      if (depth > 32) return true;
      if (Array.isArray(v)) return v.some(function (x) { return scan(x, depth + 1); });
      if (v && typeof v === "object") return Object.keys(v).some(function (k) {
        return k === "__proto__" || k === "constructor" || k === "prototype" ||
          secretKey.test(k) || scan(v[k], depth + 1); });
      return false; };
    if (scan(data, 0)) return null;
    data = data.settings;
  }
  if (data.format === "opengbiz-settings") {
    if (!Number.isInteger(data.format_version) || data.format_version < 1 ||
        data.format_version > 1) return null;
    prefsIn = data.preferences; templatesIn = data.templates;
    rulesIn = data.rules; metaIn = data.review_meta;
  } else if ((data.prefs && typeof data.prefs === "object" && !Array.isArray(data.prefs)) ||
      Array.isArray(data.templates)) {
    prefsIn = data.prefs; templatesIn = data.templates; rulesIn = data.rules; metaIn = {};
  } else return null;
  function pick(v, allowed, fb) { return allowed.indexOf(v) >= 0 ? v : fb; }
  function text(v, max) { return String(v === null || v === undefined ? "" : v)
    .replace(/[\\u0000-\\u001f\\u007f]/g, " ").trim().slice(0, max); }
  var p = (prefsIn && typeof prefsIn === "object" && !Array.isArray(prefsIn)) ? prefsIn : {};
  var preferences = {
    theme: pick(p.theme, ["system", "light", "dark"], "system"),
    density: pick(p.density, ["comfortable", "compact"], "comfortable"),
    accent: pick(p.accent, ["neutral", "blue", "green", "amber"], "neutral"),
    default_filter: pick(p.default_filter, ["all", "unreplied", "low", "replied"], "all"),
    default_sort: pick(p.default_sort, ["priority", "newest", "oldest", "stars_desc", "stars_asc"], "priority"),
    tone: pick(p.tone, ["warm", "professional", "playful"], "warm"),
    language: pick(p.language, ["auto", "en", "hinglish", "hi"], "auto"),
    brand_name: text(p.brand_name, 80), signoff: text(p.signoff, 80),
    notify_new_review: p.notify_new_review !== false,
    notify_low_star: p.notify_low_star !== false,
    notify_weekly_report: p.notify_weekly_report !== false,
    notify_channel: pick(p.notify_channel, ["email", "dashboard"], "email"),
    alert_digest: p.alert_digest !== false,
    alert_quiet_start_hour: Number.isInteger(p.alert_quiet_start_hour) &&
      p.alert_quiet_start_hour >= 0 && p.alert_quiet_start_hour <= 23
      ? p.alert_quiet_start_hour : 22,
    alert_quiet_end_hour: Number.isInteger(p.alert_quiet_end_hour) &&
      p.alert_quiet_end_hour >= 0 && p.alert_quiet_end_hour <= 23
      ? p.alert_quiet_end_hour : 8,
    alert_tz_offset_minutes: Number.isInteger(p.alert_tz_offset_minutes) &&
      p.alert_tz_offset_minutes >= -720 && p.alert_tz_offset_minutes <= 840
      ? p.alert_tz_offset_minutes : 330,
    alert_urgent_bypasses_quiet: p.alert_urgent_bypasses_quiet === true };
  var templates = [], ids = Object.create(null), guardrailHits = [];
  (Array.isArray(templatesIn) ? templatesIn : []).forEach(function (t) {
    if (!t || typeof t !== "object" || templates.length >= 100) { dropped++; return; }
    var name = text(t.name, 60), body = String(t.body || "").trim().slice(0, 1000);
    var id = text(t.id, 40) || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!name || !body || !id || ids[id]) { dropped++; return; }
    ids[id] = true;
    if (/https?:\\/\\/|www\\.|[\\w.+-]+@[\\w-]+\\.[\\w.]+|#\\w+|\\b(discounts?|coupons?|free offer)\\b|%\\s*off\\b/i.test(body) ||
        /\\b[\\w-]+(\\.[\\w-]+)*\\.(com|in|net|org|io|co|me|ly|site|shop|online|info|biz|app|link|xyz)\\b/i.test(body))
      guardrailHits.push(name);
    templates.push({ id: id, name: name, body: body,
      language: pick(t.language, ["auto", "en", "hinglish", "hi"], "auto"),
      min_stars: Math.min(5, Math.max(1, Math.trunc(Number(t.min_stars)) || 1)),
      max_stars: Math.min(5, Math.max(1, Math.trunc(Number(t.max_stars)) || 5)) });
  });
  var rules = [], seenRules = Object.create(null);
  (Array.isArray(rulesIn) ? rulesIn : []).forEach(function (r) {
    if (!r || typeof r !== "object" || rules.length >= 50 || !ids[text(r.template_id, 40)]) { dropped++; return; }
    var min = Math.min(5, Math.max(1, Math.trunc(Number(r.min_stars)) || 1));
    var rule = { min_stars: min,
      max_stars: Math.min(5, Math.max(min, Math.trunc(Number(r.max_stars)) || 5)),
      template_id: text(r.template_id, 40) };
    var kw = text(r.keyword, 60).toLowerCase(); if (kw) rule.keyword = kw;
    var key = JSON.stringify(rule);
    if (seenRules[key]) { dropped++; return; }
    seenRules[key] = true; rules.push(rule);
  });
  var review_meta = {};
  if (metaIn && typeof metaIn === "object" && !Array.isArray(metaIn)) {
    Object.keys(metaIn).forEach(function (k) {
      var v = metaIn[k], key = text(k, 200);
      if (!key || key === "__proto__" || key === "constructor" || key === "prototype" ||
          Object.prototype.hasOwnProperty.call(review_meta, key) ||
          !v || typeof v !== "object" || Array.isArray(v) ||
          Object.keys(review_meta).length >= 500) { dropped++; return; }
      var tags = [];
      (Array.isArray(v.tags) ? v.tags : []).forEach(function (tag) {
        var clean = text(tag, 32).toLowerCase();
        if (clean && tags.indexOf(clean) < 0 && tags.length < 8) tags.push(clean); });
      review_meta[key] = { tags: tags, assignee: text(v.assignee, 60),
        note: text(v.note, 500),
        status: pick(v.status, ["open", "in_progress", "waiting_customer", "resolved"], "open") };
    });
  }
  return { preferences: preferences, templates: templates, rules: rules,
    review_meta: review_meta, dropped: dropped, guardrail_hits: guardrailHits };
}
function renderSettings() {
  var el = body("settings"); if (!el) return; clear(el); setBusy("settings", false);
  var card = h("div", "card");
  card.appendChild(h("p", "muted small", "Saved in this browser only (local-only) until tenant accounts ship. Reports go by email, dashboard or MCP — never WhatsApp. Alert quiet hours use IST (UTC+5:30) unless changed via settings import."));
  var grid = h("div", "grid kpis");
  var theme = selectOf([["system","Theme: system"],["light","Theme: light"],["dark","Theme: dark"]], prefs.theme);
  var density = selectOf([["comfortable","Density: comfortable"],["compact","Density: compact"]], prefs.density);
  var accent = selectOf([["neutral","Accent: neutral"],["blue","Accent: blue"],["green","Accent: green"],["amber","Accent: amber"]], prefs.accent);
  var filter = selectOf([["all","Default filter: all"],["unreplied","Default filter: unreplied"],["low","Default filter: low-star"],["replied","Default filter: replied"]], prefs.default_filter);
  var sort = selectOf([["priority","Default sort: priority"],["newest","Default sort: newest"],["oldest","Default sort: oldest"],["stars_desc","Default sort: highest"],["stars_asc","Default sort: lowest"]], prefs.default_sort);
  var channel = selectOf([["email","Alerts: email"],["dashboard","Alerts: dashboard only"]], prefs.notify_channel);
  var hourOpts = function (label) { var o = []; for (var i = 0; i < 24; i++)
    o.push([String(i), label + " " + (i < 10 ? "0" : "") + i + ":00"]); return o; };
  var quietStart = selectOf(hourOpts("Quiet from"), String(prefs.alert_quiet_start_hour ?? 22));
  var quietEnd = selectOf(hourOpts("Quiet until"), String(prefs.alert_quiet_end_hour ?? 8));
  [["Theme", theme], ["Density", density], ["Accent / branding", accent],
   ["Reviews default filter", filter], ["Reviews default sort", sort], ["Notification channel", channel],
   ["Alert quiet hours start", quietStart], ["Alert quiet hours end", quietEnd]]
   .forEach(function (pair) { grid.appendChild(field(pair[0], pair[1])); });
  card.appendChild(grid);
  var brand = h("input", "input"); brand.value = prefs.brand_name; brand.placeholder = "Brand / business name for templates";
  var signoff = h("input", "input"); signoff.value = prefs.signoff; signoff.placeholder = "Sign-off, e.g. Team KONA";
  card.appendChild(field("Brand name (white-label preview)", brand));
  card.appendChild(field("Reply sign-off", signoff));
  [["notify_new_review", "Alert on new reviews (off = mute all alert tiers)"],
   ["notify_low_star", "Alert instantly on 1-3 star reviews (serious allegations still surface)"],
   ["alert_digest", "Digest for 4-5 star reviews"],
   ["alert_urgent_bypasses_quiet", "Urgent alerts bypass quiet hours"],
   ["notify_weekly_report", "Weekly report email"]].forEach(function (pair) {
    var row = h("label", "row"); var box = h("input"); box.type = "checkbox"; box.checked = !!prefs[pair[0]];
    box.addEventListener("change", function () { prefs[pair[0]] = box.checked; savePrefs(); });
    row.appendChild(box); row.appendChild(h("span", null, pair[1])); card.appendChild(row); });
  var row = h("div", "row"); row.style.marginTop = "1rem";
  var save = h("button", "btn", "Save settings"); save.type = "button";
  save.addEventListener("click", function () {
    prefs.theme = theme.value; prefs.density = density.value; prefs.accent = accent.value;
    prefs.default_filter = filter.value; prefs.default_sort = sort.value;
    prefs.notify_channel = channel.value;
    prefs.alert_quiet_start_hour = Number(quietStart.value);
    prefs.alert_quiet_end_hour = Number(quietEnd.value);
    prefs.brand_name = brand.value.trim().slice(0, 80);
    prefs.signoff = signoff.value.trim().slice(0, 80); savePrefs(); toast("Settings saved in this browser.");
    loadReviews(0, false); });
  row.appendChild(save);
  var exp = h("button", "btn btn-outline", "Export settings (portable JSON)"); exp.type = "button";
  exp.addEventListener("click", function () {
    var clean = cleanImportedSettings({ format: "opengbiz-settings", format_version: 1,
      preferences: prefs, templates: customTemplates, rules: draftRules,
      review_meta: reviewMeta });
    download("opengbiz-settings.json",
      JSON.stringify({ format: "opengbiz-settings", format_version: 1,
        exported_at: new Date().toISOString(), app: "OpenGBiz",
        preferences: clean.preferences, templates: clean.templates,
        rules: clean.rules, review_meta: clean.review_meta,
        note: "Portable OpenGBiz settings. Importing never posts anything." }, null, 2),
      "application/json");
    toast("Settings exported. Your templates, voice and rules are yours to keep." +
      (clean.dropped ? " " + clean.dropped + " invalid item(s) were left out." : "")); });
  row.appendChild(exp);
  var exitBtn = h("button", "btn btn-outline", "Download exit bundle (settings, checksummed)");
  exitBtn.type = "button";
  exitBtn.title = "One file with your settings, templates, rules and workflow notes, a SHA-256 manifest and a leave-any-time checklist. No credential fields by design.";
  exitBtn.addEventListener("click", function () {
    if (!window.crypto || !crypto.subtle) {
      toast("Checksummed export needs a secure (https or localhost) page.", true); return; }
    var clean = cleanImportedSettings({ format: "opengbiz-settings", format_version: 1,
      preferences: prefs, templates: customTemplates, rules: draftRules,
      review_meta: reviewMeta });
    var settings = { format: "opengbiz-settings", format_version: 1,
      exported_at: new Date().toISOString(), app: "OpenGBiz",
      preferences: clean.preferences, templates: clean.templates,
      rules: clean.rules, review_meta: clean.review_meta,
      note: "Portable OpenGBiz settings. Importing never posts anything." };
    var sections = { settings: settings, clients: [], report_snapshots: [] };
    var canonical = function (v) {
      if (v === null || typeof v !== "object") return JSON.stringify(v);
      if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
      return "{" + Object.keys(v).sort().map(function (k) {
        return JSON.stringify(k) + ":" + canonical(v[k]); }).join(",") + "}"; };
    Promise.all(Object.keys(sections).map(function (name) {
      var text = canonical(sections[name]);
      return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
        .then(function (buf) { return { section: name,
          sha256: Array.from(new Uint8Array(buf)).map(function (b) {
            return b.toString(16).padStart(2, "0"); }).join(""),
          bytes: new TextEncoder().encode(text).length }; });
    })).then(function (manifest) {
      download("opengbiz-exit-bundle.json", JSON.stringify({
        format: "opengbiz-exit", format_version: 1,
        exported_at: settings.exported_at, app: "OpenGBiz", manifest: manifest,
        counts: { templates: clean.templates.length, rules: clean.rules.length,
          review_meta: Object.keys(clean.review_meta).length, clients: 0,
          report_snapshots: 0 },
        includes: ["preferences and brand voice", "reply templates",
          "auto-draft rules", "review workflow metadata"],
        excludes: ["Google tokens and credentials",
          "passwords, API keys and bearer tokens",
          "reviewer names/comments (they stay in Google)",
          "payment card details"],
        checklist: [
          "Keep this file somewhere safe; it contains your templates, voice, rules and workflow notes.",
          "Re-import any time: dashboard Settings -> Import settings, hosted or self-hosted.",
          "Revoke Google access when you are ready: Google Account -> Third-party access -> remove OpenGBiz.",
          "Ask us to delete hosted data, or delete your self-hosted D1 database and Worker secrets yourself.",
          "Nothing in this file can post, reply or charge you; it contains no credential fields by design — still check your own notes/templates before sharing it."],
        settings: settings, clients: [], report_snapshots: [] }, null, 2),
        "application/json");
      toast("Exit bundle downloaded. Yours to keep, verify and re-import — no lock-in." +
        (clean.dropped ? " " + clean.dropped + " invalid item(s) were left out." : ""));
    }).catch(function () { toast("Could not build the exit bundle.", true); });
  });
  row.appendChild(exitBtn);
  var impLabel = h("label", "btn btn-outline", "Import settings");
  var imp = h("input"); imp.type = "file"; imp.accept = "application/json,.json";
  imp.setAttribute("aria-label", "Import OpenGBiz settings JSON");
  imp.style.display = "none"; impLabel.appendChild(imp);
  imp.addEventListener("change", function () {
    var file = imp.files && imp.files[0]; imp.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) { toast("Settings/exit file is larger than 2 MB.", true); return; }
    file.text().then(function (text) {
      var parsed;
      try { parsed = JSON.parse(text); } catch (e) { toast("That file is not valid JSON.", true); return; }
      var clean = cleanImportedSettings(parsed);
      if (!clean) { toast("Not an OpenGBiz settings/exit file, a newer format, or it contains secret-looking fields.", true); return; }
      if (parsed.format === "opengbiz-exit") {
        if (!window.crypto || !crypto.subtle) {
          toast("Verifying an exit bundle needs a secure (https or localhost) page.", true); return; }
        var sections = ["settings", "clients", "report_snapshots"];
        var manifest = Array.isArray(parsed.manifest) ? parsed.manifest : [];
        var covered = {};
        manifest.forEach(function (e) { if (e && e.section) covered[e.section] = e; });
        if (manifest.length !== 3 || sections.some(function (n) {
            return !covered[n] || !(n in parsed); })) {
          toast("Exit bundle manifest does not cover every section; refusing it.", true); return; }
        var canonical = function (v) {
          if (v === null || typeof v !== "object") return JSON.stringify(v);
          if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
          return "{" + Object.keys(v).sort().map(function (k) {
            return JSON.stringify(k) + ":" + canonical(v[k]); }).join(",") + "}"; };
        Promise.all(sections.map(function (name) {
          return crypto.subtle.digest("SHA-256",
            new TextEncoder().encode(canonical(parsed[name])))
            .then(function (buf) { return Array.from(new Uint8Array(buf))
              .map(function (b) { return b.toString(16).padStart(2, "0"); }).join(""); });
        })).then(function (hashes) {
          if (sections.some(function (n, i) { return covered[n].sha256 !== hashes[i]; })) {
            toast("Exit bundle checksum mismatch — the file changed after export. Refusing it.", true);
            return; }
          finishImport(clean);
        }).catch(function () { toast("Could not verify the exit bundle.", true); });
        return;
      }
      finishImport(clean);
      function finishImport(clean) {
      var summary = "Replace settings in this browser with " + clean.templates.length +
        " template(s), " + clean.rules.length + " auto-draft rule(s) and " +
        Object.keys(clean.review_meta).length + " review workflow entries?\\n" +
        "Templates: " + (clean.templates.map(function (t) { return t.name; }).join(", ") || "none") + "\\n" +
        "Brand: " + (clean.preferences.brand_name || "(blank)") +
        " · Sign-off: " + (clean.preferences.signoff || "(blank)") + "\\n" +
        (clean.guardrail_hits.length ? "WARNING: these templates contain links/offers and will be blocked by reply guardrails: " +
          clean.guardrail_hits.join(", ") + "\\n" : "") +
        "Importing never posts anything.";
      if (!window.confirm(summary)) return;
      prefs = clean.preferences; customTemplates = clean.templates;
      draftRules = clean.rules; reviewMeta = clean.review_meta;
      var saved = lsSet("opengbiz-templates", customTemplates) &&
        lsSet("opengbiz-draft-rules", draftRules) &&
        lsSet("opengbiz-review-meta", reviewMeta);
      savePrefs(); renderSettings(); renderTemplates();
      if (!saved) { toast("Imported for this session, but browser storage is full — settings may not survive reload.", true); return; }
      toast("Settings imported in this browser." +
        (clean.dropped ? " " + clean.dropped + " invalid/duplicate item(s) were dropped." : ""));
      }
    }).catch(function () { toast("Could not read that file.", true); });
  });
  row.appendChild(impLabel); card.appendChild(row);
  var packsBox = h("div"); packsBox.style.marginTop = "1rem";
  packsBox.appendChild(h("p", "muted small",
    "Starter template packs: preview a vertical pack and merge it into your templates. Your brand, sign-off and settings stay yours. Applying a pack never posts anything."));
  var packsList = h("div", "row"); packsBox.appendChild(packsList); card.appendChild(packsBox);
  fetch("/api/template-packs").then(function (r) { return r.json(); }).then(function (data) {
    (data.packs || []).forEach(function (pack) {
      var b = h("button", "btn btn-outline",
        pack.name + " (" + pack.template_count + " templates)");
      b.type = "button"; b.title = pack.description;
      b.addEventListener("click", function () {
        fetch("/api/template-packs/" + pack.id).then(function (r) { return r.json(); })
        .then(function (bundle) {
          var clean = cleanImportedSettings(bundle);
          if (!clean) { toast("That pack could not be read.", true); return; }
          var summary = "Merge the " + pack.name + " pack into your templates?\\n" +
            clean.templates.length + " template(s), " + clean.rules.length +
            " auto-draft rule(s). Your brand, sign-off and settings are kept.\\n" +
            "Templates: " + clean.templates.map(function (t) { return t.name; }).join(", ") + "\\n" +
            "Applying never posts anything.";
          if (!window.confirm(summary)) return;
          var ids = {}; clean.templates.forEach(function (t) { ids[t.id] = true; });
          customTemplates = clean.templates.concat(
            customTemplates.filter(function (t) { return !ids[t.id]; })).slice(0, 100);
          var seen = {}; draftRules.forEach(function (r) { seen[JSON.stringify(r)] = true; });
          clean.rules.forEach(function (r) {
            if (!seen[JSON.stringify(r)]) draftRules.push(r); });
          draftRules = draftRules.slice(0, 50);
          var saved = lsSet("opengbiz-templates", customTemplates) &&
            lsSet("opengbiz-draft-rules", draftRules);
          renderSettings(); renderTemplates();
          toast(saved ? pack.name + " pack merged. Edit any template before use." :
            "Pack merged for this session, but browser storage is full.", !saved);
        }).catch(function () { toast("Could not load that pack.", true); });
      });
      packsList.appendChild(b);
    });
  }).catch(function () { packsList.appendChild(h("span", "muted small", "Template packs unavailable right now.")); });
  el.appendChild(card);
}
function renderTemplates() {
  var el = body("templates"); if (!el) return; clear(el); setBusy("templates", false);
  var card = h("div", "card");
  card.appendChild(h("p", "muted small", "Custom templates and auto-draft rules are this browser only. Variables: {name} {business} {stars}. Rules choose a draft only — nothing auto-posts, 1-3 star always human-approved."));
  var grid = h("div", "grid kpis");
  var tone = selectOf([["warm","Tone: warm"],["professional","Tone: professional"],["playful","Tone: playful"]], prefs.tone);
  var lang = selectOf([["auto","Language: match review"],["en","Language: English"],["hinglish","Language: Hinglish"],["hi","Language: Hindi"]], prefs.language);
  grid.appendChild(field("Brand voice tone", tone)); grid.appendChild(field("Reply language", lang));
  card.appendChild(grid);
  var saveVoice = h("button", "btn btn-outline btn-sm", "Save voice"); saveVoice.type = "button";
  saveVoice.addEventListener("click", function () { prefs.tone = tone.value; prefs.language = lang.value;
    savePrefs(); toast("Voice saved."); });
  card.appendChild(saveVoice);
  if (!customTemplates.length) card.appendChild(h("p", "muted small", "No custom templates yet. Add one below; built-in en/Hinglish/Hindi templates still draft replies."));
  customTemplates.forEach(function (t, i) {
    var item = h("div", "queue-item");
    item.appendChild(h("strong", null, t.name));
    item.appendChild(h("p", "comment", t.body));
    var del = h("button", "btn btn-ghost btn-sm", "Delete template"); del.type = "button";
    del.addEventListener("click", function () { customTemplates.splice(i, 1);
      lsSet("opengbiz-templates", customTemplates); renderTemplates(); });
    item.appendChild(del); card.appendChild(item); });
  var name = h("input", "input"); name.placeholder = "Template name, e.g. Thank you";
  var bodyInput = h("textarea"); bodyInput.placeholder = "Thank you {name}! Hope to see you again at {business}.";
  card.appendChild(field("New template name", name)); card.appendChild(field("Template text", bodyInput));
  var add = h("button", "btn", "Add template"); add.type = "button";
  add.addEventListener("click", function () {
    if (!name.value.trim() || !bodyInput.value.trim()) { toast("Name and text required.", true); return; }
    customTemplates.push({ id: name.value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-"),
      name: name.value.trim().slice(0, 60), body: bodyInput.value.trim().slice(0, 1000) });
    lsSet("opengbiz-templates", customTemplates); renderTemplates(); toast("Template saved in this browser."); });
  card.appendChild(add);
  var ruleNote = h("p", "muted small", draftRules.length + " auto-draft rule(s) saved. Example rule JSON is documented in docs/dashboard-features.md; rules never auto-post.");
  card.appendChild(ruleNote); el.appendChild(card);
}

async function loadGlobal() {
  var jobs = [
    api("/api/dashboard/bootstrap").then(async function (res) {
      state.clients = res.data.clients || [];
      renderClients(res.data);
      var select = document.getElementById("client-select"); clear(select);
      var usable = state.clients.filter(function (c) { return !c.revoked; });
      if (!usable.length) { select.appendChild(new Option("No clients connected", ""));
        await selectClient("", false); markUpdated(); return; }
      usable.forEach(function (c) { select.appendChild(new Option(c.label || c.id, c.id)); });
      select.value = usable[0].id;
      await selectClient(usable[0].id, false);
    }).catch(function (e) { var el = body("clients"); clear(el); setBusy("clients", false);
      el.appendChild(errorCard("Clients unavailable: " + e.message, loadGlobal)); }),
    api("/api/dashboard/health").then(function (r) { renderHealth(r.data); })
      .catch(function (e) { var el = body("health"); clear(el); setBusy("health", false);
        el.appendChild(errorCard("Health unavailable: " + e.message, loadGlobal)); }),
    api("/api/dashboard/approvals").then(function (r) { renderApprovals(r.data); })
      .catch(function (e) { var el = body("approvals"); clear(el); setBusy("approvals", false);
        el.appendChild(errorCard("Approvals unavailable: " + e.message, loadGlobal)); }),
    api("/api/dashboard/audit?limit=50").then(function (r) { renderAudit(r.data); })
      .catch(function (e) { var el = body("audit"); clear(el); setBusy("audit", false);
        el.appendChild(errorCard("Audit log unavailable: " + e.message, loadGlobal)); }),
  ];
  await Promise.allSettled(jobs);
}
document.getElementById("client-select").addEventListener("change", function (ev) {
  selectClient(ev.target.value, true); });
document.getElementById("location-select").addEventListener("change", function (ev) {
  state.location = state.locations[Number(ev.target.value)] || null; loadClientData(); });
document.getElementById("refresh-btn").addEventListener("click", loadGlobal);
document.getElementById("logout-btn").addEventListener("click", async function () {
  try { await post("/api/session/logout", {}); } catch (e) { /* reload either way */ }
  window.location.reload();
});
document.querySelectorAll("[data-filter]").forEach(function (btn) {
  btn.addEventListener("click", function () {
    state.filter = btn.getAttribute("data-filter");
    document.querySelectorAll("[data-filter]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b === btn)); });
    loadReviews(0, false);
  });
});
var searchTimer = null;
document.getElementById("review-search").addEventListener("input", function (ev) {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(function () { state.q = ev.target.value.trim(); loadReviews(0, false); }, 300);
});
var sortSelect = document.getElementById("review-sort");
if (sortSelect) sortSelect.addEventListener("change", function (ev) {
  state.sort = ev.target.value; loadReviews(0, false); });

// --- Command palette: sections + clients, full keyboard support -------------
var paletteEl = document.getElementById("palette");
var paletteInput = document.getElementById("palette-input");
var paletteList = document.getElementById("palette-list");
var paletteItems = [], paletteIndex = 0, paletteReturnFocus = null;
function paletteSources() {
  var items = [];
  document.querySelectorAll(".nav a").forEach(function (a) {
    items.push({ label: a.textContent.trim().replace(/\\s+–$/, ""), hint: "Section",
      run: function () { window.location.hash = a.getAttribute("href");
        var target = document.querySelector(a.getAttribute("href") + "-h");
        if (target) target.focus(); } });
  });
  state.clients.filter(function (c) { return !c.revoked; }).forEach(function (c) {
    items.push({ label: c.label || c.id, hint: "Client · " + c.id,
      run: function () {
        var select = document.getElementById("client-select");
        select.value = c.id; selectClient(c.id, true); } });
  });
  items.push({ label: "Refresh live data", hint: "Action",
    run: function () { loadGlobal(); toast("Refreshing live data…"); } });
  items.push({ label: "Export reviews CSV", hint: "Action",
    run: function () { exportReviews("csv"); } });
  items.push({ label: "Export reviews JSON", hint: "Action",
    run: function () { exportReviews("json"); } });
  items.push({ label: "Toggle dark mode", hint: "Action",
    run: function () { if (toggle) toggle.click(); } });
  return items;
}
function renderPalette() {
  var q = paletteInput.value.trim().toLowerCase();
  paletteItems = paletteSources().filter(function (i) {
    return !q || (i.label + " " + i.hint).toLowerCase().indexOf(q) > -1; });
  paletteIndex = Math.min(paletteIndex, Math.max(0, paletteItems.length - 1));
  clear(paletteList);
  if (!paletteItems.length) {
    var empty = h("li", "palette-empty", "No matches."); empty.setAttribute("role", "option");
    empty.setAttribute("aria-disabled", "true"); paletteList.appendChild(empty);
    paletteInput.setAttribute("aria-activedescendant", ""); return;
  }
  paletteItems.forEach(function (item, i) {
    var li = h("li"); li.id = "palette-item-" + i; li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(i === paletteIndex));
    li.appendChild(h("span", null, item.label));
    li.appendChild(h("span", "hint", item.hint));
    li.addEventListener("click", function () { closePalette(); item.run(); });
    li.addEventListener("mousemove", function () {
      if (paletteIndex !== i) { paletteIndex = i; renderPalette(); } });
    paletteList.appendChild(li);
  });
  paletteInput.setAttribute("aria-activedescendant", "palette-item-" + paletteIndex);
}
function openPalette() {
  if (!paletteEl) return;
  paletteReturnFocus = document.activeElement;
  paletteEl.hidden = false; paletteInput.value = ""; paletteIndex = 0;
  renderPalette(); paletteInput.focus();
}
function closePalette() {
  if (!paletteEl || paletteEl.hidden) return;
  paletteEl.hidden = true;
  if (paletteReturnFocus && paletteReturnFocus.focus) paletteReturnFocus.focus();
}
var paletteBtn = document.getElementById("palette-btn");
if (paletteBtn) paletteBtn.addEventListener("click", openPalette);
if (paletteEl) paletteEl.addEventListener("click", function (ev) {
  if (ev.target === paletteEl) closePalette(); });
if (paletteInput) {
  paletteInput.addEventListener("input", function () { paletteIndex = 0; renderPalette(); });
  paletteInput.addEventListener("keydown", function (ev) {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      paletteIndex = (paletteIndex + (ev.key === "ArrowDown" ? 1 : -1) +
        paletteItems.length) % Math.max(1, paletteItems.length);
      renderPalette();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      var item = paletteItems[paletteIndex];
      if (item) { closePalette(); item.run(); }
    } else if (ev.key === "Escape") { ev.preventDefault(); closePalette(); }
    else if (ev.key === "Tab") { ev.preventDefault(); paletteInput.focus(); } // modal trap: input is the only focusable
  });
}
document.addEventListener("keydown", function (ev) {
  if ((ev.ctrlKey || ev.metaKey) && String(ev.key).toLowerCase() === "k") {
    ev.preventDefault();
    if (paletteEl && paletteEl.hidden) openPalette(); else closePalette();
  } else if (ev.key === "Escape") closePalette();
});
var bulkAll = document.getElementById("bulk-select-all");
if (bulkAll) bulkAll.addEventListener("click", function () {
  state.reviews.forEach(function (r) { state.selected[r.review_id] = true; });
  document.querySelectorAll("[data-reviews-list] input[type=checkbox]").forEach(function (c) { c.checked = true; });
  updateBulkCount(); });
var bulkCopy = document.getElementById("bulk-copy");
if (bulkCopy) bulkCopy.addEventListener("click", function () {
  var drafts = selectedReviews().filter(function (r) { return r.draft && !r.replied; })
    .map(function (r) { return (r.reviewer || "Customer") + " (" + r.stars + " stars): " + r.draft.draft; });
  if (!drafts.length) { toast("Select unreplied reviews with drafts first.", true); return; }
  copyText(drafts.join("\\n\\n"), bulkCopy); });
var bulkCsv = document.getElementById("bulk-csv");
if (bulkCsv) bulkCsv.addEventListener("click", function () { exportReviews("csv"); });
var bulkJson = document.getElementById("bulk-json");
if (bulkJson) bulkJson.addEventListener("click", function () { exportReviews("json"); });
["post-filter", "post-topic", "post-sort"].forEach(function (id) {
  var el = document.getElementById(id);
  if (el) el.addEventListener("change", function () { loadPosts(0); }); });
var postSearch = document.getElementById("post-search"), postTimer = null;
if (postSearch) postSearch.addEventListener("input", function () {
  clearTimeout(postTimer); postTimer = setTimeout(function () { loadPosts(0); }, 300); });
document.querySelectorAll("[data-approval-status]").forEach(function (btn) {
  btn.addEventListener("click", async function () {
    document.querySelectorAll("[data-approval-status]").forEach(function (b) {
      b.setAttribute("aria-pressed", String(b === btn)); });
    try { var r = await api("/api/dashboard/approvals?status=" +
      encodeURIComponent(btn.getAttribute("data-approval-status"))); renderApprovals(r.data); }
    catch (e) { toast("Approvals unavailable: " + e.message, true); } }); });
applyPrefs(); renderSettings(); renderTemplates(); updateBulkCount();
loadGlobal();
})();
`;

/** Returns a Response for dashboard routes, or null to fall through. */
export async function handleDashboardRoute(req, env, deps) {
  const url = new URL(req.url);
  const path = url.pathname;
  const isDashboard = path === "/app" || path === "/app.js" ||
    path.startsWith("/api/session/") || path.startsWith("/api/dashboard/");
  if (!isDashboard) return null;

  if (path === "/app.js") {
    if (req.method !== "GET") return apiError("method_not_allowed", "GET only", 405);
    return new Response(APP_JS, { headers: {
      "content-type": "text/javascript;charset=utf-8", ...SEC_HEADERS,
      "content-security-policy": "default-src 'none'; frame-ancestors 'none'" } });
  }
  if (!dashboardConfigured(env))
    return path === "/app"
      ? htmlRes(loginHtml(), 503)
      : apiError("server_misconfigured", "service unavailable", 503);

  if (path === "/api/session/login" || path === "/api/session/logout") {
    if (req.method !== "POST") return apiError("method_not_allowed", "POST only", 405);
    if (!csrfOriginOk(req))
      return apiError("csrf_failed", "missing CSRF header or cross-origin request", 403);
    if (path.endsWith("/logout"))
      return json({ ok: true }, 200, { "set-cookie": clearCookie(SESSION_COOKIE) });
    let body;
    try { body = await readBody(req); }
    catch (e) { return apiError(e.code, e.message, e.code === "payload_too_large" ? 413 : 400); }
    const presented = typeof body?.token === "string" ? body.token : "";
    if (!timingSafeEqualStr(presented, env.DASHBOARD_BEARER_TOKEN)) {
      const ip = clientIp(req);
      if (limiters.authFail.exceeded(ip))
        return apiError("rate_limited", "too many failed sign-in attempts; retry later", 429, true);
      limiters.authFail.record(ip);
      return apiError("unauthorized", "invalid dashboard token", 401);
    }
    let session;
    try {
      session = await signState(await deps.deriveBits(env, "gbp-dashboard-session-v1"),
        { scope: "viewer", nonce: crypto.randomUUID(), tv: await tokenVersion(env, deps),
          exp: Date.now() + SESSION_MAX_AGE * 1000 });
    } catch { return apiError("server_misconfigured", "service unavailable", 503); }
    await deps.audit?.(env, null, "dashboard_login", "viewer session issued");
    return json({ ok: true, scope: "viewer", expires_in_seconds: SESSION_MAX_AGE }, 200,
      { "set-cookie": sessionCookie(SESSION_COOKIE, session, SESSION_MAX_AGE) });
  }

  const session = await sessionOf(req, env, deps);
  if (path === "/app") {
    if (req.method !== "GET") return apiError("method_not_allowed", "GET only", 405);
    // 401 with a usable login page: auth is required, browsers still render it.
    return session ? htmlRes(liveAppHtml()) : htmlRes(loginHtml(), 401);
  }
  // /api/dashboard/*
  if (!session) return apiError("unauthorized", "dashboard session required", 401);
  if (!limiters.dashboard.check(clientIp(req)))
    return apiError("rate_limited", "rate limit exceeded; retry later", 429, true);
  try { return await api(req, env, deps, url); }
  catch (e) { return fail(e); }
}
