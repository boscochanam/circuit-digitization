# Repository Audit

Audit date: 2026-12-09. Checkout: `circuit-digitization-demo`, branch `ui`, inspected commit `2479a450c4813e78ff05863ebb96125f1ce47bd6`.

Scope: read-only inspection of research code, inference, data, licenses, manuscript sources and tests; edits restricted to this file and `ISSUES.md`. No deployment, publication, model download or dataset generation. Frontend and example-generation agents own their separate files; this is not certification of their eventual build.

## Pipeline And Existing Inference

| Stage | Implementation and observed behavior |
| --- | --- |
| Components | `wire_detection/data/component_loader.py` supports model, ground-truth and deprecated Roboflow sources. YOLO OBB output is mapped by checkpoint class name into the downstream GT class scheme; do not pass raw 16-class indices directly to netlist code. |
| Occlusion and ROI | `benchmark/experiment_harness.py:220` fills component regions with local median gray, with 15% margins (minimum 5 px), then crops the component union with 10 px padding. API preset processing restores ROI offsets to wire coordinates. |
| Wires | Paper deployment: Sauvola k=0.285/window=67, ellipse close 3, CCL minimum area 28, PCA endpoints, overlap dedup 12 degrees/8 px, anchor distances 16/8 px. Merge and length filtering are not part of that recipe. |
| Connectivity | `core/join_strategies.py:384` defaults to `scale_completion`: endpoint-graph base plus degree-budget completion. Pin geometry and endpoint clustering feed union-find net membership. Plain crossings are not intended connections; T-junctions are. |
| Export | `api/routes/netlist.py` returns nodes with component/pin membership, components, SPICE text and warnings. Its `connections` field is currently empty; consumers must not interpret it as the complete graph. |
| Simulation | `core/spice.py` creates illustrative runnable circuits using defaults, generic models, skipped unsupported devices and injected 5 V test sources. `core/simulator.py` requires an external ngspice executable. These are not measured circuit values or validated real-scan simulation. |

**Important path distinction:** `/api/process` and `/api/netlist` load components through `DatasetRegistry.load_component_labels_aligned()`, not through `load_components(source="model")`. Setting `component_detection.source: model` does not make these routes run YOLO. The registry searches historical HDC/Roboflow annotation exports and can substitute an augmented image. Missing labels can produce wire output without required component occlusion; netlist output then reports no component labels.

The generic stage CLI (`wire-pipeline`) is also not the paper pipeline: `pipeline/stages/mask.py` has a no-op `run()`, and `crop.py` trims an image border rather than computing a component ROI. Keep the experiment-harness path distinct from this legacy stage path.

Existing application: Next.js **16.2.6**, React **19.2.4** (`ui/package.json`), not the older versions in architecture prose; FastAPI entry point `wire_detection.api.server:app`. Next rewrites `/api/*` to `API_INTERNAL_URL` (default `http://127.0.0.1:8000`), UI port 4200. API routes cover datasets, processing, netlist, joins, topology, overrides, simulation and OCR. Inputs are dataset IDs plus image indices; no upload-inference endpoint was found. OCR optionally sends component crops to OpenRouter using `OPENROUTER_API_KEY`; it is separate from the deterministic structural pipeline.

## Runtime And Reproducibility

- Python requirement is >=3.13; `uv.lock` exists. Local interpreter is 3.13.11. Read-only module discovery found pytest, NumPy, OpenCV, FastAPI and YAML, but **not Ultralytics or scikit-image**. `uv` and ngspice were not found on PATH; Node was found.
- Expected weights `models/component_detection/yolo26m_obb_16class_aug.pt` are absent. `scripts/download_model.py` verifies SHA256 `d700b33f90191968af9f7f2798fff5e90a3f1ea473b811adc241bc570987264d` after download. No download or inference was attempted.
- Committed assets include 31 verified net records and 34 overlay PNGs. Overlay images already contain ground-truth wire marks and are not raw inference inputs. Full CGHD images and historical Roboflow exports are external.
- `wire_detection/config/datasets.yaml` contains machine-specific Linux paths. API registry uses `DATASETS_YAML`; benchmark path helpers separately use `WIRE_GT_IMAGES`, `WIRE_COMPONENT_LABELS` and related variables. These paths are not interchangeable configuration mechanisms.
- The expanded benchmark now uses committed identity component labels and checks expected inputs. Historical API registry matching still uses filename-prefix copies; preserve each example's actual source frame, dimensions and transformations.
- API startup can generate synthetic files. It was deliberately not started during this docs-only audit. No backend tests, detector runs, simulator runs or full benchmark reruns were performed. Existing `wire_detection/tests/` covers API mocks, pipeline, mapping, joins, netlists, SPICE, configuration and benchmarks; mocked API tests do not establish real model/data readiness.

## Paper And Claim Boundaries

Authoritative local manuscript sources are `paper/ieee-paper/paper-access.tex` (submission) and `paper-build.tex` (local IEEEtran). `paper.tex` and archived drafts are superseded. Review PDFs and source ZIPs are under `review_artifacts/submission/`. `paper/ieee-paper/AGENTS.md` and the revision-2 section of `docs/research/experiments/SUMMARY.md` explain the 2026-10-05 crossing-label corrections and current evidence.

| Metric | Correct scope, from revised local manuscript/evidence |
| --- | --- |
| Wire F1 0.976 best / 0.973 deployed | 134 benchmark copies; not end-to-end connectivity. Best variant uses a different dedup setting. |
| Connectivity micro-F1 0.884 | 31 corrected human-verified examples, **annotated component boxes**, detected wires; 407 TP / 48 FP / 59 FN. |
| Connectivity micro-F1 0.711 | 164 held-out CGHD photographs, annotated components and derived reference nets. Not held-out detector accuracy. |
| End-to-end micro-F1 0.602 | 31 examples with trained detector at confidence 0.5. Detector training overlap is unresolved. |
| Detector mAP50 89.0% | Released best checkpoint, epoch 121, 468-image random validation split. Not structural-netlist accuracy. |

These scopes agree with the main agent's PyMuPDF inspection of the local manuscript. Do not advertise any of them as a generic demo accuracy or measured score for a selected example without its own evaluated output.

**Publication distinction:** the user reports publication and supplies DOI `10.1109/ACCESS.2026.3758721`. Local `CITATION.cff`, README citation material and model-card citation retain under-review metadata; the main agent reports a placeholder DOI in the inspected local PDF. This audit did not obtain or validate a current published PDF. Treat user-reported publication, repository metadata and revised manuscript evidence as distinct, rather than asserting the paper is currently unpublished or claiming the local PDF is the version of record.

Limitations stated in the manuscript:

- Structural connectivity only: no measured values, device models, label-based supply merging or validated real-scan simulation. Component-pair F1 does not certify terminal identity, exact net partition or absence of same-component shorts.
- One corpus, a small development benchmark and single-annotator correction; 16/31 copies are stroke maps, copies are non-aspect-preserving 704x704 resizes and 14/31 are re-oriented. These are easier than arbitrary raw photographs.
- Detector split manifest is missing; approximately 26/31 benchmark drawings would be expected in its training split. Drafter_0 was excluded, and orientation sensitivity remains.
- Reference-label audit covers 37/164 held-out images after excluding the three densest of 40 draws. Reference rules were refined after inspecting overlaps; older license prose still describes the earlier model-assisted audit state.
- Pixel-valued extraction and median component scale limit downscaling and mixed-size diagrams. Dense buses, multi-layer crossings, printed schematics and other corpora are unvalidated. The `other` detector class merges 30 rare device types; complex-device pin templates are not generally validated.

## Licensing And Attribution

This is a provenance inventory, not a legal compatibility determination. Root MIT does **not** cover every asset or inference dependency.

| Material | Repository declaration / source |
| --- | --- |
| Pipeline code and original annotations | MIT, copyright 2025 MEDAL Research Group (`LICENSE.txt`). Preserve notice. |
| Detector weights | **AGPL-3.0**, explicitly stated in `docs/model-card.md` and the [public model card](https://huggingface.co/boscochanam/circuit-component-detector). The card discusses an Ultralytics enterprise alternative; do not assume root MIT grants rights to weights. |
| CGHD-derived overlay PNGs and component labels | CC BY 4.0, `ground_truth/LICENSE` sections 1/3, including the `bboxes` field of `net_gt_ui_meta.json`. Credit Felix Thoma, Johannes Bayer and Yakun Li; carry dataset/license links and modification statements. |
| Original top-level net annotations, wire labels, annotation exports and audit timing log | MIT under the specific paths in `ground_truth/LICENSE` section 2. Mixed metadata may still include separately licensed boxes. |
| `cghd_ref` reference nets and listed audit JSONs | CC BY-SA 4.0, section 4. Local notice records conflicting upstream CC BY 4.0 versus bundled BY-SA 3.0 declarations and the repository's conservative derivative license. Do not relabel as MIT. |

**Hosted inference considerations:** integrating or serving the AGPL-declared weights/Ultralytics stack is a separate licensing decision from hosting a static MIT frontend. Review the applicable license terms, corresponding-source/network-interaction obligations for the actual integration, dependency notices and any enterprise agreement before enabling a hosted model service. This audit does not establish that a particular deployment is compliant, or that every frontend file automatically inherits AGPL. No hosted inference was enabled. Static example assets still need their own attribution and provenance; absence of runtime weights does not erase image/annotation licenses.

## Frontend Handoff

Keep **original prediction**, **reference annotation** and **user-corrected state** separate. Display source provenance, actual run settings, component source and image frame. A reference wire overlay is not a raw source image; annotation-seeded joins are not end-to-end detection. Uploaded images should be local previews with an explicit inference-unavailable state until a real supported backend exists. Export structural JSON without invented component values, and identify any illustrative SPICE assumptions. Bbox tuples from Python are `[x1,y1,x2,y2]`; the frontend handoff schema uses `[x,y,width,height]` and needs explicit conversion.

The frontend agent received these findings through the collaboration tool. Direct messaging to the main/ancestor agent was rejected by that tool; these docs and final handoff provide the record. No edits to the main agent's README/ARCHITECTURE or other implementation files.

## Bounded External Link Check

One web-tool attempt per link, 2026-12-09; no retry loop or publication action:

| Link | Result |
| --- | --- |
| [User-supplied publication DOI](https://doi.org/10.1109/ACCESS.2026.3758721) | Tool reported inaccessible. **Unverified**, not proof of a broken DOI or non-publication. No published PDF validation. |
| [Software archive DOI](https://doi.org/10.5281/zenodo.21274158) | Tool reported inaccessible; unverified. |
| [CGHD-1152 dataset DOI](https://doi.org/10.5281/zenodo.6385814) | Tool reported inaccessible; unverified. |
| [Hugging Face model](https://huggingface.co/boscochanam/circuit-component-detector) | Reachable; confirms AGPL-3.0 and retains an older title/under-review citation. File download/hash and remote inference were not tested. |
