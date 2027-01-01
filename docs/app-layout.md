# App layout — mobile web app first, store app later

Status: **PWA shell shipped in `src/pwa.mjs`** (manifest, service worker,
offline page, install prompt, bottom navigation). Push sending and store
packages are **designed and gated**, not live. Nothing here weakens the
approval model: the dashboard viewer is read-only today, and deciding a
proposal still requires the human-held approval token.

## Decision in one line

Ship the installable PWA now ($0, works for hosted *and* every self-hosted
deployment), add a Trusted Web Activity only if Google Play presence becomes
a sales requirement, and reach for Capacitor only when a native capability
(biometric approval, reliable native push, camera) is worth a native
project to maintain.

## What exists today (v2.19.0, inspected)

| Surface | Route | Notes |
|---|---|---|
| Landing | `/` | Green/ink marketing page, sticky WhatsApp CTA on mobile |
| Demo dashboard | `/dashboard` | Public sample data, sidebar → horizontal nav ≤56rem |
| Live dashboard | `/app` + `/app.js` | Read-only viewer, HttpOnly session cookie, 11 sections |
| Dashboard API | `/api/dashboard/*` | Session-gated, `no-store`, no writes |
| Approval decision | `POST /proposals/{id}/approve\|reject` | Approval bearer only; viewer cannot decide |

The gap was purely mobile-app-shaped: no manifest, no service worker, no
install path, sidebar nav squeezed into a horizontal scroller, and no
offline behaviour. `src/pwa.mjs` closes that without a build step or a
static-assets binding (icons are embedded PNGs served by the Worker, same
pattern as `FAVICON_SVG`).

## Design system

One system across landing and app. The landing already speaks green/ink;
the dashboard speaks zinc. The app keeps zinc surfaces (dense data reads
better neutral) and adopts green **only** for the approve/positive action,
so colour always means the same thing:

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#fafafa` | `#09090b` | Page, splash (`background_color`) |
| `--surface` | `#ffffff` | `#101012` | Cards, bottom nav |
| `--text` | `#09090b` | `#fafafa` | Primary text, theme colour |
| `--muted` | `#52525b` | `#a1a1aa` | Secondary text |
| `--border` | `#e4e4e7` | `#27272a` | Hairlines |
| `--green` | `#15803d` | `#4ade80` | Approve, replied, healthy |
| `--amber` | `#b45309` | `#fbbf24` | Pending, needs reply, offline |
| `--red` | `#b91c1c` | `#f87171` | Reject, low-star, error |
| `--blue` | `#1d4ed8` | `#93c5fd` | Demo/info only, never an action |

Rules:

- **Type:** system stack (no webfont download, works offline), 15px base,
  16px minimum in inputs (stops iOS focus zoom), tabular numerals for KPIs.
- **Shape:** radius `0.625rem` cards, `0.5rem` controls, full-round badges.
  One shadow level; dark mode uses borders instead of shadows.
- **Touch:** every target ≥44px, primary approval actions 48px, bottom-nav
  items 52px tall. Spacing scale 4/8/12/16/24px.
- **Motion:** 150–250ms ease for sheets/banners; `prefers-reduced-motion`
  disables it. No page-transition theatre in a work tool.
- **Safe areas:** bottom nav, install banner, More sheet and sticky
  approval actions all pad with `env(safe-area-inset-bottom)`.
- **Icon:** existing pin-and-check mark (`assets/logo.svg`) rasterised to
  192/512 `any`, 512 `maskable` (20% safe-zone padding) and 180px
  apple-touch-icon. Ink background, white pin, green check — legible at
  48px on a home screen.

## Navigation

Desktop keeps the sidebar. At ≤56rem (the existing breakpoint) the sidebar
is replaced by a fixed bottom bar — five thumb targets, badge on Approvals,
everything else behind **More**:

```text
┌─────────────────────────────────────────┐
│ OpenGBiz            Live · Read-only    │  top bar: identity + state
│ [Client ▾] [Location ▾]                 │  context switchers
├─────────────────────────────────────────┤
│                                         │
│  section content (one column, cards)    │
│                                         │
│                                         │
├─────────────────────────────────────────┤
│  ⌂      ★      ✓③     ▦      •••       │  bottom nav (fixed)
│ Home  Reviews Approvals Clients More    │
└─────────────────────────────────────────┘
```

- **Home** (`#overview`) — rating, unreplied, completeness, new reviews.
- **Reviews** (`#reviews`) — inbox, low-star unreplied first.
- **Approvals** (`#approvals`) — the queue; amber badge = pending count,
  mirrored to the OS app badge (`navigator.setAppBadge`) where supported.
- **Clients** (`#clients`) — every connected business and its status.
- **More** — sheet: Weekly report, Posts, Templates & voice, Onboarding,
  Health, Audit log, Settings.

Active state follows scroll (IntersectionObserver) and hash, so deep links
from push notifications (`/app#approvals`) land highlighted. The sheet is
a real dialog: focus moves in, Esc/backdrop closes, focus returns.

```mermaid
flowchart TD
  A["Install (home screen)"] --> B["/app — sign in if needed"]
  B --> C{Bottom nav}
  C --> H[Home / overview]
  C --> R[Reviews inbox]
  C --> Q[Approval queue]
  C --> CL[Clients]
  C --> M[More sheet]
  M --> REP[Weekly report]
  M --> P[Posts]
  M --> T[Templates and voice]
  M --> S[Settings]
  Q --> D["Exact payload + decision<br/>(approval token lane)"]
  R --> Q
```

## Screens (mobile wireframes)

### Home

```text
┌─────────────────────────────────────────┐
│ Dashboard          [Live] [Read-only]   │
│ Demo Café · updated 09:41               │
│ [Client: Demo Café        ▾]            │
│ [Location: MG Road        ▾]            │
│ ┌──────────────┐ ┌──────────────┐       │
│ │ Avg rating   │ │ Unreplied    │       │
│ │ 4.6 ★★★★☆    │ │ 5            │       │
│ │ 128 reviews  │ │ 2 low-star   │       │
│ └──────────────┘ └──────────────┘       │
│ ┌─────────────────────────────────────┐ │
│ │ Profile completeness   82/100       │ │
│ │ ▓▓▓▓▓▓▓▓░░  3 gaps to fix           │ │
│ └─────────────────────────────────────┘ │
│ [Install OpenGBiz]  (dismissible, 14d)  │
├─────────────────────────────────────────┤
│ Home  Reviews  Approvals③ Clients More  │
└─────────────────────────────────────────┘
```

### Approval inbox — the screen the app exists for

One decision at a time. The exact text that will post is the hero; context
(review, stars, business) sits above it; metadata (tool, expiry, payload
hash) is one tap away, never hidden. Actions stick above the bottom nav so
the thumb never travels. **No bulk approve, no swipe-to-approve** — a
swipe is too easy to do by accident for text that posts under a business's
name. Editing the draft invalidates the proposal and says so.

```text
┌─────────────────────────────────────────┐
│ Approvals            3 pending          │
│ ┌─────────────────────────────────────┐ │
│ │ ★☆☆☆☆  Rakesh · 2h ago              │ │
│ │ "Waited 40 minutes, nobody told us  │ │
│ │  the kitchen was closed."           │ │
│ │ [Low-star · always human-approved]  │ │
│ ├─────────────────────────────────────┤ │
│ │ Draft reply — posts exactly as shown│ │
│ │ "Rakesh, sorry — 40 minutes with no │ │
│ │  word from us is not okay. Kitchen  │ │
│ │  hours are now on the door and..."  │ │
│ │ ▸ Exact payload · gbp_reply_review  │ │
│ │   expires 14:32 · hash 9f2c…        │ │
│ └─────────────────────────────────────┘ │
│ ┌──────────────┐ ┌──────────────────┐   │  sticky action bar
│ │   Reject     │ │  Approve & post  │   │
│ └──────────────┘ └──────────────────┘   │
├─────────────────────────────────────────┤
│ Home  Reviews  Approvals③ Clients More  │
└─────────────────────────────────────────┘
```

States: pending → approved (green, "posts exactly as shown", next card
slides in) / rejected (reason optional, card leaves) / expired (amber,
"ask the agent to re-propose" — never silently extend). While the viewer
is read-only, the same card renders with actions replaced by one honest
line: *"Decide with the approval token"* — the layout does not pretend a
button works. When tenant accounts + approver role ship, the buttons enable
behind step-up auth (passkey/biometric) per session; the approval token is
never typed into or stored by the phone browser.

### Reviews

Filter chips (All / Unreplied / Low-star / Replied) in a horizontal
scroller, search below, cards with draft + Copy. Bulk select/export stays
desktop-first; on mobile it collapses behind the toolbar.

### Login, offline, install

```text
Login:            Offline:            Install (Android):
┌───────────────┐ ┌───────────────┐   ┌───────────────────────┐
│ [pin] OpenGBiz│ │ [pin]         │   │ Install OpenGBiz for  │
│ Sign in       │ │ You are       │   │ one-tap approvals…    │
│ [token      ] │ │ offline       │   │ [Install] [Not now]   │
│ [Open dashboard]│ │ Live reviews  │   └───────────────────────┘
│ Demo →        │ │ need a conn.  │   iOS: "Tap Share, then
└───────────────┘ │ [Try again]   │   Add to Home Screen."
                  └───────────────┘
```

## PWA shell — what shipped

| Piece | Route | Behaviour |
|---|---|---|
| Manifest | `/manifest.webmanifest` | `standalone`, `start_url=/app?source=pwa`, shortcuts to Approvals/Reviews |
| Service worker | `/sw.js` | Allowlist precache only (below); `no-cache`, scope `/` |
| Offline page | `/offline` | Honest "nothing stale is shown", retry to `/app` |
| Client bootstrap | `/pwa.js` | SW registration, install prompt, nav, badge, offline banner |
| Icons | `/icons/*.png` | 192/512/maskable/apple-touch, long cache |

**Cache safety is the design.** The worker precaches exactly six static,
data-free URLs: `/offline`, the manifest, the favicon and three icons.
Everything else is network-only; navigations are network-first with the
offline page as fallback. A deny list (`/api/`, `/app`, `/dashboard`,
`/mcp`, `/approvals`, `/proposals`, `/oauth`, `/connect`, `/clients/`,
`/pubsub`, `/webhooks/`, …) plus method/origin/`Authorization`/`Set-Cookie`
checks make it structurally impossible for signed-in HTML, API JSON, draft
text or session state to land in Cache Storage — important on shared
phones and after sign-out. The only thing client JS stores is an
install-dismissal timestamp.

Install UX: Chromium `beforeinstallprompt` is captured and offered from
our own banner (never auto-fired, dismiss snoozes 14 days, hidden once
installed); iOS has no prompt event, so the banner shows Share → Add to
Home Screen steps. Installing from the landing page is fine — the app
opens at `/app` and asks for sign-in there.

## Push notifications — design, gated

The service worker already contains `push` / `notificationclick` handlers
(generic copy, click target clamped to `/app…`). Sending stays **off**
until all gates below are met; there is no subscription endpoint yet, so
the handlers are inert.

**Gates (all required):**

1. Tenant identity exists, so a subscription belongs to a person + role,
   not to "whoever has the dashboard token". Approvers get approval
   alerts; viewers do not.
2. VAPID key pair generated; private key as a Worker secret, distinct from
   every existing token lane; rotation plan documented.
3. `push_subscriptions` table (endpoint, keys, tenant, categories,
   created/last-seen, failure count) + subscribe/unsubscribe endpoints
   behind the session, CSRF + same-origin like login.
4. Opt-in UI in Settings, per category, requested only from a tap
   (iOS requires a user gesture and a Home-Screen-installed app, iOS
   16.4+; a Safari tab cannot subscribe).
5. Privacy policy updated (push endpoints are personal data; processor =
   Apple/Google push services), data-safety declarations if a store app
   ever ships.

**Events and copy** — counts and deep links only. Review text and reviewer
names never appear on a lock screen:

| Event | Title | Body | Link | Default |
|---|---|---|---|---|
| Proposal pending | `Approval needed` | `3 drafts waiting for Demo Café` | `/app#approvals` | On for approvers |
| Low-star review | `Low-star review` | `A 1–3★ review needs a reply at Demo Café` | `/app#reviews` | On |
| Token expiring | `Reconnect soon` | `Google access for Demo Café expires in ~24h` | `/app#health` | On |
| Weekly report | `Weekly report ready` | `Rating 4.6 · 5 unreplied · 3 gaps` | `/app#report` | Off |

**Sending rules:** collapse by tag per client+event (a burst becomes one
notification), TTL ≤ 1h for approvals, quiet hours 22:00–08:00 local
except low-star, max 10/day/tenant, delete subscriptions on 404/410,
audit every send (event + tenant, no payload text). No silent push —
every push shows a notification (Apple revokes subscriptions otherwise).
WhatsApp is never a report/alert channel, per existing product rules.

## Capacitor vs TWA — verdict and costs

| | PWA (now) | TWA (Bubblewrap) | Capacitor |
|---|---|---|---|
| Store presence | Home screen only | Google Play | Play + App Store |
| Cash cost | $0 | Play account **$25 once** | $25 once + Apple **$99/year** (≈₹8,700/yr in India) |
| Build/maintain | This repo only | Thin Android shell; updates ship with the website | Native Android+iOS projects, signing, store reviews, target-API bumps |
| Rendering | Browser engine | Chrome (shares cookies — signed-in stays signed-in) | System WebView (separate session) |
| Push | Web Push (iOS: installed only) | Web Push | Native FCM/APNs, most reliable |
| Native APIs | Web platform only | Web platform only | Plugins: biometrics, camera, files |
| Self-hosters | Works on every deployment | Bound to one domain via `assetlinks.json` — hosted only | Bound to one server URL — hosted only |
| Review risk | None | Low (Google's own PWA path); minimum-functionality + data-safety forms still apply | Apple guideline 4.2: a repackaged website can be rejected without native value |
| Extra gates | None | Personal Play accounts created after 13 Nov 2023: closed test, 12 testers, 14 days before production | Same Play gate + Apple enrolment, Mac/Xcode for iOS builds |

**Verdict:**

1. **Now: PWA.** It is the only option that serves self-hosters, costs
   nothing, updates instantly, and already unlocks install + offline shell
   + (gated) push on Android and iOS.
2. **Later, if Play presence sells: TWA.** The PWA work above is exactly
   its prerequisite (manifest + service worker + HTTPS). Remaining work is
   Bubblewrap packaging, `/.well-known/assetlinks.json` with the signing
   fingerprint, store listing assets, data-safety form, and the closed
   test. Budget $25 once plus a few days of process, not engineering.
3. **Capacitor only on a native trigger:** biometric step-up for
   approvals, push reliability complaints from paying approvers, or an
   App Store listing becoming a sales requirement. Budget $124 first year
   ($99/year after), a Mac build path, and ongoing native maintenance.
   Do not build it speculatively — it is the only option that creates a
   second codebase for a product whose whole pitch is "runs anywhere".

An APK/AAB is a distribution channel, not a feature. The approval inbox
above is the feature; it ships identically in all three wrappers.
