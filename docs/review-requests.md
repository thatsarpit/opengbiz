# Review requests — the compliant ask

Shipped v2.22.0 (`src/review-request.mjs`, MCP `gbp_review_request_kit`,
dashboard **Review requests** section). Prepares links and copy only;
**sends nothing**. A human shares the link — in person, on a receipt, or
from their own WhatsApp/SMS/email.

## Where the link comes from

1. `metadata.newReviewUri` from the Business Information API — Google's own
   issued review link (`g.page/r/…/review`). Preferred.
2. Fallback: `https://search.google.com/local/writereview?placeid={placeId}`
   built from `metadata.placeId`.
3. Neither present (unverified/new profiles): the kit returns
   `review_url: null` with the reason. No link is ever guessed, and
   non-Google or lookalike hosts in metadata are rejected.

The dashboard location list also carries the validated `review_url` per
location. Endpoint (session required, binding-enforced, audited):
`GET /api/dashboard/clients/{id}/review-request?account_location=…&language=en|hinglish|hi`.

## Compliance by construction

- Same ask for every customer. No star-gating (never filter by sentiment
  before asking), no incentives, no "5-star" or "positive review"
  pressure, no staff-name asks. `lintReviewRequest()` rejects copy that
  breaks this, and the built-in en/Hinglish/Hindi messages pass it.
- QR payload is the link itself. QR rendering is deliberately not done via
  a third-party image API (would leak the link, break offline/PWA); print
  it with any QR generator or Google's own profile QR.
- Share artefacts: copy link/message, `wa.me` / `sms:` / `mailto:` links.
  Paid SMS/WhatsApp sending is not included and never unlimited-included
  (see commercial plan); bring your own number/credits if that ships.
- The dashboard "mark shared" log is **this browser only** until tenant
  accounts (Better Auth) ship — labelled as such, never presented as synced.

Google removes incentivised/gated reviews and can restrict profiles that
solicit them; this feature exists so the easy path is the compliant path.
