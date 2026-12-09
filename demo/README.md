# Circuit Digitization workspace

Nerfies-template project page and interactive companion to [the IEEE Access paper](https://doi.org/10.1109/ACCESS.2026.3758721).
Code archive: [Zenodo](https://doi.org/10.5281/zenodo.21274158).

## Run locally

Requires Node.js 22 or later and npm. From this directory:

```sh
npm ci
npm run dev -- --host 127.0.0.1
```

Open the URL printed by Vite for the paper page: title/authors/resources,
teaser, summary, method, interactive examples, results and BibTeX.
The detailed correction viewer is at `/explore.html`, linked from that page.
Use an example, switch pipeline stages and
overlays, select a component, and edit labels or net membership in the inspector.
Undo and reset restore edits. Exported connectivity is structural, with no
inferred electrical values or simulation guarantee. Corrections are browser
session edits introduced by this demo, not outputs of the published algorithm.
Uploads are local previews; there is no live inference service in this version.

```sh
npm test
npm run build
npm run preview -- --host 127.0.0.1
```

Run `npm run test:browser` against the local development server on port 5173.
Set `DEMO_URL` if Vite selects another port. Run `npx playwright install chromium`
once if Chromium is missing, or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to an
existing compatible browser. Browser tests do not require production hosting.

## Example evidence

The three bundled inputs range from a simple resistor loop to a dense transistor
circuit. Boxes and component classes are dataset annotations; wires and nets are
uncorrected outputs of the actual CPU pipeline, conditioned on those boxes.
They do not demonstrate automatic component detection. The supplied reference
connectivity remains separate. Full raw nodes and pins are available alongside
the component-membership view used by the editor.

From the repository root, check asset hashes, geometry and projection with:

```sh
python demo/scripts/validate_examples.py
```

To regenerate examples, use the research Python environment and
`python demo/scripts/extract_examples.py --data-repo PATH_TO_LOCAL_DATA_CHECKOUT`.
This requires the matching image export already on disk; there is no automatic
dataset download. Exact sources, settings and licensing are in
`public/examples/ATTRIBUTION.md` and `provenance.json`.

## Hosting

Bosco can import the `ui` branch in Vercel or Cloudflare Pages. Set the project
root directory to `demo`, framework to Vite, build command to `npm run build`,
and output directory to `dist`. No secrets, paid APIs, database, GPU or Python
server are needed. Use the host's default HTTPS and attach the desired subdomain.
No deployment has been created by this work.

Carry the example attribution files into every hosted build. See the on-screen
provenance and `public/examples/` for exact asset origins and modifications.
The code's MIT license does not replace the dataset's image licenses.
Before public release, resolve the historical Roboflow export provenance noted
in `public/examples/ATTRIBUTION.md`, or regenerate traceable derivatives directly
from the original CC BY dataset. The current examples are available for local
review; their export history has not been independently cleared.

## Further reading

Validation on 2026-12-09: production build passed, 23 unit/data tests passed,
example hash/geometry/projection validation passed, and Chromium interaction
checks passed for selection, safe label editing, net creation/membership,
undo/reset, reference separation, exports, actual preprocessing masks,
light/dark themes, mobile layout and local upload preview. Screenshots were
visually inspected at desktop and mobile widths. Endpoint/junction relocation
and live model inference are not implemented in this version.

- [Repository audit](docs/REPOSITORY_AUDIT.md): method, evidence and licenses.
- [Architecture](docs/ARCHITECTURE.md): data boundaries and backend requirements.
- [Issues](docs/ISSUES.md): discrepancies and remaining work.
