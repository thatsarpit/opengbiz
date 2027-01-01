# Google approval, honestly

Google does not give Business Profile API access instantly, to anyone. Deploy
and demo take minutes; real client data waits on two Google gates that take
days to weeks. No tool can skip them for you.

## Gate 1: API access approval

Create a Google Cloud project and submit Google's "Application for Basic API
Access" for the Business Profile APIs (project number + use case).
Prerequisites Google checks: a verified Business Profile (60+ days old
helps/is expected) with a live website listed, submitted by a profile
owner/manager. Until approved, API quota is 0 and calls fail.

Enable the APIs this code calls:

- My Business Account Management
- My Business Business Information
- Google My Business (legacy v4: reviews/posts/media)
- Business Profile Performance
- My Business Notifications

Create an OAuth web client with redirect URI
`https://<your-worker>/oauth/callback`.

## Scopes

- Always: `https://www.googleapis.com/auth/business.manage` (sensitive).
- Only when a connect link is bound to an `expected_email`: `openid email`,
  so the signed-in account can be checked against the invited one. If you use
  `expected_email`, declare these scopes in Google Data Access too.

## Gate 2: OAuth verification

While your OAuth app is in **Testing**, refresh tokens expire in **7 days**
and only listed test users can connect. Fine for a pilot, not for paying
clients.

For production: publish the app and pass Google verification (homepage,
privacy policy, scope justification, demo video) for the sensitive
`business.manage` scope. The Worker serves the homepage at `/`, the privacy
policy at `/privacy` and terms at `/terms` — the exact URLs to put on the
consent screen (legacy `/gbp` and `/gbp/privacy` redirect there). The full
copy-paste submission kit — exact field values, scope justification,
demo-video script, quota notes and the step-by-step checklist — is
[google-verification-pack.md](google-verification-pack.md). After
verification, set `GOOGLE_APP_STATUS=production` and reconnect each client
once.

## Connecting clients

Each client connects with one Allow click via a signed, single-use, expiring
link minted by `POST /connect-link` (approval bearer). Options:
`expected_email` binds the link to one Google account, `ttl_hours` sets
lifetime (1–72, default 24), `reconnect: true` is required for an
already-connected client. Slugs `demo`, `admin`, `system` are reserved.

Manager-invite mode still needs one OAuth connection: the client invites your
Google account as Manager on their profile, and you connect that account once
(one grant, many locations).
