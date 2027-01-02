// v2.37.0: alert recipients (src/alert-recipients.mjs) — verification
// contract only; no alert or verification email is sent by core yet.
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeEmail, maskEmail, createRecipient, verifyRecipient,
  resendVerification, suppressRecipient, eligibleRecipients,
  recipientSummary, senderReadiness, canCreateRecipient,
  planForEligibleRecipients,
  VERIFY_TOKEN_TTL_HOURS } from "../src/alert-recipients.mjs";

const NOW = Date.parse("2027-01-02T12:00:00Z");
const HOUR = 3600e3;

test("normalizeEmail: folds case, allows plus/role, rejects junk", () => {
  assert.equal(normalizeEmail("  Info+Alerts@Example.COM "), "info+alerts@example.com");
  for (const bad of ["", "no-at", "a@b", "a@@b.com", "a b@c.com", ".a@c.com",
    "a..b@c.com", "a@c..com", "a@-c.com", "a@c.c", "a@exam ple.com",
    "a\u202e@c.com", 42, null, `${"x".repeat(65)}@c.com`])
    assert.equal(normalizeEmail(bad), null, String(bad));
  assert.equal(maskEmail("owner@cafe.example"), "o***@cafe.example");
  assert.equal(maskEmail("junk"), null);
});

test("create+verify: token plaintext never stored, single-use, scope kept", async () => {
  const { ok, token, record } = await createRecipient(
    { email: "Owner@Cafe.example", scope: "client:cafe", now: NOW });
  assert.ok(ok && token.length >= 40);
  assert.equal(record.email, "owner@cafe.example");
  assert.equal(record.status, "pending");
  assert.ok(!JSON.stringify(record).includes(token));
  assert.equal(Date.parse(record.token_expires_at) - NOW,
    VERIFY_TOKEN_TTL_HOURS * HOUR);
  const wrong = await verifyRecipient(record, "wrong-token", { now: NOW });
  assert.equal(wrong.error, "token_mismatch");
  assert.equal(wrong.record.verify_attempts, 1);
  const good = await verifyRecipient(wrong.record, token, { now: NOW + HOUR });
  assert.ok(good.ok);
  assert.equal(good.record.status, "verified");
  assert.equal(good.record.token_hash, null);
  const again = await verifyRecipient(good.record, token, { now: NOW + HOUR });
  assert.equal(again.error, "already_verified");
  // input record untouched
  assert.equal(record.status, "pending");
});

test("verify: expiry and attempt cap destroy the token", async () => {
  const a = await createRecipient({ email: "a@b.example", scope: "s", now: NOW });
  const expired = await verifyRecipient(a.record, a.token,
    { now: NOW + (VERIFY_TOKEN_TTL_HOURS + 1) * HOUR });
  assert.equal(expired.error, "token_expired");
  assert.equal(expired.record.token_hash, null);

  const b = await createRecipient({ email: "b@b.example", scope: "s", now: NOW });
  let rec = b.record, last;
  for (let i = 0; i < 5; i++) {
    last = await verifyRecipient(rec, `guess-${i}`, { now: NOW });
    rec = last.record;
  }
  assert.equal(last.error, "too_many_attempts");
  assert.equal(rec.token_hash, null);
  const afterCap = await verifyRecipient(rec, b.token, { now: NOW });
  assert.equal(afterCap.ok, false);
});

test("resend: cooldown, rotation kills old token, daily cap", async () => {
  const a = await createRecipient({ email: "a@b.example", scope: "s", now: NOW });
  const early = await resendVerification(a.record, { now: NOW + 60e3 });
  assert.equal(early.error, "resend_cooldown");
  assert.ok(early.retry_after);
  let rec = a.record, token = a.token;
  for (let i = 0; i < 3; i++) {
    const r = await resendVerification(rec, { now: NOW + (i + 1) * 11 * 60e3 });
    assert.ok(r.ok, JSON.stringify(r));
    const oldTry = await verifyRecipient(r.record, token,
      { now: NOW + (i + 1) * 11 * 60e3 });
    assert.equal(oldTry.error, "token_mismatch");
    rec = r.record; token = r.token;
  }
  const capped = await resendVerification(rec, { now: NOW + 50 * 60e3 });
  assert.equal(capped.error, "resend_daily_cap");
  // next day the window resets
  const nextDay = await resendVerification(rec, { now: NOW + 25 * HOUR });
  assert.ok(nextDay.ok);
  assert.equal(nextDay.record.resends_today, 1);
});

test("suppress + eligible: only verified in-scope, reasons named, masked", async () => {
  const mk = async (email, scope = "client:cafe") =>
    (await createRecipient({ email, scope, now: NOW }));
  const v = await mk("owner@cafe.example");
  const verified = (await verifyRecipient(v.record, v.token, { now: NOW })).record;
  const pending = (await mk("pending@cafe.example")).record;
  const bounced = suppressRecipient(verified, "hard_bounce", { now: NOW }).record;
  const otherScope = (await mk("x@other.example", "client:other")).record;
  const verifiedOther = (await verifyRecipient(otherScope,
    (await mk("y@other.example", "client:other")).token, { now: NOW }));
  assert.equal(verifiedOther.ok, false); // token from another record never verifies

  const out = eligibleRecipients(
    [verified, pending, bounced, verified, { email: "junk" }, otherScope],
    { scope: "client:cafe" });
  // Suppression wins over a verified copy, regardless of record order.
  assert.deepEqual(out.eligible, []);
  const reasons = out.excluded.map(e => e.reason);
  assert.ok(reasons.includes("not_verified"));
  assert.ok(reasons.includes("suppressed_hard_bounce"));
  const clean = eligibleRecipients([verified, pending], { scope: "client:cafe" });
  assert.deepEqual(clean.eligible, ["owner@cafe.example"]);
  // Omitted scope fails closed, never returns every client's recipients.
  assert.deepEqual(eligibleRecipients([verified]).eligible, []);
  assert.ok(reasons.includes("invalid_email"));
  assert.ok(reasons.includes("wrong_scope"));
  // excluded addresses are masked, never full
  assert.ok(!JSON.stringify(out.excluded).includes("pending@cafe.example"));

  const badReason = suppressRecipient(verified, "because", { now: NOW });
  assert.equal(badReason.error, "invalid_reason");
  const supVerify = await verifyRecipient(bounced, "anything", { now: NOW });
  assert.equal(supVerify.error, "suppressed");
});

test("summary + readiness: masked, blockers named, attested not checked", async () => {
  const v = await createRecipient({ email: "owner@cafe.example", scope: "s", now: NOW });
  const verified = (await verifyRecipient(v.record, v.token, { now: NOW })).record;
  const summary = recipientSummary([verified, { email: "bad" }]);
  assert.deepEqual(summary.counts, { pending: 0, verified: 1, suppressed: 0, invalid: 1 });
  assert.ok(!JSON.stringify(summary).includes("owner@cafe.example"));

  const notReady = senderReadiness({ records: [verified], scope: "s" });
  assert.equal(notReady.ready, false);
  assert.ok(notReady.blockers.includes("spf_not_attested"));
  assert.ok(notReady.blockers.includes("no_email_provider"));
  const whatsapp = senderReadiness({ spf: true, dkim: true, dmarc: true,
    provider: "whatsapp-api", records: [verified], scope: "s" });
  assert.ok(whatsapp.blockers.includes("no_email_provider"));
  const ready = senderReadiness({ spf: true, dkim: true, dmarc: true,
    dedicated_subdomain: true, unsubscribe: true, alignment: true,
    bounce_webhooks: true,
    provider: "resend", records: [verified], scope: "s" });
  assert.equal(ready.ready, true);
  assert.ok(ready.attested_not_checked.includes("dmarc"));
  const noRecipients = senderReadiness({ spf: true, dkim: true, dmarc: true,
    dedicated_subdomain: true, unsubscribe: true, alignment: true,
    bounce_webhooks: true,
    provider: "resend", records: [], scope: "s" });
  assert.ok(noRecipients.blockers.includes("no_verified_recipients"));
});

test("create validation + suppression wins over re-add + epoch binding", async () => {
  assert.equal((await createRecipient({ email: "junk", scope: "s" })).error,
    "invalid_email");
  assert.equal((await createRecipient({ email: "a@b.example", scope: "" })).error,
    "invalid_scope");
  const v = await createRecipient({ email: "owner@cafe.example", scope: "s", epoch: 3, now: NOW });
  assert.equal(v.record.epoch, 3);
  const stale = await verifyRecipient(v.record, v.token, { now: NOW, epoch: 4 });
  assert.equal(stale.error, "epoch_stale");
  // Epoch mismatch must not destroy the token (destruction oracle).
  assert.equal(stale.record.token_hash, v.record.token_hash);
  const fresh = await createRecipient({ email: "owner@cafe.example", scope: "s", epoch: 3, now: NOW });
  assert.ok((await verifyRecipient(fresh.record, fresh.token, { now: NOW, epoch: 3 })).ok);
  const suppressed = suppressRecipient(fresh.record, "complaint", { now: NOW }).record;
  assert.deepEqual(canCreateRecipient([suppressed],
    { email: "OWNER@cafe.example", scope: "s" }),
    { ok: false, error: "suppressed", reason: "complaint" });
  assert.equal(canCreateRecipient([fresh.record],
    { email: "owner@cafe.example", scope: "s" }).error, "already_exists");
  // Complaint suppression is address-level: blocked in every scope.
  assert.equal(canCreateRecipient([suppressed],
    { email: "owner@cafe.example", scope: "other" }).error, "suppressed");
  // Invalid epoch never downgrades to unbound; existing[] enforces gate.
  assert.equal((await createRecipient(
    { email: "x@cafe.example", scope: "s", epoch: "junk" })).error, "invalid_epoch");
  assert.equal((await createRecipient(
    { email: "owner@cafe.example", scope: "other", existing: [suppressed] })).error,
    "suppressed");
});

test("planForEligibleRecipients: per-recipient state, ineligible get no plan", async () => {
  const mkVerified = async email => {
    const c = await createRecipient({ email, scope: "s", now: NOW });
    return (await verifyRecipient(c.record, c.token, { now: NOW })).record;
  };
  const a = await mkVerified("a@cafe.example");
  const b = await mkVerified("b@cafe.example");
  const pending = (await createRecipient(
    { email: "p@cafe.example", scope: "s", now: NOW })).record;
  const reviews = [{ review_id: "r1", stars: 1, comment: "bad",
    created_at: new Date(NOW + HOUR).toISOString() }];
  // a already alerted for r1 (state slice), b has not: b still gets a plan
  const { alertFingerprint } = await import("../src/alert-delivery.mjs");
  const fp = alertFingerprint(reviews[0], { stars: 1, tier: "urgent" });
  const out = planForEligibleRecipients(reviews, [a, b, pending], {
    scope: "s", now: NOW,
    statesByEmail: { "a@cafe.example": { r1: { fingerprint: fp, tier: "urgent",
      alerted_at: new Date(NOW - HOUR).toISOString() } } } });
  assert.equal(out.eligible_count, 2);
  assert.equal(out.plans.length, 2);
  const byEmail = Object.fromEntries(out.plans.map(p => [p.email, p.plan]));
  assert.equal(byEmail["a@cafe.example"].counts.send_now, 0);
  assert.equal(byEmail["b@cafe.example"].counts.send_now, 1);
  assert.ok(out.excluded.some(e => e.reason === "not_verified"));
  // No backlog blast: a review from before verification is seeded.
  const backlog = planForEligibleRecipients(
    [{ ...reviews[0], review_id: "old",
       created_at: new Date(NOW - HOUR).toISOString() }],
    [b], { scope: "s", now: NOW + 2 * HOUR });
  assert.equal(backlog.plans[0].plan.counts.send_now, 0);
});

test("review fixes: suppression upgrade, unknown-reason global, corrupt verified excluded", async () => {
  const c = await createRecipient({ email: "o@cafe.example", scope: "s", now: NOW });
  const verified = (await verifyRecipient(c.record, c.token, { now: NOW })).record;
  const manual = suppressRecipient(verified, "manual", { now: NOW }).record;
  const upgraded = suppressRecipient(manual, "complaint", { now: NOW }).record;
  assert.equal(upgraded.suppression_reason, "complaint");
  assert.equal(canCreateRecipient([upgraded],
    { email: "o@cafe.example", scope: "other" }).error, "suppressed");
  // Unknown suppression reason fails safest = global.
  const unknown = { email: "u@cafe.example", scope: "elsewhere",
    status: "suppressed", suppression_reason: "???", verified_at: null };
  const verifiedU = { ...verified, email: "u@cafe.example" };
  assert.deepEqual(eligibleRecipients([verifiedU, unknown], { scope: "s", now: NOW }).eligible, []);
  assert.equal(canCreateRecipient([unknown],
    { email: "u@cafe.example", scope: "s" }).error, "suppressed");
  // Corrupt verified records fail closed.
  for (const bad of [
    { ...verified, verified_at: null },
    { ...verified, suppression_reason: "complaint" },
    { ...verified, verified_at: new Date(NOW + HOUR).toISOString() },
    { ...verified, epoch: 9 },
  ]) assert.deepEqual(
    eligibleRecipients([bad], { scope: "s", epoch: 3, now: NOW }).eligible, []);
  assert.deepEqual(eligibleRecipients([verified], { scope: "s", now: NOW }).eligible,
    ["o@cafe.example"]);
  // Non-array existing/records rejected, never treated as empty.
  assert.equal((await createRecipient({ email: "n@cafe.example", scope: "s",
    existing: "junk" })).error, "existing_must_be_array");
  assert.equal(canCreateRecipient("junk",
    { email: "n@cafe.example", scope: "s" }).error, "records_must_be_array");
  // Wrong-scope exclusions are a count, no other-client domains.
  const out = eligibleRecipients(
    [{ ...verified, scope: "other", email: "secret@other.example" }],
    { scope: "s", now: NOW });
  assert.ok(!JSON.stringify(out.excluded).includes("other.example"));
  assert.ok(out.excluded.some(e => e.reason === "wrong_scope" && e.count === 1));
});
