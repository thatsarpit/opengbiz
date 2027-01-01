// Payments — Razorpay (India domestic + export B2B) live rail, Paddle MoR
// design fallback. Everything fail-closed: no env keys -> 503, no checkout.
// Keys are Worker secrets only (RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET /
// RAZORPAY_WEBHOOK_SECRET, plan ids RAZORPAY_PLAN_<PLAN>_<BILLING>).
// Entitlements are granted ONLY by verified webhooks, never checkout
// callbacks. Webhook events are idempotent by event id (migration 0011).
import { timingSafeEqualStr } from "./security.mjs";
import { priceFor, assertCheckoutRegion } from "./pricing.mjs";

export const razorpayConfigured = (env) =>
  Boolean(env.RAZORPAY_KEY_ID && env.RAZORPAY_KEY_SECRET && env.RAZORPAY_WEBHOOK_SECRET);
export const paddleConfigured = (env) =>
  Boolean(env.PADDLE_API_KEY && env.PADDLE_WEBHOOK_SECRET);

const planEnvKey = (plan, billing) =>
  `RAZORPAY_PLAN_${String(plan).toUpperCase()}_${String(billing).toUpperCase()}`;

export async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, "0")).join("");
}
export async function verifyRazorpayWebhook(env, rawBody, signature) {
  if (!razorpayConfigured(env) || !signature) return false;
  return timingSafeEqualStr(await hmacHex(env.RAZORPAY_WEBHOOK_SECRET, rawBody), String(signature));
}
// Checkout callback signature: HMAC_SHA256(payment_id + "|" + subscription_id)
export async function verifyRazorpayCheckout(env, { paymentId, subscriptionId, signature }) {
  if (!razorpayConfigured(env) || !signature) return false;
  return timingSafeEqualStr(
    await hmacHex(env.RAZORPAY_KEY_SECRET, `${paymentId}|${subscriptionId}`), String(signature));
}

export async function createRazorpaySubscription(env, input, fetchFn = fetch) {
  if (!razorpayConfigured(env)) { const e = new Error("payments not configured"); e.code = "payments_unconfigured"; throw e; }
  const { plan, billing = "annual", email, clientId, billingCountry } = input || {};
  if (!["annual", "monthly"].includes(billing)) { const e = new Error("billing must be annual|monthly"); e.code = "invalid_argument"; throw e; }
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(email || ""))) { const e = new Error("valid email required"); e.code = "invalid_argument"; throw e; }
  // Razorpay rail in this build is India-domestic INR only. International
  // buyers go through the MoR so VAT/sales-tax liability is not the seller's;
  // Razorpay international stays a manual B2B export-invoice rail.
  const region = assertCheckoutRegion({ billingCountry, band: "C", currency: "INR" });
  const price = priceFor(plan, region.band, region.currency, billing);
  if (!price) { const e = new Error("unknown plan"); e.code = "invalid_argument"; throw e; }
  const planId = env[planEnvKey(plan, billing)];
  if (!planId) { const e = new Error(`missing ${planEnvKey(plan, billing)}`); e.code = "payments_unconfigured"; throw e; }
  const res = await fetchFn("https://api.razorpay.com/v1/subscriptions", {
    method: "POST",
    headers: { "content-type": "application/json",
      authorization: "Basic " + btoa(`${env.RAZORPAY_KEY_ID}:${env.RAZORPAY_KEY_SECRET}`) },
    body: JSON.stringify({ plan_id: planId, total_count: billing === "annual" ? 10 : 120,
      quantity: 1, customer_notify: 1,
      notes: { plan, billing, client_id: clientId || "", email, country: region.country,
        band: region.band, currency: region.currency, amount: String(price.amount) } }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.id) { const e = new Error("razorpay subscription create failed"); e.code = "payment_provider_error"; throw e; }
  return { provider: "razorpay", subscription_id: data.id, key_id: env.RAZORPAY_KEY_ID,
    plan, billing, amount: price.amount, currency: price.currency, formatted: price.formatted,
    status: data.status || "created" };
}

const ENTITLEMENT_EVENTS = {
  "subscription.activated": "active", "subscription.charged": "active",
  "subscription.resumed": "active", "subscription.paused": "paused",
  "subscription.halted": "past_due", "subscription.cancelled": "cancelled",
  "subscription.completed": "cancelled", "payment.failed": "past_due",
};
export async function handleRazorpayWebhook(env, rawBody, signature, eventId) {
  if (!(await verifyRazorpayWebhook(env, rawBody, signature))) {
    const e = new Error("invalid webhook signature"); e.code = "invalid_signature"; throw e; }
  let event; try { event = JSON.parse(rawBody); } catch { const e = new Error("invalid JSON"); e.code = "invalid_argument"; throw e; }
  const type = event.event || "";
  const sub = event.payload?.subscription?.entity || {};
  const pay = event.payload?.payment?.entity || {};
  const notes = sub.notes || pay.notes || {};
  const id = String(eventId || `${type}:${sub.id || pay.id || ""}:${pay.id || sub.current_end || ""}`);
  const status = ENTITLEMENT_EVENTS[type];
  // Idempotency: first writer wins; replays are acknowledged, not re-applied.
  const ins = await env.DB.prepare(
    "INSERT OR IGNORE INTO gbp_payment_events (event_id, provider, type, subscription_id) VALUES (?,?,?,?)")
    .bind(id, "razorpay", type, sub.id || null).run();
  if ((ins.meta?.changes || 0) === 0) return { ok: true, duplicate: true, type };
  if (status && (notes.client_id || notes.email)) {
    await env.DB.prepare(`INSERT INTO gbp_entitlements
      (client_id, email, provider, subscription_id, plan, billing, band, currency, status, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,CURRENT_TIMESTAMP)
      ON CONFLICT(provider, subscription_id) DO UPDATE SET status=excluded.status,
        plan=excluded.plan, billing=excluded.billing, updated_at=CURRENT_TIMESTAMP`)
      .bind(notes.client_id || null, notes.email || null, "razorpay", sub.id || pay.subscription_id || null,
        notes.plan || null, notes.billing || null, notes.band || null, notes.currency || null, status).run();
  }
  return { ok: true, duplicate: false, type, status: status || "ignored" };
}
export async function entitlementFor(env, clientId) {
  try {
    const row = await env.DB.prepare(
      "SELECT plan,billing,status,provider,currency,band FROM gbp_entitlements WHERE client_id=? ORDER BY updated_at DESC LIMIT 1")
      .bind(clientId).first();
    return row && row.status === "active" ? { entitled: true, ...row } : { entitled: false, status: row?.status || "none" };
  } catch { return { entitled: false, status: "migration_required" }; }
}
