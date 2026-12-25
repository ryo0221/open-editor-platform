"""Bidirectional numerical pressure comparison on triangulated 3D contacts.

Integrate the source rule on clipped triangles in physical coordinates.
A closest point on the exposed zero-pressure contour extrapolates zero.
A missing or distant surface contributes the full unmatched pressure.
"""

import numpy as np
from scipy.spatial import cKDTree


def projection(points, facets, radius):
    # Every triangle within radius has centroid within radius + circumextent.
    tri = facets[:, :, :3]
    center = tri.mean(axis=1)
    reach = np.linalg.norm(tri - center[:, None, :], axis=2).max()
    tree = cKDTree(center)
    out = np.zeros(len(points))
    budget = 10000000
    block = max(1, min(256, 200000 // len(tri)))
    for start in range(0, len(points), block):
        p = points[start : start + block]
        groups = tree.query_ball_point(p, reach + radius)
        counts = list(map(len, groups))
        budget -= sum(counts)
        if budget < 0:
            raise ValueError("surface projection budget")
        if not sum(counts):
            continue
        i = np.repeat(np.arange(len(p)), counts)
        j = np.concatenate(groups).astype(int)
        a, b, c = tri[j].transpose(1, 0, 2)
        x = p[i]

        def dot(a, b):
            return np.einsum("ij,ij->i", a, b)

        u, v = b - a, c - a
        n = np.cross(u, v)
        sq = dot(n, n)
        if np.any(sq <= 0):
            raise ValueError("singular triangle")
        t = dot(np.cross(x - a, v), n) / sq
        s = dot(np.cross(u, x - a), n) / sq
        d = dot(x - a, n) ** 2 / sq
        values = facets[j, :, 3]
        value = values[:, 0] * (1 - t - s) + values[:, 1] * t + values[:, 2] * s
        d[(t < 0) | (s < 0) | (t + s > 1)] = np.inf
        for k, (left, right) in enumerate(((a, b), (b, c), (c, a))):
            edge = right - left
            f = np.clip(dot(x - left, edge) / dot(edge, edge), 0, 1)
            delta = x - left - f[:, None] * edge
            e = dot(delta, delta)
            value = np.where(
                e < d, values[:, k] * (1 - f) + values[:, (k + 1) % 3] * f, value
            )
            d = np.minimum(d, e)
        best = np.full(len(p), np.inf)
        np.minimum.at(best, i, d)
        take = (d == best[i]) & (d <= radius**2)
        out[start + i[take]] = value[take]
        near = (d <= best[i] + 1.0e-18) & (d <= radius**2)
        if not np.allclose(out[start + i[near]], value[near], atol=1.0e-6):
            raise ValueError("ambiguous projection")
    return out


def directed(source, target, radius):
    if not source.get("complete") or not target.get("complete"):
        raise ValueError("incomplete pressure patch")
    a, b = [np.asarray(p["pressureTriangles"], float) for p in (source, target)]
    for cells in (a, b):
        if (
            cells.ndim != 3
            or cells.shape[1:] != (3, 4)
            or not 0 < len(cells) <= 50000
            or not np.isfinite(cells).all()
            or np.any(cells[:, :, 3] < 0)
        ):
            raise ValueError("pressure triangles required")
    edges = a[:, 1:, :3] - a[:, 0:1, :3]
    areas = np.linalg.norm(np.cross(edges[:, 0], edges[:, 1]), axis=1) / 2
    # Positive degree-two triangle rule. The source squared norm is exact.
    samples = (np.eye(3) / 2 + 1 / 6) @ a
    weights = np.repeat(areas / 3, 3)
    q = samples.reshape(-1, 4)
    ref = q[:, 3]
    norm = weights @ ref**2
    if (
        norm <= 0
        or np.any(areas <= 0)
        or not np.isclose(
            norm, source["pressureL2MPaMm"] ** 2, rtol=1.0e-8, atol=1.0e-16
        )
    ):
        raise ValueError("pressure norm mismatch")
    p = projection(q[:, :3], b, radius)
    return float(np.sqrt((weights @ (p - ref) ** 2) / norm))


def compare(a, b, radius):
    if not np.isfinite(radius) or radius <= 0:
        raise ValueError("positive projection distance required")
    return max(directed(a, b, radius), directed(b, a, radius))
