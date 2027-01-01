import { test } from "node:test";
import assert from "node:assert";
import worker from "../src/worker.mjs";
import { landingHtml } from "../src/landing.mjs";

const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }),
  first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }) } };

test("GET / is a public landing page, not raw JSON", async () => {
  const r = await worker.fetch(new Request("https://opengbiz.example/"), env);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  assert.doesNotMatch(r.headers.get("content-security-policy"), /script-src/);
  const body = await r.text();
  assert.match(body, /OpenGBiz/);
  assert.match(body, /href="\/app"/);
  assert.match(body, /href="\/dashboard"/);
  assert.match(body, /github\.com\/thatsarpit\/opengbiz/);
  assert.match(body, /href="\/docs"/);
  assert.doesNotMatch(body, /bearer token required/i);
  assert.doesNotMatch(body, /whatsapp/i);
  assert.doesNotMatch(body, /<script/);
});

test("GET /login and /launches redirect to /app", async () => {
  for (const p of ["/login", "/launches"]) {
    const r = await worker.fetch(new Request(`https://opengbiz.example${p}`), env);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.get("location"), "/app", p);
  }
});

test("landing is mobile-ready and self-contained", () => {
  const body = landingHtml();
  assert.match(body, /name="viewport"/);
  assert.match(body, /@media\(max-width:560px\)/);
  assert.doesNotMatch(body, /<script|<img|url\(http/);
  assert.match(body, /Not affiliated with Google/);
});

test("POST / still requires auth (landing is GET-only)", async () => {
  const r = await worker.fetch(new Request("https://opengbiz.example/", { method: "POST" }), env);
  assert.equal(r.status, 405);
});
