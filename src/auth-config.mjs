// Better Auth merge foundation (plan: docs/better-auth-merge.md).
// GATED OFF: this module only validates configuration and maps roles. The
// better-auth dependency is NOT installed and no /api/auth route exists yet;
// adding the first runtime dependency + migrations 0012/0013 promotion is a
// reviewed change with its own deploy approval. Identity only — Google
// sign-in (openid email profile) is a separate consent from the GBP
// business.manage connect flow, and operator bearers are never tenant
// sessions. src/tenancy.mjs stays the authorization authority.

export const AUTH_ENABLED = env => env?.BETTER_AUTH_ENABLED === "true";

/**
 * Fail-closed config check. Returns {ok, errors[], config} — when not ok the
 * future auth routes must answer 503 and operator lanes stay unaffected.
 * Half-configured Google vars are an error, never a silent fallback.
 */
export function betterAuthConfig(env = {}) {
  const errors = [];
  if (!AUTH_ENABLED(env)) return { ok: false, errors: ["auth_disabled"], config: null };
  if (!env.DB) errors.push("db_binding_missing");
  const secret = String(env.BETTER_AUTH_SECRET || "");
  if (secret.length < 32) errors.push("secret_too_short");
  let url = null;
  try {
    url = new URL(String(env.BETTER_AUTH_URL || ""));
    if (url.protocol !== "https:" || url.username || url.password) errors.push("url_not_https");
  } catch { errors.push("url_invalid"); }
  const gId = String(env.GOOGLE_AUTH_CLIENT_ID || "");
  const gSecret = String(env.GOOGLE_AUTH_CLIENT_SECRET || "");
  if (!!gId !== !!gSecret) errors.push("google_auth_half_configured");
  // The GBP OAuth client must never double as the login client.
  if (gId && env.GOOGLE_CLIENT_ID && gId === env.GOOGLE_CLIENT_ID)
    errors.push("google_auth_reuses_gbp_client");
  if (errors.length) return { ok: false, errors, config: null };
  return { ok: true, errors, config: Object.freeze({
    baseURL: url.origin,
    googleEnabled: !!gId,
    emailPassword: Object.freeze({ enabled: true, minPasswordLength: 10 }),
    session: Object.freeze({ expiresInDays: 7 }),
    organization: Object.freeze({ enabled: true }),
    // Invite-only until transactional email + Turnstile gates pass.
    publicSignup: false,
    disableSignUp: true,
    allowUserToCreateOrganization: false,
    trustedOrigins: Object.freeze([url.origin]),
    rateLimitStorage: "database",
  }) };
}

// Better Auth organization roles -> tenancy roles. Mapping can only narrow:
// an unknown Better Auth role maps to viewer, never wider, and tenancy
// ROLE_PERMISSIONS remains the final word on every request.
const ROLE_MAP = Object.freeze({
  owner: "owner", admin: "admin", approver: "approver",
  member: "viewer", viewer: "viewer",
});
export const mapAuthRole = role => ROLE_MAP[role] || "viewer";

/** Operator bearers presented to a tenant/auth route: explicit 403 reason. */
export function operatorBearerRejection(env = {}, presented = "") {
  if (!presented) return null;
  for (const name of ["MCP_BEARER_TOKEN", "APPROVAL_BEARER_TOKEN",
    "DASHBOARD_BEARER_TOKEN", "OAUTH_OPERATOR_TOKEN", "CRON_BEARER_TOKEN"])
    if (env[name] && presented === env[name]) return "operator_bearer_not_tenant";
  return null;
}
