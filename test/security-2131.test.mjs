import test from "node:test";
import assert from "node:assert/strict";
import { oauthConfigured, redirectUriMatches, clientExpired } from "../src/oauth.mjs";
import { cronTokenConfigured } from "../src/cron.mjs";
import { landingHtml } from "../src/landing.mjs";

const base = { OAUTH_OPERATOR_TOKEN: "o".repeat(40), CANONICAL_ORIGIN: "https://gbp.example.com" };
test("oauth operator token reuse of cron/pubsub lane disables oauth", () => {
  assert.equal(oauthConfigured(base), true);
  assert.equal(oauthConfigured({ ...base, CRON_BEARER_TOKEN: base.OAUTH_OPERATOR_TOKEN }), false);
  assert.equal(oauthConfigured({ ...base, PUBSUB_SECRET: base.OAUTH_OPERATOR_TOKEN }), false);
});
test("cron token reuse of google/encryption secret disables cron", () => {
  const t = "c".repeat(40);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: t }), true);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: t, GOOGLE_CLIENT_SECRET: t }), false);
  assert.equal(cronTokenConfigured({ CRON_BEARER_TOKEN: t, TOKEN_ENCRYPTION_KEY: t }), false);
});
test("loopback redirect with userinfo/fragment rejected", () => {
  assert.equal(redirectUriMatches("http://localhost:3000/cb", "http://localhost:9999/cb"), true);
  assert.equal(redirectUriMatches("http://localhost:3000/cb", "http://user@localhost:9999/cb"), false);
  assert.equal(redirectUriMatches("http://localhost:3000/cb", "http://localhost:9999/cb#frag"), false);
});
test("expired DCR client detection fails closed on bad dates", () => {
  assert.equal(clientExpired({ expires_at: null }, 1000), false);
  assert.equal(clientExpired({ expires_at: new Date(2000).toISOString() }, 1000), false);
  assert.equal(clientExpired({ expires_at: new Date(500).toISOString() }, 1000), true);
  assert.equal(clientExpired({ expires_at: "not-a-date" }, 1000), true);
});
test("landing approval copy matches read-only dashboard model", () => {
  const html = landingHtml();
  assert.match(html, /separate human-held approval token/);
  assert.doesNotMatch(html, /approve or reject in the dashboard queue/);
  assert.match(html, /og:title/);
});
