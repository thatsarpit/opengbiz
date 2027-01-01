# Google verification pack — copy-paste submission kit

Everything Arpit needs to submit (1) GBP Basic API Access and (2) OAuth
sensitive-scope verification for the hosted OpenGBiz project, in order.
Prepared 2 Jan 2027 against the code at v2.18.0. Two separate Google gates;
neither can be skipped, and a quota-increase request is **not** a substitute
for Basic API Access.

> Deploy first: the URLs below must be live on the production domain before
> submitting. Reviewers click them. A redirect-to-login, a placeholder
> contact, or a privacy link that differs from the consent screen is a
> rejection. This repo now serves all of them; production must be running
> this version (or newer) when you submit.

## 0. Exact values (paste character-for-character)

| Field | Value |
| --- | --- |
| App name | `OpenGBiz` |
| Homepage | `https://opengbiz.arpitbajpai.io/` |
| Privacy policy | `https://opengbiz.arpitbajpai.io/privacy` |
| Terms of service | `https://opengbiz.arpitbajpai.io/terms` |
| Support email | `hello@arpitbajpai.io` |
| Developer contact email | `hello@arpitbajpai.io` (must be an inbox you actually read — Google emails verification questions here) |
| Authorized domain | `arpitbajpai.io` |
| OAuth redirect URI | `https://opengbiz.arpitbajpai.io/oauth/callback` |
| Logo | `assets/logo.svg` exported as a 120×120 PNG (Google requires ≥120×120, ≤1 MB; SVG upload is not accepted) |
| Scope (sensitive) | `https://www.googleapis.com/auth/business.manage` |
| Scopes (conditional) | `openid`, `email` — only requested when a connect link is bound to an invited email; declare them in Data Access anyway |

Consistency rules Google checks mechanically:

- Homepage is public (no login wall), describes the app's functionality,
  and links the **same** privacy URL as the consent screen. ✅ footer +
  "How connecting Google works" section.
- Privacy policy is on the same domain as the homepage and discloses how
  Google user data is accessed, used, stored and shared, including Limited
  Use. ✅ `/privacy`.
- Authorized domain ownership is verified in Search Console by an account
  that is Owner/Editor on the Cloud project. ⚠️ Arpit step below.
- App name/branding on the consent screen matches the homepage and the
  demo video exactly. ⚠️ check before recording.

## 1. Gate 1 — GBP Basic API Access (quota 0 → 300 QPM)

Prerequisites Google states: a verified Business Profile, active 60+ days,
with a live website listed, and the application submitted by an email that
is an owner/manager on that profile, plus a Google Cloud project number.
Until approved, quota is **0 QPM** and every call fails; after approval the
default is **300 QPM per API** (Business Information also has daily caps and
a hard 10 edits/minute/profile). Exceeding quota returns `429`.

Arpit steps, in order:

1. Pick the qualifying profile (own or a client's you manage — e.g. a
   profile you already manage that is verified, 60+ days old, website field
   filled and live). Confirm your email shows under its *People and
   access* as owner/manager. If none qualifies yet, this gate waits — do
   not submit with a fresh/unverified profile.
2. In Google Cloud Console, select/create the **hosted** project (the one
   whose OAuth client the production Worker uses — not a test project).
   Copy the **Project number** from the dashboard Project-info card.
3. Enable the APIs the code calls: My Business Account Management, My
   Business Business Information, Google My Business (legacy v4 —
   reviews/posts/media), Business Profile Performance, My Business
   Notifications. Quota will read 0 QPM; that is expected pre-approval.
4. Open Google's Business Profile API contact form (linked from Google's
   GBP API *Prerequisites* page), choose **Application for Basic API
   Access** (not "Quota Increase Request"), and submit from the
   owner/manager email with the project number and the use-case text in §3.
5. Wait for Google's email (Google's FAQ says requests are reviewed within
   14 days; plan for weeks, not days). Check quota in Cloud Console →
   APIs & Services → Quotas: **0 QPM = not approved, 300 QPM = approved.**
6. If rejected: re-check each prerequisite literally (verified? 60+ days?
   website live and listed? applicant email on the profile? correct project
   number?) fix, and reapply. Do not create duplicate projects to retry.

Quota increases later: only after Basic Access, and Google typically denies
increases when average usage is low/uneven. At 300 QPM, OpenGBiz is nowhere
near the ceiling for the first cohorts — do not request an increase at
launch.

## 2. Gate 2 — OAuth verification (sensitive scope)

While the OAuth app is in **Testing**, only listed test users can connect
and refresh tokens expire in **7 days**. Production requires publishing the
app and passing verification for `business.manage` (sensitive, not
restricted — no annual CASA security assessment). Google estimates up to
~10 business days for sensitive-scope review; back-and-forth extends it.

Arpit steps, in order:

1. Deploy v2.18.0+ to `opengbiz.arpitbajpai.io`. Open `/`, `/privacy`,
   `/terms` in a private/incognito window: all load with no login, footer
   privacy link goes to `/privacy`, contact is `hello@arpitbajpai.io`.
2. Search Console: confirm `arpitbajpai.io` is a verified property under
   the same Google account that owns/edits the Cloud project. If it is
   verified under a different account, add the project-owner account as a
   verified owner — mismatch here is a common brand-verification failure.
3. Cloud Console → Google Auth Platform → Branding: app name `OpenGBiz`,
   support email, homepage/privacy/terms URLs from §0, authorized domain
   `arpitbajpai.io`, logo PNG uploaded. Save.
4. Data Access: declare `business.manage`, `openid`, `email`. Remove any
   other scope — requesting scopes "for future features" is grounds for
   rejection, and the code requests nothing else.
5. Record the demo video (§4), upload to YouTube as **Unlisted**.
6. Verification Center → Prepare for verification: confirm app info, paste
   the scope justification (§3) per scope, paste the YouTube link, submit.
7. Watch `hello@arpitbajpai.io` daily and answer reviewer questions with
   facts only (what the app does, where data is stored, how approval
   works). If they ask for changes, make exactly those, redeploy, reply —
   do not resubmit a fresh application in parallel.
8. After approval: publish the app, set `GOOGLE_APP_STATUS=production` on
   the Worker, and reconnect each existing client once (Testing-mode
   refresh tokens still expire). Verify one real connect + one approved
   reply end-to-end before opening a cohort.

## 3. Copy-paste texts

### Basic API Access use case

> OpenGBiz is approval-first Google Business Profile management for local
> businesses and small agencies (hosted service + MIT open-source code,
> https://opengbiz.arpitbajpai.io/). With the profile owner's OAuth
> consent we read reviews, posts, profile information and performance to
> prepare reply drafts, profile-health audits and weekly reports. Every
> write (review reply, post, profile update) requires human approval of
> the exact text before it is sent to Google; approvals are single-use.
> We do not create, gate or suppress reviews. Expected volume at launch:
> tens of locations, well within default quota.

### Scope justification — `business.manage`

> OpenGBiz's core user-facing feature is managing the connecting
> business's own Google Business Profile: showing its reviews in an
> inbox, drafting replies for human approval, publishing approved posts,
> auditing profile completeness, and reporting performance/search
> keywords. All of these use the Business Profile APIs, which require
> the business.manage scope; Google offers no narrower or read-only
> Business Profile scope, so this is the minimum scope that can provide
> the feature. Because the scope can write, OpenGBiz enforces its own
> gate: the agent can only draft/propose, and every write needs a
> separate human-held approval bound to the exact payload (single-use,
> 15-minute expiry) before the API call is made. Data is used only for
> the connected business, stored as described at
> https://opengbiz.arpitbajpai.io/privacy, never sold, never used for
> advertising or model training.

### Scope justification — `openid` / `email` (if asked)

> Requested only when a connect link is bound to a specific invited
> business email, solely to verify the signing-in Google account is the
> invited account before storing its Business Profile grant. The email
> is stored with the connection record; no other profile data is used.

### "How does your app use Google user data?" (short form)

> Only to provide the features above for the connected business:
> display reviews/profile/performance, prepare drafts, publish
> human-approved writes, and keep an audit log. Limited Use compliant;
> see https://opengbiz.arpitbajpai.io/privacy.

## 4. Demo video script (2–3 minutes, English, unlisted YouTube)

Reviewer requirements: end-to-end flow **including the OAuth grant**, the
same app name/branding as submitted, the **complete consent screen** with
the exact scopes, recorded on the **production domain** (localhost is a
classic rejection). Use a real profile you manage; blur nothing except
tokens/passwords (never show them). Narrate or caption each step.

| Time | Show | Say (or caption) |
| --- | --- | --- |
| 0:00 | `opengbiz.arpitbajpai.io` homepage, scroll to "How connecting Google works" + footer privacy link | "This is OpenGBiz, approval-first Google Business Profile management. Homepage and privacy policy are public on our domain." |
| 0:20 | Click Privacy → show Google-data + Limited Use sections briefly | "Our privacy policy names the exact scope and how data is stored and deleted." |
| 0:35 | Open the signed connect link for a test client | "A business connects through a signed, single-use link bound to its email." |
| 0:45 | Google account chooser → **full consent screen, pause 3s** so app name + `business.manage` permission text are readable | "Google's consent screen shows OpenGBiz requesting Business Profile management — the only sensitive scope we request." |
| 1:05 | Click Allow → land back in OpenGBiz, connection confirmed | "Consent granted; the refresh token is stored encrypted." |
| 1:15 | Dashboard: locations, reviews inbox with real reviews | "We read reviews and profile data for the selected location only." |
| 1:35 | A reply draft in the approval queue; edit one word; approve | "AI drafts, a human approves the exact text. Nothing posts without this approval." |
| 1:55 | The approved reply now visible (dashboard/Google profile) | "Only the approved text was published, via the Business Profile API." |
| 2:10 | Weekly report / profile audit view | "Performance and profile health become a weekly report." |
| 2:25 | Disconnect action (or Google Account permissions page) | "Disconnect revokes the grant and deletes the stored token. Users can also revoke in their Google Account." |
| 2:40 | End on homepage | "That is the complete flow. Thank you." |

Pre-record checklist: consent screen language set to English; app name
reads `OpenGBiz`; no other Google tabs/notifications with client data; the
profile used is one you may show; video is Unlisted (not Private — the
reviewer must open it without an account).

## 5. Pre-submission checklist (all must be true)

- [ ] Production Worker runs v2.18.0+; `/`, `/privacy`, `/terms` load
      logged-out on `opengbiz.arpitbajpai.io`; no `example.com` contact
      anywhere on public pages.
- [ ] Homepage footer privacy link = consent-screen privacy URL, exactly.
- [ ] `hello@arpitbajpai.io` receives mail (send yourself a test).
- [ ] Search Console domain verified by a Cloud-project Owner/Editor.
- [ ] Consent-screen branding complete; logo PNG ≥120×120 uploaded.
- [ ] Data Access declares only `business.manage`, `openid`, `email`.
- [ ] Redirect URI `https://opengbiz.arpitbajpai.io/oauth/callback`
      registered on the production OAuth client.
- [ ] Qualifying 60+ day verified profile identified for Basic Access;
      applicant email is owner/manager on it; project number copied.
- [ ] Demo video recorded on production, consent screen fully visible,
      Unlisted link opens in incognito.
- [ ] One real end-to-end proof planned post-approval: connect →
      draft → approve → reply visible → disconnect.

## 6. What not to do

- Do not submit before the legal pages are deployed live.
- Do not add scopes "just in case", and do not promise features that do
  not exist in the justification or video.
- Do not use a personal Gmail as support/developer contact if the mailbox
  in §0 is the published one — mismatch invites questions.
- Do not scrape or automate the Google profile UI as a workaround if a
  gate is refused; fix the stated reason and reapply, or stay
  self-host/pilot (see `docs/commercial-plan.md`).
- Do not flip `GOOGLE_APP_STATUS=production` before approval — it only
  changes token-expiry warnings, it does not grant anything.

Sources checked 2 Jan 2027: Google Cloud Console Help "Verification
requirements", Google for Developers "Sensitive scope verification", and
Google Business Profile API prerequisites/quota pages (0 QPM before Basic
Access, 300 QPM default after). Re-check those pages at submission time —
Google moves console labels (OAuth consent screen → Google Auth Platform)
without changing the underlying requirements.
