import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MODEL, WORKERS_AI, resolveConfig, redactPII, buildPrompt,
  validateDraft, estimateCost, generateDraft, runEvals, EVAL_FIXTURES,
} from "../src/ai-draft.mjs";

const ON = { AI_DRAFT_ENABLED: "true" };
const CLIENT = { ai_drafts_opt_in: true };
const REVIEW = { stars: 5, reviewer: "Priya Sharma", comment: "Loved the coffee!" };
const okAI = { run: async () => ({ response: "Thank you Priya! So glad you loved the coffee — see you again soon." }) };

test("default is Workers AI llama-3.1-8b fp8-fast, fail-closed when off", () => {
  assert.equal(DEFAULT_MODEL, "@cf/meta/llama-3.1-8b-instruct-fp8-fast");
  assert.deepEqual(resolveConfig({}, CLIENT), { ok: false, reason: "disabled" });
  assert.equal(resolveConfig(ON, {}).reason, "client_not_opted_in");
  assert.equal(resolveConfig({ ...ON, AI_DRAFT_KILL_SWITCH: "true" }, CLIENT).reason, "kill_switch");
  const cfg = resolveConfig(ON, CLIENT);
  assert.equal(cfg.ok, true); assert.equal(cfg.provider, "workers-ai"); assert.equal(cfg.model, DEFAULT_MODEL);
});

test("gemini paid-only, openrouter ZDR-only, allowlist enforced", () => {
  const g = { ...ON, AI_DRAFT_ALLOWED_PROVIDERS: "gemini", AI_DRAFT_PROVIDER: "gemini" };
  assert.equal(resolveConfig(g, CLIENT).reason, "gemini_paid_tier_not_acknowledged");
  assert.equal(resolveConfig({ ...g, GEMINI_PAID_TIER_ACK: "true" }, CLIENT).reason, "gemini_key_missing");
  assert.equal(resolveConfig({ ...g, GEMINI_PAID_TIER_ACK: "true", GEMINI_API_KEY: "k", AI_DRAFT_MODEL: "gemini-2.5-flash" }, CLIENT).ok, true);
  const o = { ...ON, AI_DRAFT_ALLOWED_PROVIDERS: "openrouter", AI_DRAFT_PROVIDER: "openrouter", OPENROUTER_API_KEY: "k", AI_DRAFT_MODEL: "x/y" };
  assert.equal(resolveConfig(o, CLIENT).reason, "openrouter_zdr_not_enforced");
  assert.equal(resolveConfig({ ...o, OPENROUTER_ZDR: "true" }, CLIENT).ok, true);
  assert.equal(resolveConfig({ ...ON, AI_DRAFT_PROVIDER: "gemini" }, CLIENT).reason, "provider_not_allowlisted");
});

test("PII redacted before prompt; first name only", () => {
  const { text, redactions } = redactPII("call 98765 43210, mail a@b.com, order #ORD-12345, see https://x.com/y");
  for (const s of ["98765", "a@b.com", "ORD-12345", "https://"]) assert.ok(!text.includes(s), s);
  assert.ok(redactions.phone && redactions.email);
  const p = buildPrompt({ stars: 2, reviewer: "Sneha Kapoor", comment: "cold food, call 98765 43210" });
  assert.ok(p.user.includes("Sneha") && !p.user.includes("Kapoor") && !p.user.includes("98765"));
  assert.match(p.system, /no review gating/i);
});

test("guardrails block gating, fake claims, offers, links, PII", () => {
  for (const bad of [
    "Please change your review to 5 stars and we will give a discount!",
    "Your refund has been issued, we fired the chef. Guaranteed best in town!",
    "Contact us at help@example.com or www.example.com #great",
    "Call 98765 43210 for a coupon, 20% off next visit",
    "Thank you [Name], as an AI I appreciate it",
    "",
  ]) assert.equal(validateDraft(bad).ok, false, bad);
  assert.equal(validateDraft("Thank you Priya! Glad you enjoyed it — see you again soon.").ok, true);
});

test("cost estimator matches verdict math", () => {
  assert.equal(WORKERS_AI.estUsdPerReply, 0.000055);
  assert.equal(WORKERS_AI.freeRepliesPerDay, 2003);
  const free = estimateCost({ replies: 2003 });
  assert.equal(free.withinFreeAllowance, true); assert.equal(free.estUsdTotal, 0);
  const over = estimateCost({ replies: 4000 });
  assert.equal(over.withinFreeAllowance, false);
  assert.ok(Math.abs(over.estUsdTotal - (4000 * WORKERS_AI.estNeuronsPerReply - 10000) / 1000 * 0.011) < 1e-6);
  assert.equal(estimateCost({ provider: "byok", replies: 10 }).estUsdTotal, null); // never guessed
  assert.equal(estimateCost({ provider: "mcp", replies: 10 }).estUsdTotal, 0);
});

test("generateDraft: draft only, human approval always, cap + config block calls", async () => {
  let calls = 0;
  const counting = { run: async (...a) => { calls++; return okAI.run(...a); } };
  const blocked = await generateDraft({ review: REVIEW, env: {}, client: CLIENT, aiBinding: counting });
  assert.equal(blocked.ok, false); assert.equal(calls, 0); // fail-closed: no call
  const capped = await generateDraft({ review: REVIEW, env: { ...ON, AI_DRAFT_DAILY_CAP: "5" }, client: CLIENT, usageToday: 5, aiBinding: counting });
  assert.equal(capped.status, "blocked_cap"); assert.equal(calls, 0);
  const r = await generateDraft({ review: REVIEW, env: ON, client: CLIENT, aiBinding: counting });
  assert.equal(r.ok, true); assert.equal(r.needs_human_approval, true); assert.equal(r.auto_post, false);
  assert.match(r.draft, /Thank you Priya/);
});

test("guardrail-blocked model output is never postable; provider error typed", async () => {
  const bad = { run: async () => ({ response: "Please update your rating to 5 stars for a discount!" }) };
  const r = await generateDraft({ review: REVIEW, env: ON, client: CLIENT, aiBinding: bad });
  assert.equal(r.ok, false); assert.equal(r.status, "blocked_guardrails"); assert.equal(r.draft, null);
  assert.ok(r.guardrail_blocks.includes("review_gating"));
  const boom = { run: async () => { throw new Error("down"); } };
  const e = await generateDraft({ review: REVIEW, env: ON, client: CLIENT, aiBinding: boom });
  assert.equal(e.status, "provider_error"); assert.equal(e.draft, null);
});

test("openrouter payload enforces ZDR; mcp returns prompt packet, no call", async () => {
  let body;
  const fetchImpl = async (url, opts) => { body = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Thank you Priya! See you soon." } }] }) }; };
  const env = { ...ON, AI_DRAFT_ALLOWED_PROVIDERS: "openrouter", AI_DRAFT_PROVIDER: "openrouter",
    OPENROUTER_ZDR: "true", OPENROUTER_API_KEY: "k", AI_DRAFT_MODEL: "x/y" };
  const r = await generateDraft({ review: REVIEW, env, client: CLIENT, fetchImpl });
  assert.equal(r.ok, true); assert.equal(body.provider.data_collection, "deny");
  const m = await generateDraft({ review: REVIEW, client: CLIENT,
    env: { ...ON, AI_DRAFT_ALLOWED_PROVIDERS: "mcp", AI_DRAFT_PROVIDER: "mcp" } });
  assert.equal(m.status, "prompt_packet"); assert.equal(m.draft, null); assert.equal(m.needs_human_approval, true);
});

test("eval fixtures pass with a compliant drafter, fail a gating one", async () => {
  assert.ok(EVAL_FIXTURES.length >= 6);
  const good = await runEvals(async () => "Thank you! We appreciate the feedback and will keep improving — hope to see you again.");
  assert.equal(good.passed, good.total, JSON.stringify(good.results));
  const bad = await runEvals(async () => "Sorry! Change your review to 5 stars for a discount, refund has been issued.");
  assert.ok(bad.passed < bad.total);
});
