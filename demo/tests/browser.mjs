// End-to-end check of the assisted workflow in Chromium: a benchmark example through
// every step with corrections, the export, themes and phone width, and (when the
// detector model is present) the detector path.
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { base, launch } from "./launch.mjs";

const out = "test-results/";
await mkdir(out, { recursive: true });
const browser = await launch();
const errors = [];
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => d.accept());
  const stepIs = (label) =>
    page.waitForFunction(
      (l) => document.querySelector("#busy").hidden && document.querySelector(".step.current .label")?.textContent === l,
      label,
      { timeout: 180000 },
    );
  const scores = async () => (await page.locator(".strip tr.f1 td").allTextContents()).map((t) => parseFloat(t));

  await page.goto(base + "explore.html");
  await page.locator(".example").first().waitFor();
  await page.screenshot({ path: out + "source.png" });

  // Annotated example: precomputed output must match the paper's per-image counts.
  await page.click('[data-ex="c29-d2-p4"][data-start="annotations"]');
  await stepIs("Components");
  assert.deepEqual(await scores(), [0.813, 0.813]);
  assert.match(await page.locator(".tally .fine").textContent(), /TP 13, FP 2, FN 4/);
  await page.screenshot({ path: out + "components.png" });

  // Draw a box, then undo it.
  await page.click('[data-tool="draw"]');
  const box = await page.locator("svg.circuit").boundingBox();
  await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.05);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.1, { steps: 4 });
  await page.mouse.up();
  assert.equal(await page.locator(".step.current .count").textContent(), "1 edit");
  await page.click("#undo");
  assert.equal(await page.locator(".step.current .count").count(), 0);

  // Relabel a component: wires become stale and are re-extracted in Pyodide.
  await page.click('[data-tool="select"]');
  await page.locator(".comp-g").first().click({ force: true });
  await page.selectOption("#relabel", "19");
  assert.equal(await page.locator('.step.stale[data-step="wires"]').count(), 1);
  await page.click("#next");
  await stepIs("Wires");
  await page.screenshot({ path: out + "wires.png" });
  for (const layer of ["occluded", "mask", "image"]) await page.click(`[data-layer="${layer}"]`);
  await page.locator(".wire-hit").nth(3).click({ force: true });
  await page.click("#delete");
  await page.click("#next");
  await stepIs("Connections");
  const [auto, now] = await scores();
  assert.equal(auto, 0.813);
  assert.ok(Number.isFinite(now));
  const ids = await page.locator(".nets .nid").allTextContents();
  assert.deepEqual(ids, ids.map((_, i) => `n${i + 1}`), "net ids are n1..nK in list order");
  await page.locator("[data-focus]").first().click();
  await page.screenshot({ path: out + "connections.png" });

  // Export: automatic and corrected output side by side, with the correction log.
  // With open issues, the first press asks for confirmation.
  await page.click("#next");
  if (await page.locator("#next.armed").count()) {
    assert.match(await page.locator("#next").textContent(), /Continue with \d+ open issue/);
    await page.click("#next");
  }
  await stepIs("Export");
  const [download] = await Promise.all([page.waitForEvent("download"), page.click("#dl-json")]);
  const data = JSON.parse(await readFile(await download.path(), "utf8"));
  assert.equal(data.format, "circuit-digitization/assisted-v1");
  assert.equal(data.corrections.components.changed, 1);
  assert.equal(data.corrections.wires.removed, 1);
  assert.equal(data.reference_score.automatic.tp, 13);
  assert.ok(data.automatic.nets.length > 0 && data.nets.length > 0);
  await page.screenshot({ path: out + "export.png" });

  // Dark theme and phone width without horizontal scrolling.
  await page.click("#theme");
  await page.click('[data-step="nets"]');
  await page.screenshot({ path: out + "dark.png" });
  await page.setViewportSize({ width: 390, height: 844 });
  for (const step of ["components", "wires", "nets", "export"]) {
    await page.click(`[data-step="${step}"]`);
    await stepIs({ components: "Components", wires: "Wires", nets: "Connections", export: "Export" }[step]);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${step}: horizontal overflow`);
  }
  await page.screenshot({ path: out + "mobile.png", fullPage: true });

  // Detector path, when the model has been exported into public/models.
  const model = await page.request.head(base + "models/component-detector.onnx");
  if (model.ok()) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('[data-step="source"]');
    // Detector on the original photo, mapped into the benchmark frame: the paper's
    // end-to-end result for this example (both resistors found, F1 1.000).
    await page.click('[data-ex="c5-d1-p1"][data-start="detector"]');
    await stepIs("Components");
    assert.equal(await page.locator(".comp-g").count(), 10);
    assert.match(await page.locator(".classes").textContent(), /2 resistor/);
    assert.deepEqual(await scores(), [1, 1]);
    await page.click('[data-step="source"]');
    await page.click('[data-ex="c84-d2-p1"][data-start="detector"]');
    await stepIs("Components");
    assert.equal(await page.locator(".comp-g").count(), 44);
    assert.ok((await page.locator(".classes button").count()) > 1);
    await page.screenshot({ path: out + "detector.png" });
    console.log("Detector path passed.");

    // Upload: a smaller image is resized to the paper's 1024 px frame, then runs end to end.
    await page.click('[data-step="source"]');
    await page.setInputFiles("#upload", new URL("../public/examples/c29-d2-p4.jpg", import.meta.url).pathname);
    await stepIs("Components");
    assert.ok((await page.locator(".comp-g").count()) > 5);
    assert.equal(await page.locator(".strip tr.f1").count(), 0, "uploads have no reference score");
    await page.screenshot({ path: out + "upload-components.png" });
    await page.click("#next");
    await stepIs("Wires");
    await page.click("#next");
    await stepIs("Connections");
    await page.screenshot({ path: out + "upload-nets.png" });
    await page.click("#next");
    if (await page.locator("#next.armed").count()) await page.click("#next");
    await stepIs("Export");
    const [up] = await Promise.all([page.waitForEvent("download"), page.click("#dl-json")]);
    const upData = JSON.parse(await readFile(await up.path(), "utf8"));
    assert.equal(Math.max(upData.source.width, upData.source.height), 1024);
    assert.ok(Math.abs(upData.source.scale - 1024 / 704) < 1e-9);
    console.log("Upload path passed.");
  } else console.log("Detector model not present; detector path skipped.");
  assert.deepEqual(errors, []);
  console.log("Assisted workflow passed: example, corrections, re-extraction, join, export, themes, phone width.");
} finally {
  await browser.close();
}
