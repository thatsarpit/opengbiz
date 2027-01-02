// Alert recipients: who may receive review alerts, and proof they asked
// for them. Pure contract layer — no email is sent here, no token leaves
// except the one-time plaintext returned to the caller that will deliver
// the verification message through a future sender.
//
// Why verification before any alert (research:
// docs/research/2027-01-02-alert-recipients.md):
//   - An unverified address typed by an operator may belong to a stranger;
//     sending review alerts (business name, star rating) to it leaks
//     client data and creates spam complaints against the sending domain.
//   - Confirmed opt-in is the documented norm for list mail; alert mail
//     to a third party deserves the same bar.
//   - Bounces/complaints/unsubscribes must suppress permanently until a
//     human re-verifies; retrying a suppressed address burns domain
//     reputation for every other client.
//
// Token hygiene: 32 random bytes, base64url, only its SHA-256 hash is
// stored, single-use, 24h expiry (our policy choice), attempt-capped, resend rotates (the old
// token dies). Comparison is constant-time over the hashes. Canonical
// scope is the client_id exactly (per-location routing/consent live in
// alert-sender.mjs; verification proves mailbox control for that client),
// so a token minted for one client cannot verify a recipient for another.
// Resend caps are PER RECORD: a global per-email verification-send cap at
// the endpoint/DB layer is still required before any sender ships, or
// creating one address under many scopes multiplies verification mail.
import { sha256Hex } from "./oauth.mjs";
import { timingSafeEqualStr, normalizeConnectionEpoch,
  connectionEpochMatches } from "./security.mjs";
import { planAlertDelivery, deliverySummary } from "./alert-delivery.mjs";

export const RECIPIENT_STATUSES = ["pending", "verified", "suppressed"];
export const SUPPRESSION_REASONS = ["hard_bounce", "invalid", "complaint",
  "unsubscribe", "soft_exhausted", "manual"];
// Address-level suppressions: properties of the mailbox/sending domain,
// enforced across every scope. Manual/soft_exhausted stay per-scope.
export const GLOBAL_SUPPRESSION_REASONS = ["hard_bounce", "invalid",
  "complaint", "unsubscribe"];
export const VERIFY_TOKEN_TTL_HOURS = 24; // our policy; OWASP requires time-limited, no fixed lifetime
export const VERIFY_MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MINUTES = 10;
export const RESEND_MAX_PER_DAY = 3;
const HOUR = 3600e3;

const parseMs = v => {
  const ms = typeof v === "number" ? v : Date.parse(v ?? "");
  return Number.isFinite(ms) ? ms : null;
};
const iso = ms => new Date(ms).toISOString();

/** Strict, boring email normalisation. Returns null on anything we would
 *  not want to store or send to: whitespace/control/bidi, missing or
 *  multiple @, empty local/domain, domain without a dot, over-long parts.
 *  Plus-addressing and role inboxes (info@) are allowed: a café owner
 *  legitimately alerts info@. Case is folded — the mailbox is the same. */
export function normalizeEmail(input) {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  if (!email || email.length > 254) return null;
  if (/[\s<>()[\]\\,;:"\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || local.length > 64 || local.startsWith(".") || local.endsWith(".") ||
      local.includes("..") || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local)) return null;
  if (!domain || domain.length > 253 || !domain.includes(".") ||
      !/^[a-z0-9.-]+$/.test(domain)) return null;
  for (const label of domain.split("."))
    if (!label || label.length > 63 || label.startsWith("-") || label.endsWith("-"))
      return null;
  const tld = domain.split(".").pop();
  if (!/^[a-z]{2,}$/.test(tld)) return null;
  return email;
}

/** Dashboard-safe rendering: first character + domain, never the full
 *  address in aggregate/report surfaces. */
export function maskEmail(email) {
  const norm = normalizeEmail(email);
  if (!norm) return null;
  const [local, domain] = norm.split("@");
  return `${local.length > 1 ? local[0] : ""}***@${domain}`;
}

// Domain-separated: a verification-token hash can never be replayed as
// another token type's hash, even if the same plaintext were reused.
const tokenHash = token => sha256Hex(`alert-recipient-verify:v1:${token}`);

function mintToken() {
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}


const validScope = s => typeof s === "string" && s.length >= 1 && s.length <= 200 &&
  !/[\u0000-\u001f\u007f]/.test(s);

// Suppression with a missing/unknown reason fails safest: treated as
// address-level (global), never as a harmless per-scope manual stop.
const isGlobalSuppression = r => r?.status === "suppressed" &&
  (GLOBAL_SUPPRESSION_REASONS.includes(r.suppression_reason) ||
   !SUPPRESSION_REASONS.includes(r.suppression_reason));
const suppressionLabel = r =>
  SUPPRESSION_REASONS.includes(r?.suppression_reason)
    ? r.suppression_reason : "unknown";

/**
 * Create a pending recipient + one-time verification token. The caller
 * delivers `token` to the address (future sender) and stores only
 * `record` — the plaintext token is never in the record.
 */
export async function createRecipient({ email, scope, epoch = null, existing = null, now = Date.now() } = {}) {
  const norm = normalizeEmail(email);
  const nowMs = parseMs(now);
  if (!norm) return { ok: false, error: "invalid_email" };
  if (!validScope(scope)) return { ok: false, error: "invalid_scope" };
  if (nowMs === null) return { ok: false, error: "invalid_now" };
  // A supplied-but-invalid epoch must not silently downgrade to unbound.
  if (epoch !== null && epoch !== undefined &&
      normalizeConnectionEpoch(epoch) === null)
    return { ok: false, error: "invalid_epoch" };
  // When the caller supplies existing records, suppression/existence is
  // enforced here, not left to a separate check they might forget.
  if (existing !== null && !Array.isArray(existing))
    return { ok: false, error: "existing_must_be_array" };
  if (existing !== null) {
    const gate = canCreateRecipient(existing, { email: norm, scope });
    if (!gate.ok) return gate;
  }
  const token = mintToken();
  return {
    ok: true,
    token,
    record: {
      email: norm, scope, epoch: normalizeConnectionEpoch(epoch),
      status: "pending",
      token_hash: await tokenHash(token),
      token_expires_at: iso(nowMs + VERIFY_TOKEN_TTL_HOURS * HOUR),
      verify_attempts: 0,
      resends_today: 0, last_sent_at: iso(nowMs), resend_window_start: iso(nowMs),
      created_at: iso(nowMs), verified_at: null,
      suppression_reason: null, suppressed_at: null,
    },
  };
}

/**
 * Verify a pending recipient. Single-use: success (or attempt-cap
 * exhaustion) destroys the token. Suppressed/verified records cannot be
 * re-verified with an old token. Returns a NEW record; input untouched.
 */
export async function verifyRecipient(record, token, { now = Date.now(), epoch = null, scope = null } = {}) {
  const nowMs = parseMs(now);
  if (!record || typeof record !== "object" || nowMs === null)
    return { ok: false, error: "invalid_record", record: record ?? null };
  if (record.status === "suppressed")
    return { ok: false, error: "suppressed", record };
  if (record.status === "verified")
    return { ok: false, error: "already_verified", record };
  if (record.status !== "pending" || typeof record.token_hash !== "string" ||
      !record.token_hash)
    return { ok: false, error: "no_pending_token", record };
  const expiresMs = parseMs(record.token_expires_at);
  if (expiresMs === null || nowMs > expiresMs)
    return { ok: false, error: "token_expired",
      record: { ...record, token_hash: null, token_expires_at: null } };
  const attempts = record.verify_attempts;
  if (!Number.isInteger(attempts) || attempts < 0)
    return { ok: false, error: "too_many_attempts",
      record: { ...record, token_hash: null, token_expires_at: null } };
  if (attempts >= VERIFY_MAX_ATTEMPTS)
    return { ok: false, error: "too_many_attempts",
      record: { ...record, token_hash: null, token_expires_at: null } };
  const candidate = typeof token === "string" && token.length <= 200
    ? await tokenHash(token) : "";
  if (!(candidate && timingSafeEqualStr(candidate, record.token_hash))) {
    const nextAttempts = attempts + 1;
    const exhausted = nextAttempts >= VERIFY_MAX_ATTEMPTS;
    return { ok: false, error: exhausted ? "too_many_attempts" : "token_mismatch",
      record: { ...record, verify_attempts: nextAttempts,
        ...(exhausted ? { token_hash: null, token_expires_at: null } : {}) } };
  }
  // Scope/epoch checked only AFTER the token matches, and a mismatch
  // never destroys the token: otherwise anyone who can address the
  // record could kill a legitimate pending token without knowing it.
  // (Endpoint must still return one generic error — status errors above
  // are an enumeration oracle if surfaced verbatim.)
  if (scope !== null && record.scope !== scope)
    return { ok: false, error: "scope_mismatch", record };
  if (record.epoch != null && !connectionEpochMatches(record.epoch, epoch))
    return { ok: false, error: "epoch_stale", record };
  return { ok: true, record: { ...record, status: "verified",
    token_hash: null, token_expires_at: null, verify_attempts: 0,
    verified_at: iso(nowMs) } };
}

/**
 * Re-issue a verification token for a pending recipient. Rotates: the
 * previous token stops working immediately. Cooldown + daily cap stop a
 * resend button becoming a mail-bomb against a stranger's inbox.
 */
export async function resendVerification(record, { now = Date.now(), epoch = null } = {}) {
  const nowMs = parseMs(now);
  if (!record || typeof record !== "object" || nowMs === null)
    return { ok: false, error: "invalid_record" };
  if (record.status === "suppressed") return { ok: false, error: "suppressed" };
  if (record.status === "verified") return { ok: false, error: "already_verified" };
  if (record.status !== "pending") return { ok: false, error: "not_pending" };
  if (record.epoch != null && !connectionEpochMatches(record.epoch, epoch))
    return { ok: false, error: "epoch_stale" };
  // Corrupt resend state fails closed instead of resetting the caps.
  if ((record.last_sent_at != null && parseMs(record.last_sent_at) === null) ||
      (record.resends_today != null &&
        (!Number.isInteger(record.resends_today) || record.resends_today < 0)) ||
      (Number.isInteger(record.resends_today) && record.resends_today > 0 &&
        parseMs(record.resend_window_start) === null))
    return { ok: false, error: "resend_state_invalid" };
  const lastMs = parseMs(record.last_sent_at);
  if (lastMs !== null && nowMs - lastMs < RESEND_COOLDOWN_MINUTES * 60e3)
    return { ok: false, error: "resend_cooldown",
      retry_after: iso(lastMs + RESEND_COOLDOWN_MINUTES * 60e3) };
  const windowMs = parseMs(record.resend_window_start);
  const inWindow = windowMs !== null && nowMs - windowMs < 24 * HOUR;
  const sent = inWindow && Number.isInteger(record.resends_today)
    ? record.resends_today : 0;
  if (sent >= RESEND_MAX_PER_DAY)
    return { ok: false, error: "resend_daily_cap",
      retry_after: iso((windowMs ?? nowMs) + 24 * HOUR) };
  const token = mintToken();
  return { ok: true, token, record: { ...record,
    token_hash: await tokenHash(token),
    token_expires_at: iso(nowMs + VERIFY_TOKEN_TTL_HOURS * HOUR),
    verify_attempts: 0, last_sent_at: iso(nowMs),
    resend_window_start: inWindow ? record.resend_window_start : iso(nowMs),
    resends_today: sent + 1 } };
}

/** Suppress a recipient (bounce/complaint/unsubscribe/manual). Terminal
 *  for sending; only a fresh create+verify cycle by a human revives an
 *  address, and that is a deliberate new record, not an un-suppress. */
export function suppressRecipient(record, reason, { now = Date.now() } = {}) {
  const nowMs = parseMs(now);
  if (!record || typeof record !== "object" || nowMs === null)
    return { ok: false, error: "invalid_record" };
  if (!SUPPRESSION_REASONS.includes(reason))
    return { ok: false, error: "invalid_reason" };
  if (record.status === "suppressed") {
    // Escalation wins: manual -> complaint must upgrade to global
    // suppression, not be swallowed by the already-suppressed record.
    const upgrade = (GLOBAL_SUPPRESSION_REASONS.includes(reason) &&
        !isGlobalSuppression(record)) ||
      !SUPPRESSION_REASONS.includes(record.suppression_reason);
    if (!upgrade) return { ok: true, record };
    return { ok: true, record: { ...record, token_hash: null,
      token_expires_at: null, suppression_reason: reason,
      suppressed_at: iso(nowMs) } };
  }
  return { ok: true, record: { ...record, status: "suppressed",
    token_hash: null, token_expires_at: null,
    suppression_reason: reason, suppressed_at: iso(nowMs) } };
}

/**
 * The only list a sender may use: verified, not suppressed, in scope,
 * de-duplicated by email. Pending addresses are named in `excluded` with
 * reasons so the dashboard can explain silence instead of hiding it.
 * Emails are returned in full here (sender needs them) — aggregate
 * surfaces must use recipientSummary/maskEmail instead.
 */
export function eligibleRecipients(records = [], { scope, epoch = null, now = Date.now() } = {}) {
  const nowMs = parseMs(now) ?? Date.now();
  const note = "Only verified, unsuppressed recipients in the named scope " +
    "may receive alerts. WhatsApp is not an alert channel in OpenGBiz.";
  // Scope is required: omitting it must never return every client's
  // recipients to a sender.
  if (!validScope(scope))
    return { eligible: [], excluded: [{ email: null, reason: "scope_required" }], note };
  const rows = Array.isArray(records) ? records : [];
  // Address-level suppression wins across scopes and record order.
  const globalSuppressed = new Map();
  for (const r of rows) {
    const email = normalizeEmail(r?.email);
    if (email && isGlobalSuppression(r))
      globalSuppressed.set(email, suppressionLabel(r));
  }
  const eligible = [], excluded = [], seen = new Map();
  let wrongScope = 0;
  for (const r of rows) {
    const email = normalizeEmail(r?.email);
    if (!email) { excluded.push({ email: null, reason: "invalid_email" }); continue; }
    if (r.scope !== scope) { wrongScope += 1; continue; }
    // Safest status wins among duplicates, regardless of order: a
    // suppressed copy anywhere in scope removes eligibility.
    const rank = r.status === "suppressed" ? 0 : r.status === "verified" ? 2 : 1;
    if (!seen.has(email) || rank < seen.get(email).rank)
      seen.set(email, { rank, record: r });
  }
  for (const [email, { record: r }] of seen) {
    if (globalSuppressed.has(email))
      excluded.push({ email: maskEmail(email),
        reason: `suppressed_${globalSuppressed.get(email)}` });
    else if (r.status === "suppressed")
      excluded.push({ email: maskEmail(email),
        reason: `suppressed_${suppressionLabel(r)}` });
    else if (r.status !== "verified")
      excluded.push({ email: maskEmail(email), reason: "not_verified" });
    // Corrupt/stale verified records fail closed, matching the draft
    // migration CHECKs: suppression_reason set, missing/future
    // verified_at, or epoch mismatch (disconnect) all exclude.
    else if (r.suppression_reason != null)
      excluded.push({ email: maskEmail(email), reason: "verified_record_suppressed" });
    else if (parseMs(r.verified_at) === null || parseMs(r.verified_at) > nowMs)
      excluded.push({ email: maskEmail(email), reason: "verified_at_missing_or_future" });
    else if (r.epoch != null && !connectionEpochMatches(r.epoch, epoch))
      excluded.push({ email: maskEmail(email), reason: "epoch_stale" });
    else eligible.push(email);
  }
  // Count only: naming other clients' recipient domains leaks across scopes.
  if (wrongScope) excluded.push({ email: null, reason: "wrong_scope", count: wrongScope });
  return { eligible, excluded, note };
}

/** Aggregate, PII-light summary for dashboard/report surfaces. */
export function recipientSummary(records = []) {
  const counts = { pending: 0, verified: 0, suppressed: 0, invalid: 0 };
  const masked = [];
  for (const r of Array.isArray(records) ? records : []) {
    const email = normalizeEmail(r?.email);
    if (!email || !RECIPIENT_STATUSES.includes(r?.status)) { counts.invalid += 1; continue; }
    counts[r.status] += 1;
    masked.push({ email: maskEmail(email), status: r.status });
  }
  return { counts, recipients: masked.slice(0, 50),
    truncated: masked.length > 50,
    note: "No alert is sent yet: recipients must verify before a sender " +
      "may use them, and the sender itself is not live." };
}

/**
 * Sender prerequisites, honestly labelled: SPF/DKIM/DMARC and provider
 * choice are operator-attested booleans here — this function cannot see
 * DNS and must not pretend it checked. It exists so "ready to send" is a
 * named checklist with blockers, not a vibe.
 */
export function senderReadiness({ spf = false, dkim = false, dmarc = false,
  dedicated_subdomain = false, unsubscribe = false, alignment = false,
  bounce_webhooks = false,
  provider = null, records = [], scope } = {}) {
  const blockers = [];
  if (spf !== true) blockers.push("spf_not_attested");
  if (dkim !== true) blockers.push("dkim_not_attested");
  if (dmarc !== true) blockers.push("dmarc_not_attested");
  if (dedicated_subdomain !== true) blockers.push("dedicated_subdomain_not_attested");
  if (unsubscribe !== true) blockers.push("unsubscribe_not_attested");
  if (alignment !== true) blockers.push("alignment_not_attested");
  if (bounce_webhooks !== true) blockers.push("bounce_webhooks_not_attested");
  if (!validScope(scope)) blockers.push("scope_required");
  if (typeof provider !== "string" || !provider.trim() ||
      provider.trim().toLowerCase().includes("whatsapp"))
    blockers.push("no_email_provider");
  const { eligible } = eligibleRecipients(records, { scope });
  if (!eligible.length) blockers.push("no_verified_recipients");
  return { ready: blockers.length === 0, blockers,
    verified_recipients: eligible.length,
    attested_not_checked: ["spf", "dkim", "dmarc", "dedicated_subdomain",
      "unsubscribe", "alignment", "bounce_webhooks"],
    note: "DNS authentication is operator-attested in this check, not " +
      "verified live. A sender must verify DNS before first send. " +
      "This checklist does not replace senderGate() in alert-sender.mjs; " +
      "both must pass, plus spam-rate/unsubscribe mechanics this check " +
      "does not measure." };
}

/**
 * May a new recipient be created for this address in this scope?
 * Suppression wins over re-add: a hard-bounced/complained/unsubscribed
 * address must not silently return via a fresh create+verify cycle.
 * (Complaint/unsubscribe revival is the recipient's own fresh opt-in,
 * handled by a human — never an operator re-adding the address.)
 */
export function canCreateRecipient(records = [], { email, scope } = {}) {
  if (!Array.isArray(records)) return { ok: false, error: "records_must_be_array" };
  const norm = normalizeEmail(email);
  if (!norm) return { ok: false, error: "invalid_email" };
  if (!validScope(scope)) return { ok: false, error: "invalid_scope" };
  for (const r of records) {
    if (normalizeEmail(r?.email) !== norm) continue;
    // Address-level suppression (incl. unknown reason) blocks every scope.
    if (isGlobalSuppression(r))
      return { ok: false, error: "suppressed", reason: suppressionLabel(r) };
    if (r.scope !== scope) continue;
    if (r.status === "suppressed")
      return { ok: false, error: "suppressed", reason: suppressionLabel(r) };
    return { ok: false, error: "already_exists", status: r.status };
  }
  return { ok: true };
}

/**
 * Per-recipient delivery plans. The planner's alerted state and instant
 * cap are per-recipient by construction here: one recipient's commit can
 * never suppress another's alert, and a newly verified recipient starts
 * from their own (empty) state instead of inheriting someone else's.
 * `statesByEmail` / `sentTodayByEmail` are keyed by normalised email.
 * Serious allegations bypass caps in the planner — they never bypass
 * verification or suppression, because ineligible recipients get no plan.
 */
export function planForEligibleRecipients(reviews = [], records = [], {
  scope, epoch = null, statesByEmail = {}, sentTodayByEmail = {}, ...planOpts
} = {}) {
  const { eligible, excluded } = eligibleRecipients(records,
    { scope, epoch, now: planOpts.now });
  const verifiedAt = new Map();
  for (const r of Array.isArray(records) ? records : [])
    if (r?.scope === scope && r?.status === "verified")
      verifiedAt.set(normalizeEmail(r.email), parseMs(r.verified_at));
  const plans = eligible.map(email => {
    // No backlog blast: reviews created at/before verification are
    // seeded for this recipient, never alerted.
    const seed = verifiedAt.get(email);
    const seedBeforeMs = Math.max(planOpts.seedBeforeMs ?? 0, seed ?? 0) || null;
    return {
      // Sender-facing identity is the full address (masked copies can
      // collide); aggregate surfaces must use email_masked only.
      email, email_masked: maskEmail(email),
      plan: deliverySummary(planAlertDelivery(reviews, { ...planOpts,
        seedBeforeMs,
        alertedState: statesByEmail?.[email] ?? {},
        sentToday: sentTodayByEmail?.[email] ?? 0 })),
    };
  });
  return { plans, excluded, eligible_count: eligible.length,
    note: "Preview only — alert-sender.mjs planAlertDeliveries is the " +
      "canonical sender planner. No alert is sent yet, and " +
      "unverified/suppressed recipients receive no plan at any tier." };
}
