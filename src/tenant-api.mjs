// Tenant-scoped dashboard/approvals API + billing webhook receivers.
// GATED OFF by default (TENANCY_ENABLED / BILLING_WEBHOOKS_ENABLED): with
// the flags unset these routes answer 503 and operator mode is untouched.
// Tenant auth is a DB session (cookie or Bearer ogbt1.…); operator bearers
// are rejected explicitly. Approval decisions delegate to the SAME
// decideProposal() the operator approval lane uses, after tenant role +
// entitlement + org-ownership checks — semantics cannot drift.
import { parseCookies, csrfOriginOk, clearCookie,
  redactSecrets, isClientId } from "./security.mjs";
import { RATE_POLICIES, createCompositeLimiter, dimensionKeys, ipKey,
  retryAfterSeconds } from "./rate-limit.mjs";
import { tenancyEnabled, resolveTenantSession, assertTenantAction,
  entitlementDecision,
  listOrgClients, getOrgClient, listOrgProposals, getOrgProposal,
  isOperatorCredential, isTenantSessionToken, TenantError,
  TENANT_SESSION_COOKIE, PLAN_CATALOG } from "./tenancy.mjs";
import { billingWebhooksEnabled, billingSecretConfigured,
  parsePricePlanMap, verifyPaddleSignature, verifyRazorpaySignature,
  normalizePaddleEvent, normalizeRazorpayEvent, applyBillingEvent } from "./billing.mjs";
import { publicProposal } from "./proposals.mjs";

const SEC_HEADERS = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "cache-control": "no-store", "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=()" };
const json = (o, s = 200, extra = {}) => new Response(JSON.stringify(o),
  { status: s, headers: { "content-type": "application/json", ...SEC_HEADERS, ...extra } });
const apiError = (code, message, status, retryable = false, extra = {}) =>
  json({ error: { code, message, retryable } }, status, extra);
const rateLimited = retryAfterMs => apiError("rate_limited",
  "rate limit exceeded; retry later", 429, true,
  { "retry-after": String(retryAfterSeconds(retryAfterMs)) });

// Composite per-IP + per-principal + per-tenant limits (src/rate-limit.mjs,
// docs/architecture.md §5). Principal keys are user/provider ids, never
// raw tokens. Valid credentials bypass the auth-fail counter.
const limiterFor = lane => createCompositeLimiter(RATE_POLICIES[lane]);
const limiters = {
  authFail: limiterFor("auth_fail"),
  tenantRead: limiterFor("tenant_read"),
  tenantDecide: limiterFor("tenant_decide"),
  webhook: limiterFor("webhook"),
};
const clientIp = req => ipKey(req.headers.get("cf-connecting-ip") || "unknown");
const authFailKeys = req => dimensionKeys("auth_fail", { ip: clientIp(req) });

function presentedCredential(req) {
  const auth = req.headers.get("authorization") || "";
  const m = /^Bearer[ \t]+(.+)$/i.exec(auth.trim());
  if (m) return { token: m[1].trim(), via: "bearer" };
  const cookie = parseCookies(req)[TENANT_SESSION_COOKIE];
  if (cookie) return { token: cookie, via: "cookie" };
  return { token: null, via: null };
}

/** Resolve + gate a tenant request. Returns {ctx} or {error: Response}. */
async function tenantGate(req, env, action) {
  if (!tenancyEnabled(env))
    return { error: apiError("tenancy_disabled",
      "multi-tenant mode is not enabled on this deployment", 503) };
  const { token, via } = presentedCredential(req);
  // Operator bearers are never tenants — say so, don't just 401.
  if (token && isOperatorCredential(env, token))
    return { error: apiError("operator_bearer_not_tenant",
      "operator bearers cannot be used as tenant credentials", 403) };
  if (!token || !isTenantSessionToken(token)) {
    const keys = authFailKeys(req);
    if (limiters.authFail.exceeded(keys))
      return { error: rateLimited(limiters.authFail.retryAfterMs(keys)) };
    limiters.authFail.check(keys);
    return { error: apiError("unauthorized", "tenant session required", 401) };
  }
  let ctx;
  try { ctx = await resolveTenantSession(env, token); }
  catch (e) {
    if (e instanceof TenantError) return { error: apiError(e.code, e.message, e.status) };
    throw e;
  }
  if (!ctx) {
    limiters.authFail.check(authFailKeys(req));
    return { error: apiError("unauthorized", "tenant session invalid or expired", 401) };
  }
  // Cookie auth is ambient: mutating calls need CSRF header + same Origin.
  // Bearer ogbt1.… is not ambient and needs neither.
  if (via === "cookie" && req.method !== "GET" && !csrfOriginOk(req))
    return { error: apiError("csrf_failed",
      "missing CSRF header or cross-origin request", 403) };
  const lane = action === "approve" ? "tenant_decide" : "tenant_read";
  const gate = limiters[lane === "tenant_decide" ? "tenantDecide" : "tenantRead"]
    .check(dimensionKeys(lane,
      { ip: clientIp(req), principal: ctx.userId, tenant: ctx.orgId }));
  if (!gate.ok) return { error: rateLimited(gate.retryAfterMs) };
  try {
    // action=null (me/logout): session validity only, so a suspended or
    // lapsed org can still see its status and sign out.
    const decision = action ? assertTenantAction(ctx, action) : null;
    return { ctx, decision, via };
  } catch (e) {
    if (e instanceof TenantError) return { error: apiError(e.code, e.message, e.status) };
    throw e;
  }
}

async function readJson(req, maxBytes = 16384) {
  if (Number(req.headers.get("content-length") || 0) > maxBytes) {
    const e = new Error("body too large"); e.code = "payload_too_large"; throw e;
  }
  const raw = await req.text();
  if (raw.length > maxBytes) {
    const e = new Error("body too large"); e.code = "payload_too_large"; throw e;
  }
  if (!raw) return {};
  try { return JSON.parse(raw); }
  catch { const e = new Error("request body must be valid JSON"); e.code = "invalid_json"; throw e; }
}

/** Tenant routes. deps: {decideProposal(env,id,action,body,actor), audit}
 *  decideProposal returns {status, body} exactly like the operator lane. */
export async function handleTenantRoute(req, env, deps = {}) {
  const url = new URL(req.url);
  const path = url.pathname;
  if (!path.startsWith("/api/tenant/")) return null;
  try {
    if (path === "/api/tenant/logout") {
      if (req.method !== "POST") return apiError("method_not_allowed", "POST only", 405);
      const gate = await tenantGate(req, env, null);
      if (gate.error) return gate.error;
      try {
        await env.DB.prepare(
          "UPDATE gbp_tenant_sessions SET revoked_at=? WHERE id=?")
          .bind(new Date().toISOString(), gate.ctx.sessionId).run();
      } catch { /* cookie cleared regardless */ }
      return json({ ok: true }, 200,
        { "set-cookie": clearCookie(TENANT_SESSION_COOKIE) });
    }
    if (path === "/api/tenant/me") {
      if (req.method !== "GET") return apiError("method_not_allowed", "GET only", 405);
      const gate = await tenantGate(req, env, null);
      if (gate.error) return gate.error;
      const { ctx } = gate;
      const decision = entitlementDecision(ctx.org, "read");
      return json({ user: { id: ctx.userId, email: ctx.email },
        org: { id: ctx.orgId, slug: ctx.orgSlug, name: ctx.orgName },
        role: ctx.role, plan_id: ctx.org.plan_id,
        plan_limits: PLAN_CATALOG[ctx.org.plan_id] || null,
        entitlement: { status: ctx.org.entitlement_status,
          mode: decision.mode, current_period_end: ctx.org.current_period_end } });
    }
    if (path === "/api/tenant/clients") {
      if (req.method !== "GET") return apiError("method_not_allowed", "GET only", 405);
      const gate = await tenantGate(req, env, "read");
      if (gate.error) return gate.error;
      const rows = await listOrgClients(env, gate.ctx.orgId);
      // No google_email, no tokens: id/label/status only, org-scoped in SQL.
      return json({ clients: rows.map(r => ({ id: r.id, label: r.label,
        revoked: !!r.revoked, created_at: r.created_at })) });
    }
    const clientMatch = path.match(/^\/api\/tenant\/clients\/([a-z0-9][a-z0-9-]{0,63})$/);
    if (clientMatch) {
      if (req.method !== "GET") return apiError("method_not_allowed", "GET only", 405);
      const gate = await tenantGate(req, env, "read");
      if (gate.error) return gate.error;
      const row = await getOrgClient(env, gate.ctx.orgId, clientMatch[1]);
      // Cross-org and unknown are indistinguishable (no existence oracle).
      if (!row) return apiError("unknown_client", "unknown client", 404);
      return json({ client: { id: row.id, label: row.label,
        revoked: !!row.revoked, created_at: row.created_at } });
    }
    if (path === "/api/tenant/approvals") {
      if (req.method !== "GET") return apiError("method_not_allowed", "GET only", 405);
      const gate = await tenantGate(req, env, "read");
      if (gate.error) return gate.error;
      const status = url.searchParams.get("status") || "pending";
      if (!["pending", "approved", "rejected", "expired", "all"].includes(status))
        return apiError("invalid_argument",
          "status must be pending|approved|rejected|expired|all", 400);
      const clientId = url.searchParams.get("client_id") || null;
      if (clientId && !isClientId(clientId))
        return apiError("invalid_argument", "client_id must be a lowercase slug", 400);
      let rows = await listOrgProposals(env, gate.ctx.orgId,
        { status: status === "all" ? null : status, limit: 100 });
      if (clientId) rows = rows.filter(r => r.client_id === clientId);
      return json({ proposals: rows.map(r => publicProposal(r)),
        count: rows.length, can_approve: gate.ctx.role !== "viewer" });
    }
    const decisionMatch = path.match(
      /^\/api\/tenant\/proposals\/([A-Za-z0-9-]{1,64})\/(approve|reject)$/);
    if (decisionMatch) {
      if (req.method !== "POST") return apiError("method_not_allowed", "POST only", 405);
      const gate = await tenantGate(req, env, "approve");
      if (gate.error) return gate.error;
      const [, proposalId, action] = decisionMatch;
      // Org ownership first, indistinguishable 404 for cross-org ids.
      const owned = await getOrgProposal(env, gate.ctx.orgId, proposalId);
      if (!owned) return apiError("unknown_proposal", "unknown proposal", 404);
      if (typeof deps.decideProposal !== "function")
        return apiError("server_misconfigured", "service unavailable", 503);
      const body = await readJson(req).catch(e => {
        if (e.code === "invalid_json") return {}; throw e;
      });
      const actor = { type: "tenant", userId: gate.ctx.userId,
        orgId: gate.ctx.orgId, role: gate.ctx.role };
      const result = await deps.decideProposal(env, proposalId, action, body, actor);
      await deps.audit?.(env, owned.client_id, `tenant_proposal_${action}`,
        `${proposalId} by user ${gate.ctx.userId} org ${gate.ctx.orgId} -> ${result.status}`);
      return json(result.body, result.status);
    }
    return apiError("not_found", "unknown tenant endpoint", 404);
  } catch (e) {
    if (e instanceof TenantError) return apiError(e.code, e.message, e.status);
    if (e.code === "payload_too_large") return apiError(e.code, e.message, 413);
    if (e.code === "migration_required") return apiError(e.code, e.message, 503);
    return apiError("internal", "internal error", 500, true);
  }
}

/** Billing webhook receivers: POST /webhooks/paddle | /webhooks/razorpay.
 *  Signature over the RAW body, then normalize + idempotent apply.
 *  Verified-but-unprocessable events answer 200 quarantined/ignored (retry
 *  cannot fix an unmapped price); signature failure 401; apply failure 500
 *  so the provider retries and dedupe re-drives safely. */
export async function handleBillingWebhookRoute(req, env, deps = {}) {
  const url = new URL(req.url);
  const provider = url.pathname === "/webhooks/paddle" ? "paddle"
    : url.pathname === "/webhooks/razorpay" ? "razorpay" : null;
  if (!provider) return null;
  if (req.method !== "POST") return apiError("method_not_allowed", "POST only", 405);
  if (!billingWebhooksEnabled(env) || !billingSecretConfigured(env, provider))
    return apiError("billing_disabled",
      "billing webhooks are not enabled on this deployment", 503);
  if (Number(req.headers.get("content-length") || 0) > 262144)
    return apiError("payload_too_large", "body too large", 413);
  const raw = await req.text();
  if (raw.length > 262144) return apiError("payload_too_large", "body too large", 413);
  const secret = provider === "paddle"
    ? env.PADDLE_WEBHOOK_SECRET : env.RAZORPAY_WEBHOOK_SECRET;
  const verified = provider === "paddle"
    ? await verifyPaddleSignature(raw, req.headers.get("paddle-signature"), secret)
    : await verifyRazorpaySignature(raw, req.headers.get("x-razorpay-signature"), secret);
  if (!verified) {
    limiters.authFail.check(authFailKeys(req));
    return apiError("unauthorized", "invalid webhook signature", 401);
  }
  // Signature first, then limit, then dedupe (docs/architecture.md §5):
  // unsigned bodies are never processed, verified floods are capped
  // per IP + provider before any DB work.
  const gate = limiters.webhook.check(dimensionKeys("webhook",
    { ip: clientIp(req), principal: provider }));
  if (!gate.ok) return rateLimited(gate.retryAfterMs);
  let body;
  try { body = JSON.parse(raw); }
  catch { return apiError("invalid_json", "request body must be valid JSON", 400); }
  const event = provider === "paddle"
    ? normalizePaddleEvent(body, parsePricePlanMap(env.PADDLE_PRICE_PLAN_MAP))
    : normalizeRazorpayEvent(body, req.headers.get("x-razorpay-event-id"),
        parsePricePlanMap(env.RAZORPAY_PLAN_PLAN_MAP));
  if (!event) return json({ ok: true, outcome: "quarantined", reason: "unparseable_event" });
  if (event.ignored) return json({ ok: true, outcome: "ignored", reason: "non_subscription_event" });
  try {
    const result = await applyBillingEvent(env, event, raw);
    await deps.audit?.(env, null, `billing_webhook_${provider}`,
      redactSecrets(`${event.eventType} ${event.eventId || "?"} -> ${result.outcome}`));
    return json({ ok: true, ...result });
  } catch (e) {
    if (e.code === "migration_required") return apiError(e.code, e.message, 503);
    return apiError("internal", "webhook apply failed; retry", 500, true);
  }
}
