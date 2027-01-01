// PWA shell: manifest installability, service-worker cache safety,
// offline page, icons, bottom nav and install prompt wiring.
import test from "node:test";
import assert from "node:assert/strict";
import {
  handlePwaRoute, manifestJson, offlineHtml, bottomNavHtml,
  PWA_HEAD, PWA_CSS, PWA_CLIENT_JS, SERVICE_WORKER_JS,
  PRECACHE_URLS, NEVER_CACHE_PREFIXES,
} from "../src/pwa.mjs";

const get = path => handlePwaRoute(new Request(`https://x${path}`));

test("manifest: installable shape, standalone, start_url is the live app", async () => {
  const res = get("/manifest.webmanifest");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /application\/manifest\+json/);
  const m = await res.json();
  assert.equal(m.name.includes("OpenGBiz"), true);
  assert.equal(m.short_name, "OpenGBiz");
  assert.equal(m.id, "/app");
  assert.equal(m.start_url, "/app?source=pwa");
  assert.equal(m.scope, "/");
  assert.equal(m.display, "standalone");
  assert.ok(m.theme_color && m.background_color);
  const sizes = m.icons.map(i => `${i.sizes}:${i.purpose}`);
  assert.ok(sizes.includes("192x192:any"), "192 any icon (Chrome installability)");
  assert.ok(sizes.includes("512x512:any"), "512 any icon (Chrome installability)");
  assert.ok(sizes.includes("512x512:maskable"), "512 maskable icon (Android adaptive)");
  for (const icon of m.icons) {
    assert.equal(icon.type, "image/png");
    assert.equal(get(icon.src).status, 200, `icon resolves: ${icon.src}`);
  }
  assert.deepEqual(manifestJson(), m);
});

test("icons: real PNGs at the declared pixel sizes", async () => {
  for (const [path, size] of [["/icons/icon-192.png", 192],
    ["/icons/icon-512.png", 512], ["/icons/icon-maskable-512.png", 512],
    ["/icons/apple-touch-icon.png", 180]]) {
    const res = get(path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers.get("content-type"), "image/png");
    const buf = new Uint8Array(await res.arrayBuffer());
    assert.deepEqual([...buf.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${path} PNG magic`);
    const view = new DataView(buf.buffer);
    assert.equal(view.getUint32(16), size, `${path} width`);
    assert.equal(view.getUint32(20), size, `${path} height`);
  }
  assert.equal(get("/icons/nope.png"), null, "unknown icon falls through");
});

test("service worker: precaches only the static shell, never auth/API data", async () => {
  const res = get("/sw.js");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type"), /text\/javascript/);
  assert.equal(res.headers.get("cache-control"), "no-cache");
  assert.equal(res.headers.get("service-worker-allowed"), "/");
  const sw = await res.text();
  assert.equal(sw, SERVICE_WORKER_JS);
  // Precache list is exactly the allowlist and contains no data routes.
  for (const url of PRECACHE_URLS) assert.ok(sw.includes(JSON.stringify(url)), url);
  for (const bad of ["/api/", "/app", "/dashboard", "/mcp", "/approvals", "/proposals"])
    assert.ok(!PRECACHE_URLS.some(u => u === bad || u.startsWith(bad)), `precache excludes ${bad}`);
  // Deny list covers every authenticated/sensitive surface.
  for (const prefix of ["/api/", "/app", "/mcp", "/approvals", "/proposals",
    "/oauth", "/connect", "/clients/", "/pubsub", "/webhooks/"])
    assert.ok(NEVER_CACHE_PREFIXES.includes(prefix), `never-cache ${prefix}`);
  // Writes, cross-origin and credentialed requests bypass the worker.
  assert.match(sw, /req\.method !== "GET"/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /authorization/);
  assert.match(sw, /set-cookie/);
  // Navigations are network-first with the offline page as fallback.
  assert.match(sw, /req\.mode === "navigate"/);
  assert.match(sw, /caches\.match\("\/offline"/);
  // Old shell caches are deleted on activate.
  assert.match(sw, /caches\.delete/);
});

test("service worker push: generic copy, deep link clamped to /app", () => {
  assert.match(SERVICE_WORKER_JS, /addEventListener\("push"/);
  assert.match(SERVICE_WORKER_JS, /showNotification/);
  assert.match(SERVICE_WORKER_JS, /addEventListener\("notificationclick"/);
  assert.match(SERVICE_WORKER_JS, /\/app#approvals/);
  // A push payload cannot steer the click off-app.
  assert.match(SERVICE_WORKER_JS, /data\.url\.indexOf\("\/app"\) === 0/);
});

test("offline page: honest, self-contained, no stale data", async () => {
  const res = get("/offline");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy"), /default-src 'none'/);
  const html = await res.text();
  assert.equal(html, offlineHtml());
  assert.match(html, /You are offline/);
  assert.match(html, /nothing stale is shown/);
  assert.match(html, /href="\/app"/);
  assert.doesNotMatch(html, /<script/);
});

test("pwa routes: HEAD works, writes refused, other paths fall through", async () => {
  const head = handlePwaRoute(new Request("https://x/manifest.webmanifest", { method: "HEAD" }));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const post = handlePwaRoute(new Request("https://x/sw.js", { method: "POST" }));
  assert.equal(post.status, 405);
  assert.equal(get("/app"), null);
  assert.equal(get("/api/dashboard/bootstrap"), null);
  assert.equal(get("/"), null);
});

test("bottom nav: five thumb targets, approvals badge, More sheet", () => {
  const html = bottomNavHtml();
  const items = [...html.matchAll(/data-bottom-nav="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(items, ["overview", "reviews", "approvals", "clients", "more"]);
  assert.match(html, /aria-label="Primary"/);
  assert.match(html, /data-pending-count/);
  for (const id of ["report", "scheduled", "templates", "onboarding", "health", "audit", "settings"])
    assert.ok(html.includes(`href="#${id}"`), `more sheet links ${id}`);
  assert.match(html, /id="install-banner"/);
  assert.match(html, /id="offline-banner"/);
  // CSS: mobile-only, safe-area aware, 48px+ targets, sticky approval actions.
  assert.match(PWA_CSS, /@media \(max-width:56rem\)/);
  assert.match(PWA_CSS, /env\(safe-area-inset-bottom\)/);
  assert.match(PWA_CSS, /#approvals \.queue-item \.btn\{[^}]*min-height:3rem/);
  assert.match(PWA_CSS, /display-mode:standalone/);
});

test("client JS: registers SW, install prompt incl. iOS, stores no data", async () => {
  const res = get("/pwa.js");
  assert.equal(res.status, 200);
  const js = await res.text();
  assert.equal(js, PWA_CLIENT_JS);
  assert.match(js, /serviceWorker\.register\("\/sw\.js"/);
  assert.match(js, /beforeinstallprompt/);
  assert.match(js, /Add to Home Screen/); // iOS has no install prompt event
  assert.match(js, /appinstalled/);
  assert.match(js, /setAppBadge/);
  // Only an install-dismissal timestamp may touch storage.
  const stores = [...js.matchAll(/localStorage\.setItem\("([^"]+)"/g)].map(m => m[1]);
  assert.deepEqual(stores, ["opengbiz-install-dismissed"]);
  assert.doesNotMatch(js, /fetch\(|XMLHttpRequest|document\.cookie/);
});

test("head tags: manifest, theme colours, apple touch icon", () => {
  assert.match(PWA_HEAD, /rel="manifest" href="\/manifest\.webmanifest"/);
  assert.match(PWA_HEAD, /apple-touch-icon/);
  assert.match(PWA_HEAD, /apple-mobile-web-app-capable/);
  assert.equal((PWA_HEAD.match(/name="theme-color"/g) || []).length, 2);
});
