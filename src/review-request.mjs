// Review-request kit (dashboard-features P0): the compliant way to ask.
//
// Legal wedge, by construction (docs/research/2027-01-02-legal.md):
// - One link, same ask for every customer. No star-gating (never filter by
//   sentiment before the ask), no incentives, no "5-star" pressure, no
//   staff-name/quota asks. lintReviewRequest() rejects copy that breaks
//   this, so a custom message cannot quietly become a gated funnel.
// - Link source of truth is Google itself: Location.metadata.newReviewUri
//   from the Business Information API. Fallback is the long-lived
//   writereview?placeid= form built from metadata.placeId. Anything else
//   (Maps share links, caller-invented URLs) is refused, never guessed.
// - This module only *prepares* share artefacts (copy text, wa.me/sms/
//   mailto links, QR payload). It sends nothing: the human shares it, so
//   no bulk-messaging or consent surface is created here.
import { isPublicHttpsUrl } from "./security.mjs";

export const REVIEW_REQUEST_LANGUAGES = ["en", "hinglish", "hi"];

// Place IDs are opaque; Google says length varies with no maximum. Accept
// the documented charset, bounded so a junk value cannot bloat a URL.
export const isPlaceId = v => typeof v === "string" &&
  /^[A-Za-z0-9_-]{10,255}$/.test(v.trim());

const GOOGLE_REVIEW_HOSTS = new Set(["g.page", "search.google.com",
  "www.google.com", "maps.google.com", "google.com"]);

/** Validate a Google-issued review URI. https + Google host only; a
 *  lookalike host or an open-redirect shape is rejected outright. */
export function validReviewUri(v) {
  if (typeof v !== "string" || !isPublicHttpsUrl(v)) return null;
  let u; try { u = new URL(v); } catch { return null; }
  if (!GOOGLE_REVIEW_HOSTS.has(u.hostname.toLowerCase())) return null;
  if (u.username || u.password) return null;
  return u.toString();
}

export const writereviewUrl = placeId => isPlaceId(placeId)
  ? `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId.trim())}`
  : null;

/** Derive the review link for one GBP location object (Business
 *  Information API shape). Returns {review_url, source, place_id,
 *  maps_url} or {review_url:null, reason} — honest unknown, never a
 *  fabricated link. */
export function reviewLinkFromLocation(loc) {
  const meta = (loc && typeof loc === "object" && loc.metadata &&
    typeof loc.metadata === "object") ? loc.metadata : {};
  const placeId = isPlaceId(meta.placeId) ? meta.placeId.trim() : null;
  const mapsUrl = validReviewUri(meta.mapsUri);
  const issued = validReviewUri(meta.newReviewUri);
  if (issued) return { review_url: issued, source: "google_new_review_uri",
    place_id: placeId, maps_url: mapsUrl };
  const built = writereviewUrl(placeId);
  if (built) return { review_url: built, source: "place_id_writereview",
    place_id: placeId, maps_url: mapsUrl };
  return { review_url: null, source: null, place_id: placeId,
    maps_url: mapsUrl,
    reason: "Google returned neither metadata.newReviewUri nor a valid " +
      "metadata.placeId for this location (unverified or newly created " +
      "profiles often have neither yet). Use the profile's own " +
      "\"Ask for reviews\" link until Google populates metadata." };
}

// Copy that would break Google review policy / FTC rules. Checked on any
// message this kit emits and available to lint operator-customised copy.
const BANNED = [
  [/\b5[-\s]?stars?\b|\bfive[-\s]?stars?\b/i, "asks for a 5-star rating"],
  [/\bif you (were|are) (happy|satisfied|pleased)\b/i, "gates the ask on satisfaction"],
  [/\b(happy|satisfied) customers? only\b/i, "gates the ask on satisfaction"],
  [/\b(discount|free|gift|voucher|coupon|cashback|reward|prize|win)\b[^.]{0,40}\breview\b/i,
    "offers an incentive for a review"],
  [/\breview\b[^.]{0,40}\b(discount|free|gift|voucher|coupon|cashback|reward|prize)\b/i,
    "offers an incentive for a review"],
  [/\bmention (my|our|the staff|staff member)\b/i, "asks the review to name staff"],
  [/\bpositive review\b/i, "asks for a positive review"],
];
export function lintReviewRequest(text) {
  const s = String(text || "");
  const issues = [];
  for (const [re, why] of BANNED) if (re.test(s)) issues.push(why);
  return { ok: issues.length === 0, issues: [...new Set(issues)] };
}

const cleanName = v => String(v || "").replace(/\s+/g, " ").trim().slice(0, 80);

const MESSAGES = {
  en: (name, url) => `Thanks for visiting ${name}. If you have a minute, ` +
    `an honest Google review helps other customers find us: ${url}`,
  hinglish: (name, url) => `${name} mein aane ke liye dhanyavaad. ` +
    `Ek minute mile to Google par honest review likh dijiye, dusre ` +
    `customers ko madad milegi: ${url}`,
  hi: (name, url) => `${name} में आने के लिए धन्यवाद। एक मिनट मिले तो ` +
    `Google पर ईमानदार समीक्षा लिख दीजिए, दूसरे ग्राहकों को मदद मिलेगी: ${url}`,
};

/** Build the full share kit for a location. `language` en|hinglish|hi
 *  (unknown falls back to en, labelled). Nothing is sent anywhere. */
export function reviewRequestKit(loc, { language = "en", businessName } = {}) {
  const link = reviewLinkFromLocation(loc);
  const lang = REVIEW_REQUEST_LANGUAGES.includes(language) ? language : "en";
  const name = cleanName(businessName || loc?.title) || "our business";
  if (!link.review_url)
    return { ...link, business_name: name, language: lang, message: null,
      share: null, qr_payload: null, compliance: COMPLIANCE };
  const message = MESSAGES[lang](name, link.review_url);
  const lint = lintReviewRequest(message);
  // Defence in depth: our own templates must always pass the lint; if a
  // business name itself trips it (e.g. "Free Gift Store"), still return
  // the kit but surface the flag instead of silently shipping gated copy.
  const enc = encodeURIComponent(message);
  return { ...link, business_name: name, language: lang, message,
    share: {
      whatsapp_url: `https://wa.me/?text=${enc}`,
      sms_url: `sms:?&body=${enc}`,
      mailto_url: `mailto:?subject=${encodeURIComponent(`How was your visit to ${name}?`)}&body=${enc}`,
    },
    // QR rendering is deliberately not faked with a third-party image API
    // (that would leak the link and break offline/PWA use). The payload is
    // the link itself; Google's profile UI and any QR generator render it.
    qr_payload: link.review_url,
    compliance: COMPLIANCE,
    lint };
}

export const COMPLIANCE = Object.freeze({
  same_ask_for_everyone: true,
  star_gating: false,
  incentives: false,
  note: "Ask every customer the same way, in person or after a real " +
    "visit. Never filter by sentiment, offer anything for a review, or " +
    "ask for a specific rating — Google removes such reviews and can " +
    "restrict the profile. This kit prepares links only; a human shares " +
    "them. Paid SMS/WhatsApp sending is not included.",
});
