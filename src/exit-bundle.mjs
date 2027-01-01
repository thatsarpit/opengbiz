// One-click exit bundle: everything an operator owns, in one checksummed
// JSON file they can keep, verify and re-import — hosted or self-hosted.
// Deliberately excludes secrets: no tokens, passwords, keys or Google
// credentials ever belong in an export. verifyExitBundle fails closed if a
// secret-looking key appears anywhere, a checksum mismatches, or the embedded
// settings bundle no longer validates. Building/verifying never posts,
// sends or deletes anything; revoking Google access stays a human step in
// the checklist.
import { exportSettingsBundle, importSettingsBundle } from "./dashboard-prefs.mjs";
import { canonicalStringify, redactSecrets } from "./security.mjs";

export const EXIT_BUNDLE_FORMAT = "opengbiz-exit";
export const EXIT_BUNDLE_VERSION = 1;
export const EXIT_CAPS = Object.freeze({ clients: 200, snapshots: 500, bytes: 2 * 1024 * 1024 });

const SECRET_KEY = /(token|secret|password|passwd|pwd|api[_-]?key|authorization|credential|private[_-]?key|signing[_-]?key|encryption[_-]?key|bearer|cookie|session|jwt|refresh|access[_-]?key)/i;
const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const isPlainObject = v => !!v && typeof v === "object" && !Array.isArray(v);
const cleanText = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const numOrNull = v => (typeof v === "number" && Number.isFinite(v)) ? v : null;

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// Allowlist-only client summary: identity for re-onboarding, never credentials.
export function sanitiseExitClients(clients = []) {
  const out = [];
  for (const c of (Array.isArray(clients) ? clients : [])) {
    if (!isPlainObject(c) || out.length >= EXIT_CAPS.clients) continue;
    const id = cleanText(c.client_id ?? c.id, 120);
    if (!id) continue;
    out.push({ client_id: id,
      label: cleanText(c.label ?? c.name ?? c.business_name, 120) || null,
      locations: Math.max(0, Math.min(10000, Math.trunc(Number(c.locations ?? c.location_count)) || 0)),
      status: ["connected", "revoked", "pending", "unknown"].includes(c.status) ? c.status : "unknown" });
  }
  return out;
}

// Aggregate report snapshots only (already PII-stripped at save time); any
// free-text/report fields are dropped so reviewer text cannot ride along.
export function sanitiseExitSnapshots(snapshots = []) {
  const out = [];
  for (const s of (Array.isArray(snapshots) ? snapshots : [])) {
    if (!isPlainObject(s) || out.length >= EXIT_CAPS.snapshots) continue;
    const client_id = cleanText(s.client_id, 120);
    const captured_at = cleanText(s.captured_at, 40);
    if (!client_id || !/^\d{4}-\d{2}-\d{2}/.test(captured_at) || Number.isNaN(Date.parse(captured_at))) continue;
    out.push({ client_id, captured_at,
      period_days: numOrNull(s.period_days), rating_avg: numOrNull(s.rating_avg),
      total_reviews: numOrNull(s.total_reviews), unreplied: numOrNull(s.unreplied),
      completeness_score: numOrNull(s.completeness_score) });
  }
  return out;
}

export const EXIT_CHECKLIST = Object.freeze([
  "Keep this file somewhere safe; it contains your templates, voice, rules and workflow notes.",
  "Re-import any time: dashboard Settings -> Import settings (the settings section of this file), hosted or self-hosted.",
  "Revoke Google access when you are ready: Google Account -> Third-party access -> remove OpenGBiz. Your profile, reviews and posted replies stay yours.",
  "Ask us to delete hosted data, or delete your self-hosted D1 database and Worker secrets yourself.",
  "Nothing in this file can post, reply or charge you; it contains no credential fields by design — still check your own notes/templates before sharing it.",
]);

export async function buildExitBundle({ prefs = {}, templates = [], rules = [],
  reviewMeta = {}, clients = [], snapshots = [], exportedAt = null,
  appVersion = null } = {}) {
  const settings = exportSettingsBundle({ prefs, templates, rules, reviewMeta,
    exportedAt: exportedAt || undefined });
  const cleanClients = sanitiseExitClients(clients);
  const cleanSnapshots = sanitiseExitSnapshots(snapshots);
  const sections = { settings, clients: cleanClients, report_snapshots: cleanSnapshots };
  const manifest = [];
  for (const [name, value] of Object.entries(sections)) {
    const canonical = canonicalStringify(value);
    manifest.push({ section: name, sha256: await sha256Hex(canonical),
      bytes: new TextEncoder().encode(canonical).length });
  }
  return {
    format: EXIT_BUNDLE_FORMAT, format_version: EXIT_BUNDLE_VERSION,
    exported_at: settings.exported_at, app: "OpenGBiz",
    ...(appVersion ? { app_version: cleanText(appVersion, 20) } : {}),
    manifest,
    counts: { templates: settings.templates.length, rules: settings.rules.length,
      review_meta: Object.keys(settings.review_meta).length,
      clients: cleanClients.length, report_snapshots: cleanSnapshots.length },
    includes: ["preferences and brand voice", "reply templates", "auto-draft rules",
      "review workflow metadata", "client list (ids/labels only)",
      "aggregate report snapshots (no reviewer text)"],
    excludes: ["Google tokens and credentials", "passwords, API keys and bearer tokens",
      "reviewer names/comments (they stay in Google)", "payment card details"],
    checklist: [...EXIT_CHECKLIST],
    ...sections,
  };
}

function findSecretKey(value, path = "", depth = 0) {
  if (depth > 32) return path || "(too deep)";
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findSecretKey(value[i], `${path}[${i}]`, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (!isPlainObject(value)) return null;
  for (const [key, v] of Object.entries(value)) {
    const here = path ? `${path}.${key}` : key;
    if (DANGEROUS_KEYS.has(key) || SECRET_KEY.test(key)) return here;
    const hit = findSecretKey(v, here, depth + 1);
    if (hit) return hit;
  }
  return null;
}

// Fail-closed verification before anyone trusts or re-imports a bundle.
export async function verifyExitBundle(input) {
  const errors = [], warnings = [];
  let data = input;
  if (typeof input === "string") {
    if (new TextEncoder().encode(input).length > EXIT_CAPS.bytes)
      return { ok: false, errors: ["Exit bundle is larger than 2 MB."], warnings };
    try { data = JSON.parse(input); }
    catch { return { ok: false, errors: ["Exit bundle is not valid JSON."], warnings }; }
  }
  if (!isPlainObject(data))
    return { ok: false, errors: ["Exit bundle must be a JSON object."], warnings };
  if (data.format !== EXIT_BUNDLE_FORMAT)
    errors.push("Not an OpenGBiz exit bundle (missing format tag).");
  if (!Number.isInteger(data.format_version) || data.format_version < 1)
    errors.push("Exit bundle has a missing or invalid format_version.");
  else if (data.format_version > EXIT_BUNDLE_VERSION)
    errors.push(`Exit bundle format v${data.format_version} is newer than this OpenGBiz supports (v${EXIT_BUNDLE_VERSION}). Update OpenGBiz first.`);
  const secretAt = findSecretKey(data);
  if (secretAt) errors.push(`Exit bundle contains a secret-looking field at ${secretAt}; refusing it. Real bundles never carry credentials.`);
  const SECTIONS = ["settings", "clients", "report_snapshots"];
  for (const name of SECTIONS)
    if (!Object.prototype.hasOwnProperty.call(data, name))
      errors.push(`Exit bundle section "${name}" is missing.`);
  if (!Array.isArray(data.manifest) || !data.manifest.length)
    errors.push("Exit bundle manifest is missing.");
  else {
    const seen = new Set();
    for (const entry of data.manifest) {
      if (!isPlainObject(entry) || typeof entry.section !== "string" ||
          !/^[a-f0-9]{64}$/.test(String(entry.sha256 || ""))) {
        errors.push("Exit bundle manifest entry is malformed."); continue;
      }
      if (!SECTIONS.includes(entry.section) || seen.has(entry.section)) {
        errors.push(`Manifest section "${entry.section}" is unexpected or duplicated.`); continue;
      }
      seen.add(entry.section);
      if (!Object.prototype.hasOwnProperty.call(data, entry.section)) continue;
      let canonical;
      try { canonical = canonicalStringify(data[entry.section]); }
      catch { errors.push(`Section "${entry.section}" is nested too deeply to verify.`); continue; }
      if (entry.bytes !== new TextEncoder().encode(canonical).length)
        errors.push(`Manifest byte count mismatch in section "${entry.section}".`);
      if (await sha256Hex(canonical) !== entry.sha256)
        errors.push(`Checksum mismatch in section "${entry.section}"; the file was changed after export.`);
    }
    for (const name of SECTIONS)
      if (!seen.has(name))
        errors.push(`Manifest does not cover section "${name}"; refusing an unverifiable bundle.`);
  }
  // Shape: clients/snapshots must already be allowlist-clean, byte for byte.
  for (const [name, sanitise] of [["clients", sanitiseExitClients],
      ["report_snapshots", sanitiseExitSnapshots]]) {
    if (!Array.isArray(data[name])) { errors.push(`Section "${name}" must be an array.`); continue; }
    try {
      if (canonicalStringify(sanitise(data[name])) !== canonicalStringify(data[name]))
        errors.push(`Section "${name}" contains fields an exit bundle must not carry.`);
    } catch { errors.push(`Section "${name}" is nested too deeply to verify.`); }
  }
  let settings = null;
  if (isPlainObject(data.settings)) {
    const imported = importSettingsBundle(data.settings);
    if (!imported.ok) errors.push(...imported.errors.map(e => `Settings section: ${e}`));
    else { settings = imported.settings; warnings.push(...imported.warnings); }
  } else errors.push("Exit bundle settings section is missing.");
  // Counts must match reality; free text that looks like a pasted secret warns.
  if (settings && Array.isArray(data.clients) && Array.isArray(data.report_snapshots)) {
    const actual = { templates: settings.templates.length, rules: settings.rules.length,
      review_meta: Object.keys(settings.review_meta).length,
      clients: data.clients.length, report_snapshots: data.report_snapshots.length };
    if (!isPlainObject(data.counts) ||
        Object.entries(actual).some(([k, v]) => data.counts[k] !== v))
      errors.push("Exit bundle counts do not match its contents.");
  }
  try {
    const raw = canonicalStringify(data.settings ?? {});
    if (redactSecrets(raw) !== raw)
      warnings.push("Settings free text contains something that looks like a pasted secret; check templates/notes before sharing this file.");
  } catch { /* depth already reported above */ }
  const ok = errors.length === 0;
  return { ok, errors, warnings,
    counts: ok ? data.counts : null, settings: ok ? settings : null };
}
