/* Optional browser test (not part of the project's dependencies).
 * Install once, outside the project's dependency list:
 *   npm i --no-save @sparticuz/chromium@131 puppeteer-core@23
 * Start the app first (npm run build && npx next start -p 3200), then run with node.
 * Screenshots and fixtures are written to /tmp/browser. */
/* eslint-disable @typescript-eslint/no-require-imports */
const chromium = require("@sparticuz/chromium");
const puppeteer = require("puppeteer-core");
(async () => {
  const browser = await puppeteer.launch({
    executablePath: await chromium.executablePath(),
    args: chromium.args,
    headless: true,
    defaultViewport: { width: 1280, height: 900 },
  });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  const B = "http://127.0.0.1:3200";

  await page.goto(B + "/", { waitUntil: "networkidle0" });
  await page.screenshot({ path: "/tmp/browser/01-home.png" });
  console.log("home title:", await page.title());

  await page.goto(B + "/analyze", { waitUntil: "networkidle0" });
  await page.screenshot({ path: "/tmp/browser/02-analyze-empty.png" });
  const tabs = await page.$$eval("button", (bs) => bs.map((b) => b.textContent.trim()).filter(Boolean));
  console.log("analyze buttons:", tabs.join(" | "));

  // Load the sample and run the deterministic analysis.
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Load sample")).click());
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Run hybrid analysis")).click());
  await page.waitForFunction(() => document.querySelector("[role=tablist]"), { timeout: 120000 });
  await new Promise((r) => setTimeout(r, 1500));
  await page.screenshot({ path: "/tmp/browser/03-report.png", fullPage: true });
  console.log("report tabs:", await page.$$eval("[role=tab]", (t) => t.map((x) => x.textContent.trim()).join(" | ")));

  await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.includes("Contract summary")).click());
  await page.waitForFunction(() => document.body.innerText.includes("Role and permission matrix") || document.body.innerText.includes("could not be built"), { timeout: 60000 });
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: "/tmp/browser/04-summary.png", fullPage: true });
  console.log("summary has matrix:", await page.evaluate(() => document.body.innerText.includes("Role and permission matrix")));

  await page.evaluate(() => [...document.querySelectorAll("[role=tab]")].find((t) => t.textContent.includes("Secure fix")).click());
  await new Promise((r) => setTimeout(r, 800));
  await page.screenshot({ path: "/tmp/browser/05-fix-tab.png", fullPage: true });

  await page.goto(B + "/dashboard", { waitUntil: "networkidle0" });
  await new Promise((r) => setTimeout(r, 1200));
  await page.screenshot({ path: "/tmp/browser/06-dashboard.png" });
  console.log("dashboard text sample:", (await page.evaluate(() => document.body.innerText)).slice(0, 160).replace(/\n/g, " / "));

  console.log("JS errors:", errors.length ? errors.slice(0, 5).join("\n") : "none");
  await browser.close();
})().catch((e) => { console.error("UI TEST FAILED:", e.message); process.exit(1); });
