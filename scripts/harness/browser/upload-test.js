/* Optional browser test (not part of the project's dependencies).
 * Install once, outside the project's dependency list:
 *   npm i --no-save @sparticuz/chromium@131 puppeteer-core@23
 * Start the app first (npm run build && npx next start -p 3200), then run with node.
 * Screenshots and fixtures are written to /tmp/browser. */
/* eslint-disable @typescript-eslint/no-require-imports */
const chromium = require("@sparticuz/chromium");
const puppeteer = require("puppeteer-core");
const fs = require("fs");
(async () => {
  fs.writeFileSync("/tmp/browser/Upload.sol", fs.readFileSync("/home/claude/work/SmartScribe2/eval/contracts/reentrancy.sol"));
  const browser = await puppeteer.launch({ executablePath: await chromium.executablePath(), args: chromium.args, headless: true, defaultViewport: { width: 1280, height: 900 } });
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:3200/analyze", { waitUntil: "networkidle0" });
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Upload .sol file")).click());
  await new Promise((r) => setTimeout(r, 300));
  const input = await page.$("input[type=file]");
  await input.uploadFile("/tmp/browser/Upload.sol");
  await new Promise((r) => setTimeout(r, 1000));
  const value = await page.$eval("textarea[aria-label='Solidity source']", (t) => t.value);
  console.log("textarea loaded from upload:", value.includes("contract") ? "yes" : "no", "| length", value.length);
  console.log("info:", await page.evaluate(() => (document.body.innerText.match(/Loaded Upload\.sol[^\n]*/) || ["(none)"])[0]));
  // Reject a non-.sol file.
  fs.writeFileSync("/tmp/browser/bad.txt", "hello");
  await page.evaluate(() => [...document.querySelectorAll("button")].find((b) => b.textContent.includes("Upload .sol file")).click());
  await (await page.$("input[type=file]")).uploadFile("/tmp/browser/bad.txt");
  await new Promise((r) => setTimeout(r, 800));
  console.log("reject message:", await page.evaluate(() => (document.body.innerText.match(/Choose a Solidity file[^\n]*/) || ["(none)"])[0]));
  await page.screenshot({ path: "/tmp/browser/07-upload-reject.png" });
  await browser.close();
})().catch((e) => { console.error("UPLOAD TEST FAILED:", e.message); process.exit(1); });
