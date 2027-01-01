// Wave 4: Pub/Sub OIDC verification + per-client scoping.
// No network: RSA keys are generated locally and JWKS fetchers are injected
// fakes, so signature verification is real but live Google keys / a real
// push delivery are NOT covered here (see src/pubsub-oidc.mjs header).
import { test } from "node:test"; import assert from "node:assert";
import { verifyPubsubOidc, verifyPubsubRequest, parseJwt, extractBearerToken,
  parsePubsubEnvelope, pubsubDedupeKey, createJwksResolver, PubsubOidcError }
  from "../src/pubsub-oidc.mjs";
import { parseClientScope, canAccessClient, assertClientAccess,
  assertScopedClientArg, filterClientIds, scopedClientFilter,
  intersectClientScopes, ClientScopeError } from "../src/client-scope.mjs";

const b64url = bytes => Buffer.from(bytes).toString("base64url");
const NOW = 1_800_000_000; // fixed clock (seconds)
const AUD = "https://example.test/pubsub";
const SA_EMAIL = "pubsub-push@example-project.iam.gserviceaccount.com";
const SA_SUB = "123456789012345678901";

async function makeKey(kid) {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kid, pair, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}
const keyA = await makeKey("kid-a");
const keyB = await makeKey("kid-b"); // rotation / wrong-key material

function claims(over = {}) {
  return { iss: "https://accounts.google.com", aud: AUD, sub: SA_SUB,
    email: SA_EMAIL, email_verified: true, iat: NOW - 60, exp: NOW + 3540, ...over };
}
async function sign(payload, { key = keyA, header = {} } = {}) {
  const h = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: key.kid, ...header }));
  const p = b64url(JSON.stringify(payload));
  const sig = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" },
    key.pair.privateKey, new TextEncoder().encode(`${h}.${p}`));
  return `${h}.${p}.${b64url(new Uint8Array(sig))}`;
}
const cfg = (over = {}) => ({ audience: AUD, allowedEmails: [SA_EMAIL],
  resolveKey: async kid => (kid === keyA.kid ? keyA.jwk : null),
  nowSeconds: NOW, ...over });
const rejects = (promise, code) => assert.rejects(promise,
  e => e instanceof PubsubOidcError && e.code === code);

test("oidc: valid Google-shaped token verifies (JWK, CryptoKey and JWKS resolvers)", async () => {
  const token = await sign(claims());
  for (const resolveKey of [
    async () => keyA.jwk,
    async () => keyA.pair.publicKey,
    async () => ({ keys: [keyB.jwk, keyA.jwk] }),
  ]) {
    const out = await verifyPubsubOidc(token, cfg({ resolveKey }));
    assert.equal(out.email, SA_EMAIL); assert.equal(out.subject, SA_SUB);
    assert.equal(out.audience, AUD);
  }
  // bare-issuer form + audience list claim + sub-only allowlist
  const t2 = await sign(claims({ iss: "accounts.google.com", aud: ["other", AUD] }));
  const out2 = await verifyPubsubOidc(t2,
    cfg({ allowedEmails: undefined, allowedSubjects: [SA_SUB] }));
  assert.equal(out2.subject, SA_SUB);
  // request helper
  const req = new Request("https://example.test/pubsub",
    { method: "POST", headers: { authorization: `Bearer ${token}` } });
  assert.equal((await verifyPubsubRequest(req, cfg())).email, SA_EMAIL);
  assert.equal(extractBearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(extractBearerToken("Basic abc"), null);
});

test("oidc: fail-closed when audience / allowlist / resolver is unconfigured", async () => {
  const token = await sign(claims());
  await rejects(verifyPubsubOidc(token, cfg({ audience: undefined })), "oidc_misconfigured");
  await rejects(verifyPubsubOidc(token, cfg({ audience: [] })), "oidc_misconfigured");
  await rejects(verifyPubsubOidc(token, cfg({ allowedEmails: [] })), "oidc_misconfigured");
  await rejects(verifyPubsubOidc(token, cfg({ resolveKey: undefined })), "oidc_misconfigured");
  await rejects(verifyPubsubOidc(token, cfg({ allowedIssuers: [] })), "oidc_misconfigured");
});

test("oidc: claim failures reject (iss/aud/exp/iat/lifetime/email/sub)", async () => {
  const cases = [
    claims({ iss: "https://evil.example" }),
    claims({ aud: "https://example.test/other" }),
    claims({ exp: NOW - 3600, iat: NOW - 7200 }), // expired
    claims({ iat: NOW + 3600, exp: NOW + 7200 }), // issued in the future
    claims({ iat: NOW - 7200, exp: NOW + 3600 }), // lifetime too long
    claims({ email: "other@example-project.iam.gserviceaccount.com" }),
    claims({ email_verified: false }),
    claims({ sub: "" }),
    claims({ exp: undefined }),
  ];
  for (const c of cases) await rejects(verifyPubsubOidc(await sign(c), cfg()), "oidc_claims_invalid");
  // both allowlists configured => BOTH must match (AND, not either/or)
  await rejects(verifyPubsubOidc(await sign(claims()),
    cfg({ allowedSubjects: ["999"] })), "oidc_claims_invalid");
  const ok = await verifyPubsubOidc(await sign(claims()),
    cfg({ allowedSubjects: [SA_SUB] }));
  assert.equal(ok.subject, SA_SUB);
  // email match is case-insensitive
  const upper = await sign(claims({ email: SA_EMAIL.toUpperCase() }));
  assert.equal((await verifyPubsubOidc(upper, cfg())).subject, SA_SUB);
});

test("oidc: alg confusion, tampering, wrong key and unknown kid reject", async () => {
  const none = `${b64url(JSON.stringify({ alg: "none", typ: "JWT", kid: "kid-a" }))}.` +
    `${b64url(JSON.stringify(claims()))}.AAAA`;
  await rejects(verifyPubsubOidc(none, cfg()), "oidc_claims_invalid");
  const hs = await sign(claims(), { header: { alg: "HS256" } });
  await rejects(verifyPubsubOidc(hs, cfg()), "oidc_claims_invalid");
  const good = await sign(claims());
  const [h, , s] = good.split(".");
  const tampered = `${h}.${b64url(JSON.stringify(claims({ email: SA_EMAIL, sub: "attacker" })))}.${s}`;
  await rejects(verifyPubsubOidc(tampered, cfg()), "oidc_signature_invalid");
  const wrongKey = await sign(claims(), { key: { ...keyB, kid: keyA.kid } });
  await rejects(verifyPubsubOidc(wrongKey, cfg()), "oidc_signature_invalid");
  const unknownKid = await sign(claims(), { key: keyB });
  await rejects(verifyPubsubOidc(unknownKid, cfg()), "oidc_key_unknown");
  for (const bad of ["", "a.b", "a.b.c.d", "!!!.@@@.###", null, 42])
    await rejects(verifyPubsubOidc(bad, cfg()), "oidc_malformed");
  assert.throws(() => parseJwt("a.b"), e => e.code === "oidc_malformed");
});

test("oidc: JWKS resolver caches, refetches on rotation, fails closed on fetch error", async () => {
  let fetches = 0, served = [keyA.jwk], clock = 1_000_000;
  const resolveKey = createJwksResolver({
    fetchJwks: async () => { fetches++; return { keys: served }; },
    ttlMs: 3600e3, minRefetchMs: 60e3, now: () => clock });
  const tokenA = await sign(claims());
  await verifyPubsubOidc(tokenA, cfg({ resolveKey }));
  await verifyPubsubOidc(tokenA, cfg({ resolveKey }));
  assert.equal(fetches, 1); // cached
  // rotation: Google now serves kid-b only; unknown kid inside the
  // min-refetch window must not amplify fetches, after it must refetch
  served = [keyB.jwk];
  const tokenB = await sign(claims(), { key: keyB });
  await rejects(verifyPubsubOidc(tokenB, cfg({ resolveKey })), "oidc_key_unknown");
  assert.equal(fetches, 1);
  clock += 61e3;
  assert.equal((await verifyPubsubOidc(tokenB, cfg({ resolveKey }))).subject, SA_SUB);
  assert.equal(fetches, 2);
  const broken = createJwksResolver({ fetchJwks: async () => { throw new Error("down"); } });
  await rejects(verifyPubsubOidc(tokenA, cfg({ resolveKey: broken })), "oidc_key_unknown");
});

test("pubsub envelope + dedupe key: stable, subscription-namespaced, safe fallback", async () => {
  const body = { subscription: "projects/example-project/subscriptions/gbp-push",
    message: { messageId: "msg-1", publishTime: "2027-01-01T00:00:00Z",
      attributes: { kind: "review" },
      data: Buffer.from(JSON.stringify({ review: "accounts/1/locations/2/reviews/3" }))
        .toString("base64") } };
  const env = parsePubsubEnvelope(body);
  assert.equal(env.messageId, "msg-1");
  assert.equal(env.dataJson.review, "accounts/1/locations/2/reviews/3");
  const k1 = await pubsubDedupeKey(body);
  assert.match(k1, /^pubsub:[0-9a-f]{64}$/);
  assert.equal(k1, await pubsubDedupeKey(env)); // same key from parsed envelope
  const otherSub = { ...body,
    subscription: "projects/example-project/subscriptions/other-push" };
  assert.notEqual(k1, await pubsubDedupeKey(otherSub));
  // no messageId -> payload hash; nothing to dedupe on -> null (store, don't drop)
  const noId = { subscription: body.subscription,
    message: { publishTime: body.message.publishTime, data: body.message.data } };
  assert.match(await pubsubDedupeKey(noId), /^pubsub:[0-9a-f]{64}$/);
  assert.equal(await pubsubDedupeKey({ subscription: body.subscription }), null);
  assert.equal(await pubsubDedupeKey(null), null);
  for (const bad of [{}, { message: {} }, { message: { data: "%%%" } },
                     { message: { data: body.message.data }, subscription: "nope" },
                     { message: { data: body.message.data, attributes: { x: 1 } } }])
    assert.throws(() => parsePubsubEnvelope(bad), e => e.code === "oidc_malformed");
});

// --- client scope ------------------------------------------------------------
const scopeErr = (fn, code) => assert.throws(fn,
  e => e instanceof ClientScopeError && e.code === code);

test("scope: parses allowlists, dedupes, asserts access fail-closed", () => {
  const s = parseClientScope({ scope: "viewer", sub: "op-1",
    client_ids: ["kona-cafe", "apni-rasoi", "kona-cafe"] });
  assert.deepEqual([...s.clientIds], ["kona-cafe", "apni-rasoi"]);
  assert.equal(s.allClients, false); assert.equal(s.scope, "viewer");
  assert.ok(canAccessClient(s, "kona-cafe"));
  assert.ok(!canAccessClient(s, "torque"));
  assert.ok(!canAccessClient(s, "Not A Slug"));
  assert.equal(assertClientAccess(s, "apni-rasoi"), "apni-rasoi");
  scopeErr(() => assertClientAccess(s, "torque"), "client_forbidden");
  scopeErr(() => assertClientAccess(s, "../etc"), "client_scope_invalid");
  assert.equal(assertScopedClientArg(s, { client_id: "kona-cafe" }), "kona-cafe");
  scopeErr(() => assertScopedClientArg(s, {}), "client_scope_invalid");
  assert.deepEqual(filterClientIds(s, ["kona-cafe", "torque", "apni-rasoi"]),
    ["kona-cafe", "apni-rasoi"]);
  // alternate claim shapes
  assert.deepEqual([...parseClientScope({ client_id: "kona-cafe" }).clientIds], ["kona-cafe"]);
  assert.deepEqual([...parseClientScope({ clients: "kona-cafe, apni-rasoi" }).clientIds],
    ["kona-cafe", "apni-rasoi"]);
  // agreeing duplicate fields are fine, conflicting ones are not unioned
  parseClientScope({ client_ids: ["kona-cafe"], client_id: "kona-cafe" });
  scopeErr(() => parseClientScope({ client_ids: ["kona-cafe"], client_id: "torque" }),
    "client_scope_invalid");
});

test("scope: unscoped / wildcard / empty / malformed / expired all reject by default", () => {
  scopeErr(() => parseClientScope({ scope: "viewer" }), "client_scope_invalid");
  scopeErr(() => parseClientScope({ client_ids: ["*"] }), "client_scope_invalid");
  scopeErr(() => parseClientScope({ client_ids: ["*", "kona-cafe"] },
    { allowWildcard: true }), "client_scope_invalid"); // wildcard must stand alone
  scopeErr(() => parseClientScope({ client_ids: [] }), "client_scope_invalid");
  scopeErr(() => parseClientScope({ client_ids: ["Kona Cafe"] }), "client_scope_invalid");
  scopeErr(() => parseClientScope({ client_ids: [42] }), "client_scope_invalid");
  scopeErr(() => parseClientScope(null), "client_scope_invalid");
  scopeErr(() => parseClientScope({ scope: "superadmin", client_ids: ["kona-cafe"] }),
    "client_scope_invalid");
  scopeErr(() => parseClientScope({ client_ids: ["kona-cafe"] }, { requireScope: true }),
    "client_scope_invalid");
  scopeErr(() => parseClientScope({ client_ids: ["kona-cafe"], exp: 1000 }, { now: 2000 }),
    "client_scope_expired");
  scopeErr(() => parseClientScope({ client_ids: ["kona-cafe"] }, { requireExp: true }),
    "client_scope_invalid");
  // explicit migration escape hatches only
  const legacy = parseClientScope({ scope: "viewer" }, { allowUnscoped: true });
  assert.ok(legacy.allClients && canAccessClient(legacy, "anything"));
  const wild = parseClientScope({ client_ids: ["*"] }, { allowWildcard: true });
  assert.ok(wild.allClients);
});

test("scope: list filter + intersection never widen access", () => {
  const s = parseClientScope({ client_ids: ["kona-cafe", "apni-rasoi"] });
  assert.deepEqual(scopedClientFilter(s),
    { mode: "list", clientIds: ["kona-cafe", "apni-rasoi"] });
  assert.deepEqual(scopedClientFilter(s, "kona-cafe"),
    { mode: "list", clientIds: ["kona-cafe"] });
  scopeErr(() => scopedClientFilter(s, "torque"), "client_forbidden");
  const legacy = parseClientScope({}, { allowUnscoped: true });
  assert.deepEqual(scopedClientFilter(legacy), { mode: "all", clientIds: null });
  assert.deepEqual(scopedClientFilter(legacy, "torque"),
    { mode: "list", clientIds: ["torque"] });
  const narrowed = intersectClientScopes(s,
    parseClientScope({ client_ids: ["apni-rasoi", "torque"] }));
  assert.deepEqual([...narrowed.clientIds], ["apni-rasoi"]);
  assert.ok(!canAccessClient(narrowed, "kona-cafe"));
  assert.deepEqual([...intersectClientScopes(legacy, s).clientIds],
    ["kona-cafe", "apni-rasoi"]);
});
