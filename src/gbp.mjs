// Google Business Profile API client — zero dependencies, fetch-based.
// Works in Cloudflare Workers and Node 18+. No secrets in code: pass tokens in.
import { isAccountName, isLocationName, isAccountLocation, isReviewId,
  isPostName, isMediaName, redactSecrets } from "./security.mjs";
export const SCOPE = "https://www.googleapis.com/auth/business.manage";
// Resource names are validated before interpolation into Google URLs so a
// caller-supplied identifier can never traverse to another API endpoint.
function need(ok, what) { if (!ok) { const e = new Error(`invalid ${what}`); e.code = "invalid_resource"; throw e; } }
const HOSTS = {
  account: "https://mybusinessaccountmanagement.googleapis.com/v1",
  info: "https://mybusinessbusinessinformation.googleapis.com/v1",
  v4: "https://mybusiness.googleapis.com/v4",
  perf: "https://businessprofileperformance.googleapis.com/v1",
  notif: "https://mybusinessnotifications.googleapis.com/v1",
};
export class GbpError extends Error {
  // Message carries only Google's error status/message, redacted + capped.
  // The raw body is deliberately not retained (it can echo request details).
  constructor(status, body) {
    const g = body?.error || {};
    const detail = redactSecrets(String(g.message || g.status || body?.error_description || "")).slice(0, 300);
    super(`GBP API ${status}${detail ? `: ${detail}` : ""}`);
    this.status = status; this.googleStatus = g.status || null;
  }
}
const netErr = () => { const e = new Error("Google API unreachable; retry later");
  e.code = "network"; e.retryable = true; return e; };
export async function refreshAccessToken({clientId, clientSecret, refreshToken}, fetchFn=fetch) {
  let r;
  try { r = await fetchFn("https://oauth2.googleapis.com/token", {method:"POST",
    headers:{"content-type":"application/x-www-form-urlencoded"}, signal: AbortSignal.timeout(10000),
    body:new URLSearchParams({client_id:clientId, client_secret:clientSecret, refresh_token:refreshToken, grant_type:"refresh_token"})}); }
  catch { throw netErr(); }
  let j; try { j = await r.json(); } catch { j = {}; }
  if(!r.ok || !j.access_token) {
    if (j.error === "invalid_grant") { const e = new Error("Google refresh token invalid/revoked; reconnect the client");
      e.code = "reconnect_required"; e.status = r.status; throw e; }
    throw new GbpError(r.status, j); }
  return j.access_token;
}
export function makeClient(accessToken, fetchFn=fetch) {
  async function req(method, url, body) {
    let r;
    try { r = await fetchFn(url,{method,headers:{authorization:`Bearer ${accessToken}`,"content-type":"application/json"},
      signal: AbortSignal.timeout(15000),
      body: body===undefined?undefined:JSON.stringify(body)}); }
    catch { throw netErr(); }
    const t = await r.text(); let j = {};
    if (t) { try { j = JSON.parse(t); } catch { if (r.ok) throw new GbpError(r.status, {error:{message:"non-JSON response from Google"}}); } }
    if(!r.ok) throw new GbpError(r.status,j); return j;
  }
  const qs = o => { const p=new URLSearchParams(); for(const [k,v] of Object.entries(o||{})) if(v!==undefined&&v!==null) (Array.isArray(v)?v:[v]).forEach(x=>p.append(k,x)); const s=p.toString(); return s?`?${s}`:""; };
  async function paginate(url, key, params={}, maxPages=20) {
    const out=[]; let pageToken, pages=0;
    do { const j=await req("GET",url+qs({...params,pageToken})); out.push(...(j[key]||[])); pageToken=j.nextPageToken; pages++; } while(pageToken&&pages<maxPages);
    out.truncated = !!pageToken; // callers must not present a capped scan as a total
    return out;
  }
  return {
    // --- read ---
    listAccounts: () => paginate(`${HOSTS.account}/accounts`,"accounts",{pageSize:50}),
    listLocations: (account, readMask="name,title,storefrontAddress,phoneNumbers,websiteUri,regularHours,categories,metadata") => {
      need(isAccountName(account), "account (accounts/{id})");
      return paginate(`${HOSTS.info}/${account}/locations`,"locations",{pageSize:100,readMask}); },
    getLocation: (location, readMask) => { need(isLocationName(location), "location (locations/{id})");
      return req("GET",`${HOSTS.info}/${location}${qs({readMask})}`); },
    listReviews: (accountLocation, {pageSize=50,orderBy="updateTime desc",maxPages=20}={}) => {
      need(isAccountLocation(accountLocation), "account_location");
      return paginate(`${HOSTS.v4}/${accountLocation}/reviews`,"reviews",{pageSize:clampPageSize(pageSize),orderBy},maxPages); },
    listReviewsPage: (accountLocation,{pageSize=20,pageToken,orderBy="updateTime desc"}={}) => {
      need(isAccountLocation(accountLocation), "account_location");
      return req("GET",`${HOSTS.v4}/${accountLocation}/reviews${qs({pageSize:clampPageSize(pageSize),pageToken,orderBy})}`); },
    getReview: (accountLocation, reviewId) => { need(isAccountLocation(accountLocation) && isReviewId(reviewId), "review reference");
      return req("GET",`${HOSTS.v4}/${accountLocation}/reviews/${encodeURIComponent(reviewId)}`); },
    listPosts: (accountLocation) => { need(isAccountLocation(accountLocation), "account_location");
      return paginate(`${HOSTS.v4}/${accountLocation}/localPosts`,"localPosts",{pageSize:100}); },
    listMedia: (accountLocation) => { need(isAccountLocation(accountLocation), "account_location");
      return paginate(`${HOSTS.v4}/${accountLocation}/media`,"mediaItems",{pageSize:100}); },
    listCustomerMedia: (accountLocation) => { need(isAccountLocation(accountLocation), "account_location");
      return paginate(`${HOSTS.v4}/${accountLocation}/customerMedia`,"mediaItems",{pageSize:100}); },
    performance: (location, metrics, start, end) => { // location = locations/{id}; dates YYYY-MM-DD
      need(isLocationName(location), "location (locations/{id})");
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start||"") || !/^\d{4}-\d{2}-\d{2}$/.test(end||""))
        { const e=new Error("performance start/end must be YYYY-MM-DD"); e.code="invalid_date_range"; throw e; }
      const [sy,sm,sd]=start.split("-"),[ey,em,ed]=end.split("-");
      return req("GET",`${HOSTS.perf}/${location}:fetchMultiDailyMetricsTimeSeries${qs({dailyMetrics:metrics,
        "dailyRange.startDate.year":sy,"dailyRange.startDate.month":sm,"dailyRange.startDate.day":sd,
        "dailyRange.endDate.year":ey,"dailyRange.endDate.month":em,"dailyRange.endDate.day":ed})}`); },
    searchKeywords: (location, startMonth, endMonth) => {
      need(isLocationName(location), "location (locations/{id})");
      if (!/^\d{4}-\d{2}$/.test(startMonth||"") || !/^\d{4}-\d{2}$/.test(endMonth||""))
        { const e=new Error("search keyword months must be YYYY-MM"); e.code="invalid_date_range"; throw e; }
      const [sy,sm]=startMonth.split("-"),[ey,em]=endMonth.split("-");
      return paginate(`${HOSTS.perf}/${location}/searchkeywords/impressions/monthly`,"searchKeywordsCounts",
        {pageSize:100,"monthlyRange.startMonth.year":sy,"monthlyRange.startMonth.month":sm,"monthlyRange.endMonth.year":ey,"monthlyRange.endMonth.month":em}); },
    getNotificationSetting: account => { need(isAccountName(account), "account (accounts/{id})");
      return req("GET",`${HOSTS.notif}/${account}/notificationSetting`); },
    // --- write (callers MUST approval-gate these; see worker) ---
    replyReview: (accountLocation, reviewId, comment) => {
      need(isAccountLocation(accountLocation) && isReviewId(reviewId), "review reference");
      return req("PUT",`${HOSTS.v4}/${accountLocation}/reviews/${encodeURIComponent(reviewId)}/reply`,{comment}); },
    deleteReply: (accountLocation, reviewId) => {
      need(isAccountLocation(accountLocation) && isReviewId(reviewId), "review reference");
      return req("DELETE",`${HOSTS.v4}/${accountLocation}/reviews/${encodeURIComponent(reviewId)}/reply`); },
    createPost: (accountLocation, post) => { need(isAccountLocation(accountLocation), "account_location");
      return req("POST",`${HOSTS.v4}/${accountLocation}/localPosts`,post); },
    updatePost: (postName, post, updateMask) => { need(isPostName(postName), "post_name");
      return req("PATCH",`${HOSTS.v4}/${postName}${qs({updateMask})}`,post); },
    deletePost: postName => { need(isPostName(postName), "post_name");
      return req("DELETE",`${HOSTS.v4}/${postName}`); },
    createMedia: (accountLocation, media) => { need(isAccountLocation(accountLocation), "account_location");
      return req("POST",`${HOSTS.v4}/${accountLocation}/media`,media); }, // {mediaFormat:"PHOTO",sourceUrl,locationAssociation:{category}}
    deleteMedia: mediaName => { need(isMediaName(mediaName), "media_name");
      return req("DELETE",`${HOSTS.v4}/${mediaName}`); },
    updateLocation: (location, patch, updateMask) => { need(isLocationName(location), "location (locations/{id})");
      return req("PATCH",`${HOSTS.info}/${location}${qs({updateMask,validateOnly:false})}`,patch); },
    updateAttributes: (location, attributes) => { need(isLocationName(location), "location (locations/{id})");
      return req("PATCH",`${HOSTS.info}/${location}/attributes${qs({attributeMask:attributes.map(a=>a.name).join(",")})}`,{attributes}); },
    setNotificationSetting: (account, pubsubTopic, types=["NEW_REVIEW","UPDATED_REVIEW","GOOGLE_UPDATE"]) => {
      need(isAccountName(account), "account (accounts/{id})");
      return req("PATCH",`${HOSTS.notif}/${account}/notificationSetting${qs({updateMask:"pubsubTopic,notificationTypes"})}`,
        {name:`${account}/notificationSetting`,pubsubTopic,notificationTypes:types}); },
  };
}
const clampPageSize = v => { const n = Math.trunc(Number(v));
  return Number.isFinite(n) ? Math.min(50, Math.max(1, n)) : 50; };
export function summarizeReviews(reviews) {
  const stars={ONE:1,TWO:2,THREE:3,FOUR:4,FIVE:5};
  const rated=reviews.filter(r=>stars[r.starRating]);
  const avg=rated.length?rated.reduce((s,r)=>s+stars[r.starRating],0)/rated.length:0;
  return {total:reviews.length, averageRating:+avg.toFixed(2),
    unreplied:reviews.filter(r=>!r.reviewReply).length,
    lowStarUnreplied:reviews.filter(r=>!r.reviewReply&&stars[r.starRating]<=3).length};
}

export function compactReview(r){const stars={ONE:1,TWO:2,THREE:3,FOUR:4,FIVE:5};return {
  review_id:(r.name||"").split("/").pop(), name:r.name, stars:stars[r.starRating]||null,
  reviewer:r.reviewer?.displayName||null, comment:(r.comment||"").slice(0,500),
  created_at:r.createTime||null, updated_at:r.updateTime||null,
  replied:!!r.reviewReply, reply:(r.reviewReply?.comment||"").slice(0,500)||null,
  reply_updated_at:r.reviewReply?.updateTime||null,
  reply_truncated:(r.reviewReply?.comment||"").length>500,
  comment_truncated:(r.comment||"").length>500};}
// OpenGMB-style guardrails (MIT, patterns only): block mechanical mistakes in replies.
export function replyGuardrails(text=""){const blocks=[];const t=String(text??"");
  if(/https?:\/\/|www\./i.test(t)||
     /\b[\w-]+(\.[\w-]+)*\.(com|in|net|org|io|co|me|ly|site|shop|online|info|biz|app|link|xyz)\b/i.test(t))
    blocks.push("link"); // bare domains (example.com, bit.ly/x) count as links too
  if(/[\w.+-]+@[\w-]+\.[\w.]+/.test(t))blocks.push("email");
  const noDates=t.replace(/\b\d{4}-\d{2}-\d{2}\b/g," "); // ISO dates are not phone numbers
  if(/(\+?\d[\d\s-]{8,}\d)/.test(noDates)||/\(\d{3,5}\)[\s-]?\d[\d\s-]{3,}\d/.test(noDates))
    blocks.push("phone");
  if(/#\w+/.test(t))blocks.push("hashtag");
  if(/\b(discounts?|coupons?|free offer)\b/i.test(t)||/%\s*off\b/i.test(t))blocks.push("offer");
  return blocks;}

// --- Performance / keyword normalizers (dashboard P0) -----------------------
// Google DailyMetric enum (Business Profile Performance API, verified against
// Google docs 2027-01-01): impressions split desktop/mobile x maps/search.
export const PERFORMANCE_METRICS = [
  "BUSINESS_IMPRESSIONS_DESKTOP_MAPS", "BUSINESS_IMPRESSIONS_DESKTOP_SEARCH",
  "BUSINESS_IMPRESSIONS_MOBILE_MAPS", "BUSINESS_IMPRESSIONS_MOBILE_SEARCH",
  "CALL_CLICKS", "BUSINESS_DIRECTION_REQUESTS", "WEBSITE_CLICKS",
];
const IMPRESSION_METRICS = new Set(PERFORMANCE_METRICS.slice(0, 4));
const numOr0 = v => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; };
/** Raw fetchMultiDailyMetricsTimeSeries JSON (or already-normalized demo
 *  shape) -> {metrics:{impressions,call_clicks,direction_requests,
 *  website_clicks}[,previous_week]}. Malformed/absent series -> null, never
 *  fabricated zeros for a response we could not read. A metric Google omits
 *  from an otherwise readable response counts as 0 for that period. */
export function normalizePerformance(raw) {
  if (!raw || typeof raw !== "object") return null;
  if (raw.metrics && typeof raw.metrics === "object") { // demo / pre-normalized
    const m = raw.metrics;
    if (!["impressions", "call_clicks", "direction_requests", "website_clicks"]
      .some(k => Number.isFinite(Number(m[k])))) return null;
    const out = { metrics: { impressions: numOr0(m.impressions), call_clicks: numOr0(m.call_clicks),
      direction_requests: numOr0(m.direction_requests), website_clicks: numOr0(m.website_clicks) } };
    if (raw.previous_week && typeof raw.previous_week === "object")
      out.previous_week = normalizePerformance({ metrics: raw.previous_week })?.metrics || undefined;
    return out;
  }
  const groups = raw.multiDailyMetricTimeSeries;
  if (!Array.isArray(groups) || !groups.length) return null;
  const metrics = { impressions: 0, call_clicks: 0, direction_requests: 0, website_clicks: 0 };
  let seen = 0;
  for (const g of groups) for (const s of (Array.isArray(g?.dailyMetricTimeSeries) ? g.dailyMetricTimeSeries : [])) {
    const metric = s?.dailyMetric;
    if (!PERFORMANCE_METRICS.includes(metric)) continue;
    const values = s?.timeSeries?.datedValues;
    if (!Array.isArray(values)) continue;
    seen++;
    const total = values.reduce((sum, d) => sum + numOr0(d?.value), 0);
    if (IMPRESSION_METRICS.has(metric)) metrics.impressions += total;
    else if (metric === "CALL_CLICKS") metrics.call_clicks += total;
    else if (metric === "BUSINESS_DIRECTION_REQUESTS") metrics.direction_requests += total;
    else if (metric === "WEBSITE_CLICKS") metrics.website_clicks += total;
  }
  return seen ? { metrics } : null;
}
/** Raw searchKeywordsCounts rows (or demo [{keyword,impressions}]) ->
 *  [{keyword,impressions,below_threshold?}] sorted desc. Threshold rows
 *  (Google hides low counts) keep impressions:null — never shown as 0. */
export function normalizeKeywords(raw) {
  if (!Array.isArray(raw)) return [];
  const rows = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const keyword = String(r.keyword ?? r.searchKeyword ?? "").trim().slice(0, 200);
    if (!keyword) continue;
    if (r.insightsValue && typeof r.insightsValue === "object") {
      if (r.insightsValue.value !== undefined && r.insightsValue.value !== null)
        rows.push({ keyword, impressions: numOr0(r.insightsValue.value) });
      else rows.push({ keyword, impressions: null, below_threshold: true,
        ...(r.insightsValue.threshold ? { threshold: String(r.insightsValue.threshold).slice(0, 40) } : {}) });
    } else if (Number.isFinite(Number(r.impressions)))
      rows.push({ keyword, impressions: numOr0(r.impressions) });
  }
  return rows.sort((a, b) => (b.impressions ?? -1) - (a.impressions ?? -1));
}
