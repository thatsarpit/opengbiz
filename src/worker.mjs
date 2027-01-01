// Cloudflare Worker: multi-client GBP MCP server + OAuth connect + Pub/Sub receiver.
// Secrets (wrangler secret put): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
//   MCP_BEARER_TOKEN (agent/MCP only), APPROVAL_BEARER_TOKEN (human approval +
//   connect-link creation; MUST differ from MCP token, never given to the agent),
//   TOKEN_ENCRYPTION_KEY (base64 32 bytes), PUBSUB_SECRET (optional; /pubsub is
//   disabled until set). Bindings: DB (D1). Cron publishes approved scheduled posts.
import { makeClient, refreshAccessToken, summarizeReviews, compactReview, replyGuardrails, SCOPE } from "./gbp.mjs";
import { demoClient, isDemo, DEMO_CLIENT, DEMO_ACCOUNT_LOCATION, DEMO_LOCATION } from "./mock.mjs";
import { weeklyReport } from "./report.mjs";
import { APP_NAME, VERSION } from "./config.mjs";
import { bulkDrafts, TEMPLATE_CATALOG, DEFAULT_VOICE } from "./templates.mjs";
import { profileAudit } from "./audit-profile.mjs";
import { competitorSnapshot, DEMO_COMPETITORS } from "./competitor.mjs";
import { validatePost, validateScheduledPost, runScheduler } from "./scheduler.mjs";
import { onboardingStatus, tokenAlerts, validateMedia } from "./onboarding.mjs";
import { demoDashboardHtml, docsHtml, openApiJson } from "./pages.mjs";
import { bearerOk, secretConfigured, timingSafeEqualStr, canonicalStringify, redactSecrets,
  isClientId, isAccountName, isLocationName, isAccountLocation, isReviewId, isPostName,
  isMediaName, isPubsubTopic, isPublicHttpsUrl, createRateLimiter, signState, verifyState,
  clampInt, findUnsafeUrls } from "./security.mjs";
const HOME_HTML=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${APP_NAME}</title></head><body>
<h1>${APP_NAME}</h1><p>${APP_NAME} helps local businesses and their agency manage Google Business Profiles:
read and reply to reviews with human approval, publish posts, update profile information, and view performance reports.</p>
<p>Businesses connect their Google account with explicit consent. No review is faked, gated or suppressed.
Every reply, post and profile edit is approved by a person before it goes live.</p>
<p><a href="/gbp/privacy">Privacy policy</a> · <a href="/docs">Docs</a> · <a href="/dashboard">Demo dashboard</a> · Contact: <a href="mailto:hello@example.com">hello@example.com</a></p><p>Not affiliated with Google.</p></body></html>`;
const PRIVACY_HTML=`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Privacy Policy — ${APP_NAME}</title></head><body>
<h1>Privacy Policy</h1><p>${APP_NAME} accesses Google Business Profile data only with the account holder's OAuth consent,
using the business.manage scope, to read reviews, posts, media and performance, and — only after human approval —
post replies, posts and profile updates.</p>
<p>Refresh tokens are stored encrypted (AES-GCM) and used only for the connected business. Data is not sold or shared
with third parties. Access can be revoked anytime from Google Account permissions or by contacting hello@example.com,
after which stored tokens are deleted.</p><p><a href="/gbp">Home</a></p></body></html>`;

// Google writes: approval-gated (separate APPROVAL_BEARER_TOKEN creates approvals).
// Internal config/queue-cancel: MCP bearer + audit only.
const WRITE_TOOLS = new Set(["gbp_reply_review","gbp_delete_reply","gbp_create_post","gbp_update_post","gbp_delete_post",
  "gbp_create_media","gbp_upload_media","gbp_delete_media","gbp_update_location","gbp_update_attributes",
  "gbp_set_notifications","gbp_schedule_post"]);
const OPT = ["approval_id","summary_only","limit","offset","unreplied_only","metrics","account_location",
  "location","label","days","voice","competitors","you","start","end","start_month","end_month","status","update_mask","account"];
const TOOLS = [
  ["gbp_list_clients","List connected clients with token status",{}],
  ["gbp_client_status","Per-client token/health status",{client_id:"string"}],
  ["gbp_health","Worker + clients health summary",{}],
  ["gbp_token_alerts","Clients whose token is expiring + action (alerts data)",{}],
  ["gbp_onboarding_status","Client onboarding checklist: connected/token/accounts/locations/reviews + next step",{client_id:"string",account:"string",account_location:"string"}],
  ["gbp_list_accounts","List GBP accounts for a client",{client_id:"string"}],
  ["gbp_list_locations","List locations for account",{client_id:"string",account:"accounts/{id}"}],
  ["gbp_list_reviews","Reviews summary + compact page (summary_only, limit, offset, unreplied_only)",{client_id:"string",account_location:"accounts/{id}/locations/{id}",summary_only:"boolean",limit:"number",offset:"number",unreplied_only:"boolean"}],
  ["gbp_draft_replies","Bulk reply DRAFTS for unreplied reviews, low-star first, per client voice/language (en/hinglish/hi). Drafts only; post via approval-gated gbp_reply_review.",{client_id:"string",account_location:"string",voice:"object",limit:"number"}],
  ["gbp_reply_templates","Template catalog + saved client voice",{client_id:"string"}],
  ["gbp_set_client_voice","Save client reply voice (tone/language/signoff/business_name). Internal config, bearer+audit.",{client_id:"string",voice:"object"}],
  ["gbp_profile_audit","Profile completeness audit 0-100: hours/photos/description/website/phone/categories/posts/replies + fixes",{client_id:"string",account:"string",account_location:"string",location:"string"}],
  ["gbp_competitor_snapshot","Competitor snapshot from PUBLIC caller-supplied data only, labelled per row + gaps. Demo sample if client_id=demo and no competitors passed.",{client_id:"string",you:"object",competitors:"array"}],
  ["gbp_performance","Daily metrics: impressions/calls/directions/website clicks",{client_id:"string",location:"locations/{id}",metrics:"array",start:"YYYY-MM-DD",end:"YYYY-MM-DD"}],
  ["gbp_search_keywords","Monthly search keywords",{client_id:"string",location:"locations/{id}",start_month:"YYYY-MM",end_month:"YYYY-MM"}],
  ["gbp_weekly_report","Weekly summary report (text + structured). client_id=demo works with sample data, no Google needed. Delivery-agnostic: email/dashboard/MCP.",{client_id:"string",account_location:"string",location:"string",label:"string",days:"number"}],
  ["gbp_list_posts","List local posts",{client_id:"string",account_location:"string"}],
  ["gbp_list_media","List profile media",{client_id:"string",account_location:"string"}],
  ["gbp_list_scheduled_posts","List scheduled-post queue for a client",{client_id:"string",status:"string"}],
  ["gbp_cancel_scheduled_post","Cancel a queued scheduled post (internal queue, bearer+audit)",{client_id:"string",scheduled_id:"string"}],
  ["gbp_reply_review","WRITE approval-gated: reply to review",{client_id:"string",account_location:"string",review_id:"string",comment:"string",approval_id:"string"}],
  ["gbp_delete_reply","WRITE approval-gated: delete review reply",{client_id:"string",account_location:"string",review_id:"string",approval_id:"string"}],
  ["gbp_create_post","WRITE approval-gated: create local post (STANDARD/EVENT/OFFER)",{client_id:"string",account_location:"string",post:"object",approval_id:"string"}],
  ["gbp_update_post","WRITE approval-gated: update local post",{client_id:"string",post_name:"string",post:"object",update_mask:"string",approval_id:"string"}],
  ["gbp_delete_post","WRITE approval-gated: delete local post",{client_id:"string",post_name:"string",approval_id:"string"}],
  ["gbp_schedule_post","WRITE approval-gated at queue time: schedule approved post for publish_at (ISO), cron publishes it",{client_id:"string",account_location:"string",post:"object",publish_at:"string",approval_id:"string"}],
  ["gbp_upload_media","WRITE approval-gated: upload photo from public https sourceUrl with category (COVER/LOGO/EXTERIOR/INTERIOR/PRODUCT/FOOD_AND_DRINK/...)",{client_id:"string",account_location:"string",media:"object",approval_id:"string"}],
  ["gbp_create_media","WRITE approval-gated: add photo from public URL (alias of gbp_upload_media)",{client_id:"string",account_location:"string",media:"object",approval_id:"string"}],
  ["gbp_delete_media","WRITE approval-gated: delete profile media",{client_id:"string",media_name:"string",approval_id:"string"}],
  ["gbp_update_location","WRITE approval-gated: patch hours/phone/website/description etc",{client_id:"string",location:"locations/{id}",patch:"object",update_mask:"string",approval_id:"string"}],
  ["gbp_update_attributes","WRITE approval-gated: patch location attributes",{client_id:"string",location:"locations/{id}",attributes:"array",approval_id:"string"}],
  ["gbp_set_notifications","WRITE approval-gated: Pub/Sub review alerts",{client_id:"string",account:"accounts/{id}",pubsub_topic:"projects/{p}/topics/{t}",approval_id:"string"}],
].map(([name,description,props])=>({name,description,inputSchema:{type:"object",
  properties:Object.fromEntries(Object.entries(props).map(([k,v])=>[k,{type:v==="array"?"array":v==="boolean"?"boolean":v==="number"?"number":v==="object"?"object":"string"}])),
  required:Object.keys(props).filter(k=>!OPT.includes(k))}}));
const SUPPORTED_TOOLS = new Set(TOOLS.map(t => t.name));

// --- Token encryption: AES-256-GCM, random 96-bit IV, key HKDF-derived from the
// master secret, ciphertext bound to client_id via AAD ("v2:" format). Legacy
// "iv:ct" rows (raw master key, no AAD) still decrypt so existing clients keep
// working until they reconnect; new writes are always v2. ---
function masterKeyBytes(env) {
  let raw;
  try { raw = Uint8Array.from(atob(env.TOKEN_ENCRYPTION_KEY || ""), c => c.charCodeAt(0)); }
  catch { raw = new Uint8Array(0); }
  if (raw.length !== 32) throw err("server_misconfigured", "TOKEN_ENCRYPTION_KEY must be base64 of exactly 32 bytes");
  return raw;
}
async function deriveBits(env, info, bits = 256) {
  const base = await crypto.subtle.importKey("raw", masterKeyBytes(env), "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("gbp-api-system"), info: new TextEncoder().encode(info) },
    base, bits));
}
async function encKey(env) {
  return crypto.subtle.importKey("raw", await deriveBits(env, "gbp-token-enc-v2"), "AES-GCM", false, ["encrypt", "decrypt"]);
}
const b64 = bytes => btoa(String.fromCharCode(...bytes));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function enc(env, clientId, text) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(clientId) },
    await encKey(env), new TextEncoder().encode(text));
  return `v2:${b64(iv)}:${b64(new Uint8Array(ct))}`;
}
async function dec(env, clientId, stored) {
  const parts = String(stored || "").split(":");
  try {
    if (parts[0] === "v2" && parts.length === 3) {
      const pt = await crypto.subtle.decrypt(
        { name: "AES-GCM", iv: unb64(parts[1]), additionalData: new TextEncoder().encode(clientId) },
        await encKey(env), unb64(parts[2]));
      return new TextDecoder().decode(pt);
    }
    if (parts.length === 2) { // legacy pre-v2 row
      const key = await crypto.subtle.importKey("raw", masterKeyBytes(env), "AES-GCM", false, ["decrypt"]);
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(parts[0]) }, key, unb64(parts[1]));
      return new TextDecoder().decode(pt);
    }
  } catch { /* fall through to generic error: never leak crypto details */ }
  throw err("token_decrypt_failed", "stored client token could not be decrypted; reconnect the client");
}

const SEC_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "cache-control": "no-store", "x-frame-options": "DENY" };
const json = (o, s = 200) => new Response(JSON.stringify(o),
  { status: s, headers: { "content-type": "application/json", ...SEC_HEADERS } });
// CSP: no external resources anywhere. Only the dashboard (first-party inline
// UI script, all interpolated data escaped) may run inline script.
const html = (s, { script = false } = {}) => new Response(s, { headers: { "content-type": "text/html;charset=utf-8", ...SEC_HEADERS,
  "content-security-policy": `default-src 'none'; style-src 'unsafe-inline';${script ? " script-src 'unsafe-inline';" : ""} img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` } });
const text = (s, status = 200) => new Response(s,
  { status, headers: { "content-type": "text/plain;charset=utf-8", ...SEC_HEADERS } });
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join(""); }
function err(code, message, retryable = false) { const e = new Error(message); e.code = code; e.retryable = retryable; return e; }
const invalid = msg => err("invalid_argument", msg);

// Best-effort in-isolate rate limits (see security.mjs note; add a Cloudflare
// WAF rate-limiting rule for hard enforcement across isolates/colos).
const limiters = {
  authFail: createRateLimiter({ limit: 30, windowMs: 10 * 60e3 }),
  mcp: createRateLimiter({ limit: 300, windowMs: 60e3 }),
  approvals: createRateLimiter({ limit: 30, windowMs: 60e3 }),
  connect: createRateLimiter({ limit: 30, windowMs: 60e3 }),
  pubsub: createRateLimiter({ limit: 120, windowMs: 60e3 }),
};
const clientIp = req => req.headers.get("cf-connecting-ip") || "unknown"; // never trust spoofable XFF
async function readJsonBody(req, maxBytes) {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > maxBytes) throw err("payload_too_large", `body over ${maxBytes} bytes`);
  const raw = await req.text();
  if (raw.length > maxBytes) throw err("payload_too_large", `body over ${maxBytes} bytes`);
  try { return JSON.parse(raw); } catch { throw err("invalid_json", "request body must be valid JSON"); }
}

function tokenStatus(env, row) { const connected = row.created_at ? new Date(row.created_at.replace(" ", "T") + "Z") : null;
  const testing = (env.GOOGLE_APP_STATUS || "testing") !== "production";
  const expires = testing && connected ? new Date(connected.getTime() + 7 * 864e5) : null;
  const hours = expires ? Math.round((expires - Date.now()) / 36e5) : null;
  return { connected_at: row.created_at || null, app_status: testing ? "testing" : "production",
    token_expires_at_approx: expires ? expires.toISOString() : null, hours_until_expiry: hours,
    token_warning: testing ? (hours !== null && hours < 48 ? "reconnect_soon_testing_token_expiring" : "testing_token_expires_7d_after_connect") : null }; }
async function audit(env, clientId, tool, detail) { try { await env.DB.prepare(
  "INSERT INTO gbp_audit_log(client_id,tool,detail) VALUES(?,?,?)")
  .bind(isClientId(clientId) ? clientId : null, tool, redactSecrets(String(detail)).slice(0, 300)).run(); } catch {} }
async function clientRow(env, clientId) {
  return env.DB.prepare("SELECT id,label,google_email,created_at,revoked FROM gbp_clients WHERE id=?").bind(clientId).first();
}
async function clientFor(env, clientId) {
  if (isDemo(clientId)) return demoClient();
  if (!isClientId(clientId)) throw invalid("client_id must be a lowercase slug");
  const row = await env.DB.prepare("SELECT refresh_token_enc FROM gbp_clients WHERE id=? AND revoked=0").bind(clientId).first();
  if (!row) throw err("unknown_client", `unknown/revoked client ${clientId}`);
  const refreshToken = await dec(env, clientId, row.refresh_token_enc);
  return makeClient(await refreshAccessToken({ clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, refreshToken }));
}
async function savedVoice(env, clientId) {
  if (isDemo(clientId)) return { ...DEFAULT_VOICE, business_name: "Demo Café" };
  try { const r = await env.DB.prepare("SELECT tone,language,signoff,business_name FROM gbp_client_voice WHERE client_id=?").bind(clientId).first();
    return r ? { ...DEFAULT_VOICE, ...r } : { ...DEFAULT_VOICE }; } catch { return { ...DEFAULT_VOICE }; }
}
// Approval: exact-payload hash (canonical JSON), single-use, 15-min expiry.
// Created only via POST /approvals with the SEPARATE approval bearer — the MCP
// bearer alone can never mint its own approval. Consumption is one atomic
// UPDATE, so concurrent replays of the same approval_id cannot both succeed.
async function consumeApproval(env, tool, args) {
  if (!args.approval_id || typeof args.approval_id !== "string")
    throw err("approval_required", "write blocked: approval_id required (exact-payload approval)");
  const { approval_id, ...payload } = args;
  const hash = await sha256(canonicalStringify({ tool, payload }));
  const r = await env.DB.prepare(
    "UPDATE gbp_approvals SET used=1 WHERE id=? AND used=0 AND payload_hash=? AND expires_at>?")
    .bind(approval_id, hash, new Date().toISOString()).run();
  if ((r.meta?.changes || 0) !== 1)
    throw err("approval_invalid", "write blocked: approval invalid/expired/mismatched/already used");
}
const LOCATION_MASK_FIELDS = new Set(["title","phoneNumbers","websiteUri","regularHours","specialHours",
  "profile.description","categories","storefrontAddress","serviceArea","openInfo","labels","latlng","metadata"]);
const POST_MASK_FIELDS = new Set(["summary","callToAction","media","event","offer","topicType","alertType","languageCode"]);
// All write validation happens BEFORE the approval is consumed, so a malformed
// or ghost-client payload never burns a human's approval.
// Human-readable, redacted preview of exactly what an approval authorizes.
function approvalPreview(tool, p) {
  const clip = s => redactSecrets(String(s ?? "")).replace(/\s+/g, " ").slice(0, 280);
  switch (tool) {
    case "gbp_reply_review": return `reply to review ${p.review_id}: "${clip(p.comment)}"`;
    case "gbp_delete_reply": return `delete reply on review ${p.review_id}`;
    case "gbp_create_post": case "gbp_schedule_post":
      return `${p.post?.topicType || "STANDARD"} post "${clip(p.post?.summary)}"${p.publish_at ? ` at ${p.publish_at}` : ""}${p.post?.callToAction?.url ? ` CTA ${clip(p.post.callToAction.url)}` : ""}`;
    case "gbp_update_post": return `update post ${p.post_name} fields ${clip(p.update_mask || "all")}: "${clip(p.post?.summary)}"`;
    case "gbp_delete_post": return `delete post ${p.post_name}`;
    case "gbp_create_media": case "gbp_upload_media":
      return `upload ${clip(p.media?.locationAssociation?.category || p.media?.category || "photo")} from ${clip(p.media?.sourceUrl || p.media?.source_url)}`;
    case "gbp_delete_media": return `delete media ${p.media_name}`;
    case "gbp_update_location": return `patch ${p.location} fields ${clip(p.update_mask)}: ${clip(JSON.stringify(p.patch))}`;
    case "gbp_update_attributes": return `patch ${p.location} attributes ${(p.attributes || []).map(x => x.name).join(",")}`;
    case "gbp_set_notifications": return `set Pub/Sub alerts on ${p.account} to ${clip(p.pubsub_topic)}`;
    default: return clip(JSON.stringify(p));
  }
}
async function validateWriteArgs(env, name, a) {
  if (!isClientId(a.client_id)) throw invalid("client_id must be a lowercase slug");
  const row = await env.DB.prepare("SELECT id FROM gbp_clients WHERE id=? AND revoked=0").bind(a.client_id).first();
  if (!row) throw err("unknown_client", `unknown/revoked client ${a.client_id}`);
  const needAL = () => { if (!isAccountLocation(a.account_location)) throw invalid("account_location must be accounts/{id}/locations/{id}"); };
  switch (name) {
    case "gbp_reply_review":
      needAL();
      if (!isReviewId(a.review_id)) throw invalid("review_id invalid");
      if (typeof a.comment !== "string" || !a.comment.trim() || a.comment.length > 4096) throw invalid("comment required, max 4096 chars");
      { const blocks = replyGuardrails(a.comment);
        if (blocks.length) throw err("guardrail_block", `reply blocked by guardrails: ${blocks.join(",")}`); }
      break;
    case "gbp_delete_reply":
      needAL(); if (!isReviewId(a.review_id)) throw invalid("review_id invalid"); break;
    case "gbp_create_post": {
      needAL(); const e = validatePost(a.post); if (e.length) throw invalid(e.join("; ")); break; }
    case "gbp_update_post": {
      if (!isPostName(a.post_name)) throw invalid("post_name must be accounts/{id}/locations/{id}/localPosts/{id}");
      const e = validatePost(a.post); if (e.length) throw invalid(e.join("; "));
      if (a.update_mask !== undefined &&
          !String(a.update_mask).split(",").every(f => POST_MASK_FIELDS.has(f.trim())))
        throw invalid("update_mask contains a field that is not allowed");
      break; }
    case "gbp_delete_post":
      if (!isPostName(a.post_name)) throw invalid("post_name invalid"); break;
    case "gbp_schedule_post": {
      needAL(); const e = validateScheduledPost(a.post, a.publish_at);
      if (e.length) throw err("invalid_scheduled_post", e.join("; ")); break; }
    case "gbp_create_media": case "gbp_upload_media": {
      needAL(); const v = validateMedia(a.media || {});
      if (v.errors.length) throw err("invalid_media", v.errors.join("; ")); return v.normalized; }
    case "gbp_delete_media":
      if (!isMediaName(a.media_name)) throw invalid("media_name must be accounts/{id}/locations/{id}/media/{id}"); break;
    case "gbp_update_location": {
      if (!isLocationName(a.location)) throw invalid("location must be locations/{id}");
      if (!a.patch || typeof a.patch !== "object" || Array.isArray(a.patch)) throw invalid("patch must be an object");
      if (JSON.stringify(a.patch).length > 16384) throw invalid("patch over 16KB");
      const mask = String(a.update_mask || "").split(",").map(s => s.trim()).filter(Boolean);
      if (!mask.length || !mask.every(f => LOCATION_MASK_FIELDS.has(f)))
        throw invalid(`update_mask must list only: ${[...LOCATION_MASK_FIELDS].join(",")}`);
      if (a.patch.websiteUri !== undefined && !isPublicHttpsUrl(a.patch.websiteUri))
        throw invalid("patch.websiteUri must be a public https URL");
      { const bad = findUnsafeUrls(a.patch, "patch");
        if (bad.length) throw invalid(`unsafe URL in ${bad.join(", ")}: public https only`); }
      break; }
    case "gbp_update_attributes": {
      if (!isLocationName(a.location)) throw invalid("location must be locations/{id}");
      if (!Array.isArray(a.attributes) || !a.attributes.length || a.attributes.length > 50 ||
          !a.attributes.every(x => x && typeof x.name === "string" && /^attributes\/[A-Za-z0-9_]+$/.test(x.name)))
        throw invalid("attributes must be 1-50 items named attributes/{name}");
      if (JSON.stringify(a.attributes).length > 16384) throw invalid("attributes over 16KB");
      { const bad = findUnsafeUrls(a.attributes, "attributes");
        if (bad.length) throw invalid(`unsafe URL in ${bad.join(", ")}: public https only`); }
      break; }
    case "gbp_set_notifications":
      if (!isAccountName(a.account)) throw invalid("account must be accounts/{id}");
      if (!isPubsubTopic(a.pubsub_topic)) throw invalid("pubsub_topic must be projects/{p}/topics/{t}");
      break;
  }
  return null;
}
function dateRange(a) { // performance defaults: last 7 days; validate real dates
  const iso = d => d.toISOString().slice(0, 10);
  const end = a.end || iso(new Date()), start = a.start || iso(new Date(Date.now() - 6 * 864e5));
  const ok = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(s + "T00:00:00Z").toISOString().slice(0,10) === s;
  if (!ok(start) || !ok(end) || start > end || (Date.parse(end) - Date.parse(start)) > 550 * 864e5)
    throw err("invalid_date_range", "start/end must be YYYY-MM-DD, start<=end, range <=550 days");
  return { start, end };
}
function monthRange(a) {
  const now = new Date(), ym = d => d.toISOString().slice(0, 7);
  const end = a.end_month || ym(now);
  const start = a.start_month || ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  const span = (Number(end.slice(0,4)) - Number(start.slice(0,4))) * 12 + Number(end.slice(5)) - Number(start.slice(5));
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(start) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(end) || start > end || span > 12)
    throw err("invalid_date_range", "start_month/end_month must be YYYY-MM, start<=end, span <=13 months");
  return { start, end };
}
async function callTool(env, name, a) {
  const started = Date.now();
  a = (a && typeof a === "object" && !Array.isArray(a)) ? a : {};
  try {
    if (!SUPPORTED_TOOLS.has(name)) throw err("unknown_tool", `unknown tool ${String(name).slice(0, 64)}`);
    if (WRITE_TOOLS.has(name) && isDemo(a.client_id)) throw err("demo_read_only", "demo client is read-only sample data");
    let mediaNorm = null;
    if (WRITE_TOOLS.has(name)) { mediaNorm = await validateWriteArgs(env, name, a); await consumeApproval(env, name, a); }
    const needClient = () => { if (!isDemo(a.client_id) && !isClientId(a.client_id)) throw invalid("client_id must be a lowercase slug"); };
    const needAL = () => {
      const al = a.account_location || (isDemo(a.client_id) ? DEMO_ACCOUNT_LOCATION : null);
      if (!isAccountLocation(al)) throw invalid("account_location must be accounts/{id}/locations/{id}");
      return al; };
    const needLocation = () => {
      const loc = a.location || (isDemo(a.client_id) ? DEMO_LOCATION : null);
      if (!isLocationName(loc)) throw invalid("location must be locations/{id} (required for real clients)");
      return loc; };
    let out;
    if (name === "gbp_health") {
      const { results } = await env.DB.prepare("SELECT id,label,created_at,revoked FROM gbp_clients").all();
      out = { ok: true, service: "gbp-api", app: APP_NAME, version: VERSION, time: new Date().toISOString(),
        clients: results.map(r => ({ id: r.id, label: r.label, revoked: !!r.revoked, ...tokenStatus(env, r) })) }; }
    else if (name === "gbp_list_clients") {
      const { results } = await env.DB.prepare("SELECT id,label,google_email,created_at FROM gbp_clients WHERE revoked=0").all();
      out = [DEMO_CLIENT, ...results.map(r => ({ id: r.id, label: r.label, google_email: r.google_email, ...tokenStatus(env, r) }))]; }
    else if (name === "gbp_token_alerts") {
      const { results } = await env.DB.prepare("SELECT id,label,created_at FROM gbp_clients WHERE revoked=0").all();
      out = { alerts: tokenAlerts(results.map(r => ({ id: r.id, label: r.label, ...tokenStatus(env, r) }))) }; }
    else if (name === "gbp_client_status") {
      needClient();
      if (isDemo(a.client_id)) { out = { ...DEMO_CLIENT, revoked: false, app_status: "demo", token_warning: null }; }
      else { const row = await clientRow(env, a.client_id);
        if (!row) throw err("unknown_client", `unknown client ${a.client_id}`);
        out = { id: row.id, label: row.label, google_email: row.google_email, revoked: !!row.revoked, ...tokenStatus(env, row),
          reconnect: "Create a signed single-use link via POST /connect-link (approval bearer), then send it to the client." }; } }
    else if (name === "gbp_set_client_voice") {
      if (isDemo(a.client_id)) throw err("demo_read_only", "demo client is read-only sample data");
      needClient();
      if (!(await clientRow(env, a.client_id))) throw err("unknown_client", `unknown client ${a.client_id}`);
      const v = { ...DEFAULT_VOICE, ...(a.voice && typeof a.voice === "object" ? a.voice : {}) };
      if (!["warm", "professional", "playful"].includes(v.tone)) throw invalid("voice.tone must be warm/professional/playful");
      if (!["auto", "en", "hinglish", "hi"].includes(v.language)) throw invalid("voice.language must be auto/en/hinglish/hi");
      v.signoff = String(v.signoff || "").slice(0, 80); v.business_name = String(v.business_name || "").slice(0, 80);
      await env.DB.prepare(`INSERT INTO gbp_client_voice(client_id,tone,language,signoff,business_name) VALUES(?,?,?,?,?)
        ON CONFLICT(client_id) DO UPDATE SET tone=excluded.tone,language=excluded.language,signoff=excluded.signoff,
        business_name=excluded.business_name,updated_at=CURRENT_TIMESTAMP`)
        .bind(a.client_id, v.tone, v.language, v.signoff, v.business_name).run();
      out = { client_id: a.client_id, voice: v }; }
    else if (name === "gbp_reply_templates") {
      needClient();
      out = { catalog: TEMPLATE_CATALOG, voice: await savedVoice(env, a.client_id),
        languages: ["en", "hinglish", "hi"], tones: ["warm", "professional", "playful"],
        note: "Drafts only; exact-text human approval before posting." }; }
    else if (name === "gbp_list_scheduled_posts") {
      needClient();
      if (a.status !== undefined && !["queued", "publishing", "published", "failed", "cancelled"].includes(a.status))
        throw invalid("status invalid");
      const { results } = await env.DB.prepare(
        "SELECT id,client_id,account_location,post_json,publish_at,status,created_at,published_at FROM gbp_scheduled_posts WHERE client_id=? AND (? IS NULL OR status=?) ORDER BY publish_at LIMIT 200")
        .bind(a.client_id, a.status || null, a.status || null).all();
      out = { posts: (results || []).map(r => ({ ...r, post: JSON.parse(r.post_json), post_json: undefined })) }; }
    else if (name === "gbp_cancel_scheduled_post") {
      if (isDemo(a.client_id)) throw err("demo_read_only", "demo client is read-only sample data");
      needClient();
      if (typeof a.scheduled_id !== "string" || a.scheduled_id.length > 64) throw invalid("scheduled_id invalid");
      const r = await env.DB.prepare("UPDATE gbp_scheduled_posts SET status='cancelled' WHERE id=? AND client_id=? AND status='queued'")
        .bind(a.scheduled_id, a.client_id).run();
      out = { scheduled_id: a.scheduled_id, cancelled: (r.meta?.changes || 0) > 0 }; }
    else if (name === "gbp_schedule_post") {
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO gbp_scheduled_posts(id,client_id,account_location,post_json,publish_at,status) VALUES(?,?,?,?,?,'queued')")
        .bind(id, a.client_id, a.account_location, JSON.stringify(a.post), new Date(a.publish_at).toISOString()).run();
      out = { scheduled_id: id, status: "queued", publish_at: new Date(a.publish_at).toISOString(),
        note: "Approved at queue time; cron publishes the exact approved payload." }; }
    else if (name === "gbp_competitor_snapshot") {
      needClient();
      if ((Array.isArray(a.competitors) && a.competitors.length) || a.you) {
        const clean = x => x && typeof x === "object"
          ? { ...x, name: String(x.name || "unknown").slice(0, 120), source: String(x.source || "caller-supplied public data").slice(0, 120) } : {};
        out = competitorSnapshot({ you: clean(a.you), competitors: (a.competitors || []).slice(0, 20).map(clean) });
      } else if (isDemo(a.client_id)) out = { demo: true, ...competitorSnapshot(DEMO_COMPETITORS) };
      else throw err("missing_competitors", "pass you + competitors[] public data (name,rating,reviews,photos,website,source) — no scraping"); }
    else if (name === "gbp_onboarding_status") {
      needClient();
      if (!isDemo(a.client_id) && !(await clientRow(env, a.client_id))) {
        out = onboardingStatus({ client: null, token: null, accounts: null, locations: null, reviewsOk: null });
      } else {
        const c = await clientFor(env, a.client_id);
        let client, token;
        if (isDemo(a.client_id)) { client = DEMO_CLIENT; token = { app_status: "demo", token_warning: null }; }
        else { client = await clientRow(env, a.client_id); token = tokenStatus(env, client); }
        let accounts = null, locations = null, reviewsOk = null;
        try { accounts = await c.listAccounts(); } catch { accounts = null; }
        if (accounts?.length) { try { locations = await c.listLocations(a.account && isAccountName(a.account) ? a.account : accounts[0].name); } catch { locations = null; } }
        const al = a.account_location || (isDemo(a.client_id) ? DEMO_ACCOUNT_LOCATION : null);
        if (al && isAccountLocation(al)) { try { await c.listReviews(al); reviewsOk = true; } catch { reviewsOk = false; } }
        out = onboardingStatus({ client, token, accounts, locations, reviewsOk }); } }
    else {
      needClient();
      const c = await clientFor(env, a.client_id);
      switch (name) {
        case "gbp_list_accounts": out = await c.listAccounts(); break;
        case "gbp_list_locations":
          if (!isAccountName(a.account)) throw invalid("account must be accounts/{id}");
          out = await c.listLocations(a.account); break;
        case "gbp_list_reviews": {
          const all = await c.listReviews(needAL());
          const summary = summarizeReviews(all);
          if (a.summary_only) { out = { summary, truncated: !!all.truncated,
            ...(all.truncated ? { warning: "scan capped; summary covers fetched reviews only, not the profile total" } : {}) }; break; }
          let rows = all.map(compactReview);
          if (a.unreplied_only) rows = rows.filter(r => !r.replied);
          const offset = clampInt(a.offset, 0, 0, 100000), limit = clampInt(a.limit, 20, 1, 50);
          out = { summary, truncated: !!all.truncated, total_matching: rows.length, offset, limit,
            next_offset: offset + limit < rows.length ? offset + limit : null,
            reviews: rows.slice(offset, offset + limit) }; break; }
        case "gbp_draft_replies": {
          const voice = { ...(await savedVoice(env, a.client_id)), ...(a.voice && typeof a.voice === "object" ? a.voice : {}) };
          out = bulkDrafts(await c.listReviews(needAL()), voice, { limit: clampInt(a.limit, 20, 1, 50) }); break; }
        case "gbp_profile_audit": {
          let location = null;
          const locName = a.location || (isDemo(a.client_id) ? DEMO_LOCATION : null);
          if (locName) { if (!isLocationName(locName)) throw invalid("location must be locations/{id}");
            try { location = await c.getLocation(locName); } catch { location = null; } }
          if (!location && a.account) { if (!isAccountName(a.account)) throw invalid("account must be accounts/{id}");
            const locs = await c.listLocations(a.account); location = locs?.[0] || null; }
          if (!location) throw err("missing_location", "pass location (locations/{id}) or account");
          const al = a.account_location || (isDemo(a.client_id) ? DEMO_ACCOUNT_LOCATION : null);
          const validAl = al && isAccountLocation(al) ? al : null;
          const [media, posts, reviews] = await Promise.all([
            validAl ? c.listMedia(validAl).catch(() => []) : [], validAl ? c.listPosts(validAl).catch(() => []) : [],
            validAl ? c.listReviews(validAl).catch(() => []) : []]);
          out = { location: location.title || location.name, ...profileAudit({ location, media, posts, reviews }) }; break; }
        case "gbp_performance": { const { start, end } = dateRange(a);
          out = await c.performance(needLocation(),
            Array.isArray(a.metrics) && a.metrics.length
              ? a.metrics.slice(0, 10).map(String).filter(m => /^[A-Z_]{3,40}$/.test(m))
              : ["CALL_CLICKS", "WEBSITE_CLICKS", "BUSINESS_DIRECTION_REQUESTS"], start, end); break; }
        case "gbp_search_keywords": { const { start, end } = monthRange(a);
          out = await c.searchKeywords(needLocation(), start, end); break; }
        case "gbp_weekly_report": {
          const reviews = await c.listReviews(needAL());
          let performance = null, keywords = [];
          const loc = a.location || (isDemo(a.client_id) ? DEMO_LOCATION : null);
          if (loc) { if (!isLocationName(loc)) throw invalid("location must be locations/{id}");
            const { start, end } = dateRange(a), m = monthRange(a);
            try { performance = await c.performance(loc, undefined, start, end); } catch { performance = null; }
            try { keywords = await c.searchKeywords(loc, m.start, m.end); } catch { keywords = []; } }
          out = weeklyReport({ label: String(a.label || (isDemo(a.client_id) ? DEMO_CLIENT.label : a.client_id)).slice(0, 120),
            reviews, performance, keywords, days: clampInt(a.days, 7, 1, 90) }); break; }
        case "gbp_list_posts": out = await c.listPosts(needAL()); break;
        case "gbp_list_media": out = await c.listMedia(needAL()); break;
        case "gbp_reply_review": out = await c.replyReview(a.account_location, a.review_id, a.comment); break;
        case "gbp_delete_reply": out = await c.deleteReply(a.account_location, a.review_id); break;
        case "gbp_create_post": out = await c.createPost(a.account_location, a.post); break;
        case "gbp_update_post": out = await c.updatePost(a.post_name, a.post, a.update_mask || "summary"); break;
        case "gbp_delete_post": out = await c.deletePost(a.post_name); break;
        case "gbp_create_media": case "gbp_upload_media": out = await c.createMedia(a.account_location, mediaNorm); break;
        case "gbp_delete_media": out = await c.deleteMedia(a.media_name); break;
        case "gbp_update_location": out = await c.updateLocation(a.location, a.patch, a.update_mask); break;
        case "gbp_update_attributes": out = await c.updateAttributes(a.location, a.attributes); break;
        case "gbp_set_notifications": out = await c.setNotificationSetting(a.account, a.pubsub_topic); break;
        default: throw err("unknown_tool", `unknown tool ${name}`);
      }
    }
    await audit(env, a.client_id, name, `ok ${Date.now() - started}ms`);
    return out;
  } catch (e) {
    await audit(env, a.client_id, name, `error ${e.code || e.status || ""} ${String(e.message || e).slice(0, 160)}`);
    throw e;
  }
}
export { TOOLS, callTool, enc, dec };

const approvalAuthConfigured = env => secretConfigured(env.APPROVAL_BEARER_TOKEN) &&
  env.APPROVAL_BEARER_TOKEN !== env.MCP_BEARER_TOKEN;
function authGate(req, env, kind) { // returns Response on failure, null on success
  const ip = clientIp(req);
  const configured = kind === "approval" ? approvalAuthConfigured(env) : secretConfigured(env.MCP_BEARER_TOKEN);
  if (!configured)
    return json({ error: { code: "server_misconfigured",
      message: "service unavailable", retryable: false } }, 503); // detail stays server-side
  const ok = bearerOk(req, kind === "approval" ? env.APPROVAL_BEARER_TOKEN : env.MCP_BEARER_TOKEN);
  if (ok) return null; // a valid token is never locked out by others' failures
  if (limiters.authFail.exceeded(ip))
    return json({ error: { code: "rate_limited", message: "too many failed auth attempts; retry later", retryable: true } }, 429);
  if (!ok) { limiters.authFail.record(ip);
    return json({ error: { code: "unauthorized", message: "bearer token required", retryable: false } }, 401); }
  return null;
}
const rateGate = (limiter, req) => limiter.check(clientIp(req)) ? null
  : json({ error: { code: "rate_limited", message: "rate limit exceeded; retry later", retryable: true } }, 429);

export default {
  async scheduled(event, env, ctx) { // cron: publish due approved scheduled posts + housekeeping
    ctx.waitUntil((async () => {
      await runScheduler(env, { clientFor, audit });
      const dayAgo = new Date(Date.now() - 864e5).toISOString();
      for (const sql of [
        "DELETE FROM gbp_approvals WHERE expires_at<?",
        "DELETE FROM gbp_connect_nonces WHERE expires_at<?",
        "DELETE FROM gbp_events WHERE created_at<datetime('now','-90 days')",
        "DELETE FROM gbp_audit_log WHERE created_at<datetime('now','-90 days')",
      ]) { try { const st = env.DB.prepare(sql);
        await (sql.includes("?") ? st.bind(dayAgo) : st).run(); } catch {} }
    })()); },
  async fetch(req, env) {
  try {
    const url = new URL(req.url);
    const path = url.pathname;
    const getOnly = ["/connect", "/oauth/callback", "/demo", "/dashboard", "/docs", "/openapi.json", "/health", "/gbp", "/gbp/privacy"];
    const postOnly = ["/pubsub", "/approvals", "/connect-link", "/mcp"];
    if (getOnly.includes(path) && req.method !== "GET")
      return json({ error: { code: "method_not_allowed", message: "GET only", retryable: false } }, 405);
    if (postOnly.includes(path) && req.method !== "POST")
      return json({ error: { code: "method_not_allowed", message: "POST only", retryable: false } }, 405);

    if (path === "/connect-link") { // human-held approval bearer mints a signed, single-use connect link
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const body = await readJsonBody(req, 16384);
      const client_id = body?.client_id, label = String(body?.label || client_id || "").slice(0, 80);
      if (!isClientId(client_id) || ["demo","admin","system"].includes(client_id))
        return json({ error: { code: "invalid_argument", message: "client_id must be a lowercase slug (demo/admin/system reserved)", retryable: false } }, 400);
      const existing = await clientRow(env, client_id);
      if (existing && !existing.revoked && body?.reconnect !== true)
        return json({ error: { code: "already_connected", message: "client already connected; pass reconnect:true to mint a reconnect link", retryable: false } }, 409);
      const expected_email = body?.expected_email ? String(body.expected_email).trim().toLowerCase() : null;
      if (expected_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expected_email))
        return json({ error: { code: "invalid_argument", message: "expected_email must be a valid email", retryable: false } }, 400);
      await env.DB.prepare("UPDATE gbp_connect_nonces SET used=1 WHERE client_id=? AND used=0").bind(client_id).run();
      const ttlH = clampInt(body?.ttl_hours, 24, 1, 72); // capability link: cap 72h, default 24h
      const exp = Date.now() + ttlH * 36e5, nonce = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO gbp_connect_nonces(nonce_hash,client_id,expires_at) VALUES(?,?,?)")
        .bind(await sha256(nonce), client_id, new Date(exp).toISOString()).run();
      const state = await signState(await deriveBits(env, "gbp-connect-state-v1"),
        { client_id, label, nonce, exp, ...(expected_email ? { expected_email } : {}) });
      return json({ connect_url: `${url.origin}/connect?state=${encodeURIComponent(state)}`,
        client_id, expires_at: new Date(exp).toISOString(),
        expected_email, note: "Send this link to the client. Signed, expiring (max 72h), single-use: it cannot be retargeted to another client or replayed." + (expected_email ? " Bound to expected_email: a different Google account is rejected." : " Pass expected_email to bind it to one Google account.") }); }
    if (path === "/connect") {
      const gate = rateGate(limiters.connect, req); if (gate) return gate;
      const state = url.searchParams.get("state") || "";
      const verified = await verifyState(await deriveBits(env, "gbp-connect-state-v1"), state);
      if (!verified || !isClientId(verified.client_id))
        return text("This connect link is invalid or expired. Ask for a fresh link.", 400);
      const live = await env.DB.prepare(
        "SELECT nonce_hash FROM gbp_connect_nonces WHERE nonce_hash=? AND client_id=? AND used=0 AND expires_at>?")
        .bind(await sha256(verified.nonce || ""), verified.client_id, new Date().toISOString()).first();
      if (!live) return text("This connect link was already used or replaced. Ask for a fresh link.", 400);
      const scope = verified.expected_email ? `${SCOPE} openid email` : SCOPE;
      const p = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${url.origin}/oauth/callback`,
        response_type: "code", scope, access_type: "offline", prompt: "consent", state,
        ...(verified.expected_email ? { login_hint: verified.expected_email } : {}) });
      return Response.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${p}`, 302); }
    if (path === "/oauth/callback") {
      const gate = rateGate(limiters.connect, req); if (gate) return gate;
      if (url.searchParams.get("error")) return text("Google sign-in was cancelled or denied. Ask for a fresh connect link if needed.", 400);
      const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
      const verified = await verifyState(await deriveBits(env, "gbp-connect-state-v1"), state);
      if (!verified || !isClientId(verified.client_id) || !code)
        return text("This connect link is invalid or expired. Ask for a fresh link.", 400);
      const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: `${url.origin}/oauth/callback`, grant_type: "authorization_code" }) });
      let j = {}; try { j = await r.json(); } catch {}
      if (!r.ok || !j.refresh_token)
        return json({ error: { code: "oauth_exchange_failed",
          message: "no refresh token returned; revoke app access in the Google account and retry with a fresh connect link",
          retryable: false } }, 400);
      if (verified.expected_email) { // link bound to one Google account
        let who = {}; try { const ur = await fetch("https://openidconnect.googleapis.com/v1/userinfo",
          { headers: { authorization: `Bearer ${j.access_token || ""}` }, signal: AbortSignal.timeout(10000) });
          if (ur.ok) who = await ur.json(); } catch {}
        if (!who.email || who.email_verified === false ||
            String(who.email).toLowerCase() !== String(verified.expected_email).toLowerCase())
          return text("This connect link is bound to a different Google account. Sign in with the invited account or ask for a fresh link.", 403); }
      // Single-use: consume the nonce atomically before storing anything.
      const consumed = await env.DB.prepare(
        "UPDATE gbp_connect_nonces SET used=1 WHERE nonce_hash=? AND client_id=? AND used=0 AND expires_at>?")
        .bind(await sha256(verified.nonce || ""), verified.client_id, new Date().toISOString()).run();
      if ((consumed.meta?.changes || 0) !== 1)
        return text("This connect link was already used. Ask for a fresh link.", 400);
      await env.DB.prepare("UPDATE gbp_connect_nonces SET used=1 WHERE client_id=? AND used=0").bind(verified.client_id).run();
      const label = String(verified.label || verified.client_id).slice(0, 80);
      await env.DB.prepare(`INSERT INTO gbp_clients(id,label,refresh_token_enc) VALUES(?,?,?)
        ON CONFLICT(id) DO UPDATE SET label=excluded.label,refresh_token_enc=excluded.refresh_token_enc,revoked=0,created_at=CURRENT_TIMESTAMP`)
        .bind(verified.client_id, label, await enc(env, verified.client_id, j.refresh_token)).run();
      await audit(env, verified.client_id, "oauth_connect", "client connected/reconnected");
      return text(`Connected: ${label}. You can close this tab.`); }
    if (path === "/pubsub") {
      const gate = rateGate(limiters.pubsub, req); if (gate) return gate;
      if (!secretConfigured(env.PUBSUB_SECRET))
        return json({ error: { code: "pubsub_disabled", message: "PUBSUB_SECRET is not set; /pubsub is disabled", retryable: false } }, 503);
      // Header only: a ?token= secret leaks into logs/history. Reject query tokens outright.
      if (url.searchParams.has("token"))
        return json({ error: { code: "unauthorized", message: "pubsub secret must be sent in the x-pubsub-secret header, not the URL", retryable: false } }, 401);
      const presented = req.headers.get("x-pubsub-secret") || "";
      if (!timingSafeEqualStr(presented, env.PUBSUB_SECRET)) {
        limiters.authFail.record(clientIp(req));
        return json({ error: { code: "unauthorized", message: "invalid pubsub secret", retryable: false } }, 401); }
      const body = await readJsonBody(req, 262144);
      const dataB64 = body?.message?.data;
      if (typeof dataB64 !== "string" || dataB64.length > 90000)
        return json({ error: { code: "invalid_argument", message: "message.data required (base64, <=64KB decoded)", retryable: false } }, 400);
      let data; try { data = atob(dataB64); } catch {
        return json({ error: { code: "invalid_argument", message: "message.data must be base64", retryable: false } }, 400); }
      await env.DB.prepare("INSERT INTO gbp_events(payload) VALUES(?)").bind(data.slice(0, 65536)).run();
      return json({ ok: true }); }
    if (path === "/demo") { const c = demoClient();
      const report = weeklyReport({ label: DEMO_CLIENT.label, reviews: await c.listReviews(), performance: await c.performance(), keywords: await c.searchKeywords() });
      return json({ demo: true, note: "Sample data. No Google account needed. Try MCP tools with client_id=demo, or open /dashboard.", report }); }
    if (path === "/dashboard") // public demo only; real data stays behind MCP bearer
      return html(demoDashboardHtml(), { script: true });
    if (path === "/docs") return html(docsHtml(TOOLS));
    if (path === "/openapi.json") return json(openApiJson(TOOLS));
    if (path === "/health") return json({ ok: true, service: "gbp-api", app: APP_NAME, version: VERSION, time: new Date().toISOString() });
    if (path === "/gbp" || path === "/gbp/privacy")
      return html(path.endsWith("privacy") ? PRIVACY_HTML : HOME_HTML);
    if (path === "/approvals") {
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const body = await readJsonBody(req, 65536);
      const { tool, payload } = body || {};
      if (!WRITE_TOOLS.has(tool) || !SUPPORTED_TOOLS.has(tool))
        return json({ error: { code: "invalid_argument", message: "tool must be an approval-gated write tool", retryable: false } }, 400);
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return json({ error: { code: "invalid_argument", message: "payload must be an object (exact write arguments, without approval_id)", retryable: false } }, 400);
      try { await validateWriteArgs(env, tool, payload); }
      catch (e) { return json({ error: { code: e.code || "invalid_argument", message: e.message, retryable: false } }, 400); }
      const id = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO gbp_approvals(id,payload_hash,expires_at) VALUES(?,?,?)")
        .bind(id, await sha256(canonicalStringify({ tool, payload })), new Date(Date.now() + 15 * 60e3).toISOString()).run();
      await audit(env, payload.client_id, "approval_created", tool);
      const target = payload.account_location || payload.location || payload.post_name || payload.media_name || payload.account || null;
      const preview = approvalPreview(tool, payload);
      return json({ approval_id: id, expires_in_minutes: 15, tool, client_id: payload.client_id, target, preview,
        summary: `${tool} for client ${payload.client_id}${target ? ` on ${target}` : ""}: ${preview} — verify this is the intended business + exact content before the agent executes.` }); }
    if (path === "/mcp") { // MCP Streamable HTTP (JSON-RPC)
      const gate = rateGate(limiters.mcp, req) || authGate(req, env, "mcp");
      if (gate) return gate;
      const m = await readJsonBody(req, 262144);
      const reply = result => json({ jsonrpc: "2.0", id: m?.id ?? null, result });
      try {
        if (m?.method === "initialize") return reply({ protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: APP_NAME, version: VERSION } });
        if (m?.method === "tools/list") return reply({ tools: TOOLS });
        if (m?.method === "tools/call") { const out = await callTool(env, m.params?.name, m.params?.arguments || {});
          return reply({ content: [{ type: "text", text: JSON.stringify(out, null, 2) }] }); }
        return json({ jsonrpc: "2.0", id: m?.id ?? null, error: { code: -32601, message: "method not found" } });
      } catch (e) {
        const known = e.code || e.status;
        const structured = { error: {
          code: e.code || (e.status ? `google_${e.status}` : "internal"),
          message: known ? redactSecrets(String(e.message || e)).slice(0, 500) : "internal error",
          retryable: !!e.retryable || e.status === 429 || e.status >= 500 } };
        return reply({ content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured, isError: true }); } }
    // Unknown path: require MCP bearer before revealing the endpoint list.
    const gate = authGate(req, env, "mcp");
    if (gate) return gate;
    return json({ service: "gbp-api", app: APP_NAME, version: VERSION,
      endpoints: ["/health", "/demo", "/dashboard", "/docs", "/openapi.json", "/gbp", "/gbp/privacy", "/connect", "/oauth/callback", "/mcp", "/approvals", "/connect-link", "/pubsub"] });
  } catch (e) {
    if (e.code === "payload_too_large" || e.code === "invalid_json")
      return json({ error: { code: e.code, message: e.message, retryable: false } }, e.code === "payload_too_large" ? 413 : 400);
    return json({ error: { code: "internal", message: "internal error", retryable: true } }, 500);
  }
  }
};
