// Pyodide packages the repository pipeline imports (cv2, numpy, scipy, sklearn,
// pydantic). scikit-image is replaced by an import-only stub; see py/stubs.
// PYODIDE_VERSION must equal the pinned npm pyodide (checked by vendor-runtime.mjs).
export const PYODIDE_VERSION = "0.27.7";
export const PY_PACKAGES = [
  "numpy",
  "opencv-python",
  "scipy",
  "scikit-learn",
  "pydantic",
];
