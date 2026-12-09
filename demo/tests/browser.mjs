import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";

const baseURL = process.env.DEMO_URL || "http://127.0.0.1:5173";
const installed =
  process.env.LOCALAPPDATA &&
  join(
    process.env.LOCALAPPDATA,
    "ms-playwright/chromium-1255/chrome-win64/chrome.exe",
  );
const executablePath =
  process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH ||
  (installed && existsSync(installed) ? installed : undefined);
const artifacts = new URL("../test-results/", import.meta.url);
await mkdir(artifacts, { recursive: true });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
  acceptDownloads: true,
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
const screenshot = (name) =>
  page.screenshot({
    path: new URL(name, artifacts).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
    fullPage: true,
  });
async function downloadJSON() {
  const waiting = page.waitForEvent("download");
  await page.locator("#json").click();
  const downloaded = await waiting;
  return JSON.parse(await readFile(await downloaded.path(), "utf8"));
}
async function sameMembers(expected, actual) {
  assert.deepEqual(
    actual.map((n) => ({ id: n.id, members: [...n.members].sort() })),
    expected.map((n) => ({ id: n.id, members: [...n.members].sort() })),
  );
}
try {
  await page.goto(`${baseURL}/explore.html`);
  await page
    .locator("#component option")
    .first()
    .waitFor({ state: "attached" });
  const response = await context.request.get(`${baseURL}/examples/index.json`);
  assert.equal(response.status(), 200);
  const examples = await response.json();
  assert.ok(examples.length >= 3, "Real gallery examples must load");
  await page.locator("#gallery .example").first().click();
  const source = examples[0];
  assert.equal(await page.locator("#title").textContent(), source.title);
  assert.match(
    await page.locator("#source-note").textContent(),
    /Annotated components.*predicted wires & nets/i,
  );
  assert.equal(
    await page.locator("#output svg").getAttribute("viewBox"),
    `0 0 ${source.width} ${source.height}`,
  );
  assert.equal(
    await page.locator('#output svg [role="button"]').count(),
    source.components.length,
  );
  await page.locator('#output svg [role="button"]').first().focus();
  await page.keyboard.press("Enter");
  assert.equal(
    await page.locator("#component").inputValue(),
    source.components[0].id,
  );
  await screenshot("desktop-light.png");

  await page.locator("#mode").selectOption("corrected");
  await page.locator("#new-net").click();
  assert.equal((await downloadJSON()).nets.length, source.nets.length + 1);
  await page.locator("#undo").click();
  const malicious = "<img src=x onerror=alert(1)> R-edited";
  await page.locator("#label").fill(malicious);
  await page.locator("#label-form button").click();
  assert.equal(await page.locator("#label").inputValue(), malicious);
  assert.equal(
    await page.locator("img[onerror]").count(),
    0,
    "Labels must remain text, not injected HTML",
  );
  const membership = page.locator("#memberships input[type=checkbox]").first();
  const initialMember = await membership.isChecked();
  await membership.setChecked(!initialMember);
  const corrected = await downloadJSON();
  assert.equal(corrected.view, "corrected");
  assert.equal(corrected.components[0].label, malicious);
  assert.equal(
    corrected.nets[0].members.includes(source.components[0].id),
    !initialMember,
  );
  assert.equal(corrected.hasCorrections, true);
  assert.equal(corrected.correctionCount, 2);
  await page.locator("#undo").click();
  assert.equal(await membership.isChecked(), initialMember);
  assert.equal(await page.locator("#label").inputValue(), malicious);
  await page.locator("#reset").click();
  assert.equal(
    await page.locator("#label").inputValue(),
    source.components[0].label,
  );
  const restored = await downloadJSON();
  assert.equal(restored.hasCorrections, false);
  assert.equal(restored.correctionCount, 0);
  await sameMembers(source.nets, restored.nets);
  await page.locator("#undo").click();
  assert.equal(
    await page.locator("#label").inputValue(),
    malicious,
    "Reset must be undoable",
  );
  await page.locator("#reset").click();

  await page.locator("#mode").selectOption("original");
  await sameMembers(source.nets, (await downloadJSON()).nets);
  const failure = examples.find(
    (e) =>
      JSON.stringify(e.nets.map((n) => n.members)) !==
      JSON.stringify(e.referenceNets?.map((n) => n.members)),
  );
  assert.ok(
    failure,
    "Gallery must contain genuine prediction/reference disagreement",
  );
  await page
    .locator("#gallery .example")
    .nth(examples.findIndex((e) => e.id === failure.id))
    .click();
  await page.getByRole("button", { name: "Connectivity", exact: true }).click();
  await page.locator("#mode").selectOption("reference");
  await sameMembers(failure.referenceNets, (await downloadJSON()).nets);
  await screenshot("reference-connectivity.png");
  await page.locator("#mode").selectOption("original");
  await sameMembers(failure.nets, (await downloadJSON()).nets);
  await screenshot("prediction-failure.png");
  const raw = await page.locator("#raw-link").getAttribute("href");
  assert.equal((await context.request.get(`${baseURL}${raw}`)).status(), 200);
  for (const name of ["Sauvola mask", "Post-close mask"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await page.locator("#output img").evaluate((img) => img.decode());
    assert.equal(
      await page.locator("#output svg").count(),
      0,
      "ROI masks must not receive full-image overlays",
    );
  }
  await page
    .getByRole("button", { name: "Wires & endpoints", exact: true })
    .click();
  assert.ok(
    (await page.locator("#output svg line").count()) >= failure.wires.length,
  );
  if (failure.preprocessed) {
    await page
      .getByRole("button", { name: "Component occlusion", exact: true })
      .click();
    assert.equal(
      await page.locator("#output svg image").getAttribute("href"),
      failure.preprocessed,
    );
  }
  const textDownload = page.waitForEvent("download");
  await page.locator("#download").click();
  assert.match(
    await readFile(await (await textDownload).path(), "utf8"),
    /Not SPICE/,
  );
  await page.locator("#copy").click();
  await page.waitForFunction(() =>
    /copied|Clipboard unavailable/i.test(
      document.querySelector("#status").textContent,
    ),
  );
  assert.match(
    await page.locator("#status").textContent(),
    /copied|Clipboard unavailable/i,
  );

  await page.locator("#theme").click();
  assert.equal(
    await page.locator("html").evaluate((n) => n.classList.contains("dark")),
    true,
  );
  await screenshot("desktop-dark.png");
  await page.setViewportSize({ width: 390, height: 844 });
  await screenshot("mobile-dark.png");
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    ),
    "Mobile layout must not overflow horizontally",
  );
  await page.locator("#theme").click();
  await screenshot("mobile-light.png");
  const file = await context.request.get(`${baseURL}${source.image}`);
  await page
    .locator("#upload")
    .setInputFiles({
      name: "local-test.jpg",
      mimeType: "image/jpeg",
      buffer: await file.body(),
    });
  assert.match(
    await page.locator("#source-note").textContent(),
    /Preview only.*no detection/i,
  );
  assert.equal(await page.locator("#json").isDisabled(), true);
  assert.equal(await page.locator("#output svg").count(), 0);
  assert.match(
    await page.locator("#netlist").textContent(),
    /No inference output/i,
  );
  await screenshot("mobile-local-preview.png");
  await page.locator("#gallery .example").first().click();
  assert.equal(await page.locator("#json").isEnabled(), true);
  assert.equal(await page.locator("#mode").inputValue(), "original");
  assert.deepEqual(errors, []);
  console.log(
    `Browser QA passed: real examples, SVG keyboard selection, safe label editing, membership, undo/reset, reference separation, JSON/text exports, preprocessing, clipboard, themes, mobile, and local preview. Screenshots: ${artifacts.pathname}`,
  );
} finally {
  await browser.close();
}
