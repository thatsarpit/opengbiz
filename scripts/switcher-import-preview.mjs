#!/usr/bin/env node
// Local-only switcher import preview. Reads a competitor CSV export from
// disk and prints the normalised preview as JSON. The file is never
// uploaded, nothing is sent, and nothing posts to Google.
//
// Usage:
//   node scripts/switcher-import-preview.mjs export.csv [--source=birdeye] [--summary]
//   --source   birdeye | podium | nicejob | gatherup | grade-us | generic-csv
//   --summary  redact names/emails/phones/review text in the output
import { readFileSync } from "node:fs";
import { previewSwitcherImport, switcherTemplateBundle, SWITCHER_CAPS }
  from "../src/switcher-import.mjs";

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith("--"));
const source = (args.find(a => a.startsWith("--source=")) || "").split("=")[1] || null;
const summaryOnly = args.includes("--summary");
if (!file || args.includes("--help")) {
  console.error("Usage: node scripts/switcher-import-preview.mjs <export.csv> [--source=birdeye] [--summary]");
  process.exit(file ? 0 : 2);
}
let text;
try { text = readFileSync(file, "utf8"); }
catch (e) { console.error(`Cannot read ${file}: ${e.message}`); process.exit(2); }
if (new TextEncoder().encode(text).length > SWITCHER_CAPS.bytes) {
  console.error(`File is larger than ${Math.round(SWITCHER_CAPS.bytes / 1024)} KB; split it and preview each part.`);
  process.exit(2);
}
const preview = previewSwitcherImport(text, { source, summaryOnly });
const out = preview.ok
  ? { ...preview, template_bundle: switcherTemplateBundle(preview) }
  : preview;
console.log(JSON.stringify(out, null, 2));
process.exit(preview.ok ? 0 : 1);
