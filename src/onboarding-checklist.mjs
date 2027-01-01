// Binding onboarding checklist — pure state machine over data the caller
// already fetched. No Google/DB calls, no secrets: pass booleans for token
// presence, never token values (a stray string is treated as "set" and is
// never echoed back).
//
// Core honesty rule, same as locationCompleteness: UNKNOWN != FAIL.
//   done    — evidence in hand that the step is complete
//   pending — known not done; `next` is the concrete action
//   unknown — not fetched / not supplied; excluded from the known-progress
//             denominator, never counted as a failure
//   blocked — known hard stop (revoked client, bound-to-nothing, corrupt
//             binding, approval token not distinct from the MCP token)
// Input convention: omit a field (undefined) when it was not fetched.
// Explicit null has domain meaning only where noted: client:null = no such
// client, binding:null / allowed_resources:null = legacy unbound (migration
// 0005 semantics), location:null = fetched, none visible.
import { locationCompleteness } from "./audit-profile.mjs";

export const CHECKLIST_STEPS = [
  "connected", "location_bound", "verified",
  "completeness", "first_review_sync", "approval_token_set",
];
export const CHECKLIST_STATES = ["done", "pending", "unknown", "blocked"];

const step = (id, label, state, detail, next, warning) => ({
  id, label, state, done: state === "done",
  detail: detail || null,
  next: state === "done" ? null : (next || null),
  ...(warning ? { warning } : {}),
});

// Same matching semantics as worker.mjs resourceMatches (kept local so this
// module stays importable without the worker; worker can adopt this later).
export function bindingMatches(allowed, target) {
  if (!Array.isArray(allowed) || !target) return false;
  const al = String(target).match(/^(accounts\/[^/]+)\/(locations\/[^/]+)(?:\/|$)/);
  if (al) return allowed.includes(`${al[1]}/${al[2]}`)
    || allowed.includes(al[2]) || allowed.includes(al[1]);
  if (/^locations\/[^/]+$/.test(target))
    return allowed.includes(target) || allowed.some(x => String(x).endsWith(`/${target}`));
  if (/^accounts\/[^/]+$/.test(target))
    return allowed.includes(target) || allowed.some(x => String(x).startsWith(`${target}/`));
  return false;
}

const RESOURCE_RE = /^(accounts\/[^/\s]+|locations\/[^/\s]+|accounts\/[^/\s]+\/locations\/[^/\s]+)$/;

// Normalise every binding shape the codebase produces:
//   { mode, allowed }            — worker clientBinding()
//   { allowed_resources }        — raw gbp_clients row (array | JSON | null)
//   [...] | "[...]" | null       — allowed_resources value directly
// Returns { state: "unknown"|"legacy_unbound"|"bound"|"corrupt", allowed }
export function normalizeBinding(binding, client) {
  let raw = binding;
  if (raw === undefined && client && "allowed_resources" in client)
    raw = client.allowed_resources;
  if (raw === undefined) return { state: "unknown", allowed: null };
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    if (raw.mode === "unknown_client") return { state: "unknown", allowed: null };
    if ("allowed" in raw) raw = raw.allowed;
    else if ("allowed_resources" in raw) raw = raw.allowed_resources;
    else return { state: "unknown", allowed: null };
  }
  if (raw === null) return { state: "legacy_unbound", allowed: null };
  let v = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = undefined; } }
  if (!Array.isArray(v) || !v.every(x => typeof x === "string" && RESOURCE_RE.test(x)))
    return { state: "corrupt", allowed: null };
  return { state: "bound", allowed: [...new Set(v)] };
}

// Accept a locationCompleteness() result, a profileAudit() result (nested
// .completeness, or score+missing[]), or nothing. Returns null when there
// is no usable completeness evidence at all.
export function normalizeCompleteness(input) {
  if (!input || typeof input !== "object") return null;
  const c = input.completeness && typeof input.completeness === "object"
    ? input.completeness : input;
  const missing = Array.isArray(c.missing_fields) ? c.missing_fields.map(String)
    : Array.isArray(c.missing)
      ? c.missing.map(m => String(m?.id ?? m)).filter(Boolean) : [];
  const unknown = Array.isArray(c.unknown_fields) ? c.unknown_fields.map(String) : [];
  const score = Number.isFinite(c.score) ? c.score : null;
  const coverage = Number.isFinite(c.coverage) ? c.coverage : null;
  if (score === null && !missing.length && !unknown.length) return null;
  return { score, coverage, missing_fields: missing, unknown_fields: unknown };
}

function verifiedStep({ verified, location }) {
  const label = "Location verified on Google";
  const next = "Complete Google verification for the location (postcard/phone/video in GBP), then re-check.";
  if (verified === true) return step("verified", label, "done", "Caller-confirmed verified.");
  if (verified === false) return step("verified", label, "pending", "Caller reports not verified.", next);
  if (location === undefined)
    return step("verified", label, "unknown", "Location not fetched — verification state unknown, not a failure.",
      "Fetch the location (metadata/locationState) to judge verification.");
  if (location === null)
    return step("verified", label, "pending", "No location visible to the connected account.",
      "Check the location exists, is verified, and the connected account has Manager access.");
  const loc = location && typeof location === "object" ? location : {};
  const state = String(loc.verificationState || loc.metadata?.verificationState || "").toUpperCase();
  if (loc.verified === true || loc.locationState?.isVerified === true
    || loc.metadata?.hasVoiceOfMerchant === true || state === "VERIFIED")
    return step("verified", label, "done", "Google reports the location verified / voice of merchant.");
  if (loc.metadata?.hasPendingVerification === true || state.includes("PENDING"))
    return step("verified", label, "pending", "Verification is pending with Google.", next);
  if (loc.verified === false || loc.locationState?.isVerified === false
    || loc.metadata?.hasVoiceOfMerchant === false
    || ["UNVERIFIED", "NOT_VERIFIED", "SUSPENDED"].includes(state))
    return step("verified", label, "pending",
      state === "SUSPENDED" ? "Location appears suspended." : "Google does not report this location as verified.", next);
  return step("verified", label, "unknown",
    "Location payload carries no verification signal (not in readMask?) — unknown, not a failure.",
    "Re-fetch the location including metadata/locationState to judge verification.");
}

function syncStep(input, now, staleAfterDays) {
  const label = "First review sync";
  const next = "Run a first review read for the bound location (gbp_list_reviews) and record the result.";
  let sync = input.firstReviewSync ?? input.reviewsSync ?? input.reviewSync;
  if (sync === undefined && input.reviewsOk !== undefined) sync = input.reviewsOk;
  if (sync === undefined && input.lastReviewSyncAt !== undefined)
    sync = { ok: true, at: input.lastReviewSyncAt };
  if (sync === undefined && Array.isArray(input.reviews))
    sync = { ok: true, count: input.reviews.length };
  if (sync === undefined || sync === null)
    return step("first_review_sync", label, "unknown",
      "No review sync attempted/recorded yet — unknown, not a failure.", next);
  if (sync === true) sync = { ok: true };
  if (sync === false) sync = { ok: false };
  if (typeof sync !== "object")
    return step("first_review_sync", label, "unknown", "Unrecognised sync evidence.", next);
  const at = sync.at || sync.synced_at || sync.lastReviewSyncAt || null;
  const ok = sync.ok ?? sync.success ?? (at ? true : undefined);
  if (ok === undefined)
    return step("first_review_sync", label, "unknown", "Sync record has no outcome.", next);
  if (!ok)
    return step("first_review_sync", label, "pending",
      "Last review sync attempt failed.", `${next} Check GBP API access approval and location binding first.`);
  const t = at ? Date.parse(at) : NaN;
  const ageDays = Number.isFinite(t) ? Math.floor((now - t) / 864e5) : null;
  const bits = [];
  if (Number.isFinite(sync.count)) bits.push(`${sync.count} review(s) fetched`);
  if (at) bits.push(`at ${at}`);
  if (sync.truncated) bits.push("scan capped — counts cover fetched reviews only");
  const stale = ageDays !== null && ageDays > staleAfterDays;
  return step("first_review_sync", label, "done",
    bits.length ? `Synced: ${bits.join(", ")}.` : "Reviews readable via API.",
    null, stale ? `Last sync ${ageDays}d ago — refresh before reporting.` : undefined);
}

function approvalStep(input) {
  const label = "Approval token set (human-held, distinct from MCP token)";
  const next = "Set APPROVAL_BEARER_TOKEN as a Worker secret, distinct from MCP_BEARER_TOKEN; keep it human-held.";
  const a = input.approval;
  let configured = input.approvalTokenSet;
  let distinct = input.approvalTokenDistinct;
  if (a && typeof a === "object") {
    configured = a.configured ?? a.set ?? configured;
    distinct = a.distinct ?? a.distinctFromMcp ?? distinct;
  }
  if (typeof configured === "string") configured = configured.length > 0; // never echoed
  if (configured === undefined || configured === null)
    return step("approval_token_set", label, "unknown",
      "Approval-token configuration not supplied — unknown, not a failure. Pass a boolean, never the token.",
      "Check server config and pass approvalTokenSet: true/false.");
  if (!configured)
    return step("approval_token_set", label, "pending", "No approval token configured; writes cannot be approved.", next);
  if (distinct === false)
    return step("approval_token_set", label, "blocked",
      "Approval token is not distinct from the MCP token — approval lane is disabled server-side.", next);
  return step("approval_token_set", label, "done",
    distinct === true ? "Configured and distinct from the MCP token."
      : "Configured (distinctness not supplied).",
    null, distinct === undefined || distinct === null
      ? "Confirm it differs from MCP_BEARER_TOKEN or approvals stay disabled." : undefined);
}

/** Binding onboarding checklist state machine.
 *  @param {object} input
 *  client          {id,label,revoked,allowed_resources?} | null (no client) | omit = unknown
 *  token           optional {token_warning, app_status} — warning only, never a secret
 *  binding         clientBinding() result | allowed_resources value | omit = unknown
 *  target          "accounts/{id}/locations/{id}" to verify the binding covers it
 *  location        GBP location object | null (none visible) | omit = unknown
 *  verified        explicit boolean override for the verified step
 *  completeness    locationCompleteness()/profileAudit() result | omit (computed
 *                  from location+photosCount when location is an object)
 *  photosCount     for the computed-completeness path; null = media not fetched
 *  completenessThreshold  score needed for done (default 80)
 *  minCoverage     coverage below which completeness is unknown (default 50)
 *  firstReviewSync {ok,at,count,truncated} | boolean | omit = unknown
 *                  (aliases: reviewsSync, reviewsOk, lastReviewSyncAt, reviews[])
 *  approvalTokenSet / approvalTokenDistinct  booleans | omit = unknown
 *  now, staleAfterDays (default 14) */
export function bindingChecklist(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const threshold = Number.isFinite(input.completenessThreshold)
    ? Math.min(100, Math.max(0, input.completenessThreshold)) : 80;
  const minCoverage = Number.isFinite(input.minCoverage)
    ? Math.min(100, Math.max(0, input.minCoverage)) : 50;
  const staleAfterDays = Number.isFinite(input.staleAfterDays) && input.staleAfterDays > 0
    ? input.staleAfterDays : 14;
  const client = input.client;
  const steps = [];

  // 1. connected
  if (client === undefined)
    steps.push(step("connected", "Google account connected (OAuth consent)", "unknown",
      "Client record not supplied — unknown, not a failure.",
      "Load the client row, or mint a signed single-use link via POST /connect-link (approval bearer)."));
  else if (!client)
    steps.push(step("connected", "Google account connected (OAuth consent)", "pending",
      "No connected client record.",
      "Mint a signed single-use link via POST /connect-link (approval bearer) and send that URL; client clicks Allow."));
  else if (client.revoked)
    steps.push(step("connected", "Google account connected (OAuth consent)", "blocked",
      "Client connection was revoked/disconnected.",
      "Reconnect: mint a fresh signed single-use link via POST /connect-link (approval bearer)."));
  else
    steps.push(step("connected", "Google account connected (OAuth consent)", "done",
      `Connected${client.label ? ` as ${client.label}` : ""}.`, null,
      /reconnect_soon/.test(input.token?.token_warning || "")
        ? "Refresh token expiring soon (Testing-mode ~7d) — plan reconnect or publish/verify the Google app."
        : undefined));

  // 2. location_bound
  const binding = normalizeBinding(input.binding, client || undefined);
  const target = input.target || input.accountLocation || null;
  if (binding.state === "unknown")
    steps.push(step("location_bound", "Location bound to client (allowlist)", "unknown",
      "Binding not loaded — unknown, not a failure.",
      "Load allowed_resources for the client (migration 0005) to judge binding."));
  else if (binding.state === "corrupt")
    steps.push(step("location_bound", "Location bound to client (allowlist)", "blocked",
      "Stored allowed_resources is corrupt; targeted access fails closed.",
      "Fix it via POST /client-bindings (approval bearer) with a valid resource array."));
  else if (binding.state === "legacy_unbound")
    steps.push(step("location_bound", "Location bound to client (allowlist)", "pending",
      "Legacy unbound: no allowlist, so any target the token can reach is allowed (approval preview warns).",
      "Bind the client to its location via POST /client-bindings (approval bearer): [\"accounts/{id}/locations/{id}\"]."));
  else if (!binding.allowed.length)
    steps.push(step("location_bound", "Location bound to client (allowlist)", "blocked",
      "Bound to nothing ([]) — every targeted read/write is refused.",
      "Set the real location via POST /client-bindings (approval bearer), or keep [] as an intentional lockdown."));
  else if (target && !bindingMatches(binding.allowed, target))
    steps.push(step("location_bound", "Location bound to client (allowlist)", "blocked",
      `Bound to ${binding.allowed.join(", ")} — does not cover ${target}.`,
      "Correct the binding via POST /client-bindings (approval bearer) if this location is intended."));
  else
    steps.push(step("location_bound", "Location bound to client (allowlist)", "done",
      target ? `Bound and covers ${target}.`
        : `Bound to ${binding.allowed.length} resource(s): ${binding.allowed.join(", ")}.`,
      null,
      binding.allowed.some(x => /^accounts\/[^/]+$/.test(x))
        ? "Account-wide binding — prefer the exact accounts/{id}/locations/{id} entry."
        : (!target ? "Pass target to verify this binding covers the intended location." : undefined)));

  // 3. verified
  steps.push(verifiedStep(input));

  // 4. completeness
  let comp = normalizeCompleteness(input.completeness ?? input.audit);
  if (!comp && input.location && typeof input.location === "object")
    comp = normalizeCompleteness(locationCompleteness(input.location,
      { photosCount: input.photosCount ?? null }));
  if (!comp)
    steps.push(step("completeness", `Profile completeness ≥ ${threshold}`, "unknown",
      "Completeness not computed — unknown, not a failure.",
      "Run profile audit / locationCompleteness on the fetched location + media."));
  else if (comp.score === null || (comp.coverage !== null && comp.coverage < minCoverage))
    steps.push(step("completeness", `Profile completeness ≥ ${threshold}`, "unknown",
      `Only ${comp.coverage ?? 0}% of fields could be judged (unknown: ${comp.unknown_fields.join(", ") || "n/a"}) — too little fetched data to score. Unknown fields are not missing.`,
      "Fetch the full location (readMask) and media, then recompute completeness."));
  else if (comp.score >= threshold)
    steps.push(step("completeness", `Profile completeness ≥ ${threshold}`, "done",
      `Score ${comp.score}/100${comp.coverage !== null ? ` at ${comp.coverage}% coverage` : ""}`
      + (comp.missing_fields.length ? `; still missing: ${comp.missing_fields.join(", ")}.` : "."),
      null,
      comp.unknown_fields.length
        ? `Unknown (not fetched, not counted missing): ${comp.unknown_fields.join(", ")}.` : undefined));
  else
    steps.push(step("completeness", `Profile completeness ≥ ${threshold}`, "pending",
      `Score ${comp.score}/100${comp.coverage !== null ? ` at ${comp.coverage}% coverage` : ""}`
      + (comp.missing_fields.length ? `; missing: ${comp.missing_fields.join(", ")}.` : "."),
      `Fix missing profile fields${comp.missing_fields.length ? ` (${comp.missing_fields.slice(0, 3).join(", ")})` : ""}, then re-audit.`));

  // 5. first review sync, 6. approval token
  steps.push(syncStep(input, now, staleAfterDays));
  steps.push(approvalStep(input));

  const counts = { done: 0, pending: 0, unknown: 0, blocked: 0 };
  for (const s of steps) counts[s.state]++;
  const known = steps.length - counts.unknown;
  const firstOpen = steps.find(s => s.state !== "done") || null;
  const status = counts.blocked ? "blocked"
    : counts.done === steps.length ? "ready"
    : counts.done === 0 && counts.pending === 0 ? "unknown"
    : counts.done === 0 ? "not_started" : "in_progress";
  return {
    client_id: client?.id || null,
    label: client?.label || input.label || null,
    status,
    ready: status === "ready",
    // Stage = first step that is not done, in checklist order.
    stage: firstOpen ? firstOpen.id : "ready",
    progress: `${counts.done}/${steps.length}`,
    // Unknowns are excluded here: this is progress over what was judged.
    known_progress: known ? `${counts.done}/${known}` : null,
    percent_of_known: known ? Math.round((counts.done / known) * 100) : null,
    counts,
    binding: { state: binding.state, allowed_resources: binding.allowed, target },
    completeness: comp,
    steps,
    blockers: steps.filter(s => s.state === "blocked").map(s => s.id),
    unknowns: steps.filter(s => s.state === "unknown").map(s => s.id),
    next_step: firstOpen ? firstOpen.next
      : "Ready: run profile audit + first weekly report.",
    generated_at: new Date(now).toISOString(),
  };
}

/** Plain-text rendering for email/dashboard/MCP. Unknown is shown as "?"
 *  and explicitly not counted as a failure. No WhatsApp format. */
export function checklistText(checklist) {
  const mark = { done: "[x]", pending: "[ ]", unknown: "[?]", blocked: "[!]" };
  const lines = [
    `${checklist.label || checklist.client_id || "Client"} — onboarding checklist: ${checklist.status} (${checklist.progress} done`
    + `${checklist.counts.unknown ? `, ${checklist.counts.unknown} unknown — not failures` : ""})`,
    ...checklist.steps.map(s =>
      `${mark[s.state]} ${s.label} — ${s.state}${s.detail ? `: ${s.detail}` : ""}`
      + `${s.warning ? ` Warning: ${s.warning}` : ""}`),
    `Next: ${checklist.next_step}`,
  ];
  return lines.join("\n");
}
