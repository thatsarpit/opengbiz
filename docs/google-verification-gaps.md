# Google verification — final gap check (2027-01-02)

Companion to `google-verification-pack.md` (written against v2.18.0;
live v2.21, repo v2.22 — re-verify every pack claim at submission).
Live-checked 2 Jan 2027: homepage, `/privacy`, `/terms`, robots, sitemap.

## Already done

Homepage public with functionality + "How connecting Google works",
footer privacy/terms/contact, $0/$12 pricing, "not affiliated with
Google". `/privacy` names exact `business.manage` scope, conditional
`openid`/`email`, Limited Use, encrypted token storage, disconnect/
deletion, `hello@arpitbajpai.io`. `/terms` honest cohort status, no
guarantees, no gating. Pack has exact values, justifications, demo
script, checklist. `assets/logo.svg` exists.

## Gaps ranked

1. **Hosted MCP advertised live** (pricing: hosted plans include
   "agent (MCP) access", public `/mcp`) vs legal P0: Google prohibits
   indirect/programmatic access via our project. Highest risk —
   deactivation, not just rejection. Decide hosted model and fix copy
   before submitting or selling hosted MCP.
2. Sitemap/robots emit `gbp.arpitbajpai.io`; canonical/pack use
   `opengbiz.` — brand-verification mismatch, duplicate-host SEO.
3. Pack drift: 39 tools + review-request kit undocumented in
   justifications/video (kit prepares only, sends nothing — say so).
4. Privacy names operator-connected AI agent; hosted inbuilt AI
   (Workers AI/Gemini/OpenRouter) not named by party type — Limited Use
   transfer-disclosure gap.
5. Retention (730-day snapshots, audit/proposals) vs GBP ≤30-day
   stored-content/no-aggregation rule — needs Google clarification.
6. No 120×120 PNG logo yet (Google rejects SVG).
7. Pack omits Business Profile Organization-account step; demo video
   needs Basic Access quota first (0 QPM = API calls fail on camera).
8. Demo script: add visible address bar/OAuth client, full consent
   screen pause matching branding.
9. Search Console ownership vs Cloud project owner unconfirmed — most
   common brand-verification failure.
10. Qualifying profile (verified, 60+ days, live website, Arpit
    owner/manager) not yet named.

## Arpit-only steps, exact order

0. Decide hosted model: manual-login dashboard/managed service, MCP
   self-host/BYO-project only — or pause hosted MCP until Google answers.
1. Name qualifying profile; confirm owner/manager, verified 60+ days,
   website live.
2. Confirm hosted Cloud project (not test); copy project number; Owner.
3. Search Console Domain property `arpitbajpai.io` under same account;
   add `opengbiz.` URL-prefix property for SEO.
4. Enable only APIs code calls.
5. Submit Application for Basic API Access (not quota increase) from
   owner/manager email with project number + updated use-case text.
6. Wait; 0 QPM = not approved, 300 QPM = approved. No duplicate projects.
7. Auth Platform branding with pack exact values, logo PNG, scopes only
   `business.manage`/`openid`/`email`, redirect
   `https://opengbiz.arpitbajpai.io/oauth/callback`.
8. Confirm `hello@arpitbajpai.io` read daily during review.
9. After 300 QPM: record demo video, Unlisted, incognito-checked.
10. Submit verification; answer reviewer factually; no parallel resubmit.
11. Send clarification below (parallel OK; do not sell hosted MCP on a
    non-answer).
12. Post-approval: publish, `GOOGLE_APP_STATUS=production`, reconnect
    clients, one end-to-end proof incl. disconnect/revoke.

## Draft clarification to Google

Subject: Policy clarification — approval-first GBP tool: hosted
dashboard, internal agent drafting, and MCP boundaries.

OpenGBiz is MIT open-source, approval-first: every write needs a human
approving exact payload via separate credential, single-use. No created/
gated/incentivised/suppressed reviews. Confirm boundaries before selling:

- Model A (self-hosted core): operator deploys under own approved
  project; own agent calls MCP on own deployment; human approves writes.
  Confirm intended pattern.
- Model B (hosted dashboard): clients manually log in, view/approve
  drafts; drafting by agent we operate; no client API/MCP/programmatic
  access to our project; writes only by approving exact text in UI.
  Within third-party policies? What demo evidence wanted?
- Model C (hosted MCP): clients' agents calling our hosted endpoint
  under our project. Our reading: prohibited indirect access, will not
  offer. Confirm; any approved agent-interface pattern beyond Model A?
- Retention: encrypted refresh tokens, approval/audit records, weekly
  snapshots with personal data stripped (730-day delete), content fetched
  on demand — what counts as stored API content under 30-day rule?
- Aggregates: anonymised median reply rate from connected clients with
  explicit consent — permitted or prohibited regardless?

Rather delay hosted launch than build on wrong reading. Written guidance
on MCP/agent interfaces appreciated. — Arpit Bajpai, hello@arpitbajpai.io

Not legal advice; this exists because hosted MCP needs Google's written
position.
