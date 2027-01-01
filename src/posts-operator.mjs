// Posts operator surface — pure logic, zero Google/DB/network calls.
//
// Sits in front of the existing lanes, it does not replace any of them:
//   draft -> normalizePostDraft() -> buildPostProposal() -> gbp_propose_write
//   / POST /proposals -> human approves -> gbp_create_post | gbp_schedule_post
//   -> (cron: scheduler.runScheduler) -> gbp.mjs createPost.
//   gbp_list_scheduled_posts rows + gbp_list_posts rows -> listPostsOperator().
//
// Honest limits: this module cannot know whether a client exists, whether an
// account_location is bound to that client, whether a media URL is reachable
// or really an image, or whether Google will accept the post. Worker
// validateWriteArgs + tenant binding + hash-bound human approval remain the
// authority at proposal/approval/execution time, and the scheduler
// re-validates queued posts at publish time. Published state is only ever
// what the caller fetched from Google; a missing/unknown state is reported
// as "unknown", never upgraded to "live". Counts cover supplied rows only.
import { validatePost, POST_TYPES } from "./scheduler.mjs";
import { proposalTtlHours } from "./proposals.mjs";
import { isPublicHttpsUrl, isClientId, isAccountLocation, isPostName,
  redactSecrets, canonicalStringify, clampInt } from "./security.mjs";

export { POST_TYPES };
export const POST_CTA_TYPES = ["BOOK", "ORDER", "SHOP", "LEARN_MORE", "SIGN_UP", "CALL"];
export const SCHEDULED_POST_STATUSES = ["queued", "publishing", "published", "failed", "cancelled"];
export const PUBLISHED_POST_STATES = ["LIVE", "REJECTED", "PROCESSING"];
export const POST_UPDATE_MASK_FIELDS = ["summary", "callToAction", "media", "event",
  "offer", "topicType", "alertType", "languageCode"];
export const POST_LIST_FILTERS = ["all", "scheduled", "published", "queued", "due",
  "publishing", "failed", "cancelled", "live", "rejected", "processing"];
export const POST_LIST_SORTS = ["operator", "publish_asc", "publish_desc", "newest", "oldest"];
// Mirrors scheduler.validatePost / validateScheduledPost. The final gate in
// normalizePostDraft still runs validatePost itself, so if those limits ever
// move, a draft this module emits can never be one the worker would reject
// for a post-shape reason (schedule timing is re-checked at mint/publish).
export const POST_OPERATOR_LIMITS = Object.freeze({
  summaryMin: 3, summaryMax: 1500, mediaMax: 10,
  scheduleGraceMs: 60e3, scheduleMaxDays: 90, listLimitMax: 200,
});

const err = (field, code, message) => ({ field, code, message });
const warn = (field, code, message) => ({ field, code, message });
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const safeJson = v => { try { return JSON.stringify(v) ?? "undefined"; } catch { return "<unserializable>"; } };

// Friendly draft aliases an agent/operator form may produce. Canonical
// Google field + alias both present with different values is an error:
// the approval preview must never hide which value would execute.
const DRAFT_ALIASES = {
  topicType: ["topicType", "topic_type", "type"],
  summary: ["summary", "text"],
  languageCode: ["languageCode", "language"],
  callToAction: ["callToAction", "cta"],
  media: ["media", "mediaUrls", "media_urls", "imageUrl", "image_url"],
  alertType: ["alertType", "alert_type"],
  event: ["event"], offer: ["offer"],
  publish_at: ["publish_at", "publishAt", "scheduledFor", "schedule_at"],
};
const DRAFT_KEYS = new Set(Object.values(DRAFT_ALIASES).flat());
// Server-managed Google fields: seeing one in a draft means a fetched post
// was pasted back as a new draft. Reject loudly instead of silently dropping.
const SERVER_MANAGED = new Set(["name", "state", "createTime", "updateTime", "searchUrl"]);

function pickAliased(draft, field, errors) {
  const present = DRAFT_ALIASES[field].filter(k => draft[k] !== undefined);
  if (!present.length) return undefined;
  const [first, ...rest] = present;
  for (const k of rest)
    if (safeJson(draft[k]) !== safeJson(draft[first]))
      errors.push(err(field, "ambiguous_field",
        `${first} and ${k} disagree; pass only one of ${DRAFT_ALIASES[field].join("/")}`));
  return draft[first];
}

const enumNorm = v => String(v).trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
const TOPIC_ALIASES = { UPDATE: "STANDARD", WHATS_NEW: "STANDARD", WHAT_S_NEW: "STANDARD" };

function normalizeCta(raw, errors, warnings) {
  if (raw === undefined || raw === null) return undefined;
  if (!isObj(raw)) { errors.push(err("callToAction", "cta_not_object", "callToAction must be an object")); return undefined; }
  for (const k of Object.keys(raw))
    if (!["actionType", "type", "action", "url", "href"].includes(k))
      errors.push(err(`callToAction.${k}`, "unknown_field", `callToAction.${k} is not an allowed field`));
  const typeRaw = raw.actionType ?? raw.type ?? raw.action;
  if (raw.actionType !== undefined && raw.type !== undefined &&
      enumNorm(raw.actionType) !== enumNorm(raw.type))
    errors.push(err("callToAction.actionType", "ambiguous_field", "callToAction actionType and type disagree"));
  const actionType = typeRaw === undefined ? undefined : enumNorm(typeRaw);
  if (!actionType) errors.push(err("callToAction.actionType", "cta_type_required",
    `callToAction.actionType is required (${POST_CTA_TYPES.join("/")})`));
  else if (!POST_CTA_TYPES.includes(actionType))
    errors.push(err("callToAction.actionType", "cta_type_invalid",
      `callToAction.actionType must be ${POST_CTA_TYPES.join("/")}`));
  const url = raw.url ?? raw.href;
  if (raw.url !== undefined && raw.href !== undefined && raw.url !== raw.href)
    errors.push(err("callToAction.url", "ambiguous_field", "callToAction url and href disagree"));
  // CALL dials the profile phone, so Google needs no URL; every other CTA
  // without a URL is a dead button the approver should never be shown.
  if (url === undefined || url === null || url === "") {
    if (actionType && actionType !== "CALL")
      errors.push(err("callToAction.url", "cta_url_required",
        `callToAction.url is required for ${actionType}`));
    return actionType ? { actionType } : undefined;
  }
  if (!isPublicHttpsUrl(url))
    errors.push(err("callToAction.url", "cta_url_not_public_https",
      "callToAction.url must be a public https URL"));
  if (actionType === "CALL")
    warnings.push(warn("callToAction.url", "cta_call_url_kept",
      "CALL normally dials the profile phone; the supplied url is kept exactly as-is for the approver to check"));
  return actionType ? { actionType, url } : undefined;
}

function normalizeMedia(raw, errors, warnings) {
  if (raw === undefined || raw === null) return undefined;
  const items = typeof raw === "string" ? [raw] : raw;
  if (!Array.isArray(items)) {
    errors.push(err("media", "media_not_array", "media must be a URL string or an array"));
    return undefined;
  }
  if (!items.length) {
    warnings.push(warn("media", "media_empty_omitted", "empty media list omitted from the post"));
    return undefined;
  }
  if (items.length > POST_OPERATOR_LIMITS.mediaMax)
    errors.push(err("media", "media_too_many",
      `media must be at most ${POST_OPERATOR_LIMITS.mediaMax} items`));
  const out = [], seen = new Set();
  items.forEach((m, i) => {
    const item = typeof m === "string" ? { sourceUrl: m } : m;
    if (!isObj(item)) { errors.push(err(`media[${i}]`, "media_item_invalid",
      "each media item must be a URL string or {sourceUrl}")); return; }
    for (const k of Object.keys(item))
      if (!["sourceUrl", "url", "src", "mediaFormat"].includes(k))
        errors.push(err(`media[${i}].${k}`, "unknown_field", `media[${i}].${k} is not an allowed field`));
    const sourceUrl = item.sourceUrl ?? item.url ?? item.src;
    if (!isPublicHttpsUrl(sourceUrl)) {
      errors.push(err(`media[${i}].sourceUrl`, "media_url_not_public_https",
        "every media sourceUrl must be a public https URL (Google fetches it)"));
      return;
    }
    const mediaFormat = item.mediaFormat === undefined ? "PHOTO" : enumNorm(item.mediaFormat);
    if (mediaFormat !== "PHOTO") {
      errors.push(err(`media[${i}].mediaFormat`, "media_format_invalid",
        "post media mediaFormat must be PHOTO"));
      return;
    }
    if (seen.has(sourceUrl)) {
      warnings.push(warn("media", "media_duplicate_dropped",
        `duplicate media URL dropped: ${sourceUrl}`));
      return;
    }
    seen.add(sourceUrl);
    out.push({ mediaFormat, sourceUrl });
  });
  return out.length ? out : undefined;
}

function validDateParts(d) {
  if (!isObj(d)) return false;
  const { year, month, day } = d;
  if (![year, month, day].every(Number.isInteger)) return false;
  if (year < 1970 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const t = Date.UTC(year, month - 1, day), back = new Date(t);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day;
}
function validTimeParts(t) {
  if (!isObj(t)) return false;
  const { hours = 0, minutes = 0, seconds = 0 } = t;
  return [hours, minutes, seconds].every(Number.isInteger) &&
    hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59 && seconds >= 0 && seconds <= 59;
}
const dateTimeMs = (d, t) => Date.UTC(d.year, d.month - 1, d.day,
  t?.hours || 0, t?.minutes || 0, t?.seconds || 0);

function normalizeEvent(raw, errors) {
  if (!isObj(raw)) { errors.push(err("event", "event_not_object", "event must be an object")); return undefined; }
  for (const k of Object.keys(raw))
    if (!["title", "schedule"].includes(k))
      errors.push(err(`event.${k}`, "unknown_field", `event.${k} is not an allowed field`));
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  if (!title) errors.push(err("event.title", "event_title_required", "EVENT posts need event.title"));
  if (title.length > 200) errors.push(err("event.title", "event_title_too_long",
    "event.title over 200 chars (operator sanity cap, not a Google limit)"));
  const s = raw.schedule;
  if (!isObj(s)) { errors.push(err("event.schedule", "event_schedule_required",
    "EVENT posts need event.schedule with startDate")); return undefined; }
  for (const k of Object.keys(s))
    if (!["startDate", "startTime", "endDate", "endTime"].includes(k))
      errors.push(err(`event.schedule.${k}`, "unknown_field", `event.schedule.${k} is not an allowed field`));
  if (!validDateParts(s.startDate))
    errors.push(err("event.schedule.startDate", "event_start_invalid",
      "event.schedule.startDate must be a real {year,month,day} date"));
  if (s.endDate !== undefined && !validDateParts(s.endDate))
    errors.push(err("event.schedule.endDate", "event_end_invalid",
      "event.schedule.endDate must be a real {year,month,day} date"));
  for (const k of ["startTime", "endTime"])
    if (s[k] !== undefined && !validTimeParts(s[k]))
      errors.push(err(`event.schedule.${k}`, "event_time_invalid",
        `event.schedule.${k} must be {hours 0-23, minutes 0-59}`));
  if (s.endTime !== undefined && s.endDate === undefined)
    errors.push(err("event.schedule.endTime", "event_end_time_without_date",
      "event.schedule.endTime needs endDate too"));
  if (validDateParts(s.startDate) && validDateParts(s.endDate) &&
      dateTimeMs(s.endDate, s.endTime) < dateTimeMs(s.startDate, s.startTime))
    errors.push(err("event.schedule", "event_end_before_start", "event end is before its start"));
  const schedule = {};
  for (const k of ["startDate", "endDate"])
    if (s[k] !== undefined) {
      for (const sub of Object.keys(isObj(s[k]) ? s[k] : {}))
        if (!["year", "month", "day"].includes(sub))
          errors.push(err(`event.schedule.${k}.${sub}`, "unknown_field",
            `event.schedule.${k}.${sub} is not an allowed field`));
      if (isObj(s[k])) schedule[k] = { year: s[k].year, month: s[k].month, day: s[k].day };
    }
  for (const k of ["startTime", "endTime"])
    if (s[k] !== undefined) {
      for (const sub of Object.keys(isObj(s[k]) ? s[k] : {}))
        if (!["hours", "minutes", "seconds"].includes(sub))
          errors.push(err(`event.schedule.${k}.${sub}`, "unknown_field",
            `event.schedule.${k}.${sub} is not an allowed field`));
      if (isObj(s[k])) schedule[k] = { hours: s[k].hours || 0, minutes: s[k].minutes || 0,
        ...(s[k].seconds ? { seconds: s[k].seconds } : {}) };
    }
  return title ? { title, schedule } : undefined;
}

function normalizeOffer(raw, errors) {
  if (!isObj(raw)) { errors.push(err("offer", "offer_not_object", "offer must be an object")); return undefined; }
  for (const k of Object.keys(raw))
    if (!["couponCode", "redeemOnlineUrl", "termsConditions"].includes(k))
      errors.push(err(`offer.${k}`, "unknown_field", `offer.${k} is not an allowed field`));
  const out = {};
  for (const [k, cap] of [["couponCode", 200], ["termsConditions", 1500]]) {
    if (raw[k] === undefined) continue;
    if (typeof raw[k] !== "string" || !raw[k].trim()) {
      errors.push(err(`offer.${k}`, "offer_field_invalid", `offer.${k} must be non-empty text`));
      continue;
    }
    if (raw[k].trim().length > cap)
      errors.push(err(`offer.${k}`, "offer_field_too_long",
        `offer.${k} over ${cap} chars (operator sanity cap, not a Google limit)`));
    out[k] = raw[k].trim();
  }
  if (raw.redeemOnlineUrl !== undefined) {
    if (!isPublicHttpsUrl(raw.redeemOnlineUrl))
      errors.push(err("offer.redeemOnlineUrl", "offer_url_not_public_https",
        "offer.redeemOnlineUrl must be a public https URL"));
    else out.redeemOnlineUrl = raw.redeemOnlineUrl;
  }
  if (!Object.keys(out).length && !errors.some(e => e.field.startsWith("offer")))
    errors.push(err("offer", "offer_empty",
      "OFFER posts need at least one of couponCode/redeemOnlineUrl/termsConditions"));
  return Object.keys(out).length ? out : undefined;
}

// Schedule time: an explicit offset is required. "2027-01-02T10:00" means
// different instants in the operator's browser and in the Worker (UTC), and
// an approval preview must name one unambiguous instant.
function normalizePublishAt(raw, now, errors, warnings) {
  if (raw === undefined || raw === null || raw === "") return null;
  if (typeof raw !== "string" || !/T\d{2}:\d{2}/.test(raw)) {
    errors.push(err("publish_at", "publish_at_invalid",
      "publish_at must be an ISO datetime with time and timezone, e.g. 2027-01-02T10:00:00+05:30"));
    return null;
  }
  if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(raw.trim())) {
    errors.push(err("publish_at", "publish_at_timezone_required",
      "publish_at needs an explicit timezone offset or Z; a naive local time is ambiguous"));
    return null;
  }
  const t = Date.parse(raw);
  if (!Number.isFinite(t)) {
    errors.push(err("publish_at", "publish_at_invalid", "publish_at must be an ISO datetime"));
    return null;
  }
  if (t < now - POST_OPERATOR_LIMITS.scheduleGraceMs)
    errors.push(err("publish_at", "publish_at_in_past", "publish_at is in the past"));
  else if (t > now + POST_OPERATOR_LIMITS.scheduleMaxDays * 864e5)
    errors.push(err("publish_at", "publish_at_too_far",
      `publish_at over ${POST_OPERATOR_LIMITS.scheduleMaxDays} days out`));
  else if (t - now < 5 * 60e3)
    warnings.push(warn("publish_at", "publish_at_soon",
      "publish_at is imminent; cron publishes on its next run after the due time, so the exact minute is not guaranteed"));
  return new Date(t).toISOString();
}

/** Validate + normalise one post draft into the exact Google post object the
 *  worker would hash-bind. Returns {ok, errors, warnings, post, publish_at,
 *  topic_type, summary_chars, summary_remaining}; post is null when errors
 *  exist so a half-valid draft can never be mistaken for a submittable one.
 *  `now` is injectable for tests; the worker re-checks timing at mint time. */
export function normalizePostDraft(draft, { now = Date.now() } = {}) {
  const errors = [], warnings = [];
  const fail = () => ({ ok: false, errors, warnings, post: null, publish_at: null,
    topic_type: null, summary_chars: 0,
    summary_remaining: POST_OPERATOR_LIMITS.summaryMax });
  if (!isObj(draft)) {
    errors.push(err("draft", "draft_not_object", "post draft must be an object"));
    return fail();
  }
  for (const k of Object.keys(draft)) {
    if (SERVER_MANAGED.has(k))
      errors.push(err(k, "server_managed_field",
        `${k} is set by Google and must be omitted from a new draft`));
    else if (!DRAFT_KEYS.has(k))
      errors.push(err(k, "unknown_field", `${k} is not an allowed draft field`));
  }

  const typeRaw = pickAliased(draft, "topicType", errors);
  let topicType = "STANDARD";
  if (typeRaw === undefined)
    warnings.push(warn("topicType", "topic_type_defaulted", "topicType omitted; defaulted to STANDARD"));
  else {
    topicType = TOPIC_ALIASES[enumNorm(typeRaw)] || enumNorm(typeRaw);
    if (!POST_TYPES.includes(topicType))
      errors.push(err("topicType", "topic_type_invalid",
        `topicType must be ${POST_TYPES.join("/")}`));
  }

  const summaryRaw = pickAliased(draft, "summary", errors);
  let summary = "";
  if (typeof summaryRaw !== "string")
    errors.push(err("summary", "summary_required", "summary is required text"));
  else {
    summary = summaryRaw.replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (summary.length < POST_OPERATOR_LIMITS.summaryMin)
      errors.push(err("summary", "summary_too_short",
        `summary must be at least ${POST_OPERATOR_LIMITS.summaryMin} characters`));
    if (summary.length > POST_OPERATOR_LIMITS.summaryMax)
      errors.push(err("summary", "summary_too_long",
        `summary over ${POST_OPERATOR_LIMITS.summaryMax} chars`));
  }

  const langRaw = pickAliased(draft, "languageCode", errors);
  let languageCode;
  if (langRaw !== undefined) {
    const parts = String(langRaw).trim().split("-");
    languageCode = parts.map((p, i) => i === 0 ? p.toLowerCase() : p.toUpperCase()).join("-");
    if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(languageCode))
      errors.push(err("languageCode", "language_invalid",
        "languageCode must be a BCP-47 language tag"));
  }

  const callToAction = normalizeCta(pickAliased(draft, "callToAction", errors), errors, warnings);
  const media = normalizeMedia(pickAliased(draft, "media", errors), errors, warnings);

  // Type-specific blocks must match the type: an event block on a STANDARD
  // post would be invisible-or-rejected at Google, never what was approved.
  const eventRaw = pickAliased(draft, "event", errors);
  const offerRaw = pickAliased(draft, "offer", errors);
  const alertRaw = pickAliased(draft, "alertType", errors);
  let event, offer, alertType;
  if (topicType === "EVENT") {
    if (eventRaw === undefined)
      errors.push(err("event", "event_required", "EVENT posts need an event {title, schedule}"));
    else event = normalizeEvent(eventRaw, errors);
  } else if (eventRaw !== undefined)
    errors.push(err("event", "event_type_mismatch", "event block is only allowed on EVENT posts"));
  if (topicType === "OFFER") {
    if (offerRaw === undefined)
      errors.push(err("offer", "offer_required", "OFFER posts need an offer block"));
    else offer = normalizeOffer(offerRaw, errors);
  } else if (offerRaw !== undefined)
    errors.push(err("offer", "offer_type_mismatch", "offer block is only allowed on OFFER posts"));
  if (topicType === "ALERT") {
    if (alertRaw === undefined)
      errors.push(err("alertType", "alert_type_required",
        "ALERT posts need an explicit alertType (ALERT_TYPE_UNSPECIFIED/COVID_19)"));
    else {
      alertType = enumNorm(alertRaw);
      if (!["ALERT_TYPE_UNSPECIFIED", "COVID_19"].includes(alertType))
        errors.push(err("alertType", "alert_type_invalid",
          "alertType must be ALERT_TYPE_UNSPECIFIED/COVID_19"));
    }
  } else if (alertRaw !== undefined)
    errors.push(err("alertType", "alert_type_mismatch", "alertType is only allowed on ALERT posts"));

  const publishAt = normalizePublishAt(pickAliased(draft, "publish_at", errors),
    now, errors, warnings);

  if (errors.length) return { ...fail(), topic_type: POST_TYPES.includes(topicType) ? topicType : null,
    summary_chars: summary.length,
    summary_remaining: POST_OPERATOR_LIMITS.summaryMax - summary.length };

  const post = { topicType, summary,
    ...(languageCode ? { languageCode } : {}),
    ...(callToAction ? { callToAction } : {}),
    ...(media ? { media } : {}),
    ...(event ? { event } : {}),
    ...(offer ? { offer } : {}),
    ...(alertType ? { alertType } : {}) };
  // Final gate: the exact validator the worker runs at mint + publish time.
  for (const m of validatePost(post))
    errors.push(err("post", "post_invalid", m));
  if (errors.length) return fail();
  return { ok: true, errors, warnings, post, publish_at: publishAt,
    topic_type: topicType, summary_chars: summary.length,
    summary_remaining: POST_OPERATOR_LIMITS.summaryMax - summary.length };
}

// --- Unified scheduled + published listing -----------------------------------

const timeMs = v => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : null; };
const isoOrNull = v => { const t = timeMs(v); return t === null ? null : new Date(t).toISOString(); };
const previewText = v => { const s = typeof v === "string" ? v : "";
  return { summary: s.slice(0, 500) || null, summary_truncated: s.length > 500 }; };

function compactCommon(post, now) {
  const p = isObj(post) ? post : {};
  const media = Array.isArray(p.media) ? p.media : [];
  return {
    topic_type: POST_TYPES.includes(p.topicType) ? p.topicType : (p.topicType ? "unknown" : null),
    ...previewText(p.summary),
    call_to_action: isObj(p.callToAction)
      ? { action_type: p.callToAction.actionType || null, url: p.callToAction.url || null } : null,
    media_count: media.length,
    media_urls: media.map(m => m?.sourceUrl).filter(u => typeof u === "string").slice(0, 10),
    has_event: !!p.event, has_offer: !!p.offer,
  };
}

/** One gbp_scheduled_posts row (post_json string or parsed post) -> operator
 *  row. Corrupt post_json fails closed to post_corrupt:true, never throws
 *  into a list view (same stance as proposals.publicProposal). */
export function compactScheduledPost(row, { now = Date.now() } = {}) {
  const r = isObj(row) ? row : {};
  let post = isObj(r.post) ? r.post : null, postCorrupt = false;
  if (!post && typeof r.post_json === "string") {
    try { post = JSON.parse(r.post_json); if (!isObj(post)) { post = null; postCorrupt = true; } }
    catch { postCorrupt = true; }
  } else if (!post && r.post_json !== undefined) postCorrupt = true;
  const status = SCHEDULED_POST_STATUSES.includes(r.status) ? r.status : "unknown";
  const publishAt = isoOrNull(r.publish_at);
  return {
    source: "scheduled",
    id: r.id ?? null, name: null,
    client_id: r.client_id ?? null, account_location: r.account_location ?? null,
    status, raw_status: r.status ?? null, state: null,
    ...compactCommon(post, now),
    ...(postCorrupt ? { post_corrupt: true } : {}),
    publish_at: publishAt,
    created_at: isoOrNull(r.created_at), published_at: isoOrNull(r.published_at),
    updated_at: null, search_url: null,
    attempts: Number.isFinite(Number(r.attempts)) && r.attempts !== undefined
      ? Number(r.attempts) : null,
    // result holds Google's response / the failure reason; redacted + capped.
    result_preview: r.result ? redactSecrets(String(r.result)).slice(0, 300) : null,
    due: status === "queued" && publishAt !== null && Date.parse(publishAt) <= now,
  };
}

/** One Google localPost (gbp_list_posts) -> operator row. State is reported
 *  as supplied: LIVE->live, REJECTED->rejected, PROCESSING->processing,
 *  anything else/missing -> unknown (never presented as live). */
export function compactPublishedPost(post, { clientId = null, accountLocation = null } = {}) {
  const p = isObj(post) ? post : {};
  const state = PUBLISHED_POST_STATES.includes(p.state) ? p.state : null;
  const name = typeof p.name === "string" ? p.name : null;
  return {
    source: "published",
    id: name ? name.split("/").pop() : null, name,
    client_id: clientId,
    // Name-derived location wins over caller attribution: a post fetched for
    // one location can never be relabelled as another's.
    account_location: (name && isPostName(name) ? name.split("/localPosts/")[0] : null) ||
      accountLocation || null,
    status: state ? state.toLowerCase() : "unknown",
    raw_status: p.state ?? null, state,
    ...compactCommon(p),
    publish_at: null,
    created_at: isoOrNull(p.createTime), published_at: isoOrNull(p.createTime),
    updated_at: isoOrNull(p.updateTime),
    search_url: typeof p.searchUrl === "string" && isPublicHttpsUrl(p.searchUrl)
      ? p.searchUrl : null,
    attempts: null, result_preview: null, due: false,
  };
}

const effectiveMs = r => timeMs(r.publish_at) ?? timeMs(r.published_at) ?? timeMs(r.created_at) ?? 0;
const tieBreak = (a, b) => String(a.id ?? a.name ?? "").localeCompare(String(b.id ?? b.name ?? ""));
function operatorRank(r) {
  if (r.due) return 0;
  if (r.status === "queued") return 1;
  if (r.status === "publishing") return 2;
  if (r.status === "failed") return 3;
  if (["live", "processing", "published"].includes(r.status)) return 4;
  return 5; // cancelled / rejected / unknown: history, not work
}
const SORTERS = {
  // Working order: due first, then upcoming queue, failures to fix, then
  // what is already live newest-first, dead history last.
  operator: (a, b) => (operatorRank(a) - operatorRank(b)) ||
    (operatorRank(a) <= 1 ? effectiveMs(a) - effectiveMs(b)
                           : effectiveMs(b) - effectiveMs(a)) || tieBreak(a, b),
  publish_asc: (a, b) => (effectiveMs(a) - effectiveMs(b)) || tieBreak(a, b),
  publish_desc: (a, b) => (effectiveMs(b) - effectiveMs(a)) || tieBreak(a, b),
  // Missing created_at sorts last in both directions, never as epoch-now.
  newest: (a, b) => ((timeMs(b.created_at) ?? -Infinity) -
    (timeMs(a.created_at) ?? -Infinity)) || tieBreak(a, b),
  oldest: (a, b) => ((timeMs(a.created_at) ?? Infinity) -
    (timeMs(b.created_at) ?? Infinity)) || tieBreak(a, b),
};

/** Merge/filter/sort scheduled-queue rows + published Google posts into one
 *  operator list. clientId/accountLocation scope the scheduled rows and
 *  attribute the published rows (gbp_list_posts is fetched per location, so
 *  pass only posts fetched for that scope; a name-derived location still
 *  overrides attribution). Unknown filter/sort fall back to all/operator (callers
 *  validate against POST_LIST_FILTERS/SORTS and 400 on junk, as the reviews
 *  endpoint does). `sampleCapped` mirrors the gbp paginate truncation flag:
 *  counts then cover the fetched sample only, and the note says so. */
export function listPostsOperator({ scheduled = [], published = [], filter = "all",
  status = null, topicType = null, q = "", clientId = null, accountLocation = null,
  from = null, to = null, sort = "operator", limit = 50, offset = 0,
  now = Date.now(), sampleCapped = false } = {}) {
  const rows = [
    ...(Array.isArray(scheduled) ? scheduled : []).map(r => compactScheduledPost(r, { now })),
    ...(Array.isArray(published) ? published : [])
      .map(p => compactPublishedPost(p, { clientId, accountLocation })),
  ];
  const counts = { total: rows.length,
    scheduled: rows.filter(r => r.source === "scheduled").length,
    published: rows.filter(r => r.source === "published").length,
    due: rows.filter(r => r.due).length, by_status: {}, by_topic_type: {} };
  for (const r of rows) {
    counts.by_status[r.status] = (counts.by_status[r.status] || 0) + 1;
    const t = r.topic_type || "unknown";
    counts.by_topic_type[t] = (counts.by_topic_type[t] || 0) + 1;
  }
  const useFilter = POST_LIST_FILTERS.includes(filter) ? filter : "all";
  const useSort = POST_LIST_SORTS.includes(sort) ? sort : "operator";
  let out = rows;
  if (useFilter === "scheduled" || useFilter === "published")
    out = out.filter(r => r.source === useFilter);
  else if (useFilter === "due") out = out.filter(r => r.due);
  else if (useFilter !== "all") out = out.filter(r => r.status === useFilter);
  if (status) out = out.filter(r => r.status === status);
  if (topicType) out = out.filter(r => r.topic_type === enumNorm(topicType));
  // Fail closed: a row whose client/location is unknown never appears in a
  // client- or location-scoped operator view.
  if (clientId) out = out.filter(r => r.client_id === clientId);
  if (accountLocation) out = out.filter(r => r.account_location === accountLocation);
  const fromMs = timeMs(from), toMs = timeMs(to);
  if (fromMs !== null) out = out.filter(r => effectiveMs(r) >= fromMs);
  if (toMs !== null) out = out.filter(r => effectiveMs(r) <= toMs);
  const needle = String(q || "").trim().toLowerCase().slice(0, 120);
  if (needle) out = out.filter(r => [r.summary, r.id, r.name, r.client_id,
    r.account_location, r.call_to_action?.url, r.topic_type, r.status]
    .filter(Boolean).join(" ").toLowerCase().includes(needle));
  out = [...out].sort(SORTERS[useSort]);
  const lim = clampInt(limit, 50, 1, POST_OPERATOR_LIMITS.listLimitMax);
  const off = clampInt(offset, 0, 0, 100000);
  return {
    posts: out.slice(off, off + lim),
    total_matching: out.length, offset: off, limit: lim,
    next_offset: off + lim < out.length ? off + lim : null,
    filter: useFilter, sort: useSort, counts, sample_capped: !!sampleCapped,
    note: sampleCapped
      ? "Counts and list cover fetched rows only (scan capped) — not profile totals."
      : "Counts and list cover the supplied scheduled + published rows only.",
  };
}

// --- Proposal payload builders ------------------------------------------------
// Output `proposal` is exactly the gbp_propose_write arguments / POST
// /proposals body {tool, payload, ttl_hours}. Payload keys match the worker's
// WRITE_PAYLOAD_KEYS exactly; approval_id is never inside a proposal.

const PROPOSAL_NOTE = "Proposal only — NOT an approval. Nothing executes until a human " +
  "approves with the approval token (POST /proposals/{id}/approve), which mints a " +
  "hash-bound, single-use, 15-minute approval for this exact payload.";

/** Human preview mirroring worker.approvalPreview's post lines, so what the
 *  operator shows before proposing matches what the approver later sees.
 *  The worker regenerates its own preview at proposal time; this copy is
 *  display-only and carries no authority. */
export function previewPostProposal(tool, payload) {
  const full = v => redactSecrets(typeof v === "string" ? v : JSON.stringify(v ?? null));
  const postLines = post => [
    `topicType=${post?.topicType || "STANDARD"}`,
    post?.languageCode ? `languageCode=${post.languageCode}` : null,
    post?.alertType ? `alertType=${post.alertType}` : null,
    `summary="${full(post?.summary ?? "")}"`,
    post?.callToAction ? `callToAction=${full(post.callToAction)}` : null,
    post?.media ? `media=${full(post.media)}` : null,
    post?.event ? `event=${full(post.event)}` : null,
    post?.offer ? `offer=${full(post.offer)}` : null,
  ].filter(Boolean).join(" ");
  switch (tool) {
    case "gbp_create_post":
      return `create post on ${payload.account_location}: ${postLines(payload.post)}`;
    case "gbp_schedule_post":
      return `schedule post on ${payload.account_location} at ${payload.publish_at}: ${postLines(payload.post)}`;
    case "gbp_update_post":
      return `update post ${payload.post_name} fields ${payload.update_mask}: ${postLines(payload.post)}`;
    case "gbp_delete_post":
      return `delete post ${payload.post_name}`;
    default: return full(payload);
  }
}

function proposalResult(tool, payload, ttlHours, warnings) {
  return { ok: true, errors: [], warnings,
    proposal: { tool, payload, ttl_hours: proposalTtlHours(ttlHours) },
    preview: previewPostProposal(tool, payload),
    // Same canonical form createProposal hashes; lets an operator dedupe or
    // diff proposals before submitting. The stored hash is still the worker's.
    canonical_payload: canonicalStringify({ tool, payload }),
    note: PROPOSAL_NOTE };
}
const proposalFail = (errors, warnings = []) =>
  ({ ok: false, errors, warnings, proposal: null, preview: null,
     canonical_payload: null, note: PROPOSAL_NOTE });

function checkBuilderInput(input, allowed, errors) {
  if (!isObj(input)) {
    errors.push(err("input", "input_not_object", "proposal input must be an object"));
    return false;
  }
  for (const k of Object.keys(input)) {
    if (k === "approval_id")
      errors.push(err(k, "approval_id_not_allowed",
        "approval_id must never be inside a proposal; approval is minted only by the human approver"));
    else if (!allowed.includes(k))
      errors.push(err(k, "unknown_field", `${k} is not an allowed field`));
  }
  return true;
}
function checkClient(input, errors) {
  const clientId = input.client_id ?? input.clientId;
  if (input.client_id !== undefined && input.clientId !== undefined &&
      input.client_id !== input.clientId)
    errors.push(err("client_id", "ambiguous_field", "client_id and clientId disagree"));
  if (!isClientId(clientId))
    errors.push(err("client_id", "client_id_invalid", "client_id must be a lowercase slug"));
  return clientId;
}

/** Draft -> create-now or schedule proposal. publish_at may ride on the
 *  draft or the builder input; both present and different is an error. */
export function buildPostProposal(input = {}, { now = Date.now() } = {}) {
  const errors = [];
  if (!checkBuilderInput(input, ["client_id", "clientId", "account_location",
      "accountLocation", "draft", "post", "publish_at", "publishAt",
      "ttl_hours", "ttlHours"], errors))
    return proposalFail(errors);
  const clientId = checkClient(input, errors);
  const accountLocation = input.account_location ?? input.accountLocation;
  if (input.account_location !== undefined && input.accountLocation !== undefined &&
      input.account_location !== input.accountLocation)
    errors.push(err("account_location", "ambiguous_field",
      "account_location and accountLocation disagree"));
  if (!isAccountLocation(accountLocation))
    errors.push(err("account_location", "account_location_invalid",
      "account_location must be accounts/{id}/locations/{id}"));
  if (input.draft !== undefined && input.post !== undefined &&
      safeJson(input.draft) !== safeJson(input.post))
    errors.push(err("draft", "ambiguous_field", "draft and post disagree; pass only one"));
  const draft = input.draft ?? input.post;
  const norm = normalizePostDraft(draft, { now });
  errors.push(...norm.errors);
  let publishAt = norm.publish_at;
  const outerPublish = input.publish_at ?? input.publishAt;
  if (outerPublish !== undefined) {
    const outerErrors = [], outerWarnings = [];
    const outerIso = normalizePublishAt(outerPublish, now, outerErrors, outerWarnings);
    errors.push(...outerErrors);
    norm.warnings.push(...outerWarnings);
    if (publishAt && outerIso && publishAt !== outerIso)
      errors.push(err("publish_at", "ambiguous_field",
        "draft publish_at and builder publish_at disagree"));
    publishAt = publishAt || outerIso;
  }
  if (errors.length) return proposalFail(errors, norm.warnings);
  const payload = publishAt
    ? { client_id: clientId, account_location: accountLocation,
        post: norm.post, publish_at: publishAt }
    : { client_id: clientId, account_location: accountLocation, post: norm.post };
  return proposalResult(publishAt ? "gbp_schedule_post" : "gbp_create_post",
    payload, input.ttl_hours ?? input.ttlHours, norm.warnings);
}

/** Draft -> update proposal for an existing post. The worker still requires
 *  a full valid post (summary included) even for a partial update, so the
 *  draft must carry one. update_mask defaults to exactly the fields present
 *  in the normalised post; an explicit mask naming an absent field is an
 *  error (a mask field with no value could clear live content), and fields
 *  present but outside an explicit mask are warned as not executing. */
export function buildUpdatePostProposal(input = {}, { now = Date.now() } = {}) {
  const errors = [];
  if (!checkBuilderInput(input, ["client_id", "clientId", "post_name", "postName",
      "draft", "post", "update_mask", "updateMask", "ttl_hours", "ttlHours"], errors))
    return proposalFail(errors);
  const clientId = checkClient(input, errors);
  const postName = input.post_name ?? input.postName;
  if (!isPostName(postName))
    errors.push(err("post_name", "post_name_invalid",
      "post_name must be accounts/{id}/locations/{id}/localPosts/{id}"));
  if (input.draft !== undefined && input.post !== undefined &&
      safeJson(input.draft) !== safeJson(input.post))
    errors.push(err("draft", "ambiguous_field", "draft and post disagree; pass only one"));
  const norm = normalizePostDraft(input.draft ?? input.post, { now });
  errors.push(...norm.errors);
  if (norm.publish_at)
    errors.push(err("publish_at", "publish_at_not_applicable",
      "an update cannot be scheduled; publish_at belongs to gbp_schedule_post"));
  let mask = null;
  const maskRaw = input.update_mask ?? input.updateMask;
  if (maskRaw !== undefined) {
    const parts = (Array.isArray(maskRaw) ? maskRaw : String(maskRaw).split(","))
      .map(s => String(s).trim()).filter(Boolean);
    mask = [...new Set(parts)];
    if (!mask.length)
      errors.push(err("update_mask", "update_mask_empty", "update_mask must name at least one field"));
    for (const f of mask)
      if (!POST_UPDATE_MASK_FIELDS.includes(f))
        errors.push(err("update_mask", "update_mask_invalid",
          `update_mask field ${f} is not allowed (${POST_UPDATE_MASK_FIELDS.join(",")})`));
  }
  if (errors.length) return proposalFail(errors, norm.warnings);
  const present = POST_UPDATE_MASK_FIELDS.filter(f => norm.post[f] !== undefined);
  const warnings = [...norm.warnings];
  if (mask) {
    for (const f of mask)
      if (norm.post[f] === undefined)
        errors.push(err("update_mask", "mask_field_missing_in_post",
          `update_mask names ${f} but the draft has no ${f}; refusing a mask that could clear live content`));
    const notExecuting = present.filter(f => !mask.includes(f));
    if (notExecuting.length)
      warnings.push(warn("update_mask", "fields_not_in_mask",
        `draft fields outside update_mask will NOT execute: ${notExecuting.join(",")}`));
    if (errors.length) return proposalFail(errors, warnings);
  } else mask = present;
  const payload = { client_id: clientId, post_name: postName,
    post: norm.post, update_mask: mask.join(",") };
  return proposalResult("gbp_update_post", payload,
    input.ttl_hours ?? input.ttlHours, warnings);
}

/** Existing post -> delete proposal. Deletion is approval-gated exactly like
 *  creation; this builder only shapes the payload. */
export function buildDeletePostProposal(input = {}) {
  const errors = [];
  if (!checkBuilderInput(input, ["client_id", "clientId", "post_name", "postName",
      "ttl_hours", "ttlHours"], errors))
    return proposalFail(errors);
  const clientId = checkClient(input, errors);
  const postName = input.post_name ?? input.postName;
  if (!isPostName(postName))
    errors.push(err("post_name", "post_name_invalid",
      "post_name must be accounts/{id}/locations/{id}/localPosts/{id}"));
  if (errors.length) return proposalFail(errors);
  return proposalResult("gbp_delete_post",
    { client_id: clientId, post_name: postName },
    input.ttl_hours ?? input.ttlHours, []);
}
