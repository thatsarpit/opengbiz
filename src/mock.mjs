// Demo/mock data — no Google account, no secrets, no network.
// Lets anyone try the MCP tools + report generator before Google API approval.
// Clearly fictional business; never mix with real client data.
const now = Date.now(), day = 864e5;
const iso = d => new Date(now - d * day).toISOString();
export const DEMO_CLIENT = { id: "demo", label: "Demo Café (sample data)", demo: true };
export const DEMO_ACCOUNT = "accounts/demo";
export const DEMO_LOCATION = "locations/demo-cafe";
export const DEMO_ACCOUNT_LOCATION = "accounts/demo/locations/demo-cafe";
export const demoReviews = [
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d1`, starRating: "FIVE", reviewer: { displayName: "Priya S." }, comment: "Great coffee and calm place to work.", createTime: iso(1), updateTime: iso(1) },
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d2`, starRating: "FOUR", reviewer: { displayName: "Rohan M." }, comment: "Good food, parking is tight on weekends.", createTime: iso(2), updateTime: iso(2), reviewReply: { comment: "Thank you! Weekend parking tip noted.", updateTime: iso(2) } },
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d3`, starRating: "FIVE", reviewer: { displayName: "Ananya K." }, comment: "Best masala dosa in the area.", createTime: iso(3), updateTime: iso(3) },
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d4`, starRating: "TWO", reviewer: { displayName: "Vikram T." }, comment: "Waited 25 minutes for our order.", createTime: iso(4), updateTime: iso(4) },
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d5`, starRating: "FIVE", reviewer: { displayName: "Sara D." }, comment: "Lovely staff, will come back.", createTime: iso(9), updateTime: iso(9), reviewReply: { comment: "Thank you Sara, see you soon!", updateTime: iso(8) } },
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d6`, starRating: "THREE", reviewer: { displayName: "Imran A." }, comment: "Average. Music was too loud.", createTime: iso(12), updateTime: iso(12) },
  { name: `${DEMO_ACCOUNT_LOCATION}/reviews/d7`, starRating: "FIVE", reviewer: { displayName: "Kavita R." }, comment: "Khana bahut accha tha, jagah bhi mast hai.", createTime: iso(1), updateTime: iso(1) },
];
export const demoLocation = {
  name: DEMO_LOCATION, title: "Demo Café",
  categories: { primaryCategory: { displayName: "Café" } },
  storefrontAddress: { locality: "Sample City", postalCode: "000000" },
  phoneNumbers: { primaryPhone: "+91 00000 00000" },
  websiteUri: "https://example.com",
  regularHours: { periods: [{ openDay: "MONDAY", openTime: { hours: 9 }, closeDay: "MONDAY", closeTime: { hours: 22 } }] },
  profile: { description: "" }, // intentionally incomplete so audit shows a real gap
  metadata: { placeId: "ChIJdemoSamplePlaceId00000" }, // sample only; review link is illustrative
};
export const demoMedia = [
  { name: `${DEMO_ACCOUNT_LOCATION}/media/m1`, mediaFormat: "PHOTO", locationAssociation: { category: "EXTERIOR" } },
  { name: `${DEMO_ACCOUNT_LOCATION}/media/m2`, mediaFormat: "PHOTO", locationAssociation: { category: "INTERIOR" } },
  { name: `${DEMO_ACCOUNT_LOCATION}/media/m3`, mediaFormat: "PHOTO", locationAssociation: { category: "FOOD_AND_DRINK" } },
];
export const demoPosts = [
  { name: `${DEMO_ACCOUNT_LOCATION}/localPosts/p1`, summary: "Weekend brunch, Sat–Sun 9am–1pm.", state: "LIVE", createTime: iso(5) },
];
export const demoPerformance = {
  demo: true, note: "Sample numbers, not real Google data.",
  metrics: { impressions: 1840, call_clicks: 96, direction_requests: 214, website_clicks: 158 },
  previous_week: { impressions: 1620, call_clicks: 81, direction_requests: 190, website_clicks: 141 },
};
export const demoKeywords = [
  { keyword: "cafe near me", impressions: 412 }, { keyword: "demo cafe", impressions: 268 },
  { keyword: "masala dosa near me", impressions: 151 }, { keyword: "work friendly cafe", impressions: 97 },
];
export function demoClient() {
  return {
    listAccounts: async () => [{ name: DEMO_ACCOUNT, accountName: "Demo Café (sample)", type: "LOCATION_GROUP", role: "MANAGER" }],
    listLocations: async () => [demoLocation],
    getLocation: async () => demoLocation,
    listReviews: async () => demoReviews,
    listPosts: async () => demoPosts,
    listMedia: async () => demoMedia,
    performance: async () => demoPerformance,
    searchKeywords: async () => demoKeywords,
  };
}
export const isDemo = clientId => clientId === "demo";
// Fictional client roster for the demo dashboard's clients list. Sample only:
// statuses illustrate connected / onboarding / token-expiring states.
export const demoClients = [
  { id: "demo", label: "Demo Café (sample data)", status: "Connected",
    detail: "1 location · replies approval-gated", rating: 4.14, unreplied: 5, progress: "5/5" },
  { id: "sample-dental", label: "Sample Dental Studio", status: "Onboarding",
    detail: "Connect link sent, awaiting Allow click", rating: null, unreplied: null, progress: "1/5" },
  { id: "sample-salon", label: "Sample Salon & Spa", status: "Token expiring",
    detail: "Testing-mode token — reconnect or verify the Google app", rating: 4.6, unreplied: 2, progress: "5/5" },
];
