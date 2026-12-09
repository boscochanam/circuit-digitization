import { chromium } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  join(
    process.env.LOCALAPPDATA,
    "ms-playwright/chromium-1255/chrome-win64/chrome.exe",
  );
const browser = await chromium.launch({ headless: true, executablePath });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto((process.env.DEMO_URL || "http://127.0.0.1:5175") + "/explore.html");
await page.locator("#component option").first().waitFor({ state: "attached" });
await mkdir("test-results", { recursive: true });
await page.screenshot({ path: "test-results/desktop.png", fullPage: true });
await page.locator("#theme").click();
await page.screenshot({ path: "test-results/dark.png", fullPage: true });
await page.setViewportSize({ width: 390, height: 844 });
await page.screenshot({ path: "test-results/mobile.png", fullPage: true });
if (
  await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
)
  throw Error("Mobile horizontal overflow");
await browser.close();
if (errors.length) throw Error(errors.join("\n"));
console.log("Desktop, dark and mobile renders passed without page errors.");
