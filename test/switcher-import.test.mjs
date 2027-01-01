import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCsv, mapColumns, detectSwitcherSource, previewSwitcherImport,
  switcherTemplateBundle, listSwitcherVendors, SWITCHER_VENDORS }
  from "../src/switcher-import.mjs";
import { SWITCHER_PATHS, switcherHtml } from "../src/switcher-pages.mjs";
import { sitemapXml, robotsTxt } from "../src/legal.mjs";
import { importSettingsBundle } from "../src/dashboard-prefs.mjs";

const reviewsCsv = `Business Name,Reviewer,Rating,Review Text,Owner Response,Review Date,Review Source,Email,Phone
Example Café,Asha Example,5,"Loved it, will return","Thank you Asha! Glad you enjoyed your time with us.",2026-12-20,Google,asha@example.com,+91 90000 00001
Example Café,Rohan Example,1,Slow and rude,,2026-12-21,Google,rohan@example.com,+91 90000 00002
Example Café,Meera Example,4 stars,Good food,"Get 20% off next time, see example.com",2026-12-22,Google,meera@example.com,+91 90000 00003`;

test("csv: quoted commas/newlines, BOM, semicolon + tab delimiters", () => {
  const q = parseCsv('\uFEFFName,Review\n"Asha","line one\nline two, with comma"');
  assert.equal(q.ok, true);
  assert.equal(q.rows[0].Review, "line one\nline two, with comma");
  assert.equal(parseCsv("Name;Email\nAsha;asha@example.com").rows[0].Email, "asha@example.com");
  assert.equal(parseCsv("Name\tEmail\nAsha\tasha@example.com").delimiter, "\t");
  assert.equal(parseCsv("").ok, false);
  assert.equal(parseCsv("Name,Email").ok, false);
});

test("importer: reviews preview counts every star band, no gating filter", () => {
  const p = previewSwitcherImport(reviewsCsv);
  assert.equal(p.ok, true);
  assert.equal(p.auto_post, false);
  assert.equal(p.sends_anything, false);
  assert.equal(p.counts.reviews, 3);
  assert.equal(p.review_summary.by_stars[1], 1); // 1-star kept, not filtered
  assert.equal(p.review_summary.by_stars[5], 1);
  assert.equal(p.counts.unreplied, 1);
  assert.equal(p.mapping["Owner Response"], "reply_text");
  // Guardrail-tripping past reply (offer + link) is not a template candidate.
  assert.equal(p.template_candidates.length, 1);
  assert.match(p.template_candidates[0].body, /\{name\}/);
  assert.doesNotMatch(p.template_candidates[0].body, /Asha/);
  assert.equal(p.template_candidates[0].needs_human_review, true);
});

test("importer: opt-outs suppressed, consent never inferred, dedupe", () => {
  const csv = `First Name,Last Name,Email,Phone,Contact Status,Blocked,Date Added
Asha,Example,asha@example.com,+91 90000 00001,Active,,2026-11-01
Asha,Example,asha@example.com,+91 90000 00001,Active,,2026-11-01
Rohan,Example,rohan@example.com,+91 90000 00002,Active,yes,2026-11-02
Meera,Example,not-an-email,123,Active,,2026-11-03`;
  const p = previewSwitcherImport(csv, { source: "nicejob" });
  assert.equal(p.ok, true);
  assert.equal(p.source, "nicejob");
  assert.deepEqual(p.contacts.map(c => c.email), ["asha@example.com"]);
  assert.deepEqual(p.suppressed.map(c => c.email), ["rohan@example.com"]);
  assert.equal(p.contacts[0].consent, "unconfirmed");
  assert.ok(p.warnings.some(w => /suppressed/i.test(w)));
  assert.ok(p.warnings.some(w => /Consent is unconfirmed/.test(w)));
  assert.ok(p.warnings.some(w => /duplicate contact/.test(w)));
});

test("importer: summary mode redacts PII; unmapped + formula cells warned", () => {
  const csv = `Name,Email,Phone,Rating,Review Text,Internal Score
Asha Example,asha@example.com,+91 90000 00001,5,=SUM(A1:A2),99`;
  const p = previewSwitcherImport(csv, { summaryOnly: true });
  assert.equal(p.ok, true);
  assert.deepEqual(p.unmapped_columns, ["Internal Score"]);
  assert.ok(p.warnings.some(w => /formula/.test(w)));
  const blob = JSON.stringify(p);
  assert.doesNotMatch(blob, /asha@example\.com|90000|SUM/);
});

test("importer: fails closed on junk, oversize row count, unknown source falls back", () => {
  assert.equal(previewSwitcherImport("Foo,Bar\n1,2").ok, false);
  assert.equal(previewSwitcherImport("x".repeat(2 * 1024 * 1024 + 1)).ok, false);
  const p = previewSwitcherImport(reviewsCsv, { source: "not-a-vendor" });
  assert.equal(p.ok, true);
  assert.notEqual(p.source, "not-a-vendor");
  assert.equal(detectSwitcherSource(["Contact Status", "Date Added"]).source, "podium");
  assert.deepEqual(mapColumns(["Email", "E-mail"]).unmapped_columns, ["E-mail"]);
});

test("importer: template bundle round-trips through strict settings import", () => {
  const bundle = switcherTemplateBundle(previewSwitcherImport(reviewsCsv));
  const res = importSettingsBundle(JSON.stringify(bundle), { mode: "merge", current: {} });
  assert.equal(res.ok, true);
  assert.equal(res.counts.templates, 1);
  assert.equal(res.counts.rules, 0); // human decides rules; none invented
});

test("examples: shipped fictional exports preview cleanly", () => {
  for (const f of ["reviews-export.example.csv", "contacts-export.example.csv"]) {
    const text = readFileSync(new URL(`../examples/switcher-import/${f}`, import.meta.url), "utf8");
    const p = previewSwitcherImport(text);
    assert.equal(p.ok, true, f);
  }
  const contacts = previewSwitcherImport(readFileSync(
    new URL("../examples/switcher-import/contacts-export.example.csv", import.meta.url), "utf8"));
  assert.equal(contacts.counts.suppressed, 1);
});

test("switcher pages: hub + vendor pages honest, in sitemap/robots", () => {
  assert.equal(SWITCHER_VENDORS.length, 5);
  assert.equal(listSwitcherVendors().length, 5);
  for (const path of SWITCHER_PATHS) {
    const html = switcherHtml(path, "https://opengbiz.arpitbajpai.io");
    assert.ok(html.includes(`rel="canonical" href="https://opengbiz.arpitbajpai.io${path}"`), path);
    assert.match(html, /never a guarantee/);
    assert.match(html, /review gating/);
    assert.match(html, /Not affiliated/);
    assert.doesNotMatch(html, /guaranteed|best alternative/i, path);
    assert.ok(sitemapXml("https://opengbiz.arpitbajpai.io").includes(path), path);
  }
  assert.match(robotsTxt("https://opengbiz.arpitbajpai.io"), /Allow: \/switch\//);
  assert.equal(switcherHtml("/switch/from-nope/", "https://x.example"), null);
  const birdeye = switcherHtml("/switch/from-birdeye/", "https://opengbiz.arpitbajpai.io");
  assert.match(birdeye, /live on your Google listing/);
  assert.match(birdeye, /--source=birdeye/);
});
