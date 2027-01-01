// Google Pub/Sub push OIDC verification + envelope/dedupe helpers (wave 4).
//
// STATUS: wired into src/worker.mjs as opt-in (v2.10.0). When BOTH
// PUBSUB_OIDC_AUDIENCE and PUBSUB_OIDC_SERVICE_ACCOUNT are set, /pubsub
// requires a Google-signed OIDC token for that audience + service account
// and the shared secret is never accepted. If only one is set, /pubsub fails
// closed (503 misconfigured). When neither is set, the legacy shared-secret
// header (x-pubsub-secret) path runs unchanged.
//
// Operator setup still required before this guards a live subscription:
//   1. Configure the Pub/Sub push subscription with an OIDC service account
//      (pushConfig.oidcToken.serviceAccountEmail + audience). Google then
//      sends `Authorization: Bearer <JWT>` signed RS256, iss
//      https://accounts.google.com, aud = the configured audience (or the
//      push endpoint URL if no audience was set), email/sub = that service
//      account. The audience + service-account email/sub must be supplied to
//      verifyPubsubOidc() from env/config — they are deployment values, not
//      constants, so this module fails closed when they are missing.
//   2. Key source: createGoogleJwksResolver() fetches Google's JWKS
//      (https://www.googleapis.com/oauth2/v3/certs) with an in-isolate cache.
//      It has only been exercised against injected fakes in tests — it has
//      NOT been verified against live Google keys or a real push delivery.
//      Workers isolates are ephemeral, so the cache is best-effort; a cold
//      isolate refetches. OIDC replaces the shared secret when configured —
//      the worker never accepts "either" silently.
//   3. Dedupe: pubsubDedupeKey() namespaces by subscription; the current
//      gbp_events.message_id unique index stores the bare messageId. Storing
//      the dedupe key there (or a new column) is a worker/migration change.
//
// Pure + dependency-free (WebCrypto only) so Workers and Node tests share the
// same code, matching src/security.mjs. Fail-closed throughout: missing
// audience, missing allowlist, or missing key resolver is a configuration
// error, never a pass. Error messages never echo the token.
import { timingSafeEqualStr } from "./security.mjs";

export const GOOGLE_OIDC_ISSUERS = Object.freeze([
  "https://accounts.google.com",
  "accounts.google.com",
]);
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const MAX_TOKEN_LEN = 16384;
const MAX_LIFETIME_SECONDS = 3700; // Google ID tokens live ~1h; reject longer

export class PubsubOidcError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PubsubOidcError";
    this.code = code; // oidc_misconfigured | oidc_malformed | oidc_claims_invalid
    //                 | oidc_signature_invalid | oidc_key_unknown
  }
}
const misconfigured = m => new PubsubOidcError("oidc_misconfigured", m);
const malformed = m => new PubsubOidcError("oidc_malformed", m);
const claimsInvalid = m => new PubsubOidcError("oidc_claims_invalid", m);

const B64URL = /^[A-Za-z0-9_-]+$/;
export function b64urlDecode(s) {
  if (typeof s !== "string" || !B64URL.test(s) || s.length % 4 === 1)
    throw malformed("invalid base64url segment");
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=");
  let bin;
  try { bin = atob(b64); } catch { throw malformed("invalid base64url segment"); }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function decodeJsonSegment(s, what) {
  let v;
  try { v = JSON.parse(new TextDecoder().decode(b64urlDecode(s))); }
  catch (e) { if (e instanceof PubsubOidcError) throw e; throw malformed(`${what} is not valid JSON`); }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw malformed(`${what} must be a JSON object`);
  return v;
}

/** Structural parse only — the result is UNVERIFIED until verifyPubsubOidc. */
export function parseJwt(token) {
  if (typeof token !== "string" || !token || token.length > MAX_TOKEN_LEN)
    throw malformed("token missing or too large");
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some(p => !p)) throw malformed("token must have three segments");
  return {
    header: decodeJsonSegment(parts[0], "header"),
    claims: decodeJsonSegment(parts[1], "claims"),
    signingInput: `${parts[0]}.${parts[1]}`,
    signature: b64urlDecode(parts[2]),
  };
}

/** "Bearer <jwt>" from a Request or a raw header string; null if absent. */
export function extractBearerToken(reqOrHeader) {
  const h = typeof reqOrHeader === "string"
    ? reqOrHeader
    : reqOrHeader?.headers?.get?.("authorization") || "";
  if (!h.startsWith("Bearer ")) return null;
  const token = h.slice(7).trim();
  return token && !/\s/.test(token) ? token : null;
}

const asList = v => (v == null ? [] : Array.isArray(v) ? v : [v])
  .filter(x => typeof x === "string" && x.length > 0);
function inAllowlist(value, allowlist, { caseInsensitive = false } = {}) {
  if (typeof value !== "string" || !value) return false;
  let hit = false; // check every entry; do not short-circuit on a match
  for (const entry of allowlist) {
    const a = caseInsensitive ? value.toLowerCase() : value;
    const b = caseInsensitive ? entry.toLowerCase() : entry;
    if (timingSafeEqualStr(a, b)) hit = true;
  }
  return hit;
}

async function importJwk(jwk, kid) {
  if (!jwk || typeof jwk !== "object" || jwk.kty !== "RSA" ||
      (jwk.alg !== undefined && jwk.alg !== "RS256") ||
      (jwk.use !== undefined && jwk.use !== "sig") ||
      (jwk.kid !== undefined && jwk.kid !== kid) ||
      typeof jwk.n !== "string" || typeof jwk.e !== "string")
    throw new PubsubOidcError("oidc_key_unknown", "no usable RS256 key for token kid");
  try {
    return await crypto.subtle.importKey("jwk", jwk,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  } catch { throw new PubsubOidcError("oidc_key_unknown", "no usable RS256 key for token kid"); }
}
/** Normalise whatever the injected resolver returned into a CryptoKey. */
async function resolveKey(resolve, kid, header) {
  let got;
  try { got = await resolve(kid, header); }
  catch (e) {
    if (e instanceof PubsubOidcError) throw e;
    throw new PubsubOidcError("oidc_key_unknown", "key resolver failed");
  }
  if (!got) throw new PubsubOidcError("oidc_key_unknown", "no key for token kid");
  if (Array.isArray(got)) got = { keys: got };
  if (Array.isArray(got.keys)) { // JWKS document
    const jwk = got.keys.find(k => k && k.kid === kid);
    if (!jwk) throw new PubsubOidcError("oidc_key_unknown", "no key for token kid");
    return importJwk(jwk, kid);
  }
  if (got.kty) return importJwk(got, kid); // single JWK
  if (typeof got === "object" && "algorithm" in got && "type" in got) return got; // CryptoKey
  throw new PubsubOidcError("oidc_key_unknown", "key resolver returned an unusable key");
}

/**
 * Caching JWKS resolver with an injected fetcher (tests inject a fake; no
 * network happens unless the caller wires a real fetcher). Refetches when the
 * cache is older than ttlMs, and on an unknown kid (key rotation) at most
 * once per minRefetchMs so forged kids cannot amplify fetches. A failed
 * fetch fails closed — stale keys are never served past ttlMs.
 */
export function createJwksResolver({ fetchJwks, ttlMs = 3600e3, minRefetchMs = 60e3,
                                     now = () => Date.now() } = {}) {
  if (typeof fetchJwks !== "function") throw misconfigured("fetchJwks function is required");
  let cache = null; // { byKid: Map, fetchedAt }
  async function refresh() {
    const doc = await fetchJwks();
    if (!doc || !Array.isArray(doc.keys)) throw new Error("JWKS document has no keys array");
    cache = { byKid: new Map(doc.keys.filter(k => k && typeof k.kid === "string")
      .map(k => [k.kid, k])), fetchedAt: now() };
  }
  return async function jwksKeyResolver(kid) {
    const fresh = cache && now() - cache.fetchedAt < ttlMs;
    if (!fresh) await refresh();
    else if (!cache.byKid.has(kid) && now() - cache.fetchedAt >= minRefetchMs) await refresh();
    const jwk = cache.byKid.get(kid);
    if (!jwk) throw new PubsubOidcError("oidc_key_unknown", "no key for token kid");
    return jwk;
  };
}

/** Live Google JWKS resolver. NOT exercised against Google in tests. */
export function createGoogleJwksResolver({ fetchImpl = globalThis.fetch, url = GOOGLE_JWKS_URL,
                                           ttlMs, minRefetchMs, now } = {}) {
  if (typeof fetchImpl !== "function") throw misconfigured("fetch implementation is required");
  return createJwksResolver({
    ttlMs, minRefetchMs, now,
    fetchJwks: async () => {
      const res = await fetchImpl(url, { headers: { accept: "application/json" } });
      if (!res || !res.ok) throw new Error(`JWKS fetch failed (${res?.status ?? "no response"})`);
      return res.json();
    },
  });
}

/**
 * Verify a Pub/Sub push OIDC token. Config (all fail-closed if absent):
 *   audience        string|string[] — exact expected aud (required)
 *   allowedEmails   string[] — service-account email allowlist
 *   allowedSubjects string[] — sub allowlist
 *                   At least one allowlist is required; if BOTH are given,
 *                   BOTH must match (AND, never either/or).
 *   resolveKey      async (kid, header) => CryptoKey | JWK | JWKS (required)
 *   allowedIssuers  default GOOGLE_OIDC_ISSUERS
 *   nowSeconds, clockSkewSeconds (default 60), maxLifetimeSeconds
 * Returns { claims, email, subject, audience, expiresAt } on success;
 * throws PubsubOidcError otherwise. RS256 only — alg confusion (none/HS256)
 * is rejected before any key lookup.
 */
export async function verifyPubsubOidc(token, config = {}) {
  const audiences = asList(config.audience);
  const allowedEmails = asList(config.allowedEmails);
  const allowedSubjects = asList(config.allowedSubjects);
  const allowedIssuers = config.allowedIssuers === undefined
    ? [...GOOGLE_OIDC_ISSUERS] : asList(config.allowedIssuers);
  if (!audiences.length) throw misconfigured("expected audience is not configured");
  if (!allowedEmails.length && !allowedSubjects.length)
    throw misconfigured("email/subject allowlist is not configured");
  if (!allowedIssuers.length) throw misconfigured("allowed issuers are not configured");
  if (typeof config.resolveKey !== "function") throw misconfigured("key resolver is not configured");
  const skew = Number.isFinite(config.clockSkewSeconds) ? Math.max(0, config.clockSkewSeconds) : 60;
  const maxLifetime = Number.isFinite(config.maxLifetimeSeconds)
    ? config.maxLifetimeSeconds : MAX_LIFETIME_SECONDS;
  const now = Number.isFinite(config.nowSeconds) ? config.nowSeconds : Math.floor(Date.now() / 1000);

  const { header, claims, signingInput, signature } = parseJwt(token);
  if (header.alg !== "RS256") throw claimsInvalid("only RS256 tokens are accepted");
  if (header.typ !== undefined && String(header.typ).toUpperCase() !== "JWT")
    throw claimsInvalid("unexpected token typ");
  if (typeof header.kid !== "string" || !header.kid || header.kid.length > 256)
    throw claimsInvalid("token kid is required");

  if (!allowedIssuers.includes(claims.iss)) throw claimsInvalid("unexpected issuer");
  const tokenAudiences = asList(claims.aud);
  const audience = audiences.find(a => inAllowlist(a, tokenAudiences));
  if (!audience) throw claimsInvalid("unexpected audience");
  for (const k of ["exp", "iat"])
    if (!Number.isFinite(claims[k])) throw claimsInvalid(`${k} claim is required`);
  if (claims.exp <= now - skew) throw claimsInvalid("token is expired");
  if (claims.iat > now + skew) throw claimsInvalid("token issued in the future");
  if (claims.exp - claims.iat > maxLifetime + skew) throw claimsInvalid("token lifetime too long");
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + skew))
    throw claimsInvalid("token not yet valid");
  if (typeof claims.sub !== "string" || !claims.sub) throw claimsInvalid("sub claim is required");

  if (allowedEmails.length) {
    if (claims.email_verified !== true) throw claimsInvalid("email is not verified");
    if (!inAllowlist(claims.email, allowedEmails, { caseInsensitive: true }))
      throw claimsInvalid("email is not allowlisted");
  }
  if (allowedSubjects.length && !inAllowlist(claims.sub, allowedSubjects))
    throw claimsInvalid("subject is not allowlisted");

  const key = await resolveKey(config.resolveKey, header.kid, header);
  let ok = false;
  try {
    ok = await crypto.subtle.verify({ name: "RSASSA-PKCS1-v1_5" }, key,
      signature, new TextEncoder().encode(signingInput));
  } catch { ok = false; }
  if (!ok) throw new PubsubOidcError("oidc_signature_invalid", "signature verification failed");
  return { claims, email: claims.email ?? null, subject: claims.sub,
           audience, expiresAt: claims.exp };
}

/** Convenience: pull the Bearer token off a push request and verify it. */
export async function verifyPubsubRequest(req, config) {
  const token = extractBearerToken(req);
  if (!token) throw malformed("missing Bearer token");
  return verifyPubsubOidc(token, config);
}

// --- Push envelope + dedupe -------------------------------------------------
const SUBSCRIPTION = /^projects\/[a-z][a-z0-9-]{4,61}\/subscriptions\/[A-Za-z][A-Za-z0-9._~%+-]{2,254}$/;
export const isPubsubSubscription = s => typeof s === "string" && SUBSCRIPTION.test(s);

/**
 * Validate a Pub/Sub push body ({ message, subscription }). Returns the
 * decoded payload; dataJson is null when the payload is not JSON (the caller
 * decides whether that is fatal — the current worker rejects non-JSON).
 */
export function parsePubsubEnvelope(body, { maxDataBytes = 65536 } = {}) {
  const msg = body?.message;
  if (!msg || typeof msg !== "object") throw malformed("message is required");
  if (typeof msg.data !== "string" || !msg.data) throw malformed("message.data is required");
  let dataText;
  try { dataText = new TextDecoder().decode(b64urlDecode(
    msg.data.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""))); }
  catch { throw malformed("message.data must be base64"); }
  if (new TextEncoder().encode(dataText).length > maxDataBytes)
    throw malformed("message.data too large");
  const messageId = msg.messageId ?? msg.message_id ?? null;
  if (messageId !== null && (typeof messageId !== "string" || !messageId || messageId.length > 256))
    throw malformed("message.messageId must be a string <=256 chars");
  const subscription = body.subscription ?? null;
  if (subscription !== null && !isPubsubSubscription(subscription))
    throw malformed("subscription must be projects/{p}/subscriptions/{s}");
  const attributes = msg.attributes ?? {};
  if (!attributes || typeof attributes !== "object" || Array.isArray(attributes) ||
      !Object.values(attributes).every(v => typeof v === "string"))
    throw malformed("message.attributes must be a string map");
  let dataJson = null;
  try { dataJson = JSON.parse(dataText); } catch { /* caller decides */ }
  return { messageId, subscription, publishTime: msg.publishTime ?? null,
           attributes, dataText, dataJson };
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}
/**
 * Stable dedupe key for a push delivery. Namespaced by subscription so the
 * same messageId on another subscription is not dropped. Falls back to a
 * hash of the payload when messageId is absent; returns null when there is
 * nothing safe to dedupe on (caller must store the event, not drop it).
 * Accepts a push body or a parsePubsubEnvelope() result.
 */
export async function pubsubDedupeKey(bodyOrEnvelope) {
  const env = bodyOrEnvelope?.message ? parsePubsubEnvelope(bodyOrEnvelope) : bodyOrEnvelope;
  if (!env || typeof env !== "object") return null;
  const sub = env.subscription || "-";
  if (env.messageId) return `pubsub:${await sha256Hex(`${sub}\n${env.messageId}`)}`;
  if (typeof env.dataText === "string" && env.dataText)
    return `pubsub:${await sha256Hex(`${sub}\n${env.publishTime || "-"}\n${env.dataText}`)}`;
  return null;
}
