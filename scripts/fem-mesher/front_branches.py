"""Branch correspondence for piecewise-linear 3D fracture fronts."""

from collections import Counter
import math


def skeleton(edges):
    # connectivity() must validate edges first. Suppress degree-two
    # subdivisions without losing parallel edges or returning branches.
    graph = {}
    for x, y in edges:
        a, b = tuple(x), tuple(y)
        graph.setdefault(a, set()).add(b)
        graph.setdefault(b, set()).add(a)
    ends = {x: len(q) for x, q in graph.items() if len(q) != 2}
    seen = set()
    paths = []
    for a in sorted(ends):
        for x in sorted(graph[a]):
            if (a, x) in seen:
                continue
            p = a
            while True:
                seen.update(((p, x), (x, p)))
                if x in ends:
                    paths.append((a, x))
                    break
                p, x = x, next(iter(graph[x] - {p}))
    return ends, paths


def match(a, b, tol):
    left, paths = skeleton(a)
    right, other = skeleton(b)
    if len(left) != len(right):
        return False
    if len(left) > 1024:
        return False
    # A branch cannot be reassigned to a different junction merely because
    # the segment sets are close. Ambiguous matches remain unresolved.
    mapping = {}
    for p, degree in left.items():
        options = [
            q for q, k in right.items() if k == degree and math.dist(p, q) <= tol
        ]
        if len(options) != 1:
            return False
        mapping[p] = options[0]
    return len(set(mapping.values())) == len(right) and Counter(
        tuple(sorted((mapping[x], mapping[y]))) for x, y in paths
    ) == Counter(tuple(sorted(pair)) for pair in other)
