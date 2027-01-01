import { test } from "node:test";
import assert from "node:assert";
import worker from "../src/worker.mjs";
import { privacyHtml, termsHtml, robotsTxt, sitemapXml, siteOrigin } from "../src/legal.mjs";
import { landingHtml } from "../src/landing.mjs";

const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }),
  first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }) } };
const get = (path, e = env) => worker.fetch(new Request(`https://opengbiz.arpitbajpai.io${path}`), e);

test("privacy page: public, specific Google-data disclosure, real contact, no placeholder", async () => {
  const r = await get("/privacy");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  assert.match(r.headers.get("cache-control"), /public/);
  const body = await r.text();
  assert.match(body, /business\.manage/);
  assert.match(body, /Limited Use/);
  assert.match(body, /Google API Services User Data Policy/);
  assert.match(body, /hello@arpitbajpai\.io/);
  assert.doesNotMatch(body, /example\.com/);
  assert.match(body, /rel="canonical" href="https:\/\/opengbiz\.arpitbajpai\.io\/privacy"/);
  assert.match(body, /revoke/i);
  assert.match(body, /deleted on disconnect|deletes the stored refresh token/i);
  assert.match(body, /not.*train/i);
});

test("terms page: honest hosted status, no invented checkout/refund promise", async () => {
  const r = await get("/terms");
  assert.equal(r.status, 200);
  const body = await r.text();
  assert.match(body, /checkout is not live/i);
  assert.match(body, /confirmed with you in writing before any payment/i);
  assert.match(body, /Not affiliated|not affiliated/);
  assert.match(body, /href="\/privacy"/);
  assert.doesNotMatch(body, /example\.com|money-back guarantee/i);
});

test("legacy /gbp and /gbp/privacy redirect to canonical homepage/privacy", async () => {
  const home = await get("/gbp");
  assert.equal(home.status, 302); assert.equal(home.headers.get("location"), "/");
  const priv = await get("/gbp/privacy");
  assert.equal(priv.status, 302); assert.equal(priv.headers.get("location"), "/privacy");
});

test("robots, sitemap, favicon are public and origin-correct", async () => {
  const robots = await get("/robots.txt");
  assert.equal(robots.status, 200);
  assert.match(robots.headers.get("content-type"), /text\/plain/);
  const rb = await robots.text();
  assert.match(rb, /Sitemap: https:\/\/opengbiz\.arpitbajpai\.io\/sitemap\.xml/);
  assert.match(rb, /Disallow: \/app/);
  const sm = await get("/sitemap.xml");
  assert.equal(sm.status, 200);
  const sx = await sm.text();
  for (const p of ["/privacy", "/terms", "/start"]) assert.ok(sx.includes(`https://opengbiz.arpitbajpai.io${p}`), p);
  assert.doesNotMatch(sx, /\/app|\/dashboard/);
  const fav = await get("/favicon.svg");
  assert.equal(fav.status, 200);
  assert.match(fav.headers.get("content-type"), /image\/svg\+xml/);
  assert.match(await fav.text(), /<svg/);
});

test("legal/landing canonical follows serving origin; hostile origin falls back", () => {
  assert.match(privacyHtml("https://gbp.example.org"), /canonical" href="https:\/\/gbp\.example\.org\/privacy"/);
  assert.match(termsHtml("https://gbp.example.org"), /canonical" href="https:\/\/gbp\.example\.org\/terms"/);
  assert.match(landingHtml("https://gbp.example.org"), /canonical" href="https:\/\/gbp\.example\.org\/"/);
  assert.equal(siteOrigin("javascript:alert(1)"), "https://opengbiz.arpitbajpai.io");
  assert.equal(siteOrigin("https://user:pass@evil.example"), "https://opengbiz.arpitbajpai.io");
  assert.match(robotsTxt("not a url"), /opengbiz\.arpitbajpai\.io\/sitemap\.xml/);
  assert.match(sitemapXml(), /opengbiz\.arpitbajpai\.io\/privacy/);
});

test("landing: consent-screen links match, honest claims, a11y hooks", () => {
  const body = landingHtml();
  assert.match(body, /href="\/privacy"/);
  assert.match(body, /href="\/terms"/);
  assert.match(body, /hello@arpitbajpai\.io/);
  assert.doesNotMatch(body, /\/gbp\/privacy|example\.com/);
  assert.match(body, /How connecting Google works/);
  assert.match(body, /never see your Google password/);
  assert.doesNotMatch(body, /\$95–\$399/); // unverified competitor range removed
  assert.match(body, /confirm your slot first/);
  assert.match(body, /FAQPage/);
  assert.match(body, /5 out of 5 stars/);
  assert.match(body, /prefers-reduced-motion/);
  assert.match(body, /table-wrap/);
  assert.match(body, /rel="icon" href="\/favicon\.svg"/);
});

test("legal pages are GET-only", async () => {
  for (const p of ["/privacy", "/terms", "/robots.txt"]) {
    const r = await worker.fetch(new Request(`https://opengbiz.arpitbajpai.io${p}`, { method: "POST" }), env);
    assert.equal(r.status, 405, p);
  }
});
