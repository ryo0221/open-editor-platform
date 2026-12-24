"""Compare two 3D cohesive front histories at common grip displacements."""

import sys, json
import numpy as np
from front_branches import match


def directed(source, target, tol):
    # Distance to a closed set is 1-Lipschitz. The midpoint bound
    # covers each entire subsegment, including the endpoints.
    segments = np.asarray(target, dtype=float)
    a = segments[:, 0]
    v = segments[:, 1] - a
    vv = (v * v).sum(axis=1)
    if np.any(vv <= 0):
        raise ValueError("degenerate front")
    lower = upper = 0.0
    budget = 100000

    def distances(p):
        q = p - a
        t = np.clip((q * v).sum(axis=1) / vv, 0, 1)
        return np.linalg.norm(q - v * t[:, None], axis=1)

    for x, y in np.asarray(source, dtype=float):
        dx, dy = distances(x), distances(y)
        stack = [(x, y, dx, dy)]
        while stack:
            budget -= 1
            if budget < 0:
                raise ValueError("front budget")
            p, q, left, right = stack.pop()
            lower = max(lower, float(left.min()), float(right.min()))
            # Distance to one segment is convex. The same target segment
            # at both endpoints bounds the whole subsegment even when
            # the nearest target changes in its interior.
            bound = float(np.maximum(left, right).min())
            if bound > max(lower, tol):
                mid = (p + q) / 2
                center = distances(mid)
                sample = float(center.min())
                lower = max(lower, sample)
                radius = float(np.linalg.norm(q - p) / 2)
                bound = min(bound, sample + radius)
                if bound > max(lower, tol) and radius > tol / 16:
                    stack.extend([(p, mid, left, center), (mid, q, center, right)])
                    continue
            upper = max(upper, bound)
    return lower, upper


def connectivity(segments):
    """Discrete front graph, with no distance-based welding across cracks."""
    graph = {}
    for a, b in segments:
        a, b = tuple(a), tuple(b)
        if len(a) != 3 or len(b) != 3 or not np.isfinite([a, b]).all() or a == b:
            raise ValueError("invalid front edge")
        if b in graph.get(a, ()):
            raise ValueError("duplicate front edge")
        graph.setdefault(a, set()).add(b)
        graph.setdefault(b, set()).add(a)
    unseen = set(graph)
    components = []
    while unseen:
        stack = [unseen.pop()]
        degrees = []
        while stack:
            v = stack.pop()
            degrees.append(len(graph[v]))
            for w in graph[v]:
                if w in unseen:
                    unseen.remove(w)
                    stack.append(w)
        # Ignore degree-two subdivisions, preserve loops and junction degrees.
        components.append(
            (sum(degrees) // 2 - len(degrees) + 1, sorted(d for d in degrees if d != 2))
        )
    return sorted(components)


def compare(x, y, tolerance=0.005):
    if not np.isfinite(tolerance) or tolerance <= 0:
        raise ValueError("positive distance tolerance")
    if len(x["history"]) > len(y["history"]):
        x, y = y, x
    m = len(x["history"]) - 1
    n = len(y["history"]) - 1
    if m <= 0 or n <= 0 or n % m:
        raise ValueError("incompatible increment schedules")
    bounds = []
    differences = []
    cache = {}
    for p, q in zip(x["history"], y["history"][:: n // m], strict=True):
        if not np.allclose(p["displacement"], q["displacement"], atol=1e-10, rtol=0):
            raise ValueError("different displacements")
        if not np.allclose(
            p.get("rotation", [0] * 3), q.get("rotation", [0] * 3), atol=1e-10, rtol=0
        ):
            raise ValueError("different grip rotations")
        a, b = p["crackFront"], q["crackFront"]
        left, right = connectivity(a), connectivity(b)
        if left != right or not match(a, b, tolerance):
            differences.append(dict(index=len(bounds), left=left, right=right))
        if a and b:
            key = json.dumps([a, b], allow_nan=False)
            if key not in cache:
                cache[key] = np.maximum(
                    directed(a, b, tolerance), directed(b, a, tolerance)
                ).tolist()
            bounds.append(cache[key])
        elif a or b or abs(p["crackArea"] - q["crackArea"]) > 1e-8:
            bounds.append(None)
        else:
            bounds.append([0, 0])
    return dict(
        series=[[r["h"], r["increments"]] for r in [x, y]],
        hausdorffMm=bounds,
        connectivityDifferences=differences,
        frontWithinTolerance=not differences
        and all(row is not None and row[1] <= tolerance for row in bounds),
        toleranceMm=tolerance,
        peakChange=abs(x["peak"] / y["peak"] - 1),
        workChange=abs(x["work"] / y["work"] - 1),
        safety=None,
    )


if __name__ == "__main__":
    rows = [json.loads(s) for s in open(sys.argv[1]) if s.startswith("{")]
    if len(rows) >= 2 and all(r.get("tilt") for r in rows):
        print(
            json.dumps([compare(x, y) for x, y in zip(rows, rows[1:])], allow_nan=False)
        )
        sys.exit(0)
    if len(rows) != 8:
        raise ValueError("expected four meshes and two increment counts")
    print(
        json.dumps(
            [
                compare(rows[i], rows[j])
                for i, j in [(0, 1), (2, 3), (4, 5), (6, 7), (1, 3), (3, 5), (5, 7)]
            ],
            allow_nan=False,
        )
    )
