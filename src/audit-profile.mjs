// Profile completeness audit — pure function over a GBP location + media/posts/reviews.
// Score 0-100 with explicit missing items + fixes. No invented data: unknown = missing.
export function profileAudit({ location = {}, media = [], posts = [], reviews = [] } = {}) {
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
  const photos = media.filter(m => (m.mediaFormat || "PHOTO") === "PHOTO").length;
  add("photos", "Photos (10+)", 15, photos >= 10, `Only ${photos} photo(s) found. Add 10+: exterior, interior, products/food, team.`);
  add("logo_cover", "Logo + cover photo", 5,
    ["LOGO", "COVER"].every(cat => media.some(m => m.locationAssociation?.category === cat)),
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
    photos_found: photos, unreplied_reviews: unreplied };
}
