// Competitor snapshot — PUBLIC data only, supplied by caller or demo sample.
// Never scrapes Google; every row is labelled with its source. Use for honest
// "competitor has X, you have Y" pitch/report lines, not invented numbers.
export function competitorSnapshot({ you, competitors = [] } = {}) {
  const norm = (c, isYou) => ({
    name: c.name || "unknown", is_you: !!isYou,
    rating: c.rating ?? null, reviews: c.reviews ?? null,
    photos: c.photos ?? null, has_website: !!c.website, posts_last_30d: c.posts_last_30d ?? null,
    source: c.source || "caller-supplied public data", as_of: c.as_of || null,
  });
  const rows = [norm(you || {}, true), ...competitors.map(c => norm(c, false))]
    .sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0) || (b.reviews ?? 0) - (a.reviews ?? 0));
  const y = rows.find(r => r.is_you);
  const gaps = [];
  for (const c of rows.filter(r => !r.is_you)) {
    if (c.rating != null && y.rating != null && c.rating > y.rating)
      gaps.push(`${c.name} rates ${c.rating}★ vs your ${y.rating}★ (${c.source}).`);
    if (c.reviews != null && y.reviews != null && c.reviews > y.reviews)
      gaps.push(`${c.name} has ${c.reviews} reviews vs your ${y.reviews} — review volume gap ${c.reviews - y.reviews}.`);
    if (c.has_website && !y.has_website) gaps.push(`${c.name} links a website; your profile has none.`);
    if (c.photos != null && y.photos != null && c.photos > y.photos)
      gaps.push(`${c.name} shows ${c.photos} photos vs your ${y.photos}.`);
  }
  return { rows, your_rank_by_rating: rows.indexOf(y) + 1, gaps,
    disclaimer: "Public/caller-supplied data only, labelled per row. Verify live on Google Maps before quoting to a client." };
}
export const DEMO_COMPETITORS = {
  you: { name: "Demo Café", rating: 4.0, reviews: 6, photos: 3, website: "https://example.com", source: "demo sample" },
  competitors: [
    { name: "Rival Beans (sample)", rating: 4.6, reviews: 212, photos: 84, website: "https://example.org", posts_last_30d: 4, source: "demo sample" },
    { name: "Corner Brew (sample)", rating: 4.2, reviews: 96, photos: 41, website: null, posts_last_30d: 1, source: "demo sample" },
  ],
};
