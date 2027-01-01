import test from "node:test";
import assert from "node:assert/strict";
import { pricingForCountry, regionForCountry, priceFor, assertCheckoutRegion } from "../src/pricing.mjs";
import { razorpayConfigured, createRazorpaySubscription, handleRazorpayWebhook, hmacHex, verifyRazorpayCheckout } from "../src/payments.mjs";

test("regional bands and currencies", () => {
  assert.equal(pricingForCountry("IN").plans[0].annual.formatted, "₹499");
  assert.equal(pricingForCountry("IN").rail, "razorpay");
  assert.equal(pricingForCountry("US").plans[0].annual.amount, 12);
  assert.equal(pricingForCountry("BR").currency, "BRL");
  assert.equal(pricingForCountry("BR").plans[0].annual.amount, 39);
  assert.equal(pricingForCountry("DE").currency, "EUR");
  assert.equal(pricingForCountry("NG").band, "D");
  assert.equal(pricingForCountry("XX").band, "A"); // Tor/unknown: no discount
  assert.equal(pricingForCountry(null).detected, false);
  assert.equal(priceFor("solo", "A", "USD", "monthly").amount, 15);
});
test("checkout region anti-arbitrage", () => {
  assert.throws(() => assertCheckoutRegion({ billingCountry: "US", band: "C", currency: "INR" }),
    e => e.code === "region_mismatch");
  assert.equal(assertCheckoutRegion({ billingCountry: "IN", band: "C", currency: "INR" }).rail, "razorpay");
});
const env = { RAZORPAY_KEY_ID: "rzp_test_x", RAZORPAY_KEY_SECRET: "test-secret",
  RAZORPAY_WEBHOOK_SECRET: "wh-secret", RAZORPAY_PLAN_SOLO_ANNUAL: "plan_test" };
test("razorpay gated and creates subscription with mocked fetch", async () => {
  assert.equal(razorpayConfigured({}), false);
  await assert.rejects(createRazorpaySubscription({}, {}), e => e.code === "payments_unconfigured");
  let seen;
  const out = await createRazorpaySubscription(env,
    { plan: "solo", billing: "annual", email: "a@b.co", clientId: "demo-cafe", billingCountry: "IN" },
    async (url, opts) => { seen = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ id: "sub_test", status: "created" }) }; });
  assert.equal(out.subscription_id, "sub_test");
  assert.equal(seen.notes.amount, "499");
  await assert.rejects(createRazorpaySubscription(env,
    { plan: "solo", email: "a@b.co", billingCountry: "US" }, async () => {}),
    e => e.code === "region_mismatch");
});
test("webhook signature, idempotency, entitlement", async () => {
  const rows = { events: new Set(), ents: [] };
  const db = { prepare(sql) { return { bind(...a) { return { async run() {
    if (sql.includes("gbp_payment_events")) { if (rows.events.has(a[0])) return { meta: { changes: 0 } };
      rows.events.add(a[0]); return { meta: { changes: 1 } }; }
    rows.ents.push(a); return { meta: { changes: 1 } }; } }; } }; } };
  const body = JSON.stringify({ event: "subscription.activated", payload: { subscription: { entity:
    { id: "sub_test", notes: { client_id: "demo-cafe", email: "a@b.co", plan: "solo", billing: "annual", band: "C", currency: "INR" } } } } });
  const sig = await hmacHex(env.RAZORPAY_WEBHOOK_SECRET, body);
  const e2 = { ...env, DB: db };
  assert.equal((await handleRazorpayWebhook(e2, body, sig, "evt_1")).status, "active");
  assert.equal((await handleRazorpayWebhook(e2, body, sig, "evt_1")).duplicate, true);
  assert.equal(rows.ents.length, 1);
  await assert.rejects(handleRazorpayWebhook(e2, body, "bad", "evt_2"), e => e.code === "invalid_signature");
  const csig = await hmacHex(env.RAZORPAY_KEY_SECRET, "pay_1|sub_test");
  assert.equal(await verifyRazorpayCheckout(env, { paymentId: "pay_1", subscriptionId: "sub_test", signature: csig }), true);
});
