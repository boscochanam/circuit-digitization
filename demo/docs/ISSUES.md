# Audit Issues

2026-12-09, `ui` branch at inspected commit `2479a450c4813e78ff05863ebb96125f1ce47bd6`. Findings describe existing research/API paths; they are not claims that the concurrently built static demo contains these defects. No code fixes were made in this audit. P1 blocks the affected demo claim or hosted feature; P2 is reproducibility/correctness follow-up; P3 is maintenance.

## Status after the in-browser pipeline (2026-12-09)

This audit predates the assisted digitizer. Since then the demo runs the real
detector (ONNX) and the repository's wire and join code (Pyodide) in the browser,
with equivalence tests against the native pipeline. That resolves the demo side
of the first P1 below: uploads now run real inference, and no annotation is
substituted when detection is used. The research API findings still stand.
The weights are now served publicly next to the source (see the licence P1).
Known demo deviations: colour JPEG decoding under Pyodide can shift a few
detector boxes; WebP uploads are not accepted.

## P1: Inference Claims Must Match The Actual Path

Evidence: `wire_detection/api/routes/process.py:_run_preset_pipeline`, `api/routes/netlist.py:_build_netlist_data`, `data/dataset.py:203,268`. Both routes use registry-loaded component annotations; neither calls the model loader, despite `defaults.yaml` selecting `source: model`. The API is dataset-indexed and has no upload-inference route. Missing annotations allow unoccluded wire processing and empty structural results.

Acceptance: static demo says precomputed/annotation-seeded where appropriate; uploads are preview-only with unavailable inference stated. A future model route must explicitly run the supported detector and expose model/data readiness, source, settings and actionable failures. Never fabricate results or silently substitute reference nets for predictions.

## P1: License Review Before Hosting Model Inference

Evidence: root `LICENSE.txt` is MIT, but `docs/model-card.md` and the reachable public Hugging Face card explicitly declare detector weights AGPL-3.0. `ground_truth/LICENSE` declares CC BY 4.0 image/box assets and CC BY-SA 4.0 reference/audit data.

Acceptance: carry per-asset attribution, modification and license notices; do not label the entire bundle MIT. Before hosting inference, resolve applicable AGPL/Ultralytics corresponding-source and network-use obligations for the chosen integration or establish appropriate alternative rights. No hosted model service or compliance certification is part of this work.

## P1: Avoid Simulation And Accuracy Overclaims

Evidence: `core/spice.py:131` onward supplies placeholder values, generic models, injected test sources and omitted unsupported components. Manuscript `Scope and Limitations` disclaims validated real-scan simulation and explains component-pair metric limits.

Acceptance: call output structural, keep illustrative SPICE assumptions visible, and never present computed voltages as recovered circuit behavior. Distinguish revised 0.884 annotated-box connectivity, 0.602 detector end-to-end connectivity and 0.973 deployed wire F1. Reference, original prediction and user correction must remain separate exportable states.

## P2: UI Presets And CLI Do Not Reproduce Deployed Paper Settings

Evidence: `api/routes/presets.py:best_candidate_v4` uses dedup 10 degrees/18 px, anchor distance 12 and stale F1=0.833 wording. Paper deployment uses 12 degrees/8 px and anchor 16. `config/defaults.yaml` instead uses k=0.30/window=51/CCL20. Generic `pipeline/stages/mask.py:run` does nothing, and `crop.py:run` trims borders rather than component ROI. `pipeline/cli.py` does not load components.

Acceptance: version and record the actual inference recipe; do not claim API/CLI equivalence with the paper. A later implementation should share validated configuration and preprocessing, with fixture-level outputs checked against the intended path.

## P2: Historical Label Alignment Is Not Identity-Safe

Evidence: `data/dataset.py:load_component_labels` selects the first sorted prefix label; `load_component_labels_aligned` separately selects a prefix image. Labels are denormalized using the original dimensions before substitution. This does not prove identity with the selected original or correct dimensions for the substituted frame. The corrected expanded benchmark uses committed identity labels instead.

Acceptance: use identity-manifest labels or prove the matching frame and transformation, then apply consistent dimensions/offsets. Record whether displayed pixels already include GT wire marks. Test original, rotated/augmented, resized and missing-identity cases.

## P2: Local Runtime Is Not Inference-Ready

Evidence: audit module discovery found no Ultralytics or scikit-image; weights absent; `uv` and ngspice not found on PATH. Dataset YAML still points to `/home/claw/...`; registry configuration and benchmark `WIRE_*` helpers follow different paths. API startup may generate synthetic files.

Acceptance: keep static demo independent of these prerequisites; document separate live-runtime setup and health checks. Missing model/data/dependencies must be reported distinctly. Any future smoke test must use deliberate output locations and check checkpoint SHA256, class-name mapping and actual dataset inventory. No runtime readiness or benchmark reproduction is claimed here.

## P2: Reconcile Publication Metadata Without Inventing Validation

Evidence: user reports publication and supplies `10.1109/ACCESS.2026.3758721`; local CFF/README citations retain under-review wording, and main agent's inspected local PDF has a placeholder DOI. Bounded web-tool attempt could not access the DOI. The current published PDF was not obtained or validated. Public model card also retains an older title and citation state.

Acceptance: distinguish user-provided publication information from independently verified version-of-record metadata. Do not claim non-publication from stale repository text or a tool access failure. When authoritative metadata/PDF is available, reconcile citation/title/DOI/version and compare it with the revised manuscript before claiming published-PDF validation. Preserve author-approved names; main agent owns README/ARCHITECTURE edits.

## P2: Preserve Benchmark Qualification And Label History

Evidence: manuscript/evidence revision 2 corrects four crossing-label images; older tables remain in `docs/benchmark-provenance.md` with a stale-values warning. Detector split manifest is missing, 31-image detector overlap is likely, and easier resized/stroke-map copies differ from held-out photographs. `ground_truth/LICENSE` section 4 still describes earlier model-assisted audit outcomes while the revised manuscript says all 37 included audit images were human-checked.

Acceptance: use revision-2 counts and label versions for claims; retain dataset/component-source qualifications. Reconcile audit-process history without removing license terms. No arbitrary-upload generalization or pin-level correctness claim follows from component-pair F1.

## P2: Existing Backend Is Not A Public Upload Service

Evidence: `api/server.py` permits wildcard CORS and binds `0.0.0.0`; no authentication was found in the inspected entry point/routes. Simulation accepts client SPICE and invokes ngspice; OCR can transmit crops to OpenRouter. These are additional resource, privacy and trust boundaries, not just UI features.

Acceptance: keep backend local/trusted. Before any separate public service, assess auth, CORS, quotas, time/memory limits, simulator isolation, input validation and explicit third-party image-transfer consent. No deployment or exploit test was performed.

## P3: Config Loading And Cache Metadata Need Follow-Up

Evidence: `api/startup.py:11` resolves `config/defaults.yaml` at repository root rather than the existing `wire_detection/config/defaults.yaml`, then silently falls back. `api/routes/process.py:_cache_key` includes path/preset/params but not image content, label revision or model identity; replaced inputs can retain stale results. Preset `elapsed_ms` times wire extraction only, not detection/preprocessing/encoding, and cache hits retain the prior timing.

Acceptance: test config location, include input/config/model provenance in future cache invalidation, and label timing as its actual scope. `api/routes/netlist.py` currently returns an empty `connections` array even when `nodes[].pins` describes connectivity; frontend adapters should use the documented source rather than infer an empty circuit.

## Verification Boundary

This audit performed source/config inspection, JSON/asset counts, dependency discovery and four bounded external link attempts. It did not run backend tests, inference, simulation or full benchmarks, and did not install/download, deploy or publish anything. Frontend build/test validation belongs to the implementation agent; see `REPOSITORY_AUDIT.md` for the coordination and link-check record.
