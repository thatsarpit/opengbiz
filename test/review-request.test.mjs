import { test } from "node:test";
import assert from "node:assert/strict";
import { reviewLinkFromLocation, reviewRequestKit, lintReviewRequest,
  validReviewUri, writereviewUrl, isPlaceId } from "../src/review-request.mjs";

const loc = (metadata, title = "Kona Café") => ({ name: "locations/123", title, metadata });

test("prefers Google-issued newReviewUri over placeId construction", () => {
  const r = reviewLinkFromLocation(loc({
    newReviewUri: "https://g.page/r/CaBcDeFgHiJk/review",
    placeId: "ChIJN1t_tDeuEmsRUsoyG83frY4",
    mapsUri: "https://maps.google.com/?cid=123" }));
  assert.equal(r.review_url, "https://g.page/r/CaBcDeFgHiJk/review");
  assert.equal(r.source, "google_new_review_uri");
  assert.equal(r.place_id, "ChIJN1t_tDeuEmsRUsoyG83frY4");
});

test("falls back to writereview?placeid= from a valid placeId", () => {
  const r = reviewLinkFromLocation(loc({ placeId: "ChIJN1t_tDeuEmsRUsoyG83frY4" }));
  assert.equal(r.review_url,
    "https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4");
  assert.equal(r.source, "place_id_writereview");
});

test("hostile or junk metadata never becomes a link (fail closed, honest reason)", () => {
  for (const meta of [
    { newReviewUri: "https://g.page.evil.example/r/x/review" },
    { newReviewUri: "http://g.page/r/x/review" },
    { newReviewUri: "https://user:pass@g.page/r/x/review" },
    { newReviewUri: "javascript:alert(1)" },
    { placeId: "short" }, { placeId: "has spaces in it ok?" },
    { placeId: "../../etc/passwd-padding" }, {}, null, undefined,
  ]) {
    const r = reviewLinkFromLocation(loc(meta));
    assert.equal(r.review_url, null, JSON.stringify(meta));
    assert.match(r.reason, /neither metadata\.newReviewUri/);
  }
  assert.equal(reviewLinkFromLocation(null).review_url, null);
  assert.equal(validReviewUri("https://example.com/review"), null);
  assert.equal(writereviewUrl("bad id!"), null);
  assert.equal(isPlaceId("ChIJN1t_tDeuEmsRUsoyG83frY4"), true);
});

test("kit: same-ask message, share links encode it, QR payload is the link", () => {
  const kit = reviewRequestKit(loc({ placeId: "ChIJN1t_tDeuEmsRUsoyG83frY4" }));
  assert.match(kit.message, /Kona Café/);
  assert.ok(kit.message.includes(kit.review_url));
  assert.equal(kit.qr_payload, kit.review_url);
  assert.ok(kit.share.whatsapp_url.startsWith("https://wa.me/?text="));
  assert.ok(decodeURIComponent(kit.share.whatsapp_url.split("text=")[1]).includes(kit.review_url));
  assert.ok(kit.share.sms_url.startsWith("sms:?&body="));
  assert.ok(kit.share.mailto_url.startsWith("mailto:?subject="));
  assert.equal(kit.lint.ok, true);
  assert.equal(kit.compliance.star_gating, false);
  assert.equal(kit.compliance.incentives, false);
});

test("kit languages en/hinglish/hi; unknown falls back to en labelled", () => {
  const l = loc({ placeId: "ChIJN1t_tDeuEmsRUsoyG83frY4" });
  assert.match(reviewRequestKit(l, { language: "hinglish" }).message, /dhanyavaad/);
  assert.match(reviewRequestKit(l, { language: "hi" }).message, /धन्यवाद/);
  const fb = reviewRequestKit(l, { language: "fr" });
  assert.equal(fb.language, "en");
  for (const lang of ["en", "hinglish", "hi"])
    assert.equal(reviewRequestKit(l, { language: lang }).lint.ok, true, lang);
});

test("lint rejects gating, incentives, rating and staff asks", () => {
  for (const bad of [
    "Please leave us a 5-star review!",
    "If you were happy with us, review us here",
    "Get a free dessert when you write a review",
    "Write a review and get 10% discount",
    "Please mention my name in your review",
    "We would love a positive review",
  ]) assert.equal(lintReviewRequest(bad).ok, false, bad);
  assert.equal(lintReviewRequest(
    "Thanks for visiting. An honest Google review helps others: https://g.page/r/x/review").ok, true);
});

test("kit without a link carries no message/share artefacts", () => {
  const kit = reviewRequestKit(loc({}));
  assert.equal(kit.review_url, null);
  assert.equal(kit.message, null);
  assert.equal(kit.share, null);
  assert.equal(kit.qr_payload, null);
});

import worker from "../src/worker.mjs";
const env = () => ({ DB: { prepare: () => ({ bind() { return this; },
    async first() { return null; }, async all() { return { results: [] }; },
    async run() { return { meta: { changes: 1 } }; } }) },
  MCP_BEARER_TOKEN: "test-mcp-bearer-token-123",
  APPROVAL_BEARER_TOKEN: "test-approval-bearer-456",
  DASHBOARD_BEARER_TOKEN: "test-dashboard-bearer-789",
  TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") });

test("MCP gbp_review_request_kit: demo labelled, bad language rejected", async () => {
  const call = async args => {
    const r = await worker.fetch(new Request("https://x/mcp", { method: "POST",
      headers: { authorization: "Bearer test-mcp-bearer-token-123",
        "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "gbp_review_request_kit", arguments: args } }) }), env());
    return r.json();
  };
  const ok = await call({ client_id: "demo" });
  const out = JSON.parse(ok.result.content[0].text);
  assert.equal(out.demo, true);
  assert.match(out.review_url, /writereview\?placeid=ChIJdemo/);
  assert.equal(out.lint.ok, true);
  const bad = await call({ client_id: "demo", language: "fr" });
  assert.equal(bad.result.isError, true);
});

test("dashboard review-request endpoint requires a session", async () => {
  const r = await worker.fetch(new Request(
    "https://x/api/dashboard/clients/acme/review-request?account_location=accounts/1/locations/2"),
    env());
  assert.equal(r.status, 401);
});
