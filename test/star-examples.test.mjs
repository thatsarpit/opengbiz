// v2.32.0: star-rating reply examples on /try/ (src/demo-draft.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { STAR_EXAMPLES, tryHtml } from "../src/demo-draft.mjs";
import { validateDraft } from "../src/ai-draft.mjs";

test("examples: one per rating 5..1, fictional, guardrail-clean", () => {
  assert.deepEqual(STAR_EXAMPLES.map(e => e.stars), [5, 4, 3, 2, 1]);
  for (const e of STAR_EXAMPLES) {
    assert.equal(e.fictional, true);
    assert.equal(e.guardrails_passed, true);
    assert.equal(validateDraft(e.reply).ok, true, e.reply);
    assert.equal(validateDraft(e.hinglish_reply).ok, true, e.hinglish_reply);
    assert.ok(!/https?:|www\.|@|discount|coupon|refund/i.test(e.reply), e.reply);
    assert.ok(e.guidance.length > 40);
  }
});

test("examples: tone matches rating (thanks high, apology low)", () => {
  assert.match(STAR_EXAMPLES[0].reply, /Thank you Priya/);
  assert.match(STAR_EXAMPLES[4].reply, /sorry Sana/i);
  assert.ok(!/thank you!|so glad/i.test(STAR_EXAMPLES[4].reply));
});

test("try page renders examples server-side with fictional labelling", () => {
  const html = tryHtml("https://opengbiz.arpitbajpai.io");
  assert.match(html, /Reply examples by star rating/);
  assert.match(html, /Fictional reviews for a fictional Demo Café/);
  for (const e of STAR_EXAMPLES) assert.ok(html.includes(e.review), e.review);
  assert.match(html, /aria-label="1 out of 5 stars"/);
  assert.ok(!/rank higher|guaranteed|#1\b/i.test(html));
});
