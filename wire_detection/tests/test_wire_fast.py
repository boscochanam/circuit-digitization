"""The compiled loops of wire detection and join agree with the plain Python/NumPy versions."""
import math

import cv2
import numpy as np
import pytest
from sklearn.cluster import DBSCAN

from wire_detection.benchmark.experiment_harness import (
    ExperimentConfig,
    line_component_anchored,
    line_linked,
)
from wire_detection.benchmark.reference_pipeline import _point_to_segment_dist
from wire_detection.core import wire_fast as fast
from wire_detection.core.component_assignment import assign_endpoint_to_component
from wire_detection.core.join_graph import _pt_seg, _UF
from wire_detection.core.netlist import ComponentPin


def test_median_u8():
    r = np.random.default_rng(0)
    g = r.integers(0, 256, (40, 50), dtype=np.uint8)
    for y0, x0, y1, x1 in [(0, 0, 1, 1), (0, 0, 2, 3), (3, 4, 17, 31), (5, 5, 40, 50)]:
        assert fast.median_u8(g, y0, x0, y1, x1) == int(np.median(g[y0:y1, x0:x1]))


@pytest.mark.parametrize("k,w", [(0.285, 3), (0.285, 15), (0.2, 51), (0.35, 7)])
def test_sauvola_mask_matches_numpy(k, w):
    r = np.random.default_rng(int(k * 1000) + w)
    img = r.integers(0, 256, (70, 90), dtype=np.uint8)
    img_f = img.astype(np.float32)
    mean = cv2.boxFilter(img_f, -1, (w, w), normalize=True)
    sqr = cv2.boxFilter(fast.square_f32(img_f), -1, (w, w), normalize=True)
    assert np.array_equal(sqr, cv2.boxFilter(img_f ** 2, -1, (w, w), normalize=True))
    std = np.sqrt(np.maximum(sqr - mean ** 2, 0))
    bw = (img > mean * (1 + k * (std / 128 - 1))).astype(np.uint8) * 255
    assert np.array_equal(fast.sauvola_mask(img, mean, sqr, k), cv2.bitwise_not(bw))


def test_anchored_and_linked_matrix():
    r = np.random.default_rng(1)
    comps = []
    for _ in range(6):
        x1, y1 = r.integers(0, 150, 2)
        x2, y2 = x1 + r.integers(10, 50), y1 + r.integers(10, 50)
        poly = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
        comps.append((0, poly, (int(x1), int(y1), int(x2), int(y2))))
    lines = [((int(a[0]), int(a[1])), (int(b[0]), int(b[1])))
             for a, b in r.integers(0, 200, (30, 2, 2))]
    cfg = ExperimentConfig(name="t")
    arr = np.asarray(lines, dtype=np.float64).reshape(-1, 2, 2)
    ports = np.asarray([((((x1 + x2) // 2), y1), (((x1 + x2) // 2), y2), (x1, ((y1 + y2) // 2)), (x2, ((y1 + y2) // 2)))
                        for _c, _p, (x1, y1, x2, y2) in comps], dtype=np.float64)
    want_a = np.array([line_component_anchored(ln, comps, 16.0, cfg) for ln in lines])
    assert np.array_equal(fast.anchored_mask(arr, ports, 16.0), want_a)
    lm = fast.linked_matrix(arr, 8.0)
    for i in range(len(lines)):
        for j in range(i + 1, len(lines)):
            assert lm[i, j] == lm[j, i] == line_linked(lines[i], lines[j], 8.0)


def _plain_dedup(lines, angle_thresh, dist_thresh):
    def length(line):
        (x1, y1), (x2, y2) = line
        return math.hypot(x2 - x1, y2 - y1)

    def angle(line):
        (x1, y1), (x2, y2) = line
        return math.atan2(y2 - y1, x2 - x1)

    def delta(a, b):
        d = abs(a - b) % math.pi
        return min(d, math.pi - d)

    kept = sorted(lines, key=length, reverse=True)
    out = []
    for cand in kept:
        ca = angle(cand)
        red = False
        for acc in out:
            if delta(ca, angle(acc)) > math.radians(angle_thresh):
                continue
            d1 = _point_to_segment_dist(cand[0], acc[0], acc[1])
            d2 = _point_to_segment_dist(cand[1], acc[0], acc[1])
            if d1 <= dist_thresh and d2 <= dist_thresh and length(cand) <= length(acc) * 1.10:
                red = True
                break
        if not red:
            out.append(cand)
    return out


def test_dedup_overlap_matches_plain():
    r = np.random.default_rng(2)
    lines = []
    for _ in range(30):
        x, y = (int(v) for v in r.integers(0, 100, 2))
        dx, dy = (int(v) for v in r.integers(-30, 31, 2))
        lines.append(((x, y), (x + dx, y + dy)))
    lines += lines[:5]  # exact duplicates and ties
    kept = sorted(lines, key=lambda l: math.hypot(l[1][0] - l[0][0], l[1][1] - l[0][1]), reverse=True)
    arr = np.asarray(kept, dtype=np.float64).reshape(-1, 2, 2)
    idx = fast.dedup_overlap_keep(arr, math.radians(12), 8.0)
    got = [kept[i] for i in idx]
    assert got == _plain_dedup(lines, 12, 8.0)


def test_nearest_two_matches_numpy():
    r = np.random.default_rng(3)
    for _ in range(200):
        n = int(r.integers(2, 40))
        pts = r.integers(0, 60, (n, 2)).astype(np.float32)
        p1 = pts[int(r.integers(n))] + r.random(2).astype(np.float32) * np.float32(0.5)
        p2 = pts[int(r.integers(n))] - r.random(2).astype(np.float32) * np.float32(0.5)
        d1 = np.sum((pts - p1) ** 2, axis=1)
        d2 = np.sum((pts - p2) ** 2, axis=1)
        a = pts[int(np.argmin(d1))]
        b = pts[int(np.argmin(d2))]
        got = fast.nearest_two(np.ascontiguousarray(pts), p1[0], p1[1], p2[0], p2[1])
        assert got == (int(a[0]), int(a[1]), int(b[0]), int(b[1]))
    # degenerate square: exact tie -> first point in order
    pts = np.array([[101, 381], [101, 392], [112, 392], [112, 381]], np.float32)
    p1 = np.array([106.5, 392.0], np.float32)
    p2 = np.array([106.5, 381.0], np.float32)
    got = fast.nearest_two(pts, p1[0], p1[1], p2[0], p2[1])
    assert got == (101, 392, 101, 381)


def test_assign_endpoint_matches_plain():
    r = np.random.default_rng(4)
    comps = []
    for i in range(8):
        x1, y1 = (int(v) for v in r.integers(0, 100, 2))
        x2, y2 = x1 + int(r.integers(5, 40)), y1 + int(r.integers(5, 40))
        poly = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
        comps.append((0, poly if i < 6 else None, (x1, y1, x2, y2)))
    verts = np.zeros((len(comps), 4, 2), np.float64)
    bboxes = np.zeros((len(comps), 4), np.float64)
    use_bbox = np.zeros(len(comps), np.bool_)
    for ci, (_c, poly, bbox) in enumerate(comps):
        bboxes[ci] = bbox
        if poly is not None:
            verts[ci] = poly
        else:
            use_bbox[ci] = True
    for _ in range(200):
        px, py = (float(v) for v in r.uniform(-20, 140, 2))
        tau = float(r.uniform(10, 60))
        want = assign_endpoint_to_component((px, py), comps, tau)
        ci, dist = fast.assign_endpoint(px, py, verts, bboxes, use_bbox, tau)
        assert ci == (want.component_idx if want.component_idx is not None else -1)
        assert dist == want.dist


def _plain_graph_roots(wires, comps, pins, tau_pin, tau_join, tau_t, directional, t_junctions, rail_taps):
    uf = _UF()

    def pkey(p):
        return ("pin", p.component_idx, p.pin_name)

    def ekey(wi, end):
        return ("ep", wi, end)

    for p in pins:
        uf.add(pkey(p))
    eps = []
    for wi, (a, b) in enumerate(wires):
        for end, ep in ((0, a), (1, b)):
            uf.add(ekey(wi, end))
            eps.append((wi, end, (float(ep[0]), float(ep[1]))))
        uf.union(ekey(wi, 0), ekey(wi, 1))
    for i in range(len(eps)):
        wi, ei, pi = eps[i]
        for j in range(i + 1, len(eps)):
            wj, ej, pj = eps[j]
            if wi != wj and math.hypot(pi[0] - pj[0], pi[1] - pj[1]) <= tau_join:
                uf.union(ekey(wi, ei), ekey(wj, ej))
    wire_dir = {}
    for wi, (a, b) in enumerate(wires):
        dx, dy = b[0] - a[0], b[1] - a[1]
        L = math.hypot(dx, dy) or 1.0
        wire_dir[wi] = (dx / L, dy / L)
    from collections import defaultdict
    from wire_detection.core.component_assignment import pick_pin_for_component
    comp_pins_map = defaultdict(list)
    for p in pins:
        comp_pins_map[p.component_idx].append(p)
    for wi, end, ep in eps:
        ux, uy = wire_dir[wi]
        if end == 0:
            ux, uy = -ux, -uy
        bestkey = None
        res = assign_endpoint_to_component(ep, comps, tau_pin)
        if res.component_idx is not None:
            ci = res.component_idx
            pin_idx = pick_pin_for_component(ep, ci, comps[ci][2], pins)
            if pin_idx is not None:
                for p in comp_pins_map.get(ci, []):
                    if p.pin_idx == pin_idx:
                        bestkey = pkey(p); break
        else:
            best = None
            for p in pins:
                d = math.hypot(ep[0] - p.x, ep[1] - p.y)
                if d > tau_pin:
                    continue
                score = d
                if directional and d > 1e-6:
                    cos = ux * (p.x - ep[0]) / d + uy * (p.y - ep[1]) / d
                    score = d * (1.0 - 0.35 * max(0.0, cos))
                if best is None or score < best:
                    best, bestkey = score, pkey(p)
        if bestkey is not None:
            uf.union(ekey(wi, end), bestkey)
    if t_junctions:
        for wi, end, ep in eps:
            for wj, (a, b) in enumerate(wires):
                if wj == wi:
                    continue
                d, t = _pt_seg(ep, a, b)
                if d <= tau_t and 0.15 <= t <= 0.85:
                    uf.union(ekey(wi, end), ekey(wj, 0))
    if rail_taps:
        for p in pins:
            for wi, (a, b) in enumerate(wires):
                d, t = _pt_seg((p.x, p.y), a, b)
                if d <= tau_t and 0.05 <= t <= 0.95:
                    uf.union(pkey(p), ekey(wi, 0))
    keys = [pkey(p) for p in pins] + [ekey(wi, e) for wi in range(len(wires)) for e in (0, 1)]
    groups = {}
    for k in keys:
        r = uf.find(k)
        groups.setdefault(r, len(groups))
    return [groups[uf.find(k)] for k in keys]


@pytest.mark.parametrize("directional,t_junctions,rail_taps", [(True, True, True), (False, False, False), (True, False, True)])
def test_endpoint_graph_parents_vs_plain(directional, t_junctions, rail_taps):
    r = np.random.default_rng(5)
    wires = []
    for _ in range(10):
        a = tuple(int(v) for v in r.integers(0, 120, 2))
        b = tuple(int(v) for v in r.integers(0, 120, 2))
        wires.append((a, b))
    comps = []
    for i in range(5):
        x1, y1 = (int(v) for v in r.integers(0, 80, 2))
        x2, y2 = x1 + 20, y1 + 15
        poly = [(x1, y1), (x2, y1), (x2, y2), (x1, y2)]
        comps.append((0, poly, (x1, y1, x2, y2)))
    pins = []
    for ci, (_c, poly, bbox) in enumerate(comps):
        x1, y1, x2, y2 = bbox
        for k, (x, y) in enumerate([((x1 + x2) // 2, y1), ((x1 + x2) // 2, y2)]):
            pins.append(ComponentPin(ci, "resistor", k, f"pin{k}", x, y, 0.0, 0.0))
    tau_pin, tau_join, tau_t = 30.0, 14.0, 10.0
    verts = np.array([c[1] for c in comps], np.float64)
    bboxes = np.array([c[2] for c in comps], np.float64)
    use_bbox = np.zeros(len(comps), np.bool_)
    pin_x = np.array([float(p.x) for p in pins])
    pin_y = np.array([float(p.y) for p in pins])
    pin_comp = np.array([p.component_idx for p in pins], np.int64)
    pin_pinidx = np.array([p.pin_idx for p in pins], np.int64)
    wires_arr = np.asarray(wires, np.float64).reshape(-1, 2, 2)
    parent = fast.endpoint_graph_parents(wires_arr, verts, bboxes, use_bbox,
                                         pin_x, pin_y, pin_comp, pin_pinidx,
                                         tau_pin, tau_join, tau_t, directional, t_junctions, rail_taps)
    par = parent.tolist()

    def find(x):
        while par[x] != x:
            par[x] = par[par[x]]; x = par[x]
        return x

    roots = [find(i) for i in range(len(parent))]
    idmap = {}
    got = [idmap.setdefault(x, len(idmap)) for x in roots]
    assert got == _plain_graph_roots(wires, comps, pins, tau_pin, tau_join, tau_t,
                                     directional, t_junctions, rail_taps)


def test_completion_candidates_vs_plain():
    r = np.random.default_rng(6)
    wires = [tuple((int(x), int(y)) for x, y in r.integers(0, 100, (2, 2))) for _ in range(8)]
    wends = np.array([((float(a[0]), float(a[1])), (float(b[0]), float(b[1]))) for a, b in wires])
    xy = r.uniform(0, 100, (12, 2))
    comp = np.array([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5], np.int64)
    roots = np.array([0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5], np.int64)
    # one pair of roots shared by two pins
    roots[1] = 1
    fp_idx = np.array([0, 2, 4, 6, 8], np.int64)
    reach = 35.0
    f_arr, t_arr, wc_arr, d_arr = fast.completion_candidates(wends, xy, comp, roots, fp_idx, reach)
    want = []
    for a, fi in enumerate(fp_idx):
        fx, fy = xy[fi]
        for t in range(len(xy)):
            if comp[t] == comp[fi] or roots[t] == roots[fi]:
                continue
            tx, ty = xy[t]
            d = math.hypot(tx - fx, ty - fy)
            if d > reach:
                continue
            best = float("inf")
            for (e0, e1) in wends:
                m1 = max(math.hypot(e0[0] - fx, e0[1] - fy), math.hypot(e1[0] - tx, e1[1] - ty))
                m2 = max(math.hypot(e0[0] - tx, e0[1] - ty), math.hypot(e1[0] - fx, e1[1] - fy))
                m = min(m1, m2)
                if m <= reach and m < best:
                    best = m
            want.append((a, t, best, d))
    got = [(int(f_arr[i]), int(t_arr[i]), float(wc_arr[i]), float(d_arr[i])) for i in range(len(f_arr))]
    assert got == want


def test_dbscan_single_matches_sklearn():
    r = np.random.default_rng(7)
    for n in (1, 2, 3, 5, 12):
        pts = r.integers(0, 70, (n, 2)).astype(np.int64)
        if n >= 2:
            pts[1] = pts[0] + np.array([12, 16])  # exactly eps = 20
        want = DBSCAN(eps=20, min_samples=1).fit(pts).labels_
        labels, cent = fast.dbscan_single(pts, 20.0)
        assert np.array_equal(labels, want)
        for l in set(int(v) for v in want):
            cp = pts[want == l]
            assert (int(cent[l, 0]), int(cent[l, 1])) == (int(np.mean(cp[:, 0])), int(np.mean(cp[:, 1])))
