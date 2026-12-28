"""Compiled inner loops of the published circuit-join pipeline (wire detection + join), Numba.

Each function gives the same result as the plain Python code it replaces.
The first call in a new environment compiles for some seconds; the machine code is cached on disk after that.
"""
from __future__ import annotations

import math

import numpy as np

try:
    from numba import njit
except ImportError:  # same code and results, but slow
    def njit(*args, **kwargs):
        if args and callable(args[0]):
            return args[0]
        return lambda fn: fn


# ---------------------------------------------------------------- wire detection

@njit(cache=True)
def median_u8(gray, sy, sx, ey, ex):
    """np.median(gray[sy:ey, sx:ex]) as int() for a uint8 image."""
    cnt = np.zeros(256, np.int64)
    n = 0
    for y in range(sy, ey):
        for x in range(sx, ex):
            cnt[gray[y, x]] += 1
            n += 1
    if n == 0:
        return 255
    if n % 2 == 1:
        target = n // 2
        acc = 0
        for v in range(256):
            acc += cnt[v]
            if acc > target:
                return v
    target = n // 2 - 1
    acc = 0
    lo = 0
    for v in range(256):
        acc += cnt[v]
        if acc > target:
            lo = v
            break
    acc = 0
    hi = 0
    for v in range(256):
        acc += cnt[v]
        if acc > n // 2:
            hi = v
            break
    return int((lo + hi) / 2.0)


@njit(cache=True)
def _pt_seg_ref(px, py, ax, ay, bx, by):
    """reference_pipeline._point_to_segment_dist, scalar."""
    abx = bx - ax
    aby = by - ay
    d2 = abx * abx + aby * aby
    if d2 < 1e-8:
        d2 = 1e-8
    t = ((px - ax) * abx + (py - ay) * aby) / d2
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return math.hypot(px - (ax + t * abx), py - (ay + t * aby))


@njit(cache=True)
def anchored_mask(lines, ports, dist):
    """filter_component_connected_lines: which lines have an endpoint within dist of a component port."""
    n = lines.shape[0]
    out = np.zeros(n, np.bool_)
    nc = ports.shape[0]
    np_port = ports.shape[1]
    for i in range(n):
        for e in range(2):
            ex = lines[i, e, 0]
            ey = lines[i, e, 1]
            hit = False
            for c in range(nc):
                for k in range(np_port):
                    if math.hypot(ex - ports[c, k, 0], ey - ports[c, k, 1]) <= dist:
                        hit = True
                        break
                if hit:
                    break
            if hit:
                out[i] = True
                break
    return out


@njit(cache=True)
def linked_matrix(lines, dist):
    """filter_component_connected_lines: line_linked for every pair i < j."""
    n = lines.shape[0]
    out = np.zeros((n, n), np.bool_)
    for i in range(n):
        for j in range(i + 1, n):
            linked = False
            for e in range(2):
                if _pt_seg_ref(lines[i, e, 0], lines[i, e, 1], lines[j, 0, 0], lines[j, 0, 1], lines[j, 1, 0], lines[j, 1, 1]) <= dist:
                    linked = True
                    break
            if not linked:
                for e in range(2):
                    if _pt_seg_ref(lines[j, e, 0], lines[j, e, 1], lines[i, 0, 0], lines[i, 0, 1], lines[i, 1, 0], lines[i, 1, 1]) <= dist:
                        linked = True
                        break
            if linked:
                out[i, j] = True
                out[j, i] = True
    return out


@njit(cache=True)
def dedup_overlap_keep(lines, angle_thresh_rad, dist_thresh):
    """dedup_overlap over already length-sorted lines: indices kept, in order."""
    n = lines.shape[0]
    keep_idx = np.empty(n, np.int64)
    nk = 0
    for i in range(n):
        cand_angle = math.atan2(lines[i, 1, 1] - lines[i, 0, 1], lines[i, 1, 0] - lines[i, 0, 0])
        clen = math.hypot(lines[i, 1, 0] - lines[i, 0, 0], lines[i, 1, 1] - lines[i, 0, 1])
        redundant = False
        for k in range(nk):
            j = keep_idx[k]
            acc_angle = math.atan2(lines[j, 1, 1] - lines[j, 0, 1], lines[j, 1, 0] - lines[j, 0, 0])
            delta = abs(cand_angle - acc_angle) % math.pi
            da = delta if delta < math.pi - delta else math.pi - delta
            if da > angle_thresh_rad:
                continue
            d1 = _pt_seg_ref(lines[i, 0, 0], lines[i, 0, 1], lines[j, 0, 0], lines[j, 0, 1], lines[j, 1, 0], lines[j, 1, 1])
            d2 = _pt_seg_ref(lines[i, 1, 0], lines[i, 1, 1], lines[j, 0, 0], lines[j, 0, 1], lines[j, 1, 0], lines[j, 1, 1])
            alen = math.hypot(lines[j, 1, 0] - lines[j, 0, 0], lines[j, 1, 1] - lines[j, 0, 1])
            if d1 <= dist_thresh and d2 <= dist_thresh and clen <= alen * 1.10:
                redundant = True
                break
        if not redundant:
            keep_idx[nk] = i
            nk += 1
    return keep_idx[:nk]


# ---------------------------------------------------------------- join: component assignment / geometry

@njit(cache=True)
def _pt_dist_ca(px, py, ax, ay, bx, by):
    """component_assignment._point_to_segment_dist, scalar."""
    dx = bx - ax
    dy = by - ay
    len_sq = dx * dx + dy * dy
    if len_sq == 0.0:
        return math.hypot(px - ax, py - ay)
    t = ((px - ax) * dx + (py - ay) * dy) / len_sq
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


@njit(cache=True)
def _obb_dist(px, py, v):
    """component_assignment.obb_distance for a 4-vertex polygon."""
    inside = False
    for i in range(4):
        j = i + 1 if i < 3 else 0
        x1 = v[i, 0]
        y1 = v[i, 1]
        x2 = v[j, 0]
        y2 = v[j, 1]
        if (y1 > py) != (y2 > py):
            if px < (x2 - x1) * (py - y1) / (y2 - y1) + x1:
                inside = not inside
    if inside:
        return 0.0
    best = np.inf
    for i in range(4):
        j = i + 1 if i < 3 else 0
        d = _pt_dist_ca(px, py, v[i, 0], v[i, 1], v[j, 0], v[j, 1])
        if d < best:
            best = d
    return best


@njit(cache=True)
def _assign_comp(px, py, verts, bboxes, use_bbox, tau_pin):
    best_ci = -1
    best_dist = np.inf
    for ci in range(bboxes.shape[0]):
        x1 = bboxes[ci, 0]
        y1 = bboxes[ci, 1]
        x2 = bboxes[ci, 2]
        y2 = bboxes[ci, 3]
        if use_bbox[ci]:
            if px < x1:
                cx = x1
            elif px > x2:
                cx = x2
            else:
                cx = px
            if py < y1:
                cy = y1
            elif py > y2:
                cy = y2
            else:
                cy = py
            d = math.hypot(px - cx, py - cy)
        else:
            d = _obb_dist(px, py, verts[ci])
        r = tau_pin
        diag_half = 0.5 * math.hypot(x2 - x1, y2 - y1)
        if diag_half > r:
            r = diag_half
        if d <= r and d < best_dist:
            best_dist = d
            best_ci = ci
    return best_ci, best_dist


@njit(cache=True)
def assign_endpoint(px, py, verts, bboxes, use_bbox, tau_pin):
    return _assign_comp(px, py, verts, bboxes, use_bbox, tau_pin)


@njit(cache=True)
def _pt_seg_jg(px, py, ax, ay, bx, by):
    dx = bx - ax
    dy = by - ay
    l2 = dx * dx + dy * dy
    if l2 < 1e-9:
        return math.hypot(px - ax, py - ay), 0.0
    t = ((px - ax) * dx + (py - ay) * dy) / l2
    if t < 0.0:
        t = 0.0
    elif t > 1.0:
        t = 1.0
    qx = ax + t * dx
    qy = ay + t * dy
    return math.hypot(px - qx, py - qy), t


@njit(cache=True)
def _uf_find(parent, x):
    root = x
    while parent[root] != root:
        root = parent[root]
    while parent[x] != root:
        nxt = parent[x]
        parent[x] = root
        x = nxt
    return root


@njit(cache=True)
def _uf_union(parent, a, b):
    ra = _uf_find(parent, a)
    rb = _uf_find(parent, b)
    if ra != rb:
        parent[ra] = rb


@njit(cache=True)
def endpoint_graph_parents(
    wires, verts, bboxes, use_bbox, pin_x, pin_y, pin_comp, pin_pinidx,
    tau_pin, tau_join, tau_t, directional, t_junctions, rail_taps,
):
    """build_endpoint_graph edges 1-5 + union-find parent array (dead_end_rescue=False)."""
    nw = wires.shape[0]
    npin = pin_x.shape[0]
    ne = 2 * nw
    parent = np.arange(npin + ne, dtype=np.int64)

    # edge 1: wire body
    for wi in range(nw):
        _uf_union(parent, npin + 2 * wi, npin + 2 * wi + 1)

    # edge 2: endpoint <-> endpoint
    for i in range(ne):
        wi = i // 2
        pix = wires[wi, i % 2, 0]
        piy = wires[wi, i % 2, 1]
        for j in range(i + 1, ne):
            wj = j // 2
            if wi == wj:
                continue
            pjx = wires[wj, j % 2, 0]
            pjy = wires[wj, j % 2, 1]
            if math.hypot(pix - pjx, piy - pjy) <= tau_join:
                _uf_union(parent, npin + i, npin + j)

    # wire directions
    uxs = np.empty(nw, np.float64)
    uys = np.empty(nw, np.float64)
    for wi in range(nw):
        dx = wires[wi, 1, 0] - wires[wi, 0, 0]
        dy = wires[wi, 1, 1] - wires[wi, 0, 1]
        L = math.hypot(dx, dy)
        if L == 0.0:
            L = 1.0
        uxs[wi] = dx / L
        uys[wi] = dy / L

    # edge 3: endpoint <-> pin
    for ep in range(ne):
        wi = ep // 2
        end = ep % 2
        ex = wires[wi, end, 0]
        ey = wires[wi, end, 1]
        ux = uxs[wi]
        uy = uys[wi]
        if end == 0:
            ux = -ux
            uy = -uy
        ci, _dist = _assign_comp(ex, ey, verts, bboxes, use_bbox, tau_pin)
        best_pin = -1
        if ci != -1:
            nearest_pin = -1
            best_d = np.inf
            pick_pinidx = 0
            for k in range(npin):
                if pin_comp[k] == ci:
                    d = math.hypot(ex - pin_x[k], ey - pin_y[k])
                    if d < best_d:
                        best_d = d
                        pick_pinidx = pin_pinidx[k]
                        nearest_pin = k
            if nearest_pin != -1:
                for k in range(npin):
                    if pin_comp[k] == ci and pin_pinidx[k] == pick_pinidx:
                        best_pin = k
                        break
        else:
            best = np.inf
            best_pin_c = -1
            for k in range(npin):
                d = math.hypot(ex - pin_x[k], ey - pin_y[k])
                if d > tau_pin:
                    continue
                score = d
                if directional and d > 1e-6:
                    vx = (pin_x[k] - ex) / d
                    vy = (pin_y[k] - ey) / d
                    cos = ux * vx + uy * vy
                    if cos < 0.0:
                        cos = 0.0
                    score = d * (1.0 - 0.35 * cos)
                if best_pin_c == -1 or score < best:
                    best = score
                    best_pin_c = k
            best_pin = best_pin_c
        if best_pin != -1:
            _uf_union(parent, npin + ep, best_pin)

    # edge 4: endpoint <-> wire body (T junctions)
    if t_junctions:
        for ep in range(ne):
            wi = ep // 2
            ex = wires[wi, ep % 2, 0]
            ey = wires[wi, ep % 2, 1]
            for wj in range(nw):
                if wj == wi:
                    continue
                d, t = _pt_seg_jg(ex, ey, wires[wj, 0, 0], wires[wj, 0, 1], wires[wj, 1, 0], wires[wj, 1, 1])
                if d <= tau_t and t >= 0.15 and t <= 0.85:
                    _uf_union(parent, npin + ep, npin + 2 * wj)

    # edge 5: pin <-> wire body (rail taps)
    if rail_taps:
        for k in range(npin):
            px = pin_x[k]
            py = pin_y[k]
            for wj in range(nw):
                d, t = _pt_seg_jg(px, py, wires[wj, 0, 0], wires[wj, 0, 1], wires[wj, 1, 0], wires[wj, 1, 1])
                if d <= tau_t and t >= 0.05 and t <= 0.95:
                    _uf_union(parent, k, npin + 2 * wj)
    return parent


# ---------------------------------------------------------------- join: completion witness cost

@njit(cache=True)
def dbscan_single_labels(pts, eps):
    """Connected components of the eps-neighbourhood graph, labels in ascending first-point order."""
    n = pts.shape[0]
    labels = np.full(n, -1, np.int64)
    stack = np.empty(n, np.int64)
    lab = 0
    for i in range(n):
        if labels[i] != -1:
            continue
        labels[i] = lab
        top = 1
        stack[0] = i
        while top > 0:
            top -= 1
            cur = stack[top]
            cx = pts[cur, 0]
            cy = pts[cur, 1]
            for j in range(n):
                if labels[j] == -1 and math.hypot(pts[j, 0] - cx, pts[j, 1] - cy) <= eps:
                    labels[j] = lab
                    stack[top] = j
                    top += 1
        lab += 1
    return labels, lab


@njit(cache=True)
def dbscan_single(pts, eps):
    """DBSCAN(min_samples=1) labels and cluster centroids (int truncation, like int(np.mean(...)))."""
    labels, ncl = dbscan_single_labels(pts, eps)
    sx = np.zeros(ncl, np.int64)
    sy = np.zeros(ncl, np.int64)
    cnt = np.zeros(ncl, np.int64)
    for i in range(pts.shape[0]):
        l = labels[i]
        sx[l] += pts[i, 0]
        sy[l] += pts[i, 1]
        cnt[l] += 1
    cent = np.empty((ncl, 2), np.int64)
    for l in range(ncl):
        cent[l, 0] = int(sx[l] / cnt[l])
        cent[l, 1] = int(sy[l] / cnt[l])
    return labels, cent


# ---------------------------------------------------------------- wire detection: PCA line fit

@njit(cache=True)
def nearest_two(pts, p1x, p1y, p2x, p2y):
    """The two contour points nearest to p1 and p2 (same float32 distances as NumPy, first on ties)."""
    n = pts.shape[0]
    best1 = np.float32(np.inf)
    best2 = np.float32(np.inf)
    i1 = 0
    i2 = 0
    for i in range(n):
        dx = pts[i, 0] - p1x
        dy = pts[i, 1] - p1y
        d1 = dx * dx + dy * dy
        if d1 < best1:
            best1 = d1
            i1 = i
        dx = pts[i, 0] - p2x
        dy = pts[i, 1] - p2y
        d2 = dx * dx + dy * dy
        if d2 < best2:
            best2 = d2
            i2 = i
    return int(pts[i1, 0]), int(pts[i1, 1]), int(pts[i2, 0]), int(pts[i2, 1])


# ---------------------------------------------------------------- wire detection: Sauvola threshold

@njit(cache=True)
def square_f32(a):
    out = np.empty_like(a)
    h, w = a.shape
    for y in range(h):
        for x in range(w):
            v = a[y, x]
            out[y, x] = v * v
    return out


@njit(cache=True)
def sauvola_mask(image, mean, sqr, k):
    """Final (inverted) Sauvola binary mask for a uint8 image, float32 arithmetic like NumPy."""
    h, w = image.shape
    out = np.empty((h, w), np.uint8)
    kf = np.float32(k)
    zero = np.float32(0.0)
    one = np.float32(1.0)
    c128 = np.float32(128.0)
    for y in range(h):
        for x in range(w):
            m = mean[y, x]
            v = sqr[y, x] - m * m
            if v < zero:
                v = zero
            std = np.sqrt(v)
            t = one + kf * (std / c128 - one)
            thr = m * t
            if np.float32(image[y, x]) > thr:
                out[y, x] = 0
            else:
                out[y, x] = 255
    return out


@njit(cache=True)
def completion_candidates(wends, pin_xy, pin_comp, pin_roots, fp_pin_idx, reach):
    """All (fp_local_idx, target_pos, witness_cost, distance) candidates for completion, in loop order."""
    nF = fp_pin_idx.shape[0]
    P = pin_xy.shape[0]
    maxn = nF * P
    out_f = np.empty(maxn, np.int64)
    out_t = np.empty(maxn, np.int64)
    out_wc = np.empty(maxn, np.float64)
    out_d = np.empty(maxn, np.float64)
    n = 0
    for a in range(nF):
        fi = fp_pin_idx[a]
        fx = pin_xy[fi, 0]
        fy = pin_xy[fi, 1]
        fci = pin_comp[fi]
        froot = pin_roots[fi]
        for t in range(P):
            if pin_comp[t] == fci or pin_roots[t] == froot:
                continue
            tx = pin_xy[t, 0]
            ty = pin_xy[t, 1]
            d = math.hypot(tx - fx, ty - fy)
            if d > reach:
                continue
            best = np.inf
            for w in range(wends.shape[0]):
                e0x = wends[w, 0, 0]
                e0y = wends[w, 0, 1]
                e1x = wends[w, 1, 0]
                e1y = wends[w, 1, 1]
                a1 = math.hypot(e0x - fx, e0y - fy)
                a2 = math.hypot(e1x - tx, e1y - ty)
                m1 = a1 if a1 > a2 else a2
                b1 = math.hypot(e0x - tx, e0y - ty)
                b2 = math.hypot(e1x - fx, e1y - fy)
                m2 = b1 if b1 > b2 else b2
                mm = m1 if m1 < m2 else m2
                if mm <= reach and mm < best:
                    best = mm
            out_f[n] = a
            out_t[n] = t
            out_wc[n] = best
            out_d[n] = d
            n += 1
    return out_f[:n], out_t[:n], out_wc[:n], out_d[:n]
