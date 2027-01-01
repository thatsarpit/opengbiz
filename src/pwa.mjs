// PWA shell for the live dashboard (/app) — installable, offline shell only.
//
// Security contract (non-negotiable, tested in test/pwa.test.mjs):
// - The service worker precaches ONLY a static allowlist: the offline page,
//   the manifest and the icons. It never caches /app HTML, /app.js, any
//   /api/* response, or any authenticated / approval / OAuth route, so no
//   client data, session state or draft text can survive in Cache Storage
//   after sign-out or on a shared device.
// - Navigations are network-first; offline, the user gets /offline (which
//   says plainly that live data needs a connection — it never shows stale
//   numbers as if they were current).
// - Push handlers are present but inert until the gated push design in
//   docs/app-layout.md ships (VAPID keys + subscription store + opt-in UI).
//   Notification copy is generic: counts and deep links only, never review
//   text or reviewer names on a lock screen.
//
// No build step and no static-assets binding: icons are small PNGs embedded
// as base64 and served by the Worker, same pattern as FAVICON_SVG in
// legal.mjs. Bump PWA_VERSION whenever the shell changes so old caches die.

export const PWA_VERSION = "1";
export const PWA_CACHE = `opengbiz-shell-v${PWA_VERSION}`;

// Static, public, data-free assets. This is the complete precache list.
export const PRECACHE_URLS = [
  "/offline",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
];

// Routes the service worker must never cache or serve from cache. Prefix
// match; anything not in PRECACHE_URLS is network-only anyway — this list
// is defence in depth and documentation of intent.
export const NEVER_CACHE_PREFIXES = [
  "/api/", "/app", "/dashboard", "/mcp", "/approvals", "/proposals",
  "/oauth", "/connect", "/clients/", "/client-bindings", "/pubsub",
  "/scoped-tokens", "/internal/", "/webhooks/", "/health", "/demo",
];

const ICONS_B64 = {
  "icon-192.png": "iVBORw0KGgoAAAANSUhEUgAAAMAAAADACAIAAADdvvtQAAAFcUlEQVR42u3dPY4cRRQH8E4tB0QbESBxhg24gJG4ARHpnsNIXIHbmAguANfgBBvR0lijZXdnurq+uvrVb/SXZVmjcWv6N6/eq/no5cOHjyLZWTwFApAAJAAJQCIACUACkAAkApAAJAAJQCIACUACkAAkApAAJAAJQAKQCEACkAAkAIkAJAAJQAKQCEACkAAkAIkAJAAJQAKQACQCkAAkAAlAIgDl5PPnXy/58uWP5ze39R+vd/BcAfQ/NM9ZN5jmBfTp04/vlpm82/pQ6wMCNEvJeW52m7AgLehgBFDXBcuiNhegznReMQJI4VGKpgS0nrbyVuaawocKbGjRL7/cJ9w80+sdbu00ztlZL5M3PRc32Uz3/l8AxdFTqzvZ1WnFM7RM2Pe0aGzTGQXrh5bZ9DQ9fyMcA0CtzlyfiTqxFIUxtEzS+nRuPkY7HoCKhvZDztamoRiD/RJ+8Trwtb5pKMBCtsRevDrr+eaH7779/afv//rlkvXvQx0eQPvKT389Vzov8+e//wQuQkvg8tPz3NzSs+bnv38LXISWqOWnc4v6cuV6m/tt/qmL0BKy/HR+Wd/Xs+bh6XGcowXoawZ5TW/quQC6Xy8BGmjvp+cLOkXPms2Sed49oSXe+tXtZKx1JUXPereh0AO0sX4dPna9zFqihjpsgDZeyn3KT56eEY4coI3T0KF9TtRzbX0Stx4AmmX9StSzOhtz8QXo44GtaOLYdUvP/fYfoIMBtV4FyvXcX38BitxBV9ETr49e5umg11P78PR4TQs9b8eu8H10KEC7BKSc7MKhfbQlGKBMQLe2jFNOeXU9AJ0PUPaJb6EHoJMB2kRw6/SnbxhuNs4ARQZ0y1CtsQugyEvYLUPt9AB0vn2gvUN4Uz32gcb9KPSdE5BuKPGee3eSBnknGKD8JSBRRouxy1sZQd6Nr2KoRI9340f/PGutNyUa6Tn2owQA1elDSwyd/bOUAG300Ymv4zxDeWNXYu086dcLA36oPvFM7DVUrifkV8Om/l5YuqFyPb4XdppVbNdykGKoip5aBwxQj1ls10Rz31D52FX3aAHqsYrtfU3fMlRLz1A/JAJQUiu9ty0t+chiz+MEqF8R2rs0PDw9Xhitf1bpezYXrwA/tXn630gc/JdQN39B9uzPf3BAxw44KT9/DtC4s9ixhhJ/PB+goTeEjjI0z0UzIvxSfeJlcrq93Ec7HoAqdEJ9rrey69phMZ75IIB2XeOy0Wg2wjEA1LwItShFGZeHDvO0xwGUd23lwkpwyH8K0MHda/mld/Mu3BzysqkzXjM1BdO7yUbjmqnxi1Cfm6s2T1GE2t2ClZ+AgLIb2w63SL1zZEB7R/put5BPdUxAAxahkOUnLKCUzwlV9zFh+YkMKOVjyJfhvNDN9aGm6p3jA9oc6V9pS9zpue4SvTIx1eg+C6Bu13Qe59q/AHUtQlVO7VCXHgeoazdd5eymL5QAzf79w6m+MQhQj+/1zTm6TwfofhHKrhONHhagc4/043RXAJ1sX3Gc1gqg4CP95KP7pIAqnvWZdw7nBVRr3TG6zwuoSuc7+c7h7IAKZ2+j++yACnf/7BwClN/EGN0BKupjjO4A5Y/0RneA8kHYOQSoaEkyugOU3xTbOQSoaCw3ugOUvzFo5xCgom5a7wxQ0UhvdAeoSRFSfgAqKkLKD0A7umm9M0ClI73RHaA6RUj5AaioCHmWAMrvpvXOAOWP9EZ3gIqKkPIDUH4RUn4AyjdED0A5a9m7P4coAAlAApAAJAB5FgQgAUgAEoBEABKABCABSAQgAUgAEoBEABKABCABSAQgAUgAEoAEIBGABCABSAASAUgAEoAEIBGABCABSAASAUiq5D9s6mlYD/UeKgAAAABJRU5ErkJggg==",
  "icon-512.png": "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",
  "icon-maskable-512.png": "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",
  "apple-touch-icon.png": "iVBORw0KGgoAAAANSUhEUgAAALQAAAC0CAIAAACyr5FlAAAEQklEQVR42u3dPY7TUBSAUbcRBdVUFEisYQo2MEjsgIp21jFIiB3ANtgAdGyA5UyFJUtDlNgvz/azZ3Lvib4K5k/xybVf4jjd4fBKGq1zFwgOwSE4BIfgEByCQ3AIDsEhwSE4BIfgEByCQ3AIDsEhOCQ4BIfgEByCQ3AIDsEhOASHBIfgEByCQ3AIDsEhOASH4BAcEhyCQ3AIDsEhOASH4BAcgkOC4393dx8eHr6c1P+jeyYpjkHAY8Vt+Eo4UgyJX79+Py669d+YbZx0WCCSGkcTFidE4IgwMB43u4UfIV3so87KzXy+Wqn/RjgC7kpqliE1UALvYrqEMhY83MtEovroUslYuRcoEAnpo8tzBNrk+HHrnw/H3jKaP6ynhlMwH134HcpGA3/P3wXHVmOj7W958/3juz+f+27ub8MPjzg4dthUTzKGPv39ugNHODZ5vqvtM1QnMoa+/fwR+JmxLvDRxtYypnYuYY48uqhHGw0fvlMy+l6/fzs6tGIceXRR9ymtfni/+adk9GimDndi7Fm6kPuUVtumRsaozhh7li7kOqXJVC/I6Lu4X4PjhR5wbC2j/999gMLR+ICjyT6lfBC6258Bx4vDMVcGHNeN43h7T23gizJu7m93HmBwbI7jfHtP+SjIOF6ewBEHR+UOoh8My2TAca04CuuOYx+VT2nAkWJyHPtYKQOOK8ZRftKisDe5ePQKR4QXVso+VsqI+vJKzKfPFzzpuUZG/d8Ax/PjmHrU1vuYJWPTl4XhaLxnKbwoWuOj8iB0h5eF4djktbfC615lH3NlzP3tcDz/nqV8RsWUj7kydjhDEY5N1izlh++5jwUytj5DEY7nGR4nPhbIiD02QuEYHR41p+vd3N/OWpuUZUS6YkdwHDu/HRKOK3s75J5vpPZ2yOsbHm19bHf9Dzj2PixteJXIi9erDHZnRsNx8RJeix/c2/1kOF7E8DjekJVTZLgyes3PjHdPBsQx69qjT9eWPBkSsy44GfWapBmvJtj85mqCYYeHSxnnwrHn8HCR2rBHputvge/AdNc+H440Z82V/ounjk9d+zza8KhZlZyvYrKNjfg4Wj3cE46NQ4YP42lyykXOz+OJj2N0WTtr047yyvBhXnk/xqv+6XMf42V4GBspcSw7Azn8+cNw1C5rW30LHCmWtTmXr0lxzJ0EycfGIeHHlVcOg8BXNIdj1eoj8/I1NY6aDZ95+Zoax8Vtb2ykxlF+rST221/hWHWqR/LlKxzzzhNLexflxVH5zoO0YyM1jpqTkHMeh8JR9Q6GhMtXOKqGR/KxAUdpeCQfG3B49RWO+cta9wkc4zsXOxQ4Tn0Mz5CSAYfgEByCQ3AIDsEhOASH4JDgEByCQ3AIDsEhOASH4BAcgkOCQ3AIDsEhOASH4BAcgkNwSHAIDsEhOASH4BAcgkNwCA4JDsEhOASH4BAcgkNwCA4l6B/qcjL5kJ+4XwAAAABJRU5ErkJggg==",
};

export function manifestJson({ appName = "OpenGBiz" } = {}) {
  return {
    id: "/app",
    name: `${appName} — Google reviews, approval-gated`,
    short_name: appName,
    description:
      "Review replies, posts and reports for your Google Business Profile. " +
      "AI drafts, a human approves every word before anything posts.",
    lang: "en",
    dir: "ltr",
    start_url: "/app?source=pwa",
    scope: "/",
    display: "standalone",
    orientation: "portrait-primary",
    theme_color: "#09090b",
    background_color: "#09090b",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Approval queue", short_name: "Approvals", url: "/app#approvals",
        description: "Drafts waiting for a human decision" },
      { name: "Reviews inbox", short_name: "Reviews", url: "/app#reviews",
        description: "Unreplied reviews, low-star first" },
    ],
  };
}

// Head tags for /app (and optionally the landing page). theme-color is
// split light/dark so the installed window chrome matches the dashboard.
export const PWA_HEAD = `
<link rel="manifest" href="/manifest.webmanifest">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#fafafa">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#09090b">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="OpenGBiz">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`;

// Mobile bottom navigation (<=56rem, matching the existing sidebar
// breakpoint in dashboard.mjs). Five thumb targets; everything else lives
// behind "More", which opens a sheet linking the remaining sections.
// Badge mirrors the sidebar pending count via [data-pending-count].
const NAV_ITEMS = [
  ["overview", "Home", "M3 11.5 12 4l9 7.5V20a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"],
  ["reviews", "Reviews", "M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.6l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"],
  ["approvals", "Approvals", "M5 12.5l4.5 4.5L19 7.5"],
  ["clients", "Clients", "M4 21V5a1 1 0 0 1 1-1h9a1 1 0 0 1 1 1v16M15 9h4a1 1 0 0 1 1 1v11M2 21h20M8 8h3M8 12h3M8 16h3"],
  ["more", "More", "M5 12h.01M12 12h.01M19 12h.01"],
];
const MORE_ITEMS = [
  ["report", "Weekly report"], ["scheduled", "Posts"],
  ["templates", "Templates & voice"], ["onboarding", "Onboarding"],
  ["health", "Health"], ["audit", "Audit log"], ["settings", "Settings"],
];

export function bottomNavHtml() {
  const item = ([id, label, path]) =>
    `<a href="#${id}" data-bottom-nav="${id}"${id === "more" ? ' aria-haspopup="dialog" aria-expanded="false" id="more-btn"' : ""}>` +
    `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" ` +
    `stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg><span>${label}</span>` +
    (id === "approvals"
      ? '<span class="bottom-badge" data-pending-count hidden>–</span>' : "") +
    `</a>`;
  return `<nav class="bottom-nav" aria-label="Primary">${NAV_ITEMS.map(item).join("")}</nav>
<div class="more-sheet-backdrop" id="more-sheet" hidden>
  <div class="more-sheet" role="dialog" aria-modal="true" aria-label="More sections">
    <div class="more-sheet-head"><strong>More</strong>
      <button type="button" class="btn btn-ghost btn-sm" id="more-close">Close</button></div>
    ${MORE_ITEMS.map(([id, label]) => `<a href="#${id}" data-more-link>${label}</a>`).join("")}
  </div>
</div>
<div class="install-banner" id="install-banner" hidden>
  <span id="install-text">Install OpenGBiz for one-tap approvals from your home screen.</span>
  <button type="button" class="btn btn-sm" id="install-btn">Install</button>
  <button type="button" class="btn btn-ghost btn-sm" id="install-dismiss" aria-label="Dismiss install prompt">Not now</button>
</div>
<div class="offline-banner" id="offline-banner" role="status" hidden>
  You are offline. Live reviews and approvals need a connection — nothing shown is stale data.
</div>`;
}

export const PWA_CSS = `
.bottom-nav{display:none}
.install-banner,.offline-banner{display:none}
@media (max-width:56rem){
  .bottom-nav{display:grid;grid-template-columns:repeat(5,1fr);position:fixed;left:0;right:0;bottom:0;z-index:30;
    background:color-mix(in srgb,var(--surface) 92%,transparent);backdrop-filter:blur(14px) saturate(1.4);
    border-top:1px solid var(--border);padding:.35rem .25rem calc(.35rem + env(safe-area-inset-bottom))}
  .bottom-nav a{position:relative;display:grid;justify-items:center;gap:.1rem;padding:.45rem 0 .3rem;
    min-height:3.25rem;border-radius:.625rem;color:var(--muted);text-decoration:none;font-size:.68rem;font-weight:600}
  .bottom-nav a svg{width:1.4rem;height:1.4rem}
  .bottom-nav a[aria-current="true"]{color:var(--text);background:var(--surface2)}
  .bottom-badge{position:absolute;top:.2rem;right:calc(50% - 1.35rem);min-width:1.15rem;height:1.15rem;
    padding:0 .3rem;border-radius:999px;background:var(--amber-bg);color:var(--amber);
    font-size:.68rem;font-weight:700;display:grid;place-items:center}
  .bottom-badge[hidden]{display:none}
  main{padding-bottom:6.5rem}
  .toasts{bottom:5.5rem}
  .more-sheet-backdrop{position:fixed;inset:0;z-index:40;background:rgb(0 0 0/.45);display:grid;align-items:end}
  .more-sheet-backdrop[hidden]{display:none}
  .more-sheet{background:var(--surface);border-radius:1rem 1rem 0 0;padding:1rem 1rem calc(1rem + env(safe-area-inset-bottom));
    display:grid;gap:.25rem;max-height:80dvh;overflow:auto}
  .more-sheet-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:.5rem}
  .more-sheet a{padding:.8rem .75rem;border-radius:.625rem;text-decoration:none;font-weight:550;min-height:3rem}
  .more-sheet a:hover,.more-sheet a:focus-visible{background:var(--surface2)}
  .install-banner{display:flex;gap:.5rem;align-items:center;position:fixed;left:.75rem;right:.75rem;
    bottom:calc(4.75rem + env(safe-area-inset-bottom));z-index:35;background:var(--primary);color:var(--on-primary);
    border-radius:.75rem;padding:.7rem .8rem;font-size:.85rem;box-shadow:0 12px 32px rgb(0 0 0/.28)}
  .install-banner[hidden]{display:none}
  .install-banner .btn{background:var(--on-primary);color:var(--primary)}
  .install-banner .btn-ghost{background:transparent;color:var(--on-primary)}
  .offline-banner{display:block;position:fixed;left:.75rem;right:.75rem;top:calc(.75rem + env(safe-area-inset-top));
    z-index:35;background:var(--amber-bg);color:var(--amber);border-radius:.75rem;padding:.65rem .8rem;font-size:.85rem;font-weight:600}
  .offline-banner[hidden]{display:none}
  /* Approval inbox, one decision at a time: full-width card, sticky actions
     above the bottom nav, 48px targets, exact payload one tap away. */
  #approvals .queue-item{padding:1rem}
  #approvals .queue-item .row{position:sticky;bottom:calc(4.6rem + env(safe-area-inset-bottom));
    background:var(--surface);padding:.6rem 0 .2rem}
  #approvals .queue-item .btn{flex:1;justify-content:center;min-height:3rem;font-size:.95rem}
  .toolbar .btn,.toolbar .input{min-height:2.75rem}
  .table-wrap table{min-width:0}
}
@media (display-mode:standalone){
  .install-banner{display:none!important}
}`;

// Client bootstrap served at /pwa.js: registers the service worker, owns
// the install prompt (Chromium beforeinstallprompt + iOS manual steps),
// bottom-nav active state, More sheet, pending badge and offline banner.
// Stores only a dismissal timestamp — never tokens or client data.
export const PWA_CLIENT_JS = `
(function () {
"use strict";
if ("serviceWorker" in navigator) {
  window.addEventListener("load", function () {
    navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" })
      .catch(function () { /* offline shell is progressive enhancement */ });
  });
}
var standalone = window.matchMedia("(display-mode: standalone)").matches ||
  window.navigator.standalone === true;
var banner = document.getElementById("install-banner");
var installBtn = document.getElementById("install-btn");
var installText = document.getElementById("install-text");
var deferred = null;
function dismissedRecently() {
  try { var t = Number(localStorage.getItem("opengbiz-install-dismissed") || 0);
    return Date.now() - t < 14 * 864e5; } catch (e) { return false; }
}
function maybeShow() {
  if (!banner || standalone || dismissedRecently()) return;
  if (deferred) { banner.hidden = false; return; }
  var ios = /iphone|ipad|ipod/i.test(navigator.userAgent) && !window.MSStream;
  if (ios && installText) {
    installText.textContent = "Install: tap Share, then Add to Home Screen.";
    if (installBtn) installBtn.hidden = true;
    banner.hidden = false;
  }
}
window.addEventListener("beforeinstallprompt", function (e) {
  e.preventDefault(); deferred = e; maybeShow();
});
window.addEventListener("appinstalled", function () {
  deferred = null; if (banner) banner.hidden = true;
});
if (installBtn) installBtn.addEventListener("click", function () {
  if (!deferred) return;
  deferred.prompt();
  deferred.userChoice.then(function () { deferred = null; if (banner) banner.hidden = true; });
});
var dismiss = document.getElementById("install-dismiss");
if (dismiss) dismiss.addEventListener("click", function () {
  if (banner) banner.hidden = true;
  try { localStorage.setItem("opengbiz-install-dismissed", String(Date.now())); } catch (e) {}
});
maybeShow();

var offline = document.getElementById("offline-banner");
function syncOnline() { if (offline) offline.hidden = navigator.onLine; }
window.addEventListener("online", syncOnline);
window.addEventListener("offline", syncOnline);
syncOnline();

// Bottom nav: highlight the section in view; More opens the sheet.
var navLinks = [].slice.call(document.querySelectorAll("[data-bottom-nav]"));
var moreBtn = document.getElementById("more-btn");
var sheet = document.getElementById("more-sheet");
var moreClose = document.getElementById("more-close");
var moreIds = ["report", "scheduled", "templates", "onboarding", "health", "audit", "settings"];
function setCurrent(id) {
  navLinks.forEach(function (a) {
    var key = a.getAttribute("data-bottom-nav");
    var on = key === id || (key === "more" && moreIds.indexOf(id) > -1);
    if (on) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
  });
}
function fromHash() { setCurrent((location.hash || "#overview").slice(1)); }
window.addEventListener("hashchange", fromHash);
fromHash();
if ("IntersectionObserver" in window) {
  var io = new IntersectionObserver(function (entries) {
    entries.forEach(function (e) { if (e.isIntersecting) setCurrent(e.target.id); });
  }, { rootMargin: "-30% 0px -60% 0px" });
  ["overview", "reviews", "approvals", "clients"].concat(moreIds).forEach(function (id) {
    var el = document.getElementById(id); if (el) io.observe(el);
  });
}
function closeSheet() {
  if (!sheet) return;
  sheet.hidden = true;
  if (moreBtn) { moreBtn.setAttribute("aria-expanded", "false"); moreBtn.focus(); }
}
if (moreBtn && sheet) moreBtn.addEventListener("click", function (e) {
  e.preventDefault();
  sheet.hidden = false;
  moreBtn.setAttribute("aria-expanded", "true");
  if (moreClose) moreClose.focus();
});
if (moreClose) moreClose.addEventListener("click", closeSheet);
if (sheet) {
  sheet.addEventListener("click", function (e) { if (e.target === sheet) closeSheet(); });
  [].slice.call(sheet.querySelectorAll("[data-more-link]")).forEach(function (a) {
    a.addEventListener("click", function () { sheet.hidden = true; });
  });
}
document.addEventListener("keydown", function (e) {
  if (e.key === "Escape" && sheet && !sheet.hidden) closeSheet();
});

// Pending badge: mirror the sidebar count (app.js owns the number).
function syncBadge() {
  var src = document.querySelector(".sidebar [data-pending-count]");
  var badge = document.querySelector(".bottom-badge");
  if (!src || !badge) return;
  var n = parseInt(src.textContent, 10);
  badge.textContent = isFinite(n) && n > 99 ? "99+" : String(n || 0);
  badge.hidden = !(isFinite(n) && n > 0);
  if ("setAppBadge" in navigator) {
    if (isFinite(n) && n > 0) navigator.setAppBadge(n).catch(function () {});
    else navigator.clearAppBadge().catch(function () {});
  }
}
var sidebarCount = document.querySelector(".sidebar [data-pending-count]");
if (sidebarCount && "MutationObserver" in window)
  new MutationObserver(syncBadge).observe(sidebarCount, { childList: true, characterData: true, subtree: true });
syncBadge();
})();
`;

// Service worker source served at /sw.js. Allowlist-only caching; see the
// security contract at the top of this file. Push handlers are inert until
// the gated push design ships — no subscription endpoint exists yet.
export const SERVICE_WORKER_JS = `
"use strict";
var CACHE = ${JSON.stringify(PWA_CACHE)};
var PRECACHE = ${JSON.stringify(PRECACHE_URLS)};
var NEVER = ${JSON.stringify(NEVER_CACHE_PREFIXES)};

self.addEventListener("install", function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(PRECACHE); })
    .then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
function neverCache(url) {
  return NEVER.some(function (p) { return url.pathname === p || url.pathname.indexOf(p) === 0; });
}
self.addEventListener("fetch", function (e) {
  var req = e.request;
  if (req.method !== "GET") return; // writes always hit the network
  var url;
  try { url = new URL(req.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return;
  if (req.headers.get("authorization")) return;
  if (neverCache(url) && PRECACHE.indexOf(url.pathname) === -1) {
    // Auth/API/dashboard: network only. A failed navigation gets the
    // offline page, never a cached copy of signed-in HTML or data.
    if (req.mode === "navigate") {
      e.respondWith(fetch(req).catch(function () {
        return caches.match("/offline", { ignoreSearch: true });
      }));
    }
    return;
  }
  if (PRECACHE.indexOf(url.pathname) > -1) {
    // Static shell assets: cache-first, refreshed in the background.
    e.respondWith(caches.match(req, { ignoreSearch: true }).then(function (hit) {
      var refresh = fetch(req).then(function (res) {
        if (res.ok && !res.headers.get("set-cookie")) {
          var copy = res.clone();
          caches.open(CACHE).then(function (c) { c.put(req, copy); });
        }
        return res;
      }).catch(function () { return hit; });
      return hit || refresh;
    }));
    return;
  }
  // Everything else (landing, docs, legal): network-first, no caching.
  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(function () {
      return caches.match("/offline", { ignoreSearch: true });
    }));
  }
});

// --- Push (gated: inert until VAPID + subscription store + opt-in ship) ---
// Payload contract: { title, body, url, tag } with generic copy only —
// counts, never review text or names. See docs/app-layout.md.
self.addEventListener("push", function (e) {
  var data = {};
  try { data = e.data ? e.data.json() : {}; } catch (err) { data = {}; }
  var title = String(data.title || "OpenGBiz").slice(0, 80);
  var body = String(data.body || "Something needs your approval.").slice(0, 160);
  var url = typeof data.url === "string" && data.url.indexOf("/app") === 0
    ? data.url : "/app#approvals";
  e.waitUntil(self.registration.showNotification(title, {
    body: body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: String(data.tag || "opengbiz").slice(0, 64),
    data: { url: url },
  }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var target = (e.notification.data && e.notification.data.url) || "/app#approvals";
  e.waitUntil(clients.matchAll({ type: "window", includeUncontrolled: true })
    .then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var c = list[i];
        if (new URL(c.url).origin === self.location.origin && "focus" in c) {
          if ("navigate" in c) c.navigate(target);
          return c.focus();
        }
      }
      return clients.openWindow(target);
    }));
});
`;

export function offlineHtml({ appName = "OpenGBiz" } = {}) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Offline — ${appName}</title>
<style>:root{color-scheme:light dark;--bg:#fafafa;--fg:#09090b;--muted:#52525b;--card:#fff;--border:#e4e4e7}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--fg:#fafafa;--muted:#a1a1aa;--card:#101012;--border:#27272a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);min-height:100dvh;display:grid;place-items:center;
font-family:ui-sans-system,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:1.25rem}
.card{background:var(--card);border:1px solid var(--border);border-radius:1rem;padding:1.75rem;max-width:24rem;text-align:center}
img{width:4rem;height:4rem;border-radius:1rem}h1{font-size:1.3rem;letter-spacing:-.02em;margin:1rem 0 .5rem}
p{color:var(--muted);margin:0 0 1.25rem}a{display:inline-block;background:var(--fg);color:var(--bg);
padding:.8rem 1.4rem;border-radius:.625rem;text-decoration:none;font-weight:650;min-height:3rem}</style></head>
<body><main class="card">
<img src="/icons/icon-192.png" alt="">
<h1>You are offline</h1>
<p>Live reviews and approvals need a connection, so nothing stale is shown here.
Reconnect and reopen ${appName} — drafts waiting for approval are safe on the server.</p>
<a href="/app">Try again</a>
</main></body></html>`;
}

const SEC_HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

function iconBytes(name) {
  const b64 = ICONS_B64[name];
  if (!b64) return null;
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * PWA routes. Returns a Response or null to fall through.
 * Wire in worker.mjs before the unknown-path auth gate:
 *   const pwa = handlePwaRoute(req); if (pwa) return pwa;
 */
export function handlePwaRoute(req) {
  const url = new URL(req.url);
  const path = url.pathname;
  const iconMatch = path.match(/^\/icons\/(icon-192|icon-512|icon-maskable-512|apple-touch-icon)\.png$/);
  const isPwa = path === "/manifest.webmanifest" || path === "/sw.js" ||
    path === "/offline" || path === "/pwa.js" || !!iconMatch;
  if (!isPwa) return null;
  if (req.method !== "GET" && req.method !== "HEAD")
    return new Response(JSON.stringify({ error: { code: "method_not_allowed", message: "GET only", retryable: false } }),
      { status: 405, headers: { "content-type": "application/json", allow: "GET, HEAD", ...SEC_HEADERS } });
  const head = req.method === "HEAD";

  if (path === "/manifest.webmanifest")
    return new Response(head ? null : JSON.stringify(manifestJson()), {
      headers: { "content-type": "application/manifest+json;charset=utf-8",
        "cache-control": "public, max-age=3600", ...SEC_HEADERS } });
  if (path === "/sw.js")
    return new Response(head ? null : SERVICE_WORKER_JS, {
      headers: { "content-type": "text/javascript;charset=utf-8",
        "cache-control": "no-cache", "service-worker-allowed": "/",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'", ...SEC_HEADERS } });
  if (path === "/pwa.js")
    return new Response(head ? null : PWA_CLIENT_JS, {
      headers: { "content-type": "text/javascript;charset=utf-8",
        "cache-control": "public, max-age=300, stale-while-revalidate=3600",
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'", ...SEC_HEADERS } });
  if (path === "/offline")
    return new Response(head ? null : offlineHtml(), {
      headers: { "content-type": "text/html;charset=utf-8",
        "cache-control": "public, max-age=3600",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        ...SEC_HEADERS } });
  const bytes = iconBytes(`${iconMatch[1]}.png`);
  return new Response(head ? null : bytes, {
    headers: { "content-type": "image/png",
      "cache-control": "public, max-age=86400, stale-while-revalidate=604800", ...SEC_HEADERS } });
}
