"""Minimal stand-in for scikit-image in the browser bundle.

The pipeline imports ``skimage.morphology.skeletonize`` at module level, but only the
``extraction_mode="skeleton"`` experiment calls it. The paper configuration
(best_candidate_v4, ``extraction_mode="component"``) never does, so the browser skips
the 23 MB scikit-image download. Calling it raises instead of silently diverging.
"""
