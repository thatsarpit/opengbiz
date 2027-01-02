// Cloudflare Worker: multi-client GBP MCP server + OAuth connect + Pub/Sub receiver.
// Secrets (wrangler secret put): GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET,
//   MCP_BEARER_TOKEN (agent/MCP only), APPROVAL_BEARER_TOKEN (human approval +
//   connect-link creation; MUST differ from MCP token, never given to the agent),
//   TOKEN_ENCRYPTION_KEY (base64 32 bytes), PUBSUB_SECRET (optional; /pubsub is
//   disabled until set — OR set BOTH PUBSUB_OIDC_AUDIENCE +
//   PUBSUB_OIDC_SERVICE_ACCOUNT to require Google-signed OIDC push instead;
//   when either OIDC var is set the shared secret is never accepted),
//   DASHBOARD_BEARER_TOKEN (human viewer login for the
//   read-only live dashboard at /app; MUST differ from MCP + approval tokens).
//   CRON_BEARER_TOKEN (optional, >=32 chars, distinct from every other token;
//   enables POST /internal/cron/run-scheduled for external schedulers).
//   Commercial tenancy/billing (optional, gated OFF by default):
//   TENANCY_ENABLED="true" + draft migration 0012 enables tenant sessions;
//   BILLING_WEBHOOKS_ENABLED="true" + PADDLE_WEBHOOK_SECRET /
//   RAZORPAY_WEBHOOK_SECRET (distinct from every lane above) enables the
//   webhook receivers. No provider API keys are used by this Worker.
//   Bindings: DB (D1). Cron publishes approved scheduled posts.
import { makeClient, refreshAccessToken, summarizeReviews, compactReview, replyGuardrails, SCOPE,
  PERFORMANCE_METRICS, normalizePerformance, normalizeKeywords } from "./gbp.mjs";
import { demoClient, isDemo, DEMO_CLIENT, DEMO_ACCOUNT_LOCATION, DEMO_LOCATION } from "./mock.mjs";
import { weeklyReport } from "./report.mjs";
import { APP_NAME, VERSION } from "./config.mjs";
import { bulkDrafts, TEMPLATE_CATALOG, DEFAULT_VOICE } from "./templates.mjs";
import { profileAudit, locationCompleteness } from "./audit-profile.mjs";
import { competitorSnapshot, DEMO_COMPETITORS } from "./competitor.mjs";
import { validatePost, validateScheduledPost, runScheduler } from "./scheduler.mjs";
import { onboardingStatus, tokenAlerts, validateMedia } from "./onboarding.mjs";
import { demoDashboardHtml, docsHtml, openApiJson } from "./pages.mjs";
import { landingHtml } from "./landing.mjs";
import { pricingForCountry } from "./pricing.mjs";
import { razorpayConfigured, paddleConfigured, createRazorpaySubscription, handleRazorpayWebhook } from "./payments.mjs";
import { startHtml } from "./start.mjs";
import { privacyHtml, termsHtml, robotsTxt, sitemapXml, FAVICON_SVG } from "./legal.mjs";
import { BENCHMARK_PATHS, benchmarkHtml } from "./benchmarks.mjs";
import { handleDashboardRoute } from "./dashboard-api.mjs";
import { stampFirstReply, clearReplyStamp, clearClientReplyStamps, listReplyStamps, mergeFirstReply } from "./reply-stamps.mjs";
import { handlePwaRoute } from "./pwa.mjs";
import { listTemplatePacks, templatePackBundle } from "./template-packs.mjs";
import { SWITCHER_PATHS, switcherHtml } from "./switcher-pages.mjs";
import { listSwitcherVendors } from "./switcher-import.mjs";
import { parseDemoDraftInput, demoDraft, tryHtml } from "./demo-draft.mjs";
import { clientReportDemoHtml } from "./client-report.mjs";
import { reviewRequestKit, REVIEW_REQUEST_LANGUAGES } from "./review-request.mjs";
import { handleTenantRoute, handleBillingWebhookRoute } from "./tenant-api.mjs";
import { tenancyEnabled } from "./tenancy.mjs";
import { billingWebhooksEnabled } from "./billing.mjs";
import { insertProposal, getProposal, listProposals, claimProposalDecision, proposalFloodCheck, MAX_PENDING_PER_CLIENT,
  publicProposal, proposalStatus, PROPOSAL_STATUSES, getConnectionEpoch, assertProposalCurrentEpoch,
  insertApprovalRecord, consumeApprovalRecord, epochMigrationRequiredError } from "./proposals.mjs";
import { listPostsOperator, POST_LIST_FILTERS, POST_LIST_SORTS } from "./posts-operator.mjs";
import { bindingChecklist, checklistText } from "./onboarding-checklist.mjs";
import { verifyPubsubRequest, createGoogleJwksResolver, parsePubsubEnvelope } from "./pubsub-oidc.mjs";
import { handleOAuthRoute, resolveMcpPrincipal, requiredScopeForTool,
  insufficientScope, oauthConfigured, sha256Hex } from "./oauth.mjs";
import { resolveScopedPrincipal, assertPrincipalClient, filterScopedClients,
  issueScopedToken } from "./scoped-tokens.mjs";
import { snapshotFromReport, saveSnapshot, previousSnapshot, listSnapshots } from "./report-snapshots.mjs";
import { CRON_PATH, cronTokenConfigured, cronCounts, lastCronRunAt, cronStale } from "./cron.mjs";
import { filterReviews, ratingTrend, REVIEW_FILTERS, REVIEW_SORTS } from "./insights.mjs";
import { bearerOk, secretConfigured, timingSafeEqualStr, canonicalStringify, redactSecrets,
  isClientId, isAccountName, isLocationName, isAccountLocation, isReviewId, isPostName,
  isMediaName, isPubsubTopic, isPublicHttpsUrl, createRateLimiter, signState, verifyState,
  clampInt, findUnsafeUrls, connectionEpochStaleError } from "./security.mjs";

// Google writes: approval-gated (separate APPROVAL_BEARER_TOKEN creates approvals).
// Internal config/queue-cancel: MCP bearer + audit only.
const WRITE_TOOLS = new Set(["gbp_reply_review","gbp_delete_reply","gbp_create_post","gbp_update_post","gbp_delete_post",
  "gbp_create_media","gbp_upload_media","gbp_delete_media","gbp_update_location","gbp_update_attributes",
  "gbp_set_notifications","gbp_schedule_post","gbp_disconnect_client"]);
const DESTRUCTIVE_TOOLS = new Set(["gbp_delete_reply","gbp_delete_post","gbp_delete_media","gbp_disconnect_client"]);
const LOCAL_ONLY_TOOLS = new Set(["gbp_health","gbp_list_clients","gbp_client_status","gbp_token_alerts","gbp_list_proposals","gbp_list_scheduled_posts","gbp_reply_templates","gbp_list_report_snapshots"]);
const INTERNAL_WRITE_TOOLS = new Set(["gbp_set_client_voice","gbp_cancel_scheduled_post","gbp_propose_write","gbp_save_report_snapshot"]);
function toolAnnotations(name, title) {
  const write = WRITE_TOOLS.has(name) || INTERNAL_WRITE_TOOLS.has(name);
  // Bounded to the connected GBP account(s): openWorldHint false, except the
  // competitor snapshot which reads caller-supplied public data. Directory
  // rules want title + every hint explicit on every tool.
  return { title, readOnlyHint: !write, destructiveHint: DESTRUCTIVE_TOOLS.has(name),
    idempotentHint: !write, openWorldHint: name === "gbp_competitor_snapshot" };
}
const OPT = ["approval_id","summary_only","limit","offset","unreplied_only","metrics","account_location",
  "location","label","days","voice","competitors","you","start","end","start_month","end_month","status","update_mask","account",
  "filter","q","sort","min_stars","max_stars","ttl_hours","reason","topic_type","language"];
const TOOLS = [
  ["gbp_list_clients","List connected clients with token status",{}],
  ["gbp_client_status","Per-client token/health status",{client_id:"string"}],
  ["gbp_health","Worker + clients health summary",{}],
  ["gbp_token_alerts","Clients whose token is expiring + action (alerts data)",{}],
  ["gbp_onboarding_status","Client onboarding checklist: connected/token/accounts/locations/reviews + next step",{client_id:"string",account:"string",account_location:"string"}],
  ["gbp_list_accounts","List GBP accounts for a client",{client_id:"string"}],
  ["gbp_list_locations","List locations for account",{client_id:"string",account:"accounts/{id}"}],
  ["gbp_list_reviews","Reviews summary + compact page (summary_only, limit, offset, unreplied_only, filter all|unreplied|low|replied, q search, sort priority|newest|oldest|stars_desc|stars_asc, min_stars/max_stars; response adds unreplied_count + rating trend over fetched reviews, sample-capped when truncated)",{client_id:"string",account_location:"accounts/{id}/locations/{id}",summary_only:"boolean",limit:"number",offset:"number",unreplied_only:"boolean",filter:"string",q:"string",sort:"string",min_stars:"number",max_stars:"number"}],
  ["gbp_draft_replies","Bulk reply DRAFTS for unreplied reviews, low-star first, per client voice/language (en/hinglish/hi). Drafts only; post via approval-gated gbp_reply_review.",{client_id:"string",account_location:"string",voice:"object",limit:"number"}],
  ["gbp_reply_templates","Template catalog + saved client voice",{client_id:"string"}],
  ["gbp_set_client_voice","Save client reply voice (tone/language/signoff/business_name). Internal config, bearer+audit.",{client_id:"string",voice:"object"}],
  ["gbp_profile_audit","Profile completeness audit 0-100: hours/photos/description/website/phone/categories/posts/replies + fixes",{client_id:"string",account:"string",account_location:"string",location:"string"}],
  ["gbp_competitor_snapshot","Competitor snapshot from PUBLIC caller-supplied data only, labelled per row + gaps. Demo sample if client_id=demo and no competitors passed.",{client_id:"string",you:"object",competitors:"array"}],
  ["gbp_performance","Daily metrics: impressions/calls/directions/website clicks",{client_id:"string",location:"locations/{id}",metrics:"array",start:"YYYY-MM-DD",end:"YYYY-MM-DD"}],
  ["gbp_search_keywords","Monthly search keywords",{client_id:"string",location:"locations/{id}",start_month:"YYYY-MM",end_month:"YYYY-MM"}],
  ["gbp_weekly_report","Weekly summary report (text + structured) returned via MCP; no built-in email or messaging sender — delivery is up to you. client_id=demo works with sample data, no Google needed.",{client_id:"string",account_location:"string",location:"string",label:"string",days:"number"}],
  ["gbp_list_posts","List local posts",{client_id:"string",account_location:"string"}],
  ["gbp_posts_operator","Read-only operator view: scheduled queue + published Google posts for one location, merged/filtered/sorted (filter all|scheduled|published|queued|due|publishing|failed|cancelled|live|rejected|processing, sort operator|publish_asc|publish_desc|newest|oldest, q search, topic_type). Counts cover fetched rows only; unknown post state is never shown as live.",{client_id:"string",account_location:"string",filter:"string",sort:"string",status:"string",q:"string",topic_type:"string",limit:"number",offset:"number"}],
  ["gbp_list_media","List profile media",{client_id:"string",account_location:"string"}],
  ["gbp_review_request_kit","Compliant review-request kit for one location: Google-issued review link (metadata.newReviewUri, else writereview from placeId), same-ask message en/hinglish/hi, share links, QR payload. Prepares only — sends nothing; no star-gating or incentives.",{client_id:"string",account_location:"string",location:"string",language:"string"}],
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
  ["gbp_set_notifications","WRITE approval-gated: set Pub/Sub notification topic (events are stored by /pubsub; no alert is sent yet)",{client_id:"string",account:"accounts/{id}",pubsub_topic:"projects/{p}/topics/{t}",approval_id:"string"}],
  ["gbp_propose_write","Propose an exact write payload for human decision (approval queue). Creates a pending proposal only — NOT an approval, nothing executes. A human approves/rejects with the approval token (POST /proposals/{id}/approve|reject); approval mints the usual hash-bound single-use 15-min approval.",{tool:"string",payload:"object",ttl_hours:"number"}],
  ["gbp_list_proposals","List approval-queue proposals (status pending|approved|rejected|expired, optional client_id). Read-only; deciding needs the human-held approval token.",{client_id:"string",status:"string",limit:"number"}],
  ["gbp_save_report_snapshot","Save a PII-stripped weekly-report snapshot for this client/location so future reports delta against it. Internal write, bearer+audit; demo never persisted.",{client_id:"string",account_location:"string",location:"string",label:"string",days:"number"}],
  ["gbp_list_report_snapshots","List saved report snapshots for a client (newest first).",{client_id:"string",limit:"number"}],
  ["gbp_disconnect_client","WRITE approval-gated: disconnect a client — revoke its Google grant (best effort), delete the stored refresh token, mark revoked, cancel queued scheduled posts and pending proposals. Reconnect needs a fresh signed connect link.",{client_id:"string",reason:"string",approval_id:"string"}],
].map(([name,description,props])=>({name,description,inputSchema:{type:"object",
  properties:Object.fromEntries(Object.entries(props).map(([k,v])=>[k,{type:v==="array"?"array":v==="boolean"?"boolean":v==="number"?"number":v==="object"?"object":"string"}])),
  required:Object.keys(props).filter(k=>!OPT.includes(k))},
  title:name.replace(/^gbp_/,"").replace(/_/g," ").replace(/\b\w/g,c=>c.toUpperCase()),
  annotations:toolAnnotations(name, name.replace(/^gbp_/,"").replace(/_/g," ").replace(/\b\w/g,c=>c.toUpperCase()))}));
const SUPPORTED_TOOLS = new Set(TOOLS.map(t => t.name));
// Exact top-level keys each approval-gated write may carry (approval_id is added
// only at execution time, never inside the approved payload). Unknown keys are
// rejected at mint AND execution: nothing hash-bound may be invisible/unexecuted.
const WRITE_PAYLOAD_KEYS = {
  gbp_reply_review: ["client_id","account_location","review_id","comment"],
  gbp_delete_reply: ["client_id","account_location","review_id"],
  gbp_create_post: ["client_id","account_location","post"],
  gbp_update_post: ["client_id","post_name","post","update_mask"],
  gbp_delete_post: ["client_id","post_name"],
  gbp_schedule_post: ["client_id","account_location","post","publish_at"],
  gbp_create_media: ["client_id","account_location","media"],
  gbp_upload_media: ["client_id","account_location","media"],
  gbp_delete_media: ["client_id","media_name"],
  gbp_update_location: ["client_id","location","patch","update_mask"],
  gbp_update_attributes: ["client_id","location","attributes"],
  gbp_set_notifications: ["client_id","account","pubsub_topic"],
  gbp_disconnect_client: ["client_id","reason"],
};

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
  "cache-control": "no-store", "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=()" };
const json = (o, s = 200, extraHeaders = {}) => new Response(JSON.stringify(o),
  { status: s, headers: { "content-type": "application/json", ...SEC_HEADERS, ...extraHeaders } });
// CSP: no external resources anywhere. Only the dashboard (first-party inline
// UI script, all interpolated data escaped) may run inline script.
const html = (s, { script = false, cache = false, connect = false } = {}) => new Response(s, { headers: { "content-type": "text/html;charset=utf-8", ...SEC_HEADERS,
  ...(cache ? { "cache-control": "public, max-age=300, stale-while-revalidate=3600" } : {}),
  "content-security-policy": `default-src 'none'; style-src 'unsafe-inline';${script ? " script-src 'unsafe-inline';" : ""}${connect ? " connect-src 'self';" : ""} img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` } });
const text = (s, status = 200) => new Response(s,
  { status, headers: { "content-type": "text/plain;charset=utf-8", ...SEC_HEADERS } });
async function sha256(s) { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join(""); }
function err(code, message, retryable = false) { const e = new Error(message); e.code = code; e.retryable = retryable; return e; }
const invalid = msg => err("invalid_argument", msg);
// Canonical origin for OAuth redirect + connect links. With an alias domain
// (e.g. opengbiz.example.com) serving the same Worker, Google only accepts the
// registered redirect URI, so connect flows must always use the canonical
// host. Unset = request origin (single-host installs unchanged).
function canonicalOrigin(env, url) {
  const raw = String(env.CANONICAL_ORIGIN || "").trim();
  if (!raw) return url.origin;
  let u; try { u = new URL(raw); } catch { throw err("server_misconfigured", "CANONICAL_ORIGIN must be an https origin"); }
  if (u.protocol !== "https:" || u.pathname !== "/" || u.search || u.hash || u.username || u.password)
    throw err("server_misconfigured", "CANONICAL_ORIGIN must be an https origin");
  return u.origin;
}

// Best-effort in-isolate rate limits (see security.mjs note; add a Cloudflare
// WAF rate-limiting rule for hard enforcement across isolates/colos).
const limiters = {
  authFail: createRateLimiter({ limit: 30, windowMs: 10 * 60e3 }),
  mcp: createRateLimiter({ limit: 300, windowMs: 60e3 }),
  approvals: createRateLimiter({ limit: 30, windowMs: 60e3 }),
  proposals: createRateLimiter({ limit: 60, windowMs: 60e3 }),
  connect: createRateLimiter({ limit: 30, windowMs: 60e3 }),
  pubsub: createRateLimiter({ limit: 120, windowMs: 60e3 }),
  oauthRegister: createRateLimiter({ limit: 10, windowMs: 3600e3 }),
  oauthAuthorize: createRateLimiter({ limit: 30, windowMs: 60e3 }),
  oauthToken: createRateLimiter({ limit: 60, windowMs: 60e3 }),
  oauthAdmin: createRateLimiter({ limit: 30, windowMs: 60e3 }),
  demoDraft: createRateLimiter({ limit: 20, windowMs: 3600e3 }), // public paste-a-review preview
};
const clientIp = req => req.headers.get("cf-connecting-ip") || "unknown"; // never trust spoofable XFF
// Pub/Sub OIDC (opt-in): lazy per-isolate Google JWKS resolver with cache.
let pubsubJwksResolver = null;
const getPubsubJwksResolver = () =>
  (pubsubJwksResolver ??= createGoogleJwksResolver());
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
  // Atomic consume incl. connection-epoch check (migration 0007): an approval
  // minted under a previous connection can never execute after disconnect/
  // reconnect. migration_required propagates (503 at HTTP layer).
  const consumed = await consumeApprovalRecord(env,
    { id: approval_id, payloadHash: hash, clientId: args.client_id });
  if (!consumed)
    throw err("approval_invalid", "write blocked: approval invalid/expired/mismatched/already used");
}
// --- Wave E: proposals + disconnect -----------------------------------------
// Creating a proposal validates the exact payload exactly like approval mint
// (guardrails, binding, unknown keys) but grants nothing: status stays
// pending until the human-held approval bearer decides.
async function createProposal(env, tool, payload, ttlHours) {
  if (!WRITE_TOOLS.has(tool) || !SUPPORTED_TOOLS.has(tool))
    throw invalid("tool must be an approval-gated write tool");
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw invalid("payload must be an object (exact write arguments, without approval_id)");
  const validated = await validateWriteArgs(env, tool, payload, { mint: true });
  const id = crypto.randomUUID();
  const canonical = canonicalStringify({ tool, payload });
  const preview = approvalPreview(tool, payload);
  const payloadHash = await sha256(canonical);
  const flood = await proposalFloodCheck(env, payload.client_id, payloadHash, validated.connectionEpoch);
  if (flood.duplicateId)
    return { proposal_id: flood.duplicateId, status: "pending", tool,
      client_id: payload.client_id, connection_epoch: validated.connectionEpoch,
      duplicate: true, preview, payload,
      canonical_payload: canonical, expires_at: flood.duplicateExpiresAt,
      note: "Identical proposal already pending — returning it instead of flooding the queue. NOT an approval." };
  if (flood.pending >= MAX_PENDING_PER_CLIENT)
    throw err("proposal_queue_full",
      `client ${payload.client_id} already has ${flood.pending} pending proposals (cap ${MAX_PENDING_PER_CLIENT}); a human must decide some first`);
  const expiresAt = await insertProposal(env, { id, clientId: payload.client_id, tool,
    payload, payloadHash, preview, ttlHours, connectionEpoch: validated.connectionEpoch });
  await audit(env, payload.client_id, "proposal_created", `${tool} ${id}`);
  return { proposal_id: id, status: "pending", tool, client_id: payload.client_id,
    connection_epoch: validated.connectionEpoch,
    client_label: validated.binding.label, preview, payload, canonical_payload: canonical,
    expires_at: expiresAt,
    binding: { mode: validated.binding.mode, allowed_resources: validated.binding.allowed,
      matched: validated.binding.matched },
    warnings: validated.binding.mode === "legacy_unbound"
      ? [`WARNING: client ${payload.client_id} has no location allowlist (legacy unbound) — approver must verify the target belongs to this client.`] : [],
    note: "Proposal only — NOT an approval. Nothing executes until a human approves with the approval token (POST /proposals/{id}/approve), which mints a hash-bound, single-use, 15-minute approval for this exact payload." };
}
// Mint the existing exact-payload approval (shared by POST /approvals and
// proposal approval so both paths produce identical semantics + response).
async function mintApproval(env, tool, payload, validated, presetId = null) {
  const id = presetId || crypto.randomUUID();
  const canonical = canonicalStringify({ tool, payload });
  if (!presetId) {
    await insertApprovalRecord(env, { id, payloadHash: await sha256(canonical),
      expiresAt: new Date(Date.now() + 15 * 60e3).toISOString(),
      clientId: payload.client_id, connectionEpoch: validated.connectionEpoch });
    await audit(env, payload.client_id, "approval_created", tool);
  }
  const target = payload.account_location || payload.location || payload.post_name ||
    payload.media_name || payload.account || null;
  const preview = approvalPreview(tool, payload);
  const executed_payload = { ...payload,
    ...(validated.mediaNorm ? { media: validated.mediaNorm } : {}),
    ...(tool === "gbp_update_post" ? { update_mask: payload.update_mask || "summary" } : {}) };
  const binding = validated.binding;
  return { approval_id: id, expires_in_minutes: 15, tool, client_id: payload.client_id,
    connection_epoch: validated.connectionEpoch ?? null,
    client_label: binding.label, target, preview, payload, canonical_payload: canonical,
    executed_payload,
    binding: { mode: binding.mode, allowed_resources: binding.allowed, matched: binding.matched },
    warnings: binding.mode === "legacy_unbound"
      ? [`WARNING: client ${payload.client_id} has no location allowlist (legacy unbound) — verify ${target} belongs to this client, then set one via POST /client-bindings.`] : [],
    summary: `${tool} for client ${payload.client_id}${binding.label ? ` (${binding.label})` : ""}${target ? ` on ${target}` : ""}: ${preview} — verify this is the intended business + exact content (full payload below) before the agent executes.` };
}
// Disconnect: revoke the Google grant (best effort), delete the stored token
// value, mark revoked, cancel queued posts + pending proposals. The client
// row stays for audit history; reconnect mints a fresh signed connect link.
async function disconnectClient(env, clientId, reason) {
  const row = await env.DB.prepare(
    "SELECT id,label,refresh_token_enc,revoked FROM gbp_clients WHERE id=?").bind(clientId).first();
  if (!row) throw err("unknown_client", `unknown client ${clientId}`);
  if (row.revoked) return { client_id: clientId, label: row.label, revoked: true,
    already_revoked: true, token_deleted: !row.refresh_token_enc,
    note: "Client was already disconnected; stored token is deleted." };
  let googleRevoked = false;
  try { const refresh = await dec(env, clientId, row.refresh_token_enc);
    await revokeGoogleToken(refresh); googleRevoked = true; } catch { /* token already unusable */ }
  try {
    // Bump the connection epoch in the same statement: every approval/proposal
    // stamped before this disconnect becomes unexecutable atomically.
    await env.DB.prepare(`UPDATE gbp_clients SET revoked=1, refresh_token_enc='',
      connection_epoch=COALESCE(connection_epoch,1)+1 WHERE id=?`)
      .bind(clientId).run();
  } catch (e) {
    if (/no such column|has no column/i.test(String(e.message || e)))
      throw epochMigrationRequiredError();
    throw e; }
  let cancelledPosts = 0, cancelledProposals = 0;
  try { const r = await env.DB.prepare(
    "UPDATE gbp_scheduled_posts SET status='cancelled' WHERE client_id=? AND status='queued'")
    .bind(clientId).run(); cancelledPosts = r.meta?.changes || 0; } catch {}
  try { const r = await env.DB.prepare(
    `UPDATE gbp_proposals SET status='rejected', decision_note='client disconnected',
       decided_at=CURRENT_TIMESTAMP WHERE client_id=? AND status='pending'`)
    .bind(clientId).run(); cancelledProposals = r.meta?.changes || 0; } catch { /* pre-0006 */ }
  await clearClientReplyStamps(env, clientId); // best-effort, pre-0014 safe
  await audit(env, clientId, "client_disconnected",
    `token deleted, revoked${reason ? ` (${String(reason).slice(0, 120)})` : ""}`);
  return { client_id: clientId, label: row.label, revoked: true, already_revoked: false,
    token_deleted: true, google_grant_revoke_attempted: googleRevoked,
    cancelled_scheduled_posts: cancelledPosts, cancelled_pending_proposals: cancelledProposals,
    note: "Stored refresh token deleted and client marked revoked. Reconnect via POST /connect-link (approval bearer) if needed." };
}
const LOCATION_MASK_FIELDS = new Set(["title","phoneNumbers","websiteUri","regularHours","specialHours",
  "profile.description","categories","storefrontAddress","serviceArea","openInfo","labels","latlng","metadata"]);
const POST_MASK_FIELDS = new Set(["summary","callToAction","media","event","offer","topicType","alertType","languageCode"]);
const PATCH_KEYS = new Set(["name","title","phoneNumbers","websiteUri","regularHours","specialHours",
  "profile","categories","storefrontAddress","serviceArea","openInfo","labels","latlng","metadata"]);
const MEDIA_KEYS = new Set(["sourceUrl","source_url","mediaFormat","category","locationAssociation","description"]);
const ATTRIBUTE_KEYS = new Set(["name","valueType","values","uriValues","repeatedEnumValues"]);
const rejectUnknownKeys = (obj, allowed, what) => {
  const bad = Object.keys(obj || {}).filter(k => !allowed.has(k));
  if (bad.length) throw invalid(`${what} contains unknown field(s): ${bad.join(", ")}`);
};

// --- M2 client -> account/location binding (tenant confusion) ---
// gbp_clients.allowed_resources (migration 0005) is a JSON array of resource
// names: "accounts/{id}", "locations/{id}" or "accounts/{id}/locations/{id}".
// Semantics, deliberately backwards-compatible for existing deployments:
//   NULL / column absent (pre-migration) = legacy UNBOUND: allowed, but the
//     approval preview carries an explicit warning so the human checks target.
//   [] = bound to nothing (deny every targeted read/write; lockdown).
//   non-empty = enforced on writes (mint + execution), targeted reads, and
//     scheduled-post publish. A locations/{id} entry matches that location
//     under any account; an accounts/{id} entry matches everything under it
//     (explicit operator choice); an account_location entry is exact.
// Corrupt JSON fails closed. Set/clear via POST /client-bindings (approval bearer).
export function parseAllowedResources(raw) {
  if (raw === null || raw === undefined) return null; // legacy unbound
  let v; try { v = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { v = undefined; }
  if (!Array.isArray(v) || !v.every(x => isAccountName(x) || isLocationName(x) || isAccountLocation(x)))
    throw err("tenant_binding_invalid", "stored allowed_resources is corrupt; fix it via POST /client-bindings");
  return [...new Set(v)];
}
export function resourceMatches(allowed, target) {
  if (!allowed || !target) return false;
  const al = target.match(/^(accounts\/[^/]+)\/(locations\/[^/]+)(?:\/|$)/);
  if (al) return allowed.includes(`${al[1]}/${al[2]}`) || allowed.includes(al[2]) || allowed.includes(al[1]);
  if (isLocationName(target))
    return allowed.includes(target) || allowed.some(x => x.endsWith(`/${target}`));
  if (isAccountName(target))
    return allowed.includes(target) || allowed.some(x => x.startsWith(`${target}/`));
  return false;
}
async function clientBinding(env, clientId) {
  // Pre-migration DBs have no allowed_resources column: treat as legacy unbound
  // instead of breaking every call (enforcement starts once 0005 + a binding exist).
  try {
    const row = await env.DB.prepare(
      "SELECT id,label,allowed_resources FROM gbp_clients WHERE id=? AND revoked=0").bind(clientId).first();
    if (!row) return { exists: false, label: null, allowed: null, mode: "unknown_client" };
    const allowed = parseAllowedResources(row.allowed_resources);
    return { exists: true, label: row.label || null, allowed,
      mode: allowed === null ? "legacy_unbound" : "bound" };
  } catch (e) {
    if (e.code === "tenant_binding_invalid") throw e;
    // Only a missing column (pre-0005 DB) is legacy; any other DB failure
    // fails closed rather than silently dropping tenant enforcement.
    if (/no such column|has no column/i.test(String(e.message || e)))
      return { exists: null, label: null, allowed: null, mode: "legacy_unbound" };
    throw err("tenant_binding_unavailable", "client binding could not be loaded; refusing targeted access");
  }
}
function enforceBinding(binding, clientId, targets) {
  const list = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
  if (!binding || binding.mode !== "bound") return { ...binding, targets: list, matched: null };
  for (const t of list)
    if (!resourceMatches(binding.allowed, t))
      throw err("tenant_binding_mismatch",
        `client ${clientId} is not bound to ${t}; refusing cross-client target (fix via POST /client-bindings if intended)`);
  return { ...binding, targets: list, matched: list.length > 0 };
}
async function enforceClientBinding(env, clientId, targets) {
  if (isDemo(clientId) || !isClientId(clientId)) return null;
  return enforceBinding(await clientBinding(env, clientId), clientId, targets);
}

// Human-readable, redacted preview of exactly what an approval authorizes.
// M1: NO clipping — every executed field is shown in full (the /approvals
// response also carries the full canonical payload + executed_payload).
function approvalPreview(tool, p) {
  const full = v => redactSecrets(typeof v === "string" ? v : JSON.stringify(v ?? null));
  const postLines = post => [
    `topicType=${post?.topicType || "STANDARD"}`,
    post?.languageCode ? `languageCode=${post.languageCode}` : null,
    post?.alertType ? `alertType=${post.alertType}` : null,
    `summary="${full(post?.summary ?? "")}"`,
    post?.callToAction ? `callToAction=${full(post.callToAction)}` : null,
    post?.media ? `media=${full(post.media)}` : null,
    post?.event ? `event=${full(post.event)}` : null,
    post?.offer ? `offer=${full(post.offer)}` : null,
  ].filter(Boolean).join(" ");
  switch (tool) {
    case "gbp_reply_review": return `reply to review ${p.review_id} on ${p.account_location}: "${full(p.comment)}"`;
    case "gbp_delete_reply": return `delete reply on review ${p.review_id} on ${p.account_location}`;
    case "gbp_create_post": return `create post on ${p.account_location}: ${postLines(p.post)}`;
    case "gbp_schedule_post": return `schedule post on ${p.account_location} at ${p.publish_at}: ${postLines(p.post)}`;
    case "gbp_update_post": return `update post ${p.post_name} fields ${p.update_mask || "summary (default — only summary executes)"}: ${postLines(p.post)}`;
    case "gbp_delete_post": return `delete post ${p.post_name}`;
    case "gbp_create_media": case "gbp_upload_media": {
      const cat = p.media?.locationAssociation?.category || p.media?.category || "ADDITIONAL (default)";
      return `upload ${cat} photo to ${p.account_location} from ${full(p.media?.sourceUrl || p.media?.source_url)}` +
        (p.media?.description ? ` description="${full(p.media.description)}"` : " (no description)"); }
    case "gbp_delete_media": return `delete media ${p.media_name}`;
    case "gbp_update_location": return `patch ${p.location} fields ${p.update_mask}: ${full(p.patch)}`;
    case "gbp_update_attributes": return `patch ${p.location} attributes: ${full(p.attributes)}`;
    case "gbp_set_notifications": return `set Pub/Sub alerts on ${p.account} to ${full(p.pubsub_topic)}`;
    case "gbp_disconnect_client": return `DISCONNECT client ${p.client_id}: revoke Google grant, delete stored token, mark revoked, cancel queued posts + pending proposals${p.reason ? ` (reason: ${full(p.reason)})` : ""}`;
    default: return full(p);
  }
}
// Targets a write touches, for binding enforcement + preview.
function writeTargets(name, a) {
  return [a.account_location, a.location, a.post_name, a.media_name, a.account].filter(Boolean);
}
async function validateWriteArgs(env, name, a, { mint = false } = {}) {
  if (!isClientId(a.client_id)) throw invalid("client_id must be a lowercase slug");
  const allowedKeys = new Set(WRITE_PAYLOAD_KEYS[name] || []);
  if (!mint) allowedKeys.add("approval_id"); // execution args carry it; approved payload must not
  rejectUnknownKeys(a, allowedKeys, `${name} payload`);
  const row = await env.DB.prepare("SELECT id,label FROM gbp_clients WHERE id=? AND revoked=0").bind(a.client_id).first();
  if (!row) throw err("unknown_client", `unknown/revoked client ${a.client_id}`);
  const needAL = () => { if (!isAccountLocation(a.account_location)) throw invalid("account_location must be accounts/{id}/locations/{id}"); };
  let mediaNorm = null;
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
    case "gbp_create_post": case "gbp_schedule_post": {
      needAL();
      if (a.post?.name !== undefined) throw invalid("post.name must be omitted when creating a post");
      const e = name === "gbp_schedule_post" ? validateScheduledPost(a.post, a.publish_at) : validatePost(a.post);
      if (e.length) throw (name === "gbp_schedule_post" ? err("invalid_scheduled_post", e.join("; ")) : invalid(e.join("; ")));
      break; }
    case "gbp_update_post": {
      if (!isPostName(a.post_name)) throw invalid("post_name must be accounts/{id}/locations/{id}/localPosts/{id}");
      if (a.post?.name !== undefined && a.post.name !== a.post_name)
        throw invalid("post.name must equal post_name (body/URL target mismatch)");
      const e = validatePost(a.post); if (e.length) throw invalid(e.join("; "));
      if (a.update_mask !== undefined &&
          (!String(a.update_mask).trim() || !String(a.update_mask).split(",").every(f => POST_MASK_FIELDS.has(f.trim()))))
        throw invalid("update_mask contains a field that is not allowed");
      break; }
    case "gbp_delete_post":
      if (!isPostName(a.post_name)) throw invalid("post_name invalid"); break;
    case "gbp_create_media": case "gbp_upload_media": {
      needAL();
      if (!a.media || typeof a.media !== "object" || Array.isArray(a.media)) throw invalid("media must be an object");
      rejectUnknownKeys(a.media, MEDIA_KEYS, "media");
      if (a.media.locationAssociation !== undefined)
        rejectUnknownKeys(a.media.locationAssociation, new Set(["category"]), "media.locationAssociation");
      const v = validateMedia(a.media);
      if (v.errors.length) throw err("invalid_media", v.errors.join("; "));
      mediaNorm = v.normalized; break; }
    case "gbp_delete_media":
      if (!isMediaName(a.media_name)) throw invalid("media_name must be accounts/{id}/locations/{id}/media/{id}"); break;
    case "gbp_update_location": {
      if (!isLocationName(a.location)) throw invalid("location must be locations/{id}");
      if (!a.patch || typeof a.patch !== "object" || Array.isArray(a.patch)) throw invalid("patch must be an object");
      rejectUnknownKeys(a.patch, PATCH_KEYS, "patch");
      if (a.patch.name !== undefined && a.patch.name !== a.location)
        throw invalid("patch.name must equal location (body/URL target mismatch)");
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
      for (const x of a.attributes) rejectUnknownKeys(x, ATTRIBUTE_KEYS, "attribute");
      if (JSON.stringify(a.attributes).length > 16384) throw invalid("attributes over 16KB");
      { const bad = findUnsafeUrls(a.attributes, "attributes");
        if (bad.length) throw invalid(`unsafe URL in ${bad.join(", ")}: public https only`); }
      break; }
    case "gbp_set_notifications":
      if (!isAccountName(a.account)) throw invalid("account must be accounts/{id}");
      if (!isPubsubTopic(a.pubsub_topic)) throw invalid("pubsub_topic must be projects/{p}/topics/{t}");
      break;
    case "gbp_disconnect_client":
      if (a.reason !== undefined && (typeof a.reason !== "string" || a.reason.length > 500))
        throw invalid("reason must be a string, max 500 chars");
      break;
  }
  // Binding last (after format checks): a cross-client target never mints and
  // never consumes an approval. Label from the client row for the preview.
  const binding = enforceBinding(await clientBinding(env, a.client_id), a.client_id, writeTargets(name, a));
  // Mint path stamps the current connection epoch (migration 0007), fail
  // closed: revoked/missing client or a null/corrupt epoch never mints, and a
  // pre-0007 DB throws migration_required instead of minting unstamped.
  // Execution path needs no stamp — consumeApprovalRecord checks atomically.
  let connectionEpoch = null;
  if (mint || name === "gbp_schedule_post") {
    const current = await getConnectionEpoch(env, a.client_id);
    if (!current || current.revoked || current.epoch === null)
      throw connectionEpochStaleError(
        "client connection is revoked or has no valid connection epoch; reconnect before proposing/approving writes");
    connectionEpoch = current.epoch;
  }
  return { mediaNorm, connectionEpoch,
    binding: { ...binding, label: binding.label || row.label || null } };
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
async function callTool(env, name, a, principal = { type: "static" }) {
  const started = Date.now();
  a = (a && typeof a === "object" && !Array.isArray(a)) ? a : {};
  try {
    if (!SUPPORTED_TOOLS.has(name)) throw err("unknown_tool", `unknown tool ${String(name).slice(0, 64)}`);
    assertPrincipalClient(principal, name, a); // scoped tokens: before validate/consume
    if (WRITE_TOOLS.has(name) && isDemo(a.client_id)) throw err("demo_read_only", "demo client is read-only sample data");
    let mediaNorm = null, scheduleEpoch = null;
    if (WRITE_TOOLS.has(name)) { ({ mediaNorm, connectionEpoch: scheduleEpoch } = await validateWriteArgs(env, name, a)); await consumeApproval(env, name, a); }
    else if (!isDemo(a.client_id) && isClientId(a.client_id) &&
             (a.account_location || a.location || a.account))
      // M2 reads: a bound client may only read its own account/location(s).
      // Checked before any Google call; unbound/legacy clients are unchanged.
      await enforceClientBinding(env, a.client_id, [a.account_location, a.location, a.account]);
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
        clients: filterScopedClients(principal, results).map(r => ({ id: r.id, label: r.label, revoked: !!r.revoked, ...tokenStatus(env, r) })) }; }
    else if (name === "gbp_list_clients") {
      const { results } = await env.DB.prepare("SELECT id,label,google_email,created_at FROM gbp_clients WHERE revoked=0").all();
      out = [...(principal.type === "scoped" ? [] : [DEMO_CLIENT]),
        ...filterScopedClients(principal, results).map(r => ({ id: r.id, label: r.label, google_email: r.google_email, ...tokenStatus(env, r) }))]; }
    else if (name === "gbp_token_alerts") {
      const { results } = await env.DB.prepare("SELECT id,label,created_at FROM gbp_clients WHERE revoked=0").all();
      out = { alerts: tokenAlerts(filterScopedClients(principal, results).map(r => ({ id: r.id, label: r.label, ...tokenStatus(env, r) }))) }; }
    else if (name === "gbp_client_status") {
      needClient();
      if (isDemo(a.client_id)) { out = { ...DEMO_CLIENT, revoked: false, app_status: "demo", token_warning: null }; }
      else { const row = await clientRow(env, a.client_id);
        if (!row) throw err("unknown_client", `unknown client ${a.client_id}`);
        const binding = await clientBinding(env, a.client_id);
        out = { id: row.id, label: row.label, google_email: row.google_email, revoked: !!row.revoked, ...tokenStatus(env, row),
          binding: { mode: binding.mode, allowed_resources: binding.allowed },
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
      try {
        await env.DB.prepare("INSERT INTO gbp_scheduled_posts(id,client_id,account_location,post_json,publish_at,status,connection_epoch) VALUES(?,?,?,?,?,'queued',?)")
          .bind(id, a.client_id, a.account_location, JSON.stringify(a.post), new Date(a.publish_at).toISOString(), scheduleEpoch).run();
      } catch (e) {
        if (/no such column|has no column/i.test(String(e?.message || e)))
          throw err("migration_required", "apply migrations/0010_epoch_pubsub_snapshots.sql before scheduling posts");
        throw e;
      }
      out = { scheduled_id: id, status: "queued", publish_at: new Date(a.publish_at).toISOString(),
        note: "Approved at queue time; cron publishes the exact approved payload." }; }
    else if (name === "gbp_propose_write") {
      out = await createProposal(env, a.tool, a.payload, a.ttl_hours); }
    else if (name === "gbp_list_proposals") {
      if (a.status !== undefined && !PROPOSAL_STATUSES.includes(a.status))
        throw invalid(`status must be one of ${PROPOSAL_STATUSES.join("|")}`);
      if (a.client_id !== undefined && !isClientId(a.client_id))
        throw invalid("client_id must be a lowercase slug");
      const rows = await listProposals(env,
        { status: a.status || null, clientId: a.client_id || null, limit: a.limit });
      if (rows === null) throw err("migration_required",
        "proposals store unavailable: apply migrations/0006_proposals.sql first");
      const visibleRows = principal.type === "scoped"
        ? rows.filter(r => principal.clientIds.has(r.client_id)) : rows;
      out = { proposals: visibleRows, count: visibleRows.length,
        note: "Read-only. Approve/reject needs the human-held approval token: POST /proposals/{id}/approve|reject." }; }
    else if (name === "gbp_disconnect_client") {
      // Approval already consumed above (WRITE_TOOLS); payload was hash-bound.
      out = await disconnectClient(env, a.client_id, a.reason); }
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
      const approvalFlags = {
        approvalTokenSet: secretConfigured(env.APPROVAL_BEARER_TOKEN),
        approvalTokenDistinct: secretConfigured(env.APPROVAL_BEARER_TOKEN) &&
          env.APPROVAL_BEARER_TOKEN !== env.MCP_BEARER_TOKEN };
      const existingRow = isDemo(a.client_id) ? null : await clientRow(env, a.client_id);
      if (!isDemo(a.client_id) && (!existingRow || existingRow.revoked)) {
        const checklist = bindingChecklist({ client: existingRow || null, ...approvalFlags });
        out = { ...onboardingStatus({ client: existingRow || null, token: null, accounts: null, locations: null, reviewsOk: null }),
          checklist, checklist_text: checklistText(checklist) };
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
        // Binding checklist (unknown != fail): only evidence actually fetched
        // is passed; unfetched pieces stay "unknown", never failures.
        let binding;
        if (!isDemo(a.client_id)) {
          try { binding = await clientBinding(env, a.client_id); }
          catch (e) { binding = e.code === "tenant_binding_invalid" ? "corrupt" : undefined; } }
        const target = (al && isAccountLocation(al)) ? al
          : (accounts?.length && locations?.length && isLocationName(locations[0].name)
            ? `${accounts[0].name}/${locations[0].name}` : null);
        let photosCount = null;
        if (target) { try { const media = await c.listMedia(target);
          if (Array.isArray(media)) photosCount = media.length; } catch { photosCount = null; } }
        const checklist = bindingChecklist({ client, token, binding, target,
          location: locations === null ? undefined : (locations[0] ?? null),
          photosCount, reviewsOk: reviewsOk ?? undefined, ...approvalFlags });
        out = { ...onboardingStatus({ client, token, accounts, locations, reviewsOk }),
          checklist, checklist_text: checklistText(checklist) }; } }
    else {
      needClient();
      const c = await clientFor(env, a.client_id);
      switch (name) {
        case "gbp_list_accounts": {
          out = await c.listAccounts();
          const b = isDemo(a.client_id) ? null : await clientBinding(env, a.client_id);
          if (b?.mode === "bound" && Array.isArray(out))
            out = out.filter(x => resourceMatches(b.allowed, x.name));
          break; }
        case "gbp_list_locations": {
          if (!isAccountName(a.account)) throw invalid("account must be accounts/{id}");
          out = await c.listLocations(a.account);
          const b = isDemo(a.client_id) ? null : await clientBinding(env, a.client_id);
          if (b?.mode === "bound" && Array.isArray(out))
            out = out.filter(x => resourceMatches(b.allowed,
              isLocationName(x.name) ? `${a.account}/${x.name}` : x.name));
          break; }
        case "gbp_list_reviews": {
          const all = await c.listReviews(needAL());
          const summary = summarizeReviews(all);
          const compact = mergeFirstReply(all.map(compactReview),
            await listReplyStamps(env, { clientId: a.client_id, accountLocation: needAL() }));
          const trend = ratingTrend(compact, { sampleCapped: !!all.truncated });
          if (a.summary_only) { out = { summary, truncated: !!all.truncated,
            unreplied_count: summary.unreplied, trend,
            ...(all.truncated ? { warning: "scan capped; summary covers fetched reviews only, not the profile total" } : {}) }; break; }
          if (a.filter !== undefined && !REVIEW_FILTERS.includes(a.filter))
            throw invalid(`filter must be one of ${REVIEW_FILTERS.join("|")}`);
          if (a.sort !== undefined && !REVIEW_SORTS.includes(a.sort))
            throw invalid(`sort must be one of ${REVIEW_SORTS.join("|")}`);
          const starArg = v => v === undefined ? null
            : (Number.isFinite(Number(v)) && Number(v) >= 1 && Number(v) <= 5
              ? Math.trunc(Number(v)) : (() => { throw invalid("min_stars/max_stars must be 1-5"); })());
          let rows = filterReviews(compact, {
            filter: a.filter || (a.unreplied_only ? "unreplied" : "all"),
            q: a.q || "", sort: a.sort || "priority",
            minStars: starArg(a.min_stars), maxStars: starArg(a.max_stars) });
          const offset = clampInt(a.offset, 0, 0, 100000), limit = clampInt(a.limit, 20, 1, 50);
          out = { summary, truncated: !!all.truncated, total_matching: rows.length, offset, limit,
            unreplied_count: summary.unreplied, low_star_unreplied: summary.lowStarUnreplied,
            trend, next_offset: offset + limit < rows.length ? offset + limit : null,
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
            let locs = await c.listLocations(a.account);
            const b = isDemo(a.client_id) ? null : await clientBinding(env, a.client_id);
            if (b?.mode === "bound" && Array.isArray(locs))
              locs = locs.filter(x => resourceMatches(b.allowed,
                isLocationName(x.name) ? `${a.account}/${x.name}` : x.name));
            location = locs?.[0] || null; }
          if (!location) throw err("missing_location", "pass location (locations/{id}) or account");
          const al = a.account_location || (isDemo(a.client_id) ? DEMO_ACCOUNT_LOCATION : null);
          const validAl = al && isAccountLocation(al) ? al : null;
          const [media, posts, reviews] = await Promise.all([
            validAl ? c.listMedia(validAl).catch(() => null) : null,
            validAl ? c.listPosts(validAl).catch(() => []) : [],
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
          const fetched = await c.listReviews(needAL());
          const stamps = await listReplyStamps(env,
            { clientId: a.client_id, accountLocation: needAL() });
          const reviews = fetched.map(r => ({ ...r,
            first_reply_at: r.reviewReply
              ? (stamps.get((r.name || "").split("/").pop()) || null) : null }));
          reviews.truncated = fetched.truncated;
          let performance = null, keywords = [];
          const loc = a.location || (isDemo(a.client_id) ? DEMO_LOCATION : null);
          if (loc) { if (!isLocationName(loc)) throw invalid("location must be locations/{id}");
            const { start, end } = dateRange(a), m = monthRange(a);
            const spanMs = Date.parse(end) - Date.parse(start);
            const prevEnd = new Date(Date.parse(start) - 864e5).toISOString().slice(0, 10);
            const prevStart = new Date(Date.parse(prevEnd) - spanMs).toISOString().slice(0, 10);
            try { performance = normalizePerformance(
              await c.performance(loc, PERFORMANCE_METRICS, start, end)); } catch { performance = null; }
            if (performance && !performance.previous_week) {
              try { const prev = normalizePerformance(
                await c.performance(loc, PERFORMANCE_METRICS, prevStart, prevEnd));
                if (prev) performance.previous_week = prev.metrics; } catch { /* deltas optional */ } }
            try { keywords = normalizeKeywords(await c.searchKeywords(loc, m.start, m.end)); }
            catch { keywords = []; } }
          // Report v2 inputs, fetched best-effort: a failed fetch stays
          // null => that section reports "unknown", never a fake failure.
          let posts = null, completeness = null;
          try { const fetched = await c.listPosts(needAL());
            if (Array.isArray(fetched)) posts = fetched; } catch { posts = null; }
          if (loc) { try { const location = await c.getLocation(loc);
              let photosCount = null;
              try { const media = await c.listMedia(needAL());
                if (Array.isArray(media)) photosCount = media.length; } catch { /* unknown */ }
              if (location) completeness = locationCompleteness(location, { photosCount });
            } catch { completeness = null; } }
          const reportDays = clampInt(a.days, 7, 1, 90);
          let prevSnap = null;
          if (!isDemo(a.client_id)) {
            const cur = await getConnectionEpoch(env, a.client_id).catch(() => null);
            prevSnap = await previousSnapshot(env, { clientId: a.client_id,
              accountLocation: needAL(), days: reportDays,
              connectionEpoch: cur?.epoch ?? null }).catch(() => null);
          }
          out = weeklyReport({ label: String(a.label || (isDemo(a.client_id) ? DEMO_CLIENT.label : a.client_id)).slice(0, 120),
            reviews, performance, keywords, posts, completeness,
            previousSummary: prevSnap?.previousSummary || null,
            previousCompleteness: prevSnap?.previousCompleteness || null,
            sampleCapped: !!reviews.truncated, days: reportDays });
          out.snapshot = { previous: prevSnap?.snapshot || null,
            note: prevSnap ? "Deltas computed against the saved snapshot."
              : "No previous snapshot in window; save one with gbp_save_report_snapshot." };
          break; }
        case "gbp_save_report_snapshot": {
          if (isDemo(a.client_id)) throw err("demo_read_only", "demo snapshots are never persisted");
          const al = needAL(), days = clampInt(a.days, 7, 1, 90);
          const report = await callTool(env, "gbp_weekly_report",
            { client_id: a.client_id, account_location: al, location: a.location, label: a.label, days }, principal);
          const cur = await getConnectionEpoch(env, a.client_id).catch(() => null);
          const snap = snapshotFromReport(report, { clientId: a.client_id, accountLocation: al,
            location: a.location || null, days, connectionEpoch: cur?.epoch ?? null,
            sampleCapped: !!report.sample_capped });
          await saveSnapshot(env, snap);
          out = { saved: true, snapshot_id: snap.id, captured_at: snap.captured_at,
            period_end: snap.period_end, rating_avg: snap.rating_avg,
            completeness_score: snap.completeness_score };
          break; }
        case "gbp_list_report_snapshots": {
          needClient();
          out = { snapshots: isDemo(a.client_id) ? []
            : await listSnapshots(env, a.client_id, clampInt(a.limit, 20, 1, 100)) };
          break; }
        case "gbp_list_posts": out = await c.listPosts(needAL()); break;
        case "gbp_posts_operator": {
          const al = needAL();
          if (a.filter !== undefined && !POST_LIST_FILTERS.includes(a.filter))
            throw invalid(`filter must be one of ${POST_LIST_FILTERS.join("|")}`);
          if (a.sort !== undefined && !POST_LIST_SORTS.includes(a.sort))
            throw invalid(`sort must be one of ${POST_LIST_SORTS.join("|")}`);
          if (a.status !== undefined &&
              !["queued","publishing","published","failed","cancelled","live","rejected","processing","unknown"].includes(a.status))
            throw invalid("status invalid");
          if (a.topic_type !== undefined &&
              !["STANDARD","EVENT","OFFER","ALERT"].includes(String(a.topic_type).toUpperCase()))
            throw invalid("topic_type must be STANDARD|EVENT|OFFER|ALERT");
          const published = await c.listPosts(al);
          let scheduled = [];
          if (!isDemo(a.client_id)) {
            const { results } = await env.DB.prepare(
              "SELECT id,client_id,account_location,post_json,publish_at,status,created_at,published_at,attempts,result FROM gbp_scheduled_posts WHERE client_id=? ORDER BY publish_at LIMIT 200")
              .bind(a.client_id).all();
            scheduled = results || []; }
          out = { client_id: a.client_id, account_location: al,
            scheduled_capped: scheduled.length >= 200,
            ...listPostsOperator({ scheduled,
              published: Array.isArray(published) ? published : [],
              filter: a.filter || "all", sort: a.sort || "operator",
              status: a.status || null, topicType: a.topic_type || null,
              q: typeof a.q === "string" ? a.q : "",
              clientId: isDemo(a.client_id) ? null : a.client_id,
              accountLocation: al, limit: a.limit, offset: a.offset,
              sampleCapped: !!published?.truncated }) };
          break; }
        case "gbp_list_media": out = await c.listMedia(needAL()); break;
        case "gbp_review_request_kit": {
          const al = needAL();
          if (a.language !== undefined && !REVIEW_REQUEST_LANGUAGES.includes(a.language))
            throw invalid(`language must be ${REVIEW_REQUEST_LANGUAGES.join("|")}`);
          const locName = a.location || al.split("/").slice(2).join("/");
          if (!isLocationName(locName)) throw invalid("location must be locations/{id}");
          const loc = await c.getLocation(locName, "name,title,metadata");
          out = { client_id: a.client_id, account_location: al,
            ...(isDemo(a.client_id) ? { demo: true, note: "Sample location; link is illustrative, not a real profile." } : {}),
            ...reviewRequestKit(loc, { language: a.language || "en" }) };
          break; }
        case "gbp_reply_review": {
          // Pre-read (best-effort): updateReply creates OR edits, so only
          // stamp when no reply existed — editing an externally-posted
          // reply must not stamp the edit time as a first reply. A
          // failed pre-read means no stamp, never a blocked post.
          let hadReply = null;
          try { const before = await c.getReview(a.account_location, a.review_id);
            hadReply = !!before?.reviewReply; } catch { /* unknown */ }
          out = await c.replyReview(a.account_location, a.review_id, a.comment);
          // Best-effort write-once first-reply stamp (draft migration
          // 0014): Google exposes only the reply's last-update time, so
          // without this an edit would inflate response-time stats. A
          // stamp failure never fails the posted reply.
          const stamp = hadReply === false
            ? await stampFirstReply(env, { clientId: a.client_id,
                accountLocation: a.account_location, reviewId: a.review_id,
                at: out?.updateTime })
            : { stamped: false, first_reply_at: null,
                reason: hadReply ? "existing_reply" : "pre_read_failed" };
          if (out && typeof out === "object") out = { ...out, first_reply_stamp: stamp };
          break; }
        case "gbp_delete_reply": {
          out = await c.deleteReply(a.account_location, a.review_id);
          await clearReplyStamp(env, { clientId: a.client_id,
            accountLocation: a.account_location, reviewId: a.review_id });
          break; }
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
export { TOOLS, callTool, enc, dec, approvalPreview, validateWriteArgs };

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
    return json({ error: { code: "rate_limited", message: "too many failed auth attempts; retry later", retryable: true } }, 429, { "retry-after": "60" });
  if (!ok) { limiters.authFail.record(ip);
    return json({ error: { code: "unauthorized", message: "bearer token required", retryable: false } }, 401,
      { "www-authenticate": 'Bearer realm="OpenGBiz"' }); }
  return null;
}
const rateGate = (limiter, req) => limiter.check(clientIp(req)) ? null
  : json({ error: { code: "rate_limited", message: "rate limit exceeded; retry later", retryable: true } }, 429,
      { "retry-after": String(Math.max(1, Math.ceil((limiter.retryAfterMs?.(clientIp(req)) || 60000) / 1000))) });

async function revokeGoogleToken(token) { // best-effort: never store/keep a rejected grant
  if (!token) return;
  try { await fetch("https://oauth2.googleapis.com/revoke", { method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }), signal: AbortSignal.timeout(10000) }); } catch {} }

async function runCronJobs(env, source) { // shared by scheduled() + external trigger: cannot drift
  const result = await runScheduler(env, { clientFor, audit,
    checkBinding: (clientId, al) => enforceClientBinding(env, clientId, [al]),
    checkEpoch: async clientId => {
      const cur = await getConnectionEpoch(env, clientId).catch(() => null);
      return cur && !cur.revoked ? cur.epoch : null;
    } });
  const dayAgo = new Date(Date.now() - 864e5).toISOString();
  for (const sql of [
    "DELETE FROM gbp_approvals WHERE expires_at<?",
    "DELETE FROM gbp_connect_nonces WHERE expires_at<?",
    "DELETE FROM gbp_events WHERE created_at<datetime('now','-90 days')",
    "DELETE FROM gbp_audit_log WHERE created_at<datetime('now','-90 days') AND tool!='cron_run'",
    "DELETE FROM gbp_audit_log WHERE tool='cron_run' AND created_at<datetime('now','-90 days') AND id NOT IN (SELECT MAX(id) FROM gbp_audit_log WHERE tool='cron_run')",
    "DELETE FROM gbp_proposals WHERE status!='pending' AND decided_at<datetime('now','-90 days')",
    "DELETE FROM gbp_proposals WHERE status='pending' AND expires_at<datetime('now','-90 days')",
    "DELETE FROM gbp_oauth_pending_auth WHERE expires_at<datetime('now','-1 day')",
    "DELETE FROM gbp_oauth_codes WHERE expires_at<datetime('now','-1 day')",
    "DELETE FROM gbp_oauth_access_tokens WHERE expires_at<datetime('now','-1 day')",
    "DELETE FROM gbp_oauth_clients WHERE source='dcr' AND expires_at IS NOT NULL AND expires_at<datetime('now') AND client_id NOT IN (SELECT client_id FROM gbp_oauth_grants)",
    "DELETE FROM gbp_scoped_tokens WHERE expires_at<datetime('now','-30 days')",
    "DELETE FROM gbp_report_snapshots WHERE captured_at<datetime('now','-730 days')",
  ]) { try { const st = env.DB.prepare(sql);
    await (sql.includes("?") ? st.bind(dayAgo) : st).run(); } catch {} }
  const counts = cronCounts(result);
  await audit(env, null, "cron_run",
    `source=${source} checked=${counts.checked} published=${counts.published} requeued=${counts.requeued} failed=${counts.failed}`);
  return counts;
}

// Decide one proposal (approve mints the hash-bound single-use approval;
// reject grants nothing). Shared by the operator approval lane
// (POST /proposals/{id}/approve|reject, approval bearer) and the tenant
// lane (POST /api/tenant/proposals/{id}/approve|reject, tenant session +
// role + entitlement + org ownership checked by tenant-api.mjs first), so
// approval semantics cannot drift between lanes. Returns {status, body}.
async function decideProposal(env, proposalId, action, body = {}, actor = null) {
  const reply = (b, status = 200) => ({ status, body: b });
  const actorTag = actor?.type === "tenant"
    ? ` by tenant user ${actor.userId} org ${actor.orgId}` : " by operator";
  let row;
  try { row = await getProposal(env, proposalId); }
  catch (e) { return reply({ error: { code: e.code || "internal", message: e.message, retryable: false } },
    e.code === "migration_required" ? 503 : 500); }
  if (!row)
    return reply({ error: { code: "unknown_proposal", message: `unknown proposal ${proposalId}`, retryable: false } }, 404);
  const effective = proposalStatus(row);
  if (effective !== "pending")
    return reply({ error: { code: effective === "expired" ? "proposal_expired" : "proposal_already_decided",
      message: `proposal is ${effective}; only a pending, unexpired proposal can be decided`, retryable: false },
      proposal: publicProposal(row) }, 409);
  if (action === "reject") {
    const won = await claimProposalDecision(env, proposalId,
      { status: "rejected", note: typeof body?.note === "string" ? body.note : null });
    if (!won) return reply({ error: { code: "proposal_already_decided",
      message: "proposal was decided concurrently", retryable: false } }, 409);
    await audit(env, row.client_id, "proposal_rejected", `${row.tool} ${proposalId}${actorTag}`);
    return reply({ proposal_id: proposalId, status: "rejected", tool: row.tool,
      client_id: row.client_id, note: "Rejected. Nothing was approved or executed." }); }
  // Approve: re-validate the exact stored payload (client may have been
  // disconnected / binding changed since proposal), verify the hash still
  // matches what was proposed, claim atomically, then mint the standard
  // hash-bound single-use 15-minute approval.
  let payload;
  try { payload = JSON.parse(row.payload_json); }
  catch { return reply({ error: { code: "proposal_corrupt",
    message: "stored proposal payload is corrupt; reject it and re-propose", retryable: false } }, 422); }
  const hash = await sha256(canonicalStringify({ tool: row.tool, payload }));
  if (hash !== row.payload_hash)
    return reply({ error: { code: "proposal_hash_mismatch",
      message: "stored payload does not match its proposal hash; refusing to approve", retryable: false } }, 422);
  // Epoch gate (migration 0007): a proposal minted under a previous
  // connection can never be approved — reject it and re-propose. The
  // atomic claim below re-checks in the same UPDATE (authoritative).
  let currentEpoch;
  try { currentEpoch = await getConnectionEpoch(env, row.client_id); }
  catch (e) { return reply({ error: { code: e.code || "internal", message: e.message, retryable: false } },
    e.code === "migration_required" ? 503 : 500); }
  if (!currentEpoch || currentEpoch.revoked || currentEpoch.epoch === null)
    return reply({ error: { code: "connection_epoch_stale",
      message: "client is disconnected or has no valid connection epoch; reject this proposal and re-propose after reconnect", retryable: false },
      proposal: publicProposal(row) }, 409);
  try { assertProposalCurrentEpoch(row, currentEpoch.epoch); }
  catch (e) { return reply({ error: { code: "connection_epoch_stale", message: e.message, retryable: false },
    proposal: publicProposal(row) }, 409); }
  let validated;
  try { validated = await validateWriteArgs(env, row.tool, payload, { mint: true }); }
  catch (e) { return reply({ error: { code: e.code || "invalid_argument",
    message: `proposal no longer validates: ${e.message}`, retryable: false } },
    e.code === "migration_required" ? 503 : e.code === "connection_epoch_stale" ? 409 : 422); }
  const approvalId = crypto.randomUUID();
  let won;
  try { won = await claimProposalDecision(env, proposalId,
    { status: "approved", approvalId, requireCurrentEpoch: true,
      note: typeof body?.note === "string" ? body.note : null }); }
  catch (e) { return reply({ error: { code: e.code || "internal", message: e.message, retryable: false } },
    e.code === "migration_required" ? 503 : 500); }
  if (!won) {
    // Still pending => the epoch moved under us; decided => concurrent decision.
    let still = null;
    try { still = await getProposal(env, proposalId); } catch { /* fall through */ }
    if (still && proposalStatus(still) === "pending")
      return reply({ error: { code: "connection_epoch_stale",
        message: "connection changed while approving; reject this proposal and re-propose under the current connection", retryable: false },
        proposal: publicProposal(still) }, 409);
    return reply({ error: { code: "proposal_already_decided",
      message: "proposal was decided concurrently", retryable: false } }, 409); }
  // Mint with the claimed approval id so proposal <-> approval are linked,
  // stamped with the validated current epoch (consume re-checks atomically).
  try { await insertApprovalRecord(env, { id: approvalId, payloadHash: hash,
    expiresAt: new Date(Date.now() + 15 * 60e3).toISOString(),
    clientId: row.client_id, connectionEpoch: validated.connectionEpoch }); }
  catch (e) { return reply({ error: { code: e.code || "internal", message: e.message, retryable: false } },
    e.code === "migration_required" ? 503 : e.code === "connection_epoch_stale" ? 409 : 500); }
  await audit(env, row.client_id, "approval_created", row.tool);
  await audit(env, row.client_id, "proposal_approved", `${row.tool} ${proposalId}${actorTag}`);
  const minted = await mintApproval(env, row.tool, payload, validated, approvalId);
  return reply({ proposal_id: proposalId, status: "approved", ...minted,
    note: "Approved. Give approval_id to the agent; it executes this exact payload once, within 15 minutes." });
}

export default {
  async scheduled(event, env, ctx) { // cron: publish due approved scheduled posts + housekeeping
    ctx.waitUntil(runCronJobs(env, "scheduled")); },
  async fetch(req, env) {
  try {
    const url = new URL(req.url);
    const path = url.pathname;
    const getOnly = ["/", "/start", "/pricing", "/login", "/launches", "/connect", "/oauth/callback", "/demo", "/dashboard", "/app", "/docs", "/openapi.json", "/health", "/gbp", "/gbp/privacy", "/privacy", "/terms", "/robots.txt", "/sitemap.xml", "/favicon.svg", "/api/pricing", "/api/template-packs", "/api/switcher/vendors", "/try/", "/client-report/", ...BENCHMARK_PATHS, ...SWITCHER_PATHS];
    const postOnly = ["/api/checkout/razorpay", "/api/webhooks/razorpay", "/api/demo/draft", "/pubsub", "/approvals", "/connect-link", "/client-bindings", "/scoped-tokens", CRON_PATH];
    const proposalAction = path.match(/^\/proposals\/([A-Za-z0-9-]{1,64})\/(approve|reject)$/);
    const disconnectPath = path.match(/^\/clients\/([a-z0-9][a-z0-9-]{0,63})\/disconnect$/);
    if ((proposalAction || disconnectPath) && req.method !== "POST")
      return json({ error: { code: "method_not_allowed", message: "POST only", retryable: false } }, 405);
    if (path === "/proposals" && !["GET", "POST"].includes(req.method))
      return json({ error: { code: "method_not_allowed", message: "GET or POST only", retryable: false } }, 405);
    if (getOnly.includes(path) && req.method !== "GET")
      return json({ error: { code: "method_not_allowed", message: "GET only", retryable: false } }, 405, { allow: "GET" });
    if (postOnly.includes(path) && req.method !== "POST")
      return json({ error: { code: "method_not_allowed", message: "POST only", retryable: false } }, 405, { allow: "POST" });

    if (path === CRON_PATH) { // external scheduler trigger; dedicated token, counts only
      const gate = rateGate(limiters.approvals, req); if (gate) return gate;
      if (url.searchParams.has("token"))
        return json({ error: { code: "invalid_argument", message: "token must be sent in the Authorization header, never the URL", retryable: false } }, 400);
      if (!cronTokenConfigured(env))
        return json({ error: { code: "server_misconfigured", message: "service unavailable", retryable: false } }, 503);
      if (!bearerOk(req, env.CRON_BEARER_TOKEN)) {
        const ip = clientIp(req);
        if (limiters.authFail.exceeded(ip))
          return json({ error: { code: "rate_limited", message: "too many failed auth attempts; retry later", retryable: true } }, 429, { "retry-after": "60" });
        limiters.authFail.record(ip);
        return json({ error: { code: "unauthorized", message: "bearer token required", retryable: false } }, 401,
          { "www-authenticate": 'Bearer realm="OpenGBiz"' });
      }
      const counts = await runCronJobs(env, "external"); // body/params ignored by design
      return json({ ok: true, ...counts, ran_at: new Date().toISOString() });
    }
    const oauthRes = await handleOAuthRoute(req, env,
      { deriveBits, audit: (c, t, d) => audit(env, c, t, d), limiters,
        clientIp, now: () => Date.now() });
    if (oauthRes) return oauthRes;
    // Tenant dashboard/approvals + billing webhooks: gated off by default
    // (TENANCY_ENABLED / BILLING_WEBHOOKS_ENABLED); operator bearers are
    // never tenant credentials (tenant-api.mjs). decideProposal is shared
    // with the operator approval lane below.
    const tenantRes = await handleTenantRoute(req, env, { decideProposal, audit });
    if (tenantRes) return tenantRes;
    const billingRes = await handleBillingWebhookRoute(req, env, { audit });
    if (billingRes) return billingRes;
    if (path === "/scoped-tokens" || path.startsWith("/scoped-tokens/")) {
      // Issuance/list/revoke: GLOBAL approval bearer only (never scoped/oauth).
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      try {
        if (path === "/scoped-tokens" && req.method === "POST") {
          const body = await readJsonBody(req, 16384);
          const issued = await issueScopedToken(env, body);
          await audit(env, null, "scoped_token_issued", `${issued.token_id} clients=${issued.client_ids.join(",")}`);
          return json(issued, 201);
        }
        if (path === "/scoped-tokens" && req.method === "GET") {
          const { results } = await env.DB.prepare(
            "SELECT token_id,lane,client_ids_json,label,expires_at,revoked_at,last_used_at,created_at FROM gbp_scoped_tokens ORDER BY created_at DESC LIMIT 200").all();
          return json({ tokens: results || [] });
        }
        const revoke = path.match(/^\/scoped-tokens\/([A-Za-z0-9_-]+)\/revoke$/);
        if (revoke && req.method === "POST") {
          const r = await env.DB.prepare(
            "UPDATE gbp_scoped_tokens SET revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP) WHERE token_id=?")
            .bind(revoke[1]).run();
          if ((r.meta?.changes || 0) !== 1)
            return json({ error: { code: "unknown_token", message: "unknown scoped token", retryable: false } }, 404);
          await audit(env, null, "scoped_token_revoked", revoke[1]);
          return json({ token_id: revoke[1], revoked: true });
        }
      } catch (e) {
        if (e.code === "migration_required" || /no such table/i.test(String(e?.message || e)))
          return json({ error: { code: "migration_required", message: "apply migrations/0009_scoped_tokens.sql first", retryable: false } }, 503);
        if (e.code === "invalid_argument")
          return json({ error: { code: e.code, message: e.message, retryable: false } }, 400);
        throw e;
      }
      return json({ error: { code: "method_not_allowed", message: "GET or POST only", retryable: false } }, 405);
    }
    const pwaRes = handlePwaRoute(req);
    if (pwaRes) return pwaRes;
    const dashboardRes = await handleDashboardRoute(req, env,
      { callTool, clientFor, savedVoice, deriveBits, tokenStatus, audit, enforceClientBinding });
    if (dashboardRes) return dashboardRes;
    if (path === "/client-bindings") { // approval bearer sets/clears a client's location allowlist (M2)
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const body = await readJsonBody(req, 16384);
      const client_id = body?.client_id;
      if (!isClientId(client_id) || client_id === "demo")
        return json({ error: { code: "invalid_argument", message: "client_id must be a non-demo lowercase slug", retryable: false } }, 400);
      if (!(await clientRow(env, client_id)))
        return json({ error: { code: "unknown_client", message: `unknown client ${client_id}; connect the client first`, retryable: false } }, 404);
      let allowed;
      try { allowed = body?.allowed_resources === null ? null : parseAllowedResources(body?.allowed_resources); }
      catch (e) { return json({ error: { code: "invalid_argument",
        message: "allowed_resources must be null (legacy unbound) or an array of accounts/{id}, locations/{id}, accounts/{id}/locations/{id}", retryable: false } }, 400); }
      if (allowed && allowed.length > 200)
        return json({ error: { code: "invalid_argument", message: "allowed_resources max 200 entries", retryable: false } }, 400);
      try {
        await env.DB.prepare("UPDATE gbp_clients SET allowed_resources=? WHERE id=?")
          .bind(allowed === null ? null : JSON.stringify(allowed), client_id).run();
      } catch { return json({ error: { code: "migration_required",
        message: "apply migrations/0005_client_bindings.sql before setting client bindings", retryable: false } }, 503); }
      await audit(env, client_id, "client_binding_set", allowed === null ? "cleared (legacy unbound)" : `${allowed.length} resource(s)`);
      return json({ client_id, binding: { mode: allowed === null ? "legacy_unbound" : "bound", allowed_resources: allowed },
        note: allowed === null ? "Binding cleared: legacy unbound, approval previews will warn."
          : allowed.length === 0 ? "Bound to nothing: all targeted reads/writes for this client are refused."
          : "Enforced on approval mint, write execution, targeted reads and scheduled publish." }); }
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
      if (body?.reconnect === true && existing && !existing.revoked && !expected_email)
        return json({ error: { code: "invalid_argument",
          message: "reconnect links require expected_email: a reconnect overwrites the stored token, so the link must be bound to the client's Google account", retryable: false } }, 400);
      if (expected_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expected_email))
        return json({ error: { code: "invalid_argument", message: "expected_email must be a valid email", retryable: false } }, 400);
      await env.DB.prepare("UPDATE gbp_connect_nonces SET used=1 WHERE client_id=? AND used=0").bind(client_id).run();
      const ttlH = clampInt(body?.ttl_hours, 24, 1, body?.reconnect === true ? 24 : 72); // capability link: cap 72h (24h reconnect), default 24h
      const exp = Date.now() + ttlH * 36e5, nonce = crypto.randomUUID();
      await env.DB.prepare("INSERT INTO gbp_connect_nonces(nonce_hash,client_id,expires_at) VALUES(?,?,?)")
        .bind(await sha256(nonce), client_id, new Date(exp).toISOString()).run();
      const state = await signState(await deriveBits(env, "gbp-connect-state-v1"),
        { client_id, label, nonce, exp, ...(expected_email ? { expected_email } : {}) });
      return json({ connect_url: `${canonicalOrigin(env, url)}/connect?state=${encodeURIComponent(state)}`,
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
      const p = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${canonicalOrigin(env, url)}/oauth/callback`,
        response_type: "code", scope, access_type: "offline", prompt: "consent", state,
        ...(verified.expected_email ? { login_hint: verified.expected_email } : {}) });
      return new Response(null, { status: 302, headers: { ...SEC_HEADERS,
        location: `https://accounts.google.com/o/oauth2/v2/auth?${p}` } }); }
    if (path === "/oauth/callback") {
      const gate = rateGate(limiters.connect, req); if (gate) return gate;
      if (url.searchParams.get("error")) return text("Google sign-in was cancelled or denied. Ask for a fresh connect link if needed.", 400);
      const state = url.searchParams.get("state") || "", code = url.searchParams.get("code") || "";
      const verified = await verifyState(await deriveBits(env, "gbp-connect-state-v1"), state);
      if (!verified || !isClientId(verified.client_id) || !code)
        return text("This connect link is invalid or expired. Ask for a fresh link.", 400);
      // Used/replaced link: refuse BEFORE exchanging the code, so no fresh
      // Google grant is created for a dead link (atomic consume below still
      // guards the race; a lost race revokes the just-obtained token).
      const liveNonce = await env.DB.prepare(
        "SELECT nonce_hash FROM gbp_connect_nonces WHERE nonce_hash=? AND client_id=? AND used=0 AND expires_at>?")
        .bind(await sha256(verified.nonce || ""), verified.client_id, new Date().toISOString()).first();
      if (!liveNonce) return text("This connect link was already used. Ask for a fresh link.", 400);
      const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
          redirect_uri: `${canonicalOrigin(env, url)}/oauth/callback`, grant_type: "authorization_code" }) });
      let j = {}; try { j = await r.json(); } catch {}
      if (!r.ok || !j.refresh_token)
        return json({ error: { code: "oauth_exchange_failed",
          message: "no refresh token returned; revoke app access in the Google account and retry with a fresh connect link",
          retryable: false } }, 400);
      let verifiedEmail = null;
      if (verified.expected_email) { // link bound to one Google account
        let who = {}; try { const ur = await fetch("https://openidconnect.googleapis.com/v1/userinfo",
          { headers: { authorization: `Bearer ${j.access_token || ""}` }, signal: AbortSignal.timeout(10000) });
          if (ur.ok) who = await ur.json(); } catch {}
        if (!who.email || who.email_verified !== true ||
            String(who.email).toLowerCase() !== String(verified.expected_email).toLowerCase()) {
          await revokeGoogleToken(j.refresh_token || j.access_token);
          return text("This connect link is bound to a different Google account. Sign in with the invited account or ask for a fresh link.", 403); }
        verifiedEmail = String(who.email).toLowerCase(); }
      // Single-use: consume the nonce atomically before storing anything.
      const consumed = await env.DB.prepare(
        "UPDATE gbp_connect_nonces SET used=1 WHERE nonce_hash=? AND client_id=? AND used=0 AND expires_at>?")
        .bind(await sha256(verified.nonce || ""), verified.client_id, new Date().toISOString()).run();
      if ((consumed.meta?.changes || 0) !== 1) {
        await revokeGoogleToken(j.refresh_token || j.access_token);
        return text("This connect link was already used. Ask for a fresh link.", 400); }
      await env.DB.prepare("UPDATE gbp_connect_nonces SET used=1 WHERE client_id=? AND used=0").bind(verified.client_id).run();
      const label = String(verified.label || verified.client_id).slice(0, 80);
      try {
        // (Re)connect bumps the connection epoch in the same statement, so
        // approvals/proposals minted under the previous connection (possibly
        // a different Google account) can never execute under this one.
        await env.DB.prepare(`INSERT INTO gbp_clients(id,label,refresh_token_enc,google_email) VALUES(?,?,?,?)
          ON CONFLICT(id) DO UPDATE SET label=excluded.label,refresh_token_enc=excluded.refresh_token_enc,
            google_email=COALESCE(excluded.google_email,gbp_clients.google_email),revoked=0,created_at=CURRENT_TIMESTAMP,
            connection_epoch=COALESCE(gbp_clients.connection_epoch,1)+1`)
          .bind(verified.client_id, label, await enc(env, verified.client_id, j.refresh_token), verifiedEmail).run();
      } catch (e) {
        if (/no such column|has no column/i.test(String(e.message || e))) {
          await revokeGoogleToken(j.refresh_token);
          return text("Server migration required (0007_connection_epoch.sql) before clients can connect. Ask the operator to apply migrations first.", 503); }
        throw e; }
      await audit(env, verified.client_id, "oauth_connect", "client connected/reconnected");
      return text(`Connected: ${label}. You can close this tab.`); }
    if (path === "/pubsub") {
      const gate = rateGate(limiters.pubsub, req); if (gate) return gate;
      // Header only: a ?token= secret leaks into logs/history. Reject query tokens outright.
      if (url.searchParams.has("token"))
        return json({ error: { code: "unauthorized", message: "pubsub auth must be sent in a header, not the URL", retryable: false } }, 401);
      // Opt-in OIDC: if EITHER OIDC var is set, OIDC is required and the
      // shared secret is never accepted as a fallback (no silent either/or).
      // Partial OIDC config fails closed as misconfigured. Only when neither
      // OIDC var is set does the legacy shared-secret path run, unchanged.
      const oidcAudience = String(env.PUBSUB_OIDC_AUDIENCE || "").trim();
      const oidcServiceAccount = String(env.PUBSUB_OIDC_SERVICE_ACCOUNT || "").trim();
      if (oidcAudience || oidcServiceAccount) {
        if (!oidcAudience || !oidcServiceAccount)
          return json({ error: { code: "pubsub_oidc_misconfigured",
            message: "PUBSUB_OIDC_AUDIENCE and PUBSUB_OIDC_SERVICE_ACCOUNT must both be set; /pubsub is disabled until OIDC is fully configured", retryable: false } }, 503);
        try {
          await verifyPubsubRequest(req, { audience: oidcAudience,
            allowedEmails: [oidcServiceAccount], resolveKey: getPubsubJwksResolver() });
        } catch (e) {
          if (e.code === "oidc_misconfigured")
            return json({ error: { code: "pubsub_oidc_misconfigured", message: "pubsub OIDC is misconfigured", retryable: false } }, 503);
          if (limiters.authFail.exceeded(clientIp(req)))
            return json({ error: { code: "rate_limited", message: "too many failed auth attempts; retry later", retryable: true } }, 429, { "retry-after": "60" });
          limiters.authFail.record(clientIp(req));
          return json({ error: { code: "unauthorized", message: "invalid pubsub OIDC token", retryable: false } }, 401); }
      } else {
        if (!secretConfigured(env.PUBSUB_SECRET) ||
            [env.MCP_BEARER_TOKEN, env.APPROVAL_BEARER_TOKEN, env.DASHBOARD_BEARER_TOKEN,
             env.OAUTH_OPERATOR_TOKEN, env.CRON_BEARER_TOKEN].some(t => t && t === env.PUBSUB_SECRET))
          return json({ error: { code: "pubsub_disabled", message: "PUBSUB_SECRET is not set or reuses another lane's token; /pubsub is disabled", retryable: false } }, 503);
        const presented = req.headers.get("x-pubsub-secret") || "";
        if (!timingSafeEqualStr(presented, env.PUBSUB_SECRET)) {
          if (limiters.authFail.exceeded(clientIp(req)))
            return json({ error: { code: "rate_limited", message: "too many failed auth attempts; retry later", retryable: true } }, 429, { "retry-after": "60" });
          limiters.authFail.record(clientIp(req));
          return json({ error: { code: "unauthorized", message: "invalid pubsub secret", retryable: false } }, 401); }
      }
      const body = await readJsonBody(req, 262144);
      let envelope;
      try { envelope = parsePubsubEnvelope(body); }
      catch (e) { return json({ error: { code: "invalid_argument", message: e.message, retryable: false } }, 400); }
      if (!envelope.dataJson || typeof envelope.dataJson !== "object")
        return json({ error: { code: "invalid_argument", message: "message.data must decode to JSON", retryable: false } }, 400);
      const expectedSub = String(env.PUBSUB_EXPECTED_SUBSCRIPTION || "").trim();
      if (expectedSub && envelope.subscription !== expectedSub) {
        await audit(env, null, "pubsub_subscription_mismatch", String(envelope.subscription || "none").slice(0, 200));
        return json({ ok: true, dropped: true, reason: "unexpected_subscription" });
      }
      const publishMs = envelope.publishTime ? Date.parse(envelope.publishTime) : NaN;
      const publishValid = Number.isFinite(publishMs) &&
        publishMs >= Date.now() - 45 * 864e5 && publishMs <= Date.now() + 5 * 60e3;
      const subscription = envelope.subscription || "relay:unknown";
      const payloadHash = await sha256Hex(envelope.dataText);
      const dedupeKey = envelope.messageId
        ? await sha256Hex(`v1\n${subscription}\n${envelope.messageId}`)
        : publishValid ? await sha256Hex(`v1\n${subscription}\nnoid\n${envelope.publishTime}\n${payloadHash}`)
        : null;
      try {
        if (dedupeKey) {
          const row = await env.DB.prepare(`INSERT INTO gbp_events(payload,message_id,dedupe_key,
            payload_sha256,subscription,publish_time,attributes_json,last_seen_at)
            VALUES(?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(dedupe_key) WHERE dedupe_key IS NOT NULL DO UPDATE SET delivery_count=delivery_count+1,
              last_seen_at=CURRENT_TIMESTAMP
            WHERE gbp_events.payload_sha256=excluded.payload_sha256
            RETURNING delivery_count`)
            .bind(envelope.dataText.slice(0, 65536), envelope.messageId, dedupeKey, payloadHash,
              subscription, publishValid ? new Date(publishMs).toISOString() : null,
              JSON.stringify(envelope.attributes || {}).slice(0, 4096)).first();
          if (!row) {
            const existing = await env.DB.prepare(
              "SELECT payload_sha256 FROM gbp_events WHERE dedupe_key=?").bind(dedupeKey).first()
              .catch(() => null);
            if (!existing) throw Object.assign(new Error("no such column: dedupe_key"), {});
            // same identity, different payload: first write wins, ack (no poison retry)
            await audit(env, null, "pubsub_payload_conflict", `${subscription} ${envelope.messageId || "noid"}`);
            return json({ ok: true, deduped: true, conflict: true, message_id: envelope.messageId });
          }
          return json({ ok: true, deduped: row.delivery_count > 1,
            delivery_count: row.delivery_count, message_id: envelope.messageId });
        }
        await env.DB.prepare(`INSERT INTO gbp_events(payload,message_id,payload_sha256,subscription,
          publish_time,attributes_json,last_seen_at) VALUES(?,?,?,?,?,?,CURRENT_TIMESTAMP)`)
          .bind(envelope.dataText.slice(0, 65536), envelope.messageId, payloadHash, subscription,
            publishValid ? new Date(publishMs).toISOString() : null,
            JSON.stringify(envelope.attributes || {}).slice(0, 4096)).run();
        return json({ ok: true, message_id: envelope.messageId });
      } catch (e) {
        if (!/no such column|has no column/i.test(String(e?.message || e))) throw e;
        // Pre-0010 DB: legacy bare-messageId dedupe, never drop the event.
        try {
          await env.DB.prepare("INSERT INTO gbp_events(payload,message_id) VALUES(?,?)")
            .bind(envelope.dataText.slice(0, 65536), envelope.messageId).run();
        } catch (e2) {
          if (/unique|constraint/i.test(String(e2?.message || e2)))
            return json({ ok: true, deduped: true, message_id: envelope.messageId });
          if (!/no such column|has no column/i.test(String(e2?.message || e2))) throw e2;
          await env.DB.prepare("INSERT INTO gbp_events(payload) VALUES(?)")
            .bind(envelope.dataText.slice(0, 65536)).run();
        }
        return json({ ok: true, message_id: envelope.messageId, legacy_dedupe: true });
      } }
    if (path === "/demo") { const c = demoClient();
      const demoMedia = await c.listMedia().catch(() => null);
      const report = weeklyReport({ label: DEMO_CLIENT.label, reviews: await c.listReviews(),
        performance: await c.performance(), keywords: await c.searchKeywords(),
        posts: await c.listPosts().catch(() => null),
        completeness: locationCompleteness(await c.getLocation().catch(() => null) || {},
          { photosCount: Array.isArray(demoMedia) ? demoMedia.length : null }) });
      return json({ demo: true, note: "Sample data. No Google account needed. Try MCP tools with client_id=demo, or open /dashboard.", report }); }
    if (path === "/api/pricing") { // geo preview only; checkout re-derives from billing country
      const preview = url.searchParams.get("country");
      const country = preview && /^[A-Za-z]{2}$/.test(preview) ? preview : (req.cf?.country || null);
      return json({ ...pricingForCountry(country), preview: Boolean(preview),
        checkout_live: razorpayConfigured(env) || paddleConfigured(env) }); }
    if (path === "/api/template-packs") { // public starter packs; applying never posts
      return json({ packs: listTemplatePacks(),
        note: "Starter template packs as portable settings bundles. Applying a pack only changes settings; a human approves exact text before anything posts." }); }
    const packPath = path.match(/^\/api\/template-packs\/([a-z0-9-]{1,40})$/);
    if (packPath) {
      if (req.method !== "GET")
        return json({ error: { code: "method_not_allowed", message: "GET only", retryable: false } }, 405, { allow: "GET" });
      const bundle = templatePackBundle(packPath[1]);
      if (!bundle) return json({ error: { code: "not_found", message: "unknown template pack", retryable: false } }, 404);
      return json(bundle); }
    if (path === "/api/checkout/razorpay") {
      const gate = rateGate(limiters.approvals, req); if (gate) return gate;
      if (!razorpayConfigured(env))
        return json({ error: { code: "payments_unconfigured", message: "checkout not live yet; join via /start or WhatsApp", retryable: false } }, 503);
      try { return json(await createRazorpaySubscription(env, await readJsonBody(req, 16384)), 201); }
      catch (e) { return json({ error: { code: e.code || "internal", message: e.message, retryable: false } },
        e.code === "payments_unconfigured" ? 503 : e.code === "region_mismatch" ? 409 : 400); } }
    if (path === "/api/webhooks/razorpay") {
      const raw = await req.text();
      if (raw.length > 262144) return json({ error: { code: "invalid_argument", message: "body too large", retryable: false } }, 413);
      try { return json(await handleRazorpayWebhook(env, raw,
        req.headers.get("x-razorpay-signature"), req.headers.get("x-razorpay-event-id"))); }
      catch (e) { return json({ error: { code: e.code || "internal", message: e.message, retryable: false } },
        e.code === "invalid_signature" ? 401 : /no such table/i.test(String(e.message)) ? 503 : 400); } }
    if (path === "/") return html(landingHtml(canonicalOrigin(env, url)), { script: true, cache: true, connect: true }); // landing fetches /api/pricing
    if (path === "/start") return html(startHtml(url.searchParams.get("plan") || "solo"), { script: true });
    if (path === "/pricing") return new Response(null, { status: 302, headers: { location: "/#pricing", ...SEC_HEADERS } });
    if (path === "/login" || path === "/launches")
      return new Response(null, { status: 302, headers: { location: "/app", ...SEC_HEADERS } });
    if (path === "/dashboard") // public demo only; real data stays behind MCP bearer
      return html(demoDashboardHtml(), { script: true });
    if (path === "/docs") return html(docsHtml(TOOLS));
    if (path === "/openapi.json") return json(openApiJson(TOOLS));
    if (path === "/health") { const lastCron = await lastCronRunAt(env);
      return json({ ok: true, service: "gbp-api", app: APP_NAME, version: VERSION, oauth_configured: oauthConfigured(env),
        cron_configured: cronTokenConfigured(env), tenancy_enabled: tenancyEnabled(env),
        billing_webhooks_enabled: billingWebhooksEnabled(env), payments_configured: razorpayConfigured(env) || paddleConfigured(env), last_cron_run_at: lastCron, cron_stale: cronStale(lastCron),
        time: new Date().toISOString() }); }
    // Canonical legal pages (exact OAuth consent-screen URLs). Legacy
    // /gbp + /gbp/privacy redirect so there is one homepage/privacy URL.
    if (path === "/try") return new Response(null, { status: 302, headers: { location: "/try/", ...SEC_HEADERS } });
    if (path === "/client-report") return new Response(null, { status: 302, headers: { location: "/client-report/", ...SEC_HEADERS } });
    if (path === "/client-report/") return html(clientReportDemoHtml(canonicalOrigin(env, url)), { cache: true });
    if (path === "/try/") return html(tryHtml(canonicalOrigin(env, url)), { script: true, cache: true, connect: true });
    if (path === "/api/demo/draft") { // public preview: deterministic, stores/logs nothing, no provider call
      const gate = rateGate(limiters.demoDraft, req); if (gate) return gate;
      if (!/^application\/json\b/i.test(req.headers.get("content-type") || ""))
        return json({ error: { code: "invalid_argument", message: "content-type must be application/json", retryable: false } }, 415);
      let body; try { body = await readJsonBody(req, 8192); }
      catch (e) { return json({ error: { code: e.code || "invalid_argument", message: e.message, retryable: false } },
        e.code === "payload_too_large" ? 413 : 400); }
      const parsed = parseDemoDraftInput(body);
      if (!parsed.ok) return json({ error: { code: parsed.code, message: parsed.message, retryable: false } }, 400);
      return json(demoDraft(parsed.input)); }
    if (path === "/api/switcher/vendors") { // public metadata only; import preview is local CLI, no PII upload
      return json({ vendors: listSwitcherVendors(),
        note: "Preview a competitor CSV locally with scripts/switcher-import-preview.mjs. Importing sends nothing and posts nothing; opted-out contacts stay suppressed and consent must be confirmed before any outreach." }); }
    if (BENCHMARK_PATHS.includes(path)) return html(benchmarkHtml(path, canonicalOrigin(env, url)), { cache: true });
    if (SWITCHER_PATHS.includes(path)) return html(switcherHtml(path, canonicalOrigin(env, url)), { cache: true });
    if (path === "/privacy") return html(privacyHtml(canonicalOrigin(env, url)), { cache: true });
    if (path === "/terms") return html(termsHtml(canonicalOrigin(env, url)), { cache: true });
    if (path === "/gbp" || path === "/gbp/privacy")
      return new Response(null, { status: 302, headers: { location: path.endsWith("privacy") ? "/privacy" : "/", ...SEC_HEADERS } });
    if (path === "/robots.txt" || path === "/sitemap.xml" || path === "/favicon.svg") {
      const origin = canonicalOrigin(env, url);
      const body = path === "/robots.txt" ? robotsTxt(origin) : path === "/sitemap.xml" ? sitemapXml(origin) : FAVICON_SVG;
      const type = path === "/robots.txt" ? "text/plain;charset=utf-8" : path === "/sitemap.xml" ? "application/xml;charset=utf-8" : "image/svg+xml";
      return new Response(body, { headers: { "content-type": type, ...SEC_HEADERS,
        "cache-control": "public, max-age=3600" } });
    }
    if (path === "/approvals") {
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const body = await readJsonBody(req, 65536);
      const { tool, payload } = body || {};
      if (!WRITE_TOOLS.has(tool) || !SUPPORTED_TOOLS.has(tool))
        return json({ error: { code: "invalid_argument", message: "tool must be an approval-gated write tool", retryable: false } }, 400);
      if (!payload || typeof payload !== "object" || Array.isArray(payload))
        return json({ error: { code: "invalid_argument", message: "payload must be an object (exact write arguments, without approval_id)", retryable: false } }, 400);
      let validated;
      try { validated = await validateWriteArgs(env, tool, payload, { mint: true }); }
      catch (e) { return json({ error: { code: e.code || "invalid_argument", message: e.message, retryable: false } },
        e.code === "migration_required" ? 503 : e.code === "connection_epoch_stale" ? 409 : 400); }
      try { return json(await mintApproval(env, tool, payload, validated)); }
      catch (e) { return json({ error: { code: e.code || "internal", message: e.message, retryable: false } },
        e.code === "migration_required" ? 503 : e.code === "connection_epoch_stale" ? 409 : 500); } }
    if (path === "/proposals" && req.method === "POST") {
      // Agent lane (MCP bearer): create a pending proposal. NOT an approval —
      // the approval bearer is deliberately rejected here and the MCP bearer
      // is rejected on approve/reject, so the agent cannot self-approve.
      const gate = rateGate(limiters.proposals, req) || authGate(req, env, "mcp");
      if (gate) return gate;
      const body = await readJsonBody(req, 65536);
      try {
        return json(await createProposal(env, body?.tool, body?.payload, body?.ttl_hours), 201);
      } catch (e) {
        const status = e.code === "migration_required" ? 503
          : e.code === "connection_epoch_stale" ? 409
          : e.code === "unknown_client" ? 404 : 400;
        return json({ error: { code: e.code || "invalid_argument", message: e.message, retryable: false } }, status); } }
    if (path === "/proposals" && req.method === "GET") {
      // Human lane (approval bearer). Dashboard session reads the same queue
      // via GET /api/dashboard/approvals.
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const status = url.searchParams.get("status") || null;
      const clientId = url.searchParams.get("client_id") || null;
      if (status && !PROPOSAL_STATUSES.includes(status))
        return json({ error: { code: "invalid_argument", message: `status must be one of ${PROPOSAL_STATUSES.join("|")}`, retryable: false } }, 400);
      if (clientId && !isClientId(clientId))
        return json({ error: { code: "invalid_argument", message: "client_id must be a lowercase slug", retryable: false } }, 400);
      const rows = await listProposals(env, { status, clientId,
        limit: url.searchParams.get("limit") });
      if (rows === null)
        return json({ error: { code: "migration_required", message: "proposals store unavailable: apply migrations/0006_proposals.sql first", retryable: false } }, 503);
      return json({ proposals: rows, count: rows.length }); }
    if (proposalAction) {
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const [, proposalId, action] = proposalAction;
      const body = await readJsonBody(req, 16384).catch(e => {
        if (e.code === "invalid_json") return {}; throw e; });
      const result = await decideProposal(env, proposalId, action, body,
        { type: "operator" });
      return json(result.body, result.status); }
    if (disconnectPath) {
      // Human lane: the approval bearer itself is the human decision, so no
      // separate approval_id is needed here (the MCP-tool path is approval-
      // gated via gbp_disconnect_client for agent-executed disconnects).
      const gate = rateGate(limiters.approvals, req) || authGate(req, env, "approval");
      if (gate) return gate;
      const clientId = disconnectPath[1];
      if (clientId === "demo")
        return json({ error: { code: "invalid_argument", message: "demo client cannot be disconnected", retryable: false } }, 400);
      const body = await readJsonBody(req, 16384).catch(e => {
        if (e.code === "invalid_json") return {}; throw e; });
      try { return json(await disconnectClient(env, clientId, body?.reason)); }
      catch (e) { return json({ error: { code: e.code || "internal", message: e.message, retryable: false } },
        e.code === "unknown_client" ? 404 : e.code === "migration_required" ? 503 : 500); } }
    if (path === "/mcp") { // MCP Streamable HTTP (JSON-RPC), stateless, JSON responses
      const rpcError = (id, code, message, status = 200) =>
        json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);
      // Origin validation (DNS-rebinding protection): browser requests must
      // come from this origin or an operator-allowlisted one. Non-browser
      // agents send no Origin and rely on the bearer token.
      const origin = req.headers.get("origin");
      if (origin) {
        const allowed = new Set([url.origin,
          ...String(env.MCP_ALLOWED_ORIGINS || "").split(",").map(x => x.trim()).filter(Boolean)]);
        if (!allowed.has(origin)) return rpcError(null, -32600, "origin not allowed", 403);
      }
      const rate = rateGate(limiters.mcp, req); if (rate) return rate;
      let principal = await resolveMcpPrincipal(req, env,
        { limiters, clientIp, now: () => Date.now() });
      if (principal.scopedToken) {
        try { principal = await resolveScopedPrincipal(env, principal.scopedToken); }
        catch (e) {
          if (e.code === "migration_required")
            return json({ error: { code: "migration_required", message: e.message, retryable: false } }, 503);
          throw e;
        }
        if (!principal) {
          limiters.authFail.record(clientIp(req));
          return json({ error: { code: "unauthorized", message: "bearer token required", retryable: false } }, 401,
            { "www-authenticate": 'Bearer realm="OpenGBiz"' });
        }
      }
      if (principal.error) return principal.error;
      if (req.method !== "POST")
        return json({ error: { code: "method_not_allowed", message: "POST only", retryable: false } }, 405, { allow: "POST" });
      const ctype = (req.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (ctype !== "application/json") return rpcError(null, -32600, "content-type must be application/json", 415);
      const accept = req.headers.get("accept");
      if (accept && !/(application\/json|text\/event-stream|\*\/\*)/.test(accept))
        return rpcError(null, -32600, "accept must include application/json", 406);
      const SUPPORTED_PROTOCOLS = ["2025-03-26", "2025-06-18", "2025-11-25"];
      const protoHeader = req.headers.get("mcp-protocol-version");
      if (protoHeader && !SUPPORTED_PROTOCOLS.includes(protoHeader))
        return rpcError(null, -32600, `unsupported MCP-Protocol-Version ${protoHeader}`, 400);
      let m;
      try { m = await readJsonBody(req, 262144); }
      catch (e) {
        if (e.code === "invalid_json") return rpcError(null, -32700, "parse error", 400);
        throw e;
      }
      if (!m || typeof m !== "object" || Array.isArray(m) || m.jsonrpc !== "2.0" || typeof m.method !== "string")
        return rpcError(m?.id ?? null, -32600, "invalid request", 400);
      // Notifications and client responses: accept with 202 and no body.
      if (!("id" in m) || m.id === undefined)
        return new Response(null, { status: 202, headers: SEC_HEADERS });
      const reply = result => json({ jsonrpc: "2.0", id: m.id, result });
      try {
        if (m.method === "initialize") {
          const requested = m.params?.protocolVersion;
          const negotiated = SUPPORTED_PROTOCOLS.includes(requested) ? requested : "2025-11-25";
          return reply({ protocolVersion: negotiated,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: APP_NAME, version: VERSION },
            instructions: "Google writes are approval-gated: propose exact payloads with gbp_propose_write and wait for a human to approve; the approval token is never available to the agent. Read tools are safe to call directly." });
        }
        if (m.method === "ping") return reply({});
        if (m.method === "tools/list") return reply({ tools: TOOLS });
        if (m.method === "resources/list") return reply({ resources: [] });
        if (m.method === "prompts/list") return reply({ prompts: [] });
        if (m.method === "tools/call") {
          const name = m.params?.name;
          if (typeof name !== "string" || !SUPPORTED_TOOLS.has(name))
            return rpcError(m.id, -32602, `unknown tool ${typeof name === "string" ? name : "(missing)"}`);
          const needed = requiredScopeForTool(name, { WRITE_TOOLS, INTERNAL_WRITE_TOOLS });
          if (principal.scopes && !principal.scopes.has(needed))
            return insufficientScope(principal).error;
          const out = await callTool(env, name, m.params?.arguments || {}, principal);
          const result = { content: [{ type: "text", text: JSON.stringify(out, null, 2) }] };
          if (out && typeof out === "object" && !Array.isArray(out)) result.structuredContent = out;
          return reply(result);
        }
        return rpcError(m.id, -32601, "method not found", 404);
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
      endpoints: ["/", "/start", "/pricing", "/login", "/health", "/demo", "/dashboard", "/docs", "/openapi.json", "/privacy", "/terms", "/robots.txt", "/sitemap.xml", "/connect", "/oauth/callback", "/mcp", "/approvals", "/connect-link", "/client-bindings", "/proposals", "/proposals/{id}/approve", "/proposals/{id}/reject", "/clients/{id}/disconnect", "/pubsub", "/scoped-tokens", "/internal/cron/run-scheduled", "/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-authorization-server", "/oauth/register", "/oauth/authorize", "/oauth/token", "/oauth/revoke", "/api/tenant/me", "/api/tenant/clients", "/api/tenant/approvals", "/api/tenant/proposals/{id}/approve", "/api/tenant/proposals/{id}/reject", "/api/pricing", "/api/checkout/razorpay", "/api/webhooks/razorpay", "/webhooks/paddle", "/webhooks/razorpay", "/try/", "/api/demo/draft", "/client-report/"] });
  } catch (e) {
    if (e.code === "payload_too_large" || e.code === "invalid_json")
      return json({ error: { code: e.code, message: e.message, retryable: false } }, e.code === "payload_too_large" ? 413 : 400);
    return json({ error: { code: "internal", message: "internal error", retryable: true } }, 500);
  }
  }
};
