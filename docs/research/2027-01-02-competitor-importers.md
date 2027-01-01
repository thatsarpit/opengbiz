# Competitor importers as switcher SEO — research slice (2027-01-02)

Question: after the exit bundle (v2.26.0), what makes switching *to*
OpenGBiz concrete instead of a slogan — and can it double as honest SEO?

## What actually moves when a business switches

The consistent finding across vendor help centres and checked secondary
comparisons (accessed 2027-01-02): Google reviews live on the Google
listing, not inside any review tool, so they neither move nor need to.
What an operator must rescue before cancelling is (1) the customer list,
(2) first-party feedback / review archive, and (3) their own wording and
automations — the last of which no vendor checked documents an export for.

- **GatherUp** documents the fullest export: per location, Reports → NPS
  Report → Customer CSV Export ("Export Everything", Lifetime), plus a
  Reviews Report CSV. Its help also warns against using the customer list
  for unsolicited promotions (CAN-SPAM).
  https://help.gatherup.com/s/article/exporting-all-data-and-reviews-in-gatherup-for-a-location
  https://help.gatherup.com/s/article/Reviews-Report
- **Birdeye**: reviews download as Excel/XLS (bulk actions, filter-scoped —
  clear filters first), contacts download separately; no template export
  documented. Secondary sources checked 23 Dec 2026 report up to 40,000
  reviews per export; treat limits as plan-dependent, not a promise.
  https://www.vendasta.com/blog/birdeye-alternatives-competitors/
  https://productexplained.com/alternatives/birdeye
- **Podium**: contacts CSV from the UI (account owner only, emailed to the
  owner; name/phone/email/status/tags/date-added in the source checked);
  reviews/conversations need API or FTP, and a post-termination export may
  be a paid service — export before giving notice.
  https://clonepartner.com/blog/how-to-export-data-from-podium-api-limits-methods-gaps
  https://productexplained.com/alternatives/birdeye
- **NiceJob**: People-page contacts export (documented as beta in one
  checked source; blocked-from-messages flags included, review text not);
  a full review-database export was not established in vendor docs checked,
  and access can end when cancellation takes effect. CSV *import* requires
  name + email headers and caps files at 2,000 contacts — a useful prior
  for our own caps.
  https://help.nicejob.com/en/articles/1628479-how-can-i-add-my-contact-list-to-nicejob
  https://bestforsmallbusiness.reviews/ads-leads-reputation/nicejob/
- **Grade.us**: directly collected first-party reviews are documented as
  exportable before cancellation; outside reviews stay on their platforms.
  https://productexplained.com/alternatives/birdeye

Unverified and not to publish as fact: exact per-vendor column layouts
(they drift by plan/version — hence tolerant header-alias mapping with the
mapping shown in the preview), Birdeye/Podium list prices and contract
terms (see 2027-01-02-anti-contract.md), and any vendor's current export
limits.

## Compliance constraints that shape the importer

- Google prohibits selectively soliciting positive reviews (gating) and
  offering payment/discounts/free goods for a review, honest or not;
  asking every customer the same way, without incentives, is the allowed
  pattern. Secondary summaries checked 2027-01-02:
  https://reputemap.com/google-review-policy
  https://rankvisibility.com/blog/how-to-get-more-google-reviews
- Therefore the importer must not recreate a gating funnel: every star
  band in the file is counted and kept, 1-star included.
- An imported customer list is not consent. Opted-out/blocked rows stay
  suppressed and out of the contact list; everyone else is marked
  consent-unconfirmed until a human confirms a lawful basis. Importing
  sends nothing — the approval gate is untouched.

## Verdict: build preview-first importers + switcher pages (v2.27.0)

Shipped: `src/switcher-import.mjs` (tolerant CSV parser, scored source
detection, column mapping shown, suppressed separation, consent flags,
review-archive summary, guardrail-clean template candidates from the
operator's own past replies), a local-only CLI preview
(`scripts/switcher-import-preview.mjs`, `--summary` redacts PII; the file
never leaves the operator's machine, so no customer data is uploaded to
us to evaluate switching), fictional example exports, and `/switch/` +
`/switch/from-{birdeye,podium,nicejob,gatherup,grade-us}/` pages with
dated export steps, what-moves/what-doesn't tables in prose, nominative
trademark disclaimer, and no vendor price claims or outcome guarantees.

Deliberately not built: a public upload endpoint (would collect customer
PII from strangers), any auto-send of review requests to imported
contacts, scraping/logging into competitor accounts, and "best
alternative" superlative pages. Next ranked: agency template-pack gallery
pages; white-label client approval/report link; paste-a-review draft demo.
