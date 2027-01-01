// Multi-tenancy + billing foundation: gated off by default, fail-closed,
// operator bearers are never tenants, org isolation in SQL, Paddle/Razorpay
// webhook signature + idempotent entitlement application. Dummy secrets
// only, no network, no live provider anything.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createHmac, createHash } from "node:crypto";
import worker from "../src/worker.mjs";
import { entitlementDecision, roleCan, withinPlanLimit,
  issueTenantSession, resolveTenantSession, listOrgClients,
  listOrgProposals, getOrgClient, isOperatorCredential } from "../src/tenancy.mjs";
import { parsePricePlanMap, verifyPaddleSignature, verifyRazorpaySignature,
  normalizePaddleEvent, normalizeRazorpayEvent,
  applyBillingEvent } from "../src/billing.mjs";
import { canonicalStringify } from "../src/security.mjs";

const MCP = "test-mcp-bearer-token-123", APPR = "test-approval-bearer-456",
  DASH = "test-dashboard-bearer-789";
const PADDLE_SECRET = "test-paddle-webhook-secret-0123456789";
const RAZORPAY_SECRET = "test-razorpay-webhook-secret-0123456789";
const future = (ms = 864e5) => new Date(Date.now() + ms).toISOString();
const hmac = (secret, msg) => createHmac("sha256", secret).update(msg).digest("hex");

// --- Pure policy -------------------------------------------------------------
test("entitlements: full/grace/read-only/blocked, unknown fails closed", () => {
  const org = over => ({ status: "active", plan_id: "growth",
    entitlement_status: "active", current_period_end: future(),
    grace_ends_at: null, ...over });
  assert.equal(entitlementDecision(org(), "approve").mode, "full");
  assert.equal(entitlementDecision(org({ entitlement_status: "trialing" }), "connect_client").allowed, true);
  // Period ended, no renewal event yet: read-only, never silent full access.
  const lapsed = org({ current_period_end: future(-864e5) });
  assert.equal(entitlementDecision(lapsed, "read").allowed, true);
  assert.equal(entitlementDecision(lapsed, "approve").allowed, false);
  // Past due inside grace: drafts viewable/proposable, publishing paused.
  const pastDue = org({ entitlement_status: "past_due", grace_ends_at: future() });
  assert.equal(entitlementDecision(pastDue, "read").mode, "grace");
  assert.equal(entitlementDecision(pastDue, "propose").allowed, true);
  assert.equal(entitlementDecision(pastDue, "approve").allowed, false);
  assert.equal(entitlementDecision(pastDue, "connect_client").allowed, false);
  assert.equal(entitlementDecision(org({ entitlement_status: "past_due",
    current_period_end: future(-864e5), grace_ends_at: future(-1) }),
    "approve").allowed, false);
  // Cancel-at-period-end keeps full access until the paid period ends.
  assert.equal(entitlementDecision(org({ entitlement_status: "cancelled" }), "approve").allowed, true);
  assert.equal(entitlementDecision(org({ entitlement_status: "cancelled",
    current_period_end: future(-1) }), "approve").allowed, false);
  for (const bad of [{ status: "suspended" }, { plan_id: "enterprise" },
                     { entitlement_status: "weird" }, null, undefined])
    assert.equal(entitlementDecision(bad && org(bad), "read").allowed, false,
      JSON.stringify(bad));
  assert.equal(roleCan("viewer", "approve"), false);
  assert.equal(roleCan("approver", "approve"), true);
  assert.equal(roleCan("admin", "billing"), false);
  assert.equal(roleCan("owner", "billing"), true);
  assert.equal(roleCan("superadmin", "read"), false);
  assert.equal(withinPlanLimit("solo", "locations", 0), true);
  assert.equal(withinPlanLimit("solo", "locations", 1), false);
  assert.equal(withinPlanLimit("agency", "locations", 24), true);
  assert.equal(withinPlanLimit("nope", "locations", 0), false);
});

test("price/plan maps: invalid config fails closed, self_host never sold", () => {
  assert.deepEqual(parsePricePlanMap('{"pri_1":"solo","pri_2":"self_host","pri_3":"nope"}'),
    { pri_1: "solo" });
  assert.deepEqual(parsePricePlanMap("not json"), {});
  assert.deepEqual(parsePricePlanMap('["solo"]'), {});
  assert.deepEqual(parsePricePlanMap(""), {});
});

// --- Signatures + normalization ---------------------------------------------
test("paddle signature: ts:rawBody HMAC, rotation h1s, stale/tamper rejected", async () => {
  const raw = JSON.stringify({ event_id: "evt_1", event_type: "subscription.updated" });
  const ts = Math.floor(Date.now() / 1000);
  const good = `ts=${ts};h1=${hmac(PADDLE_SECRET, `${ts}:${raw}`)}`;
  assert.equal(await verifyPaddleSignature(raw, good, PADDLE_SECRET), true);
  const rotated = `ts=${ts};h1=${"0".repeat(64)};h1=${hmac(PADDLE_SECRET, `${ts}:${raw}`)}`;
  assert.equal(await verifyPaddleSignature(raw, rotated, PADDLE_SECRET), true);
  assert.equal(await verifyPaddleSignature(raw + " ", good, PADDLE_SECRET), false,
    "raw body, not re-serialized");
  const oldTs = ts - 3600;
  assert.equal(await verifyPaddleSignature(raw,
    `ts=${oldTs};h1=${hmac(PADDLE_SECRET, `${oldTs}:${raw}`)}`, PADDLE_SECRET), false);
  assert.equal(await verifyPaddleSignature(raw, good, "short"), false);
  assert.equal(await verifyPaddleSignature(raw, null, PADDLE_SECRET), false);
});

test("razorpay signature: raw-body HMAC with webhook secret only", async () => {
  const raw = JSON.stringify({ event: "subscription.charged" });
  assert.equal(await verifyRazorpaySignature(raw, hmac(RAZORPAY_SECRET, raw), RAZORPAY_SECRET), true);
  assert.equal(await verifyRazorpaySignature(raw, hmac("api-key-secret-0123456789", raw), RAZORPAY_SECRET), false);
  assert.equal(await verifyRazorpaySignature(raw, "zz", RAZORPAY_SECRET), false);
});

test("normalization: subscription events only, unmapped price grants nothing", () => {
  const paddle = normalizePaddleEvent({ event_id: "evt_9",
    event_type: "subscription.updated", occurred_at: future(),
    data: { id: "sub_1", customer_id: "ctm_1", status: "past_due",
      custom_data: { org_id: "org-a", checkout_intent_id: "intent-1" },
      items: [{ price: { id: "pri_growth" } }],
      current_billing_period: { ends_at: future() } } },
    { pri_growth: "growth" });
  assert.equal(paddle.planId, "growth");
  assert.equal(paddle.entitlementStatus, "past_due");
  assert.equal(paddle.orgId, "org-a");
  assert.equal(normalizePaddleEvent({ event_type: "transaction.completed",
    data: {} }, {}).ignored, true);
  assert.equal(normalizePaddleEvent({ event_id: "evt_x",
    event_type: "subscription.created", data: { id: "sub_2", status: "active",
      items: [{ price: { id: "pri_unknown" } }] } }, {}).planId, null);
  const rzp = normalizeRazorpayEvent({ event: "subscription.charged",
    created_at: Math.floor(Date.now() / 1000),
    payload: { subscription: { entity: { id: "sub_r1", plan_id: "plan_solo",
      customer_id: "cust_1", status: "active",
      notes: { org_id: "org-a", checkout_intent_id: "intent-2" },
      current_end: Math.floor(Date.now() / 1000) + 86400 } } } },
    "evt_r1", { plan_solo: "solo" });
  assert.equal(rzp.entitlementStatus, "active");
  assert.equal(rzp.planId, "solo");
  assert.equal(normalizeRazorpayEvent({ event: "payment.captured" }, "e", {}).ignored, true);
});

// --- Real SQLite: draft migration + isolation + worker routes ----------------
let DatabaseSync = null;
try { ({ DatabaseSync } = await import("node:sqlite")); } catch { /* older Node */ }
const skip = !DatabaseSync && "node:sqlite unavailable";

function sqliteEnv(over = {}) {
  const db = new DatabaseSync(":memory:");
  for (let i = 1; i <= 10; i++) {
    const f = ["0001_init", "0002_features", "0003_security", "0004_indexes",
      "0005_client_bindings", "0006_proposals", "0007_connection_epoch",
      "0008_oauth", "0009_scoped_tokens", "0010_epoch_pubsub_snapshots"][i - 1];
    db.exec(readFileSync(new URL(`../migrations/${f}.sql`, import.meta.url), "utf8"));
  }
  db.exec(readFileSync(new URL(
    "../migrations-draft/0011_tenancy_billing.sql", import.meta.url), "utf8"));
  const env = { DB: { prepare: sql => ({ args: [],
      bind(...a) { this.args = a; return this; },
      async first() { return db.prepare(sql).get(...this.args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...this.args) }; },
      async run() { const r = db.prepare(sql).run(...this.args);
        return { meta: { changes: Number(r.changes) } }; } }) },
    MCP_BEARER_TOKEN: MCP, APPROVAL_BEARER_TOKEN: APPR,
    DASHBOARD_BEARER_TOKEN: DASH, GOOGLE_APP_STATUS: "production",
    GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "test-google-secret-123",
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), ...over };
  return { db, env };
}

async function seedTenants(db, env) {
  db.exec(`
    INSERT INTO gbp_orgs(id,slug,name,plan_id,entitlement_status,current_period_end)
      VALUES('org-a','acme','Acme','growth','active','${future()}'),
            ('org-b','beta','Beta','solo','active','${future()}');
    INSERT INTO gbp_users(id,email) VALUES
      ('user-a','a@example.com'),('user-b','b@example.com'),('user-v','v@example.com');
    INSERT INTO gbp_memberships(org_id,user_id,role) VALUES
      ('org-a','user-a','approver'),('org-b','user-b','owner'),
      ('org-a','user-v','viewer');
    INSERT INTO gbp_clients(id,label,refresh_token_enc,org_id) VALUES
      ('acme-cafe','Acme Café','enc','org-a'),
      ('beta-cafe','Beta Café','enc','org-b'),
      ('legacy-cafe','Legacy Café','enc',NULL);`);
  const proposal = (id, clientId) => {
    const payload = { client_id: clientId,
      account_location: "accounts/111/locations/222",
      review_id: "review-333",
      comment: "Thank you for visiting!" };
    const hash = createHash("sha256")
      .update(canonicalStringify({ tool: "gbp_reply_review", payload })).digest("hex");
    db.prepare(`INSERT INTO gbp_proposals(id,client_id,tool,payload_json,
      payload_hash,preview,status,expires_at,connection_epoch,org_id)
      VALUES(?,?, 'gbp_reply_review',?,?, 'preview','pending',?,1,
        (SELECT org_id FROM gbp_clients WHERE id=?))`)
      .run(id, clientId, JSON.stringify(payload), hash, future(), clientId);
  };
  proposal("prop-a", "acme-cafe");
  proposal("prop-a2", "acme-cafe");
  proposal("prop-b", "beta-cafe");
  proposal("prop-legacy", "legacy-cafe");
  return {
    a: (await issueTenantSession(env, { userId: "user-a", orgId: "org-a" })).token,
    b: (await issueTenantSession(env, { userId: "user-b", orgId: "org-b" })).token,
    v: (await issueTenantSession(env, { userId: "user-v", orgId: "org-a" })).token,
  };
}
const req = (path, { token, cookie, method = "GET", body, headers = {} } = {}) =>
  new Request(`https://x${path}`, { method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { cookie } : {}),
      ...(body ? { "content-type": "application/json" } : {}), ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}) });

test("tenancy: draft migration applies, org isolation in SQL, legacy invisible",
  { skip }, async () => {
    assert.equal(existsSync(new URL(
      "../migrations/0011_tenancy_billing.sql", import.meta.url)), false,
      "draft must not be picked up by wrangler migrations apply");
    const { db, env } = sqliteEnv({ TENANCY_ENABLED: "true" });
    const tokens = await seedTenants(db, env);
    const ctx = await resolveTenantSession(env, tokens.a);
    assert.equal(ctx.orgId, "org-a"); assert.equal(ctx.role, "approver");
    assert.deepEqual((await listOrgClients(env, "org-a")).map(c => c.id), ["acme-cafe"]);
    assert.deepEqual((await listOrgProposals(env, "org-a", { status: "pending" }))
      .map(p => p.id).sort(), ["prop-a", "prop-a2"],
      "org-b and legacy NULL-org proposals never leak");
    assert.equal(await getOrgClient(env, "org-a", "beta-cafe"), null);
    assert.equal(await getOrgClient(env, "org-a", "legacy-cafe"), null);
    // Revoked membership / expired session fail closed even with a live token.
    db.exec("UPDATE gbp_memberships SET status='revoked' WHERE user_id='user-a'");
    assert.equal(await resolveTenantSession(env, tokens.a), null);
    db.exec("UPDATE gbp_memberships SET status='active' WHERE user_id='user-a'");
    db.exec(`UPDATE gbp_tenant_sessions SET expires_at='${future(-1)}'
             WHERE user_id='user-a'`);
    assert.equal(await resolveTenantSession(env, tokens.a), null);
    assert.equal(isOperatorCredential(env, APPR), true);
    assert.equal(isOperatorCredential(env, tokens.b), false);
    db.close();
  });

test("tenant routes: gated off by default; operator bearer never a tenant",
  { skip }, async () => {
    const off = sqliteEnv();
    assert.equal((await worker.fetch(req("/api/tenant/me"), off.env)).status, 503);
    assert.equal((await worker.fetch(req("/webhooks/paddle",
      { method: "POST", body: {} }), off.env)).status, 503);
    const health = await (await worker.fetch(req("/health"), off.env)).json();
    assert.equal(health.tenancy_enabled, false);
    assert.equal(health.billing_webhooks_enabled, false);
    off.db.close();

    const { db, env } = sqliteEnv({ TENANCY_ENABLED: "true" });
    const tokens = await seedTenants(db, env);
    for (const op of [MCP, APPR, DASH]) {
      const r = await worker.fetch(req("/api/tenant/me", { token: op }), env);
      assert.equal(r.status, 403, "operator bearer rejected as tenant");
      assert.equal((await r.json()).error.code, "operator_bearer_not_tenant");
    }
    assert.equal((await worker.fetch(req("/api/tenant/me"), env)).status, 401);
    const me = await (await worker.fetch(req("/api/tenant/me", { token: tokens.a }), env)).json();
    assert.equal(me.org.id, "org-a"); assert.equal(me.plan_id, "growth");
    const clients = await (await worker.fetch(
      req("/api/tenant/clients", { token: tokens.a }), env)).json();
    assert.deepEqual(clients.clients.map(c => c.id), ["acme-cafe"]);
    assert.equal(JSON.stringify(clients).includes("google_email"), false);
    assert.equal((await worker.fetch(
      req("/api/tenant/clients/beta-cafe", { token: tokens.a }), env)).status, 404);
    const approvals = await (await worker.fetch(
      req("/api/tenant/approvals", { token: tokens.a }), env)).json();
    assert.deepEqual(approvals.proposals.map(p => p.id).sort(), ["prop-a", "prop-a2"]);
    db.close();
  });

test("tenant approvals: viewer cannot decide, cross-org 404, approver mints",
  { skip }, async () => {
    const { db, env } = sqliteEnv({ TENANCY_ENABLED: "true" });
    const tokens = await seedTenants(db, env);
    const decide = (id, token, extra = {}) => worker.fetch(
      req(`/api/tenant/proposals/${id}/approve`,
        { token, method: "POST", body: {}, ...extra }), env);
    assert.equal((await decide("prop-a", tokens.v)).status, 403, "viewer");
    assert.equal((await decide("prop-b", tokens.a)).status, 404, "cross-org");
    assert.equal((await decide("prop-legacy", tokens.a)).status, 404, "legacy");
    const ok = await decide("prop-a", tokens.a);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.status, "approved");
    assert.ok(body.approval_id, "same hash-bound approval as operator lane");
    assert.equal((await decide("prop-a", tokens.a)).status, 409, "single decision");
    // Cookie auth is ambient: CSRF header + same Origin required to decide.
    const cookie = `opengbiz_tenant_session=${tokens.a}`;
    assert.equal((await worker.fetch(req("/api/tenant/proposals/prop-a2/reject",
      { cookie, method: "POST", body: {} }), env)).status, 403);
    const csrfOk = await worker.fetch(req("/api/tenant/proposals/prop-a2/reject",
      { cookie, method: "POST", body: {},
        headers: { origin: "https://x", "x-opengbiz-csrf": "1" } }), env);
    assert.equal(csrfOk.status, 200);
    // Suspended org: data routes blocked, but me/logout still work.
    db.exec("UPDATE gbp_orgs SET status='suspended' WHERE id='org-a'");
    assert.equal((await worker.fetch(
      req("/api/tenant/clients", { token: tokens.a }), env)).status, 402);
    const meSuspended = await worker.fetch(
      req("/api/tenant/me", { token: tokens.a }), env);
    assert.equal(meSuspended.status, 200);
    assert.equal((await meSuspended.json()).entitlement.mode, "blocked");
    assert.equal((await worker.fetch(req("/api/tenant/logout",
      { token: tokens.a, method: "POST", body: {} }), env)).status, 200);
    assert.equal((await worker.fetch(
      req("/api/tenant/me", { token: tokens.a }), env)).status, 401,
      "logout revoked the session");
    db.exec("UPDATE gbp_orgs SET status='active' WHERE id='org-a'");
    // Audit names the tenant actor.
    const audit = db.prepare(
      "SELECT detail FROM gbp_audit_log WHERE tool='proposal_approved'").all();
    assert.match(audit[0].detail, /tenant user user-a org org-a/);
    db.close();
  });

// --- Billing webhooks end to end ---------------------------------------------
test("billing webhooks: verified grant, dedupe, quarantine, stale, retry",
  { skip }, async () => {
    const { db, env } = sqliteEnv({ TENANCY_ENABLED: "true",
      BILLING_WEBHOOKS_ENABLED: "true",
      PADDLE_WEBHOOK_SECRET: PADDLE_SECRET,
      RAZORPAY_WEBHOOK_SECRET: RAZORPAY_SECRET,
      PADDLE_PRICE_PLAN_MAP: '{"pri_growth":"growth"}',
      RAZORPAY_PLAN_PLAN_MAP: '{"plan_solo":"solo"}' });
    db.exec(`
      INSERT INTO gbp_orgs(id,slug,name,plan_id,entitlement_status)
        VALUES('org-a','acme','Acme','solo','none'),
               ('org-b','beta','Beta','solo','none');
      INSERT INTO gbp_checkout_intents(id,org_id,provider,plan_id,expires_at)
        VALUES('intent-1','org-a','paddle','growth','${future()}'),
               ('intent-2','org-b','razorpay','solo','${future()}');`);
    const paddleBody = (over = {}) => JSON.stringify({
      event_id: "evt_1", event_type: "subscription.updated",
      occurred_at: new Date().toISOString(),
      data: { id: "sub_1", customer_id: "ctm_1", status: "active",
        custom_data: { org_id: "org-a", checkout_intent_id: "intent-1" },
        items: [{ price: { id: "pri_growth" } }],
        current_billing_period: { ends_at: future(30 * 864e5) }, ...over } });
    const postPaddle = raw => {
      const ts = Math.floor(Date.now() / 1000);
      return worker.fetch(new Request("https://x/webhooks/paddle", {
        method: "POST", body: raw,
        headers: { "content-type": "application/json",
          "paddle-signature": `ts=${ts};h1=${hmac(PADDLE_SECRET, `${ts}:${raw}`)}` } }), env);
    };
    // Tampered signature: 401, nothing applied.
    const raw = paddleBody();
    const bad = await worker.fetch(new Request("https://x/webhooks/paddle", {
      method: "POST", body: raw,
      headers: { "paddle-signature": `ts=${Math.floor(Date.now() / 1000)};h1=${"0".repeat(64)}` } }), env);
    assert.equal(bad.status, 401);
    // Verified + intent-linked: entitlement granted by webhook only.
    const ok = await postPaddle(raw);
    assert.equal(ok.status, 200);
    assert.equal((await ok.json()).outcome, "processed");
    let org = db.prepare("SELECT * FROM gbp_orgs WHERE id='org-a'").get();
    assert.equal(org.plan_id, "growth");
    assert.equal(org.entitlement_status, "active");
    assert.equal(org.billing_customer_id, "ctm_1");
    // Redelivery: duplicate, no double-apply.
    assert.equal((await (await postPaddle(raw)).json()).outcome, "duplicate");
    // Same event_id, different payload: quarantined conflict.
    const conflict = await postPaddle(paddleBody({ status: "canceled" }));
    assert.equal((await conflict.json()).outcome, "quarantined");
    org = db.prepare("SELECT * FROM gbp_orgs WHERE id='org-a'").get();
    assert.equal(org.entitlement_status, "active", "conflict never overwrites");
    // Unlinked org claim (no intent, unknown customer): quarantined.
    const unlinked = JSON.stringify({ event_id: "evt_2",
      event_type: "subscription.updated", occurred_at: new Date().toISOString(),
      data: { id: "sub_evil", customer_id: "ctm_evil", status: "active",
        custom_data: { org_id: "org-b" },
        items: [{ price: { id: "pri_growth" } }],
        current_billing_period: { ends_at: future() } } });
    assert.equal((await (await postPaddle(unlinked)).json()).reason,
      "unlinked_org_claim");
    assert.equal(db.prepare(
      "SELECT entitlement_status FROM gbp_orgs WHERE id='org-b'").get()
      .entitlement_status, "none");
    // Out-of-order older event for the linked subscription: ignored stale.
    const stale = JSON.stringify({ event_id: "evt_3",
      event_type: "subscription.updated",
      occurred_at: new Date(Date.now() - 864e5).toISOString(),
      data: { id: "sub_1", customer_id: "ctm_1", status: "past_due",
        custom_data: { org_id: "org-a" },
        items: [{ price: { id: "pri_growth" } }],
        current_billing_period: { ends_at: future() } } });
    assert.equal((await (await postPaddle(stale)).json()).outcome, "ignored_stale");
    assert.equal(db.prepare(
      "SELECT entitlement_status FROM gbp_orgs WHERE id='org-a'").get()
      .entitlement_status, "active");
    // Razorpay charged with intent-linked notes grants org-b.
    const rzpRaw = JSON.stringify({ event: "subscription.charged",
      created_at: Math.floor(Date.now() / 1000),
      payload: { subscription: { entity: { id: "sub_r1", plan_id: "plan_solo",
        customer_id: "cust_1", status: "active",
        notes: { org_id: "org-b", checkout_intent_id: "intent-2" },
        current_end: Math.floor(Date.now() / 1000) + 30 * 86400 } } } });
    const rzp = await worker.fetch(new Request("https://x/webhooks/razorpay", {
      method: "POST", body: rzpRaw,
      headers: { "content-type": "application/json",
        "x-razorpay-signature": hmac(RAZORPAY_SECRET, rzpRaw),
        "x-razorpay-event-id": "evt_r1" } }), env);
    assert.equal((await rzp.json()).outcome, "processed");
    assert.equal(db.prepare(
      "SELECT entitlement_status FROM gbp_orgs WHERE id='org-b'").get()
      .entitlement_status, "active");
    // Cross-provider double grant while Paddle is active: quarantined.
    db.exec(`INSERT INTO gbp_checkout_intents(id,org_id,provider,plan_id,expires_at)
      VALUES('intent-3','org-a','razorpay','solo','${future()}')`);
    const crossRaw = JSON.stringify({ event: "subscription.charged",
      created_at: Math.floor(Date.now() / 1000),
      payload: { subscription: { entity: { id: "sub_r9", plan_id: "plan_solo",
        customer_id: "cust_9", status: "active",
        notes: { org_id: "org-a", checkout_intent_id: "intent-3" },
        current_end: Math.floor(Date.now() / 1000) + 86400 } } } });
    const cross = await worker.fetch(new Request("https://x/webhooks/razorpay", {
      method: "POST", body: crossRaw,
      headers: { "x-razorpay-signature": hmac(RAZORPAY_SECRET, crossRaw),
        "x-razorpay-event-id": "evt_r9" } }), env);
    assert.equal((await cross.json()).reason, "org_already_linked_other_provider");
    assert.equal(db.prepare(
      "SELECT plan_id FROM gbp_orgs WHERE id='org-a'").get().plan_id, "growth");
    // A failed apply is re-driven by retry, not swallowed as duplicate.
    const evt = normalizeRazorpayEvent(JSON.parse(rzpRaw), "evt_r2",
      { plan_solo: "solo" });
    db.prepare(`INSERT INTO gbp_billing_events(provider,event_id,payload_hash,
      event_type,org_id,subscription_id,status,received_at)
      VALUES('razorpay','evt_r2',?,'subscription.charged','org-b','sub_r1',
        'failed',?)`).run(
      createHash("sha256").update(rzpRaw).digest("hex"),
      new Date().toISOString());
    assert.equal((await applyBillingEvent(env, evt, rzpRaw)).outcome, "processed");
    db.close();
  });

test("billing secret reuse of an operator lane disables the receiver",
  { skip }, async () => {
    const { db, env } = sqliteEnv({ TENANCY_ENABLED: "true",
      BILLING_WEBHOOKS_ENABLED: "true", PADDLE_WEBHOOK_SECRET: APPR });
    const r = await worker.fetch(req("/webhooks/paddle",
      { method: "POST", body: {} }), env);
    assert.equal(r.status, 503);
    db.close();
  });
