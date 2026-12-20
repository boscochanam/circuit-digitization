# Architecture

## Pages

- `index.html`: the project page, adapted from the Nerfies template (upstream
  commit 657409a62d59a93163872c0e4921cf651b987810). Template CSS is served
  locally; analytics and remote fonts are removed. Licence: CC BY-SA 4.0, see
  `public/template/NOTICE.md`. `src/paper.js` draws the example overlays.
- `explore.html`: the assisted digitizer (`src/main.js`).

Vite builds both pages into `dist` with relative asset paths (`base: "./"`), so
the site works under any sub-path, such as GitHub Pages.

## In-browser pipeline

All processing runs in a module Web Worker (`src/pipeline.worker.js`). The page
talks to it through `src/pipeline.js`, which runs one request at a time.

| Stage | Runtime | Code |
| --- | --- | --- |
| Image loading | Pyodide 0.27.7, OpenCV 4.10 | `py/assist.py` `load_image` |
| Components | ONNX Runtime Web 1.20.1 (WebAssembly) | YOLO26m-OBB, exported by `scripts/export_model.py`; letterbox and decoding in `assist.py` |
| Wires | Pyodide | `benchmark/join_eval_134.detect_wires`, configuration `best_candidate_v4` |
| Connections | Pyodide | `run_strategy("scale_completion")` |

`scripts/bundle-python.mjs` zips the repository modules that these stages
import, unchanged, together with `py/assist.py` (the browser entry points) and
a scikit-image stub. The stub is safe because `skeletonize` is only reached in
the `skeleton` extraction mode, and the deployed configuration uses `component`.

`scripts/vendor-runtime.mjs` copies the Pyodide core, the needed packages and
the ONNX Runtime files into `public/`, checking every package against the
SHA-256 in `pyodide-lock.json`. The site loads no code from a CDN. The detector
(86 MB) is kept in Cache Storage after the first download.

If Pyodide hits a fatal error, the page replaces the worker and reloads the
image for the next request.

## Equivalence checks

- `tests/pyodide-equivalence.mjs`: on every example, Pyodide wires, nodes and
  pins equal the native output (`raw.json`), the pair counts equal the paper's,
  and the JavaScript scorer equals the Python one.
- `scripts/check_detector.py`: ONNX plus the browser decoding equals
  `YOLO(.pt).predict` vertex for vertex. Both sides use the same decoded image,
  so this does not cover the colour JPEG decode difference noted in the README.

## Workflow state

`src/workflow.js` is pure and unit-tested. Each stage keeps the automatic output
next to the working copy, with undo and reset. Editing an earlier stage marks
later stages stale; they re-run when the user moves forward. A stage result is
applied only if the inputs it ran on are still current, and the page locks its
controls while a stage runs.

The first automatic result is kept for export, even after re-runs. Corrections
on layers that a re-run replaced stay in the correction log.

Component-level nets are numbered n1..nK: nets with more parts first, then
nets that reach only text, junction or crossover boxes, which are not listed.

## Export

The JSON export holds the automatic and the corrected versions, the correction
counts, the review time and, for examples, the F1 against the reference.
Coordinates are in the working frame; `source.scale` maps them back to the
original image. The netlist is structural: which parts share a net. No values,
device models or simulation are claimed.

## Privacy

Images never leave the browser. There is no analytics, server or third-party
API. Refreshing the page clears the session.

## Hosting

`.github/workflows/demo-pages.yml` builds the site, downloads the checkpoint at
a pinned Hugging Face revision, checks its SHA-256, exports the ONNX model, runs
all tests and deploys to GitHub Pages. The model is never committed.

## Licences

Pipeline code: MIT. Detector weights: AGPL-3.0 (`docs/model-card.md`); the site
serves them next to this public source. Example images and boxes: CC BY 4.0;
reference data: CC BY-SA 4.0 (`public/examples/ATTRIBUTION.md`).
