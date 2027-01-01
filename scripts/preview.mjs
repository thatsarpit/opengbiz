// Regenerate dashboard-preview.html (standalone demo dashboard, sample data
// only — open it in any browser for a screenshot; no server or secrets).
// Usage: node scripts/preview.mjs
import { writeFileSync } from "node:fs";
import { demoDashboardHtml } from "../src/dashboard.mjs";
const out = new URL("../dashboard-preview.html", import.meta.url);
writeFileSync(out, demoDashboardHtml());
console.log(`wrote ${out.pathname}`);
