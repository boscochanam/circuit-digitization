import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
const base = process.env.DEMO_URL || "http://127.0.0.1:5173";
const browser = await chromium.launch({
  headless: true,
  executablePath:
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
    join(
      process.env.LOCALAPPDATA,
      "ms-playwright/chromium-1255/chrome-win64/chrome.exe",
    ),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(base);
  await page.locator("#teaser-nets svg").waitFor();
  assert.equal(await page.locator("h1").count(), 1);
  assert.equal(await page.locator(".publication-authors a").count(), 6);
  assert.equal(
    await page
      .locator('script[src*="google"],script[src*="analytics"]')
      .count(),
    0,
  );
  const examples = await (
    await page.request.get(base + "/examples/index.json")
  ).json();
  for (const e of examples) {
    await page.locator("#paper-example").selectOption(e.id);
    for (const stage of [
      "wires",
      "occlusion",
      "threshold",
      "closed",
      "nets",
      "reference",
    ]) {
      await page.locator("#paper-stage").selectOption(stage);
      const image = page.locator("#paper-output>img");
      if (await image.count()) await image.evaluate((n) => n.decode());
      else assert.equal(await page.locator("#paper-output svg").count(), 1);
      if (stage === "reference")
        assert.match(
          await page.locator("#paper-caption").textContent(),
          /Human-verified reference/,
        );
    }
  }
  await page.locator("#paper-example").selectOption(examples[1].id);
  await page.locator("#paper-stage").selectOption("wires");
  await mkdir("test-results", { recursive: true });
  await page.screenshot({
    path: "test-results/paper-desktop.png",
    fullPage: true,
  });
  await page.screenshot({ path: "test-results/paper-first-screen.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  await page.screenshot({
    path: "test-results/paper-mobile.png",
    fullPage: true,
  });
  await page
    .getByRole("link", { name: "Interactive demo", exact: true })
    .click();
  await page
    .locator("#component option")
    .first()
    .waitFor({ state: "attached" });
  assert.deepEqual(errors, []);
  console.log(
    "Paper page passed: 18 example/stage combinations, author links, template assets, responsive layout, and viewer navigation.",
  );
} finally {
  await browser.close();
}
