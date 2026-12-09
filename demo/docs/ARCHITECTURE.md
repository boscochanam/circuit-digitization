# Architecture

## Static workspace

The entry page now adapts the actual Nerfies template (upstream commit
657409a62d59a93163872c0e4921cf651b987810), with its original Bulma and
template CSS served locally. Its analytics and remote scripts/fonts are omitted.
`src/paper.js` renders genuine teaser overlays and stage comparisons.
The detailed correction viewer is retained at `explore.html`. Vite builds both
HTML entries. Template/adapted paper-page licensing is CC BY-SA 4.0, with
attribution in the footer and `public/template/NOTICE.md`; other licenses remain
separate. No Nerfies research imagery or publication text is used.

Design references: Stanford's archived CS224N summary instructions
(https://web.stanford.edu/class/archive/cs/cs224n/cs224n.1214/project/project-summary-instructions-2021.pdf)
recommend a readable image and concise research pitch. MIT digital accessibility
guidance (https://accessibility.mit.edu/digital-accessibility/) recommends logical
headings and meaningful alternative text. These inform presentation/accessibility;
they are not university-wide publication-demo requirements. The user explicitly
selected Nerfies as the page template.

Vite builds a browser application into `dist`. Vanilla JavaScript and SVG keep
the bundle small and the original Next.js research tuner independent. The demo
lives entirely under `demo/`; it does not alter the Python implementation.
Example JSON records identify their source artifacts and coordinate system.
SVG overlays use each image's native viewBox coordinates, not inferred display
pixel positions. Component-level net drawings visualize membership; they do
not assert a newly recovered pin identity or trace an actual wire route.

The original example and the editable working copy are separate. Label and
membership corrections update the working copy, with undo/reset. Reference
annotations, where available, are a separate comparison view. Structural text
and JSON exports describe the selected data version. There is no SPICE export:
values and device models are not recovered by the published method.

Images selected for upload use local browser object URLs and are never sent
to an external service. Refreshing the application clears session edits.
There is no analytics, image storage service or third-party inference API.

The current editor changes component labels and component-level net memberships;
it can create empty nets, but cannot relocate wire endpoints or junctions.
Full raw pin-level output remains available as evidence. Threshold and post-close
views show actual ROI crops without full-image overlays; their origins are
recorded in example provenance. No skeleton stage is claimed.

## Future inference service

The existing FastAPI tuner (`wire_detection.api.server:app`, normally port
8000) is a research interface based on registered datasets and image indices.
Its netlist route is not a public, stateless arbitrary-upload API. Do not expose
it directly as an unauthenticated production upload endpoint.

Full inference needs Python >=3.13, OpenCV, NumPy, SciPy, scikit-image,
scikit-learn, Ultralytics/PyTorch and the separately obtained trained YOLO OBB
checkpoint (`models/component_detection/yolo26m_obb_16class_aug.pt`, about 48 MB).
Detection can run on CPU; GPU inference is optional. No latency or RAM promise
is made because a public inference service has not been profiled here.

A future adapter should run actual model component detection, local-median
component masking, ROI cropping, deployed wire extraction, and
`run_strategy("scale_completion", ...)` with the shared component-assignment
implementation. Return typed components, coordinate transforms, line segments,
pins and nets, with warnings and configuration provenance. Do not substitute
annotated boxes when detection fails. Limit file bytes, decoded dimensions,
concurrency and request duration, isolate worker execution, restrict origins,
and delete temporary uploads after completion. Model license terms must be
checked before offering a hosted service.

Vercel/Cloudflare static hosting handles the initial workspace. Python/PyTorch
is a separate service decision, requiring resource profiling and hosting
approval. No paid service is part of the current implementation.

The repository model card labels the fine-tuned YOLO weights AGPL-3.0;
that is separate from the MIT pipeline code and CC BY dataset assets.
The static application neither ships nor executes these weights.
