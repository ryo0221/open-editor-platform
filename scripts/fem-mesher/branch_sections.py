"""Track connectivity of the displayed P1 damage set in a physical sweep.

Every clipped tetrahedron is convex. A shared face intersects a closed slab
above threshold iff one of its edges does (maximize linear damage on the
slab-clipped face). Keying intersections by global edge preserves voids.
"""

import numpy as np
from itertools import combinations


def junctions(links):
    """Compare incoming and outgoing branch degrees at each interior slice.

    Sorted per-band counts alone cannot tell whether a split and a merge
    pass through the same component. This invariant ignores numbering and
    does not claim geometric equivalence of the paths.
    """
    result = []
    for previous, following in zip(links, links[1:]):
        incoming = {v: [len(a), len(b)] for a, b in previous for v in b}
        outgoing = {v: [len(a), len(b)] for a, b in following for v in a}
        if incoming.keys() != outgoing.keys():
            raise ValueError("inconsistent slice connectivity")
        result.append(sorted([incoming[k], outgoing[k]] for k in incoming))
    return result


def profile(points, cells, damage, normal, stations, threshold=0.95):
    x = np.asarray(points, float)
    t = np.asarray(cells)
    n = np.asarray(normal, float)
    s = np.asarray(stations, float)
    d = np.asarray(damage, float)
    if (
        x.ndim != 2
        or x.shape[1] != 3
        or d.shape != (len(x),)
        or t.ndim != 2
        or t.shape[1] != 4
        or not np.issubdtype(t.dtype, np.integer)
        or np.any(t < 0)
        or np.any(t >= len(x))
        or n.shape != (3,)
        or not 0 < np.linalg.norm(n) < np.inf
        or s.ndim != 1
        or len(s) < 2
        or not np.all(np.diff(s) > 0)
        or not 0 < threshold <= 1
        or np.any((d < 0) | (d > 1))
        or not all(np.isfinite(a).all() for a in (x, d, n, s))
    ):
        raise ValueError("invalid tetrahedral section data")
    z = x @ (n / np.linalg.norm(n))
    active = t[d[t].max(axis=1) >= threshold]
    edges = np.sort(active[:, list(combinations(range(4), 2))], axis=2)
    i, j = edges.transpose(2, 0, 1)
    lo = np.minimum(z[i], z[j])
    hi = np.maximum(z[i], z[j])
    cross = (d[i] >= threshold) != (d[j] >= threshold)
    cut = z[i] + (z[j] - z[i]) * np.divide(
        threshold - d[i], d[j] - d[i], out=np.zeros_like(lo), where=cross
    )
    lower = (z[i] <= z[j]) == (d[i] < threshold)
    lo = np.where(cross & lower, cut, lo)
    hi = np.where(cross & ~lower, cut, hi)
    valid = np.maximum(d[i], d[j]) >= threshold

    def groups(a, b):
        mask = valid & (hi >= a) & (lo <= b)
        parent = {}

        def root(k):
            while parent[k] != k:
                parent[k] = parent[parent[k]]
                k = parent[k]
            return k

        for row in np.flatnonzero(mask.any(axis=1)):
            keys = [tuple(e) for e in edges[row, mask[row]]]
            first = keys[0]
            parent.setdefault(first, first)
            for k in keys[1:]:
                parent.setdefault(k, k)
                parent[root(k)] = root(first)
        unique = {}
        return {k: unique.setdefault(root(k), len(unique)) for k in parent}

    slices = [groups(p, p) for p in s]
    bands = []
    connections = []
    for idx, (a, b) in enumerate(zip(s, s[1:])):
        band = groups(a, b)
        links = [[set(), set()] for _ in set(band.values())]
        for side, plane in enumerate(slices[idx : idx + 2]):
            for key, label in plane.items():
                links[band[key]][side].add(label)
        connections.append(links)
        bands.append(sorted([[len(l), len(r)] for l, r in links]))
    return dict(
        stationsMm=s.tolist(),
        components=[len(set(p.values())) for p in slices],
        bands=bands,
        junctions=junctions(connections),
    )


def history(report, normal, stations):
    if report.get("sweep"):
        raise ValueError("expected P1 tetrahedra")
    return [
        profile(report["points"], report["cells"], row["damage"], normal, stations)
        for row in report["history"]
    ]
