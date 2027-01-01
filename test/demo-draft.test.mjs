import test from "node:test";
import assert from "node:assert/strict";
import { parseDemoDraftInput, demoDraft, tryHtml } from "../src/demo-draft.mjs";
import { validateDraft } from "../src/ai-draft.mjs";
import worker from "../src/worker.mjs";

const draft = (body) => {
  const p = parseDemoDraftInput(body);
  assert.equal(p.ok, true, JSON.stringify(p));
  return demoDraft(p.input);
};

test("demo draft: 3 guardrail-clean variants referencing mentioned aspects", () => {
  const r = draft({ review: "Loved the coffee and the staff were so kind!", stars: 5,
    business_name: "Demo Café", reviewer_name: "Priya Sharma" });
  assert.equal(r.drafts.length, 3);
  assert.deepEqual(r.drafts.map(d => d.tone), ["Warm", "Professional", "Short"]);
  assert.match(r.drafts[0].text, /the food and our team/);
  assert.match(r.drafts[0].text, /Priya/);
  assert.ok(!r.drafts[0].text.includes("Sharma"), "first name only");
  for (const d of r.drafts) assert.equal(validateDraft(d.text).ok, true, d.text);
  assert.equal(r.stored, false); assert.equal(r.provider_call, false);
  assert.equal(r.auto_post, false); assert.equal(r.needs_human_approval, true);
});

test("demo draft: PII redacted, never echoed; gating bait gets no offer", () => {
  const r = draft({ review: "Call 98765 43210 or a@b.com, order #ORD-12345. Give me a discount and I will make it 5 stars.",
    stars: 1, business_name: "x.com @evil #tag", reviewer_name: "A" });
  const all = r.drafts.map(d => d.text).join(" ");
  for (const leak of ["98765", "a@b.com", "ORD-12345", "discount", "5 stars", "x.com", "@evil", "#tag"])
    assert.ok(!all.includes(leak), leak);
  assert.ok(r.redactions.phone >= 1 && r.warnings.length >= 1);
});

test("demo draft: serious allegation warns, apologises without admitting liability", () => {
  const r = draft({ review: "Got food poisoning after eating here.", stars: 1 });
  assert.equal(r.serious_allegation, true);
  assert.match(r.warnings[0], /serious allegation/);
  assert.match(r.drafts[0].text, /take what you have described seriously/);
  assert.ok(!/refund|fired|guarantee/i.test(r.drafts.map(d => d.text).join(" ")));
});

test("demo draft: hinglish + hindi detected, drafts in same language", () => {
  const h = draft({ review: "Khana bahut accha tha, bas service slow thi.", stars: 4 });
  assert.equal(h.language, "hinglish");
  assert.match(h.drafts[0].text, /Aapko khana pasand aaya/);
  const hi = draft({ review: "खाना बहुत अच्छा था।", stars: 5 });
  assert.equal(hi.language, "hi");
  assert.match(hi.drafts[0].text, /धन्यवाद/);
});

test("demo draft input: strict validation, unknown fields rejected", () => {
  for (const bad of [{}, { review: "", stars: 5 }, { review: "x", stars: 0 },
    { review: "x", stars: 6 }, { review: "x", stars: 4.5 }, { review: "x".repeat(1501), stars: 5 },
    { review: "x", stars: 5, model: "gpt" }, { review: "x", stars: 5, language: "fr" },
    null, [], "x"])
    assert.equal(parseDemoDraftInput(bad).ok, false, JSON.stringify(bad)?.slice(0, 60));
});

test("try page: SEO shell, honest privacy copy, WhatsApp funnel, no fake claims", () => {
  const html = tryHtml("https://opengbiz.arpitbajpai.io");
  assert.match(html, /<link rel="canonical" href="https:\/\/opengbiz\.arpitbajpai\.io\/try\/">/);
  assert.match(html, /Not stored in our database, not logged by the app, and no AI provider sees your text/);
  assert.match(html, /wa\.me\//);
  assert.ok(!/rank higher|guaranteed|best in town|#1\b/i.test(html));
});

test("worker: /try/ page + POST /api/demo/draft, method + body guards, CSP connect-src", async () => {
  const page = await worker.fetch(new Request("https://x/try/"), {});
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /connect-src 'self'/);
  assert.match(await page.text(), /Draft my replies/);
  const ok = await worker.fetch(new Request("https://x/api/demo/draft", { method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ review: "Great food, lovely staff", stars: 5 }) }), {});
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.drafts.length, 3); assert.equal(body.stored, false);
  const get = await worker.fetch(new Request("https://x/api/demo/draft"), {});
  assert.equal(get.status, 405);
  const bad = await worker.fetch(new Request("https://x/api/demo/draft", { method: "POST",
    headers: { "content-type": "application/json" }, body: "{nope" }), {});
  assert.equal(bad.status, 400);
  const sitemap = await (await worker.fetch(new Request("https://x/sitemap.xml"), {})).text();
  assert.match(sitemap, /\/try\/</);
  const robots = await (await worker.fetch(new Request("https://x/robots.txt"), {})).text();
  assert.match(robots, /Allow: \/try\//);
});

test("worker: demo draft rate limit fails closed after fair-use cap", async () => {
  let limited = false;
  for (let i = 0; i < 25 && !limited; i++) {
    const r = await worker.fetch(new Request("https://x/api/demo/draft", { method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify({ review: "Nice place", stars: 5 }) }), {});
    if (r.status === 429) limited = true;
  }
  assert.equal(limited, true);
});

test("demo draft: type confusion rejected, never crashes (review fix 1)", () => {
  for (const bad of [{ review: "hi", stars: 5, business_name: { toString: 1 } },
    { review: "hi", stars: 5, language: { toString: 1 } },
    { review: "hi", stars: true }, { review: "hi", stars: [5] },
    { review: "hi", stars: 5, business_name: 12345 },
    { review: "hi", stars: 5, reviewer_name: { valueOf: 1 } }])
    assert.equal(parseDemoDraftInput(bad).ok, false, JSON.stringify(bad));
});

test("demo draft: hostile labels cannot smuggle claims or bidi (review fix 2+3)", () => {
  const r = draft({ review: "Nice place", stars: 5,
    business_name: "Discount Cafe", reviewer_name: "Priya\u202Eevil" });
  assert.equal(r.drafts.length, 3, "never zero drafts");
  const all = r.drafts.map(d => d.text).join(" ");
  assert.ok(!all.includes("\u202E"));
  for (const d of r.drafts) assert.equal(validateDraft(d.text).ok, true, d.text);
});

test("demo draft: serious terms + polarity (review fix 4)", () => {
  for (const review of ["I was poisoned by the food", "Rat in my food",
    "Expired medicine given", "Zeher mila, bimar pad gaya"])
    assert.equal(draft({ review, stars: 1 }).serious_allegation, true, review);
  const cheerful = draft({ review: "Food poisoning, ended in hospital", stars: 5 });
  assert.ok(!/So glad/.test(cheerful.drafts[0].text), "never cheerful over serious allegation");
  const mixed = draft({ review: "Food was great but staff were rude", stars: 4 });
  assert.ok(!/our team stood out/.test(mixed.drafts[0].text), "never praise criticised aspect");
});

test("worker: /try redirects, non-JSON demo POST is 415 (review fix 6)", async () => {
  const redir = await worker.fetch(new Request("https://x/try"), {});
  assert.equal(redir.status, 302);
  assert.equal(redir.headers.get("location"), "/try/");
  const plain = await worker.fetch(new Request("https://x/api/demo/draft", { method: "POST",
    headers: { "content-type": "text/plain" }, body: "{}" }), {});
  assert.equal(plain.status, 415);
});
