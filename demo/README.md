# Circuit Digitization demo

Project page and in-browser assisted digitizer for
[the IEEE Access paper](https://doi.org/10.1109/ACCESS.2026.3758721).
Code archive: [Zenodo](https://doi.org/10.5281/zenodo.21274158).

The demo runs the paper's own pipeline in the browser. Nothing is uploaded.

- **Components:** the fine-tuned YOLO26m-OBB detector, exported to ONNX and
  run with ONNX Runtime Web (WebAssembly).
- **Wires and connections:** the repository's Python code
  (`benchmark/join_eval_134.detect_wires`, `run_strategy("scale_completion")`)
  run unchanged in Pyodide in a Web Worker.

The pipeline runs end to end without help. After each stage the user can stop
and correct it before the next stage re-runs:

1. **Components:** check the detections, draw missing boxes, delete or relabel
   wrong ones.
2. **Wires:** add, move or delete wire segments. Dangling ends are marked.
3. **Connections:** add a part to a net, take it out, or start a new net.
4. **Export:** JSON with the automatic and the corrected versions side by side,
   the list of corrections and the review time, plus a plain netlist.

Bundled examples also show the component-pair F1 against the reference
connectivity, before and after corrections.

## Run locally

Requires Node.js 22 or later.

```sh
npm ci
python scripts/export_model.py   # optional: detector for uploads (needs ultralytics)
npm run dev -- --host 127.0.0.1
```

`npm run dev` and `npm run build` first bundle the repository's Python files
into `public/py/` and copy the Pyodide and ONNX Runtime files into
`public/pyodide/` and `public/ort/`. Each Pyodide package is checked against
the SHA-256 in `pyodide-lock.json`. The site loads no code from a CDN.

`export_model.py` downloads the checkpoint at a pinned Hugging Face revision,
checks its SHA-256 and writes `public/models/component-detector.onnx`. Without
it, the examples still work with the dataset's boxes, but uploads cannot run
detection. The model is never committed.

## Tests

```sh
npm test                 # workflow, metrics and example data (node --test)
npm run test:pyodide     # Pyodide output equals the native pipeline output
python scripts/check_detector.py   # ONNX + browser decode equals YOLO(.pt).predict
npm run test:e2e         # example detector start equals the paper's end-to-end run
npm run test:browser     # Playwright: full guided flow, desktop and mobile
python scripts/validate_examples.py   # from the repository root: example hashes
```

`test:pyodide` checks wires, nodes and pins against the native output for every
example, the paper's per-image counts, and the JavaScript F1 against the Python
scorer. `check_detector.py` compares box vertices and classes with Ultralytics.
`test:browser` runs against `DEMO_URL` (default `http://127.0.0.1:4173/`, the
port of `npm run preview`).

## Fidelity notes

- Uploads follow the held-out protocol of the paper (`cghd_eval.py`): wires run
  on the grayscale image with the long side resized to 1024 px, also when the
  image is smaller; the detector runs on the full-resolution colour image at
  `imgsz=1024`, confidence 0.5. Benchmark examples run at their own size, as in
  the 31-image evaluation.
- Pyodide's OpenCV decodes colour JPEGs slightly differently from a native
  build, so on JPEG uploads a few detector boxes or scores can differ from a
  native run. Grayscale decoding, which feeds the wire stage, matches.
- PNG and JPEG only. Transparent PNG backgrounds are flattened onto white;
  opaque images are unchanged. Images above 40 megapixels are refused.
- scikit-image is replaced by an import stub. It is only used by the skeleton
  extraction mode, and the deployed configuration uses component mode.
- The "Detector" start on the examples runs the detector on the original CGHD
  photograph and maps the boxes into the 704 px benchmark frame with the paper's
  stored geometry (`e2e_detected.py`, arm "orig"). `npm run test:e2e` checks that
  detections, wires and pair counts equal the paper's run for every example.
- Output is structural connectivity. No component values are recovered, and no
  simulation is claimed.

## Example evidence

The three examples range from a simple resistor loop to a dense transistor
circuit. Boxes and classes are dataset annotations; wires and nets are the
uncorrected output of the pipeline on those boxes. Regenerate them with
`python demo/scripts/extract_examples.py --data-repo PATH` from the research
environment. Sources, settings and licences are in
`public/examples/ATTRIBUTION.md` and `provenance.json`.

## Hosting

`.github/workflows/demo-pages.yml` builds the site, exports the detector,
runs every test above and deploys to GitHub Pages. Enable it once in the
repository settings (Pages, Source: GitHub Actions). The site is fully static:
no server, secrets, database or GPU.

## Licences

The pipeline code is MIT. The detector weights are AGPL-3.0 (see
`docs/model-card.md`); the hosted page serves them together with this public
source. Example images and boxes are CC BY 4.0, reference data CC BY-SA 4.0.
The adapted Nerfies template is CC BY-SA 4.0 (`public/template/NOTICE.md`).

- [Repository audit](docs/REPOSITORY_AUDIT.md): method, evidence and licences.
- [Architecture](docs/ARCHITECTURE.md): how the browser pipeline is built.
- [Issues](docs/ISSUES.md): discrepancies and remaining work.
