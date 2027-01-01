// Composite rate limiting: per-IP AND per-principal AND per-tenant.
//
// Why composite: IP-only limits punish NATs (offices, carriers, cafés — our
// exact customers) and do nothing against a stolen API key used from many
// IPs. Principal-only limits do nothing against credential stuffing. Every
// sensitive lane therefore checks several dimensions and the request must
// pass all of them; a rejection records nothing, so one hot dimension does
// not burn the others' budgets.
//
// Principal keys must be stable IDs (user id, tenant id, token id, OAuth
// client id, hashed email) — NEVER a raw secret/token. hashPrincipal() is
// provided for identifiers that should not sit in memory/logs verbatim.
//
// Enforcement layers, in order:
//   1. Cloudflare WAF rate-limiting rules (edge, hard, cross-colo) — config,
//      see docs/architecture.md. This is the real DDoS/stuffing wall.
//   2. Cloudflare Workers Rate Limiting binding (RL bindings, per-colo,
//      eventually consistent) — bindingGate() below, opt-in per lane.
//   3. This in-isolate limiter — always on, zero config, best-effort.
// Layers 2+3 failing open on infra error is deliberate for read lanes and
// deliberate fail-closed for auth lanes (policy.failMode).

export const RATE_POLICIES = Object.freeze({
  // lane: [limit, windowMs, dimensions, failMode]
  auth_fail:      { limit: 30,  windowMs: 10 * 60e3, dims: ["ip", "principal"], failMode: "closed" },
  login:          { limit: 10,  windowMs: 10 * 60e3, dims: ["ip", "principal"], failMode: "closed" },
  magic_link:     { limit: 5,   windowMs: 60 * 60e3, dims: ["ip", "principal"], failMode: "closed" },
  signup:         { limit: 5,   windowMs: 60 * 60e3, dims: ["ip"],              failMode: "closed" },
  oauth_register: { limit: 10,  windowMs: 60 * 60e3, dims: ["ip"],              failMode: "closed" },
  oauth_authorize:{ limit: 30,  windowMs: 60e3,      dims: ["ip", "principal"], failMode: "closed" },
  oauth_token:    { limit: 60,  windowMs: 60e3,      dims: ["ip", "principal"], failMode: "closed" },
  mcp_read:       { limit: 300, windowMs: 60e3,      dims: ["ip", "principal", "tenant"], failMode: "open" },
  mcp_write:      { limit: 60,  windowMs: 60e3,      dims: ["principal", "tenant"],       failMode: "closed" },
  approvals:      { limit: 30,  windowMs: 60e3,      dims: ["ip", "principal", "tenant"], failMode: "closed" },
  proposals:      { limit: 60,  windowMs: 60e3,      dims: ["ip", "principal", "tenant"], failMode: "closed" },
  connect:        { limit: 30,  windowMs: 60e3,      dims: ["ip", "tenant"],    failMode: "closed" },
  pubsub:         { limit: 120, windowMs: 60e3,      dims: ["ip"],              failMode: "open" },
  webhook:        { limit: 120, windowMs: 60e3,      dims: ["ip", "principal"], failMode: "open" },
  tenant_read:    { limit: 300, windowMs: 60e3,      dims: ["ip", "principal", "tenant"], failMode: "open" },
  tenant_decide:  { limit: 30,  windowMs: 60e3,      dims: ["ip", "principal", "tenant"], failMode: "closed" },
  checkout:       { limit: 10,  windowMs: 10 * 60e3, dims: ["ip", "tenant"],    failMode: "closed" },
  public_page:    { limit: 600, windowMs: 60e3,      dims: ["ip"],              failMode: "open" },
});

/** Rate-limit key for an IP: IPv6 truncated to /64 (one household/customer
 *  allocation — exact-address keying gives a /64 effectively unlimited
 *  identities). IPv4 exact; unknown stays "unknown". */
export function ipKey(ip) {
  const v = String(ip || "unknown").trim().toLowerCase();
  if (!v.includes(":")) return v || "unknown";
  const [head, tail] = v.split("::");
  const headParts = head ? head.split(":").filter(Boolean) : [];
  const tailParts = tail ? tail.split(":").filter(Boolean) : [];
  const full = [...headParts, ...Array(Math.max(0, 8 - headParts.length - tailParts.length)).fill("0"), ...tailParts];
  return full.slice(0, 4).map(x => x.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** Non-reversible short tag for an identifier (email, token id). Not a
 *  security boundary — just keeps raw identifiers out of limiter keys/logs. */
export async function hashPrincipal(value) {
  const data = new TextEncoder().encode(String(value ?? "").trim().toLowerCase());
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].slice(0, 12)
    .map(b => b.toString(16).padStart(2, "0")).join("");
}

/** Sliding-window limiter over multiple keys. check(keys) is all-or-nothing:
 *  if any key is over budget nothing is recorded for any key. */
export function createCompositeLimiter({ limit, windowMs, maxKeys = 10000 }) {
  const hits = new Map();
  const live = (k, now) => (hits.get(k) || []).filter(t => now - t < windowMs);
  function prune(now) {
    if (hits.size <= maxKeys) return;
    for (const [k, v] of hits) if (!v.some(t => now - t < windowMs)) hits.delete(k);
    while (hits.size > maxKeys) hits.delete(hits.keys().next().value);
  }
  return {
    limit, windowMs,
    /** -> { ok, retryAfterMs, exceededKey } */
    check(keys, now = Date.now()) {
      const ks = [...new Set((Array.isArray(keys) ? keys : [keys])
        .map(k => String(k || "unknown")))];
      for (const k of ks) {
        const arr = live(k, now);
        hits.set(k, arr);
        if (arr.length >= limit)
          return { ok: false, exceededKey: k, retryAfterMs: Math.max(1, arr[0] + windowMs - now) };
      }
      for (const k of ks) hits.get(k).push(now);
      prune(now);
      return { ok: true, retryAfterMs: 0, exceededKey: null };
    },
    exceeded(keys, now = Date.now()) {
      return (Array.isArray(keys) ? keys : [keys])
        .some(k => live(String(k || "unknown"), now).length >= limit);
    },
    retryAfterMs(keys, now = Date.now()) {
      let worst = 0;
      for (const k of (Array.isArray(keys) ? keys : [keys])) {
        const arr = live(String(k || "unknown"), now);
        if (arr.length >= limit) worst = Math.max(worst, arr[0] + windowMs - now);
      }
      return worst;
    },
  };
}

/** Build dimension keys for a lane from whatever identity is known.
 *  Unknown dimensions are skipped pre-auth (IP still applies); post-auth
 *  callers must pass principal+tenant so a stolen key is capped globally. */
export function dimensionKeys(lane, { ip, principal, tenant } = {}) {
  const policy = RATE_POLICIES[lane];
  if (!policy) throw new Error(`unknown rate lane: ${lane}`);
  const values = { ip, principal, tenant };
  return policy.dims
    .filter(d => values[d] !== undefined && values[d] !== null && values[d] !== "")
    .map(d => `${lane}:${d}:${values[d]}`);
}

/** Optional Cloudflare Workers Rate Limiting binding gate.
 *  env[bindingName] = { limit({key}) -> {success} }. Absent binding = layer
 *  not configured, returns ok (in-isolate limiter still applies). Binding
 *  errors follow the lane failMode. */
export async function bindingGate(env, bindingName, lane, key) {
  const binding = env?.[bindingName];
  if (!binding || typeof binding.limit !== "function") return { ok: true, configured: false };
  try {
    const { success } = await binding.limit({ key: String(key || "unknown") });
    return { ok: !!success, configured: true };
  } catch {
    return { ok: RATE_POLICIES[lane]?.failMode !== "closed", configured: true, error: true };
  }
}

export const retryAfterSeconds = retryAfterMs =>
  Math.max(1, Math.ceil((retryAfterMs || 0) / 1000));
