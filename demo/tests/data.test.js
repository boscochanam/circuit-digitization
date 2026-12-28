import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { resolve, dirname, relative, sep, basename } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { validateExample } from "../src/examples.js";

const publicRoot = fileURLToPath(new URL("../public/", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const sha256 = (path) =>
  createHash("sha256").update(readFileSync(path)).digest("hex");
// Text sources hash with LF line endings, so Windows (CRLF) checkouts verify too.
const textSha256 = (path) =>
  createHash("sha256")
    .update(readFileSync(path, "latin1").replaceAll("\r\n", "\n"), "latin1")
    .digest("hex");

function filesBelow(root) {
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(root, entry.name);
    return entry.isDirectory() ? filesBelow(path) : [path];
  });
}

const jsonFiles = filesBelow(publicRoot).filter((path) =>
  path.endsWith(".json"),
);
const examples = [];
function collect(value, path) {
  if (!value || typeof value !== "object") return;
  if (
    typeof value.image === "string" &&
    ("components" in value || "wires" in value)
  ) {
    examples.push({ value, path });
    return;
  }
  for (const child of Object.values(value)) collect(child, path);
}
for (const path of jsonFiles)
  collect(JSON.parse(readFileSync(path, "utf8")), path);

function localAsset(url) {
  assert.equal(typeof url, "string");
  assert.ok(
    !/^[a-z][a-z0-9+.-]*:/i.test(url) && !url.startsWith("/"),
    `Asset must be a relative local path: ${url}`,
  );
  const path = resolve(publicRoot, decodeURIComponent(url.split(/[?#]/)[0]));
  const rel = relative(publicRoot, path);
  assert.ok(
    rel && rel !== ".." && !rel.startsWith(".." + sep),
    `Asset escapes public root: ${url}`,
  );
  assert.ok(existsSync(path), `Missing asset: ${url}`);
  return path;
}

function imageSize(path) {
  const data = readFileSync(path);
  if (
    data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    assert.equal(data.toString("ascii", 12, 16), "IHDR");
    return [data.readUInt32BE(16), data.readUInt32BE(20)];
  }
  if (data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2;
    while (offset < data.length) {
      assert.equal(data[offset++], 0xff, "Invalid JPEG marker");
      while (data[offset] === 0xff) offset++;
      const marker = data[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = data.readUInt16BE(offset);
      assert.ok(
        length >= 2 && offset + length <= data.length,
        "Invalid JPEG segment",
      );
      if (
        [
          0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd,
          0xce, 0xcf,
        ].includes(marker)
      ) {
        return [data.readUInt16BE(offset + 5), data.readUInt16BE(offset + 3)];
      }
      offset += length;
    }
  }
  assert.fail(
    `Expected a genuine PNG/JPEG research image, not an illustration: ${path}`,
  );
}

test("shipped example data exists and example IDs are unique", () => {
  assert.ok(
    examples.length > 0,
    "No example graphs found under demo/public; asset QA cannot pass without data.",
  );
  assert.equal(
    new Set(examples.map(({ value }) => value.id)).size,
    examples.length,
  );
});

for (const { value: example, path } of examples) {
  test(`${example.id}: schema validation does not silently repair supplied data`, () => {
    assert.deepEqual(validateExample(example), example);
    assert.ok(
      example.components.length > 0,
      "Research example has no components",
    );
    assert.ok(
      example.wires.length > 0,
      "Research example has no wire segments",
    );
    for (const component of example.components)
      assert.ok(component.label.trim());
    for (const nets of [example.nets, example.referenceNets].filter(Boolean)) {
      for (const net of nets) {
        assert.equal(
          new Set(net.members).size,
          net.members.length,
          `Duplicate membership in ${net.id}`,
        );
        for (const id of net.members)
          assert.ok(
            example.components.some((c) => c.id === id),
            `Unknown component ${id}`,
          );
      }
    }
  });

  test(`${example.id}: declared coordinate space matches the genuine raster`, () => {
    assert.deepEqual(imageSize(localAsset(example.image)), [
      example.width,
      example.height,
    ]);
    const point = ([x, y], context) => {
      assert.ok(
        Number.isFinite(x) && Number.isFinite(y),
        `${context}: nonfinite coordinates`,
      );
      assert.ok(
        x >= 0 && x <= example.width && y >= 0 && y <= example.height,
        `${context}: (${x}, ${y}) outside ${example.width} x ${example.height}`,
      );
    };
    for (const c of example.components) {
      const [x, y, width, height] = c.bbox;
      assert.ok(width > 0 && height > 0, `${c.id}: invalid xywh box`);
      point([x, y], `${c.id} box origin`);
      point([x + width, y + height], `${c.id} box corner`);
    }
    for (const wire of example.wires) {
      point(wire.a, `${wire.id} endpoint A`);
      point(wire.b, `${wire.id} endpoint B`);
      assert.notDeepEqual(wire.a, wire.b, `${wire.id}: zero-length segment`);
    }
  });

  test(`${example.id}: provenance and redistribution attribution are supplied`, () => {
    assert.ok(
      example.provenance && Object.keys(example.provenance).length > 0,
      "Missing example provenance",
    );
    const provenance = JSON.stringify(example.provenance);
    const audit = readJson(resolve(dirname(path), "provenance.json"));
    assert.deepEqual(
      audit.examples.map((e) => e.id).sort(),
      examples.map((e) => e.value.id).sort(),
    );
    const record = audit.examples.find((e) => e.id === example.id);
    const metadataPath = resolve(
      repoRoot,
      "docs/research/experiments/revision2/per_image_inputs_n31.json",
    );
    const referencePath = resolve(
      repoRoot,
      "ground_truth/real_nets_verified.json",
    );
    assert.equal(
      textSha256(metadataPath),
      audit.metadata_sha256,
      "Benchmark metadata hash mismatch",
    );
    assert.equal(
      textSha256(referencePath),
      audit.reference_sha256,
      "Reference source hash mismatch",
    );
    assert.ok(
      Object.keys(audit.pipeline_source_sha256).length > 0,
      "Missing pipeline source hashes",
    );
    for (const [source, hash] of Object.entries(audit.pipeline_source_sha256)) {
      // The demo runs the uncompiled originals of these files (Numba does not run in a browser).
      const original = resolve(repoRoot, "demo/py/uncompiled", source);
      assert.equal(
        textSha256(existsSync(original) ? original : resolve(repoRoot, source)),
        hash,
        `Pipeline source hash mismatch: ${source}`,
      );
    }
    const metadata = readJson(metadataPath).images[record.benchmark_id];
    assert.ok(metadata, "Unknown benchmark identity");
    assert.equal(
      record.paired_label,
      metadata.hdc_label,
      "Not the recorded identity-label pair",
    );
    assert.equal(
      basename(record.image_source).replace(/\.jpg$/i, ".txt"),
      record.paired_label,
    );
    assert.equal(
      record.annotation_source,
      `ground_truth/component_labels/${record.benchmark_id}.txt`,
    );
    assert.equal(record.image_contains_embedded_gt, false);
    assert.equal(record.paired_label_equals_committed, true);
    assert.equal(
      sha256(localAsset(example.image)),
      record.image_sha256,
      "Image bytes differ from provenance",
    );
    const annotationPath = resolve(
      dirname(path),
      `${example.id}.annotations.txt`,
    );
    assert.equal(
      textSha256(annotationPath),
      record.annotation_sha256,
      "Annotation bytes differ from provenance",
    );
    assert.equal(
      textSha256(resolve(repoRoot, record.annotation_source)),
      record.annotation_sha256,
      "Shipped annotation differs from committed source",
    );
    assert.deepEqual(record.coordinate_dimensions, [
      example.width,
      example.height,
    ]);
    assert.deepEqual(record.coordinate_dimensions, metadata.img_wh);
    assert.ok(
      typeof record.coordinate_transform === "string" &&
        record.coordinate_transform.trim(),
    );
    const sidecars = filesBelow(dirname(path)).filter((p) =>
      /(?:license|attribution|readme)(?:\.(?:txt|md|json))?$/i.test(p),
    );
    const attribution =
      provenance + sidecars.map((p) => readFileSync(p, "utf8")).join("\n");
    assert.match(
      attribution,
      /CC.BY|Creative Commons/i,
      "Dataset license must not be replaced by the code MIT license",
    );
    assert.match(
      attribution,
      /CGHD|Bayer/i,
      "Missing CGHD dataset attribution",
    );
  });

  test(`${example.id}: geometry and connectivity are lossless projections of separate sources`, () => {
    const directory = dirname(path);
    const record = readJson(
      resolve(directory, "provenance.json"),
    ).examples.find((e) => e.id === example.id);
    const annotations = readFileSync(
      resolve(directory, `${example.id}.annotations.txt`),
      "utf8",
    )
      .trim()
      .split(/\r?\n/);
    assert.equal(example.components.length, annotations.length);
    annotations.forEach((line, i) => {
      const values = line.trim().split(/\s+/).map(Number);
      assert.equal(
        values.length,
        9,
        "Expected class and four normalized OBB vertices",
      );
      assert.ok(values.every(Number.isFinite));
      const xs = [1, 3, 5, 7].map((j) => Math.trunc(values[j] * example.width));
      const ys = [2, 4, 6, 8].map((j) =>
        Math.trunc(values[j] * example.height),
      );
      assert.equal(
        example.components[i].id,
        `c${i}`,
        "Annotation ordering changed",
      );
      assert.deepEqual(example.components[i].bbox, [
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs) - Math.min(...xs),
        Math.max(...ys) - Math.min(...ys),
      ]);
    });
    const raw = readJson(resolve(directory, `${example.id}.raw.json`));
    assert.equal(raw.strategy, "scale_completion");
    assert.deepEqual(
      example.wires,
      raw.wires.map(([a, b], i) => ({ id: `w${i}`, a, b })),
      "Displayed wires differ from raw predictions",
    );
    const keep = new Set(record.electrical_indices);
    const members = (indices) =>
      [...new Set(indices)]
        .filter((i) => keep.has(i))
        .sort((a, b) => a - b)
        .map((i) => `c${i}`);
    const predicted = raw.nodes
      .map((node) => ({
        id: `net-${node.node_id}`,
        members: members(node.pins.map((pin) => pin.component_idx)),
      }))
      .filter((net) => net.members.length);
    assert.deepEqual(
      example.nets,
      predicted,
      "Displayed predictions were repaired or regrouped",
    );
    const reference = readJson(
      resolve(directory, `${example.id}.reference.json`),
    );
    assert.deepEqual(
      reference,
      readJson(resolve(repoRoot, "ground_truth/real_nets_verified.json"))[
        record.benchmark_id
      ],
    );
    assert.deepEqual(reference.electrical_idxs, record.electrical_indices);
    assert.deepEqual(
      example.referenceNets,
      reference.nets.map((net, i) => ({
        id: `reference-${i}`,
        members: members(net.map((pin) => pin[0])),
      })),
      "Reference view differs from the independently supplied annotations",
    );
  });
}
