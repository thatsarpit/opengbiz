// v2.35.0: alert delivery planner (src/alert-delivery.mjs) — planning
// only, no sender. Fixed clock: 2027-01-02T06:00:00Z = 11:30 IST.
import test from "node:test";
import assert from "node:assert/strict";
import { planAlertDelivery, commitAlertDelivery, validateDeliveryPrefs,
  alertFingerprint, nextDigestAt, deliverySummary } from "../src/alert-delivery.mjs";

const NOW = Date.parse("2027-01-02T06:00:00Z");
const ago = h => new Date(NOW - h * 3600e3).toISOString();
const rev = (id, stars, extra = {}) => ({ review_id: id, stars, comment: "ok",
  created_at: ago(1), replied: false, reviewer: "Priya Sharma", ...extra });

test("urgent/prompt send now, digest batches, replied counted as none", () => {
  const plan = planAlertDelivery(
    [rev("a", 1), rev("b", 3), rev("c", 5), rev("d", 1, { replied: true })],
    { now: NOW });
  assert.deepEqual(plan.send_now.map(i => i.review_id).sort(), ["a", "b"]);
  assert.deepEqual(plan.digest.items.map(i => i.review_id), ["c"]);
  assert.ok(plan.digest.next_digest_at);
  assert.equal(plan.counts.none, 1);
  assert.match(plan.note, /no alert is sent/i);
  assert.ok(plan.send_now[0].payload.headline);
  assert.ok(plan.send_now[0].dedupe_key.startsWith(plan.send_now[0].review_id + ":"));
});

test("empty digest is never scheduled", () => {
  const plan = planAlertDelivery([rev("a", 1)], { now: NOW });
  assert.equal(plan.digest.items.length, 0);
  assert.equal(plan.digest.next_digest_at, null);
});

test("nextDigestAt lands at local digest hour, tomorrow if passed", () => {
  // 11:30 IST, digest 09:00 IST already passed -> tomorrow 09:00 IST = 03:30Z
  assert.equal(nextDigestAt(NOW, { digestHour: 9, tzOffsetMinutes: 330 }),
    "2027-01-03T03:30:00.000Z");
  assert.equal(nextDigestAt(NOW, { digestHour: 18, tzOffsetMinutes: 330 }),
    "2027-01-02T12:30:00.000Z");
});

test("already-alerted same fingerprint suppresses; plan never mutates state", () => {
  const first = planAlertDelivery([rev("a", 1)], { now: NOW });
  const { state, committed } = commitAlertDelivery({}, first.send_now, { now: NOW });
  assert.equal(committed, 1);
  const second = planAlertDelivery([rev("a", 1)], { now: NOW + 3600e3, alertedState: state });
  assert.equal(second.send_now.length, 0);
  assert.equal(second.suppressed[0].reason, "already_alerted");
  // planning alone records nothing: same input without commit re-plans
  assert.equal(planAlertDelivery([rev("a", 1)], { now: NOW }).send_now.length, 1);
});

test("re-alert only on escalation after cooldown; serious bypasses cooldown", () => {
  const digestPlan = planAlertDelivery([rev("a", 5)], { now: NOW });
  const { state } = commitAlertDelivery({}, digestPlan.digest.items, { now: NOW });
  // edited down to 1 star one hour later: escalated but inside cooldown
  const cooled = planAlertDelivery([rev("a", 1)], { now: NOW + 3600e3, alertedState: state });
  assert.equal(cooled.suppressed[0].reason, "realert_cooldown");
  // after cooldown it re-alerts, flagged
  const later = planAlertDelivery([rev("a", 1)], { now: NOW + 25 * 3600e3, alertedState: state });
  assert.equal(later.send_now.length, 1);
  assert.equal(later.send_now[0].realert, true);
  // serious allegation added: no cooldown wait
  const serious = planAlertDelivery(
    [rev("a", 5, { comment: "food poisoning, hospitalised" })],
    { now: NOW + 3600e3, alertedState: state });
  assert.equal(serious.send_now.length, 1);
  assert.equal(serious.send_now[0].serious_allegation, true);
  // cosmetic change, same tier: no re-alert
  const cosmetic = planAlertDelivery([rev("a", 4)], { now: NOW + 48 * 3600e3, alertedState: state });
  assert.equal(cosmetic.suppressed[0].reason, "already_alerted_no_escalation");
});

test("instant cap rolls overflow into digest, never drops; serious bypasses", () => {
  const rows = [rev("a", 1), rev("b", 2), rev("c", 3),
    rev("d", 5, { comment: "scam, police complaint" })];
  const plan = planAlertDelivery(rows,
    { now: NOW, deliveryPrefs: { max_instant_per_day: 2 }, sentToday: 1 });
  assert.equal(plan.send_now.length, 2); // 1 budget + serious bypass
  assert.ok(plan.send_now.some(i => i.review_id === "d"));
  assert.equal(plan.counts.capped_and_batched, 2);
  assert.equal(plan.digest.items.length, 2);
  assert.equal(plan.counts.send_now + plan.counts.digest, 4); // nothing dropped
});

test("historical import seeds instead of alerting, then dedupes", () => {
  const old = rev("old", 1, { created_at: ago(24 * 30) });
  const plan = planAlertDelivery([old, rev("new", 1)],
    { now: NOW, seedBeforeMs: NOW - 24 * 3600e3 });
  assert.deepEqual(plan.send_now.map(i => i.review_id), ["new"]);
  assert.equal(plan.seed_keys.length, 1);
  assert.equal(plan.suppressed[0].reason, "historical_seed");
  const { state } = commitAlertDelivery({}, plan.seed_keys, { now: NOW });
  const again = planAlertDelivery([old], { now: NOW + 3600e3, alertedState: state });
  assert.equal(again.suppressed[0].reason, "already_alerted");
});

test("paused, channel-off, missing id and duplicates suppress with reasons", () => {
  assert.equal(planAlertDelivery([rev("a", 1)],
    { now: NOW, deliveryPrefs: { paused: true } }).suppressed[0].reason, "paused");
  assert.equal(planAlertDelivery([rev("a", 1)],
    { now: NOW, deliveryPrefs: { urgent_channels: [] } }).suppressed[0].reason, "channel_off");
  assert.equal(planAlertDelivery([rev("", 1)], { now: NOW }).suppressed[0].reason,
    "missing_review_id");
  const dup = planAlertDelivery([rev("a", 1), rev("a", 1)], { now: NOW });
  assert.equal(dup.send_now.length, 1);
  assert.equal(dup.suppressed[0].reason, "duplicate_in_batch");
});

test("quiet hours defer instant alerts with a deliver-after instant", () => {
  const night = Date.parse("2027-01-02T18:30:00Z"); // 00:00 IST
  const plan = planAlertDelivery([rev("a", 1)], { now: night });
  assert.equal(plan.send_now.length, 0);
  assert.equal(plan.deferred.length, 1);
  assert.equal(plan.deferred[0].deliver_after, "2027-01-03T02:30:00.000Z");
});

test("delivery prefs fail closed; WhatsApp is not a channel", () => {
  assert.equal(validateDeliveryPrefs({}).ok, true);
  assert.equal(validateDeliveryPrefs({ urgent_channels: ["whatsapp"] }).ok, false);
  assert.equal(validateDeliveryPrefs({ whatsapp: true }).ok, false);
  assert.equal(validateDeliveryPrefs({ max_instant_per_day: 0 }).ok, false);
  assert.equal(validateDeliveryPrefs({ digest_hour: 24 }).ok, false);
  const plan = planAlertDelivery([rev("a", 1)],
    { now: NOW, deliveryPrefs: { urgent_channels: ["whatsapp"] } });
  assert.ok(plan.prefs_error.length); // invalid prefs fail closed (paused), named
  assert.equal(plan.send_now.length, 0);
  assert.equal(deliverySummary(plan).prefs_error.length > 0, true);
});

test("fingerprint ignores comment text, changes on material worsening", () => {
  const a = alertFingerprint(rev("a", 5), { stars: 5, tier: "digest" });
  const b = alertFingerprint(rev("a", 5, { comment: "totally different words" }),
    { stars: 5, tier: "digest" });
  const c = alertFingerprint(rev("a", 1), { stars: 1, tier: "urgent" });
  assert.equal(a, b); assert.notEqual(a, c);
});

test("commit is bounded, skips malformed entries, does not mutate input", () => {
  const big = {};
  for (let i = 0; i < 10; i++)
    big["r" + i] = { fingerprint: "f" + i, tier: "digest",
      alerted_at: new Date(NOW + i * 1000).toISOString() };
  const snapshot = JSON.stringify(big);
  const { state, committed, pruned } = commitAlertDelivery(big,
    [{ review_id: "new", fingerprint: "fx", tier: "urgent" }, { bogus: true }, null],
    { now: NOW + 99999, cap: 5 });
  assert.equal(committed, 1); assert.equal(pruned, 6);
  assert.equal(Object.keys(state).length, 5);
  assert.ok(state.new); assert.equal(JSON.stringify(big), snapshot);
});

test("summary is payload-free with reason counts", () => {
  const plan = planAlertDelivery([rev("a", 1), rev("b", 5)],
    { now: NOW, deliveryPrefs: { paused: true } });
  const s = deliverySummary(plan);
  assert.equal(s.suppressed_reasons.paused, 2);
  assert.equal(JSON.stringify(s).includes("Priya"), false);
});

test("review fixes: serious added to already-urgent re-alerts", () => {
  const first = planAlertDelivery([rev("a", 1)], { now: NOW });
  const { state } = commitAlertDelivery({}, first.send_now, { now: NOW });
  const edited = planAlertDelivery(
    [rev("a", 1, { comment: "food poisoning, hospitalised" })],
    { now: NOW + 3600e3, alertedState: state });
  assert.equal(edited.send_now.length, 1);
  assert.equal(edited.send_now[0].realert, true);
});

test("review fixes: deferred alerts consume cap, digest clamps out of quiet", () => {
  const night = Date.parse("2027-01-02T18:30:00Z"); // 00:00 IST
  const rows = Array.from({ length: 10 }, (_, i) => rev("r" + i, 1));
  const plan = planAlertDelivery(rows,
    { now: night, deliveryPrefs: { max_instant_per_day: 3 } });
  assert.equal(plan.deferred.length, 3);
  assert.equal(plan.counts.capped_and_batched, 7);
  const digest = planAlertDelivery([rev("a", 5)],
    { now: NOW, deliveryPrefs: { digest_hour: 3 } });
  assert.equal(digest.digest.next_digest_at, "2027-01-03T02:30:00.000Z"); // 08:00 IST
});

test("review fixes: capped overflow uses digest channels or suppresses named", () => {
  const plan = planAlertDelivery([rev("a", 1), rev("b", 1)],
    { now: NOW, deliveryPrefs: { max_instant_per_day: 1, digest_channels: ["dashboard"] } });
  assert.deepEqual(plan.digest.items[0].channels, ["dashboard"]);
  const off = planAlertDelivery([rev("a", 1), rev("b", 1)],
    { now: NOW, deliveryPrefs: { max_instant_per_day: 1, digest_channels: [] } });
  assert.equal(off.suppressed[0].reason, "capped_digest_off");
});

test("review fixes: duplicate id first row wins, state sanitised, proto guarded", () => {
  const dup = planAlertDelivery(
    [rev("a", 1, { comment: "terrible" }), rev("a", 5, { comment: "lovely" })],
    { now: NOW });
  assert.equal(dup.send_now[0].payload.excerpt, "terrible");
  const { state, committed } = commitAlertDelivery(
    { old: { fingerprint: "f", tier: "digest", comment: "secret text", reviewer: "X" } },
    [{ review_id: "__proto__", fingerprint: "g", tier: "urgent" }], { now: NOW });
  assert.equal(committed, 0);
  assert.equal(JSON.stringify(state).includes("secret"), false);
});

test("review fixes: seeding works while paused, seeded SLA drift stays quiet", () => {
  const old = rev("old", 5, { created_at: ago(24 * 30) });
  const plan = planAlertDelivery([old],
    { now: NOW, seedBeforeMs: NOW, deliveryPrefs: { paused: true } });
  assert.equal(plan.seed_keys.length, 1);
  const { state } = commitAlertDelivery({}, plan.seed_keys, { now: NOW });
  const later = planAlertDelivery([old], { now: NOW + 72 * 3600e3, alertedState: state });
  assert.equal(later.send_now.length + later.digest.items.length, 0);
});
