// Competitor switcher importers: preview-first CSV import for operators
// leaving a hosted review platform (research:
// docs/research/2027-01-02-competitor-importers.md).
//
// Safety model, enforced here and not just documented:
// - Preview only. This module never sends a review request, never posts a
//   reply and never writes to Google. `sends_anything`/`auto_post` are
//   always false; exact-text human approval still gates every write.
// - Opt-outs win. Rows marked blocked/opted-out/unsubscribed are separated
//   into `suppressed` and never appear in `contacts`.
// - Consent is never inferred. Imported contacts carry
//   `consent: "unconfirmed"` unless the file has an explicit consent column,
//   and even then a human must confirm the lawful basis before any outreach.
// - No review gating. Every rating band in the file is imported and counted,
//   1-star included; nothing is filtered by sentiment.
// - Tolerant, honest mapping. Vendor export layouts change and are not all
//   publicly documented column-by-column, so detection is a scored heuristic
//   over header aliases and the preview shows the exact mapping plus every
//   unmapped column for the operator to confirm before trusting it.
import { replyGuardrails } from "./gbp.mjs";
import { exportSettingsBundle } from "./dashboard-prefs.mjs";

export const SWITCHER_CAPS = Object.freeze({
  bytes: 2 * 1024 * 1024, rows: 5000, columns: 64,
  contacts: 5000, template_candidates: 20,
});

// Vendor export paths as documented in vendor help centres / checked
// secondary sources on 2027-01-02 (see research doc for URLs and caveats).
// `export_steps` describe how the operator gets a file out; OpenGBiz never
// logs into or scrapes another vendor.
export const SWITCHER_VENDORS = Object.freeze([
  Object.freeze({ id: "birdeye", name: "Birdeye",
    export_kind: "Reviews spreadsheet (XLS) + contacts download",
    export_steps: [
      "In Birdeye, clear review filters (source and time period) so the export is not silently filtered.",
      "Reviews: use the bulk-actions download (Excel/XLS); save the file as CSV.",
      "Contacts: use the contacts download after clearing filters, and save as CSV.",
      "Copy reply templates by hand — no template export is documented in the sources checked.",
    ],
    moves: ["Review archive (ratings, text, replies, dates) as a previewable record",
      "Customer contacts, with opt-out/blocked rows kept suppressed"],
    does_not_move: ["Google reviews themselves — they live on your Google listing and stay there",
      "Automations, inbox templates and message threads (rebuild templates from the candidates below)"],
    caveat: "Export limits and menu names vary by plan; check the file row count against your account before cancelling." }),
  Object.freeze({ id: "podium", name: "Podium",
    export_kind: "Contacts CSV from the UI; reviews need API/FTP or support",
    export_steps: [
      "Ask the account owner to export contacts from the Contacts page; the CSV is emailed to the owner.",
      "For review history, ask Podium support about API/FTP export before the contract ends — a later export may be a paid service.",
      "Copy message templates and automations by hand; no template export is documented in the sources checked.",
    ],
    moves: ["Customer contacts (name, phone, email, status, tags) with suppressed rows separated"],
    does_not_move: ["Google reviews themselves — they live on your Google listing and stay there",
      "Conversation history, automations and templates (rebuild templates manually)"],
    caveat: "Only the account owner can trigger the contacts CSV in the sources checked; start the export before giving notice." }),
  Object.freeze({ id: "nicejob", name: "NiceJob",
    export_kind: "People/contacts export; review text export not documented",
    export_steps: [
      "On the People page, select contacts and use Export before cancelling; access can end when cancellation takes effect.",
      "Keep the exported file's blocked/opted-out flags — the importer keeps those rows suppressed.",
      "Copy any reviews left on NiceJob's own pages and your message wording by hand.",
    ],
    moves: ["Customer contacts with blocked/opted-out rows kept suppressed"],
    does_not_move: ["Google reviews themselves — they live on your Google listing and stay there",
      "Reviews hosted on NiceJob pages, campaign wording and automations"],
    caveat: "A full review-database export was not established in the vendor documentation checked; verify fields before cancelling." }),
  Object.freeze({ id: "gatherup", name: "GatherUp",
    export_kind: "Customer + feedback CSV, and reviews-report CSV",
    export_steps: [
      "Per location: Reports, then NPS Report, then Customer CSV Export; choose Export Everything with a Lifetime date range.",
      "Also download the Reviews Report CSV for online-review history.",
      "Repeat per location if you manage several, and keep the files separate per client.",
    ],
    moves: ["Customer list and feedback rows", "Review archive rows (ratings, text, dates)"],
    does_not_move: ["Google reviews themselves — they live on your Google listing and stay there",
      "Widgets, automations and message wording (rebuild templates from candidates or by hand)"],
    caveat: "GatherUp's own help warns against using the customer list for unsolicited promotions; confirm consent before any outreach." }),
  Object.freeze({ id: "grade-us", name: "Grade.us",
    export_kind: "Directly collected (first-party) reviews export",
    export_steps: [
      "Export directly collected first-party reviews before cancelling, per the vendor terms checked.",
      "Export or copy your customer list while the account is open, keeping opt-out flags.",
      "Turn off any satisfaction-screen routing: ask every customer the same way, with no incentive.",
    ],
    moves: ["First-party review/feedback rows", "Customer contacts with suppressed rows separated"],
    does_not_move: ["Google reviews themselves — they live on your Google listing and stay there",
      "Funnels, widgets and automations — and any review-gating setup, which OpenGBiz will not recreate"],
    caveat: "Outside (third-party) reviews stay on their platforms; only directly collected reviews are documented as exportable." }),
]);

export function getSwitcherVendor(id) {
  return SWITCHER_VENDORS.find(v => v.id === String(id || "")) || null;
}

// Header aliases per normalised field. Deliberately broad: vendor layouts
// drift, so the preview reports the mapping instead of pretending certainty.
const FIELD_ALIASES = {
  name: ["name", "customer name", "contact name", "reviewer", "reviewer name",
    "author", "full name", "first name", "customer", "client name"],
  last_name: ["last name", "surname"],
  email: ["email", "email address", "customer email", "contact email", "e mail"],
  phone: ["phone", "phone number", "mobile", "mobile number", "cell",
    "telephone", "contact phone", "customer phone"],
  business: ["business", "business name", "location", "location name",
    "client", "account", "store", "branch"],
  rating: ["rating", "stars", "star rating", "score", "review rating",
    "nps", "feedback rating"],
  review_text: ["review", "review text", "comment", "feedback", "review comment",
    "message", "body", "content", "review body"],
  reply_text: ["reply", "response", "owner reply", "reply text",
    "response text", "business response", "owner response"],
  date: ["date", "review date", "created", "created at", "date added",
    "submitted", "timestamp", "reviewed on"],
  platform: ["source", "platform", "review source", "site", "channel"],
  tags: ["tags", "tag", "labels", "label"],
  status: ["status", "contact status", "state"],
  opted_out: ["opted out", "opt out", "unsubscribed", "blocked",
    "do not contact", "suppressed", "opted_out"],
  consent: ["consent", "consented", "opted in", "opt in", "permission"],
};
const ALIAS_TO_FIELD = new Map();
for (const [field, aliases] of Object.entries(FIELD_ALIASES))
  for (const a of aliases) if (!ALIAS_TO_FIELD.has(a)) ALIAS_TO_FIELD.set(a, field);

// Distinctive-header hints for source detection (scored, never certain).
const SOURCE_HINTS = {
  birdeye: ["review source", "business name", "owner response"],
  podium: ["contact status", "date added"],
  nicejob: ["blocked"],
  gatherup: ["feedback", "nps"],
  "grade-us": ["feedback rating"],
};

const clean = (v, max = 2000) => String(v ?? "")
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, max);
export const normalizeHeader = h => clean(h, 80).toLowerCase()
  .replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();

function sniffDelimiter(firstLine) {
  let best = ",", bestCount = -1;
  for (const d of [",", ";", "\t", "|"]) {
    let count = 0, inQ = false;
    for (const ch of firstLine) {
      if (ch === '"') inQ = !inQ;
      else if (ch === d && !inQ) count++;
    }
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}

/** Minimal RFC-4180-style CSV parser: quotes, escaped quotes, embedded
 * newlines, BOM, delimiter sniffing. Caps fail closed. */
export function parseCsv(text, { maxBytes = SWITCHER_CAPS.bytes,
  maxRows = SWITCHER_CAPS.rows } = {}) {
  const errors = [], warnings = [];
  let s = String(text ?? "");
  if (new TextEncoder().encode(s).length > maxBytes)
    return { ok: false, errors: [`File is larger than ${Math.round(maxBytes / 1024)} KB; split it and preview each part.`],
      warnings, headers: [], rows: [], delimiter: "," };
  s = s.replace(/^\uFEFF/, "");
  if (!s.trim()) return { ok: false, errors: ["File is empty."], warnings,
    headers: [], rows: [], delimiter: "," };
  const delimiter = sniffDelimiter(s.split(/\r\n|\r|\n/)[0]);
  const table = [];
  let row = [], cell = "", inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else inQ = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") inQ = true;
    else if (ch === delimiter) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(c => c.trim() !== "")) table.push(row);
      row = [];
      if (table.length > maxRows + 1) {
        errors.push(`More than ${maxRows} rows; split the file and preview each part.`);
        break;
      }
    } else cell += ch;
  }
  if (inQ) warnings.push("Unclosed quote in file; last field may be truncated.");
  if (cell !== "" || row.length) {
    row.push(cell);
    if (row.some(c => c.trim() !== "")) table.push(row);
  }
  if (errors.length) return { ok: false, errors, warnings, headers: [], rows: [], delimiter };
  if (table.length < 2)
    return { ok: false, errors: ["No data rows found under a header row."], warnings,
      headers: table[0] || [], rows: [], delimiter };
  const headers = table[0].map(h => clean(h, 80));
  if (headers.length > SWITCHER_CAPS.columns)
    return { ok: false, errors: [`More than ${SWITCHER_CAPS.columns} columns; export a narrower file.`],
      warnings, headers: [], rows: [], delimiter };
  const rows = table.slice(1).map(r => {
    const out = {};
    headers.forEach((h, i) => { out[h] = r[i] ?? ""; });
    return out;
  });
  return { ok: true, errors, warnings, headers, rows, delimiter };
}

export function mapColumns(headers) {
  const mapping = {}, unmapped = [], used = new Set();
  for (const h of headers) {
    const field = ALIAS_TO_FIELD.get(normalizeHeader(h));
    if (field && !used.has(field)) { mapping[h] = field; used.add(field); }
    else unmapped.push(h);
  }
  return { mapping, unmapped_columns: unmapped };
}

export function detectSwitcherSource(headers) {
  const norm = headers.map(normalizeHeader);
  let best = { source: "generic-csv", score: 0 };
  for (const [source, hints] of Object.entries(SOURCE_HINTS)) {
    const score = hints.filter(h => norm.includes(h)).length;
    if (score > best.score) best = { source, score };
  }
  return { ...best,
    confidence: best.score >= 2 ? "likely" : best.score === 1 ? "possible" : "unknown",
    note: "Detection is a header heuristic. Confirm the column mapping in the preview; vendor layouts change." };
}

const truthy = v => /^(yes|y|true|1|blocked|opted[ -]?out|unsubscribed|suppressed|do not contact)$/i
  .test(clean(v, 40));
const isSuppressed = (status, optedOut) =>
  truthy(optedOut) || /block|opt.?out|unsubscri|suppress|do not contact|inactive/i.test(clean(status, 60));
const validEmail = v => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);
function cleanPhone(v) {
  const raw = clean(v, 32);
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 7 || digits.length > 15) return "";
  return (raw.startsWith("+") ? "+" : "") + digits;
}
function parseRating(v) {
  const m = clean(v, 24).match(/[1-5](?:\.\d+)?/);
  if (!m) return null;
  const n = Math.round(Number(m[0]));
  return n >= 1 && n <= 5 ? n : null;
}
const redactEmail = v => v ? v.replace(/^(.).*(@.*)$/, "$1***$2") : "";
const redactPhone = v => v ? `***${v.slice(-3)}` : "";

/**
 * Preview a competitor CSV export. Pure and local: returns normalised
 * contacts (suppressed separated), a review-archive summary across every
 * star band, and guardrail-clean reply-template candidates for human
 * review. `summaryOnly` redacts names/emails/phones/review text so the
 * preview can be shared without sharing customer data.
 */
export function previewSwitcherImport(text, { source = null, summaryOnly = false } = {}) {
  const parsed = parseCsv(text);
  const base = { ok: false, auto_post: false, sends_anything: false,
    needs_human_approval: true,
    note: "Preview only. Nothing is sent or posted. A human confirms consent and approves exact text before any outreach or reply." };
  if (!parsed.ok) return { ...base, errors: parsed.errors, warnings: parsed.warnings };
  const { mapping, unmapped_columns } = mapColumns(parsed.headers);
  const detected = detectSwitcherSource(parsed.headers);
  const chosen = source && (getSwitcherVendor(source) || source === "generic-csv")
    ? source : detected.source;
  const warnings = [...parsed.warnings];
  if (unmapped_columns.length)
    warnings.push(`${unmapped_columns.length} column(s) not mapped and ignored: ${unmapped_columns.join(", ")}.`);
  const fields = new Set(Object.values(mapping));
  if (!fields.has("email") && !fields.has("phone") && !fields.has("review_text") && !fields.has("rating"))
    return { ...base, source: chosen, detected, mapping, unmapped_columns,
      errors: ["No recognisable contact or review columns. Check the header row, or export contacts/reviews as CSV."],
      warnings };

  const get = (row, field) => {
    const header = Object.keys(mapping).find(h => mapping[h] === field);
    return header ? clean(row[header], field === "review_text" || field === "reply_text" ? 2000 : 200) : "";
  };

  const contacts = [], suppressed = [], seenContact = new Set();
  const reviews = [], seenReview = new Set();
  let formulaCells = 0, invalidContacts = 0, duplicateContacts = 0,
    duplicateReviews = 0, unparseableDates = 0;
  const replyBands = new Map(); // normalised reply -> {body, min, max, count}

  for (const row of parsed.rows) {
    for (const v of Object.values(row))
      // Formula-like cells (but not +91-style phone numbers).
      if (/^[=@]/.test(String(v ?? "").trim()) ||
          /^[+\-][A-Za-z(]/.test(String(v ?? "").trim())) formulaCells++;
    const first = get(row, "name"), last = get(row, "last_name");
    const name = clean(`${first} ${last}`, 120);
    const emailRaw = get(row, "email").toLowerCase();
    const email = validEmail(emailRaw) ? emailRaw : "";
    const phone = cleanPhone(get(row, "phone"));
    const rating = parseRating(get(row, "rating"));
    const reviewText = get(row, "review_text");
    const replyText = get(row, "reply_text");
    const dateRaw = get(row, "date");
    const date = dateRaw && !Number.isNaN(Date.parse(dateRaw))
      ? new Date(dateRaw).toISOString().slice(0, 10) : "";
    if (dateRaw && !date) unparseableDates++;

    if (emailRaw || get(row, "phone")) {
      if (!email && !phone) invalidContacts++;
      else {
        const key = email || phone;
        if (seenContact.has(key)) duplicateContacts++;
        else {
          seenContact.add(key);
          const entry = {
            name: summaryOnly ? (name ? `${name.split(/\s+/)[0][0]}***` : "") : name,
            email: summaryOnly ? redactEmail(email) : email,
            phone: summaryOnly ? redactPhone(phone) : phone,
            business: get(row, "business"),
            tags: get(row, "tags").split(/[;,]/).map(t => clean(t, 32).toLowerCase()).filter(Boolean).slice(0, 8),
            consent: truthy(get(row, "consent")) ? "stated-in-file-confirm-before-use" : "unconfirmed",
          };
          if (isSuppressed(get(row, "status"), get(row, "opted_out"))) suppressed.push(entry);
          else contacts.push(entry);
        }
      }
    }

    if (rating !== null || reviewText) {
      const key = `${name.toLowerCase()}|${date}|${reviewText.toLowerCase().slice(0, 120)}|${rating}`;
      if (seenReview.has(key)) duplicateReviews++;
      else {
        seenReview.add(key);
        reviews.push({ reviewer: summaryOnly ? "" : name, rating,
          platform: get(row, "platform").toLowerCase() || "unknown",
          date, replied: Boolean(replyText),
          ...(summaryOnly ? {} : { review_text: reviewText, reply_text: replyText }) });
        if (replyText && rating !== null) {
          const firstName = name.split(/\s+/)[0];
          let body = replyText;
          if (firstName && firstName.length > 2)
            body = body.replace(new RegExp(`\\b${firstName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "g"), "{name}");
          const norm = body.toLowerCase().replace(/\s+/g, " ");
          const band = replyBands.get(norm) || { body, min: rating, max: rating, count: 0 };
          band.min = Math.min(band.min, rating); band.max = Math.max(band.max, rating);
          band.count++; replyBands.set(norm, band);
        }
      }
    }
  }

  if (formulaCells) warnings.push(`${formulaCells} cell(s) start with a spreadsheet-formula character; treated as plain text, never executed.`);
  if (invalidContacts) warnings.push(`${invalidContacts} contact row(s) dropped: no valid email or phone.`);
  if (duplicateContacts) warnings.push(`${duplicateContacts} duplicate contact row(s) merged by email/phone.`);
  if (duplicateReviews) warnings.push(`${duplicateReviews} duplicate review row(s) merged.`);
  if (unparseableDates) warnings.push(`${unparseableDates} date value(s) could not be parsed and were left blank.`);
  if (suppressed.length) warnings.push(`${suppressed.length} suppressed/opted-out contact(s) kept out of the contact list. Do not message them.`);
  if (contacts.some(c => c.consent === "unconfirmed"))
    warnings.push("Consent is unconfirmed for imported contacts. Confirm a lawful basis before any review request; ask every customer the same way, with no incentive and no gating.");

  const byStars = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, unrated: 0 };
  const byPlatform = {};
  let replied = 0, ratingSum = 0, ratingCount = 0;
  for (const r of reviews) {
    if (r.rating) { byStars[r.rating]++; ratingSum += r.rating; ratingCount++; }
    else byStars.unrated++;
    byPlatform[r.platform] = (byPlatform[r.platform] || 0) + 1;
    if (r.replied) replied++;
  }

  const template_candidates = [...replyBands.values()]
    .filter(b => replyGuardrails(b.body).length === 0 && b.body.length <= 1000)
    .sort((a, b) => b.count - a.count)
    .slice(0, SWITCHER_CAPS.template_candidates)
    .map((b, i) => ({ id: `imported-reply-${i + 1}`,
      name: `Imported reply ${i + 1} (${b.min}-${b.max} stars, seen ${b.count}x)`,
      body: b.body, language: "auto", min_stars: b.min, max_stars: b.max,
      needs_human_review: true }));
  const rejectedTemplates = replyBands.size - template_candidates.length;
  if (rejectedTemplates > 0)
    warnings.push(`${rejectedTemplates} distinct past repl${rejectedTemplates === 1 ? "y was" : "ies were"} not offered as template candidates (guardrail hit, too long, or over the ${SWITCHER_CAPS.template_candidates} cap).`);

  return { ...base, ok: true, errors: [], warnings,
    source: chosen, detected, mapping, unmapped_columns,
    delimiter: parsed.delimiter === "\t" ? "tab" : parsed.delimiter,
    counts: { rows: parsed.rows.length, contacts: contacts.length,
      suppressed: suppressed.length, reviews: reviews.length,
      replied, unreplied: reviews.length - replied,
      template_candidates: template_candidates.length },
    contacts, suppressed,
    review_summary: { by_stars: byStars, by_platform: byPlatform,
      average_rating_in_file: ratingCount ? Number((ratingSum / ratingCount).toFixed(2)) : null,
      note: "Counts describe this file only. Every star band is included; nothing was filtered by sentiment." },
    reviews,
    template_candidates };
}

/** Template candidates as a portable settings bundle (merge-importable).
 * Rules are intentionally empty: a human decides which draft a rule picks. */
export function switcherTemplateBundle(preview) {
  const templates = (preview?.template_candidates || []).map(
    ({ needs_human_review, ...t }) => t);
  return exportSettingsBundle({ prefs: {}, templates, rules: [], reviewMeta: {} });
}

export function listSwitcherVendors() {
  return SWITCHER_VENDORS.map(v => ({ id: v.id, name: v.name,
    export_kind: v.export_kind, path: `/switch/from-${v.id}/` }));
}
