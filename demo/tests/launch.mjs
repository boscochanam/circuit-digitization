// Shared Playwright setup for the browser checks. Uses Playwright's own Chromium
// unless PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH points at another build.
import { chromium } from "@playwright/test";

export const base = (process.env.DEMO_URL || "http://127.0.0.1:4173/").replace(/\/?$/, "/");
export const launch = () =>
  chromium.launch({
    headless: true,
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
  });
