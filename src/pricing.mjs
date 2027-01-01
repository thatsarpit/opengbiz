// Regional (PPP) pricing — single price book for landing, /start and checkout.
// Four purchasing-power bands vs USD base (Solo $12/mo annual): A full
// (US/UK/EU/AU/CA/JP/SG/AE), B ~0.7 (BR/MX/PL/TR/ZA/MY/TH), C ~0.5
// (IN/PH/ID/VN/KE), D ~0.4 (NG/PK/BD/NP/EG). Charm-rounded per currency,
// never live FX, so checkout can verify the exact amount.
// Anti-arbitrage: cf.country only previews; charged band is re-derived from
// billing country at checkout (card-issuer country is rail tie-breaker).
// VPN changes preview, not charge. XX/T1 -> Band A USD. Manual currency
// switch is display-only. Rails: IN -> Razorpay; elsewhere merchant of
// record (Paddle primary) so VAT/sales tax is the MoR's liability.
import { PLANS } from "./config.mjs";
export const BANDS = { A: 1, B: 0.7, C: 0.5, D: 0.4 };
export const PRICE_BOOK = {
  USD: { symbol: "$", locale: "en-US", A: [12, 29, 79], B: [8, 20, 55], C: [6, 15, 39], D: [5, 12, 32] },
  EUR: { symbol: "€", locale: "en-IE", A: [11, 27, 73], B: [8, 19, 51] },
  GBP: { symbol: "£", locale: "en-GB", A: [9, 23, 62] },
  INR: { symbol: "₹", locale: "en-IN", C: [499, 1199, 3499] },
  AED: { symbol: "AED ", locale: "en-AE", A: [45, 109, 289] },
  SGD: { symbol: "S$", locale: "en-SG", A: [16, 39, 105] },
  AUD: { symbol: "A$", locale: "en-AU", A: [18, 45, 119] },
  CAD: { symbol: "C$", locale: "en-CA", A: [17, 40, 109] },
  BRL: { symbol: "R$", locale: "pt-BR", B: [39, 99, 269] },
  MXN: { symbol: "Mex$", locale: "es-MX", B: [149, 379, 999] },
  ZAR: { symbol: "R", locale: "en-ZA", B: [149, 379, 999] },
  PLN: { symbol: "zł", locale: "pl-PL", B: [29, 69, 189] },
  TRY: { symbol: "₺", locale: "tr-TR", B: [249, 599, 1599] },
  THB: { symbol: "฿", locale: "th-TH", B: [249, 599, 1599] },
  MYR: { symbol: "RM", locale: "ms-MY", B: [29, 69, 189] },
  PHP: { symbol: "₱", locale: "en-PH", C: [349, 849, 2299] },
  IDR: { symbol: "Rp", locale: "id-ID", C: [99000, 239000, 649000] },
  VND: { symbol: "₫", locale: "vi-VN", C: [149000, 359000, 949000] },
  KES: { symbol: "KSh", locale: "en-KE", C: [699, 1699, 4499] },
  PKR: { symbol: "Rs", locale: "en-PK", D: [1499, 3599, 9999] },
  BDT: { symbol: "৳", locale: "bn-BD", D: [699, 1699, 4499] },
  NPR: { symbol: "Rs", locale: "ne-NP", D: [799, 1899, 4999] },
  LKR: { symbol: "Rs", locale: "si-LK", D: [1799, 4299, 11499] },
  NGN: { symbol: "₦", locale: "en-NG", D: [7499, 17999, 47999] },
  EGP: { symbol: "E£", locale: "ar-EG", D: [299, 699, 1899] },
};
const COUNTRY = {};
const put = (band, currency, codes) => codes.split(" ").forEach(c => { COUNTRY[c] = [band, currency]; });
put("A", "USD", "US PR GU VI AS MP UM JP KR TW HK NZ CH NO SE DK IS IL QA KW SA BH OM");
put("A", "EUR", "DE FR IT ES NL BE AT IE PT FI GR LU MT CY EE LV LT SK SI HR AD MC SM");
put("A", "GBP", "GB"); put("A", "AED", "AE"); put("A", "SGD", "SG");
put("A", "AUD", "AU"); put("A", "CAD", "CA");
put("B", "EUR", "CZ HU RO BG"); put("B", "PLN", "PL"); put("B", "BRL", "BR");
put("B", "MXN", "MX"); put("B", "ZAR", "ZA"); put("B", "TRY", "TR");
put("B", "THB", "TH"); put("B", "MYR", "MY");
put("B", "USD", "CN AR CL CO PE UY RS BA ME MK AL UA");
put("C", "INR", "IN"); put("C", "PHP", "PH"); put("C", "IDR", "ID");
put("C", "VND", "VN"); put("C", "KES", "KE");
put("C", "USD", "KH LA MM MA TN DZ GH TZ UG ZM ZW BO PY EC GT HN NI SV");
put("D", "PKR", "PK"); put("D", "BDT", "BD"); put("D", "NPR", "NP");
put("D", "LKR", "LK"); put("D", "NGN", "NG"); put("D", "EGP", "EG");
put("D", "USD", "ET RW SN CI CM VE");
export function regionForCountry(country) {
  const code = String(country || "").toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === "XX" || code === "T1")
    return { country: null, band: "A", currency: "USD", rail: "paddle", detected: false };
  const [band, currency] = COUNTRY[code] || ["A", "USD"];
  return { country: code, band, currency, rail: code === "IN" ? "razorpay" : "paddle", detected: true };
}
export function priceFor(planId, band, currency, billing = "annual") {
  const i = PLANS.findIndex(p => p.id === planId);
  const book = PRICE_BOOK[currency];
  if (i < 0 || !book) return null;
  const row = book[band] || book.A || Object.values(book).find(Array.isArray);
  const amount = billing === "monthly" ? Math.round(row[i] * 1.25) : row[i];
  return { plan: planId, band, currency, billing, amount, symbol: book.symbol,
    locale: book.locale, formatted: book.symbol + amount.toLocaleString(book.locale) };
}
export function pricingForCountry(country) {
  const region = regionForCountry(country);
  return { ...region,
    tax_note: region.rail === "razorpay"
      ? "INR pricing for billing addresses in India. GST may apply."
      : "Regional pricing by billing country. VAT/sales tax calculated at checkout where required.",
    plans: PLANS.map(p => ({ id: p.id, name: p.name, locations: p.locations,
      annual: priceFor(p.id, region.band, region.currency, "annual"),
      monthly: priceFor(p.id, region.band, region.currency, "monthly") })) };
}
export function assertCheckoutRegion({ billingCountry, band, currency }) {
  const expected = regionForCountry(billingCountry);
  if (!expected.detected || expected.band !== band || expected.currency !== currency) {
    const e = new Error("regional price does not match billing country; price re-derived at checkout");
    e.code = "region_mismatch"; e.expected = expected; throw e;
  }
  return expected;
}
