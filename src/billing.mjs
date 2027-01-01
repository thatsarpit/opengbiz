// Paddle (international, merchant of record) + Razorpay (India INR/UPI)
// billing integration DESIGN, implemented to the webhook/entitlement layer
// only. There is deliberately NO checkout creation, NO provider API call and
// NO live key anywhere in this repo: webhooks are received, signature-
// verified, deduplicated and applied to org entitlements, gated off unless
// TENANCY_ENABLED and BILLING_WEBHOOKS_ENABLED are both "true" and a
// provider webhook secret is configured (distinct from every operator lane).
// See docs/billing.md for the checkout flow that feeds this, launch gates
// and reconciliation. Browser checkout success NEVER grants entitlement;
// only a verified webhook does.
import { timingSafeEqualStr, secretConfigured } from "./security.mjs";
import { sha256Hex } from "./oauth.mjs";
import { isPlanId, tenancyEnabled, tenancyMigrationError } from "./tenancy.mjs";

export const billingWebhooksEnabled = env =>
  tenancyEnabled(env) && env?.BILLING_WEBHOOKS_ENABLED === "true";

/** A webhook secret must be set, long enough, and not reuse any operator
 *  lane credential (reuse would collapse the billing trust boundary). */
export function billingSecretConfigured(env, provider) {
  const secret = provider === "paddle" ? env?.PADDLE_WEBHOOK_SECRET
    : provider === "razorpay" ? env?.RAZORPAY_WEBHOOK_SECRET : null;
  if (!secretConfigured(secret)) return false;
  const others = ["MCP_BEARER_TOKEN", "APPROVAL_BEARER_TOKEN",
    "DASHBOARD_BEARER_TOKEN", "OAUTH_OPERATOR_TOKEN", "CRON_BEARER_TOKEN",
    "PUBSUB_SECRET", "GOOGLE_CLIENT_SECRET", "TOKEN_ENCRYPTION_KEY",
    provider === "paddle" ? "RAZORPAY_WEBHOOK_SECRET" : "PADDLE_WEBHOOK_SECRET"];
  return !others.some(k => env?.[k] && String(env[k]) === String(secret));
}

/** Provider price/plan id -> internal plan id, from env JSON, e.g.
 *  PADDLE_PRICE_PLAN_MAP={"pri_...":"solo"} RAZORPAY_PLAN_PLAN_MAP={"plan_...":"solo"}
 *  Invalid JSON, unknown plan ids or non-string keys fail closed ({}), so an
 *  unmapped price can never grant an entitlement by accident. */
export function parsePricePlanMap(raw) {
  if (!raw || typeof raw !== "string") return {};
  let v;
  try { v = JSON.parse(raw); } catch { return {}; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  const out = {};
  for (const [k, plan] of Object.entries(v))
    if (typeof k === "string" && k && isPlanId(plan) && plan !== "self_host")
      out[k] = plan;
  return out;
}

async function hmacSha256Hex(secret, message) {
  const key = await crypto.subtle.importKey("raw",
    new TextEncoder().encode(String(secret)),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key,
    new TextEncoder().encode(String(message))));
  return [...sig].map(b => b.toString(16).padStart(2, "0")).join("");
}

/** Paddle Billing: `Paddle-Signature: ts=<unix>;h1=<hex>[;h1=<hex>...]`,
 *  HMAC-SHA256 over `${ts}:${rawBody}` with the notification-destination
 *  secret. Multiple h1 values occur during secret rotation; any may match.
 *  Timestamp tolerance bounds replay; event_id dedupe (below) is the second
 *  layer. Verify against the RAW body, never re-serialized JSON. */
export async function verifyPaddleSignature(rawBody, header, secret,
  { now = Date.now(), toleranceSeconds = 300 } = {}) {
  if (!secretConfigured(secret) || typeof header !== "string") return false;
  let ts = null;
  const h1s = [];
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    const k = part.slice(0, i).trim(), v = part.slice(i + 1).trim();
    if (k === "ts") ts = v;
    else if (k === "h1" && /^[0-9a-f]{64}$/i.test(v)) h1s.push(v.toLowerCase());
  }
  if (!ts || !/^\d{1,12}$/.test(ts) || !h1s.length) return false;
  if (Math.abs(now / 1000 - Number(ts)) > toleranceSeconds) return false;
  const expected = await hmacSha256Hex(secret, `${ts}:${rawBody}`);
  return h1s.some(h => timingSafeEqualStr(h, expected));
}

/** Razorpay: `x-razorpay-signature` is hex HMAC-SHA256 of the raw body with
 *  the webhook secret (NOT the API key secret). No timestamp is signed, so
 *  replay protection is the x-razorpay-event-id dedupe below. */
export async function verifyRazorpaySignature(rawBody, header, secret) {
  if (!secretConfigured(secret) || typeof header !== "string") return false;
  const presented = header.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(presented)) return false;
  return timingSafeEqualStr(presented, await hmacSha256Hex(secret, rawBody));
}

// --- Normalization ----------------------------------------------------------
// Canonical event: {provider, eventId, eventType, occurredAt (ISO),
// orgId, checkoutIntentId, customerId, subscriptionId, planId,
// entitlementStatus, currentPeriodEnd, cancelAtPeriodEnd}
// orgId/checkoutIntentId come from server-set custom_data (Paddle) / notes
// (Razorpay) and are only a CLAIM until applyBillingEvent links them to an
// existing org + checkout intent / customer / subscription.
const cleanId = v => (typeof v === "string" && v.length <= 200 && /^[A-Za-z0-9._:-]+$/.test(v)) ? v : null;
const isoOrNull = v => {
  const t = typeof v === "number" ? v * 1000 : Date.parse(v || "");
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

// Paddle subscription.status: active | trialing | past_due | paused | canceled
const PADDLE_STATUS = { active: "active", trialing: "trialing",
  past_due: "past_due", paused: "paused", canceled: "cancelled" };
// Razorpay subscription.status: created | authenticated | active | pending |
// halted | paused | cancelled | completed | expired
const RAZORPAY_STATUS = { created: "incomplete", authenticated: "incomplete",
  active: "active", pending: "past_due", halted: "past_due",
  paused: "paused", cancelled: "cancelled", completed: "cancelled",
  expired: "cancelled" };

export function normalizePaddleEvent(body, pricePlanMap = {}) {
  const data = body?.data;
  if (!body || typeof body !== "object" || !data || typeof data !== "object")
    return null;
  const eventType = typeof body.event_type === "string" ? body.event_type : "";
  // Only subscription lifecycle events move entitlements. Transaction events
  // are recorded by the caller as ignored (payment evidence, not access).
  if (!eventType.startsWith("subscription.")) return { ignored: true, eventType };
  const priceId = data.items?.[0]?.price?.id;
  const scheduled = data.scheduled_change;
  return {
    provider: "paddle",
    eventId: cleanId(body.event_id),
    eventType,
    occurredAt: isoOrNull(body.occurred_at),
    orgId: cleanId(data.custom_data?.org_id),
    checkoutIntentId: cleanId(data.custom_data?.checkout_intent_id),
    customerId: cleanId(data.customer_id),
    subscriptionId: cleanId(data.id),
    planId: (typeof priceId === "string" && pricePlanMap[priceId]) || null,
    entitlementStatus: PADDLE_STATUS[data.status] || null,
    currentPeriodEnd: isoOrNull(data.current_billing_period?.ends_at),
    cancelAtPeriodEnd: scheduled?.action === "cancel" || data.status === "canceled",
  };
}

export function normalizeRazorpayEvent(body, eventIdHeader, pricePlanMap = {}) {
  if (!body || typeof body !== "object") return null;
  const eventType = typeof body.event === "string" ? body.event : "";
  if (!eventType.startsWith("subscription."))
    return { ignored: true, eventType };
  const sub = body.payload?.subscription?.entity;
  if (!sub || typeof sub !== "object") return null;
  return {
    provider: "razorpay",
    eventId: cleanId(eventIdHeader),
    eventType,
    occurredAt: isoOrNull(body.created_at),
    orgId: cleanId(sub.notes?.org_id),
    checkoutIntentId: cleanId(sub.notes?.checkout_intent_id),
    customerId: cleanId(sub.customer_id),
    subscriptionId: cleanId(sub.id),
    planId: (typeof sub.plan_id === "string" && pricePlanMap[sub.plan_id]) || null,
    // subscription.charged is successful-charge evidence: access extends to
    // current_end even if the entity status lags.
    entitlementStatus: eventType === "subscription.charged"
      ? "active" : (RAZORPAY_STATUS[sub.status] || null),
    currentPeriodEnd: isoOrNull(sub.current_end),
    cancelAtPeriodEnd: sub.status === "cancelled" || !!sub.has_scheduled_changes,
  };
}

// --- Idempotent application -------------------------------------------------
const isMissing = e => /no such (table|column)|has no (table|column)/i
  .test(String(e?.message || e));
const GRACE_DAYS = 7; // past_due grace; entitlementDecision enforces it

/** Apply one verified, normalized event. Returns
 *  {outcome: processed|duplicate|ignored_stale|quarantined, reason?}.
 *  Idempotency: gbp_billing_events UNIQUE(provider,event_id) is claimed
 *  first; a redelivery with the same payload hash is a duplicate, the same
 *  event_id with a different payload is quarantined (never applied twice,
 *  never silently overwritten). Out-of-order events older than the
 *  subscription's last applied event are ignored. Unknown org/plan/status
 *  or an unlinked org claim is quarantined for operator review — a webhook
 *  can never create an org or grant a plan it cannot prove. */
export async function applyBillingEvent(env, event, rawBody, now = Date.now()) {
  if (!event || event.ignored) return { outcome: "ignored", reason: "non_subscription_event" };
  if (!event.eventId || !event.subscriptionId)
    return { outcome: "quarantined", reason: "missing_event_or_subscription_id" };
  const payloadHash = await sha256Hex(String(rawBody ?? ""));
  const nowIso = new Date(now).toISOString();
  let claimed = true;
  try {
    await env.DB.prepare(
      `INSERT INTO gbp_billing_events(provider,event_id,payload_hash,event_type,
         org_id,subscription_id,status,occurred_at,received_at)
       VALUES(?,?,?,?,?,?, 'received',?,?)`)
      .bind(event.provider, event.eventId, payloadHash, event.eventType,
        event.orgId, event.subscriptionId, event.occurredAt, nowIso).run();
  } catch (e) {
    if (isMissing(e)) throw tenancyMigrationError();
    if (!/unique|constraint/i.test(String(e?.message || e))) throw e;
    claimed = false;
  }
  if (!claimed) {
    const existing = await env.DB.prepare(
      `SELECT payload_hash,status,received_at FROM gbp_billing_events
        WHERE provider=? AND event_id=?`)
      .bind(event.provider, event.eventId).first();
    if (!existing || existing.payload_hash !== payloadHash)
      return { outcome: "quarantined", reason: "event_id_payload_conflict" };
    // A failed apply (or a claim abandoned >10 min, e.g. isolate died) may
    // be re-driven by the provider's retry: atomically take the row back.
    // Processed/quarantined/ignored rows are terminal duplicates.
    const staleClaim = existing.status === "received" &&
      Date.parse(existing.received_at || "") < now - 10 * 60e3;
    if (existing.status !== "failed" && !staleClaim)
      return { outcome: "duplicate", reason: `already_${existing.status}` };
    const took = await env.DB.prepare(
      `UPDATE gbp_billing_events SET status='received', error=NULL, received_at=?
        WHERE provider=? AND event_id=? AND status=?`)
      .bind(nowIso, event.provider, event.eventId, existing.status).run();
    if ((took.meta?.changes || 0) !== 1)
      return { outcome: "duplicate", reason: "concurrent_redrive" };
  }
  const finish = async (status, outcome, reason) => {
    try {
      await env.DB.prepare(
        `UPDATE gbp_billing_events SET status=?, error=?, processed_at=?
          WHERE provider=? AND event_id=?`)
        .bind(status, reason || null, nowIso, event.provider, event.eventId).run();
    } catch { /* event row is audit; entitlement outcome stands */ }
    return { outcome, reason };
  };
  try {
    if (!event.orgId || !event.planId || !event.entitlementStatus || !event.occurredAt)
      return finish("quarantined", "quarantined",
        !event.orgId ? "missing_org_claim"
          : !event.planId ? "unmapped_price_or_plan"
          : !event.entitlementStatus ? "unknown_subscription_status"
          : "missing_occurred_at");
    const org = await env.DB.prepare(
      `SELECT id,status,entitlement_status,billing_provider,billing_customer_id,
              billing_subscription_id FROM gbp_orgs WHERE id=?`)
      .bind(event.orgId).first();
    if (!org) return finish("quarantined", "quarantined", "unknown_org");
    // Linkage proof: the org claim must match a server-created checkout
    // intent for this org+plan+provider, or an already-linked customer /
    // subscription. custom_data/notes alone never grants access.
    let linked = (org.billing_provider === event.provider &&
      ((event.customerId && org.billing_customer_id === event.customerId) ||
       org.billing_subscription_id === event.subscriptionId));
    if (!linked && event.checkoutIntentId) {
      const intent = await env.DB.prepare(
        `SELECT id FROM gbp_checkout_intents
          WHERE id=? AND org_id=? AND provider=? AND plan_id=?
            AND status IN ('created','completed') AND expires_at>?`)
        .bind(event.checkoutIntentId, event.orgId, event.provider,
          event.planId, nowIso).first();
      linked = !!intent;
    }
    if (!linked) return finish("quarantined", "quarantined", "unlinked_org_claim");
    // One live subscription per org: a second provider cannot grant while
    // the first is still active/trialing/past_due (switch = cancel first).
    if (org.billing_provider && org.billing_provider !== event.provider &&
        org.billing_subscription_id &&
        ["active", "trialing", "past_due"].includes(org.entitlement_status))
      return finish("quarantined", "quarantined",
        "org_already_linked_other_provider");
    // Out-of-order guard + terminal guard, per provider subscription.
    const sub = await env.DB.prepare(
      `SELECT org_id,status,last_event_at FROM gbp_subscriptions
        WHERE provider=? AND provider_subscription_id=?`)
      .bind(event.provider, event.subscriptionId).first();
    if (sub && sub.org_id !== event.orgId)
      return finish("quarantined", "quarantined", "subscription_linked_to_other_org");
    const occurredMs = Date.parse(event.occurredAt || "");
    const lastMs = Date.parse(sub?.last_event_at || "");
    if (sub && Number.isFinite(occurredMs) && Number.isFinite(lastMs) &&
        occurredMs < lastMs)
      return finish("ignored", "ignored_stale", "older_than_last_applied_event");
    if (sub?.status === "cancelled" && event.entitlementStatus === "active" &&
        !(Number.isFinite(occurredMs) && Number.isFinite(lastMs) && occurredMs > lastMs))
      return finish("ignored", "ignored_stale", "terminal_subscription_not_reactivated_by_stale_event");
    const graceEndsAt = event.entitlementStatus === "past_due"
      ? new Date(now + GRACE_DAYS * 864e5).toISOString() : null;
    await env.DB.prepare(
      `INSERT INTO gbp_subscriptions(id,org_id,provider,provider_customer_id,
         provider_subscription_id,plan_id,status,current_period_end,
         cancel_at_period_end,last_event_id,last_event_at,updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(provider,provider_subscription_id) DO UPDATE SET
         org_id=excluded.org_id, provider_customer_id=excluded.provider_customer_id,
         plan_id=excluded.plan_id, status=excluded.status,
         current_period_end=excluded.current_period_end,
         cancel_at_period_end=excluded.cancel_at_period_end,
         last_event_id=excluded.last_event_id,
         last_event_at=excluded.last_event_at, updated_at=excluded.updated_at`)
      .bind(`${event.provider}:${event.subscriptionId}`, event.orgId,
        event.provider, event.customerId, event.subscriptionId, event.planId,
        event.entitlementStatus, event.currentPeriodEnd,
        event.cancelAtPeriodEnd ? 1 : 0, event.eventId, event.occurredAt,
        nowIso).run();
    await env.DB.prepare(
      `UPDATE gbp_orgs SET plan_id=?, entitlement_status=?,
         current_period_end=?, grace_ends_at=?, billing_provider=?,
         billing_customer_id=COALESCE(?,billing_customer_id),
         billing_subscription_id=?, last_billing_event_at=?, updated_at=?
       WHERE id=?`)
      .bind(event.planId, event.entitlementStatus, event.currentPeriodEnd,
        graceEndsAt, event.provider, event.customerId, event.subscriptionId,
        event.occurredAt, nowIso, event.orgId).run();
    if (event.checkoutIntentId) {
      try {
        await env.DB.prepare(
          `UPDATE gbp_checkout_intents SET status='completed', completed_at=?
            WHERE id=? AND org_id=?`)
          .bind(nowIso, event.checkoutIntentId, event.orgId).run();
      } catch { /* intent bookkeeping only */ }
    }
    return finish("processed", "processed", event.entitlementStatus);
  } catch (e) {
    if (isMissing(e)) throw tenancyMigrationError();
    // Mark failed and rethrow: the caller answers 500, the provider
    // retries, and the dedupe claim above re-drives a failed row instead
    // of treating the retry as a terminal duplicate.
    await finish("failed", "failed", String(e?.message || e).slice(0, 200));
    throw e;
  }
}
