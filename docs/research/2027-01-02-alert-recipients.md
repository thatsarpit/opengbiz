# Alert recipient verification — research (2027-01-02)

Accessed 2027-01-02. Shipped in v2.37.0 (`src/alert-recipients.mjs`,
verification columns merged into draft `migrations-draft/0015_alert_sender.sql`): confirmed
opt-in contract for alert recipients — hashed single-use expiring
tokens, resend cooldown/cap with rotation, suppression that wins over
re-add, per-recipient delivery planning, sender-readiness checklist.
No verification email and no alert is sent yet; there is no sender.

## Why verify a typed address at all

A review alert carries a business name and star rating. If an operator
types someone else's address (client, manager, ex-employee), single
opt-in would send that data to a stranger and generate spam complaints
against the shared sending domain. Google's sender guidelines call
for recipients to confirm their address ("double consent") for
subscription mail, and separate addresses for subscription vs
non-subscription mail
(https://support.google.com/mail/answer/15263077). Mailchimp documents
double opt-in as a verification-link click before joining, trading
slower growth for fewer abuse complaints and valid addresses
(https://mailchimp.com/help/single-opt-in-vs-double-opt-in/).

Verdict: **keep** confirmed opt-in for every typed/third-party alert
recipient; **kill** "type five addresses and we start sending". An
authenticated account user's already-provider-verified address may
inherit that verification — only if the provider actually verified it.
An address change is a new pending verification, never a silent switch.

## Token design

OWASP's Email Validation & Verification cheat sheet: verify ownership
before enabling use, cryptographically secure tokens, single-use and
time-limited, never log tokens or full URLs
(https://cheatsheetseries.owasp.org/cheatsheets/Email_Validation_and_Verification_Cheat_Sheet.html).
OWASP WSTG-IDNT-05 adds: a token verifies only the exact account and
address it was issued to, expires, and stops working after use or after
a new token is requested
(https://wstg.owasp.org/latest/07-Identity_Management/05-Email_Address_Verification/).
OWASP mandates no universal lifetime; our 24-hour expiry is a policy
choice, labelled as ours.

Shipped: 32 random bytes, only a domain-separated SHA-256 hash stored,
checked against scope (canonical: client_id) and, when minted with one,
connection epoch — a mismatch fails without destroying the token.
5-attempt cap; resend rotates and is cooldown/daily-capped PER RECORD,
which alone cannot stop mail-bombing via many scopes: a global
per-email verification-send cap is a launch gate for any sender.
Confirmation must be POST-only when a sender lands: corporate mail
scanners pre-open links, so a GET that verifies would fake consent.

## Sender prerequisites (not yet met, by design)

Gmail/Yahoo bulk rules (enforced Feb 2024) and Microsoft's Outlook.com
rules (May 2025) require SPF/DKIM, and for bulk senders DMARC and
alignment; one-click-unsubscribe timing and spam-rate thresholds
(e.g. Gmail's 0.3%) are not uniform across the three — check each
provider's current rules before sending. `senderReadiness()` measures
neither spam rate nor unsubscribe mechanics. We ship the checklist before the sender:
SPF + DKIM + DMARC aligned on a dedicated alerts subdomain (separate
from auth mail, so alert complaints cannot kill login mail), working
unsubscribe on alert mail even below bulk thresholds — review alerts
are subscribed notifications, and claiming a transactional exemption
would be dishonest. `senderReadiness()` labels DNS items
operator-attested, not checked: it cannot see DNS and must not pretend.

## Suppression

Postmark automatically deactivates hard bounces and spam complaints;
complaint addresses cannot be self-reactivated
(https://postmarkapp.com/support/article/what-are-bounces-and-spam-complaints).
SendGrid keeps bounces/invalid/spam-reports/unsubscribes suppressing,
while blocks (sender-reputation events) do not permanently kill a valid
mailbox. Shipped contract mirrors that split: reason-coded suppression
(`hard_bounce`, `invalid`, `complaint`, `unsubscribe`, `soft_exhausted`,
`manual`), enforced in eligibility, in the sender planner when
verification records are supplied, and over re-add; unknown reasons
fail safest as global. Never deleted to "fix" delivery. The ledger is ours, not only the ESP's, so
it survives a provider switch and the dashboard can say why alerts
stopped.

## Competitors (documented behaviour only)

Birdeye ties review-alert email to dashboard users with
instant/daily/weekly cadence and star/site filters
(https://support.birdeye.com/en/articles/12653547-not-receiving-email-alerts-here-s-how-to-fix-it).
ReviewTrackers attaches alerts to user accounts for assigned locations
and sends no alerts for historical reviews from the initial scan
(https://support.reviewtrackers.com/hc/en-us/articles/218232328-Managing-Alerts-Create-Edit-and-Delete).
BrightLocal documents up to five typed email addresses per report with
no verification step in the help articles checked
(https://help.brightlocal.com/hc/en-us/articles/41824873959314-How-do-I-change-my-Review-Tracker-settings-New-Platform).
Absence in help docs is not proof a competitor does not verify; we
claim confirmed opt-in as our design choice, not as their omission.
Per-recipient cadence/star filters are table stakes and remain planned.

## Alerted state: per recipient, claim-first

The v2.35 planner's state was keyed by review only, so one recipient's
commit would suppress everyone else's alert. v2.37 plans per eligible
recipient with that recipient's own state slice and instant cap
(preview planner; `alert-sender.mjs` is canonical for sending). The
draft schema keeps one delivery ledger (`gbp_alert_deliveries`, unique
dedupe_key, fingerprint/seeded columns). A future sender must claim the
dedupe row before calling the provider (unique constraint), commit the
provider message-id immediately after acceptance, and describe the
semantics honestly: at-least-once with dedupe, never "exactly-once" or
"guaranteed delivery". A newly verified recipient starts from
confirmation time — no backlog blast.

## Not claimed

No exactly-once/guaranteed delivery, no "OWASP requires 24 hours", no
legal-compliance claim from double opt-in alone, no "competitors don't
verify", no real-time claim (latency = sync cadence + provider), and
verification proves mailbox control at that moment — not identity, role,
or ongoing employment.
