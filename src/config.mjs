// Product name lives ONLY here (plus package.json/README title) — rename in one place.
export const APP_NAME = "OpenGBiz";
export const APP_TAGLINE = "Free, agent-first Google Business Profile management on Cloudflare.";
export const VERSION = "2.35.0";

// Commercial constants — single source for landing/start pricing + funnel.
// Hosted checkout is not live yet; these are published launch prices and the
// start flow is a WhatsApp/waitlist funnel until payments are approved.
export const WHATSAPP_NUMBER = "916262812849";
// Canonical hosted origin + real support mailbox. These exact values go on
// the Google OAuth consent screen (homepage/privacy/terms/support email);
// never ship placeholders there — verification rejects them.
export const SITE_ORIGIN = "https://opengbiz.arpitbajpai.io";
export const SUPPORT_EMAIL = "hello@arpitbajpai.io";
export const PLANS = [
  { id: "solo", name: "Solo", usd: 12, inr: 499, locations: 1, blurb: "One location, handled properly." },
  { id: "growth", name: "Growth", usd: 29, inr: 1199, locations: 5, blurb: "Up to 5 locations in one queue." },
  { id: "agency", name: "Agency", usd: 79, inr: 3499, locations: 25, blurb: "Up to 25 client locations." },
];
export const waLink = (text) => `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(text)}`;
