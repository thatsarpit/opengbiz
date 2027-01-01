// Capture REAL dashboard screenshots from the committed dashboard-preview.html.
// Demo/sample data only — the page itself is labelled "Demo mode".
// Usage:
//   node scripts/preview.mjs            # regenerate preview from current code
//   CHROME_BIN=/path/to/chrome node scripts/capture-screenshots.mjs
//   node scripts/capture-screenshots.mjs --playwright   # if playwright is installed
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const preview = resolve(here, "../dashboard-preview.html");
if (!existsSync(preview)) { console.error("Missing", preview, "— run: node scripts/preview.mjs"); process.exit(1); }
const url = "file://" + preview;
const shots = [
  { file: "dashboard-demo-desktop.png", width: 1440, height: 1100 },
  { file: "dashboard-demo-mobile.png", width: 390, height: 844 },
];

if (process.argv.includes("--playwright")) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  for (const s of shots) {
    const page = await browser.newPage({ viewport: { width: s.width, height: s.height } });
    await page.goto(url); await page.waitForTimeout(300);
    await page.screenshot({ path: join(here, "../assets", s.file) });
    console.log("wrote", s.file);
  }
  const dark = await browser.newPage({ viewport: { width: 1440, height: 1100 }, colorScheme: "dark" });
  await dark.goto(url); await dark.waitForTimeout(300);
  await dark.screenshot({ path: join(here, "../assets", "dashboard-demo-desktop-dark.png") });
  console.log("wrote dashboard-demo-desktop-dark.png");
  await browser.close();
} else {
  const chrome = process.env.CHROME_BIN || "google-chrome";
  for (const s of shots) {
    execFileSync(chrome, ["--headless=new", "--disable-gpu", "--no-sandbox", "--hide-scrollbars",
      `--window-size=${s.width},${s.height}`, `--screenshot=${join(here, "../assets", s.file)}`, url], { stdio: "inherit" });
    console.log("wrote", s.file);
  }
}
console.log("Checklist: demo pill + sample-data banner visible, no real names/tokens, alt text in 03-dashboard-screenshot-plan.md");
