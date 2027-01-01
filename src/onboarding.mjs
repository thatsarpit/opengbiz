// Client onboarding checklist/status + token-expiry alerts data. Pure functions.
import { isPublicHttpsUrl } from "./security.mjs";
export function onboardingStatus({ client, token, accounts = null, locations = null, reviewsOk = null } = {}) {
  const steps = [
    { id: "connected", label: "Google account connected (OAuth consent)", done: !!client && !client.revoked,
      next: "Mint a signed single-use link via POST /connect-link (approval bearer) and send that URL; client clicks Allow." },
    { id: "token_healthy", label: "Refresh token healthy (not expiring)", done: !!token && !/reconnect_soon/.test(token.token_warning || ""),
      next: token?.app_status === "testing"
        ? "Testing-mode tokens expire ~7 days after connect — publish/verify the Google app, or reconnect weekly."
        : "Reconnect the client account." },
    { id: "accounts_visible", label: "GBP account/location group visible", done: Array.isArray(accounts) && accounts.length > 0,
      next: "Client must invite the connected Google account as Manager, or connect the owning account." },
    { id: "locations_visible", label: "Location(s) visible", done: Array.isArray(locations) && locations.length > 0,
      next: "Check location is verified on Google and under the connected account group." },
    { id: "reviews_readable", label: "Reviews readable via API", done: reviewsOk === true,
      next: "Verify GBP API access approved for the Google Cloud project and location is verified." },
  ];
  const done = steps.filter(s => s.done).length;
  return { client_id: client?.id || null, label: client?.label || null,
    progress: `${done}/${steps.length}`, ready: done === steps.length,
    steps, next_step: steps.find(s => !s.done)?.next || "Ready: run profile audit + first weekly report." };
}
export function tokenAlerts(clients = []) {
  return clients.filter(c => c.token_warning).map(c => ({
    client_id: c.id, label: c.label, warning: c.token_warning,
    token_expires_at_approx: c.token_expires_at_approx || null,
    action: /reconnect_soon/.test(c.token_warning)
      ? "Reconnect now: mint a signed single-use link via POST /connect-link (approval bearer) before API calls start failing."
      : "Plan reconnect or publish/verify Google app before the 7-day Testing expiry.",
  }));
}
export const MEDIA_CATEGORIES = ["COVER", "PROFILE", "LOGO", "EXTERIOR", "INTERIOR", "PRODUCT", "AT_WORK", "FOOD_AND_DRINK", "MENU", "COMMON_AREA", "ROOMS", "TEAMS", "ADDITIONAL"];
export function validateMedia(media = {}) {
  const errors = [];
  const url = media.sourceUrl || media.source_url;
  // SSRF guard: Google fetches this URL, so it must be a public https FQDN/IP —
  // no localhost/private/link-local literals, credentials, or odd ports.
  if (!isPublicHttpsUrl(url)) errors.push("sourceUrl must be a public https URL Google can fetch");
  if (media.mediaFormat && media.mediaFormat !== "PHOTO") errors.push("only PHOTO supported in v1");
  const cat = media.locationAssociation?.category || media.category;
  if (cat && !MEDIA_CATEGORIES.includes(cat)) errors.push(`category must be one of ${MEDIA_CATEGORIES.join("/")}`);
  return { errors, normalized: errors.length ? null : {
    mediaFormat: "PHOTO", sourceUrl: url,
    locationAssociation: { category: cat || "ADDITIONAL" },
    ...(media.description ? { description: String(media.description).slice(0, 500) } : {}) } };
}
