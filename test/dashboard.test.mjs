// Dashboard frontend: sections, demo mode, accessibility hooks, escaping,
// no external resources, no secrets, approval queue is local-demo only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dashboardHtml, demoDashboardHtml } from "../src/dashboard.mjs";
import worker from "../src/worker.mjs";

test("dashboard: all sections with demo KPIs, inbox drafts, queue, clients, report, onboarding", () => {
  const html = demoDashboardHtml();
  for (const id of ["overview", "reviews", "approvals", "clients", "report", "onboarding"])
    assert.match(html, new RegExp(`id="${id}"`), `section ${id}`);
  for (const needle of ["Average rating", "4.14", "Unreplied reviews", "profile completeness",
    "Reviews inbox", "Draft reply", "Approval queue", "Pending approval",
    "Demo Café (sample data)", "Sample Dental Studio", "Weekly report",
    "Top searches", "cafe near me", "Onboarding", "5/5", "Demo mode", "Sample data"])
    assert.ok(html.includes(needle), needle);
  // 7 sample reviews, 5 unreplied drafts queued for approval
  assert.equal((html.match(/data-review /g) || []).length, 7);
  assert.equal((html.match(/data-queue-item="q/g) || []).length, 5);
  assert.match(html, /data-pending-count>5</);
  assert.match(html, /Approve \(demo\)/);
  assert.match(html, /human-held/); // real approval path explained, not faked
  assert.doesNotMatch(html, /whatsapp/i);
});

test("dashboard: accessible + responsive + light/dark, no build step or external assets", () => {
  const html = demoDashboardHtml();
  assert.match(html, /name="viewport"/);
  assert.match(html, /class="skip" href="#main"/);
  assert.match(html, /<main id="main">/);
  assert.match(html, /aria-label="Dashboard sections"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /aria-label="4 out of 5 stars"|aria-label="5 out of 5 stars"/);
  assert.match(html, /prefers-color-scheme:dark/);
  assert.match(html, /data-theme="dark"/);
  assert.match(html, /id="theme-toggle" aria-pressed=/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /@media \(max-width:56rem\)/); // sidebar collapses on mobile
  assert.match(html, /data-filter="unreplied"/);
  assert.match(html, /id="review-search"/);
  // zero external resources: no CDN, fonts, images or script src
  assert.doesNotMatch(html, /<link\b|<script[^>]+\bsrc=|<img\b|url\(\s*https?:|fonts\.googleapis/);
  assert.doesNotMatch(html, /fetch\(|XMLHttpRequest/); // demo UI makes no network calls
});

test("dashboard: demo mode carries no secrets or real-client identifiers", () => {
  const html = demoDashboardHtml();
  assert.doesNotMatch(html, /Bearer\s+[A-Za-z0-9._-]{8,}/);
  assert.doesNotMatch(html, /accounts\/\d|locations\/\d/); // no real GBP resource ids
  assert.match(html, /No Google account, no secrets, nothing posts/);
});

test("dashboard: every caller-shaped field is escaped (reviews, clients, queue, onboarding)", () => {
  const evil = `<script>alert(1)</script><img src=x onerror=alert(2)>`;
  const html = dashboardHtml({
    report: { label: evil, summary: { averageRating: evil, total: 1, unreplied: 1, lowStarUnreplied: 1 },
      new_reviews: { count: 1, averageRating: 1 }, period_days: 7, text: evil,
      keywords: [{ keyword: evil, impressions: 3 }] },
    audit: { score: evil, grade: evil, missing: [{ id: evil, fix: evil }] },
    drafts: { count: 1, drafts: [{ review_id: "r1", stars: 1, reviewer: evil, language: "en", draft: evil, low_star: true }] },
    reviews: [{ review_id: "r1", stars: 1, reviewer: evil, comment: evil, created_at: new Date().toISOString(), replied: false }],
    clients: [{ id: evil, label: evil, status: evil, detail: evil, rating: evil, unreplied: 1, progress: evil }],
    onboarding: { label: evil, progress: "0/1", ready: false, next_step: evil,
      steps: [{ id: "x", label: evil, done: false, next: evil }] },
  });
  assert.ok(!html.includes("<script>alert"), "script escaped");
  assert.ok(!html.includes("<img src=x"), "img escaped");
  assert.ok(!html.includes("onerror=alert(2)>"), "handler escaped");
  assert.match(html, /&lt;script&gt;/);
});

test("dashboard: empty states render without reviews, clients or queue items", () => {
  const html = dashboardHtml({
    report: { summary: { averageRating: 0, total: 0, unreplied: 0, lowStarUnreplied: 0 },
      new_reviews: { count: 0 }, period_days: 7, text: "No reviews yet." },
    audit: { score: 0, grade: "critical", missing: [] },
    drafts: { count: 0, drafts: [] },
  });
  assert.match(html, /No reviews yet/);
  assert.match(html, /Queue is clear/);
  assert.match(html, /No clients connected yet/);
  assert.doesNotMatch(html, /undefined|NaN/);
});

test("worker: GET /dashboard is public demo with script CSP; other pages stay script-free", async () => {
  const env = { DB: { prepare: () => ({ bind: () => ({ first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }),
    first: async () => null, all: async () => ({ results: [] }), run: async () => ({}) }) } };
  const dash = await worker.fetch(new Request("https://x/dashboard"), env);
  assert.equal(dash.status, 200);
  assert.match(dash.headers.get("content-security-policy"), /default-src 'none'/);
  assert.match(dash.headers.get("content-security-policy"), /script-src 'unsafe-inline'/);
  assert.equal(dash.headers.get("x-frame-options"), "DENY");
  const body = await dash.text();
  assert.match(body, /Approval queue/);
  assert.doesNotMatch(body, /whatsapp/i);
  const docs = await worker.fetch(new Request("https://x/docs"), env);
  assert.doesNotMatch(docs.headers.get("content-security-policy"), /script-src/);
});

test("dashboard-preview.html exists, is standalone demo HTML with all sections", () => {
  const html = readFileSync(new URL("../dashboard-preview.html", import.meta.url), "utf8");
  assert.match(html, /^<!doctype html>/i);
  for (const id of ["overview", "reviews", "approvals", "clients", "report", "onboarding"])
    assert.ok(html.includes(`id="${id}"`), id);
  assert.match(html, /Sample data/);
  assert.doesNotMatch(html, /whatsapp/i);
  assert.doesNotMatch(html, /<script[^>]+\bsrc=/);
});
