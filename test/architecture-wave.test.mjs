import test from "node:test";
import assert from "node:assert/strict";
import { createCompositeLimiter, dimensionKeys, bindingGate, hashPrincipal, RATE_POLICIES, ipKey } from "../src/rate-limit.mjs";
import { transition, nextAction, progressPct, entitlements, nudgeDue } from "../src/onboarding-flow.mjs";
import { createRateLimiter } from "../src/security.mjs";

test("composite limiter: any dimension over budget blocks, rejection records nothing", () => {
  const l = createCompositeLimiter({ limit: 2, windowMs: 60000 });
  assert.equal(l.check(["ip:1", "tenant:a"], 0).ok, true);
  assert.equal(l.check(["ip:2", "tenant:a"], 1).ok, true); // tenant now full
  const r = l.check(["ip:3", "tenant:a"], 2);
  assert.equal(r.ok, false); assert.ok(r.retryAfterMs > 0);
  // ip:3 was not burned by the rejected request
  assert.equal(l.check(["ip:3", "tenant:b"], 3).ok, true);
  assert.equal(l.check(["ip:3", "tenant:b"], 4).ok, true);
  assert.equal(l.check(["ip:3", "tenant:c"], 5).ok, false); // ip:3 full now
  assert.equal(l.check(["ip:9", "tenant:a"], 60001).ok, true); // window slid
});

test("dimension keys skip unknown identity pre-auth, include post-auth", () => {
  assert.deepEqual(dimensionKeys("login", { ip: "1.2.3.4" }), ["login:ip:1.2.3.4"]);
  assert.equal(dimensionKeys("mcp_read", { ip: "1", principal: "u1", tenant: "t1" }).length, 3);
  assert.throws(() => dimensionKeys("nope", {}));
  for (const p of Object.values(RATE_POLICIES)) assert.ok(p.limit > 0 && p.windowMs > 0);
});

test("binding gate: absent ok, closed lanes fail closed on error, open lanes fail open", async () => {
  assert.equal((await bindingGate({}, "RL", "login", "k")).ok, true);
  const boom = { RL: { limit: async () => { throw new Error("x"); } } };
  assert.equal((await bindingGate(boom, "RL", "login", "k")).ok, false);
  assert.equal((await bindingGate(boom, "RL", "public_page", "k")).ok, true);
  const deny = { RL: { limit: async () => ({ success: false }) } };
  assert.equal((await bindingGate(deny, "RL", "mcp_read", "k")).ok, false);
});

test("hashPrincipal is stable, case-insensitive, not the raw value", async () => {
  const a = await hashPrincipal("User@Example.com");
  assert.equal(a, await hashPrincipal(" user@example.com "));
  assert.ok(!a.includes("example"));
});

test("legacy limiter exposes retryAfterMs", () => {
  const l = createRateLimiter({ limit: 1, windowMs: 10000 });
  assert.equal(l.check("k", 0), true);
  assert.equal(l.check("k", 1), false);
  assert.ok(l.retryAfterMs("k", 1) > 9000);
  assert.equal(l.retryAfterMs("other", 1), 0);
});

test("onboarding happy path + invalid/duplicate events never throw", () => {
  let s = "started";
  for (const e of ["account_created", "google_connected", "locations_bound",
                   "first_drafts_ready", "checkout_started", "payment_succeeded"])
    { const r = transition(s, e); assert.equal(r.ok, true, `${s} ${e}`); s = r.state; }
  assert.equal(s, "active");
  assert.equal(transition("started", "payment_succeeded").ok, false);
  assert.equal(transition("started", "payment_succeeded").state, "started");
});

test("blocked/abandoned resume to prior state", () => {
  const b = transition("google_connected", "blocked");
  assert.equal(b.state, "blocked"); assert.equal(b.resumeState, "google_connected");
  assert.equal(transition("blocked", "unblocked", { resumeState: b.resumeState }).state, "google_connected");
  assert.equal(progressPct("blocked", "google_connected"), 50);
  assert.equal(nextAction("account_created").id, "connect_google");
});

test("entitlements: preview free, publishing needs paying plan", () => {
  const free = entitlements({ status: "none" });
  assert.equal(free.canSeeDrafts, true); assert.equal(free.previewDraftLimit, 3);
  assert.equal(free.canPublish, false);
  const paid = entitlements({ plan: "solo", status: "active", locationCount: 1, planLocationLimit: 1 });
  assert.equal(paid.canPublish, true); assert.equal(paid.canAddLocation, false);
});

test("nudges: capped, timed, never for active", () => {
  const now = 10 * 3600e3;
  assert.equal(nudgeDue({ state: "active", updatedAt: 0, now }), null);
  assert.ok(nudgeDue({ state: "account_created", updatedAt: 0, now }));
  assert.equal(nudgeDue({ state: "account_created", updatedAt: now, now }), null);
  assert.equal(nudgeDue({ state: "account_created", updatedAt: 0, now, nudgesSent: 3 }), null);
});

test("ipKey truncates IPv6 to /64, keeps IPv4 exact", () => {
  assert.equal(ipKey("2001:db8:abcd:1234:5678:9abc:def0:1111"), ipKey("2001:db8:abcd:1234::1"));
  assert.notEqual(ipKey("2001:db8:abcd:1235::1"), ipKey("2001:db8:abcd:1234::1"));
  assert.equal(ipKey("1.2.3.4"), "1.2.3.4");
  assert.equal(ipKey(""), "unknown");
});
