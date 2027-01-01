// Shared security helpers: auth comparison, canonical hashing input, resource-name
// validation, public-URL (SSRF) checks, secret redaction, rate limiting, signed state.
// Pure + dependency-free so Workers and Node tests share exactly the same code.

export function timingSafeEqualStr(a, b) {
  const ea = new TextEncoder().encode(String(a ?? ""));
  const eb = new TextEncoder().encode(String(b ?? ""));
  const len = Math.max(ea.length, eb.length);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < len; i++) diff |= (ea[i % Math.max(ea.length, 1)] || 0) ^ (eb[i % Math.max(eb.length, 1)] || 0);
  return diff === 0 && ea.length > 0;
}
// Fail closed: a missing/short configured secret never matches anything
// (previously `Bearer undefined` matched when the env secret was unset).
export const MIN_SECRET_LEN = 16;
export function bearerOk(req, expected) {
  if (!expected || String(expected).length < MIN_SECRET_LEN) return false;
  const h = req.headers.get("authorization") || "";
  const m = /^Bearer[ \t]+(.+)$/i.exec(h.trim()); // scheme is case-insensitive (RFC 9110)
  if (!m) return false;
  return timingSafeEqualStr(m[1].trim(), expected);
}
export const secretConfigured = s => !!s && String(s).length >= MIN_SECRET_LEN;

// Stable JSON: object key order must not change an approval hash.
// Depth-capped: a deeply nested payload must fail cleanly, not stack-overflow.
export function canonicalStringify(v, depth = 0) {
  if (depth > 32) { const e = new Error("payload nested too deeply"); e.code = "invalid_argument"; throw e; }
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(x => canonicalStringify(x, depth + 1)).join(",")}]`;
  return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${canonicalStringify(v[k], depth + 1)}`).join(",")}}`;
}

const SECRET_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._\-+/=]{8,}/gi, "Bearer <redacted>"],
  // key=value / "key": "value" / key: value, incl. pubsub/approval/connect secrets
  [/\b(access_token|refresh_token|client_secret|id_token|api[_-]?key|password|passwd|authorization|pubsub_secret|approval_bearer_token|mcp_bearer_token|dashboard_bearer_token|oauth_operator_token|token_encryption_key|signing_secret|webhook_secret|secret|token|state|code)\b\s*["']?\s*[:=]\s*["']?[^\s"',}]+/gi, "$1=<redacted>"],
  // secrets riding in URLs: ?token=... &state=... ?code=... (OAuth code/state, pubsub token)
  [/([?&](?:token|state|code|secret|api[_-]?key|access_token|refresh_token)=)[^&#\s"']+/gi, "$1<redacted>"],
  [/ya29\.[A-Za-z0-9._\-]+/g, "<redacted>"],
  [/1\/\/[A-Za-z0-9._\-]{10,}/g, "<redacted>"],
  [/GOCSPX-[A-Za-z0-9._\-]+/g, "<redacted>"],
  [/AIza[A-Za-z0-9._\-]{10,}/g, "<redacted>"],
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, "<redacted>"], // GitHub tokens
  [/\bsk-[A-Za-z0-9_-]{16,}\b/g, "<redacted>"], // generic API keys
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "<redacted>"],
  [/\bogb(?:at|rt|ac)_[A-Za-z0-9_-]{8,}\b/g, "<redacted>"],
  [/\bogb1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "<redacted>"],
];
export function redactSecrets(s) {
  let out = String(s ?? "");
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

// --- Resource-name validation (blocks path traversal / endpoint injection into
// Google URLs via caller-supplied account/location/review identifiers). ---
const ID = "[A-Za-z0-9][A-Za-z0-9._-]{0,127}";
export const isClientId = s => typeof s === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/.test(s);
export const isAccountName = s => typeof s === "string" && new RegExp(`^accounts/${ID}$`).test(s);
export const isLocationName = s => typeof s === "string" && new RegExp(`^locations/${ID}$`).test(s);
export const isAccountLocation = s =>
  typeof s === "string" && new RegExp(`^accounts/${ID}/locations/${ID}$`).test(s);
export const isReviewId = s => typeof s === "string" && new RegExp(`^${ID}$`).test(s);
export const isPostName = s =>
  typeof s === "string" && new RegExp(`^accounts/${ID}/locations/${ID}/localPosts/${ID}$`).test(s);
export const isMediaName = s =>
  typeof s === "string" && new RegExp(`^accounts/${ID}/locations/${ID}/media/${ID}$`).test(s);
export const isPubsubTopic = s =>
  typeof s === "string" && /^projects\/[a-z][a-z0-9-]{4,61}\/topics\/[A-Za-z][A-Za-z0-9._~%+-]{2,254}$/.test(s);

// --- Public https URL check for media/post links Google will fetch (SSRF guard).
function isPrivateIpv4(host) {
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if ([m[1], m[2], m[3], m[4]].some(x => Number(x) > 255)) return true; // malformed literal
  return a === 0 || a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || // special-use / benchmarking
    (a === 192 && b === 0 && c === 2) || (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) || // TEST-NETs
    a >= 224; // multicast/reserved
}
function isPrivateIpv6(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (!h.includes(":")) return false;
  if (h === "::1" || h === "::") return true;
  if (/^fe[89ab]/.test(h) || /^f[cd]/.test(h) || /^ff/.test(h)) return true; // link-local/ULA/multicast
  const mapped = h.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIpv4(mapped[1]);
  // URL parsers normalize ::ffff:127.0.0.1 to hex form ::ffff:7f00:1 — decode it.
  const hex = h.match(/::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex) { const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return isPrivateIpv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
  return false;
}
export function isPublicHttpsUrl(value) {
  if (typeof value !== "string" || value.length > 2048 || /\s/.test(value)) return false;
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password) return false;
  if (u.port && u.port !== "443") return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, ""); // root dot must not bypass suffix checks
  if (!host || host === "localhost" || host.endsWith(".localhost") ||
      host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa")) return false;
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return false;
  // Public FQDN or public IP literal only; bare intranet names are not public.
  if (!host.includes(".") && !host.includes(":")) return false;
  return true;
}

// --- In-isolate rate limiter. Best-effort only (Workers isolates are ephemeral
// and per-colo); pair with a Cloudflare WAF rate-limiting rule in production. ---
export function createRateLimiter({ limit, windowMs }) {
  const hits = new Map();
  return {
    exceeded(key, now = Date.now()) {
      return (hits.get(String(key || "unknown")) || []).filter(t => now - t < windowMs).length >= limit;
    },
    record(key, now = Date.now()) { this.check(key, now); },
    retryAfterMs(key, now = Date.now()) {
      const arr = (hits.get(String(key || "unknown")) || []).filter(t => now - t < windowMs);
      return arr.length >= limit ? Math.max(1, arr[0] + windowMs - now) : 0;
    },
    check(key, now = Date.now()) {
      const k = String(key || "unknown");
      let arr = (hits.get(k) || []).filter(t => now - t < windowMs);
      if (arr.length >= limit) { hits.set(k, arr); return false; }
      arr.push(now); hits.set(k, arr);
      if (hits.size > 10000) { // bound memory under IP-spray: drop expired, then oldest
        for (const [kk, vv] of hits) if (!vv.some(t => now - t < windowMs)) hits.delete(kk);
        while (hits.size > 10000) hits.delete(hits.keys().next().value);
      }
      return true;
    },
  };
}

// --- HMAC-signed, expiring state (OAuth connect links). Key is derived by the
// caller (HKDF subkey) so the raw encryption key is never reused directly. ---
const b64url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), c => c.charCodeAt(0));
async function hmacKey(raw) {
  return crypto.subtle.importKey("raw", raw, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
export async function signState(rawKey, obj) {
  const payload = b64url(new TextEncoder().encode(JSON.stringify(obj)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(rawKey), new TextEncoder().encode(payload));
  return `${payload}.${b64url(new Uint8Array(sig))}`;
}
export async function verifyState(rawKey, token, now = Date.now()) {
  if (typeof token !== "string" || token.length > 4096) return null;
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  let ok = false;
  try {
    ok = await crypto.subtle.verify("HMAC", await hmacKey(rawKey), unb64url(sig), new TextEncoder().encode(payload));
  } catch { return null; }
  if (!ok) return null;
  let obj;
  try { obj = JSON.parse(new TextDecoder().decode(unb64url(payload))); } catch { return null; }
  if (!obj || typeof obj !== "object" || !Number.isFinite(obj.exp) || obj.exp <= now) return null;
  return obj;
}
// Deep-scan a caller payload for URL-bearing values. Nested offer/event/
// attribute/location fields must not smuggle javascript:/data:/http:/private
// URLs past the top-level checks. Returns offending paths (empty = clean).
const URL_KEY = /(url|uri|link|href|website|source)$/i;
export function findUnsafeUrls(value, path = "", depth = 0, out = []) {
  if (depth > 12 || out.length > 20) return out;
  if (typeof value === "string") {
    const v = value.trim();
    const looksUrl = /^[a-z][a-z0-9+.-]*:/i.test(v) || /^www\./i.test(v) || v.startsWith("//");
    const keyIsUrl = URL_KEY.test(path.split(".").pop() || "");
    if ((looksUrl || keyIsUrl) && v && !isPublicHttpsUrl(v)) out.push(path || "(root)");
    return out;
  }
  if (Array.isArray(value)) { value.forEach((x, i) => findUnsafeUrls(x, `${path}[${i}]`, depth + 1, out)); return out; }
  if (value && typeof value === "object")
    for (const [k, x] of Object.entries(value)) findUnsafeUrls(x, path ? `${path}.${k}` : k, depth + 1, out);
  return out;
}
export const clampInt = (v, def, min, max) => {
  const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
};

// --- Dashboard session cookie + CSRF/origin (P0 read-only dashboard) --------
// Session value itself is HMAC-signed by the caller (signState/verifyState);
// these helpers only parse/build the cookie and check request provenance.
export function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.get("cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) { const k = part.slice(0, i).trim();
      if (k && !(k in out)) { try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { out[k] = part.slice(i + 1).trim(); } } }
  }
  return out;
}
export const sessionCookie = (name, value, maxAgeSeconds) =>
  `${name}=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}`;
export const clearCookie = name => sessionCookie(name, "", 0);
/** Mutating dashboard calls: custom header (forces CORS preflight cross-site,
 *  which we never approve) + exact same Origin. Browsers always send Origin
 *  on POST fetch; a missing/mismatched Origin fails closed. */
export function csrfOriginOk(req) {
  if (req.headers.get("x-opengbiz-csrf") !== "1") return false;
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(req.url).origin; } catch { return false; }
}

// --- Connection epoch (M5) ---------------------------------------------------
// Per-client counter bumped on every disconnect and every (re)connect.
// Approvals/proposals are stamped with the epoch at mint time and may only
// execute while it still equals the client's current epoch, so nothing minted
// under a previous Google connection survives a disconnect/reconnect.
// Fail closed: a missing/corrupt epoch on either side never matches.
export function normalizeConnectionEpoch(v) {
  if (typeof v === "number")
    return Number.isSafeInteger(v) && v >= 1 ? v : null;
  if (typeof v === "string" && /^[1-9]\d*$/.test(v)) {
    const n = Number(v);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null; // null/undefined/bool/float/0/negative/junk: no epoch, no pass
}
export function connectionEpochMatches(mintedEpoch, currentEpoch) {
  const minted = normalizeConnectionEpoch(mintedEpoch);
  const current = normalizeConnectionEpoch(currentEpoch);
  return minted !== null && current !== null && minted === current;
}
export function connectionEpochStaleError(message =
  "connection changed since this was approved/proposed (client disconnected or reconnected); re-propose and re-approve under the current connection") {
  const e = new Error(message);
  e.code = "connection_epoch_stale";
  return e;
}

// --- OAuth redirect URI validation (DCR/authorize). https public FQDN any
// port, or http loopback only (RFC 8252). No fragment/userinfo/custom scheme.
export function validateRedirectUri(value) {
  if (typeof value !== "string" || !value || value.length > 2048 || /\s/.test(value)) return false;
  let u; try { u = new URL(value); } catch { return false; }
  if (u.username || u.password || u.hash) return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  if (u.protocol === "http:") return loopback;
  if (u.protocol !== "https:" || loopback) return false;
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".home.arpa") || host.endsWith(".localhost")) return false;
  if (isPrivateIpv4(host) || isPrivateIpv6(host)) return false;
  return host.includes(".") || host.includes(":");
}
export const isLoopbackRedirect = value => {
  try { const h = new URL(value).hostname.toLowerCase();
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]"; }
  catch { return false; }
};
