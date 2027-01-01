// Profile completeness audit — pure function over a GBP location + media/posts/reviews.
// Score 0-100 with explicit missing items + fixes. No invented data: unknown = missing.
export function profileAudit({ location = {}, media = null, posts = [], reviews = [] } = {}) {
  const mediaList = Array.isArray(media) ? media : [];
  const checks = [];
  const add = (id, label, weight, ok, fix) => checks.push({ id, label, weight, ok: !!ok, ...(ok ? {} : { fix }) });
  add("title", "Business name", 5, location.title, "Set exact business name as on signage.");
  add("categories", "Primary category", 10, location.categories?.primaryCategory || location.categories?.length,
    "Set the most specific primary category; add secondary categories.");
  add("address", "Address / service area", 10, location.storefrontAddress || location.serviceArea,
    "Add storefront address or service-area so Maps can rank you locally.");
  add("phone", "Phone number", 10, location.phoneNumbers?.primaryPhone || location.phone,
    "Add a reachable primary phone.");
  add("website", "Website link", 10, location.websiteUri, "Add website/booking link — profiles without one lose clicks to competitors.");
  add("hours", "Opening hours", 10, location.regularHours?.periods?.length || location.hours,
    "Add regular hours for all 7 days; wrong hours cause 1-star reviews.");
  add("description", "Description (750 chars)", 10, (location.profile?.description || location.description || "").length >= 100,
    "Write 300-750 chars: what you do, area served, specialities, in customer language.");
  const photos = mediaList.filter(m => (m.mediaFormat || "PHOTO") === "PHOTO").length;
  add("photos", "Photos (10+)", 15, photos >= 10, `Only ${photos} photo(s) found. Add 10+: exterior, interior, products/food, team.`);
  add("logo_cover", "Logo + cover photo", 5,
    ["LOGO", "COVER"].every(cat => mediaList.some(m => m.locationAssociation?.category === cat)),
    "Upload logo and a cover photo so the profile looks claimed and trusted.");
  add("posts", "Recent Google post (30d)", 5, posts.some(p => {
      const t = Date.parse(p.createTime || p.created_at || 0);
      const age = Date.now() - t; return t && age >= 0 && age < 30 * 864e5; }),
    "Publish a post/offer/update at least monthly — stale profiles rank lower.");
  const unreplied = reviews.filter(r => !r.reviewReply && !r.replied).length;
  add("replies", "Reviews replied", 10, reviews.length > 0 && unreplied === 0,
    reviews.length ? `${unreplied} unreplied review(s). Reply to all, low-star first.` : "No reviews yet — set up a review QR/link for happy customers.");
  const score = checks.reduce((s, c) => s + (c.ok ? c.weight : 0), 0);
  return { score, grade: score >= 85 ? "strong" : score >= 60 ? "ok" : score >= 40 ? "weak" : "critical",
    checks, missing: checks.filter(c => !c.ok).map(c => ({ id: c.id, fix: c.fix })),
    photos_found: Array.isArray(media) ? photos : null, unreplied_reviews: unreplied,
    completeness: locationCompleteness(location,
      { photosCount: Array.isArray(media) ? photos : null }) };
}

/** Location/profile completeness score — pure function over the location
 *  fields Google returned. Honest unknowns: a field absent from the payload
 *  (e.g. not in the readMask, or media never fetched) is "unknown" and is
 *  excluded from the score denominator instead of counted as missing; a
 *  field present-but-empty is "missing". `score` is earned/known weight;
 *  `coverage` says how much of the profile could actually be judged. */
export function locationCompleteness(location = {}, { photosCount = null } = {}) {
  const loc = location && typeof location === "object" ? location : {};
  const has = (...keys) => keys.some(k => k in loc);
  const fields = [];
  const add = (id, label, weight, state, detail) =>
    fields.push({ id, label, weight, state, ...(detail ? { detail } : {}) });
  const judge = (known, present) => !known ? "unknown" : present ? "present" : "missing";

  add("name", "Business name", 10, judge(has("title"), !!String(loc.title || "").trim()),
    loc.title || undefined);
  const cats = loc.categories;
  const catCount = Array.isArray(cats) ? cats.length
    : (cats?.primaryCategory ? 1 : 0) + (cats?.additionalCategories?.length || 0);
  add("categories", "Categories", 15, judge(has("categories"), catCount > 0),
    catCount ? `${catCount} categor${catCount === 1 ? "y" : "ies"}` : undefined);
  add("phone", "Phone", 15, judge(has("phoneNumbers", "phone"),
    !!(loc.phoneNumbers?.primaryPhone || loc.phone)));
  add("website", "Website", 15, judge(has("websiteUri"), !!loc.websiteUri), loc.websiteUri || undefined);
  const periods = loc.regularHours?.periods;
  add("hours", "Opening hours", 15, judge(has("regularHours", "hours"),
    !!(periods?.length || loc.hours)),
    periods?.length ? `${periods.length} period(s)` : undefined);
  const desc = loc.profile?.description ?? loc.description;
  add("description", "Description", 10,
    judge(has("profile", "description"), String(desc || "").trim().length >= 100),
    desc !== undefined ? `${String(desc || "").length} chars (aim 300-750)` : undefined);
  add("address", "Address / service area", 10,
    judge(has("storefrontAddress", "serviceArea"), !!(loc.storefrontAddress || loc.serviceArea)));
  add("photos", "Photos (10+)", 10,
    photosCount === null || photosCount === undefined ? "unknown"
      : photosCount >= 10 ? "present" : "missing",
    photosCount === null || photosCount === undefined ? "media not fetched"
      : `${photosCount} photo(s) found`);
  const known = fields.filter(f => f.state !== "unknown");
  const knownWeight = known.reduce((s, f) => s + f.weight, 0);
  const earned = known.filter(f => f.state === "present").reduce((s, f) => s + f.weight, 0);
  const totalWeight = fields.reduce((s, f) => s + f.weight, 0);
  return {
    score: knownWeight ? Math.round((earned / knownWeight) * 100) : null,
    coverage: Math.round((knownWeight / totalWeight) * 100),
    fields,
    unknown_fields: fields.filter(f => f.state === "unknown").map(f => f.id),
    missing_fields: fields.filter(f => f.state === "missing").map(f => f.id),
    note: knownWeight === totalWeight
      ? "All fields judged from fetched data."
      : "Unknown fields were not fetched and are excluded from the score, not counted as missing.",
  };
}
